BEGIN;
CREATE OR REPLACE FUNCTION log_economy.resource_pipeline_health(first_day DATE,last_day DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE pending JSONB;exports JSONB;compactions JSONB;queries JSONB;raw JSONB;
 storage_bytes BIGINT;index_bytes BIGINT;invalid_marked BIGINT;operation_rows BIGINT;wal_stats JSONB;
 session_stats JSONB;overdue_sessions BIGINT;receipt_stats JSONB;
BEGIN
 IF first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day>365
 THEN RAISE EXCEPTION 'INVALID_HEALTH_WINDOW'; END IF;
 SELECT jsonb_build_object('unexported_rows',count(*),
  'oldest_unexported_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))
 INTO pending FROM log_economy.resource_ledger WHERE op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
 SELECT jsonb_build_object('unfinished_export_batches',count(*),
  'expired_export_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()),
  'oldest_unfinished_export_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))
 INTO exports FROM log_economy.resource_export_batch WHERE op_date BETWEEN first_day AND last_day AND status<>'marked';
 SELECT jsonb_build_object('planned_compaction_jobs',count(*),
  'expired_compaction_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()),
  'obsolete_base_compaction_jobs',count(*) FILTER(WHERE j.previous_revision IS DISTINCT FROM d.revision_id))
 INTO compactions FROM log_economy.resource_compaction_job j LEFT JOIN log_economy.resource_archive_day d USING(op_date)
 WHERE j.op_date BETWEEN first_day AND last_day AND j.status='planned';
 SELECT jsonb_build_object('planned_archive_queries',count(*),
  'expired_query_leases',count(*) FILTER(WHERE lease_until<=statement_timestamp()))
 INTO queries FROM log_economy.resource_archive_query WHERE from_date<=last_day AND to_date>=first_day AND status='planned';
 SELECT jsonb_build_object('uncovered_raw_batches',count(*),
  'oldest_uncovered_raw_seconds',COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(b.marked_at))))::bigint,0))
 INTO raw FROM log_economy.resource_export_batch b WHERE b.op_date BETWEEN first_day AND last_day AND b.status='marked'
 AND b.verified_at IS NOT NULL AND b.marked_at IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_source s ON s.revision_id=d.revision_id
  WHERE d.op_date=b.op_date AND s.batch_id=b.batch_id);
 SELECT COALESCE(sum(pg_total_relation_size(c.oid)),0)::bigint,
        COALESCE(sum(pg_indexes_size(c.oid)),0)::bigint INTO storage_bytes,index_bytes FROM pg_class c
 JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='log_economy' AND c.relkind IN('r','m');
 SELECT count(*) INTO invalid_marked FROM log_economy.resource_export_batch WHERE op_date BETWEEN first_day AND last_day AND status='marked'
  AND (verified_at IS NULL OR marked_at IS NULL OR object_key IS NULL OR file_sha256 IS NULL);
 SELECT count(*) INTO operation_rows FROM log_economy.resource_operation WHERE op_date BETWEEN first_day AND last_day;
 IF to_regclass('log_economy.match_session') IS NULL THEN
  session_stats:=jsonb_build_object('match_session_metrics_available',0,'match_session_rows',0,
   'match_session_open_rows',0,'match_session_settled_rows',0,'match_session_expired_rows',0,
   'match_session_overdue_rows',0);
 ELSE
  SELECT jsonb_build_object('match_session_metrics_available',1,'match_session_rows',count(*),
   'match_session_open_rows',count(*) FILTER(WHERE status='started'),
   'match_session_settled_rows',count(*) FILTER(WHERE status='settled'),
   'match_session_expired_rows',count(*) FILTER(WHERE status='expired'))
  INTO session_stats FROM log_economy.match_session
  WHERE started_at >= (first_day::timestamp AT TIME ZONE 'UTC')
    AND started_at < ((last_day+1)::timestamp AT TIME ZONE 'UTC');
  SELECT count(*) INTO overdue_sessions FROM log_economy.match_session
  WHERE status='started' AND expires_at<=statement_timestamp();
  session_stats:=session_stats||jsonb_build_object('match_session_overdue_rows',overdue_sessions);
 END IF;
 -- The session table can precede the profile migration that introduces this marker.
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
            WHERE attrelid=to_regclass('log_economy.match_session')
              AND attname='abandoned_at' AND NOT attisdropped) THEN
  EXECUTE $query$ SELECT jsonb_build_object('match_session_expiry_split_available',1,
    'match_session_expired_with_abandon_marker_rows',count(*) FILTER (WHERE abandoned_at IS NOT NULL),
    'match_session_expired_without_abandon_marker_rows',count(*) FILTER (WHERE abandoned_at IS NULL))
   FROM log_economy.match_session WHERE status='expired'
    AND started_at >= ($1::timestamp AT TIME ZONE 'UTC')
    AND started_at < (($2::date+1)::timestamp AT TIME ZONE 'UTC') $query$
   INTO receipt_stats USING first_day,last_day;
 ELSE
  receipt_stats:=jsonb_build_object('match_session_expiry_split_available',0,
   'match_session_expired_with_abandon_marker_rows',0,'match_session_expired_without_abandon_marker_rows',0);
 END IF;
 session_stats:=session_stats||receipt_stats;
 IF to_regclass('log_economy.profile_command_receipt') IS NULL THEN
  receipt_stats:=jsonb_build_object('profile_command_receipt_metrics_available',0,
   'profile_command_receipt_rows',0,'profile_command_receipt_physical_bytes',0,
   'profile_command_receipt_oldest_seconds',0);
 ELSE
  SELECT jsonb_build_object('profile_command_receipt_metrics_available',1,
   'profile_command_receipt_rows',count(*),
   'profile_command_receipt_physical_bytes',pg_total_relation_size('log_economy.profile_command_receipt'::regclass)::bigint,
   'profile_command_receipt_oldest_seconds',
    COALESCE(greatest(0,floor(extract(epoch FROM statement_timestamp()-min(created_at))))::bigint,0))
  INTO receipt_stats FROM log_economy.profile_command_receipt;
 END IF;
 SELECT jsonb_build_object('cluster_wal_bytes',wal_bytes,
  'cluster_wal_records',wal_records,'cluster_wal_full_page_images',wal_fpi,
  'cluster_wal_stats_reset_epoch',COALESCE(floor(extract(epoch FROM stats_reset))::bigint,0))
 INTO wal_stats FROM pg_stat_wal;
 RETURN pending||exports||compactions||queries||raw||wal_stats||session_stats||receipt_stats||jsonb_build_object(
  'log_schema_physical_bytes',storage_bytes,'log_schema_index_bytes',index_bytes,
  'database_physical_bytes',pg_database_size(current_database()),
  'resource_operation_rows',operation_rows,'invalid_marked_batches',invalid_marked);
END $$;
REVOKE ALL ON FUNCTION log_economy.resource_pipeline_health(DATE,DATE) FROM PUBLIC;
COMMIT;
