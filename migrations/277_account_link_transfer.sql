-- Requires 277_economy.sql, 277_storage_bridge.sql, 277_profile_commands.sql, 277_match_sessions.sql, 277_admin_audit_atomic.sql.
-- Preserves immutable resource_operation / resource_ledger / profile_command_receipt / match_session history
-- via owner_alias mapping while transferring active scopes/balances atomically under account locks.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.owner_alias (
 loser_id UUID PRIMARY KEY,
 winner_id UUID NOT NULL CHECK(winner_id<>loser_id),
 intent_id UUID NOT NULL UNIQUE,
 transferred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS owner_alias_winner_idx ON log_economy.owner_alias(winner_id);

CREATE OR REPLACE FUNCTION log_economy.reject_owner_alias_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
 BEGIN
 RAISE EXCEPTION 'OWNER_ALIAS_IMMUTABLE';
END $$;
DROP TRIGGER IF EXISTS owner_alias_immutable ON log_economy.owner_alias;
CREATE TRIGGER owner_alias_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON log_economy.owner_alias
 FOR EACH STATEMENT EXECUTE FUNCTION log_economy.reject_owner_alias_mutation();

CREATE OR REPLACE FUNCTION log_economy.resolve_owner_aliases(p_owner UUID)
RETURNS UUID[] LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy AS $$
 WITH RECURSIVE tree(uid,depth) AS (
  SELECT p_owner,0
  UNION
  SELECT a.loser_id,t.depth+1 FROM log_economy.owner_alias a JOIN tree t ON a.winner_id=t.uid WHERE t.depth<32
 )
 SELECT COALESCE(array_agg(DISTINCT uid ORDER BY uid),ARRAY[p_owner]) FROM tree;
$$;

CREATE OR REPLACE FUNCTION log_economy.resolve_canonical_owner(p_owner UUID)
RETURNS UUID LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy AS $$
 WITH RECURSIVE chain(uid,depth) AS (
  SELECT p_owner,0
  UNION ALL
  SELECT a.winner_id,c.depth+1 FROM log_economy.owner_alias a JOIN chain c ON a.loser_id=c.uid WHERE c.depth<32
 )
 SELECT uid FROM chain ORDER BY depth DESC LIMIT 1;
$$;

-- Update receipt lookup so post-link retries under winner_id match pre-link receipts committed under loser_id.
CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
 owner UUID,character_scope TEXT,origin TEXT,request TEXT,command JSONB
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE op TEXT; stored log_economy.profile_command_receipt%ROWTYPE; op_hash TEXT; digest TEXT; candidate UUID;
 BEGIN
 IF command IS NULL OR jsonb_typeof(command)<>'object' OR octet_length(command::text)>8192 THEN RAISE EXCEPTION 'INVALID_PROFILE_COMMAND'; END IF;
 digest:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
 FOREACH candidate IN ARRAY log_economy.resolve_owner_aliases(owner) LOOP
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

CREATE OR REPLACE FUNCTION log_economy.transfer_account_economy(
 p_ticket UUID, p_winner UUID, p_loser UUID
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE existing log_economy.owner_alias%ROWTYPE;
 overlap_scope TEXT;
 transferred_scopes TEXT[];
 before_summary JSONB;
 after_summary JSONB;
 BEGIN
 IF p_ticket IS NULL OR p_winner IS NULL OR p_loser IS NULL OR p_winner=p_loser THEN
  RAISE EXCEPTION 'INVALID_OWNER_TRANSFER';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('owner-transfer:'||LEAST(p_winner::text,p_loser::text)||':'||GREATEST(p_winner::text,p_loser::text),277));
 SELECT * INTO existing FROM log_economy.owner_alias WHERE loser_id=p_loser;
 IF FOUND THEN
  IF existing.winner_id=p_winner AND existing.intent_id=p_ticket THEN
   RETURN jsonb_build_object('transferred',true,'replayed',true,'scopes',0);
  END IF;
  RAISE EXCEPTION 'OWNER_ALREADY_TRANSFERRED';
 END IF;
 IF EXISTS(SELECT 1 FROM log_economy.match_session WHERE user_id IN(p_winner,p_loser) AND status='started') THEN
  RAISE EXCEPTION 'ACCOUNT_LINK_ACTIVE_SESSION';
 END IF;
 SELECT w.scope INTO overlap_scope
  FROM log_economy.resource_profile_scope w
  JOIN log_economy.resource_profile_scope l ON l.scope=w.scope
  WHERE w.user_id=p_winner AND l.user_id=p_loser LIMIT 1;
 IF FOUND THEN
  RAISE EXCEPTION 'CHARACTER_SERVER_CONFLICT_REJECTED';
 END IF;
 IF EXISTS(
  SELECT 1 FROM log_economy.resource_balance b
  WHERE b.user_id=p_loser AND b.balance<>0
    AND NOT EXISTS(SELECT 1 FROM log_economy.resource_profile_scope s WHERE s.user_id=p_loser AND s.scope=b.scope)
 ) THEN
  RAISE EXCEPTION 'ECONOMY_UNIMPORTED_BALANCE_CONFLICT';
 END IF;

 SELECT COALESCE(array_agg(scope ORDER BY scope),'{}'::TEXT[]) INTO transferred_scopes
  FROM log_economy.resource_profile_scope WHERE user_id=p_loser;
 SELECT jsonb_build_object(
  'loser_id',p_loser,'winner_id',p_winner,'scopes',transferred_scopes,
  'loser_balances',COALESCE((SELECT jsonb_agg(jsonb_build_object('scope',scope,'asset_type',asset_type,'asset_id',asset_id,'balance',balance)
   ORDER BY scope,asset_type,asset_id) FROM log_economy.resource_balance WHERE user_id=p_loser),'[]'::jsonb)
 ) INTO before_summary;

 INSERT INTO log_economy.owner_alias(loser_id,winner_id,intent_id) VALUES(p_loser,p_winner,p_ticket);

 -- Insert target scopes first so FK children (profile_rejection_rate) can move without violating constraints.
 INSERT INTO log_economy.resource_profile_scope(user_id,scope,storage_key,imported_version,created_at,projection_guard_enabled)
  SELECT p_winner,scope,storage_key,imported_version,created_at,projection_guard_enabled
  FROM log_economy.resource_profile_scope WHERE user_id=p_loser;

 UPDATE log_economy.profile_rejection_rate SET user_id=p_winner WHERE user_id=p_loser;
 UPDATE log_economy.resource_balance SET user_id=p_winner WHERE user_id=p_loser;
 DELETE FROM log_economy.resource_profile_scope WHERE user_id=p_loser;

 SELECT jsonb_build_object(
  'winner_id',p_winner,'transferred_scopes',transferred_scopes,
  'winner_transferred_balances',COALESCE((SELECT jsonb_agg(jsonb_build_object('scope',scope,'asset_type',asset_type,'asset_id',asset_id,'balance',balance)
   ORDER BY scope,asset_type,asset_id) FROM log_economy.resource_balance WHERE user_id=p_winner AND scope=ANY(transferred_scopes)),'[]'::jsonb)
 ) INTO after_summary;

 PERFORM log_economy.record_admin_audit(
  p_winner::text,'account',p_loser::text,'account_link','account_link_transfer',
  'Atomic account-link owner transfer',p_ticket::text,before_summary,after_summary
 );
 RETURN jsonb_build_object('transferred',true,'replayed',false,'scopes',COALESCE(cardinality(transferred_scopes),0));
END $$;

-- Update archive query helpers so queries/reconciliation for winner_id cover pre-link loser_id history.
CREATE OR REPLACE FUNCTION log_economy.resource_archive_groups_for_owner(who UUID,character_scope TEXT,first_day DATE,last_day DATE)
RETURNS TABLE(group_id TEXT,op_date DATE,source_batches UUID[],row_count BIGINT,member_sha256 TEXT,objects JSONB,selected_rows BIGINT)
LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy,pg_temp AS $$
 WITH aliases AS MATERIALIZED (SELECT log_economy.resolve_owner_aliases(who) AS ids),
 target AS (
  SELECT m.batch_id,count(*) AS n FROM log_economy.resource_export_member m, aliases a
  WHERE m.user_id=ANY(a.ids) AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day GROUP BY m.batch_id
 ) SELECT g.group_id,g.op_date,s.batches,g.row_count,g.member_sha256,
  (SELECT COALESCE(jsonb_agg(obj ORDER BY ordinal),'[]') FROM jsonb_array_elements(g.objects) WITH ORDINALITY q(obj,ordinal)
   WHERE NOT(obj ? 'min_user_id') OR EXISTS(
    SELECT 1 FROM aliases a, LATERAL unnest(a.ids) u WHERE (obj->>'min_user_id')::uuid<=u AND (obj->>'max_user_id')::uuid>=u)),s.n
 FROM log_economy.resource_archive_groups g CROSS JOIN LATERAL (
  SELECT array_agg(t.batch_id ORDER BY t.batch_id) AS batches,sum(t.n)::bigint AS n FROM target t WHERE t.batch_id=ANY(g.source_batches)
 ) s WHERE g.op_date BETWEEN first_day AND last_day AND s.n>0;
$$;

CREATE OR REPLACE FUNCTION log_economy.begin_resource_archive_query(who UUID,character_scope TEXT,first_day DATE,last_day DATE,lease_seconds INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp SET timezone='UTC' AS $$
DECLARE policy log_economy.resource_archive_reader; id UUID:=gen_random_uuid(); code TEXT;
 groups JSONB; hot JSONB; total BIGINT; object_count BIGINT; hot_count BIGINT; snapshot JSONB;
 aliases UUID[];
 BEGIN
 IF current_setting('transaction_isolation') NOT IN('repeatable read','serializable') THEN RAISE EXCEPTION 'QUERY_REQUIRES_SNAPSHOT'; END IF;
 SELECT * INTO policy FROM log_economy.resource_archive_reader WHERE principal=session_user AND enabled;
 IF NOT FOUND OR NOT (character_scope=ANY(policy.allowed_scopes) OR '*'=ANY(policy.allowed_scopes)) THEN code:='QUERY_FORBIDDEN';
 ELSIF who IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day+1>policy.max_days
  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 30 AND 900 THEN code:='QUERY_RANGE_LIMIT';
 ELSE
  aliases:=log_economy.resolve_owner_aliases(who);
  IF EXISTS(SELECT 1 FROM log_economy.resource_export_member m JOIN log_economy.resource_export_batch b USING(batch_id)
   WHERE m.user_id=ANY(aliases) AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day AND b.status='marked'
    AND (b.verified_at IS NULL OR b.marked_at IS NULL OR b.object_key IS NULL OR b.file_sha256 IS NULL)) THEN code:='QUERY_ARCHIVE_STATE'; END IF;
  SELECT COALESCE(sum(selected_rows),0),COALESCE(sum(jsonb_array_length(objects)),0) INTO total,object_count
   FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day);
  SELECT count(*) INTO hot_count FROM log_economy.resource_ledger
   WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
  IF code IS NOT NULL THEN NULL;
  ELSIF object_count>policy.max_objects OR total+hot_count>policy.max_rows THEN code:='QUERY_SOURCE_LIMIT';
  ELSE
   SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY op_date,group_id),'[]') INTO groups FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day) g;
   SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id',l.operation_id,'entry_no',l.entry_no,'op_date',l.op_date,
    'payload_sha256',encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')) ORDER BY l.op_date,l.operation_id COLLATE "C",l.entry_no),'[]') INTO hot
    FROM log_economy.resource_ledger l WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
   snapshot:=jsonb_build_object('groups',groups,'hot_refs',hot,'hot_rows',hot_count,'source_rows',total+hot_count,'object_count',object_count);
  END IF;
 END IF;
 INSERT INTO log_economy.resource_archive_query(query_id,principal,owner,scope,from_date,to_date,status,plan,lease_until,error_code)
  VALUES(id,session_user,who,character_scope,first_day,last_day,CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,snapshot,
   clock_timestamp()+make_interval(secs=>CASE WHEN code IS NULL THEN lease_seconds ELSE 0 END),code);
 RETURN jsonb_build_object('query_id',id,'status',CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,'code',code,'plan',snapshot);
END $$;

CREATE OR REPLACE FUNCTION log_economy.resource_archive_query_members(id UUID,byte_budget INT DEFAULT 33554432)
RETURNS TABLE(group_id TEXT,payload_text TEXT,payload_sha256 TEXT,member_tuple_text TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp SET timezone='UTC' AS $$
DECLARE q log_economy.resource_archive_query; hot_count BIGINT; member_bytes BIGINT; hot_bytes BIGINT; aliases UUID[];
 BEGIN
 SELECT * INTO q FROM log_economy.resource_archive_query WHERE query_id=id AND principal=session_user AND status='planned' AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'QUERY_LEASE_LOST'; END IF;
 IF byte_budget IS NULL OR byte_budget NOT BETWEEN 1 AND 268435456 THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 aliases:=log_economy.resolve_owner_aliases(q.owner);
 SELECT COALESCE(sum(octet_length(m.payload_text)+octet_length(jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text)+64+octet_length(g->>'group_id')),0)
  INTO member_bytes FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=ANY(aliases) AND m.scope=q.scope;
 SELECT COALESCE(sum(octet_length(log_economy.ledger_archive_payload(to_jsonb(l))::text)+
  octet_length(jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text)+67),0) INTO hot_bytes
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date;
 IF member_bytes+hot_bytes>byte_budget THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 RETURN QUERY SELECT g->>'group_id',m.payload_text,m.payload_sha256,
  jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text
  FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=ANY(aliases) AND m.scope=q.scope;
 SELECT count(*) INTO hot_count FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
  ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=ANY(aliases) AND l.scope=q.scope AND encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')=ref->>'payload_sha256';
 IF hot_count<>jsonb_array_length(q.plan->'hot_refs') THEN RAISE EXCEPTION 'QUERY_HOT_DRIFT'; END IF;
 RETURN QUERY SELECT 'hot'::text,log_economy.ledger_archive_payload(to_jsonb(l))::text,ref->>'payload_sha256',
  jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=ANY(aliases) AND l.scope=q.scope;
END $$;

REVOKE ALL ON FUNCTION log_economy.resource_archive_groups_for_owner(UUID,TEXT,DATE,DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.begin_resource_archive_query(UUID,TEXT,DATE,DATE,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.resource_archive_query_members(UUID,INT) FROM PUBLIC;

REVOKE ALL ON log_economy.owner_alias FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.reject_owner_alias_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.resolve_owner_aliases(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.resolve_canonical_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.transfer_account_economy(UUID,UUID,UUID) FROM PUBLIC;
COMMIT;
