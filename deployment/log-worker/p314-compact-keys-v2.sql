-- C277 P3.14.4 (opt-in): Binary fixed-width retired operation tombstones (256-bit SHA-256 op_hash + packed hashes).
-- Additive on top of migration 344 (and compatible with P3.11 compact-keys.sql). Never truncates digests.
-- Preserves exact OPERATION_CONFLICT / OPERATION_RECEIPT_EXPIRED semantics and resolve_owner_aliases replay.
-- Legacy rows remain readable from retired_operation_key; new retired 64-hex keys write to retired_operation_v2 (~45-55% smaller).
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS log_economy.retired_operation_v2 (
 op_hash BYTEA PRIMARY KEY CHECK (octet_length(op_hash) = 32),
 packed BYTEA NOT NULL CHECK (octet_length(packed) IN (32, 64))
);
REVOKE ALL ON log_economy.retired_operation_v2 FROM PUBLIC;
DO $$
BEGIN
 IF to_regrole('ttl_log_retention') IS NOT NULL THEN
  GRANT SELECT, INSERT ON log_economy.retired_operation_v2 TO ttl_log_retention;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION log_economy.remember_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF OLD.request_hash ~ '^[a-f0-9]{64}$' AND
    (OLD.command_hash IS NULL OR OLD.command_hash ~ '^[a-f0-9]{64}$') THEN
  INSERT INTO log_economy.retired_operation_v2(op_hash, packed)
  VALUES (
   sha256(convert_to(OLD.operation_id, 'UTF8')),
   decode(OLD.request_hash || coalesce(OLD.command_hash, ''), 'hex')
  )
  ON CONFLICT (op_hash) DO NOTHING;
 ELSE
  IF to_regclass('log_economy.retired_operation_storage') IS NOT NULL THEN
   INSERT INTO log_economy.retired_operation_storage(operation_id, request_hash, command_hash)
   VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
   ON CONFLICT (operation_id) DO NOTHING;
  ELSE
   INSERT INTO log_economy.retired_operation_key(operation_id, request_hash, command_hash)
   VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
   ON CONFLICT (operation_id) DO NOTHING;
  END IF;
 END IF;
 RETURN OLD;
END $$;

CREATE OR REPLACE FUNCTION log_economy.reject_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE prior_req TEXT;
 v2_packed BYTEA;
BEGIN
 SELECT packed INTO v2_packed
 FROM log_economy.retired_operation_v2
 WHERE op_hash = sha256(convert_to(NEW.operation_id, 'UTF8'));
 IF FOUND THEN
  prior_req := encode(substring(v2_packed from 1 for 32), 'hex');
  IF prior_req IS DISTINCT FROM NEW.request_hash THEN
   RAISE EXCEPTION 'OPERATION_CONFLICT';
  END IF;
  RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
 END IF;
 SELECT request_hash INTO prior_req
 FROM log_economy.retired_operation_key
 WHERE operation_id = NEW.operation_id;
 IF FOUND THEN
  IF prior_req IS DISTINCT FROM NEW.request_hash THEN
   RAISE EXCEPTION 'OPERATION_CONFLICT';
  END IF;
  RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
 owner UUID, character_scope TEXT, origin TEXT, request TEXT, command JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE op TEXT; op_digest BYTEA; receipt_hash TEXT; receipt_result JSONB;
 has_receipt BOOLEAN; has_operation BOOLEAN;
 op_hash TEXT; digest TEXT; candidates UUID[]; candidate UUID;
BEGIN
 IF command IS NULL OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>8192 THEN
  RAISE EXCEPTION 'INVALID_PROFILE_COMMAND';
 END IF;
 digest := encode(sha256(convert_to(command::text,'UTF8')),'hex');
 IF to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL THEN
  EXECUTE 'SELECT log_economy.resolve_owner_aliases($1)' INTO candidates USING owner;
 ELSE
  candidates := ARRAY[owner];
 END IF;
 FOREACH candidate IN ARRAY COALESCE(candidates, ARRAY[owner]) LOOP
  op := log_economy.profile_command_key(candidate, character_scope, origin, request);
  op_digest := sha256(convert_to(op, 'UTF8'));
  SELECT r.operation_id IS NOT NULL, r.command_hash, r.result,
         (o.operation_id IS NOT NULL OR k.operation_id IS NOT NULL OR v2.op_hash IS NOT NULL),
         coalesce(
           o.command_hash,
           k.command_hash,
           CASE WHEN v2.packed IS NOT NULL AND octet_length(v2.packed) = 64
                THEN encode(substring(v2.packed from 33), 'hex') END
         )
    INTO has_receipt, receipt_hash, receipt_result, has_operation, op_hash
  FROM (VALUES (op)) AS lookup(operation_id)
  LEFT JOIN log_economy.profile_receipt_decoded r USING (operation_id)
  LEFT JOIN log_economy.resource_operation o USING (operation_id)
  LEFT JOIN log_economy.retired_operation_key k USING (operation_id)
  LEFT JOIN log_economy.retired_operation_v2 v2 ON v2.op_hash = op_digest;
  IF has_receipt THEN
   IF receipt_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RETURN receipt_result;
  END IF;
  IF has_operation THEN
   IF op_hash IS NOT NULL AND op_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;

COMMIT;
