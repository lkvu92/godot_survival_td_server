BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.resource_compaction_quarantine (
 op_date DATE PRIMARY KEY, revision_id UUID NOT NULL UNIQUE,
 source_root TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.resource_compaction_quarantine FROM PUBLIC;
CREATE TABLE IF NOT EXISTS log_economy.resource_retention_hold (
 op_date DATE NOT NULL, case_ref TEXT NOT NULL,
 placed_by NAME NOT NULL, placed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 released_by NAME, released_at TIMESTAMPTZ,
 PRIMARY KEY(op_date,case_ref),
 CHECK((released_by IS NULL)=(released_at IS NULL))
);
CREATE INDEX IF NOT EXISTS resource_retention_hold_active_idx
 ON log_economy.resource_retention_hold(op_date) WHERE released_at IS NULL;
CREATE OR REPLACE FUNCTION log_economy.place_resource_retention_hold(day DATE, reference TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF day IS NULL OR NOT isfinite(day) OR reference IS NULL OR reference !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'
  THEN RAISE EXCEPTION 'INVALID_RETENTION_HOLD'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 INSERT INTO log_economy.resource_retention_hold(op_date,case_ref,placed_by)
 VALUES(day,reference,SESSION_USER) ON CONFLICT(op_date,case_ref) DO NOTHING;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE op_date=day AND case_ref=reference AND released_at IS NOT NULL)
  THEN RAISE EXCEPTION 'RETENTION_HOLD_ALREADY_RELEASED'; END IF;
END $$;
CREATE OR REPLACE FUNCTION log_economy.release_resource_retention_hold(day DATE, reference TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF day IS NULL OR NOT isfinite(day) OR reference IS NULL OR reference !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$'
  THEN RAISE EXCEPTION 'INVALID_RETENTION_HOLD'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 UPDATE log_economy.resource_retention_hold SET released_by=SESSION_USER,released_at=clock_timestamp()
 WHERE op_date=day AND case_ref=reference AND released_at IS NULL;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE op_date=day AND case_ref=reference)
  THEN RAISE EXCEPTION 'RETENTION_HOLD_NOT_FOUND'; END IF;
END $$;
REVOKE ALL ON log_economy.resource_retention_hold FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.place_resource_retention_hold(DATE,TEXT),
 log_economy.release_resource_retention_hold(DATE,TEXT) FROM PUBLIC;
CREATE TABLE IF NOT EXISTS log_economy.resource_export_batch (
 batch_id UUID PRIMARY KEY, op_date DATE NOT NULL,
 status TEXT NOT NULL CHECK(status IN('planned','uploaded','verified','marked')),
 row_count INT NOT NULL CHECK(row_count BETWEEN 1 AND 5000),
 member_sha256 TEXT NOT NULL CHECK(member_sha256 ~ '^[a-f0-9]{64}$'),
 lease_owner TEXT NOT NULL CHECK(length(lease_owner) BETWEEN 1 AND 160), lease_until TIMESTAMPTZ NOT NULL, fence BIGINT NOT NULL CHECK(fence>0),
 object_key TEXT, file_sha256 TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 verified_at TIMESTAMPTZ, marked_at TIMESTAMPTZ,
 CHECK((object_key IS NULL AND file_sha256 IS NULL) OR
       (object_key IS NOT NULL AND file_sha256 IS NOT NULL AND length(object_key) BETWEEN 1 AND 1000 AND file_sha256 ~ '^[a-f0-9]{64}$'))
);
CREATE INDEX IF NOT EXISTS resource_export_resume_idx ON log_economy.resource_export_batch(lease_until,created_at) WHERE status<>'marked';
CREATE TABLE IF NOT EXISTS log_economy.resource_export_member (
 batch_id UUID NOT NULL REFERENCES log_economy.resource_export_batch(batch_id),
 operation_id TEXT NOT NULL, entry_no INT NOT NULL, op_date DATE NOT NULL,
 user_id UUID NOT NULL, scope TEXT NOT NULL,
 payload_text TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
 PRIMARY KEY(operation_id,entry_no,op_date),
 UNIQUE(batch_id,operation_id,entry_no,op_date),
 CHECK(payload_sha256=encode(sha256(convert_to(payload_text,'UTF8')),'hex'))
);
ALTER TABLE log_economy.resource_export_member ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE log_economy.resource_export_member ADD COLUMN IF NOT EXISTS scope TEXT;
-- Explicit atomic upgrade of earlier task-local manifests; worker must be paused.
DROP TRIGGER IF EXISTS resource_export_member_immutable ON log_economy.resource_export_member;
UPDATE log_economy.resource_export_member SET user_id=(payload_text::jsonb->>'user_id')::uuid,scope=payload_text::jsonb->>'scope'
 WHERE user_id IS NULL OR scope IS NULL;
ALTER TABLE log_economy.resource_export_member ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE log_economy.resource_export_member ALTER COLUMN scope SET NOT NULL;
ALTER TABLE log_economy.resource_export_member DROP CONSTRAINT IF EXISTS resource_export_member_owner_check;
ALTER TABLE log_economy.resource_export_member ADD CONSTRAINT resource_export_member_owner_check
 CHECK((jsonb_typeof(payload_text::jsonb->'user_id')='string' AND jsonb_typeof(payload_text::jsonb->'scope')='string'
  AND length(scope) BETWEEN 1 AND 160 AND user_id=(payload_text::jsonb->>'user_id')::uuid AND scope=payload_text::jsonb->>'scope') IS TRUE);
CREATE INDEX IF NOT EXISTS resource_export_member_batch_idx ON log_economy.resource_export_member(batch_id);
CREATE INDEX IF NOT EXISTS resource_export_member_owner_day_idx ON log_economy.resource_export_member(user_id,scope,op_date,batch_id);
CREATE OR REPLACE FUNCTION log_economy.reject_export_member_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'EXPORT_MEMBERSHIP_IMMUTABLE'; END $$;
DROP TRIGGER IF EXISTS resource_export_member_immutable ON log_economy.resource_export_member;
CREATE TRIGGER resource_export_member_immutable BEFORE UPDATE OR DELETE ON log_economy.resource_export_member
 FOR EACH ROW EXECUTE FUNCTION log_economy.reject_export_member_change();
REVOKE ALL ON FUNCTION log_economy.reject_export_member_change() FROM PUBLIC;
CREATE INDEX IF NOT EXISTS resource_ledger_unassigned_idx ON log_economy.resource_ledger(op_date,ledger_id)
 WHERE exported_at IS NULL AND export_batch_id IS NULL;

CREATE OR REPLACE FUNCTION log_economy.claim_resource_export(worker TEXT,batch_limit INT,lease_seconds INT)
RETURNS log_economy.resource_export_batch LANGUAGE plpgsql SET timezone='UTC' AS $$
DECLARE claimed log_economy.resource_export_batch; day DATE; batch UUID; count_rows INT; digest TEXT;
BEGIN
 IF worker IS NULL OR length(worker) NOT BETWEEN 1 AND 160 OR batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 5000
  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 1 AND 3600 THEN RAISE EXCEPTION 'INVALID_EXPORT_CLAIM'; END IF;
 SELECT * INTO claimed FROM log_economy.resource_export_batch
  WHERE status<>'marked' AND lease_until<=clock_timestamp() ORDER BY created_at,batch_id FOR UPDATE SKIP LOCKED LIMIT 1;
 IF FOUND THEN
  UPDATE log_economy.resource_export_batch SET lease_owner=worker,lease_until=clock_timestamp()+make_interval(secs=>lease_seconds),fence=fence+1
   WHERE batch_id=claimed.batch_id RETURNING * INTO claimed;
  RETURN claimed;
 END IF;
 SELECT op_date INTO day FROM log_economy.resource_ledger WHERE exported_at IS NULL AND export_batch_id IS NULL
  ORDER BY op_date,ledger_id FOR UPDATE SKIP LOCKED LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 batch:=gen_random_uuid();
 -- Insert a temporary valid digest; membership and final digest commit atomically.
 INSERT INTO log_economy.resource_export_batch VALUES(batch,day,'planned',1,repeat('0',64),worker,
  clock_timestamp()+make_interval(secs=>lease_seconds),1,NULL,NULL,clock_timestamp(),NULL,NULL);
 WITH chosen AS (
  SELECT * FROM log_economy.resource_ledger WHERE op_date=day AND exported_at IS NULL AND export_batch_id IS NULL
   ORDER BY ledger_id FOR UPDATE SKIP LOCKED LIMIT batch_limit
 ), members AS (
  INSERT INTO log_economy.resource_export_member(batch_id,operation_id,entry_no,op_date,user_id,scope,payload_text,payload_sha256)
  SELECT batch,operation_id,entry_no,op_date,user_id,scope,log_economy.ledger_archive_payload(to_jsonb(chosen))::text,
   encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(chosen))::text,'UTF8')),'hex') FROM chosen RETURNING *
 ) UPDATE log_economy.resource_ledger l SET export_batch_id=batch FROM members m
  WHERE (l.operation_id,l.entry_no,l.op_date)=(m.operation_id,m.entry_no,m.op_date);
 SELECT count(*),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)
  ORDER BY op_date,operation_id COLLATE "C",entry_no)::text,'UTF8')),'hex') INTO count_rows,digest
  FROM log_economy.resource_export_member WHERE batch_id=batch;
 IF count_rows=0 THEN RAISE EXCEPTION 'EMPTY_EXPORT_BATCH'; END IF;
 UPDATE log_economy.resource_export_batch SET row_count=count_rows,member_sha256=digest WHERE batch_id=batch RETURNING * INTO claimed;
 RETURN claimed;
END $$;

CREATE OR REPLACE FUNCTION log_economy.lock_resource_export(batch UUID,worker TEXT,token BIGINT)
RETURNS log_economy.resource_export_batch LANGUAGE plpgsql AS $$
DECLARE claimed log_economy.resource_export_batch;
BEGIN
 SELECT * INTO claimed FROM log_economy.resource_export_batch WHERE batch_id=batch FOR UPDATE;
 IF NOT FOUND OR claimed.status='marked' OR claimed.lease_owner IS DISTINCT FROM worker
  OR claimed.fence IS DISTINCT FROM token OR claimed.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'EXPORT_LEASE_LOST'; END IF;
 RETURN claimed;
END $$;
CREATE OR REPLACE FUNCTION log_economy.renew_resource_export(batch UUID,worker TEXT,token BIGINT,lease_seconds INT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
 IF lease_seconds IS NULL OR lease_seconds NOT BETWEEN 1 AND 3600 THEN RAISE EXCEPTION 'INVALID_EXPORT_CLAIM'; END IF;
 PERFORM log_economy.lock_resource_export(batch,worker,token);
 UPDATE log_economy.resource_export_batch SET lease_until=clock_timestamp()+make_interval(secs=>lease_seconds) WHERE batch_id=batch;
END $$;
CREATE OR REPLACE FUNCTION log_economy.record_resource_upload(batch UUID,worker TEXT,token BIGINT,object_path TEXT,file_hash TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE claimed log_economy.resource_export_batch;
BEGIN
 claimed:=log_economy.lock_resource_export(batch,worker,token);
 IF object_path IS NULL OR length(object_path) NOT BETWEEN 1 AND 1000 OR file_hash IS NULL OR file_hash !~ '^[a-f0-9]{64}$'
  THEN RAISE EXCEPTION 'INVALID_EXPORT_OBJECT'; END IF;
 IF claimed.object_key IS NOT NULL AND (claimed.object_key<>object_path OR claimed.file_sha256<>file_hash)
  THEN RAISE EXCEPTION 'EXPORT_OBJECT_CONFLICT'; END IF;
 UPDATE log_economy.resource_export_batch SET object_key=object_path,file_sha256=file_hash,
  status=CASE WHEN status='planned' THEN 'uploaded' ELSE status END WHERE batch_id=batch;
END $$;
CREATE OR REPLACE FUNCTION log_economy.verify_resource_export(batch UUID,worker TEXT,token BIGINT,object_path TEXT,file_hash TEXT,read_count INT,read_digest TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE claimed log_economy.resource_export_batch;
BEGIN
 claimed:=log_economy.lock_resource_export(batch,worker,token);
 IF claimed.status NOT IN('uploaded','verified') OR claimed.object_key IS DISTINCT FROM object_path
  OR claimed.file_sha256 IS DISTINCT FROM file_hash OR claimed.row_count IS DISTINCT FROM read_count
  OR claimed.member_sha256 IS DISTINCT FROM read_digest THEN RAISE EXCEPTION 'EXPORT_VERIFICATION_FAILED'; END IF;
 UPDATE log_economy.resource_export_batch SET status='verified',verified_at=COALESCE(verified_at,clock_timestamp()) WHERE batch_id=batch;
END $$;
CREATE OR REPLACE FUNCTION log_economy.mark_resource_export(batch UUID,worker TEXT,token BIGINT)
RETURNS VOID LANGUAGE plpgsql SET timezone='UTC' AS $$
DECLARE claimed log_economy.resource_export_batch; count_rows INT; digest TEXT;
BEGIN
 SELECT * INTO claimed FROM log_economy.resource_export_batch WHERE batch_id=batch FOR UPDATE;
 IF FOUND AND claimed.status='marked' AND claimed.lease_owner IS NOT DISTINCT FROM worker AND claimed.fence IS NOT DISTINCT FROM token THEN RETURN; END IF;
 claimed:=log_economy.lock_resource_export(batch,worker,token);
 IF claimed.status<>'verified' THEN RAISE EXCEPTION 'EXPORT_NOT_VERIFIED'; END IF;
 SELECT count(*),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)
  ORDER BY op_date,operation_id COLLATE "C",entry_no)::text,'UTF8')),'hex') INTO count_rows,digest
  FROM log_economy.resource_export_member WHERE batch_id=batch;
 IF count_rows<>claimed.row_count OR digest IS DISTINCT FROM claimed.member_sha256 THEN RAISE EXCEPTION 'EXPORT_MEMBERSHIP_DRIFT'; END IF;
 PERFORM 1 FROM log_economy.resource_ledger WHERE export_batch_id=batch FOR UPDATE;
 SELECT count(*) INTO count_rows FROM log_economy.resource_ledger l JOIN log_economy.resource_export_member m
  ON (l.operation_id,l.entry_no,l.op_date)=(m.operation_id,m.entry_no,m.op_date)
  WHERE m.batch_id=batch AND l.export_batch_id=batch AND l.exported_at IS NULL
   AND encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')=m.payload_sha256;
 IF count_rows<>claimed.row_count OR (SELECT count(*) FROM log_economy.resource_ledger WHERE export_batch_id=batch)<>claimed.row_count
  THEN RAISE EXCEPTION 'EXPORT_MEMBERSHIP_DRIFT'; END IF;
 UPDATE log_economy.resource_ledger SET exported_at=clock_timestamp() WHERE export_batch_id=batch;
 UPDATE log_economy.resource_export_batch SET status='marked',marked_at=clock_timestamp() WHERE batch_id=batch;
END $$;
REVOKE ALL ON log_economy.resource_export_batch,log_economy.resource_export_member FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.claim_resource_export(TEXT,INT,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.lock_resource_export(UUID,TEXT,BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.renew_resource_export(UUID,TEXT,BIGINT,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.record_resource_upload(UUID,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.verify_resource_export(UUID,TEXT,BIGINT,TEXT,TEXT,INT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.mark_resource_export(UUID,TEXT,BIGINT) FROM PUBLIC;
COMMIT;
