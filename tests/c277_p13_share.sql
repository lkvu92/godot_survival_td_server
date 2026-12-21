-- Only applied to temporary P1.3 test clusters. Preserve existing mail layouts.
BEGIN;
CREATE FUNCTION log_economy.share_profile_fixture() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE fields text[]:=ARRAY['sweep']; part jsonb; body text; digest_key bytea;
BEGIN
 IF NEW.result IS NULL OR NEW.mail_snapshot IS NOT NULL OR
    jsonb_typeof(NEW.result->'profile') IS DISTINCT FROM 'object' OR NOT EXISTS
    (SELECT FROM log_economy.resource_operation WHERE operation_id=NEW.operation_id
     AND source='use_consumable') THEN RETURN NEW; END IF;
 IF TG_ARGV[0]='grouped' THEN
   fields:=fields || ARRAY['completed_stage_levels','unlocked_stages','stage_grades','sweep_request_ids',
      '_iap_reward_ids','_progression_run_ids','_monetization_reward_ids','feature_unlocks'];
 END IF;
 SELECT jsonb_object_agg(key,value) INTO part FROM jsonb_each(NEW.result->'profile')
  WHERE key=ANY(fields);
 IF part IS NULL OR octet_length(part::text)<2048 THEN RETURN NEW; END IF;
 body:=jsonb_build_object('shared_profile_v1',part)::text;
 digest_key:=sha256(convert_to(body,'UTF8'));
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs+1 WHERE digest=digest_key;
 IF NOT FOUND THEN
   INSERT INTO log_economy.mail_receipt_snapshot AS s VALUES (digest_key,
     public.pgp_sym_encrypt(body,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0'),1)
     ON CONFLICT(digest) DO UPDATE SET refs=s.refs+1;
 END IF;
 NEW.mail_snapshot:=digest_key;
 NEW.result:=jsonb_set(NEW.result,'{profile}',(NEW.result->'profile')-fields);
 RETURN NEW;
END $$;

CREATE FUNCTION log_economy.merge_shared_fixture(body jsonb, shared bytea, resources jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE part jsonb;
BEGIN
 IF shared IS NULL THEN RAISE EXCEPTION 'MISSING_RECEIPT_SNAPSHOT'; END IF;
 part:=public.pgp_sym_decrypt(shared,'c277-receipt-v1')::jsonb;
 IF part?'shared_profile_v1' THEN
   RETURN jsonb_set(body,'{profile}',(part->'shared_profile_v1')||(body->'profile'));
 END IF;
 IF resources IS NOT NULL THEN
   part:=jsonb_set(part,'{profile,resources}',resources,true);
 END IF;
 RETURN body||part;
END $$;
CREATE OR REPLACE VIEW log_economy.profile_receipt_decoded WITH (security_invoker=true) AS
 SELECT r.operation_id,r.command_hash, CASE
  WHEN r.mail_snapshot IS NULL THEN
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
  ELSE log_economy.merge_shared_fixture(
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb),
    s.payload,r.mail_resources)
 END AS result,r.created_at FROM log_economy.profile_command_receipt r
 LEFT JOIN log_economy.mail_receipt_snapshot s ON s.digest=r.mail_snapshot;
COMMIT;
