-- Offline rollback. Decode before re-enabling the original 344 writer.
BEGIN;
SET LOCAL lock_timeout='2s';
LOCK TABLE log_economy.retired_operation_storage IN ACCESS EXCLUSIVE MODE;
UPDATE log_economy.retired_operation_storage
 SET request_hash=encode(substring(packed from 1 for 32),'hex'),
     command_hash=CASE WHEN octet_length(packed)=64 THEN encode(substring(packed from 33),'hex') END,
     packed=NULL WHERE packed IS NOT NULL;
DO $$
BEGIN
 IF to_regrole('ttl_log_retention') IS NOT NULL AND
    has_table_privilege('ttl_log_retention','log_economy.retired_operation_key','SELECT') THEN
   GRANT SELECT ON log_economy.retired_operation_storage TO ttl_log_retention;
 END IF;
END $$;
DROP VIEW log_economy.retired_operation_key;
ALTER TABLE log_economy.retired_operation_storage
 ALTER COLUMN request_hash SET NOT NULL, DROP CONSTRAINT retired_hash_format, DROP COLUMN packed;
ALTER TABLE log_economy.retired_operation_storage RENAME TO retired_operation_key;
CREATE OR REPLACE FUNCTION log_economy.remember_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 INSERT INTO log_economy.retired_operation_key(operation_id,request_hash,command_hash)
 VALUES (OLD.operation_id,OLD.request_hash,OLD.command_hash);
 RETURN OLD;
END $$;
COMMIT;
