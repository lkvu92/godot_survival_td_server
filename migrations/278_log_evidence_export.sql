-- Additive C277 evidence membership and precise regulatory export bounds.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.cold_match_archive_member (
 match_id UUID PRIMARY KEY,
 op_date DATE NOT NULL,
 file_sha256 TEXT NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
 recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS cold_match_archive_member_day_idx ON log_economy.cold_match_archive_member(op_date);
REVOKE ALL ON log_economy.cold_match_archive_member FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.record_cold_match_archive_export(
 p_op_date DATE, p_object_key TEXT, p_file_sha256 TEXT, p_manifest_sha256 TEXT,
 p_row_count BIGINT, p_match_ids UUID[]
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE current_count BIGINT;
BEGIN
 IF p_match_ids IS NULL OR cardinality(p_match_ids) <> p_row_count
  OR (SELECT count(DISTINCT id) FROM unnest(p_match_ids) id) <> p_row_count
  OR EXISTS (SELECT 1 FROM unnest(p_match_ids) id WHERE id IS NULL)
 THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('cold-match:'||p_op_date::text,278));
 SELECT count(*) INTO current_count FROM log_economy.match_session m
 WHERE (m.started_at AT TIME ZONE 'UTC')::date = p_op_date AND m.status IN ('settled','expired');
 IF current_count > p_row_count OR EXISTS (
  SELECT m.match_id FROM log_economy.match_session m
  WHERE (m.started_at AT TIME ZONE 'UTC')::date = p_op_date AND m.status IN ('settled','expired')
  EXCEPT SELECT unnest(p_match_ids)
 ) OR EXISTS (
  SELECT a.match_id FROM log_economy.cold_match_archive_member a WHERE a.op_date=p_op_date
  EXCEPT SELECT unnest(p_match_ids)
 ) THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_CHANGED'; END IF;
 PERFORM log_economy.record_cold_archive_export('match_session',p_op_date,p_object_key,p_file_sha256,p_manifest_sha256,p_row_count);
 DELETE FROM log_economy.cold_match_archive_member WHERE op_date=p_op_date;
 INSERT INTO log_economy.cold_match_archive_member(match_id,op_date,file_sha256)
 SELECT id,p_op_date,p_file_sha256 FROM unnest(p_match_ids) id;
 RETURN jsonb_build_object('status','RECORDED','row_count',p_row_count);
END $$;
REVOKE ALL ON FUNCTION log_economy.record_cold_match_archive_export(DATE,TEXT,TEXT,TEXT,BIGINT,UUID[]) FROM PUBLIC;

-- Existing prune function still checks day catalog. Block it whenever a terminal match
-- is absent from the exact verified file currently referenced by that catalog day.
CREATE OR REPLACE FUNCTION log_economy.guard_cold_match_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM log_economy.cold_match_archive_member a
  JOIN log_economy.cold_archive_export e ON e.dataset='match_session'
   AND e.op_date=a.op_date AND e.file_sha256=a.file_sha256
  WHERE a.match_id=OLD.match_id
 ) THEN RAISE EXCEPTION 'COLD_MATCH_MEMBERSHIP_MISSING:%',OLD.match_id; END IF;
 RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS guard_cold_match_delete ON log_economy.match_session;
CREATE TRIGGER guard_cold_match_delete BEFORE DELETE ON log_economy.match_session
FOR EACH ROW EXECUTE FUNCTION log_economy.guard_cold_match_delete();

ALTER TABLE log_economy.regulatory_export_job
 ADD COLUMN IF NOT EXISTS from_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS to_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS export_format TEXT NOT NULL DEFAULT 'json' CHECK (export_format IN ('json','md'));
UPDATE log_economy.regulatory_export_job SET
 from_at=COALESCE(from_at,from_date::timestamp AT TIME ZONE 'UTC'),
 to_at=COALESCE(to_at,(to_date+1)::timestamp AT TIME ZONE 'UTC')
WHERE from_at IS NULL OR to_at IS NULL;
-- Legacy date-only callers remain supported; the worker derives exact UTC bounds for them.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='regulatory_export_job_time_order'
  AND conrelid='log_economy.regulatory_export_job'::regclass) THEN
  ALTER TABLE log_economy.regulatory_export_job ADD CONSTRAINT regulatory_export_job_time_order CHECK (to_at>from_at);
 END IF;
END $$;

ALTER TABLE log_economy.regulatory_export_job DROP CONSTRAINT regulatory_export_job_datasets_check;
ALTER TABLE log_economy.regulatory_export_job ADD CONSTRAINT regulatory_export_job_datasets_check CHECK (
 cardinality(datasets)>=1 AND datasets <@ ARRAY[
  'identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit',
  'resource_operations','command_receipts','combat_pouch'
 ]::text[]
);

CREATE OR REPLACE FUNCTION log_economy.create_regulatory_export_job_v2(
 p_actor_id UUID, p_target_user_id UUID, p_scope TEXT,
 p_from_at TIMESTAMPTZ, p_to_at TIMESTAMPTZ, p_datasets TEXT[], p_format TEXT,
 p_legal_basis TEXT, p_reference_doc_no TEXT, p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,public,pg_temp AS $$
DECLARE result JSONB;
BEGIN
 IF p_from_at IS NULL OR p_to_at IS NULL OR p_to_at<=p_from_at
  OR p_to_at-p_from_at>interval '732 days' OR p_format IS NULL OR p_format NOT IN ('json','md')
  OR p_datasets IS NULL OR cardinality(p_datasets)=0
  OR NOT (p_datasets <@ ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit','resource_operations','command_receipts','combat_pouch']::text[])
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_REQUEST'; END IF;
 -- Reuse the existing authorization, identity and audit path with a supported base dataset.
 result:=log_economy.create_regulatory_export_job(
  p_actor_id,p_target_user_id,p_scope,
  (p_from_at AT TIME ZONE 'UTC')::date,
  ((p_to_at-interval '1 microsecond') AT TIME ZONE 'UTC')::date,
  ARRAY['identity_kyc']::text[],p_legal_basis,p_reference_doc_no,p_reason);
 UPDATE log_economy.regulatory_export_job SET
  from_at=p_from_at,to_at=p_to_at,datasets=p_datasets,export_format=p_format
 WHERE job_id=(result->>'job_id')::uuid;
 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,'user',p_target_user_id::text,COALESCE(NULLIF(btrim(p_scope),''),'all'),
  'regulatory_export_scope',left(p_reason,500),'reg_scope:'||(result->>'job_id'),
  '{}'::jsonb,jsonb_build_object('job_id',result->>'job_id','from_at',p_from_at,
    'to_at_exclusive',p_to_at,'datasets',to_jsonb(p_datasets),'export_format',p_format)
 );
 RETURN result || jsonb_build_object('from_at',p_from_at,'to_at',p_to_at,'datasets',to_jsonb(p_datasets),'export_format',p_format);
END $$;
REVOKE ALL ON FUNCTION log_economy.create_regulatory_export_job_v2(UUID,UUID,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TEXT[],TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.list_regulatory_export_jobs(
 p_target_user_id UUID DEFAULT NULL, p_limit INT DEFAULT 30
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE items JSONB;
BEGIN
 SELECT COALESCE(jsonb_agg(entry ORDER BY created_at DESC),'[]'::jsonb) INTO items FROM (
  SELECT j.created_at, jsonb_build_object(
   'job_id',j.job_id,'target_user_id',j.target_user_id,'scope',j.scope,
   'from_date',j.from_date,'to_date',j.to_date,
   'from_at',COALESCE(j.from_at,j.from_date::timestamp AT TIME ZONE 'UTC'),
   'to_at',COALESCE(j.to_at,(j.to_date+1)::timestamp AT TIME ZONE 'UTC'),
   'export_format',j.export_format,'datasets',to_jsonb(j.datasets),
   'legal_basis',j.legal_basis,'reference_doc_no',j.reference_doc_no,
   'reason',j.reason,'requested_by',j.requested_by,
   'status',CASE WHEN j.status='ready' AND j.expires_at<=clock_timestamp() THEN 'expired' ELSE j.status END,
   'manifest',j.manifest,'manifest_sha256',j.manifest_sha256,
   'artifact_key',j.artifact_key,'artifact_bytes',j.artifact_bytes,
   'has_download',(j.status='ready' AND j.artifact_zip IS NOT NULL
    AND (j.expires_at IS NULL OR j.expires_at>clock_timestamp())),
   'error_message',j.error_message,'created_at',j.created_at,
   'completed_at',j.completed_at,'expires_at',j.expires_at
  ) entry
  FROM log_economy.regulatory_export_job j
  WHERE p_target_user_id IS NULL OR j.target_user_id=p_target_user_id
  ORDER BY j.created_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit,30),1),100)
 ) q;
 RETURN items;
END $$;
REVOKE ALL ON FUNCTION log_economy.list_regulatory_export_jobs(UUID,INT) FROM PUBLIC;

COMMIT;
