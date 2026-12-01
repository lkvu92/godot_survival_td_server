-- C277 Phase 3: Verified S3 cold-archive catalog for matches/operations,
-- guarded 14-day terminal match_session pruning, and post-compaction export_member retirement.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.cold_archive_export (
 dataset TEXT NOT NULL CHECK (dataset IN ('match_session','campaign_wave_observation','resource_operation')),
 op_date DATE NOT NULL,
 object_key TEXT NOT NULL CHECK (length(object_key) BETWEEN 1 AND 1000),
 file_sha256 TEXT NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
 manifest_sha256 TEXT NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
 row_count BIGINT NOT NULL CHECK (row_count >= 0),
 exported_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (dataset, op_date)
);
REVOKE ALL ON log_economy.cold_archive_export FROM PUBLIC;

CREATE TABLE IF NOT EXISTS log_economy.resource_member_retired_day (
 op_date DATE PRIMARY KEY,
 revision_id UUID NOT NULL,
 retired_rows BIGINT NOT NULL CHECK (retired_rows >= 0),
 retired_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.resource_member_retired_day FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.record_cold_archive_export(
 p_dataset TEXT, p_op_date DATE, p_object_key TEXT,
 p_file_sha256 TEXT, p_manifest_sha256 TEXT, p_row_count BIGINT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE today_utc DATE:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
 IF p_dataset IS NULL OR p_dataset NOT IN ('match_session','campaign_wave_observation','resource_operation')
  OR p_op_date IS NULL OR NOT isfinite(p_op_date) OR p_op_date >= today_utc
  OR p_object_key IS NULL OR length(p_object_key) NOT BETWEEN 1 AND 1000
  OR p_file_sha256 IS NULL OR p_file_sha256 !~ '^[a-f0-9]{64}$'
  OR p_manifest_sha256 IS NULL OR p_manifest_sha256 !~ '^[a-f0-9]{64}$'
  OR p_row_count IS NULL OR p_row_count < 0
 THEN RAISE EXCEPTION 'INVALID_COLD_ARCHIVE_EXPORT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('cold-archive:'||p_dataset||':'||to_char(p_op_date,'YYYY-MM-DD'),277));
 INSERT INTO log_economy.cold_archive_export(dataset,op_date,object_key,file_sha256,manifest_sha256,row_count)
 VALUES(p_dataset,p_op_date,p_object_key,p_file_sha256,p_manifest_sha256,p_row_count)
 ON CONFLICT (dataset, op_date) DO UPDATE SET
  object_key = EXCLUDED.object_key,
  file_sha256 = EXCLUDED.file_sha256,
  manifest_sha256 = EXCLUDED.manifest_sha256,
  row_count = EXCLUDED.row_count,
  exported_at = clock_timestamp();
 RETURN jsonb_build_object('status','RECORDED','dataset',p_dataset,'op_date',p_op_date,'row_count',p_row_count);
END $$;
REVOKE ALL ON FUNCTION log_economy.record_cold_archive_export(TEXT,DATE,TEXT,TEXT,TEXT,BIGINT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.prune_terminal_match_sessions(
 p_cutoff TIMESTAMPTZ, p_limit INT DEFAULT 500
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE targets UUID[]; deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR p_cutoff > clock_timestamp() - interval '14 days' THEN
  RAISE EXCEPTION 'INVALID_MATCH_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 2000 THEN
  RAISE EXCEPTION 'INVALID_MATCH_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_sessions',0,'cutoff',p_cutoff);
 END IF;
 SELECT COALESCE(array_agg(q.match_id),'{}'::uuid[]) INTO targets FROM (
  SELECT m.match_id
  FROM log_economy.match_session m
  WHERE m.status IN ('settled','expired')
    AND COALESCE(m.settled_at, m.abandoned_at, m.expires_at) < p_cutoff
    AND EXISTS (
     SELECT 1 FROM log_economy.cold_archive_export e
     WHERE e.dataset = 'match_session'
       AND e.op_date = (m.started_at AT TIME ZONE 'UTC')::date
    )
    AND (
     NOT EXISTS (SELECT 1 FROM log_economy.campaign_wave_observation w WHERE w.match_id = m.match_id)
     OR EXISTS (
      SELECT 1 FROM log_economy.cold_archive_export e2
      WHERE e2.dataset = 'campaign_wave_observation'
        AND e2.op_date = (SELECT (max(w2.observed_at) AT TIME ZONE 'UTC')::date FROM log_economy.campaign_wave_observation w2 WHERE w2.match_id = m.match_id)
     )
    )
  ORDER BY COALESCE(m.settled_at, m.abandoned_at, m.expires_at), m.match_id
  LIMIT p_limit
 ) q;
 IF COALESCE(array_length(targets,1),0) = 0 THEN
  RETURN jsonb_build_object('status','PASS','deleted_sessions',0,'cutoff',p_cutoff);
 END IF;
 DELETE FROM log_economy.match_checkpoint_policy WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint_intent WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_checkpoint_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_progression_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.match_progression WHERE match_id = ANY(targets);
 DELETE FROM log_economy.campaign_shadow_stream_receipt WHERE match_id = ANY(targets);
 DELETE FROM log_economy.campaign_wave_observation WHERE match_id = ANY(targets);
 WITH gone AS (
  DELETE FROM log_economy.match_session WHERE match_id = ANY(targets) RETURNING match_id
 )
 SELECT count(*) INTO deleted_cnt FROM gone;
 RETURN jsonb_build_object('status','PASS','deleted_sessions',deleted_cnt,'cutoff',p_cutoff);
END $$;
REVOKE ALL ON FUNCTION log_economy.prune_terminal_match_sessions(TIMESTAMPTZ,INT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.reject_export_member_change()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP = 'DELETE' AND current_setting('c277.retiring_members', true) = 'on' THEN
  RETURN OLD;
 END IF;
 RAISE EXCEPTION 'EXPORT_MEMBERSHIP_IMMUTABLE';
END $$;

CREATE OR REPLACE FUNCTION log_economy.prune_retired_export_members(
 p_cutoff DATE, p_limit INT DEFAULT 5000
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE today_utc DATE:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
 deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR NOT isfinite(p_cutoff) OR p_cutoff > today_utc - 7 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20000 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_rows',0,'cutoff',p_cutoff);
 END IF;
 PERFORM set_config('c277.retiring_members', 'on', true);
 WITH victims AS (
  SELECT m.ctid AS rid, m.op_date
  FROM log_economy.resource_export_member m
  WHERE m.op_date < p_cutoff
    AND EXISTS (
     SELECT 1 FROM log_economy.resource_retired_week rw
     WHERE rw.week_start <= m.op_date AND m.op_date < rw.week_start + 7
    )
    AND EXISTS (
     SELECT 1 FROM log_economy.resource_archive_day ad WHERE ad.op_date = m.op_date
    )
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date = m.op_date
    )
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_retention_hold h WHERE h.op_date = m.op_date AND h.released_at IS NULL
    )
  ORDER BY m.op_date, m.operation_id, m.entry_no
  LIMIT p_limit
 ), deleted AS (
  DELETE FROM log_economy.resource_export_member m
  USING victims v
  WHERE m.ctid = v.rid
  RETURNING m.op_date
 ), summary AS (
  SELECT d.op_date, count(*)::bigint AS n FROM deleted d GROUP BY d.op_date
 ), upserted AS (
  INSERT INTO log_economy.resource_member_retired_day(op_date, revision_id, retired_rows)
  SELECT s.op_date, ad.revision_id, s.n
  FROM summary s
  JOIN log_economy.resource_archive_day ad ON ad.op_date = s.op_date
  ON CONFLICT (op_date) DO UPDATE SET
   revision_id = EXCLUDED.revision_id,
   retired_rows = log_economy.resource_member_retired_day.retired_rows + EXCLUDED.retired_rows,
   retired_at = clock_timestamp()
  RETURNING retired_rows
 )
 SELECT COALESCE(sum(n),0) INTO deleted_cnt FROM summary;
 RETURN jsonb_build_object('status','PASS','deleted_rows',deleted_cnt,'cutoff',p_cutoff);
END $$;
REVOKE ALL ON FUNCTION log_economy.prune_retired_export_members(DATE,INT) FROM PUBLIC;

COMMIT;
