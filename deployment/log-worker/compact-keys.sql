-- Opt-in after 344. Offline cutover on a clone with maintenance readers drained.
-- Keep a single primary key across old and new rows. Never truncate digests.
BEGIN;
SET LOCAL lock_timeout='2s';
ALTER TABLE log_economy.retired_operation_key RENAME TO retired_operation_storage;
ALTER TABLE log_economy.retired_operation_storage
 ALTER COLUMN request_hash DROP NOT NULL,
 ADD COLUMN packed bytea,
 ADD CONSTRAINT retired_hash_format CHECK (
    (packed IS NULL AND request_hash IS NOT NULL) OR
    (packed IS NOT NULL AND request_hash IS NULL AND command_hash IS NULL
     AND octet_length(packed) IN (32,64))
 ) NOT VALID;
CREATE VIEW log_economy.retired_operation_key AS
 SELECT operation_id,
   coalesce(request_hash,encode(substring(packed from 1 for 32),'hex')) AS request_hash,
   CASE WHEN octet_length(packed)=64 THEN encode(substring(packed from 33),'hex')
        ELSE command_hash END AS command_hash
 FROM log_economy.retired_operation_storage;
REVOKE ALL ON log_economy.retired_operation_key FROM PUBLIC;
DO $$
BEGIN
 IF to_regrole('ttl_log_retention') IS NOT NULL AND
    has_table_privilege('ttl_log_retention','log_economy.retired_operation_storage','SELECT') THEN
   GRANT SELECT ON log_economy.retired_operation_key TO ttl_log_retention;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION log_economy.remember_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF OLD.request_hash ~ '^[a-f0-9]{64}$' AND
    (OLD.command_hash IS NULL OR OLD.command_hash ~ '^[a-f0-9]{64}$') THEN
  INSERT INTO log_economy.retired_operation_storage(operation_id,packed)
  VALUES (OLD.operation_id,decode(OLD.request_hash||coalesce(OLD.command_hash,''),'hex'));
 ELSE
  INSERT INTO log_economy.retired_operation_storage(operation_id,request_hash,command_hash)
  VALUES (OLD.operation_id,OLD.request_hash,OLD.command_hash);
 END IF;
 RETURN OLD;
END $$;
COMMIT;
