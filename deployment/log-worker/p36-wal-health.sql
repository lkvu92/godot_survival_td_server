-- DBA monitoring only. Sample twice to compute rates, respecting stats_reset.
WITH local_wal AS (
 SELECT coalesce(sum(size),0) AS wal_disk_bytes FROM pg_ls_waldir()
), pending AS (
 SELECT count(*) AS ready_files, min(modification) AS oldest_ready
 FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'
)
SELECT clock_timestamp() AS sampled_at, w.stats_reset, w.wal_bytes, w.wal_fpi,
       a.stats_reset AS archiver_reset, a.archived_count, a.failed_count,
       a.last_archived_time, a.last_failed_time, local_wal.*, pending.*,
       current_setting('wal_compression') AS wal_compression,
       current_setting('archive_timeout') AS archive_timeout,
       pg_size_bytes(current_setting('max_wal_size')) AS max_wal_target_bytes
FROM pg_stat_wal w CROSS JOIN pg_stat_archiver a CROSS JOIN local_wal CROSS JOIN pending;
