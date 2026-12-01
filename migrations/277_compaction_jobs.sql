BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.resource_compaction_job (
 revision_id UUID PRIMARY KEY,op_date DATE NOT NULL,previous_revision UUID,
 groups JSONB NOT NULL,source_batches UUID[] NOT NULL,source_root TEXT NOT NULL,row_count BIGINT NOT NULL,
 config JSONB NOT NULL,status TEXT NOT NULL CHECK(status IN('planned','published','obsolete')),
 lease_owner TEXT NOT NULL,lease_until TIMESTAMPTZ NOT NULL,fence BIGINT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),finished_at TIMESTAMPTZ,objects JSONB
);
CREATE UNIQUE INDEX IF NOT EXISTS resource_compaction_job_day_idx
 ON log_economy.resource_compaction_job(op_date) WHERE status='planned';
DO $hold$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
  WHERE conrelid='log_economy.resource_compaction_quarantine'::regclass
    AND conname='resource_compaction_quarantine_revision_id_fkey') THEN
  ALTER TABLE log_economy.resource_compaction_quarantine
   ADD CONSTRAINT resource_compaction_quarantine_revision_id_fkey
   FOREIGN KEY(revision_id) REFERENCES log_economy.resource_compaction_job(revision_id);
 END IF;
END $hold$;
CREATE OR REPLACE FUNCTION log_economy.quarantine_resource_compaction(id UUID,worker TEXT,token BIGINT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE job log_economy.resource_compaction_job;day DATE;
BEGIN
 SELECT op_date INTO day FROM log_economy.resource_compaction_job WHERE revision_id=id;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE revision_id=id FOR UPDATE;
 IF job.status<>'planned' OR job.lease_owner IS DISTINCT FROM worker OR job.fence IS DISTINCT FROM token
  OR job.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 INSERT INTO log_economy.resource_compaction_quarantine(op_date,revision_id,source_root)
 VALUES(day,id,job.source_root) ON CONFLICT(op_date) DO NOTHING;
END $$;
CREATE OR REPLACE FUNCTION log_economy.protect_compaction_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'COMPACTION_PLAN_IMMUTABLE'; END IF;
 IF (to_jsonb(NEW)-ARRAY['status','lease_owner','lease_until','fence','finished_at','objects'])
 IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','lease_owner','lease_until','fence','finished_at','objects'])
 OR OLD.status<>'planned' THEN RAISE EXCEPTION 'COMPACTION_PLAN_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS compaction_job_immutable ON log_economy.resource_compaction_job;
CREATE TRIGGER compaction_job_immutable BEFORE UPDATE OR DELETE ON log_economy.resource_compaction_job
 FOR EACH ROW EXECUTE FUNCTION log_economy.protect_compaction_job();

CREATE OR REPLACE FUNCTION log_economy.claim_resource_compaction(day DATE,worker TEXT,seconds INT,settings JSONB)
RETURNS JSONB LANGUAGE plpgsql SET timezone='UTC' AS $$
DECLARE job log_economy.resource_compaction_job;active UUID;inputs JSONB;ids UUID[];root TEXT;total BIGINT;
BEGIN
 IF day IS NULL OR worker IS NULL OR length(worker) NOT BETWEEN 1 AND 160 OR seconds IS NULL OR seconds NOT BETWEEN 30 AND 900
 OR jsonb_typeof(settings) IS DISTINCT FROM 'object' OR octet_length(settings::text)>65536 THEN RAISE EXCEPTION 'INVALID_COMPACTION_CLAIM'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine WHERE op_date=day)
  THEN RAISE EXCEPTION 'COMPACTION_QUARANTINED'; END IF;
 SELECT revision_id INTO active FROM log_economy.resource_archive_day WHERE op_date=day;
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE op_date=day AND status='planned' FOR UPDATE;
 IF FOUND THEN
  IF active IS DISTINCT FROM job.previous_revision THEN
   UPDATE log_economy.resource_compaction_job SET status='obsolete',finished_at=clock_timestamp() WHERE revision_id=job.revision_id;
  ELSE
   IF job.lease_until>clock_timestamp() THEN RETURN NULL; END IF;
   UPDATE log_economy.resource_compaction_job SET lease_owner=worker,lease_until=clock_timestamp()+make_interval(secs=>seconds),fence=fence+1
    WHERE revision_id=job.revision_id RETURNING * INTO job;
   RETURN to_jsonb(job);
  END IF;
 END IF;
 SELECT jsonb_agg(to_jsonb(g) ORDER BY group_id) INTO inputs FROM
  (SELECT * FROM log_economy.resource_archive_groups WHERE op_date=day ORDER BY group_id LIMIT 10001) g;
 IF jsonb_array_length(inputs)>10000 THEN RAISE EXCEPTION 'COMPACTION_SOURCE_LIMIT'; END IF;
 IF inputs IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(inputs) g WHERE g->>'group_id' LIKE 'raw:%') THEN RETURN NULL; END IF;
 SELECT array_agg(id ORDER BY id) INTO ids FROM
  (SELECT DISTINCT b.value::uuid id FROM jsonb_array_elements(inputs) g CROSS JOIN LATERAL jsonb_array_elements_text(g->'source_batches') b) s;
 IF cardinality(ids)>100000 OR (SELECT sum(jsonb_array_length(g->'objects')) FROM jsonb_array_elements(inputs) g)>10000
 THEN RAISE EXCEPTION 'COMPACTION_SOURCE_LIMIT'; END IF;
 SELECT sum(row_count),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(batch_id,op_date,row_count,member_sha256) ORDER BY batch_id)::text,'UTF8')),'hex')
 INTO total,root FROM log_economy.resource_export_batch WHERE batch_id=ANY(ids);
 INSERT INTO log_economy.resource_compaction_job(revision_id,op_date,previous_revision,groups,source_batches,source_root,row_count,config,status,lease_owner,lease_until,fence)
 VALUES(gen_random_uuid(),day,active,inputs,ids,root,total,settings,'planned',worker,clock_timestamp()+make_interval(secs=>seconds),1) RETURNING * INTO job;
 RETURN to_jsonb(job);
END $$;

CREATE OR REPLACE FUNCTION log_economy.renew_resource_compaction(id UUID,worker TEXT,token BIGINT,seconds INT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
 IF seconds IS NULL OR seconds NOT BETWEEN 30 AND 900 THEN RAISE EXCEPTION 'INVALID_COMPACTION_LEASE'; END IF;
 UPDATE log_economy.resource_compaction_job SET lease_until=clock_timestamp()+make_interval(secs=>seconds)
 WHERE revision_id=id AND status='planned' AND lease_owner=worker AND fence=token AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
END $$;

CREATE OR REPLACE FUNCTION log_economy.finish_resource_compaction(id UUID,worker TEXT,token BIGINT,outputs JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE job log_economy.resource_compaction_job;day DATE;
BEGIN
 SELECT op_date INTO day FROM log_economy.resource_compaction_job WHERE revision_id=id;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 SELECT * INTO job FROM log_economy.resource_compaction_job WHERE revision_id=id FOR UPDATE;
 IF job.status='published' AND job.lease_owner=worker AND job.fence=token AND job.objects=outputs THEN RETURN id; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine WHERE op_date=day)
  THEN RAISE EXCEPTION 'COMPACTION_QUARANTINED'; END IF;
 IF job.status<>'planned' OR job.lease_owner IS DISTINCT FROM worker OR job.fence IS DISTINCT FROM token OR job.lease_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'COMPACTION_LEASE_LOST'; END IF;
 PERFORM log_economy.publish_resource_compaction(id,day,job.previous_revision,job.source_batches,outputs,job.source_root);
 UPDATE log_economy.resource_compaction_job SET status='published',objects=outputs,finished_at=clock_timestamp() WHERE revision_id=id;
 RETURN id;
END $$;
CREATE OR REPLACE FUNCTION log_economy.resource_compaction_candidates(first_day DATE,last_day DATE,max_days INT,min_age_seconds INT)
RETURNS TABLE(op_date DATE) LANGUAGE plpgsql AS $$
BEGIN
 IF first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day>3659
 OR max_days IS NULL OR max_days NOT BETWEEN 1 AND 100 OR min_age_seconds IS NULL OR min_age_seconds NOT BETWEEN 0 AND 31536000
 THEN RAISE EXCEPTION 'INVALID_COMPACTION_SCHEDULE'; END IF;
 RETURN QUERY
 WITH pending AS (
  SELECT j.op_date,j.created_at AS oldest FROM log_economy.resource_compaction_job j
  LEFT JOIN log_economy.resource_archive_day d ON d.op_date=j.op_date
  WHERE j.op_date BETWEEN first_day AND last_day AND j.status='planned'
   AND (j.lease_until<=clock_timestamp() OR j.previous_revision IS DISTINCT FROM d.revision_id)
 ), raw AS (
  SELECT b.op_date,min(b.marked_at) AS oldest FROM log_economy.resource_export_batch b
  WHERE b.op_date BETWEEN first_day AND last_day AND b.status='marked' AND b.verified_at IS NOT NULL
   AND b.marked_at<=clock_timestamp()-make_interval(secs=>min_age_seconds)
   AND NOT EXISTS(SELECT 1 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_source s ON s.revision_id=d.revision_id
    WHERE d.op_date=b.op_date AND s.batch_id=b.batch_id)
  GROUP BY b.op_date
 ), candidates AS (SELECT * FROM pending UNION ALL SELECT * FROM raw)
 SELECT c.op_date FROM candidates c WHERE NOT EXISTS(
  SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date=c.op_date
 ) AND NOT EXISTS(
  SELECT 1 FROM log_economy.resource_compaction_job j LEFT JOIN log_economy.resource_archive_day d ON d.op_date=j.op_date
  WHERE j.op_date=c.op_date AND j.status='planned' AND j.lease_until>clock_timestamp()
   AND j.previous_revision IS NOT DISTINCT FROM d.revision_id)
 GROUP BY c.op_date ORDER BY min(c.oldest),c.op_date LIMIT max_days;
END $$;
REVOKE ALL ON FUNCTION log_economy.resource_compaction_candidates(DATE,DATE,INT,INT) FROM PUBLIC;
REVOKE ALL ON log_economy.resource_compaction_job,log_economy.resource_compaction_quarantine FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.protect_compaction_job(),
 log_economy.claim_resource_compaction(DATE,TEXT,INT,JSONB),log_economy.renew_resource_compaction(UUID,TEXT,BIGINT,INT),
 log_economy.finish_resource_compaction(UUID,TEXT,BIGINT,JSONB),
 log_economy.quarantine_resource_compaction(UUID,TEXT,BIGINT) FROM PUBLIC;
COMMIT;
