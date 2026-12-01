-- Apply after 277_profile_commands.sql.
BEGIN;
ALTER TABLE log_economy.audit_payload_outbox ADD COLUMN IF NOT EXISTS s3_key TEXT;
ALTER TABLE log_economy.audit_payload_outbox ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE log_economy.audit_payload_outbox ADD COLUMN IF NOT EXISTS s3_bucket TEXT
 CHECK(s3_bucket IS NULL OR (verified_at IS NOT NULL AND s3_key IS NOT NULL));
DROP INDEX IF EXISTS log_economy.audit_payload_pending_idx;
CREATE INDEX IF NOT EXISTS audit_payload_unbound_idx ON log_economy.audit_payload_outbox(created_at,operation_id)
 WHERE s3_bucket IS NULL;

CREATE OR REPLACE FUNCTION log_economy.pending_audit_payloads(batch_limit INT)
RETURNS TABLE(operation_id TEXT,payload_text TEXT,payload_sha256 TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'INVALID_AUDIT_BATCH_LIMIT'; END IF;
 RETURN QUERY SELECT a.operation_id,a.payload::text,a.payload_sha256
 FROM log_economy.audit_payload_outbox a
 WHERE a.s3_bucket IS NULL ORDER BY a.created_at,a.operation_id LIMIT batch_limit;
END $$;

DROP FUNCTION IF EXISTS log_economy.confirm_audit_payload(TEXT,TEXT,TEXT);
CREATE OR REPLACE FUNCTION log_economy.confirm_audit_payload(operation TEXT,digest TEXT,bucket TEXT,object_key TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
BEGIN
 IF digest IS NULL OR digest !~ '^[a-f0-9]{64}$'
  OR bucket IS NULL OR length(bucket) NOT BETWEEN 3 AND 63 OR bucket !~ '^[a-z0-9][a-z0-9.-]*[a-z0-9]$'
  OR object_key IS DISTINCT FROM 'audit-payloads/'||digest||'.json'
 THEN RAISE EXCEPTION 'INVALID_AUDIT_OBJECT'; END IF;
 UPDATE log_economy.audit_payload_outbox SET verified_at=clock_timestamp(),s3_key=object_key,s3_bucket=bucket
 WHERE operation_id=operation AND payload_sha256=digest AND s3_bucket IS NULL;
 IF FOUND THEN RETURN true; END IF;
 RETURN EXISTS(SELECT 1 FROM log_economy.audit_payload_outbox
  WHERE operation_id=operation AND payload_sha256=digest AND s3_bucket=bucket
   AND s3_key=object_key AND verified_at IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION log_economy.pending_audit_payloads(INT),
 log_economy.confirm_audit_payload(TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.verified_audit_reference(operation TEXT)
RETURNS TABLE(s3_bucket TEXT,s3_key TEXT,payload_sha256 TEXT,verified_at TIMESTAMPTZ)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
 SELECT a.s3_bucket,a.s3_key,a.payload_sha256,a.verified_at
 FROM log_economy.audit_payload_outbox a
 WHERE a.operation_id=operation AND a.s3_bucket IS NOT NULL AND a.verified_at IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION log_economy.verified_audit_reference(TEXT) FROM PUBLIC;
COMMIT;
