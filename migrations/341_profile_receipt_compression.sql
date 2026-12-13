BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
ALTER TABLE log_economy.profile_command_receipt
 ADD COLUMN IF NOT EXISTS packed_result bytea,
 ALTER COLUMN result DROP NOT NULL;
ALTER TABLE log_economy.profile_command_receipt ALTER COLUMN packed_result SET STORAGE EXTERNAL;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='log_economy.profile_command_receipt'::regclass AND conname='receipt_one_result') THEN
  ALTER TABLE log_economy.profile_command_receipt ADD CONSTRAINT receipt_one_result
   CHECK (num_nonnulls(result,packed_result)=1) NOT VALID;
 END IF;
END $$;

-- PGP supplies a portable zlib envelope. The public format label is not a secret.
CREATE OR REPLACE FUNCTION log_economy.pack_receipt_insert() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE payload text; compressed bytea;
BEGIN
 IF NEW.result IS NULL OR pg_column_size(NEW.result)<1024 THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT FROM log_economy.resource_operation o WHERE o.operation_id=NEW.operation_id
    AND o.source IN ('mail_claim','combat_pouch','match_settle','match_start')) THEN RETURN NEW; END IF;
 payload:=NEW.result::text;
 compressed:=public.pgp_sym_encrypt(payload,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0');
 IF octet_length(compressed)+100<pg_column_size(NEW.result) THEN
  NEW.packed_result:=compressed;
  NEW.result:=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pack_receipt_insert BEFORE INSERT ON log_economy.profile_command_receipt
 FOR EACH ROW EXECUTE FUNCTION log_economy.pack_receipt_insert();
CREATE OR REPLACE VIEW log_economy.profile_receipt_decoded WITH (security_invoker=true) AS
 SELECT operation_id,command_hash,coalesce(result,public.pgp_sym_decrypt(packed_result,'c277-receipt-v1')::jsonb) AS result,created_at
 FROM log_economy.profile_command_receipt;
DO $$ DECLARE role_name name; BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE has_table_privilege(oid,'log_economy.profile_command_receipt','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON log_economy.profile_receipt_decoded TO %I',role_name);
 END LOOP;
END $$;


CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE op TEXT; receipt_hash TEXT; receipt_result JSONB;
 has_receipt BOOLEAN; has_operation BOOLEAN;
 op_hash TEXT; digest TEXT; candidates UUID[]; candidate UUID;
BEGIN
 IF command IS NULL OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>8192 THEN
  RAISE EXCEPTION 'INVALID_PROFILE_COMMAND';
 END IF;
 digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 IF to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL THEN
  EXECUTE 'SELECT log_economy.resolve_owner_aliases($1)' INTO candidates USING owner;
 ELSE
  candidates:=ARRAY[owner];
 END IF;
 FOREACH candidate IN ARRAY COALESCE(candidates,ARRAY[owner]) LOOP
  op:=log_economy.profile_command_key(candidate,character_scope,origin,request);
  -- Read both rows from one snapshot so a concurrent commit cannot resemble pruning.
  SELECT r.operation_id IS NOT NULL, r.command_hash, r.result,
         o.operation_id IS NOT NULL, o.command_hash
    INTO has_receipt, receipt_hash, receipt_result, has_operation, op_hash
  FROM (VALUES (op)) AS lookup(operation_id)
  LEFT JOIN log_economy.profile_receipt_decoded r USING (operation_id)
  LEFT JOIN log_economy.resource_operation o USING (operation_id);
  IF has_receipt THEN
   IF receipt_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RETURN receipt_result;
  END IF;
  IF has_operation THEN
   IF op_hash IS NOT NULL AND op_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;

COMMIT;
