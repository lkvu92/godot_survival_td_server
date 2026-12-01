-- Requires 277_match_sessions, 277_roadmap_sessions, and 277_snapshot_pack_catalog. No backfill or catalog GC.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.hydrate_match_snapshot(document JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
DECLARE policy JSONB; roadmap JSONB; ref TEXT; pack_digest TEXT; packed JSONB;
BEGIN
 IF document->'snapshot_version'='3'::jsonb AND document ? 'pack_ref' THEN
  pack_digest:=document->>'pack_ref';
  IF pack_digest IS NULL OR pack_digest !~ '^[0-9a-f]{64}$'
   OR jsonb_typeof(document->'wave_inputs') IS DISTINCT FROM 'object'
   OR jsonb_typeof(document->'hero_inputs') IS DISTINCT FROM 'object'
   OR jsonb_typeof(document->'reward_rules') IS DISTINCT FROM 'object'
   THEN RAISE EXCEPTION 'INVALID_MATCH_PACK_REFERENCE'; END IF;
  SELECT c.pack INTO packed FROM log_economy.snapshot_pack_catalog c WHERE c.pack_sha256=pack_digest;
  IF packed IS NULL OR encode(sha256(convert_to(packed::text,'UTF8')),'hex')<>pack_digest
   THEN RAISE EXCEPTION 'MATCH_PACK_UNAVAILABLE'; END IF;
  document:=(document-'pack_ref')||jsonb_build_object(
   'combat_rules',packed->'combat_rules',
   'wave_inputs',(packed->'wave_pack')||jsonb_build_object(
    'run_id',document->'wave_inputs'->'run_id','seed',document->'wave_inputs'->'seed'),
   'hero_inputs',(document->'hero_inputs')||(packed->'hero_static'),
   'reward_rules',(document->'reward_rules')||(packed->'reward_static')
  );
 END IF;
 policy:=document->'settlement_inputs';
 IF document->'snapshot_version' IS DISTINCT FROM '3'::jsonb
  OR policy->'version' IS DISTINCT FROM '3'::jsonb THEN RETURN document; END IF;
 ref:=policy->>'roadmap_ref';
 IF NOT(policy ?& ARRAY['version','stamina','boosts','roadmap_ref'])
  OR policy-ARRAY['version','stamina','boosts','roadmap_ref']<>'{}'::jsonb
  OR ref IS NULL OR ref !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'INVALID_MATCH_ROADMAP_REFERENCE'; END IF;
 SELECT c.roadmap INTO roadmap FROM log_economy.roadmap_catalog c WHERE c.roadmap_sha256=ref;
 IF roadmap IS NULL OR encode(sha256(convert_to(roadmap::text,'UTF8')),'hex')<>ref
  THEN RAISE EXCEPTION 'MATCH_ROADMAP_UNAVAILABLE'; END IF;
 RETURN jsonb_set(document,'{settlement_inputs}',
  (policy-'roadmap_ref')||jsonb_build_object('version',2,'roadmap',roadmap));
END $$;

ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS pack_sha256 TEXT
 REFERENCES log_economy.snapshot_pack_catalog(pack_sha256);
CREATE INDEX IF NOT EXISTS match_session_pack_idx ON log_economy.match_session(pack_sha256)
 WHERE pack_sha256 IS NOT NULL;

CREATE OR REPLACE FUNCTION log_economy.match_pack_storage_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE pack_doc JSONB; ref TEXT;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.pack_sha256 IS DISTINCT FROM OLD.pack_sha256
   OR (OLD.pack_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.pack_sha256 IS NULL AND NEW.snapshot ? 'pack_ref')
   THEN RAISE EXCEPTION 'IMMUTABLE_MATCH_PACK'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.pack_sha256 IS NOT NULL OR NEW.snapshot ? 'pack_ref'
  THEN RAISE EXCEPTION 'INVALID_MATCH_PACK_INPUT'; END IF;
 IF NEW.snapshot->'snapshot_version'='3'::jsonb
  AND jsonb_typeof(NEW.snapshot->'wave_inputs')='object'
  AND (NEW.snapshot->'wave_inputs') ?& ARRAY['run_id','seed','document','framework']
  AND jsonb_typeof(NEW.snapshot->'combat_rules')='object'
  AND jsonb_typeof(NEW.snapshot->'hero_inputs')='object'
  AND (NEW.snapshot->'hero_inputs') ?& ARRAY['definition','skills']
  AND jsonb_typeof(NEW.snapshot->'reward_rules')='object'
  AND (NEW.snapshot->'reward_rules') ?& ARRAY['loot_by_grade','grades','max_base_exp','min_win_duration_ms']
 THEN
  pack_doc:=jsonb_build_object(
   'version',1,
   'wave_pack',(NEW.snapshot->'wave_inputs')-ARRAY['run_id','seed'],
   'combat_rules',NEW.snapshot->'combat_rules',
   'hero_static',jsonb_build_object(
    'definition',NEW.snapshot#>'{hero_inputs,definition}',
    'skills',NEW.snapshot#>'{hero_inputs,skills}'
   ),
   'reward_static',(NEW.snapshot->'reward_rules')-ARRAY['max_base_exp','min_win_duration_ms']
  );
  ref:=log_economy.register_snapshot_pack_catalog(pack_doc);
  NEW.snapshot:=(NEW.snapshot-'combat_rules')||jsonb_build_object(
   'pack_ref',ref,
   'wave_inputs',jsonb_build_object(
    'run_id',NEW.snapshot#>'{wave_inputs,run_id}',
    'seed',NEW.snapshot#>'{wave_inputs,seed}'
   ),
   'hero_inputs',(NEW.snapshot->'hero_inputs')-ARRAY['definition','skills'],
   'reward_rules',jsonb_build_object(
    'max_base_exp',NEW.snapshot#>'{reward_rules,max_base_exp}',
    'min_win_duration_ms',NEW.snapshot#>'{reward_rules,min_win_duration_ms}'
   )
  );
  NEW.pack_sha256:=ref;
 END IF;
 RETURN NEW;
END $$;
-- Prefix 'match_z_' ensures execution AFTER match_roadmap_storage_guard alphabetically.
DROP TRIGGER IF EXISTS match_z_pack_storage_guard ON log_economy.match_session;
CREATE TRIGGER match_z_pack_storage_guard BEFORE INSERT OR UPDATE ON log_economy.match_session
 FOR EACH ROW EXECUTE FUNCTION log_economy.match_pack_storage_guard();
REVOKE ALL ON FUNCTION log_economy.match_pack_storage_guard() FROM PUBLIC;
COMMIT;
