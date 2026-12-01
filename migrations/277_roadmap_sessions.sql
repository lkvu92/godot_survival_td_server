-- Requires match_sessions and roadmap_catalog. No backfill or catalog GC.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.hydrate_match_snapshot(document JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
DECLARE policy JSONB; roadmap JSONB; ref TEXT;
BEGIN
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

ALTER TABLE log_economy.match_session ADD COLUMN IF NOT EXISTS roadmap_sha256 TEXT
 REFERENCES log_economy.roadmap_catalog(roadmap_sha256);
CREATE INDEX IF NOT EXISTS match_session_roadmap_idx ON log_economy.match_session(roadmap_sha256)
 WHERE roadmap_sha256 IS NOT NULL;

CREATE OR REPLACE FUNCTION log_economy.match_roadmap_storage_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE policy JSONB; ref TEXT;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.roadmap_sha256 IS DISTINCT FROM OLD.roadmap_sha256
   OR (OLD.roadmap_sha256 IS NOT NULL AND NEW.snapshot IS DISTINCT FROM OLD.snapshot)
   OR (OLD.roadmap_sha256 IS NULL AND NEW.snapshot->'snapshot_version'='3'::jsonb
       AND NEW.snapshot#>'{settlement_inputs,version}'='3'::jsonb)
   THEN RAISE EXCEPTION 'IMMUTABLE_MATCH_ROADMAP'; END IF;
  RETURN NEW;
 END IF;
 policy:=NEW.snapshot->'settlement_inputs';
 IF NEW.roadmap_sha256 IS NOT NULL OR
  (NEW.snapshot->'snapshot_version'='3'::jsonb AND policy->'version'='3'::jsonb)
  THEN RAISE EXCEPTION 'INVALID_MATCH_ROADMAP_INPUT'; END IF;
 IF NEW.snapshot->'snapshot_version'='3'::jsonb AND policy->'version'='2'::jsonb THEN
  IF octet_length(NEW.snapshot::text)>262144
   OR NOT(policy ?& ARRAY['version','stamina','boosts','roadmap'])
   OR policy-ARRAY['version','stamina','boosts','roadmap']<>'{}'::jsonb
   THEN RAISE EXCEPTION 'INVALID_MATCH_ROADMAP_INPUT'; END IF;
  ref:=log_economy.register_roadmap_catalog(policy->'roadmap');
  NEW.snapshot:=jsonb_set(NEW.snapshot,'{settlement_inputs}',
   (policy-'roadmap')||jsonb_build_object('version',3,'roadmap_ref',ref));
  NEW.roadmap_sha256:=ref;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS match_roadmap_storage_guard ON log_economy.match_session;
CREATE TRIGGER match_roadmap_storage_guard BEFORE INSERT OR UPDATE ON log_economy.match_session
 FOR EACH ROW EXECUTE FUNCTION log_economy.match_roadmap_storage_guard();
REVOKE ALL ON FUNCTION log_economy.hydrate_match_snapshot(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.match_roadmap_storage_guard() FROM PUBLIC;
COMMIT;
