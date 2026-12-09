-- C277 selected-mode wave packs. Apply after 277_match_profile.sql.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.campaign_wave_pack_catalog (
 pack_sha256 TEXT PRIMARY KEY,
 stage_id TEXT NOT NULL,
 difficulty_id TEXT NOT NULL,
 content_version TEXT NOT NULL,
 pack JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(stage_id,difficulty_id,content_version),
 CHECK(pack_sha256=encode(sha256(convert_to(pack::text,'UTF8')),'hex')),
 CHECK(jsonb_typeof(pack)='object' AND octet_length(pack::text)<=1048576),
 CHECK(pack->>'stage_id'=stage_id AND pack->>'difficulty_id'=difficulty_id
   AND pack->>'content_version'=content_version AND NOT(pack ? 'run_id') AND NOT(pack ? 'seed'))
);
DROP TRIGGER IF EXISTS campaign_wave_pack_immutable ON log_economy.campaign_wave_pack_catalog;
CREATE TRIGGER campaign_wave_pack_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
 ON log_economy.campaign_wave_pack_catalog FOR EACH STATEMENT
 EXECUTE FUNCTION log_economy.reject_snapshot_pack_catalog_mutation();
CREATE OR REPLACE FUNCTION log_economy.register_campaign_wave_pack(document JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF jsonb_typeof(document) IS DISTINCT FROM 'object'
  OR jsonb_typeof(document->'document') IS DISTINCT FROM 'object'
  OR jsonb_typeof(document->'framework') IS DISTINCT FROM 'object'
  OR document ? 'run_id' OR document ? 'seed'
  OR length(document->>'stage_id') NOT BETWEEN 1 AND 128
  OR length(document->>'difficulty_id') NOT BETWEEN 1 AND 64
  OR length(document->>'content_version') NOT BETWEEN 1 AND 128
 THEN RAISE EXCEPTION 'INVALID_CAMPAIGN_WAVE_PACK'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.campaign_wave_pack_catalog(pack_sha256,stage_id,difficulty_id,content_version,pack)
 VALUES(digest,document->>'stage_id',document->>'difficulty_id',document->>'content_version',document)
 ON CONFLICT DO NOTHING;
 SELECT pack INTO stored FROM log_economy.campaign_wave_pack_catalog
  WHERE stage_id=document->>'stage_id' AND difficulty_id=document->>'difficulty_id'
   AND content_version=document->>'content_version';
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'CAMPAIGN_WAVE_PACK_CONFLICT'; END IF;
 RETURN digest;
END $$;
CREATE OR REPLACE FUNCTION log_economy.start_profile_session_events_ref(
 owner UUID,character_scope TEXT,request TEXT,command JSONB,game_mode TEXT,
 initial_snapshot JSONB,rules TEXT,ttl_seconds INT,expected_profile_version TEXT,
 new_profile JSONB,response JSONB,expected_run_version TEXT,new_run JSONB,event_plans JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE ref TEXT; packed JSONB; wave JSONB;
BEGIN
 wave:=initial_snapshot->'wave_inputs';
 ref:=wave->>'pack_ref';
 IF ref IS NULL OR ref !~ '^[0-9a-f]{64}$'
  OR wave-ARRAY['pack_ref','run_id','seed']<>'{}'::jsonb
  OR new_run->>'wave_pack_ref' IS DISTINCT FROM ref
  OR response->>'wave_pack_ref' IS DISTINCT FROM ref
  OR new_run ? 'encounter_plan' OR response ? 'encounter_plan'
 THEN RAISE EXCEPTION 'INVALID_CAMPAIGN_WAVE_REFERENCE'; END IF;
 SELECT pack INTO packed FROM log_economy.campaign_wave_pack_catalog WHERE pack_sha256=ref;
 IF packed IS NULL OR encode(sha256(convert_to(packed::text,'UTF8')),'hex')<>ref
  OR packed->>'stage_id' IS DISTINCT FROM command->>'stage_id'
  OR packed->>'difficulty_id' IS DISTINCT FROM command->>'difficulty_id'
  OR packed->>'content_version' IS DISTINCT FROM command->>'enemy_catalog_version'
 THEN RAISE EXCEPTION 'CAMPAIGN_WAVE_PACK_UNAVAILABLE'; END IF;
 initial_snapshot:=jsonb_set(initial_snapshot,'{wave_inputs}',packed||jsonb_build_object(
  'run_id',wave->'run_id','seed',wave->'seed'));
 RETURN log_economy.start_profile_session_events(owner,character_scope,request,command,game_mode,
  initial_snapshot,rules,ttl_seconds,expected_profile_version,new_profile,response,
  expected_run_version,new_run,event_plans);
END $$;
REVOKE ALL ON TABLE log_economy.campaign_wave_pack_catalog FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.register_campaign_wave_pack(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.start_profile_session_events_ref(UUID,TEXT,TEXT,JSONB,TEXT,JSONB,TEXT,INT,TEXT,JSONB,JSONB,TEXT,JSONB,JSONB) FROM PUBLIC;
COMMIT;
