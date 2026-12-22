-- C277 P3.14.4 rollback: revert remember_retired_operation to write to legacy table while keeping
-- retired_operation_v2 readable by reject_retired_operation & profile_command_result so NO retired key is ever lost!
-- (Never drops retired_operation_v2 if it contains rows; safe zero-loss writer rollback.)
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION log_economy.remember_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF to_regclass('log_economy.retired_operation_storage') IS NOT NULL THEN
  IF OLD.request_hash ~ '^[a-f0-9]{64}$' AND
     (OLD.command_hash IS NULL OR OLD.command_hash ~ '^[a-f0-9]{64}$') THEN
   INSERT INTO log_economy.retired_operation_storage(operation_id, packed)
   VALUES (OLD.operation_id, decode(OLD.request_hash || coalesce(OLD.command_hash, ''), 'hex'))
   ON CONFLICT (operation_id) DO NOTHING;
  ELSE
   INSERT INTO log_economy.retired_operation_storage(operation_id, request_hash, command_hash)
   VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
   ON CONFLICT (operation_id) DO NOTHING;
  END IF;
 ELSE
  INSERT INTO log_economy.retired_operation_key(operation_id, request_hash, command_hash)
  VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
  ON CONFLICT (operation_id) DO NOTHING;
 END IF;
 RETURN OLD;
END $$;

COMMIT;
