-- C277: Bounded TTL pruning for hot profile_command_receipt while preserving
-- replay/conflict detection permanently via resource_operation.command_hash.
BEGIN;

CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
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
END $$;
REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.prune_profile_command_receipts(
 p_cutoff TIMESTAMPTZ, p_limit INT DEFAULT 1000
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE deleted_cnt BIGINT:=0;
BEGIN
 IF p_cutoff IS NULL OR p_cutoff > clock_timestamp() - interval '1 day' THEN
  RAISE EXCEPTION 'INVALID_RECEIPT_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'INVALID_RECEIPT_PRUNE_LIMIT';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_count',0,'cutoff',p_cutoff);
 END IF;
 WITH victims AS (
  SELECT r.operation_id
  FROM log_economy.profile_command_receipt r
  JOIN log_economy.resource_operation o ON o.operation_id=r.operation_id
  WHERE r.created_at < p_cutoff
    AND o.command_hash IS NOT NULL
  ORDER BY r.created_at, r.operation_id
  LIMIT p_limit
 ), deleted AS (
  DELETE FROM log_economy.profile_command_receipt r
  USING victims v
  WHERE r.operation_id=v.operation_id
  RETURNING r.operation_id
 )
 SELECT count(*) INTO deleted_cnt FROM deleted;
 RETURN jsonb_build_object('status','PASS','deleted_count',deleted_cnt,'cutoff',p_cutoff);
END $$;
REVOKE ALL ON FUNCTION log_economy.prune_profile_command_receipts(TIMESTAMPTZ,INT) FROM PUBLIC;

COMMIT;
