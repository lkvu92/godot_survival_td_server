BEGIN;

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
  LEFT JOIN log_economy.profile_command_receipt r USING (operation_id)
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
