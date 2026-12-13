CREATE OR REPLACE FUNCTION log_economy.profile_command_result(owner uuid, character_scope text, origin text, request text, command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'log_economy', 'pg_temp'
AS $function$
DECLARE op TEXT; stored log_economy.profile_command_receipt%ROWTYPE;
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
  SELECT * INTO stored FROM log_economy.profile_command_receipt WHERE operation_id=op;
  IF FOUND THEN
   IF stored.command_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RETURN stored.result;
  END IF;
  SELECT o.command_hash INTO op_hash FROM log_economy.resource_operation o WHERE o.operation_id=op;
  IF FOUND THEN
   IF op_hash IS NOT NULL AND op_hash<>digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
   RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;
 END LOOP;
 RETURN NULL;
END $function$;
