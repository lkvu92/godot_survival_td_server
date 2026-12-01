-- C277 Phase 4: Regulatory export jobs (ND 147/2024/ND-CP & ND 53/2022/ND-CP),
-- atomic audit logging, S3/inline ZIP evidence packaging, and log health summary.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.regulatory_export_job (
 job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 target_user_id UUID NOT NULL,
 scope TEXT NOT NULL DEFAULT 'all' CHECK (length(scope) BETWEEN 1 AND 160),
 from_date DATE NOT NULL,
 to_date DATE NOT NULL,
 datasets TEXT[] NOT NULL CHECK (
  cardinality(datasets) >= 1
  AND datasets <@ ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit']::text[]
 ),
 legal_basis TEXT NOT NULL CHECK (legal_basis IN ('regulatory_inspection','cs_dispute','data_subject_request','internal_audit')),
 reference_doc_no TEXT NOT NULL CHECK (length(btrim(reference_doc_no)) BETWEEN 2 AND 128),
 reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
 requested_by UUID NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','failed','expired')),
 manifest JSONB,
 manifest_sha256 TEXT CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[a-f0-9]{64}$'),
 artifact_key TEXT CHECK (artifact_key IS NULL OR length(artifact_key) BETWEEN 1 AND 1000),
 artifact_bytes BIGINT CHECK (artifact_bytes IS NULL OR artifact_bytes >= 0),
 artifact_zip BYTEA,
 error_message TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 completed_at TIMESTAMPTZ,
 expires_at TIMESTAMPTZ,
 CHECK (to_date >= from_date AND to_date - from_date <= 731)
);
CREATE INDEX IF NOT EXISTS regulatory_export_job_user_idx
 ON log_economy.regulatory_export_job(target_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS regulatory_export_job_status_idx
 ON log_economy.regulatory_export_job(status, created_at) WHERE status IN ('pending','ready');
REVOKE ALL ON log_economy.regulatory_export_job FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.create_regulatory_export_job(
 p_actor_id UUID,
 p_target_user_id UUID,
 p_scope TEXT,
 p_from_date DATE,
 p_to_date DATE,
 p_datasets TEXT[],
 p_legal_basis TEXT,
 p_reference_doc_no TEXT,
 p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,public,pg_temp AS $$
DECLARE clean_scope TEXT:=COALESCE(NULLIF(btrim(p_scope),''),'all');
 clean_ref TEXT:=btrim(COALESCE(p_reference_doc_no,''));
 clean_reason TEXT:=btrim(COALESCE(p_reason,''));
 job_row log_economy.regulatory_export_job%ROWTYPE;
 audit_reason TEXT;
BEGIN
 IF p_actor_id IS NULL OR p_target_user_id IS NULL
  OR p_from_date IS NULL OR p_to_date IS NULL OR NOT isfinite(p_from_date) OR NOT isfinite(p_to_date)
  OR p_to_date < p_from_date OR p_to_date - p_from_date > 731
  OR p_datasets IS NULL OR cardinality(p_datasets) = 0
  OR NOT (p_datasets <@ ARRAY['identity_kyc','playtime_sessions','payments','asset_ledger','admin_audit']::text[])
  OR p_legal_basis NOT IN ('regulatory_inspection','cs_dispute','data_subject_request','internal_audit')
  OR length(clean_ref) NOT BETWEEN 2 AND 128
  OR length(clean_reason) NOT BETWEEN 5 AND 500
  OR length(clean_scope) NOT BETWEEN 1 AND 160
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_REQUEST'; END IF;

 IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_target_user_id) THEN
  RAISE EXCEPTION 'USER_NOT_FOUND';
 END IF;

 INSERT INTO log_economy.regulatory_export_job(
  target_user_id, scope, from_date, to_date, datasets, legal_basis, reference_doc_no, reason, requested_by
 ) VALUES (
  p_target_user_id, clean_scope, p_from_date, p_to_date, p_datasets, p_legal_basis, clean_ref, clean_reason, p_actor_id
 ) RETURNING * INTO job_row;

 audit_reason:=left('[' || p_legal_basis || ' | ' || clean_ref || '] ' || clean_reason, 500);
 IF to_regclass('public.player_data_export_audit') IS NOT NULL THEN
  INSERT INTO public.player_data_export_audit(actor_id, subject_id, reason, request_id)
  VALUES (p_actor_id, p_target_user_id, audit_reason, 'reg_job:' || job_row.job_id::text);
 END IF;

 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,
  'user',
  p_target_user_id::text,
  clean_scope,
  'regulatory_export_request',
  audit_reason,
  'reg_req:' || job_row.job_id::text,
  '{}'::jsonb,
  jsonb_build_object(
   'job_id', job_row.job_id,
   'from_date', p_from_date,
   'to_date', p_to_date,
   'datasets', to_jsonb(p_datasets),
   'legal_basis', p_legal_basis,
   'reference_doc_no', clean_ref
  )
 );

 RETURN jsonb_build_object(
  'job_id', job_row.job_id,
  'target_user_id', job_row.target_user_id,
  'scope', job_row.scope,
  'from_date', job_row.from_date,
  'to_date', job_row.to_date,
  'datasets', to_jsonb(job_row.datasets),
  'legal_basis', job_row.legal_basis,
  'reference_doc_no', job_row.reference_doc_no,
  'reason', job_row.reason,
  'requested_by', job_row.requested_by,
  'status', job_row.status,
  'created_at', job_row.created_at
 );
END $$;
REVOKE ALL ON FUNCTION log_economy.create_regulatory_export_job(UUID,UUID,TEXT,DATE,DATE,TEXT[],TEXT,TEXT,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.list_regulatory_export_jobs(
 p_target_user_id UUID DEFAULT NULL,
 p_limit INT DEFAULT 30
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE capped INT:=LEAST(GREATEST(COALESCE(p_limit,30),1),100);
 items JSONB;
BEGIN
 SELECT COALESCE(jsonb_agg(row_json ORDER BY created_at DESC), '[]'::jsonb) INTO items
 FROM (
  SELECT j.created_at, jsonb_build_object(
   'job_id', j.job_id,
   'target_user_id', j.target_user_id,
   'scope', j.scope,
   'from_date', j.from_date,
   'to_date', j.to_date,
   'datasets', to_jsonb(j.datasets),
   'legal_basis', j.legal_basis,
   'reference_doc_no', j.reference_doc_no,
   'reason', j.reason,
   'requested_by', j.requested_by,
   'status', CASE WHEN j.status='ready' AND j.expires_at IS NOT NULL AND j.expires_at<=clock_timestamp() THEN 'expired' ELSE j.status END,
   'manifest', j.manifest,
   'manifest_sha256', j.manifest_sha256,
   'artifact_key', j.artifact_key,
   'artifact_bytes', j.artifact_bytes,
   'has_download', (j.status='ready' AND j.artifact_zip IS NOT NULL AND (j.expires_at IS NULL OR j.expires_at>clock_timestamp())),
   'error_message', j.error_message,
   'created_at', j.created_at,
   'completed_at', j.completed_at,
   'expires_at', j.expires_at
  ) AS row_json
  FROM log_economy.regulatory_export_job j
  WHERE p_target_user_id IS NULL OR j.target_user_id = p_target_user_id
  ORDER BY j.created_at DESC
  LIMIT capped
 ) q;
 RETURN items;
END $$;
REVOKE ALL ON FUNCTION log_economy.list_regulatory_export_jobs(UUID,INT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.download_regulatory_export_job(
 p_actor_id UUID,
 p_job_id UUID,
 p_reason TEXT DEFAULT 'Tải gói hồ sơ pháp lý'
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE job_row log_economy.regulatory_export_job%ROWTYPE;
 clean_reason TEXT:=COALESCE(NULLIF(btrim(p_reason),''),'Tải gói hồ sơ pháp lý');
 req_id TEXT;
BEGIN
 IF p_actor_id IS NULL OR p_job_id IS NULL THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_DOWNLOAD'; END IF;
 SELECT * INTO job_row FROM log_economy.regulatory_export_job WHERE job_id = p_job_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_FOUND'; END IF;
 IF job_row.status <> 'ready' OR (job_row.expires_at IS NOT NULL AND job_row.expires_at <= clock_timestamp()) THEN
  RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_READY';
 END IF;
 IF job_row.artifact_zip IS NULL THEN RAISE EXCEPTION 'REGULATORY_EXPORT_ARTIFACT_MISSING'; END IF;

 req_id:='dl:' || p_job_id::text || ':' || to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSMS');
 PERFORM log_economy.record_admin_audit(
  p_actor_id::text,
  'user',
  job_row.target_user_id::text,
  job_row.scope,
  'regulatory_export_download',
  left('[' || job_row.reference_doc_no || '] ' || clean_reason, 500),
  req_id,
  '{}'::jsonb,
  jsonb_build_object('job_id', job_row.job_id, 'manifest_sha256', job_row.manifest_sha256, 'artifact_bytes', job_row.artifact_bytes)
 );

 RETURN jsonb_build_object(
  'job_id', job_row.job_id,
  'target_user_id', job_row.target_user_id,
  'reference_doc_no', job_row.reference_doc_no,
  'filename', 'regulatory-export-' || left(job_row.target_user_id::text, 8) || '-' || to_char(job_row.from_date,'YYYYMMDD') || '-' || to_char(job_row.to_date,'YYYYMMDD') || '.zip',
  'manifest', job_row.manifest,
  'manifest_sha256', job_row.manifest_sha256,
  'artifact_key', job_row.artifact_key,
  'artifact_bytes', job_row.artifact_bytes,
  'artifact_base64', regexp_replace(encode(job_row.artifact_zip, 'base64'), E'[\\r\\n]+', '', 'g')
 );
END $$;
REVOKE ALL ON FUNCTION log_economy.download_regulatory_export_job(UUID,UUID,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.complete_regulatory_export_job(
 p_job_id UUID,
 p_manifest JSONB,
 p_manifest_sha256 TEXT,
 p_artifact_key TEXT,
 p_artifact_bytes BIGINT,
 p_artifact_zip BYTEA,
 p_ttl_days INT DEFAULT 7
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF p_job_id IS NULL OR p_manifest IS NULL OR jsonb_typeof(p_manifest) <> 'object'
  OR p_manifest_sha256 IS NULL OR p_manifest_sha256 !~ '^[a-f0-9]{64}$'
  OR p_artifact_bytes IS NULL OR p_artifact_bytes < 0
  OR p_ttl_days IS NULL OR p_ttl_days NOT BETWEEN 1 AND 30
 THEN RAISE EXCEPTION 'INVALID_REGULATORY_EXPORT_COMPLETE'; END IF;
 UPDATE log_economy.regulatory_export_job
 SET status='ready',
     manifest=p_manifest,
     manifest_sha256=p_manifest_sha256,
     artifact_key=p_artifact_key,
     artifact_bytes=p_artifact_bytes,
     artifact_zip=p_artifact_zip,
     error_message=NULL,
     completed_at=clock_timestamp(),
     expires_at=clock_timestamp() + make_interval(days => p_ttl_days)
 WHERE job_id=p_job_id AND status IN ('pending','processing');
 IF NOT FOUND THEN RAISE EXCEPTION 'REGULATORY_EXPORT_NOT_PENDING'; END IF;
END $$;
REVOKE ALL ON FUNCTION log_economy.complete_regulatory_export_job(UUID,JSONB,TEXT,TEXT,BIGINT,BYTEA,INT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.fail_regulatory_export_job(
 p_job_id UUID, p_error TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 UPDATE log_economy.regulatory_export_job
 SET status='failed', error_message=left(COALESCE(p_error,'unknown'),500), completed_at=clock_timestamp()
 WHERE job_id=p_job_id AND status IN ('pending','processing');
END $$;
REVOKE ALL ON FUNCTION log_economy.fail_regulatory_export_job(UUID,TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.expire_regulatory_export_jobs()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE expired_cnt BIGINT:=0;
BEGIN
 WITH upd AS (
  UPDATE log_economy.regulatory_export_job
  SET status='expired', artifact_zip=NULL
  WHERE status='ready' AND expires_at IS NOT NULL AND expires_at <= clock_timestamp()
  RETURNING job_id
 ) SELECT count(*) INTO expired_cnt FROM upd;
 RETURN jsonb_build_object('status','PASS','expired_count',expired_cnt);
END $$;
REVOKE ALL ON FUNCTION log_economy.expire_regulatory_export_jobs() FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.admin_log_health_summary()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE tables_json JSONB;
 total_bytes BIGINT:=0;
 ledger_unexported BIGINT:=0;
 cold_exports BIGINT:=0;
 active_holds BIGINT:=0;
 mismatches BIGINT:=0;
 receipt_cnt BIGINT:=0;
 receipt_bytes BIGINT:=0;
 pending_jobs BIGINT:=0;
BEGIN
 SELECT COALESCE(sum(pg_total_relation_size('log_economy.'||tablename)),0),
        COALESCE(jsonb_agg(jsonb_build_object(
         'name', tablename,
         'heap_bytes', pg_relation_size('log_economy.'||tablename),
         'index_bytes', pg_indexes_size('log_economy.'||tablename),
         'total_bytes', pg_total_relation_size('log_economy.'||tablename)
        ) ORDER BY pg_total_relation_size('log_economy.'||tablename) DESC), '[]'::jsonb)
 INTO total_bytes, tables_json
 FROM (
  SELECT tablename FROM pg_tables WHERE schemaname='log_economy'
  ORDER BY pg_total_relation_size('log_economy.'||tablename) DESC LIMIT 20
 ) t;

 SELECT count(*) FILTER (WHERE exported_at IS NULL) INTO ledger_unexported FROM log_economy.resource_ledger;
 SELECT count(*) INTO cold_exports FROM log_economy.cold_archive_export;
 SELECT count(*) INTO active_holds FROM log_economy.resource_retention_hold WHERE released_at IS NULL;
 SELECT count(*), pg_total_relation_size('log_economy.profile_command_receipt') INTO receipt_cnt, receipt_bytes FROM log_economy.profile_command_receipt;
 SELECT count(*) INTO pending_jobs FROM log_economy.regulatory_export_job WHERE status IN ('pending','processing');

 WITH ledger_sum AS (
  SELECT user_id, scope, asset_type, asset_id, COALESCE(sum(delta),0) AS total_delta
  FROM log_economy.resource_ledger GROUP BY 1,2,3,4
 ), cmp AS (
  SELECT COALESCE(b.balance,0) AS bal, COALESCE(l.total_delta,0) AS led
  FROM log_economy.resource_balance b
  FULL OUTER JOIN ledger_sum l USING (user_id, scope, asset_type, asset_id)
 ) SELECT count(*) INTO mismatches FROM cmp WHERE bal <> led;

 RETURN jsonb_build_object(
  'total_log_economy_bytes', total_bytes,
  'unexported_ledger', ledger_unexported,
  'cold_archive_count', cold_exports,
  'active_holds', active_holds,
  'balance_mismatches', mismatches,
  'receipt_rows', receipt_cnt,
  'receipt_total_bytes', receipt_bytes,
  'pending_regulatory_jobs', pending_jobs,
  'hot_retention_days', 14,
  'tables', tables_json
 );
END $$;
REVOKE ALL ON FUNCTION log_economy.admin_log_health_summary() FROM PUBLIC;

COMMIT;
