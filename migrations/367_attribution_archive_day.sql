BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.attribution_archive_day (
 op_date date PRIMARY KEY,
 object_key text NOT NULL UNIQUE CHECK(length(object_key) BETWEEN 1 AND 1000),
 file_sha256 text NOT NULL CHECK(file_sha256 ~ '^[a-f0-9]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 operation_sha256 text NOT NULL CHECK(operation_sha256 ~ '^[a-f0-9]{64}$'),
 row_count bigint NOT NULL CHECK(row_count>0),
 verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON log_economy.attribution_archive_day FROM PUBLIC;
COMMIT;
