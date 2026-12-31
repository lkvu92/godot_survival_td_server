-- C379. Explicit enrolment only. No historical reconstruction.
BEGIN;
CREATE SCHEMA IF NOT EXISTS c379;
REVOKE ALL ON SCHEMA c379 FROM PUBLIC;
SET LOCAL search_path=c379,pg_catalog,public;
SET LOCAL timezone='UTC';
-- Shares admission with gameplay, payment recovery, account linking and sweep workers.
ALTER TABLE public.account_link_state ADD COLUMN IF NOT EXISTS c379_epoch uuid;
CREATE TABLE IF NOT EXISTS enrollment(
 owner_id uuid, realm text, gen integer CHECK(gen>0), enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(owner_id,realm,gen));
CREATE TABLE IF NOT EXISTS staff(actor uuid PRIMARY KEY, permissions text[] NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner_id uuid NOT NULL, scope text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('PRE_CHECKOUT','PRE_GRANT','PRE_APPLY')),
 ref text NOT NULL, captured timestamptz NOT NULL DEFAULT clock_timestamp(),
 body jsonb NOT NULL, UNIQUE(owner_id,scope,kind,ref));
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS schema_version integer NOT NULL DEFAULT 1;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS seal text;
CREATE TABLE IF NOT EXISTS capture_errors(
 owner_id uuid NOT NULL, scope text NOT NULL, kind text NOT NULL, ref text NOT NULL,
 failed_at timestamptz NOT NULL DEFAULT clock_timestamp(), cause text NOT NULL,
 PRIMARY KEY(owner_id,scope,kind,ref));
CREATE TABLE IF NOT EXISTS retired_anchors(
 snap bigint PRIMARY KEY REFERENCES snapshots, retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor text NOT NULL DEFAULT session_user, reason text NOT NULL CHECK(length(btrim(reason))>=3),
 stream uuid NOT NULL, revision bigint NOT NULL, digest text NOT NULL);
CREATE TABLE IF NOT EXISTS staging(
 tx bigint, owner_id uuid, scope text, captured timestamptz NOT NULL, body jsonb NOT NULL,
 PRIMARY KEY(tx,owner_id,scope));
CREATE TABLE IF NOT EXISTS cases(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket text NOT NULL, snap bigint NOT NULL REFERENCES snapshots,
 initiator uuid NOT NULL, reason text NOT NULL, forced boolean NOT NULL, submitted timestamptz NOT NULL DEFAULT clock_timestamp(),
 parent uuid REFERENCES cases, status text NOT NULL DEFAULT 'SUBMITTED', plan uuid, backup bigint REFERENCES snapshots, result_hash text);
CREATE UNIQUE INDEX IF NOT EXISTS one_undo ON cases(parent) WHERE status IN ('VERIFIED','UNDONE');
CREATE TABLE IF NOT EXISTS plans(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject uuid REFERENCES cases NOT NULL,
 author uuid NOT NULL, created timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
 digest text NOT NULL, summary jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS events(
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subject uuid REFERENCES cases NOT NULL,
 actor uuid NOT NULL, action text NOT NULL, at_time timestamptz NOT NULL DEFAULT clock_timestamp(),
 request_id uuid NOT NULL, payload_hash text NOT NULL, reason text NOT NULL, detail jsonb NOT NULL,
 UNIQUE(actor,request_id));
CREATE TABLE IF NOT EXISTS event_chain(
 seq bigint PRIMARY KEY REFERENCES events, subject uuid NOT NULL, previous text NOT NULL, fingerprint text NOT NULL);
CREATE INDEX IF NOT EXISTS by_chain ON event_chain(subject,seq);
CREATE TABLE IF NOT EXISTS outbox(
 event_id bigint PRIMARY KEY REFERENCES events, status text NOT NULL DEFAULT 'QUEUED', attempts integer NOT NULL DEFAULT 0);
CREATE OR REPLACE FUNCTION digest_json(j jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT encode(sha256(convert_to(j::text,'UTF8')),'hex')
$$;
CREATE OR REPLACE FUNCTION snapshot_seal(a snapshots) RETURNS text LANGUAGE sql STABLE
SET search_path=pg_catalog,c379 SET timezone='UTC' AS $$
 SELECT digest_json(to_jsonb(a)-'seal')
$$;
CREATE OR REPLACE FUNCTION seal_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,c379 AS $$
BEGIN
 NEW.seal:=snapshot_seal(NEW);
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS seal_before_capture ON snapshots;
CREATE TRIGGER seal_before_capture BEFORE INSERT ON snapshots FOR EACH ROW EXECUTE FUNCTION seal_snapshot();
CREATE OR REPLACE FUNCTION seal_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379 SET timezone='UTC' AS $$
DECLARE prior text;
BEGIN
 SELECT fingerprint INTO prior FROM event_chain WHERE subject=new.subject ORDER BY seq DESC LIMIT 1;
 prior:=coalesce(prior,'ROOT');
 INSERT INTO event_chain VALUES(new.seq,new.subject,prior,digest_json(jsonb_build_array(prior,to_jsonb(new))));
 RETURN new;
END $$;
DROP TRIGGER IF EXISTS seal ON events;
CREATE TRIGGER seal AFTER INSERT ON events FOR EACH ROW EXECUTE FUNCTION seal_event();
CREATE OR REPLACE FUNCTION verify_history(subject_id uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,c379 SET timezone='UTC' AS $$
 WITH audit AS (
 SELECT e.seq,c.previous,c.fingerprint,lag(c.fingerprint,1,'ROOT') over(order by e.seq) expected,
 digest_json(jsonb_build_array(c.previous,to_jsonb(e))) actual FROM events e
 LEFT JOIN event_chain c ON c.seq=e.seq and c.subject=e.subject WHERE e.subject=subject_id)
 SELECT count(*)>0 AND bool_and(previous is not distinct from expected AND fingerprint is not distinct from actual)
 AND count(*)=(select count(*) from event_chain where subject=subject_id) FROM audit
$$;
CREATE OR REPLACE FUNCTION state_of(u uuid,s text) RETURNS jsonb LANGUAGE sql VOLATILE
SET search_path=pg_catalog,public,c379 AS $$
 SELECT jsonb_build_object(
 'unclassified',exists(select from storage t cross join lateral jsonb_object_keys(t.value) attr
    where t.user_id=u and t.key in (s||':main',s||':items',s||':states') and
      ((t.collection='player_inventory' and attr not in ('items','_iap_reward_ids','_monetization_reward_ids','_store_receipts','_talent_reroll_receipts','_talisman_request_ids')) or
       (t.collection='player_heroes' and attr<>'heroes') or
       (t.collection='player_profiles' and attr not in (
        'exp','level','resources','elements','talent_tier','breakthrough','main_element','stage_grades','unlocked_arcs',
        'unlocked_laws','element_sources','feature_unlocks','unlocked_stages','element_affinities','completed_stage_levels',
        'next_level_exp','talent_score','comprehension_points','combat_power','affinity_flags','avatar_url','daily_packs','display_name',
        'first_purchased_iap_products','gameplay_boosts','generation','hero_domains','iap_entitlements','_iap_reward_ids',
        'last_stamina_update','meridian','meridian_progress','_monetization_reward_ids','name_changes_used','_progression_run_ids',
        'progression_version','ruins_grades','server_id','stamina','stamina_purchase_day','stamina_purchases_today','than_luan',
        'vip','vip_exp','owned_iap_products')))),
 'secondary_guard',digest_json(jsonb_build_array(
   (select jsonb_agg(to_jsonb(n) order by node_id) from player_meridian_nodes n where n.user_id::text=u::text),
   (select jsonb_agg(to_jsonb(d) order by hero_id) from player_hero_domains d where d.user_id::text=u::text),
   (select jsonb_build_array(value->'affinity_flags',value->'gameplay_boosts',value->'hero_domains',value->'meridian',
     value->'meridian_progress',value->'progression_version',value->'ruins_grades',value->'than_luan')
    from storage where user_id=u and collection='player_profiles' and key=s||':main'),
   (select jsonb_agg(jsonb_build_array(collection,key,value) order by collection,key) from storage
     where user_id=u and starts_with(key,s||':') and collection not in ('player_profiles','player_inventory','player_heroes',
      'player_identity','player_item_requests','player_combat_items','player_mail','player_mail_deliveries','player_purchase_grants',
      'player_stage_runs','player_daily_checkin','player_event_progress','weekly_leaderboard_claims')))),
 'allocation_guard',(select digest_json(jsonb_agg(to_jsonb(x) order by x.allocation_id)) from asset_debt_allocations x
    where x.user_id::text=u::text and x.target_server_id||':g'||x.target_generation=s),
 'link_guard',(select digest_json(jsonb_agg(jsonb_build_array(loser_id,winner_id,intent_id) order by loser_id))
    from account_link_archives where loser_id=u or winner_id=u),
 'claim_guard',(select digest_json(jsonb_agg(jsonb_build_array(collection,key,value) order by collection,key)) from storage
  where user_id=u and starts_with(key,s||':') and collection in ('player_daily_checkin','player_event_progress','weekly_leaderboard_claims')),
 'profile',(select jsonb_object_agg(f.key,f.value) from storage t cross join lateral jsonb_each(t.value) f
 where t.user_id=u and t.key=s||':main' and collection='player_profiles' and f.key in
 ('exp','level','resources','elements','talent_tier','breakthrough','main_element','stage_grades','unlocked_arcs',
 'unlocked_laws','element_sources','feature_unlocks','unlocked_stages','element_affinities','completed_stage_levels',
 'next_level_exp','talent_score','comprehension_points','combat_power')),
 'items',(select value->'items' from storage where user_id=u and key=s||':items' and collection='player_inventory'),
 'heroes',(select value->'heroes' from storage where user_id=u and key=s||':states' and collection='player_heroes'),
 'mail',coalesce((select jsonb_object_agg(key,jsonb_build_array(value->'claimed_at_ms',value->'source_type'))
 from storage where user_id=u and starts_with(key,s||':') and collection='player_mail' and value->>'source_type' in ('purchase','daily_pack','growth_fund')),'{}'),
 'orders',coalesce((select jsonb_object_agg(id,status) from monetization_purchase_orders
 where user_id=u::text and target_server_id||':g'||target_generation=s),'{}'),
 'refunds',coalesce((select jsonb_object_agg(r.case_id,digest_json(to_jsonb(r))) from refund_cases r
 where r.user_id::text=u::text and target_server_id||':g'||target_generation=s),'{}'),
 'lots',coalesce((select jsonb_object_agg(l.lot_id::text,jsonb_build_object(
    'kind',l.lot_kind,'remaining',l.remaining_qty,'spent',l.spent_qty,
    'proof',digest_json(to_jsonb(l)-'remaining_qty'-'spent_qty'),
    'net',coalesce(g.net,0)))
   from gem_lots l left join (
     select lot_id,sum(delta_paid+delta_free) net from gem_ledger where user_id=u::text
      and target_server_id||':g'||target_generation=s and asset_id='gems'
      and entry_type in ('spend','admin_rollback') group by lot_id
   ) g using(lot_id) where l.user_id=u::text and l.target_server_id||':g'||l.target_generation=s and l.asset_id='gems'),'{}'),
 'wallet',(select digest_json(jsonb_agg(to_jsonb(w)-'updated_at'-'revision'-'paid_gems'-'free_gems' order by asset_id)) from wallet_state w where
 w.user_id=u::text and target_server_id||':g'||target_generation=s))
$$;
CREATE OR REPLACE FUNCTION checkout() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,c379 AS $$
DECLARE s text:=new.target_server_id||':g'||new.target_generation;
BEGIN
 IF EXISTS(select from enrollment where owner_id::text=new.user_id and realm=new.target_server_id and gen=new.target_generation and enabled) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(new.user_id||s,379));
  BEGIN
   INSERT INTO snapshots(owner_id,scope,kind,ref,body)
   VALUES(new.user_id::uuid,s,'PRE_CHECKOUT',new.id,state_of(new.user_id::uuid,s) #- ARRAY['orders',new.id]);
  EXCEPTION WHEN OTHERS THEN
   INSERT INTO capture_errors(owner_id,scope,kind,ref,cause) VALUES(new.user_id::uuid,s,'PRE_CHECKOUT',new.id,SQLSTATE) ON CONFLICT DO NOTHING;
  END;
 END IF;
 RETURN new;
END $$;
DROP TRIGGER IF EXISTS c379_checkout ON monetization_purchase_orders;
CREATE TRIGGER c379_checkout AFTER INSERT ON monetization_purchase_orders FOR EACH ROW EXECUTE FUNCTION checkout();

-- Save the first preimage even if Nakama sorts profile writes before the marker.
CREATE OR REPLACE FUNCTION stage_grant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,c379 AS $$
DECLARE s text:=split_part(new.key,':',1)||':'||split_part(new.key,':',2);
BEGIN
 IF NOT EXISTS(select from enrollment where owner_id=new.user_id and realm||':g'||gen=s and enabled) THEN RETURN new; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(new.user_id::text||s,379));
 IF NOT EXISTS(select from staging where tx=txid_current() and owner_id=new.user_id and scope=s)
 AND EXISTS(select from monetization_purchase_orders where user_id=new.user_id::text and target_server_id||':g'||target_generation=s
 and status not in ('fulfilled','cancelled','failed','expired','refunded','voided')) THEN
  BEGIN
   INSERT INTO staging VALUES(txid_current(),new.user_id,s,clock_timestamp(),state_of(new.user_id,s));
  EXCEPTION WHEN OTHERS THEN
   -- Never take a second image after an earlier write in this batch.
   INSERT INTO staging VALUES(txid_current(),new.user_id,s,clock_timestamp(),jsonb_build_object('capture_error',SQLSTATE));
  END;
 END IF;
 RETURN new;
END $$;
CREATE OR REPLACE FUNCTION finish_grant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,c379 AS $$
DECLARE batch staging; order_ref text;
BEGIN
 SELECT st.* INTO batch FROM staging st WHERE st.tx=txid_current() and st.owner_id=new.user_id
  and starts_with(new.key,st.scope||':');
 IF NOT FOUND THEN RETURN new; END IF;
 SELECT r.order_id INTO order_ref FROM staging st
 JOIN store_receipt_reservations r ON r.user_id::text=st.owner_id::text and r.target_server_id||':g'||r.target_generation=st.scope
 WHERE st.tx=txid_current() and st.owner_id=new.user_id and new.key=st.scope||':'||r.token_hash;
 IF NOT FOUND THEN RETURN new; END IF;
 BEGIN
  IF batch.body?'capture_error' THEN RAISE EXCEPTION 'CAPTURE_FAILED'; END IF;
  INSERT INTO snapshots(owner_id,scope,kind,ref,captured,body)
  VALUES(batch.owner_id,batch.scope,'PRE_GRANT',order_ref,batch.captured,batch.body);
 EXCEPTION WHEN OTHERS THEN
  INSERT INTO capture_errors(owner_id,scope,kind,ref,cause)
  VALUES(batch.owner_id,batch.scope,'PRE_GRANT',order_ref,coalesce(batch.body->>'capture_error',SQLSTATE)) ON CONFLICT DO NOTHING;
 END;
 RETURN new;
END $$;
CREATE OR REPLACE FUNCTION clean_stage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,c379 AS $$
BEGIN DELETE FROM staging WHERE tx=new.tx AND owner_id=new.owner_id AND scope=new.scope; RETURN NULL; END $$;
DROP TRIGGER IF EXISTS c379_stage ON storage;
CREATE TRIGGER c379_stage BEFORE INSERT OR UPDATE ON storage FOR EACH ROW WHEN (new.key like '%:g%:%') EXECUTE FUNCTION stage_grant();
DROP TRIGGER IF EXISTS c379_marker ON storage;
CREATE TRIGGER c379_marker AFTER INSERT ON storage FOR EACH ROW WHEN (new.collection='player_purchase_grants') EXECUTE FUNCTION finish_grant();
DROP TRIGGER IF EXISTS c379_cleanup ON staging;
CREATE CONSTRAINT TRIGGER c379_cleanup AFTER INSERT ON staging DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION clean_stage();
CREATE OR REPLACE FUNCTION assets(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT log_economy.inventory_asset_map(jsonb_build_object('items',j->'items')) ||
 jsonb_build_object('currency',j#>'{profile,resources}',
 'progression',jsonb_build_object('level',j#>'{profile,level}','exp',j#>'{profile,exp}'),
 'hero',coalesce((select jsonb_object_agg(h->>'hero_id',1) from jsonb_array_elements(j->'heroes') h),'{}'))
$$;
CREATE OR REPLACE FUNCTION delta(a jsonb,b jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,c379 AS $$
 WITH src AS (select x.key typ,y.key id,y.value::bigint qty from jsonb_each(assets(a)) x cross join lateral jsonb_each_text(x.value) y),
 dst AS (select x.key typ,y.key id,y.value::bigint qty from jsonb_each(assets(b)) x cross join lateral jsonb_each_text(x.value) y)
 SELECT coalesce(jsonb_agg(jsonb_build_object('asset_type',typ,'asset_id',id,
 'expected_balance',coalesce(src.qty,0),'delta',coalesce(dst.qty,0)-coalesce(src.qty,0)) order by typ,id),'[]')
 FROM src full join dst using(typ,id) where coalesce(src.qty,0)<>coalesce(dst.qty,0)
$$;
-- Replay only the recorded net change, never reissue mail or call Store fulfillment.
CREATE OR REPLACE FUNCTION reconcile_lots(u uuid,s text,cur jsonb,dest jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,c379,public AS $$
DECLARE w wallet_state; paid bigint; free bigint;
BEGIN
 IF cur->'wallet' IS DISTINCT FROM dest->'wallet' OR jsonb_typeof(dest->'lots') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'WALLET_REVIEW'; END IF;
 SELECT * INTO w FROM wallet_state WHERE user_id=u::text AND target_server_id||':g'||target_generation=s AND asset_id='gems' FOR UPDATE;
 IF NOT FOUND THEN
  IF cur->'lots'<>'{}' OR dest->'lots'<>'{}' OR cur#>'{profile,resources,gems}' IS DISTINCT FROM dest#>'{profile,resources,gems}'
  THEN RAISE EXCEPTION 'WALLET_REVIEW'; END IF;
  RETURN;
 END IF;
 SELECT coalesce(sum((value->>'remaining')::bigint) FILTER(where value->>'kind'='paid'),0),
        coalesce(sum((value->>'remaining')::bigint) FILTER(where value->>'kind'<>'paid'),0)
 INTO paid,free FROM jsonb_each(cur->'lots');
 IF paid<>w.paid_gems OR free<>w.free_gems OR paid+free IS DISTINCT FROM (cur#>>'{profile,resources,gems}')::bigint
 OR (select coalesce(sum((value->>'remaining')::bigint),0) from jsonb_each(dest->'lots'))
 IS DISTINCT FROM (dest#>>'{profile,resources,gems}')::bigint THEN RAISE EXCEPTION 'WALLET_REVIEW'; END IF;
 IF EXISTS(select from jsonb_each(cur->'lots') x full join jsonb_each(dest->'lots') y using(key)
   where x.value IS NULL OR y.value IS NULL OR x.value->'proof' IS DISTINCT FROM y.value->'proof'
   OR (x.value->>'spent')::bigint+(x.value->>'net')::bigint<>(y.value->>'spent')::bigint+(y.value->>'net')::bigint
   OR (x.value->>'remaining')::bigint+(x.value->>'spent')::bigint<>(y.value->>'remaining')::bigint+(y.value->>'spent')::bigint)
 THEN RAISE EXCEPTION 'LOT_REVIEW'; END IF;
END $$;
CREATE OR REPLACE FUNCTION compensate_gems(u uuid,s text,cur jsonb,dest jsonb,operation uuid) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,c379,public AS $$
DECLARE w wallet_state; x record; amount bigint; paid bigint; free bigint; n int:=0;
BEGIN
 IF cur->'lots'=dest->'lots' THEN RETURN; END IF;
 PERFORM reconcile_lots(u,s,cur,dest);
 SELECT * INTO STRICT w FROM wallet_state WHERE user_id=u::text AND target_server_id||':g'||target_generation=s AND asset_id='gems' FOR UPDATE;
 FOR x IN select * from jsonb_each(dest->'lots') order by key::bigint LOOP
  amount:=(x.value->>'remaining')::bigint-(cur->'lots'->x.key->>'remaining')::bigint;
  IF amount=0 THEN CONTINUE; END IF;
  paid:=CASE WHEN x.value->>'kind'='paid' THEN amount ELSE 0 END;
  free:=amount-paid;
  UPDATE gem_lots SET remaining_qty=remaining_qty+amount,spent_qty=spent_qty-amount WHERE lot_id=x.key::bigint
   AND user_id=u::text AND target_server_id=w.target_server_id AND target_generation=w.target_generation
   AND asset_id='gems' AND remaining_qty=(cur->'lots'->x.key->>'remaining')::bigint
   AND spent_qty=(cur->'lots'->x.key->>'spent')::bigint;
  IF NOT FOUND THEN RAISE EXCEPTION 'LOT_CHANGED'; END IF;
  w.paid_gems:=w.paid_gems+paid; w.free_gems:=w.free_gems+free; n:=n+1;
  INSERT INTO gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,asset_id,entry_type,lot_id,
   delta_paid,delta_free,gross_amount,net_wallet_amount,paid_after,free_after,debt_after,mode,policy_version,actor,metadata)
  VALUES('c379:'||operation,n,u::text,w.target_server_id,w.target_generation,'gems','admin_rollback',x.key::bigint,
   paid,free,abs(amount),amount,w.paid_gems,w.free_gems,w.refund_debt_gems,'enforce',w.policy_version,'c379',
   jsonb_build_object('case_id',operation,'scope',s));
 END LOOP;
 UPDATE wallet_state SET paid_gems=w.paid_gems,free_gems=w.free_gems,revision=revision+1,updated_at=clock_timestamp()
 WHERE user_id=u::text AND target_server_id=w.target_server_id AND target_generation=w.target_generation AND asset_id='gems';
END $$;
-- Only a complete, settled cancellation of an unclaimed, Gem-only order can be proven neutral here.
CREATE OR REPLACE FUNCTION cancelled_unclaimed(u uuid,s text,oid_ref text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,c379,public AS $$
 SELECT EXISTS(
 SELECT FROM monetization_purchase_orders o JOIN refund_cases r ON r.purchase_order_id=o.id AND r.token_hash=o.purchase_token_hash
  AND r.user_id=o.user_id AND r.target_server_id=o.target_server_id AND r.target_generation=o.target_generation
 JOIN monetization_purchases p ON p.purchase_order_id=o.id AND p.user_id=o.user_id AND p.purchase_token_hash=o.purchase_token_hash
  AND p.target_server_id=o.target_server_id AND p.target_generation=o.target_generation AND p.product_id=o.product_id
 JOIN store_purchase_voids v ON v.token_hash=o.purchase_token_hash
 JOIN storage m ON m.user_id=u AND m.collection='player_mail' AND starts_with(m.key,s||':') AND m.value->>'source_id'='purchase:'||o.purchase_token_hash
 WHERE o.user_id=u::text AND o.target_server_id||':g'||o.target_generation=s AND o.id=oid_ref AND p.status='voided'
 AND r.status='settled' AND r.mode_applied='enforce' AND r.asset_id='gems' AND NOT r.disputed
 AND r.verified_revoked_qty=r.original_order_qty AND r.applied_revoked_qty=r.original_order_qty AND r.original_order_qty=o.verified_quantity
 AND r.debt_created_gems=0 AND r.unpaid_debt_gems=0 AND r.reclaimed_wallet_gems=0 AND r.gross_granted_gems=0
 AND r.reversed_offset_gems=0 AND r.unclaimed_cancelled_gems>0 AND p.granted_seconds=0
 AND jsonb_array_length(o.reward_snapshot)=1 AND o.reward_snapshot#>>'{0,reward_id}'='gems'
 AND (o.reward_snapshot#>>'{0,quantity}')::bigint=r.unclaimed_cancelled_gems
 AND jsonb_array_length(m.value->'attachments')=1 AND m.value#>>'{attachments,0,id}'='gems'
 AND (m.value#>>'{attachments,0,amount}')::bigint=r.unclaimed_cancelled_gems
 AND m.value->>'claimed_at_ms' IS NULL AND (m.value->>'expires_at_ms')::bigint<=extract(epoch from clock_timestamp())*1000
 AND NOT EXISTS(select from gem_lots l where l.purchase_order_id=o.id))
$$;
CREATE OR REPLACE FUNCTION paid_target(u uuid,s text,cur jsonb,dest jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,c379,public AS $$
DECLARE m record; mail jsonb; line jsonb; token text; idx integer; n integer; qty bigint; old_qty bigint; item text; path text[]; lot_key text; lot_entry jsonb;
BEGIN
 IF EXISTS(select from jsonb_each(dest->'mail') x where not (cur->'mail' ? x.key)) THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
 FOR m IN select * from jsonb_each(cur->'mail') order by key LOOP
  IF dest->'mail'->m.key IS NOT DISTINCT FROM m.value THEN CONTINUE; END IF;
  IF coalesce((dest->'mail'->m.key->>0)::bigint,0)<>0 THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
  IF coalesce((m.value->>0)::bigint,0)=0 THEN CONTINUE; END IF;
  SELECT value INTO STRICT mail FROM storage WHERE user_id=u and collection='player_mail' and key=m.key;
  token:=split_part(mail->>'source_id',':',2);
  IF mail->>'source_type' in ('daily_pack','growth_fund') AND NOT EXISTS(
   select from storage marker where marker.user_id=u and marker.collection='player_mail_deliveries' and marker.key=m.key
     and marker.value->>'source_id'=mail->>'source_id') THEN RAISE EXCEPTION 'PERIOD_REVIEW'; END IF;
  IF jsonb_typeof(mail->'asset_changes') IS DISTINCT FROM 'array' OR jsonb_array_length(mail->'asset_changes')=0 OR
    NOT EXISTS(select from monetization_purchase_orders o join monetization_purchases p on p.purchase_order_id=o.id
     and p.user_id=o.user_id and p.purchase_token_hash=o.purchase_token_hash and p.product_id=o.product_id
     and p.target_server_id=o.target_server_id and p.target_generation=o.target_generation
     where o.user_id=u::text and o.target_server_id||':g'||o.target_generation=s and o.status='fulfilled'
      and o.purchase_token_hash=token and p.status in ('verified','consumed')
      and not exists(select from store_purchase_voids v where v.token_hash=token))
  THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
  IF EXISTS(select from jsonb_array_elements(mail->'asset_changes') c group by c->>'type',c->>'id' having count(*)>1)
   OR (select count(*) from storage z where z.user_id=u and z.collection='player_mail' and starts_with(z.key,s||':')
     and z.value->>'source_id'=mail->>'source_id')<>1 THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
  FOR line IN select value from jsonb_array_elements(mail->'asset_changes') LOOP
   qty:=(line->>'delta')::bigint; item:=line->>'id';
   IF qty IS NULL OR qty<0 OR item IS NULL OR NOT EXISTS(select from jsonb_array_elements(mail->'attachments') att where att->>'id'=item and att->>'type'=line->>'type' and (att->>'amount')::bigint>=qty) THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
   IF line->>'type'='resource' AND item IN ('gold','gems') THEN
    IF item='gems' THEN
     SELECT l.lot_id::text INTO lot_key FROM gem_lots l
      JOIN monetization_purchase_orders o ON o.id=l.purchase_order_id AND o.user_id=l.user_id AND o.purchase_token_hash=l.token_hash
       AND o.target_server_id=l.target_server_id AND o.target_generation=l.target_generation
      WHERE l.user_id=u::text AND l.target_server_id||':g'||l.target_generation=s AND l.lot_kind='paid'
       AND l.asset_id='gems' AND l.token_hash=token AND l.revoked_qty=0 AND l.gross_qty-l.offset_used_qty=qty
       AND l.grant_id=CASE WHEN mail->>'source_type'='purchase' THEN (mail->>'source_id')||':0' ELSE mail->>'source_id' END
       AND EXISTS(select from gem_ledger gl where gl.lot_id=l.lot_id and gl.user_id=l.user_id and gl.target_server_id=l.target_server_id
        and gl.target_generation=l.target_generation and gl.asset_id='gems' and gl.entry_type='grant_paid' and gl.delta_paid=qty);
     IF lot_key IS NULL OR dest->'lots'?lot_key THEN RAISE EXCEPTION 'LOT_REVIEW'; END IF;
     lot_entry:=cur->'lots'->lot_key;
     IF lot_entry IS NULL OR (lot_entry->>'net')::bigint+(lot_entry->>'spent')::bigint<>0 THEN RAISE EXCEPTION 'LOT_REVIEW'; END IF;
     dest:=jsonb_set(dest,ARRAY['lots',lot_key],lot_entry||jsonb_build_object('remaining',qty,'spent',0,'net',0));
    END IF;
    path:=ARRAY['profile','resources',item];
   ELSIF line->>'type'='item' THEN
    SELECT min(ord)::int-1,count(*) INTO idx,n FROM jsonb_array_elements(dest->'items') WITH ORDINALITY AS i(v,ord)
     WHERE v->>'item_id'=item and not v?'instance_id';
    IF n<>1 THEN RAISE EXCEPTION 'STACK_REVIEW'; END IF;
    path:=ARRAY['items',idx::text,'quantity'];
   ELSE RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
   old_qty:=(dest#>>path)::bigint;
   IF old_qty IS NULL OR old_qty+qty>9007199254740991 THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
   dest:=jsonb_set(dest,path,to_jsonb(old_qty+qty));
  END LOOP;
  dest:=jsonb_set(dest,ARRAY['mail',m.key],m.value);
 END LOOP;
 IF EXISTS(select from jsonb_each(dest->'refunds') x where cur->'refunds'->x.key IS DISTINCT FROM x.value)
 OR EXISTS(select from jsonb_each(cur->'refunds') x join refund_cases r on r.case_id=x.key
   where not dest->'refunds'?x.key and not cancelled_unclaimed(u,s,r.purchase_order_id))
 THEN RAISE EXCEPTION 'REFUND_REVIEW'; END IF;
 dest:=jsonb_set(dest,'{refunds}',cur->'refunds');
 PERFORM reconcile_lots(u,s,cur,dest);
 RETURN dest;
END $$;
-- Bind approval to financial evidence without exposing receipts in the response.
CREATE OR REPLACE FUNCTION evidence(u uuid,s text) RETURNS text LANGUAGE sql STABLE
SET search_path=pg_catalog,c379,public SET timezone='UTC' AS $$
 WITH orders AS (select * from monetization_purchase_orders where user_id=u::text and target_server_id||':g'||target_generation=s)
 SELECT digest_json(jsonb_build_array(
  (select jsonb_agg(to_jsonb(o) order by id) from orders o),
  (select jsonb_agg(to_jsonb(p) order by id) from monetization_purchases p where user_id=u::text and target_server_id||':g'||target_generation=s),
  (select jsonb_agg(to_jsonb(v) order by token_hash) from store_purchase_voids v where token_hash in (select purchase_token_hash from orders)),
  (select jsonb_agg(to_jsonb(r) order by order_id) from store_receipt_reservations r where order_id in (select id from orders)),
  (select jsonb_agg(to_jsonb(e) order by e::text) from player_monetization_entitlements e where user_id::text=u::text and target_server_id||':g'||target_generation=s),
  (select jsonb_agg(to_jsonb(c) order by c::text) from player_vip_credits c where user_id::text=u::text),
  (select jsonb_agg(jsonb_build_array(j.token_hash,j.revision,j.status,j.payment_state) order by j.token_hash) from payment_delivery_jobs j
   where j.purchase_order_id in (select id from orders) or j.expected_order_id in (select id from orders)),
  (select jsonb_agg(jsonb_build_array(collection,key,value) order by collection,key) from storage where user_id=u and starts_with(key,s||':')
   and (collection in ('player_purchase_grants','player_mail_deliveries') or
    (collection='player_mail' and value->>'source_type' in ('purchase','daily_pack','growth_fund')))),
  (select digest_json(jsonb_build_array(value->'daily_packs',value->'owned_iap_products',value->'_iap_reward_ids',
     value->'_monetization_reward_ids',value->'vip',value->'vip_exp',value->'iap_entitlements'))
   from storage where user_id=u and collection='player_profiles' and key=s||':main'),
  (select jsonb_agg(to_jsonb(d) order by allocation_id) from debt_allocations d where user_id::text=u::text and target_server_id||':g'||target_generation=s),
  (select jsonb_agg(to_jsonb(d) order by asset_type,asset_id) from asset_debt_state d where user_id::text=u::text and target_server_id||':g'||target_generation=s)
 ))
$$;
CREATE OR REPLACE FUNCTION gear_changes(cur jsonb,dest jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,c379 AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'item_id',i->>'item_id','ref',left(digest_json(i->'instance_id'),12),
   'level_before',i->'level','level_after',j->'level',
   'durability_before',i->'durability','durability_after',j->'durability',
   'fields',array(select k from jsonb_object_keys(i||j) k where i->k is distinct from j->k order by k)
 ) order by i->>'instance_id'),'[]')
 FROM jsonb_array_elements(cur->'items') i JOIN jsonb_array_elements(dest->'items') j
 ON i->>'instance_id'=j->>'instance_id' WHERE i<>j AND coalesce(i->>'instance_id','')<>''
$$;
CREATE OR REPLACE FUNCTION check_state(u uuid,s text,cur jsonb,dest jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,c379 AS $$
DECLARE chk jsonb;
BEGIN
 IF NOT EXISTS(select from game_servers where server_id||':g'||generation=s and status in ('open','maintenance') for share)
 OR NOT EXISTS(select from player_characters where account_id=u and server_id||':g'||generation=s and status='ready' for update)
 OR NOT EXISTS(select from enrollment where owner_id=u and realm||':g'||gen=s and enabled for share) THEN RAISE EXCEPTION 'SCOPE_CHANGED'; END IF;
 IF EXISTS(select from jsonb_each_text(cur->'orders') where value not in ('fulfilled','cancelled','failed','expired','refunded','voided')) THEN RAISE EXCEPTION 'PAYMENT_PENDING'; END IF;
 IF EXISTS(select from payment_delivery_jobs j join monetization_purchase_orders o on o.id in (j.expected_order_id,j.purchase_order_id)
 where o.user_id=u::text and o.target_server_id||':g'||o.target_generation=s and j.status not in ('complete','blocked','cancelled'))
 THEN RAISE EXCEPTION 'DELIVERY_PENDING'; END IF;
 IF EXISTS(select from player_action_processes where user_id::text=u::text and target_server_id||':g'||target_generation=s and status not in ('cancelled','completed','resolved'))
 OR EXISTS(select from storage where user_id=u and key=s||':active' and
 ((collection='player_stage_runs' and coalesce(value->>'status','') not in ('settled','abandoned')) or
 (collection='player_combat_items' and value->>'closed' is distinct from 'true'))) THEN RAISE EXCEPTION 'GAME_BUSY'; END IF;
 IF EXISTS(select from asset_debt_state where user_id::text=u::text and target_server_id||':g'||target_generation=s and (debt_qty<>0 or disputed_debt_qty<>0))
 OR EXISTS(select from wallet_state where user_id::text=u::text and target_server_id||':g'||target_generation=s and (refund_debt_gems<>0 or disputed_debt_gems<>0))
 THEN RAISE EXCEPTION 'DEBT_OPEN'; END IF;
 IF assets(cur)->'item_instance' IS DISTINCT FROM assets(dest)->'item_instance' OR EXISTS(
    select from jsonb_array_elements(cur->'items') i join jsonb_array_elements(dest->'items') j
    on i->>'instance_id'=j->>'instance_id' where i->'item_id' is distinct from j->'item_id'
    or i->'acquired_at' is distinct from j->'acquired_at')
 THEN RAISE EXCEPTION 'INSTANCE_REVIEW'; END IF;
 IF cur->>'unclassified' IS DISTINCT FROM 'false' OR dest->>'unclassified' IS DISTINCT FROM 'false'
 THEN RAISE EXCEPTION 'UNCLASSIFIED_FIELD'; END IF;
 IF cur->'secondary_guard' IS DISTINCT FROM dest->'secondary_guard' THEN RAISE EXCEPTION 'SECONDARY_PROGRESS_REVIEW'; END IF;
 IF cur->'allocation_guard' IS DISTINCT FROM dest->'allocation_guard' THEN RAISE EXCEPTION 'OFFSET_REVIEW'; END IF;
 IF cur->'link_guard' IS DISTINCT FROM dest->'link_guard' THEN RAISE EXCEPTION 'LINK_CHANGED'; END IF;
 IF cur->'claim_guard' IS DISTINCT FROM dest->'claim_guard' THEN RAISE EXCEPTION 'PROGRESS_REVIEW'; END IF;
 IF cur->'refunds' IS DISTINCT FROM dest->'refunds' THEN RAISE EXCEPTION 'REFUND_REVIEW'; END IF;
 PERFORM reconcile_lots(u,s,cur,dest);
 IF EXISTS(select from jsonb_each(dest->'mail') m where cur->'mail'->m.key IS DISTINCT FROM m.value)
 OR EXISTS(select from jsonb_each(cur->'mail') m where not (dest->'mail' ? m.key) and coalesce((m.value->>0)::bigint,0)>0)
 THEN RAISE EXCEPTION 'CLAIM_REVIEW'; END IF;
 IF EXISTS(select from jsonb_each_text(cur->'orders') o where o.value='fulfilled' and dest->'orders'->>o.key is distinct from 'fulfilled'
 and not cancelled_unclaimed(u,s,o.key)
 and not exists(select from store_receipt_reservations r join storage t on t.user_id=u and t.collection='player_purchase_grants' and t.key=s||':'||r.token_hash
 join monetization_purchases p on p.purchase_token_hash=r.token_hash and p.user_id=u::text and p.status in ('consumed','verified')
 join monetization_purchase_orders mo on mo.id=r.order_id and mo.purchase_token_hash=r.token_hash and mo.user_id=p.user_id
  and mo.target_server_id=p.target_server_id and mo.target_generation=p.target_generation and mo.product_id=p.product_id
 where coalesce(nullif(p.purchase_order_id,''),p.request_id)=o.key and t.value->>'product_id'=mo.product_id
 and not exists(select from store_purchase_voids v where v.token_hash=r.token_hash)
 and (p.granted_seconds<=0 or exists(select from player_monetization_entitlements en where en.user_id::text=p.user_id
    and en.target_server_id=p.target_server_id and en.target_generation=p.target_generation))
 and r.order_id=o.key and r.user_id=u::text and r.target_server_id||':g'||r.target_generation=s and p.target_server_id=r.target_server_id and p.target_generation=r.target_generation
 and (t.value->>'delivery'='mail' and exists(select from storage m where m.user_id=u and m.collection='player_mail' and starts_with(m.key,s||':') and m.value->>'source_id'='purchase:'||r.token_hash and (coalesce((m.value->>'claimed_at_ms')::bigint,0)=0 or dest->'mail'->m.key=cur->'mail'->m.key))
 or t.value->>'delivery'='direct' and (p.granted_seconds>0 or exists(
   select from storage pr where pr.user_id=u and pr.collection='player_profiles' and pr.key=s||':main'
     and pr.value->'daily_packs'->p.product_id->>'grant_id'=r.token_hash
     and exists(select from jsonb_array_elements(mo.reward_snapshot) reward where (reward#>>'{metadata,daily_pack_days}')::int>0)
     and not exists(select from jsonb_array_elements(mo.reward_snapshot) reward where coalesce((reward#>>'{metadata,daily_pack_days}')::int,0)=0)
 ))))) THEN RAISE EXCEPTION 'PAYMENT_PROOF_MISSING'; END IF;
 IF EXISTS(select from jsonb_each_text(dest->'orders') o where o.value='fulfilled' and cur->'orders'->>o.key is distinct from 'fulfilled') THEN RAISE EXCEPTION 'REFUND_REVIEW'; END IF;
 IF jsonb_typeof(dest->'profile') IS DISTINCT FROM 'object' OR jsonb_typeof(dest->'items') IS DISTINCT FROM 'array'
 OR jsonb_typeof(dest->'heroes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INCOMPLETE_SNAPSHOT'; END IF;
 chk:=log_economy.inspect_pouch_cutover(u,s);
 IF chk->>'profile_ready' is distinct from 'true' OR chk->>'inventory_ready' is distinct from 'true'
 OR chk->>'mismatch_count' is distinct from '0' THEN RAISE EXCEPTION 'LEDGER_MISMATCH'; END IF;
END $$;

CREATE OR REPLACE FUNCTION restore_state(u uuid,s text,dest jsonb,operation uuid) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,c379 AS $$
DECLARE cur jsonb:=state_of(u,s); changes jsonb:=delta(cur,dest); n int;
BEGIN
 PERFORM check_state(u,s,cur,dest);
 PERFORM compensate_gems(u,s,cur,dest,operation);
 IF changes<>'[]' THEN
  PERFORM log_economy.apply_operation_with_rule('c379:'||operation,u,s,'admin_rollback',operation::text,changes,'{}','C379-v1');
 END IF;
 WITH replacements AS (
 SELECT collection,key,CASE collection
 WHEN 'player_profiles' THEN (value-array(select jsonb_object_keys(cur->'profile'))) || (dest->'profile')
 WHEN 'player_inventory' THEN jsonb_set(value,'{items}',dest->'items')
 WHEN 'player_heroes' THEN jsonb_set(value,'{heroes}',dest->'heroes') END AS body
 FROM storage WHERE user_id=u AND (collection,key) IN (('player_profiles',s||':main'),('player_inventory',s||':items'),('player_heroes',s||':states')))
 UPDATE storage t SET value=r.body,version=replace(gen_random_uuid()::text,'-',''),update_time=clock_timestamp()
 FROM replacements r WHERE t.user_id=u and t.collection=r.collection and t.key=r.key;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>3 OR state_of(u,s)-'mail'-'orders' IS DISTINCT FROM dest-'mail'-'orders' THEN RAISE EXCEPTION 'VERIFY_FAILED'; END IF;
 PERFORM check_state(u,s,state_of(u,s),dest);
END $$;
CREATE TABLE IF NOT EXISTS access_log(actor uuid NOT NULL, ticket uuid NOT NULL, viewed timestamptz DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS notice_attempts(
 event_id bigint REFERENCES events, attempt int NOT NULL, attempted timestamptz DEFAULT clock_timestamp(),
 outcome text NOT NULL, message_id bigint, PRIMARY KEY(event_id,attempt));
CREATE OR REPLACE FUNCTION publish_notice(eid bigint) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,c379,public AS $$
DECLARE notice outbox; e events; c cases; body text; outcome text; mid bigint;
BEGIN
 SELECT * INTO STRICT notice FROM outbox WHERE event_id=eid FOR UPDATE;
 IF notice.status NOT IN ('QUEUED','FAILED') THEN RETURN; END IF;
 SELECT * INTO STRICT e FROM events WHERE seq=eid;
 SELECT * INTO STRICT c FROM cases WHERE id=e.subject;
 IF e.detail?'error' OR e.actor=(select owner_id from snapshots where id=c.snap) THEN
  UPDATE outbox SET status='INTERNAL' WHERE event_id=eid;
  RETURN;
 END IF;
 body:=CASE e.action
  WHEN 'OPEN' THEN 'Quản trị viên đã mở hồ sơ khôi phục bắt buộc.'
  WHEN 'UNDO' THEN 'Quản trị viên đã mở hồ sơ hoàn tác.'
  WHEN 'PREVIEW' THEN CASE WHEN c.forced THEN 'Đã lập phương án khôi phục bắt buộc.' ELSE 'Hãy xem thay đổi trong Hồ sơ khôi phục trước khi xác nhận.' END
  WHEN 'APPROVE' THEN 'Đã duyệt phương án. Chưa thay đổi nhân vật.'
  WHEN 'REJECT' THEN 'Yêu cầu khôi phục đã bị từ chối.'
  WHEN 'CANCEL' THEN 'Đã hủy yêu cầu khôi phục.'
  WHEN 'APPLY' THEN CASE WHEN c.parent IS NULL THEN 'Đã khôi phục nhân vật. Vui lòng đăng nhập lại.' ELSE 'Đã hoàn tác khôi phục. Vui lòng đăng nhập lại.' END
  ELSE NULL END;
 IF body IS NULL THEN UPDATE outbox SET status='INTERNAL' WHERE event_id=eid; RETURN; END IF;
 BEGIN
  UPDATE support_tickets SET public_seq=public_seq+1,updated_at=clock_timestamp() WHERE id=c.ticket::uuid
    and owner_id=(select owner_id from snapshots where id=c.snap);
  IF NOT FOUND THEN RAISE EXCEPTION 'MISSING_TICKET'; END IF;
  INSERT INTO support_messages(ticket_id,author_id,author_kind,internal,body)
  VALUES(c.ticket::uuid,e.actor,'admin',false,body||' · '||c.id) RETURNING id INTO mid;
  outcome:='SENT';
 EXCEPTION WHEN OTHERS THEN outcome:='FAILED'; mid:=NULL;
 END;
 UPDATE outbox SET status=outcome,attempts=attempts+1 WHERE event_id=eid;
 INSERT INTO notice_attempts(event_id,attempt,outcome,message_id) VALUES(eid,notice.attempts+1,outcome,mid);
END $$;
CREATE OR REPLACE FUNCTION history(who uuid, tid uuid, admin_view boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379,public AS $$
DECLARE t support_tickets; s text; rights text[];
BEGIN
 SELECT * INTO STRICT t FROM support_tickets WHERE id=tid;
 SELECT permissions INTO rights FROM staff WHERE actor=who;
 IF admin_view IS NULL OR (admin_view AND NOT coalesce('read'=ANY(rights),false)) OR (NOT admin_view AND who IS DISTINCT FROM t.owner_id)
 THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
 s:=t.server_id||':g'||t.generation;
 INSERT INTO access_log(actor,ticket) VALUES(who,tid);
 IF admin_view THEN
  PERFORM publish_notice(o.event_id) FROM outbox o JOIN events e ON e.seq=o.event_id JOIN cases ca ON ca.id=e.subject
   WHERE ca.ticket=tid::text AND o.status='FAILED' AND o.attempts<5 ORDER BY o.event_id LIMIT 20;
 END IF;
 RETURN jsonb_build_object('permissions',CASE WHEN admin_view THEN rights ELSE '{}'::text[] END,
 'missing',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'ref',ref,'failed_at',failed_at) order by failed_at desc)
   from capture_errors where owner_id=t.owner_id and scope=s),'[]'),
 'anchors',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'ref',ref,'captured',captured) order by id desc)
 from snapshots where owner_id=t.owner_id and scope=s and kind<>'PRE_APPLY' and not exists(select from retired_anchors where snap=snapshots.id)),'[]'),
 'cases',coalesce((select jsonb_agg(jsonb_build_object('case_id',c.id,'kind',a.kind,'ref',a.ref,'status',c.status,
 'undo_expired',exists(select from retired_anchors where snap=c.backup),
 'integrity',verify_history(c.id),'forced',c.forced,'submitted',c.submitted,'parent',c.parent,'plan_id',c.plan,'digest',p.digest,'summary',p.summary,'expires',p.expires,
 'timeline',CASE WHEN admin_view THEN (select jsonb_agg(jsonb_build_object('actor',actor,'action',action,'at',at_time,'reason',reason,'detail',detail,'request_id',request_id,'seq',seq::text,'notification',(select status from outbox where event_id=seq)) order by seq) from events where subject=c.id) ELSE '[]'::jsonb END)
 order by c.submitted desc) from cases c join snapshots a on c.snap=a.id left join plans p on p.id=c.plan where c.ticket=tid::text and a.owner_id=t.owner_id and a.scope=s),'[]'));
END $$;
CREATE OR REPLACE FUNCTION command(who uuid,req uuid,verb text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379,public SET timezone='UTC' AS $$
DECLARE
 c cases; a snapshots; p plans; prev events; original cases; rights text[]; cur jsonb; summary jsonb;
 why text:=btrim(args->>'reason'); fp text:=digest_json(jsonb_build_array(verb,args));
 answer jsonb; ev bigint; err text; b bigint; h text; is_forced boolean;
BEGIN
 IF who IS NULL OR req IS NULL OR verb IS NULL OR coalesce(length(why),0) NOT BETWEEN 3 AND 1000 THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(who::text||req,379));
 SELECT * INTO prev FROM events WHERE actor=who AND request_id=req;
 IF FOUND THEN
  IF fp<>prev.payload_hash THEN RAISE EXCEPTION 'REQUEST_REUSED'; END IF;
  RETURN prev.detail;
 END IF;
 SELECT permissions INTO rights FROM staff WHERE actor=who FOR SHARE;
 rights:=coalesce(rights,'{}');
 IF verb IN ('OPEN','UNDO') THEN
  IF verb='UNDO' THEN
   SELECT * INTO STRICT original FROM cases WHERE id=(args->>'parent')::uuid FOR UPDATE;
   IF original.status<>'VERIFIED' OR NOT verify_history(original.id) OR original.parent IS NOT NULL THEN RAISE EXCEPTION 'UNDO_INELIGIBLE'; END IF;
   SELECT * INTO STRICT a FROM snapshots WHERE id=original.backup;
  ELSE
   SELECT * INTO STRICT a FROM snapshots WHERE owner_id=(args->>'owner')::uuid AND scope=args->>'scope'
    AND kind=args->>'kind' AND kind<>'PRE_APPLY' AND ref=args->>'order';
  END IF;
  PERFORM 1 FROM snapshots WHERE id=a.id FOR SHARE;
  IF EXISTS(select from retired_anchors where snap=a.id) THEN RAISE EXCEPTION 'ANCHOR_EXPIRED'; END IF;
  is_forced:=who<>a.owner_id;
  IF is_forced AND NOT ('force'=ANY(rights)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF coalesce(length(btrim(args->>'ticket')),0) NOT BETWEEN 3 AND 128 THEN RAISE EXCEPTION 'TICKET_REQUIRED'; END IF;
  IF NOT EXISTS(select from support_tickets t where t.id::text=args->>'ticket' and t.owner_id=a.owner_id and t.server_id||':g'||t.generation=a.scope and t.closed_at is null and t.status<>'closed' for update) THEN RAISE EXCEPTION 'INVALID_TICKET'; END IF;
  INSERT INTO cases(ticket,snap,initiator,reason,forced,parent) VALUES(args->>'ticket',a.id,who,why,is_forced,original.id) RETURNING * INTO c;
 ELSE
  SELECT * INTO STRICT c FROM cases WHERE id=(args->>'case_id')::uuid FOR UPDATE;
  IF NOT verify_history(c.id) THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE'; END IF;
  SELECT * INTO STRICT a FROM snapshots WHERE id=c.snap;
  IF c.parent IS NOT NULL THEN SELECT * INTO STRICT original FROM cases WHERE id=c.parent FOR UPDATE; END IF;
  IF (verb IN ('CONFIRM','WITHDRAW') AND (who<>a.owner_id OR c.forced))
   OR (verb NOT IN ('CONFIRM','WITHDRAW') AND NOT (lower(verb)=ANY(rights)))
   OR verb NOT IN ('CONFIRM','WITHDRAW','PREVIEW','APPROVE','REJECT','APPLY','CANCEL') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  BEGIN
   IF c.status IN ('VERIFIED','UNDONE','WITHDRAWN','REJECTED','CANCELLED') THEN RAISE EXCEPTION 'TERMINAL'; END IF;
   IF verb IN ('WITHDRAW','REJECT','CANCEL') THEN
    c.status:=CASE verb WHEN 'WITHDRAW' THEN 'WITHDRAWN' WHEN 'REJECT' THEN 'REJECTED' ELSE 'CANCELLED' END;
   ELSE
    IF EXISTS(select from retired_anchors where snap=a.id) THEN RAISE EXCEPTION 'ANCHOR_EXPIRED'; END IF;
    IF a.schema_version<>1 THEN RAISE EXCEPTION 'UNSUPPORTED_SNAPSHOT'; END IF;
    IF a.seal IS NULL OR a.seal IS DISTINCT FROM snapshot_seal(a) THEN RAISE EXCEPTION 'SNAPSHOT_CORRUPT'; END IF;
    IF verb='APPLY' AND EXISTS(select from events where subject=c.id and action='APPLY' and detail->>'status'='VERIFIED' and not detail?'error')
    THEN RAISE EXCEPTION 'TERMINAL'; END IF;
    IF NOT EXISTS(select from support_tickets t where t.id::text=c.ticket and t.owner_id=a.owner_id and t.server_id||':g'||t.generation=a.scope and t.closed_at is null and t.status<>'closed' for update) THEN RAISE EXCEPTION 'TICKET_CLOSED'; END IF;
    -- Take the same row lock as withActiveAccount before examining any mutable state.
    IF NOT EXISTS(select from account_link_state where user_id=a.owner_id AND status='active' AND merged_into IS NULL FOR UPDATE)
       OR EXISTS(select from account_identity_deletions where user_id=a.owner_id and status<>'cancelled')
       OR EXISTS(select from account_link_archives where loser_id=a.owner_id)
    THEN RAISE EXCEPTION 'OWNER_UNAVAILABLE'; END IF;
    IF verb='APPLY' AND EXISTS(select from account_link_state where user_id=a.owner_id and active_requests<>0)
    THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(a.owner_id::text||a.scope,379));
    PERFORM 1 FROM storage WHERE user_id=a.owner_id and starts_with(key,a.scope||':') ORDER BY collection,key FOR UPDATE;
    PERFORM 1 FROM monetization_purchase_orders WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope FOR UPDATE;
    PERFORM 1 FROM wallet_state WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope FOR UPDATE;
    PERFORM 1 FROM gem_lots WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope ORDER BY lot_id FOR UPDATE;
    cur:=state_of(a.owner_id,a.scope);
    IF c.parent IS NOT NULL AND (original.status<>'VERIFIED' OR original.result_hash<>digest_json(cur)) THEN RAISE EXCEPTION 'UNDO_CONFLICT'; END IF;
    a.body:=paid_target(a.owner_id,a.scope,cur,a.body);
    PERFORM check_state(a.owner_id,a.scope,cur,a.body);
    summary:=jsonb_build_object('requires_relogin',true,'snapshot_hash',a.seal,'schema_version',a.schema_version,'scope',a.scope,'kind',a.kind,'ref',a.ref,'captured',a.captured,
     'preserved_orders',cur->'orders',
     'excluded_orders',array(select key from jsonb_each(cur->'orders') where cancelled_unclaimed(a.owner_id,a.scope,key) order by key),
     'changes',delta(cur,a.body),
     'evidence_hash',evidence(a.owner_id,a.scope),'before_hash',digest_json(cur),'target_hash',digest_json(a.body||jsonb_build_object('orders',cur->'orders','mail',cur->'mail')),
     'fields',array(select key from jsonb_each(cur->'profile') where value is distinct from a.body->'profile'->key order by key),
     'gear_changes',gear_changes(cur,a.body),'inventory_changed',cur->'items'<>a.body->'items','heroes_changed',cur->'heroes'<>a.body->'heroes');
    h:=digest_json(jsonb_build_array(c.id,a.id,cur,a.body,summary,(select version from support_tickets where id::text=c.ticket)));
    IF verb='PREVIEW' THEN
     INSERT INTO plans(subject,author,digest,summary) VALUES(c.id,who,h,summary) RETURNING * INTO p;
     c.plan:=p.id;
     c.status:=CASE WHEN c.forced THEN 'WAITING_APPROVAL' ELSE 'WAITING_PLAYER' END;
    ELSE
     SELECT * INTO STRICT p FROM plans WHERE id=c.plan AND subject=c.id;
     IF p.id::text IS DISTINCT FROM args->>'plan_id' OR p.digest IS DISTINCT FROM args->>'digest' THEN RAISE EXCEPTION 'PLAN_REQUIRED'; END IF;
     IF p.expires<=clock_timestamp() OR p.digest<>h THEN RAISE EXCEPTION 'STALE_PLAN'; END IF;
     IF verb='CONFIRM' AND c.status='WAITING_PLAYER' THEN c.status:='WAITING_APPROVAL';
     ELSIF verb='APPROVE' AND c.status='WAITING_APPROVAL' AND who NOT IN (p.author,c.initiator,a.owner_id) THEN c.status:='APPROVED';
     ELSIF verb='APPLY' AND c.status='APPROVED' AND who<>a.owner_id AND NOT EXISTS(
      select from events where subject=c.id and actor=who and action='APPROVE' and detail->>'plan_id'=p.id::text and not detail?'error') THEN
      IF NOT EXISTS(select from events e join staff reviewer on reviewer.actor=e.actor where e.subject=c.id
       and e.action='APPROVE' and e.detail->>'plan_id'=p.id::text and e.detail->>'digest'=p.digest
       and not e.detail?'error' and 'approve'=ANY(reviewer.permissions) FOR SHARE OF reviewer)
       OR (c.forced AND NOT EXISTS(select from staff where actor=c.initiator and 'force'=ANY(permissions) for share))
       THEN RAISE EXCEPTION 'AUTHORITY_REVOKED'; END IF;
      INSERT INTO snapshots(owner_id,scope,kind,ref,body) VALUES(a.owner_id,a.scope,'PRE_APPLY',c.id::text,cur) RETURNING id INTO b;
      PERFORM restore_state(a.owner_id,a.scope,a.body,c.id);
      -- Never restore a session from a snapshot. Invalidate both nodes' existing login generation atomically.
      UPDATE account_link_state SET c379_epoch=c.id WHERE user_id=a.owner_id AND active_requests=0 AND status='active';
      IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
      UPDATE player_login_sessions SET generation=gen_random_uuid()::text,updated_at=clock_timestamp(),
        build_challenge=NULL,challenge_until=NULL,verified_build=NULL,verified_until=NULL WHERE user_id=a.owner_id;
      c.backup:=b; c.status:='VERIFIED'; c.result_hash:=digest_json(state_of(a.owner_id,a.scope));
      IF evidence(a.owner_id,a.scope) IS DISTINCT FROM p.summary->>'evidence_hash' THEN RAISE EXCEPTION 'PAYMENT_CHANGED'; END IF;
      IF c.result_hash IS DISTINCT FROM p.summary->>'target_hash' THEN RAISE EXCEPTION 'VERIFY_FAILED'; END IF;
      IF c.parent IS NOT NULL THEN
       IF NOT verify_history(c.parent) THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE'; END IF;
       UPDATE cases SET status='UNDONE' WHERE id=c.parent;
       INSERT INTO events(subject,actor,action,request_id,payload_hash,reason,detail)
       VALUES(c.parent,who,'UNDONE',gen_random_uuid(),fp,why,jsonb_build_object('status','UNDONE','undo_case',c.id,'via_request',req))
       RETURNING seq INTO ev;
       INSERT INTO outbox(event_id) VALUES(ev);
       PERFORM publish_notice(ev);
      END IF;
     ELSE RAISE EXCEPTION 'DECISION_DENIED'; END IF;
    END IF;
   END IF;
   UPDATE cases SET status=c.status,plan=c.plan,backup=c.backup,result_hash=c.result_hash WHERE id=c.id;
  EXCEPTION WHEN OTHERS THEN
   err:=CASE WHEN SQLSTATE='P0001' AND SQLERRM ~ '^[A-Z_]{1,64}$' THEN SQLERRM ELSE 'FAILED_NO_CHANGE_'||SQLSTATE END;
   SELECT * INTO STRICT c FROM cases WHERE id=c.id;
   IF err='STALE_PLAN' THEN UPDATE cases SET status='IN_REVIEW',plan=null WHERE id=c.id RETURNING * INTO c; END IF;
  END;
 END IF;
 answer:=jsonb_strip_nulls(jsonb_build_object('case_id',c.id,'status',c.status,'plan_id',c.plan,'error',err,
 'parent',c.parent,'backup',c.backup::text,'result_hash',c.result_hash,'digest',CASE WHEN err IS NULL THEN p.digest END,'summary',CASE WHEN err IS NULL THEN p.summary END));
 INSERT INTO events(subject,actor,action,request_id,payload_hash,reason,detail) VALUES(c.id,who,verb,req,fp,why,answer) RETURNING seq INTO ev;
 INSERT INTO outbox(event_id) VALUES(ev);
 PERFORM publish_notice(ev);
 RETURN answer;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS one_verified_apply ON events(subject) WHERE action='APPLY' AND detail->>'status'='VERIFIED' AND NOT detail?'error';
CREATE INDEX IF NOT EXISTS by_ticket ON cases(ticket,submitted);
CREATE INDEX IF NOT EXISTS by_case ON events(subject,seq);
CREATE INDEX IF NOT EXISTS by_order ON snapshots(ref,scope);
-- Independent archive service. No direct reads or acknowledgements for the game role.
CREATE TABLE IF NOT EXISTS archive_tasks(
 owner_id uuid NOT NULL, scope text NOT NULL, stream uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 revision bigint NOT NULL DEFAULT 1, touched timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(owner_id,scope));
CREATE TABLE IF NOT EXISTS archive_receipts(
 stream uuid REFERENCES archive_tasks(stream), revision bigint, digest text NOT NULL,
 verified_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(stream,revision));
CREATE TABLE IF NOT EXISTS retention_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subject uuid REFERENCES cases NOT NULL,
 actor text NOT NULL DEFAULT session_user, held boolean NOT NULL, reason text NOT NULL CHECK(length(btrim(reason))>=3),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp());
-- Deliberate retirement only. Keep evidence and reject reuse, never erase a case or payment.
CREATE OR REPLACE FUNCTION retire_anchor(anchor bigint, justification text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379,public AS $$
DECLARE s snapshots; task archive_tasks; receipt archive_receipts;
BEGIN
 SELECT * INTO STRICT s FROM snapshots WHERE id=anchor FOR UPDATE;
 SELECT * INTO STRICT task FROM archive_tasks WHERE owner_id=s.owner_id AND scope=s.scope FOR UPDATE;
 IF EXISTS(select from retired_anchors where snap=anchor) THEN RETURN; END IF;
 IF EXISTS(select from (select distinct on (r.subject) r.held from retention_events r
    join cases c on c.id=r.subject join snapshots a on a.id=c.snap where a.owner_id=s.owner_id and a.scope=s.scope
    order by r.subject,r.id desc) h where h.held)
 THEN RAISE EXCEPTION 'RETENTION_HOLD'; END IF;
 IF EXISTS(select from cases c where (c.snap=anchor or c.backup=anchor) and c.status not in ('WITHDRAWN','REJECTED','CANCELLED','VERIFIED','UNDONE'))
 OR EXISTS(select from support_tickets t join cases c on c.ticket=t.id::text where (c.snap=anchor or c.backup=anchor) and t.closed_at is null)
 OR EXISTS(select from monetization_purchase_orders where id=s.ref and status='pending')
 THEN RAISE EXCEPTION 'ACTIVE_CASE'; END IF;
 SELECT * INTO receipt FROM archive_receipts WHERE stream=task.stream AND revision=task.revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'EXPORT_REQUIRED'; END IF;
 INSERT INTO retired_anchors(snap,reason,stream,revision,digest) VALUES(anchor,justification,task.stream,task.revision,receipt.digest);
 UPDATE archive_tasks SET revision=revision+1,touched=clock_timestamp() WHERE stream=task.stream;
END $$;
CREATE OR REPLACE FUNCTION queue_archive() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379 AS $$
DECLARE u uuid; s text; cid uuid;
BEGIN
 IF TG_TABLE_NAME='snapshots' THEN u:=new.owner_id; s:=new.scope;
 ELSE
  IF TG_TABLE_NAME='notice_attempts' THEN SELECT subject INTO STRICT cid FROM events WHERE seq=new.event_id;
  ELSE cid:=new.subject; END IF;
  SELECT a.owner_id,a.scope INTO STRICT u,s FROM cases c join snapshots a on c.snap=a.id WHERE c.id=cid;
 END IF;
 INSERT INTO archive_tasks(owner_id,scope) values(u,s) ON CONFLICT(owner_id,scope)
 DO UPDATE SET revision=archive_tasks.revision+1,touched=clock_timestamp();
 RETURN new;
END $$;
DROP TRIGGER IF EXISTS c379_export ON snapshots;
CREATE TRIGGER c379_export AFTER INSERT ON snapshots FOR EACH ROW EXECUTE FUNCTION queue_archive();
DROP TRIGGER IF EXISTS c379_export ON events;
CREATE TRIGGER c379_export AFTER INSERT ON events FOR EACH ROW EXECUTE FUNCTION queue_archive();
DROP TRIGGER IF EXISTS c379_export ON notice_attempts;
CREATE TRIGGER c379_export AFTER INSERT ON notice_attempts FOR EACH ROW EXECUTE FUNCTION queue_archive();
DROP TRIGGER IF EXISTS c379_export ON retention_events;
CREATE TRIGGER c379_export AFTER INSERT ON retention_events FOR EACH ROW EXECUTE FUNCTION queue_archive();
INSERT INTO archive_tasks(owner_id,scope) SELECT DISTINCT owner_id,scope FROM snapshots ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION pending_exports() RETURNS TABLE(stream_id uuid,rev bigint) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,c379 AS $$
 SELECT t.stream,t.revision FROM archive_tasks t WHERE NOT EXISTS(
  SELECT 1 FROM archive_receipts r WHERE r.stream=t.stream AND r.revision=t.revision)
 ORDER BY t.touched LIMIT 100
$$;
CREATE OR REPLACE FUNCTION archive_document(sid uuid,rev bigint) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,c379 SET timezone='UTC' AS $$
DECLARE task archive_tasks; doc jsonb;
BEGIN
 SELECT * INTO STRICT task FROM archive_tasks WHERE stream=sid AND revision=rev;
 IF EXISTS(select from snapshots a where a.owner_id=task.owner_id and a.scope=task.scope
     and (a.seal is null or a.seal<>snapshot_seal(a))) OR
    EXISTS(select from cases c join snapshots a on a.id=c.snap where a.owner_id=task.owner_id and a.scope=task.scope
     and not verify_history(c.id)) THEN RAISE EXCEPTION 'ARCHIVE_INTEGRITY'; END IF;
 WITH anchors AS (select * from snapshots where owner_id=task.owner_id AND scope=task.scope),
 files AS (select * from cases where snap in (select id from anchors)),
 audit AS (select * from events where subject in (select id from files))
 SELECT jsonb_build_object('format',1,'stream',sid,'revision',rev,
  'snapshots',(select jsonb_agg(to_jsonb(a) order by id) from anchors a),
  'cases',(select jsonb_agg(to_jsonb(f) order by id) from files f),
  'plans',(select jsonb_agg(to_jsonb(p) order by id) from plans p where subject in (select id from files)),
  'events',(select jsonb_agg(to_jsonb(e) order by seq) from audit e),
  'chain',(select jsonb_agg(to_jsonb(h) order by seq) from event_chain h where seq in (select seq from audit)),
  'outbox',(select jsonb_agg(to_jsonb(o) order by event_id) from outbox o where event_id in (select seq from audit)),
  'attempts',(select jsonb_agg(to_jsonb(n) order by event_id,attempt) from notice_attempts n where event_id in (select seq from audit)),
  'retired',(select jsonb_agg(to_jsonb(x) order by snap) from retired_anchors x where snap in (select id from anchors)),
  'retention',(select jsonb_agg(to_jsonb(r) order by id) from retention_events r where subject in (select id from files))) INTO doc;
 RETURN doc::text;
END $$;
CREATE OR REPLACE FUNCTION acknowledge_export(sid uuid,rev bigint,sha text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379 AS $$
BEGIN
 IF sha IS DISTINCT FROM encode(sha256(convert_to(archive_document(sid,rev),'UTF8')),'hex')
 THEN RAISE EXCEPTION 'ARCHIVE_MISMATCH'; END IF;
 INSERT INTO archive_receipts(stream,revision,digest) VALUES(sid,rev,sha) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(select from archive_receipts where stream=sid and revision=rev and digest=sha)
 THEN RAISE EXCEPTION 'ARCHIVE_RECEIPT_CONFLICT'; END IF;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA c379 FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA c379 FROM PUBLIC;
DO $grants$
BEGIN
IF EXISTS (select from pg_roles where rolname='ttl_game_runtime') THEN
GRANT USAGE ON SCHEMA c379 TO ttl_game_runtime;
GRANT EXECUTE ON FUNCTION history(uuid,uuid,boolean) TO ttl_game_runtime;
GRANT EXECUTE ON FUNCTION command(uuid,uuid,text,jsonb) TO ttl_game_runtime;
END IF;
IF EXISTS(select from pg_roles where rolname='c379_archiver') THEN
 GRANT USAGE ON SCHEMA c379 TO c379_archiver;
 GRANT EXECUTE ON FUNCTION pending_exports(), archive_document(uuid,bigint), acknowledge_export(uuid,bigint,text) TO c379_archiver;
END IF;
IF EXISTS(select from pg_roles where rolname='c379_retention') THEN
 GRANT USAGE ON SCHEMA c379 TO c379_retention;
 GRANT INSERT(subject,held,reason), SELECT ON retention_events TO c379_retention;
 GRANT EXECUTE ON FUNCTION retire_anchor(bigint,text) TO c379_retention;
END IF;
END $grants$;
COMMIT;
