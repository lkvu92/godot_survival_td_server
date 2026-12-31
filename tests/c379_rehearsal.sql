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
-- The source has no equipment instance. Seed one explicit randomized fixture before the anchor.
DO $$
DECLARE u uuid:=(select id from users); j jsonb:=state_of(u,'s002:g1'); k jsonb;
BEGIN
 k:=jsonb_set(j,'{items}',(j->'items')||'[{"item_id":"talisman_1","instance_id":"fixture_gear_001",
  "category":"talisman","quantity":1,"level":5,"durability":91,"acquired_at":"2026-01-01T00:00:00Z",
  "is_equipped":false,"roll":{"crit_rate":0.0175,"atk":12.125}}]'::jsonb);
 PERFORM log_economy.apply_operation_with_rule('test:gear',u,'s002:g1','fixture','gear',delta(j,k),'{}','fixture');
 UPDATE storage SET value=jsonb_set(value,'{items}',k->'items'),version=md5(random()::text)
 WHERE user_id=u and collection='player_inventory' and key='s002:g1:items';
END $$;
CREATE TEMP TABLE witness AS SELECT state_of(id,'s0000:g1') other,state_of(id,'s002:g1') start_state FROM users;
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation)
 SELECT 'test-A',id::text,'gold_vault','[{"reward_type":"currency","reward_id":"gold","quantity":100}]','consumable','s002',1 FROM users;
CREATE FUNCTION pg_temp.move_gold(q int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u uuid:=(select id from users); j jsonb:=state_of(u,'s002:g1'); k jsonb;
BEGIN
 k:=jsonb_set(j,'{profile,resources,gold}',to_jsonb((j#>>'{profile,resources,gold}')::bigint+q));
 PERFORM log_economy.apply_operation_with_rule('test:'||gen_random_uuid(),u,'s002:g1','fixture','test',delta(j,k),'{}','fixture');
 UPDATE storage SET value=jsonb_set(value,'{resources}',k#>'{profile,resources}'),version=md5(random()::text)
 WHERE user_id=u and collection='player_profiles' and key='s002:g1:main';
END $$;
SELECT pg_temp.move_gold(17);
-- Reusing a checkout must leave the original timestamp and preimage intact.
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation)
 SELECT id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation
 FROM monetization_purchase_orders WHERE id='test-A' ON CONFLICT(id) DO NOTHING;
SELECT pg_temp.check_ok((select count(*)=1 and bool_and(body=(select start_state from witness))
 FROM snapshots WHERE ref='test-A' and kind='PRE_CHECKOUT'),'checkout anchor replaced');
SELECT 'PASS reused checkout leaves exactly one original preimage';
CREATE FUNCTION pg_temp.fulfill(o text,t text,product text DEFAULT 'gold_vault') RETURNS void LANGUAGE plpgsql AS $$
DECLARE u uuid:=(select id from users);
BEGIN
 INSERT INTO store_receipt_reservations(token_hash,order_id,user_id,target_server_id,target_generation) VALUES(t,o,u::text,'s002',1);
 INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
 ('player_mail','s002:g1:'||o,u,jsonb_build_object('source_id','purchase:'||t,'source_type','purchase','claimed_at_ms',0,'attachments',jsonb_build_array(jsonb_build_object('type','resource','id',case when product='gem_chest' then 'gems' else 'gold' end,'amount',100))),'test',0,0),
 ('player_purchase_grants','s002:g1:'||t,u,jsonb_build_object('product_id',product,'delivery','mail'),'test',0,0);
 INSERT INTO monetization_purchases(id,request_id,user_id,platform,product_id,purchase_token_hash,order_id,status,purchase_order_id,target_server_id,target_generation)
 VALUES(900000+(select count(*) from monetization_purchases),o,u::text,'android',product,t,o,'consumed',o,'s002',1);
 UPDATE monetization_purchase_orders SET status='fulfilled',purchase_token_hash=t,fulfilled_at=now(),checkout_state='CLOSED' WHERE id=o;
END $$;
SELECT pg_temp.fulfill('test-A',repeat('a',64));
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation)
 SELECT 'test-B',user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation FROM monetization_purchase_orders WHERE id='test-A';
SELECT pg_temp.fulfill('test-B',repeat('b',64));
SELECT pg_temp.move_gold(30);
-- Use the real C271 spend function. A fresh C379 entry must compensate it without deleting the original spend.
DO $$
DECLARE u uuid:=(select id from users); j jsonb:=state_of(u,'s002:g1'); k jsonb; v integer;
BEGIN
 SELECT policy_version INTO STRICT v FROM wallet_state where user_id=u::text and target_server_id='s002' and target_generation=1 and asset_id='gems';
 PERFORM c271_spend_gems(u::text,'s002',1,'test-c379-spend',23,'fixture','fixture','enforce',v);
 k:=jsonb_set(j,'{profile,resources,gems}',to_jsonb((j#>>'{profile,resources,gems}')::bigint-23));
 PERFORM log_economy.apply_operation_with_rule('test:gemspend',u,'s002:g1','fixture','spend',delta(j,k),'{}','fixture');
 UPDATE storage SET value=jsonb_set(value,'{resources}',k#>'{profile,resources}'),version=md5(random()::text)
 WHERE user_id=u and collection='player_profiles' and key='s002:g1:main';
END $$;
-- Spend an existing stack after both grants. Use its actual ID and preserve all metadata.
DO $$
DECLARE u uuid:=(select id from users); j jsonb:=state_of(u,'s002:g1'); k jsonb;
BEGIN
 IF (j#>>'{items,0,quantity}')::int<2 THEN RAISE EXCEPTION 'STACK_FIXTURE_REQUIRED'; END IF;
 k:=jsonb_set(j,'{items,0,quantity}',to_jsonb((j#>>'{items,0,quantity}')::int-1));
 k:=jsonb_set(jsonb_set(k,'{items,-1,level}','6'),'{items,-1,durability}','72');
 PERFORM log_economy.apply_operation_with_rule('test:'||gen_random_uuid(),u,'s002:g1','fixture','test',delta(j,k),'{}','fixture');
 UPDATE storage SET value=jsonb_set(value,'{items}',k->'items'),version=md5(random()::text)
 WHERE user_id=u and collection='player_inventory' and key='s002:g1:items';
END $$;
DO $$
DECLARE u uuid:=(select id from users); z jsonb;
BEGIN
 z:=command(u,gen_random_uuid(),'OPEN',jsonb_build_object('reason','test pending','owner',u,'order','test-A','kind','PRE_CHECKOUT','scope','s002:g1','ticket','10000000-0000-4000-8000-000000000001'));
 z:=command('00000000-0000-4000-8000-000000000001',gen_random_uuid(),'PREVIEW',z||'{"reason":"check pending"}');
 PERFORM pg_temp.check_ok(z->>'error'='PAYMENT_PENDING',coalesce(z->>'error','pending missed'));
END $$;
SELECT 'PASS pending blocked';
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
 initial:=(select (start_state#>>'{profile,resources,gold}')::bigint from witness);
 FOREACH k IN ARRAY ARRAY['PRE_CHECKOUT','PRE_GRANT'] LOOP
  j:=command(u,gen_random_uuid(),'OPEN',jsonb_build_object('reason','player support','owner',u,'order','test-A','kind',k,'scope','s002:g1','ticket','10000000-0000-4000-8000-000000000001'));
  FOR i IN 1..2 LOOP
   IF i=2 THEN j:=command(u,gen_random_uuid(),'UNDO',jsonb_build_object('parent',j->>'case_id','reason','undo test','ticket','10000000-0000-4000-8000-000000000001')); END IF;
   j:=command(a,gen_random_uuid(),'PREVIEW',j||'{"reason":"review request"}');
   PERFORM pg_temp.check_ok(j->>'status'='WAITING_PLAYER',coalesce(j->>'error','preview'));
   IF i=1 THEN
    PERFORM pg_temp.check_ok(j#>>'{summary,gear_changes,0,level_before}'='6' AND j#>>'{summary,gear_changes,0,level_after}'='5'
      AND j#>>'{summary,gear_changes,0,durability_after}'='91','gear preview');
   END IF;
   j:=command(u,gen_random_uuid(),'CONFIRM',j||'{"reason":"accept plan"}');
   PERFORM pg_temp.check_ok(j->>'status'='WAITING_APPROVAL',coalesce(j->>'error','confirm'));
   x:=command(a,gen_random_uuid(),'APPROVE',j||'{"reason":"self approve"}');
   PERFORM pg_temp.check_ok(x->>'error'='DECISION_DENIED','self approval');
   j:=command(r,gen_random_uuid(),'APPROVE',j||'{"reason":"independent approval"}');
   req:=gen_random_uuid(); x:=j||'{"reason":"manual apply"}';
   j:=command(a,req,'APPLY',x);
   PERFORM pg_temp.check_ok(j->>'status'='VERIFIED',coalesce(j->>'error','apply'));
   PERFORM pg_temp.check_ok(command(a,req,'APPLY',x)=j,'duplicate');
   PERFORM pg_temp.check_ok(command(a,gen_random_uuid(),'APPLY',x)->>'error'='TERMINAL','second apply');
   PERFORM pg_temp.check_ok(pg_temp.evidence()=proof AND (select other from witness)=state_of(u,'s0000:g1'),'retention');
   IF i=1 THEN
    PERFORM pg_temp.check_ok(state_of(u,'s002:g1')->'lots'=(select start_state->'lots' from witness),'Gem lots not restored');
    PERFORM pg_temp.check_ok(state_of(u,'s002:g1')->'items'=(select start_state->'items' from witness),'inventory lost');
    PERFORM pg_temp.check_ok((state_of(u,'s002:g1')#>>'{profile,resources,gold}')::bigint=initial+CASE WHEN k='PRE_GRANT' THEN 17 ELSE 0 END,'wrong time');
   ELSE PERFORM pg_temp.check_ok(state_of(u,'s002:g1')=base,'undo'); END IF;
  END LOOP;
 END LOOP;
END $$;
SELECT pg_temp.check_ok((select count(*)=4 AND sum(delta_paid+delta_free)=0 from gem_ledger where entry_type='admin_rollback')
 AND (select count(*)=1 from gem_ledger where operation_id='test-c379-spend'),'compensation mismatch');
SELECT 'PASS C271 spend, lot-by-lot compensation, Undo, immutable spend evidence';
SELECT 'PASS equipment preview, exact instance, level, durability and random roll restored';
SELECT 'PASS stack spend, both anchors, payment preservation, s0000, self approval rejected, duplicate, Undo';
SELECT status,count(*) FROM cases GROUP BY status;
SELECT 'initial audit',count(*),count(distinct request_id) FROM events JOIN outbox ON seq=event_id;
DO $$
DECLARE u uuid:=(select id from users); a uuid:='00000000-0000-4000-8000-000000000001'; r uuid:='00000000-0000-4000-8000-000000000002';
 t uuid:='10000000-0000-4000-8000-000000000001'; j jsonb; x jsonb; input jsonb; history_data jsonb; req uuid:=gen_random_uuid();
BEGIN
 input:=jsonb_build_object('reason','investigate','owner',u,'order','test-A','kind','PRE_GRANT','scope','s002:g1','ticket',t);
 history_data:=history(u,t,false);
 PERFORM pg_temp.check_ok(jsonb_array_length(history_data->'cases')=5 AND history_data#>'{cases,0,timeline}'='[]','privacy');
 PERFORM pg_temp.check_ok(jsonb_array_length(history(a,t,true)#>'{cases,0,timeline}')>0,'audit missing');
 BEGIN
  PERFORM history(r,t,true);
  RAISE EXCEPTION 'read permission missed';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'FORBIDDEN' THEN RAISE; END IF; END;
 j:=command(u,req,'OPEN',input);
 BEGIN
  PERFORM command(u,req,'OPEN',input||'{"reason":"changed"}');
  RAISE EXCEPTION 'duplicate changed accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REQUEST_REUSED' THEN RAISE; END IF; END;
 j:=command(a,gen_random_uuid(),'PREVIEW',j||input);
 UPDATE support_tickets SET version=version+1 WHERE id=t;
 x:=command(u,gen_random_uuid(),'CONFIRM',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='STALE_PLAN','ticket revision');
 j:=command(a,gen_random_uuid(),'PREVIEW',j||input);
 PERFORM pg_temp.move_gold(2);
 x:=command(u,gen_random_uuid(),'CONFIRM',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='STALE_PLAN','stale state');
 PERFORM pg_temp.move_gold(-2);
 j:=command(a,gen_random_uuid(),'PREVIEW',j||input);
 j:=command(u,gen_random_uuid(),'CONFIRM',j||input);
 j:=command(r,gen_random_uuid(),'APPROVE',j||input);
 PERFORM pg_temp.check_ok(j->>'status'='APPROVED','approval');
 BEGIN
  UPDATE plans SET expires=now()-interval '1 minute' WHERE id=(j->>'plan_id')::uuid;
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='STALE_PLAN','expiry');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE snapshots SET body=body-'profile' WHERE ref='test-A' AND kind='PRE_GRANT';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='SNAPSHOT_CORRUPT','snapshot tamper');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE snapshots SET schema_version=2 WHERE ref='test-A' AND kind='PRE_GRANT';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='UNSUPPORTED_SNAPSHOT','schema version');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE player_characters SET status='retired' WHERE account_id=u AND server_id='s002';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='SCOPE_CHANGED','retired character');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE game_servers SET generation=generation+1 WHERE server_id='s002';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='SCOPE_CHANGED','changed generation');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE support_tickets SET owner_id=a WHERE id=t;
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='TICKET_CLOSED','owner mismatch');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  PERFORM check_state(u,'s002:g1',state_of(u,'s002:g1'),
    jsonb_set(state_of(u,'s002:g1'),'{items}',(state_of(u,'s002:g1')->'items')||
      '[{"item_id":"test_gear","quantity":1,"instance_id":"unique-unknown","roll":5}]'::jsonb));
  RAISE EXCEPTION 'extra instance accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INSTANCE_REVIEW' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO store_purchase_voids(token_hash) VALUES(repeat('b',64));
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='PAYMENT_PROOF_MISSING','void notice');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE wallet_state SET refund_debt_gems=1 WHERE user_id=u::text AND target_server_id='s002' and asset_id='gems';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error' IN ('WALLET_REVIEW','DEBT_OPEN'),'new debt');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE account_link_state SET status='archived',merged_into=a WHERE user_id=u;
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='OWNER_UNAVAILABLE','merged loser');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO account_link_archives(loser_id,winner_id,intent_id,snapshot) VALUES(r,u,gen_random_uuid(),'{}');
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='LINK_CHANGED','merged winner');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  INSERT INTO asset_debt_allocations(user_id,target_server_id,target_generation,case_id,asset_type,asset_id,source_operation_id,source_kind,allocated_qty)
   SELECT u::text,'s002',1,case_id,'currency','gold','fixture-offset','gameplay_reward',5 FROM refund_cases
   WHERE user_id=u::text and target_server_id='s002' and target_generation=1 limit 1;
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='OFFSET_REVIEW','offset allocation ignored');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE storage SET value=value||'{"future_gameplay_field":1}'::jsonb WHERE user_id=u AND collection='player_profiles' AND key='s002:g1:main';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='UNCLASSIFIED_FIELD','unknown profile field');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 BEGIN
  UPDATE storage SET value=value||'{"highest_cleared":9999}'::jsonb WHERE user_id=u AND collection='player_trial_tower' AND key='s002:g1:main';
  x:=command(a,gen_random_uuid(),'APPLY',j||input);
  PERFORM pg_temp.check_ok(x->>'error'='SECONDARY_PROGRESS_REVIEW','tower changed');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
 UPDATE staff SET permissions='{}' WHERE actor=r;
 x:=command(a,gen_random_uuid(),'APPLY',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='AUTHORITY_REVOKED','revoked reviewer allowed');
 UPDATE staff SET permissions='{approve}' WHERE actor=r;
 x:=command(u,gen_random_uuid(),'WITHDRAW',j||input);
 PERFORM pg_temp.check_ok(x->>'status'='WITHDRAWN','withdraw');
 x:=command(a,gen_random_uuid(),'APPLY',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='TERMINAL','apply withdrawn');
 j:=command(a,gen_random_uuid(),'OPEN',input);
 j:=command(a,gen_random_uuid(),'PREVIEW',j||input);
 PERFORM pg_temp.check_ok(j->>'status'='WAITING_APPROVAL','forced');
 BEGIN
  PERFORM command(u,gen_random_uuid(),'CONFIRM',j||input);
  RAISE EXCEPTION 'forged confirmation';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'FORBIDDEN' THEN RAISE; END IF; END;
 UPDATE storage SET value=jsonb_set(value,'{claimed_at_ms}','123') where collection='player_mail' and key='s002:g1:test-B';
 x:=command(r,gen_random_uuid(),'APPROVE',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='CLAIM_REVIEW','claimed mail');
 UPDATE storage SET value=jsonb_set(value,'{claimed_at_ms}','0') where collection='player_mail' and key='s002:g1:test-B';
 UPDATE support_tickets SET status='closed' WHERE id=t;
 x:=command(r,gen_random_uuid(),'APPROVE',j||input);
 PERFORM pg_temp.check_ok(x->>'error'='TICKET_CLOSED','closed ticket');
 UPDATE support_tickets SET status='new',version=version+1 WHERE id=t;
 j:=command(a,gen_random_uuid(),'CANCEL',j||input);
 PERFORM pg_temp.check_ok(j->>'status'='CANCELLED','cancel');
 PERFORM pg_temp.check_ok((select count(*) from snapshots where kind='PRE_APPLY')=4,'unexpected apply');
END $$;
SELECT 'PASS unexpected instance, post-approval store void, newly opened debt, changed offset allocation';
SELECT 'PASS archived account and post-snapshot account merge blocked';
SELECT 'PASS expiry, snapshot seal, schema, retired owner, generation, ticket owner, revoked approver';
SELECT 'PASS history visibility, changed retry, stale ticket and assets, withdrawal, force, claim, closure';
CREATE FUNCTION pg_temp.reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF new.action='APPLY' THEN RAISE EXCEPTION 'AUDIT_OFFLINE'; END IF; RETURN new; END $$;
CREATE TRIGGER break_audit BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_audit();
DO $$
DECLARE u uuid:=(select id from users); a uuid:='00000000-0000-4000-8000-000000000001'; r uuid:='00000000-0000-4000-8000-000000000002';
 prior jsonb:=state_of(u,'s002:g1'); j jsonb; arg jsonb:='{"reason":"audit test"}';
BEGIN
 j:=command(a,gen_random_uuid(),'OPEN',jsonb_build_object('reason','audit test','owner',u,'order','test-A','kind','PRE_CHECKOUT','scope','s002:g1','ticket','10000000-0000-4000-8000-000000000001'));
 j:=command(a,gen_random_uuid(),'PREVIEW',j||arg);
 j:=command(r,gen_random_uuid(),'APPROVE',j||arg);
 PERFORM pg_temp.check_ok(j->>'status'='APPROVED','audit setup');
 BEGIN
  PERFORM command(a,gen_random_uuid(),'APPLY',j||arg);
  RAISE EXCEPTION 'audit failure ignored';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'AUDIT_OFFLINE' THEN RAISE; END IF; END;
 PERFORM pg_temp.check_ok(prior=state_of(u,'s002:g1') and (select count(*) from snapshots where kind='PRE_APPLY')=4,'audit failed after mutation');
 PERFORM command(a,gen_random_uuid(),'CANCEL',j||arg);
END $$;
DROP TRIGGER break_audit ON events;
SELECT 'PASS audit write failure reverted state, ledger and backup';
-- Claim the later B order once, then spend 40 gold. No new mail on restore.
SELECT pg_temp.move_gold(100);
UPDATE storage SET value=value||'{"claimed_at_ms":123,"asset_changes":[{"type":"resource","id":"gold","delta":100}]}'::jsonb
 WHERE collection='player_mail' and key='s002:g1:test-B';
SELECT pg_temp.move_gold(-40);
DO $$
DECLARE u uuid:=(select id from users); cur jsonb:=state_of(u,'s002:g1'); j jsonb; amount bigint;
BEGIN
 SELECT paid_target(u,'s002:g1',cur,body) INTO STRICT j FROM snapshots WHERE ref='test-A' and kind='PRE_GRANT';
 amount:=(select (start_state#>>'{profile,resources,gold}')::bigint from witness);
 PERFORM pg_temp.check_ok((j#>>'{profile,resources,gold}')::bigint=amount+17+100,'paid B missing');
 PERFORM check_state(u,'s002:g1',cur,j);
END $$;
SELECT 'PASS later claimed B retained exactly once in PRE_GRANT target';
CREATE FUNCTION pg_temp.reject_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'OFFLINE'; END $$;
CREATE TRIGGER offline BEFORE INSERT ON support_messages FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_message();
SELECT command('00000000-0000-4000-8000-000000000001',gen_random_uuid(),'CANCEL',jsonb_build_object('case_id',id,'reason','internal-only-fixture')) IS NOT NULL
FROM cases WHERE status='SUBMITTED';
DROP TRIGGER offline ON support_messages;
DO $$
DECLARE a uuid:='00000000-0000-4000-8000-000000000001'; t uuid:='10000000-0000-4000-8000-000000000001'; n bigint; id1 uuid;
BEGIN
 PERFORM pg_temp.check_ok((select count(*) from outbox where status='FAILED')=1,'missing retry');
 PERFORM history(a,t,true);
 SELECT count(*) INTO n FROM support_messages;
 PERFORM history(a,t,true);
 PERFORM pg_temp.check_ok(n=(select count(*) from support_messages) and
  (select count(*) from outbox where attempts=2 and status='SENT')=1 and not exists(select from support_messages where body like '%internal-only-fixture%'),'notification');
 SELECT id INTO id1 FROM cases LIMIT 1;
 BEGIN
  UPDATE events SET reason='tampered' where subject=id1;
  PERFORM pg_temp.check_ok(not verify_history(id1),'tamper missed');
  RAISE EXCEPTION 'REVERT';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
END $$;
SELECT 'PASS retry notification once, internal reason private, audit integrity';
-- Legitimate paid lot created after A. Exercise a new lot independently of the pre-existing legacy lot.
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation)
 SELECT 'test-C',id::text,'gem_chest','[{"reward_type":"currency","reward_id":"gems","quantity":100}]','consumable','s002',1 FROM users;
SELECT pg_temp.fulfill('test-C',repeat('c',64),'gem_chest');
DO $$
DECLARE u uuid:=(select id from users); j jsonb:=state_of(u,'s002:g1'); k jsonb; w wallet_state; lot bigint;
BEGIN
 INSERT INTO gem_lots(lot_id,user_id,original_user_id,target_server_id,target_generation,grant_id,lot_kind,source,purchase_order_id,
  token_hash,gross_qty,remaining_qty,entitled_at_ms)
 VALUES((select coalesce(max(lot_id),0)+1 from gem_lots),u::text,u::text,'s002',1,'purchase:'||repeat('c',64)||':0','paid','purchase','test-C',repeat('c',64),100,100,123)
 RETURNING lot_id INTO lot;
 UPDATE wallet_state SET paid_gems=paid_gems+100,revision=revision+1 WHERE user_id=u::text and target_server_id='s002'
  and target_generation=1 and asset_id='gems' RETURNING * INTO STRICT w;
 INSERT INTO gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,entry_type,lot_id,delta_paid,
  gross_amount,net_wallet_amount,paid_after,free_after,debt_after,mode)
 VALUES('test-C-credit',1,u::text,'s002',1,'grant_paid',lot,100,100,100,w.paid_gems,w.free_gems,0,'enforce');
 UPDATE storage SET value=value||'{"claimed_at_ms":123,"asset_changes":[{"type":"resource","id":"gems","delta":100}]}'::jsonb
 WHERE user_id=u and collection='player_mail' and key='s002:g1:test-C';
 k:=jsonb_set(j,'{profile,resources,gems}',to_jsonb((j#>>'{profile,resources,gems}')::bigint+100));
 PERFORM log_economy.apply_operation_with_rule('test:paid',u,'s002:g1','fixture','credit',delta(j,k),'{}','fixture');
 UPDATE storage SET value=jsonb_set(value,'{resources}',k#>'{profile,resources}'),version=md5(random()::text)
 WHERE user_id=u and collection='player_profiles' and key='s002:g1:main';
 j:=state_of(u,'s002:g1');
 SELECT paid_target(u,'s002:g1',j,body) INTO STRICT k FROM snapshots WHERE ref='test-A' AND kind='PRE_GRANT';
 PERFORM pg_temp.check_ok((k#>>'{profile,resources,gems}')::bigint=(select (start_state#>>'{profile,resources,gems}')::bigint+100 from witness)
  AND (k->'lots'->lot::text->>'remaining')::bigint=100,'paid lot lost');
 BEGIN
  UPDATE gem_lots SET revoked_qty=1,remaining_qty=remaining_qty-1 WHERE lot_id=lot;
  PERFORM paid_target(u,'s002:g1',state_of(u,'s002:g1'),body) FROM snapshots WHERE ref='test-A' AND kind='PRE_GRANT';
  RAISE EXCEPTION 'revoked lot accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'LOT_REVIEW' THEN RAISE; END IF; END;
END $$;
SELECT 'PASS later paid Gem lot retained and partial revocation blocked';
-- New A2 has an unclaimed Gem-only mail. B2 is valid and must stay claimable.
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,verified_quantity)
 SELECT 'test-A2',user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,1 FROM monetization_purchase_orders WHERE id='test-C';
SELECT pg_temp.fulfill('test-A2',repeat('d',64),'gem_chest');
UPDATE storage SET value=value-'claimed_at_ms' WHERE collection='player_mail' and key='s002:g1:test-A2';
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,verified_quantity)
 SELECT 'test-B2',user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,1 FROM monetization_purchase_orders WHERE id='test-C';
SELECT pg_temp.fulfill('test-B2',repeat('e',64),'gem_chest');
SELECT pg_temp.move_gold(7);
SELECT c271_apply_order_revocation(jsonb_build_object('event_key','test-A2-revoked','source','admin','purchase_order_id','test-A2',
 'token_hash',repeat('d',64),'revoked_qty',1,'actor','fixture'))->>'status';
DO $$
DECLARE u uuid:=(select id from users); a uuid:='00000000-0000-4000-8000-000000000001'; r uuid:='00000000-0000-4000-8000-000000000002';
 arg jsonb:=jsonb_build_object('ticket','10000000-0000-4000-8000-000000000001','reason','void test');
 j jsonb; orig jsonb:=state_of(u,'s002:g1'); proof text:=evidence(u,'s002:g1'); i int;
BEGIN
 PERFORM pg_temp.check_ok(cancelled_unclaimed(u,'s002:g1','test-A2'),'cancellation evidence');
 j:=command(a,gen_random_uuid(),'OPEN',arg||jsonb_build_object('owner',u,'order','test-A2','kind','PRE_CHECKOUT','scope','s002:g1'));
 FOR i IN 1..2 LOOP
  IF i=2 THEN
   j:=command(a,gen_random_uuid(),'UNDO',arg||jsonb_build_object('parent',j->>'case_id'));
   BEGIN
    INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,verified_quantity)
     SELECT 'after-apply',user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,1 FROM monetization_purchase_orders WHERE id='test-C';
    PERFORM pg_temp.fulfill('after-apply',repeat('9',64),'gem_chest');
    PERFORM pg_temp.check_ok(command(a,gen_random_uuid(),'PREVIEW',j||arg)->>'error'='UNDO_CONFLICT','new order overwritten');
    PERFORM pg_temp.check_ok(exists(select from monetization_purchase_orders where id='after-apply' and status='fulfilled'),'post apply order missing');
    RAISE EXCEPTION 'REVERT';
   EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'REVERT' THEN RAISE; END IF; END;
  END IF;
  j:=command(a,gen_random_uuid(),'PREVIEW',j||arg);
  PERFORM pg_temp.check_ok(j->>'status'='WAITING_APPROVAL',coalesce(j->>'error','preview'));
  PERFORM pg_temp.check_ok(j#>'{summary,excluded_orders}'?'test-A2' AND NOT j#>'{summary,excluded_orders}'?'test-B2','exclusion decision');
  j:=command(r,gen_random_uuid(),'APPROVE',j||arg);
  j:=command(a,gen_random_uuid(),'APPLY',j||arg);
  PERFORM pg_temp.check_ok(j->>'status'='VERIFIED' AND evidence(u,'s002:g1')=proof,coalesce(j->>'error','void apply'));
  IF i=1 THEN PERFORM pg_temp.check_ok((state_of(u,'s002:g1')#>>'{profile,resources,gold}')::bigint=(orig#>>'{profile,resources,gold}')::bigint-7,'target mismatch'); END IF;
 END LOOP;
 PERFORM pg_temp.check_ok(orig=state_of(u,'s002:g1'),'undo void');
END $$;
SELECT 'PASS Undo refuses to overwrite a newer fulfilled order';
SELECT 'PASS C271 revoke A2, B2 valid, admin force, Apply and Undo';
-- The account has a genuine 30d entitlement in this copy. Add one synthetic permanent entitlement before HTTP rollback.
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,verified_quantity)
 SELECT 'test-permanent',id::text,'remove_ads_permanent','[{"reward_type":"entitlement","reward_id":"no_ads_seconds","quantity":3153600000}]','consumable','s002',1,1 FROM users;
DO $$
DECLARE u uuid:=(select id from users); t text:=repeat('f',64); o text:='test-permanent';
BEGIN
 PERFORM pg_temp.check_ok(exists(select from monetization_purchases where user_id=u::text and target_server_id='s002' and target_generation=1
  and product_id='remove_ads_30d' and granted_seconds=2592000 and status='consumed'),'30d fixture');
 INSERT INTO store_receipt_reservations(token_hash,order_id,user_id,target_server_id,target_generation) VALUES(t,o,u::text,'s002',1);
 UPDATE storage SET value=jsonb_set(value,'{owned_iap_products}',coalesce(value->'owned_iap_products','[]')||'["remove_ads_permanent"]'::jsonb)
  WHERE collection='player_profiles' and user_id=u and key='s002:g1:main';
 INSERT INTO storage(collection,key,user_id,value,version,read,write)
 VALUES('player_purchase_grants','s002:g1:'||t,u,'{"product_id":"remove_ads_permanent","delivery":"direct"}','test',0,0);
 INSERT INTO monetization_purchases(id,request_id,user_id,platform,product_id,purchase_token_hash,order_id,status,purchase_order_id,target_server_id,target_generation,granted_seconds)
 VALUES(910000,o,u::text,'android','remove_ads_permanent',t,o,'consumed',o,'s002',1,3153600000);
 UPDATE monetization_purchase_orders SET status='fulfilled',purchase_token_hash=t,fulfilled_at=now(),checkout_state='CLOSED' WHERE id=o;
 PERFORM c271_refresh_no_ads(u::text,'s002',1,NULL);
 PERFORM pg_temp.check_ok(exists(select from player_monetization_entitlements where user_id=u::text and target_server_id='s002' and target_generation=1
  and no_ads_expires_at>now()+interval '99 years' and last_product_id='remove_ads_permanent'),'permanent fixture');
END $$;
-- Two claimed daily installments and one still claimable. Preserve the original schedule and delivery IDs.
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation,verified_quantity)
 SELECT 'test-daily',id::text,'weekly_card','[{"reward_type":"currency","reward_id":"gold","quantity":10,"metadata":{"daily_pack_days":7}}]','consumable','s002',1,1 FROM users;
DO $$
DECLARE u uuid:=(select id from users); t text:=repeat('7',64); o text:='test-daily'; k text; src text; idx int;
BEGIN
 INSERT INTO store_receipt_reservations(token_hash,order_id,user_id,target_server_id,target_generation) VALUES(t,o,u::text,'s002',1);
 UPDATE storage SET value=jsonb_set(value,'{daily_packs}',coalesce(value->'daily_packs','{}')||
  jsonb_build_object('weekly_card',jsonb_build_object('grant_id',t,'duration_days',7,'last_claim_day',2,
  'started_at_ms',100,'expires_at_ms',604800100,'rewards','[{"reward_type":"currency","reward_id":"gold","quantity":10}]'::jsonb)))
  WHERE user_id=u AND collection='player_profiles' AND key='s002:g1:main';
 INSERT INTO storage(collection,key,user_id,value,version,read,write)
 VALUES('player_purchase_grants','s002:g1:'||t,u,'{"product_id":"weekly_card","delivery":"direct"}','test',0,0);
 INSERT INTO monetization_purchases(id,request_id,user_id,platform,product_id,purchase_token_hash,order_id,status,purchase_order_id,target_server_id,target_generation)
 VALUES(910001,o,u::text,'android','weekly_card',t,o,'consumed',o,'s002',1);
 UPDATE monetization_purchase_orders SET status='fulfilled',purchase_token_hash=t,fulfilled_at=now(),checkout_state='CLOSED' WHERE id=o;
 FOR idx IN 0..2 LOOP
  src:='daily_pack:'||t||':'||idx; k:='s002:g1:daily'||idx;
  INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
  ('player_mail_deliveries',k,u,jsonb_build_object('source_id',src),'test',0,0),
  ('player_mail',k,u,jsonb_build_object('source_type','daily_pack','source_id',src,'claimed_at_ms',CASE WHEN idx<2 THEN 123 ELSE NULL END,
   'asset_changes',CASE WHEN idx<2 THEN '[{"type":"resource","id":"gold","delta":10}]'::jsonb ELSE '[]' END,
   'attachments','[{"type":"resource","id":"gold","amount":10}]'::jsonb),'test',0,0);
 END LOOP;
END $$;
SELECT pg_temp.move_gold(20);
DO $$
DECLARE u uuid:=(select id from users); cur jsonb:=state_of(u,'s002:g1'); k jsonb;
BEGIN
 SELECT paid_target(u,'s002:g1',cur,body) INTO STRICT k FROM snapshots WHERE ref='test-A' AND kind='PRE_GRANT';
 PERFORM pg_temp.check_ok((k#>>'{profile,resources,gold}')::bigint=(select (start_state#>>'{profile,resources,gold}')::bigint+17+100+20 from witness),'wrong period total');
 PERFORM check_state(u,'s002:g1',cur,k);
 BEGIN
  UPDATE storage SET value='{}' WHERE user_id=u AND collection='player_mail_deliveries' AND key='s002:g1:daily1';
  PERFORM paid_target(u,'s002:g1',cur,body) FROM snapshots WHERE ref='test-A' AND kind='PRE_GRANT';
  RAISE EXCEPTION 'period without receipt accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'PERIOD_REVIEW' THEN RAISE; END IF; END;
END $$;
SELECT 'PASS two claimed periods retained, third unclaimed, missing period proof blocked';
BEGIN;
CREATE FUNCTION pg_temp.break_capture() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'capture unavailable'; END $$;
CREATE TRIGGER test_skip_image BEFORE INSERT ON snapshots FOR EACH ROW EXECUTE FUNCTION pg_temp.break_capture();
INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation)
 SELECT 'test-capture-error',user_id,product_id,reward_snapshot,fulfillment_type,target_server_id,target_generation
 FROM monetization_purchase_orders WHERE id='test-A';
SELECT pg_temp.fulfill('test-capture-error',repeat('8',64));
SELECT pg_temp.check_ok((select count(*)=2 from capture_errors where ref='test-capture-error')
 AND NOT EXISTS(select from snapshots where ref='test-capture-error')
 AND EXISTS(select from monetization_purchase_orders where id='test-capture-error' and status='fulfilled'),'delivery blocked by failed capture');
ROLLBACK;
SELECT 'PASS failed capture preserves payment without synthetic anchor, unknown field and tower change blocked';
