-- Optional after 277_snapshot_pack_sessions.sql. Trigger order and validation stay intact.
BEGIN;
SET LOCAL lock_timeout='3s';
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
  -- Drop the large subtrees before concatenation, avoiding a second copy of
  -- wave documents, hero definitions and rewards that are replaced below.
  NEW.snapshot:=(NEW.snapshot-ARRAY['combat_rules','wave_inputs','hero_inputs','reward_rules'])||jsonb_build_object(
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
REVOKE ALL ON FUNCTION log_economy.match_pack_storage_guard() FROM PUBLIC;
COMMIT;
