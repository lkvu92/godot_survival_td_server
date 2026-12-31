BEGIN;
-- Disposable copy only. Refuse to run on the source.
DO $$ BEGIN
 IF (select count(*) from users)<>1 OR NOT EXISTS(select from users where username='fixture' and email is null)
 THEN RAISE EXCEPTION 'FIXTURE_REQUIRED'; END IF;
END $$;
SET search_path=c379,public,pg_catalog;
-- Live request leases cannot travel to a namespace with no running clients.
SELECT 'source active requests at copy',active_requests FROM account_link_state;
UPDATE account_link_state SET active_requests=0 WHERE user_id=(select id from users where username='fixture');
INSERT INTO enrollment SELECT id,'s002',1,true FROM users;
INSERT INTO support_tickets(id,owner_id,server_id,generation,category,title)
 SELECT '10000000-0000-4000-8000-000000000001',id,'s002',1,'payment','fixture' FROM users;
INSERT INTO staff VALUES ('00000000-0000-4000-8000-000000000001','{read,cancel,preview,apply,force,approve}'),
 ('00000000-0000-4000-8000-000000000002','{approve}');
CREATE FUNCTION pg_temp.check_ok(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION '%',msg; END IF; END $$;
DO $$ BEGIN
 IF EXISTS(SELECT FROM monetization_purchase_orders WHERE status='pending' AND target_server_id='s002'
    AND product_id<>'remove_ads_30d') THEN RAISE EXCEPTION 'UNEXPECTED_PENDING_ORDER'; END IF;
END $$;
UPDATE monetization_purchase_orders SET status='cancelled',checkout_state='CLOSED' WHERE status='pending' and target_server_id='s002';
CREATE FUNCTION pg_temp.evidence() RETURNS text LANGUAGE sql AS $$
 SELECT digest_json(jsonb_build_array(
 (select jsonb_agg(to_jsonb(x) order by id) from monetization_purchase_orders x),
 (select jsonb_agg(to_jsonb(x) order by id) from monetization_purchases x),
 (select jsonb_agg(to_jsonb(x) order by token_hash) from store_receipt_reservations x),
 (select jsonb_agg(to_jsonb(x) order by collection,key) from storage x where (collection,key) not in
 (('player_profiles','s002:g1:main'),('player_inventory','s002:g1:items'),('player_heroes','s002:g1:states'))),
 (select jsonb_agg(to_jsonb(x) order by x::text) from player_monetization_entitlements x),
 (select jsonb_agg(to_jsonb(x) order by x::text) from player_vip_credits x),
 (select jsonb_agg(to_jsonb(x)-'remaining_qty'-'spent_qty' order by lot_id) from gem_lots x),
 (select jsonb_agg(to_jsonb(x) order by x::text) from refund_cases x)))
$$;
DO $$
DECLARE u uuid:=(select id from users); a uuid:='00000000-0000-4000-8000-000000000001'; r uuid:='00000000-0000-4000-8000-000000000002';
 base jsonb:=state_of(u,'s002:g1'); proof text:=pg_temp.evidence(); j jsonb; x jsonb; k text; i int; req uuid; initial bigint;
BEGIN
 FOREACH k IN ARRAY ARRAY['PRE_CHECKOUT','PRE_GRANT'] LOOP
  j:=command(u,gen_random_uuid(),'OPEN',jsonb_build_object('reason','player support','owner',u,'order',(select ref from snapshots where kind='PRE_CHECKOUT'),'kind',k,'scope','s002:g1','ticket','10000000-0000-4000-8000-000000000001'));
  FOR i IN 1..2 LOOP
   IF i=2 THEN j:=command(u,gen_random_uuid(),'UNDO',jsonb_build_object('parent',j->>'case_id','reason','undo test','ticket','10000000-0000-4000-8000-000000000001')); END IF;
   j:=command(a,gen_random_uuid(),'PREVIEW',j||'{"reason":"review request"}');
   PERFORM pg_temp.check_ok(j->>'status'='WAITING_PLAYER',coalesce(j->>'error','preview'));
   j:=command(u,gen_random_uuid(),'CONFIRM',j||'{"reason":"accept plan"}');
   PERFORM pg_temp.check_ok(j->>'status'='WAITING_APPROVAL',coalesce(j->>'error','confirm'));
   x:=command(a,gen_random_uuid(),'APPROVE',j||'{"reason":"self approve"}');
   PERFORM pg_temp.check_ok(x->>'error'='DECISION_DENIED','self approval');
   j:=command(r,gen_random_uuid(),'APPROVE',j||'{"reason":"independent approval"}');
   req:=gen_random_uuid(); x:=j||'{"reason":"manual apply"}';
   j:=command(a,req,'APPLY',x);
   PERFORM pg_temp.check_ok(j->>'status'='VERIFIED',coalesce(j->>'error','apply failed'));
   IF i=1 THEN
    PERFORM pg_temp.check_ok((SELECT s.kind=k AND (s.body->'orders' ? s.ref)=(k='PRE_GRANT')
     AND s.body#>'{profile,resources}'=state_of(u,'s002:g1')#>'{profile,resources}'
     AND s.body->'items'=state_of(u,'s002:g1')->'items' FROM cases c JOIN snapshots s ON s.id=c.snap
     WHERE c.id=(j->>'case_id')::uuid),'anchor or inventory mismatch');
   END IF;
   PERFORM pg_temp.check_ok(pg_temp.evidence()=proof,'payment evidence changed');
   PERFORM pg_temp.check_ok(verify_history((j->>'case_id')::uuid),'invalid history');
  END LOOP;
  PERFORM pg_temp.check_ok(state_of(u,'s002:g1')=base,'undo mismatch');
 END LOOP;
 INSERT INTO staff VALUES(u,'{read,force,preview,approve,reject,cancel,apply}');
 FOREACH k IN ARRAY ARRAY['PRE_CHECKOUT','PRE_GRANT'] LOOP
  j:=command(u,gen_random_uuid(),'OPEN',jsonb_build_object('system_admin','true','reason','admin support','owner',u,'order',(select ref from snapshots where kind='PRE_CHECKOUT'),'kind',k,'scope','s002:g1','ticket','10000000-0000-4000-8000-000000000001'));
  FOR i IN 1..2 LOOP
   IF i=2 THEN j:=command(u,gen_random_uuid(),'UNDO',jsonb_build_object('parent',j->>'case_id','system_admin','true','reason','undo test','ticket','10000000-0000-4000-8000-000000000001')); END IF;
   j:=command(u,gen_random_uuid(),'PREVIEW',j||'{"system_admin":"true","reason":"review request"}');
   PERFORM pg_temp.check_ok(j->>'status'='WAITING_APPROVAL',coalesce(j->>'error','admin preview'));
   j:=command(u,gen_random_uuid(),'APPROVE',j||'{"system_admin":"true","reason":"admin approval"}');
   PERFORM pg_temp.check_ok(j->>'status'='APPROVED','admin approval');
   req:=gen_random_uuid(); x:=j||'{"system_admin":"true","reason":"manual apply"}';
   j:=command(u,req,'APPLY',x);
   PERFORM pg_temp.check_ok(j->>'status'='VERIFIED',coalesce(j->>'error','apply failed'));
   IF i=1 THEN
    PERFORM pg_temp.check_ok((SELECT s.kind=k AND (s.body->'orders' ? s.ref)=(k='PRE_GRANT')
     AND s.body#>'{profile,resources}'=state_of(u,'s002:g1')#>'{profile,resources}'
     AND s.body->'items'=state_of(u,'s002:g1')->'items' FROM cases c JOIN snapshots s ON s.id=c.snap
     WHERE c.id=(j->>'case_id')::uuid),'anchor or inventory mismatch');
   END IF;
   PERFORM pg_temp.check_ok(pg_temp.evidence()=proof,'payment evidence changed');
   PERFORM pg_temp.check_ok(verify_history((j->>'case_id')::uuid),'invalid history');
  END LOOP;
  PERFORM pg_temp.check_ok(state_of(u,'s002:g1')=base,'undo mismatch');
 END LOOP;
 PERFORM pg_temp.check_ok((SELECT count(*)=4 FROM events WHERE action='APPLY' AND actor=u AND detail->>'system_admin'='true'),'admin trace');
END $$;
SELECT 'PASS real Play anchors',count(*),bool_and(verify_history(id)) FROM cases;
ROLLBACK;
