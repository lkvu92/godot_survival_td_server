-- Preserve missing-object provenance without advertising it as a verified archive.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.cold_archive_unavailable (
 dataset TEXT NOT NULL,
 op_date DATE NOT NULL,
 object_key TEXT NOT NULL,
 file_sha256 TEXT NOT NULL,
 manifest_sha256 TEXT NOT NULL,
 row_count BIGINT NOT NULL,
 original_exported_at TIMESTAMPTZ NOT NULL,
 detected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 reason TEXT NOT NULL CHECK (reason IN ('OBJECT_MISSING')),
 PRIMARY KEY(dataset,op_date)
);
REVOKE ALL ON log_economy.cold_archive_unavailable FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.quarantine_missing_cold_archive(
 p_dataset TEXT,p_op_date DATE,p_object_key TEXT,p_file_sha256 TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE old_row log_economy.cold_archive_export%ROWTYPE;
BEGIN
 SELECT * INTO old_row FROM log_economy.cold_archive_export
 WHERE dataset=p_dataset AND op_date=p_op_date FOR UPDATE;
 IF NOT FOUND OR old_row.object_key<>p_object_key OR old_row.file_sha256<>p_file_sha256
 THEN RAISE EXCEPTION 'COLD_ARCHIVE_CATALOG_CHANGED'; END IF;
 IF p_dataset='match_session' AND EXISTS (
  SELECT 1 FROM log_economy.match_session m
  WHERE m.status IN ('settled','expired')
    AND (m.started_at AT TIME ZONE 'UTC')::date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_HOT_MATCH_PRESENT'; END IF;
 IF p_dataset='campaign_wave_observation' AND EXISTS (
  SELECT 1 FROM log_economy.campaign_wave_observation w
  WHERE (w.observed_at AT TIME ZONE 'UTC')::date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_HOT_WAVE_PRESENT'; END IF;
 IF p_dataset='match_session' AND EXISTS (
  SELECT 1 FROM log_economy.cold_match_archive_member a WHERE a.op_date=p_op_date
 ) THEN RAISE EXCEPTION 'COLD_ARCHIVE_MEMBER_PRESENT'; END IF;
 INSERT INTO log_economy.cold_archive_unavailable(
  dataset,op_date,object_key,file_sha256,manifest_sha256,row_count,original_exported_at,reason)
 VALUES(old_row.dataset,old_row.op_date,old_row.object_key,old_row.file_sha256,
        old_row.manifest_sha256,old_row.row_count,old_row.exported_at,'OBJECT_MISSING')
 ON CONFLICT (dataset,op_date) DO NOTHING;
 DELETE FROM log_economy.cold_archive_export
 WHERE dataset=p_dataset AND op_date=p_op_date
   AND object_key=p_object_key AND file_sha256=p_file_sha256;
 RETURN jsonb_build_object('status','QUARANTINED','dataset',p_dataset,
  'op_date',p_op_date,'row_count',old_row.row_count);
END $$;
REVOKE ALL ON FUNCTION log_economy.quarantine_missing_cold_archive(TEXT,DATE,TEXT,TEXT) FROM PUBLIC;
COMMIT;
