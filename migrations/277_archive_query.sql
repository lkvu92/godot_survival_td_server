BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.resource_compaction_revision (
 revision_id UUID PRIMARY KEY, op_date DATE NOT NULL, previous_revision UUID,
 request_hash TEXT NOT NULL, source_batches UUID[] NOT NULL, objects JSONB NOT NULL,
 row_count BIGINT NOT NULL, member_sha256 TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(revision_id,op_date)
);
ALTER TABLE log_economy.resource_compaction_revision ADD COLUMN IF NOT EXISTS source_root_format TEXT NOT NULL DEFAULT 'entry-root-v1'
 CHECK(source_root_format IN('entry-root-v1','batch-root-v2'));
CREATE TABLE IF NOT EXISTS log_economy.resource_archive_day (
 op_date DATE PRIMARY KEY, revision_id UUID NOT NULL,
 FOREIGN KEY(revision_id,op_date) REFERENCES log_economy.resource_compaction_revision(revision_id,op_date)
);
CREATE TABLE IF NOT EXISTS log_economy.resource_compaction_source (
 revision_id UUID NOT NULL REFERENCES log_economy.resource_compaction_revision(revision_id),
 batch_id UUID NOT NULL REFERENCES log_economy.resource_export_batch(batch_id),
 PRIMARY KEY(revision_id,batch_id)
);
INSERT INTO log_economy.resource_compaction_source SELECT revision_id,unnest(source_batches)
 FROM log_economy.resource_compaction_revision ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS resource_export_marked_day_idx ON log_economy.resource_export_batch(op_date,batch_id) WHERE status='marked';
CREATE OR REPLACE FUNCTION log_economy.reject_resource_compaction_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'COMPACTION_REVISION_IMMUTABLE'; END $$;
DROP TRIGGER IF EXISTS resource_compaction_immutable ON log_economy.resource_compaction_revision;
CREATE TRIGGER resource_compaction_immutable BEFORE UPDATE OR DELETE ON log_economy.resource_compaction_revision
 FOR EACH ROW EXECUTE FUNCTION log_economy.reject_resource_compaction_change();
DROP TRIGGER IF EXISTS resource_compaction_source_immutable ON log_economy.resource_compaction_source;
CREATE TRIGGER resource_compaction_source_immutable BEFORE UPDATE OR DELETE ON log_economy.resource_compaction_source
 FOR EACH ROW EXECUTE FUNCTION log_economy.reject_resource_compaction_change();
REVOKE ALL ON FUNCTION log_economy.reject_resource_compaction_change() FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.publish_resource_compaction(revision UUID,day DATE,previous UUID,
 batch_ids UUID[],outputs JSONB,root_hash TEXT) RETURNS UUID LANGUAGE plpgsql SET timezone='UTC' AS $$
DECLARE normalized UUID[]; request_digest TEXT; stored TEXT; active UUID; total BIGINT; digest TEXT; output_count BIGINT; item JSONB;
BEGIN
 IF revision IS NULL OR day IS NULL OR batch_ids IS NULL OR cardinality(batch_ids) NOT BETWEEN 1 AND 100000
  OR jsonb_typeof(outputs) IS DISTINCT FROM 'array' OR jsonb_array_length(outputs) NOT BETWEEN 1 AND 1000
  THEN RAISE EXCEPTION 'INVALID_COMPACTION'; END IF;
 SELECT array_agg(id ORDER BY id) INTO normalized FROM (SELECT DISTINCT unnest(batch_ids) id) s;
 IF cardinality(normalized)<>cardinality(batch_ids) OR array_position(normalized,NULL) IS NOT NULL THEN RAISE EXCEPTION 'INVALID_COMPACTION'; END IF;
 request_digest:=encode(sha256(convert_to(jsonb_build_array(day,previous,normalized,outputs,root_hash)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||to_char(day,'YYYY-MM-DD'),277));
 SELECT request_hash INTO stored FROM log_economy.resource_compaction_revision WHERE revision_id=revision;
 IF FOUND THEN
  IF stored<>request_digest THEN RAISE EXCEPTION 'COMPACTION_CONFLICT'; END IF;
  RETURN revision;
 END IF;
 SELECT revision_id INTO active FROM log_economy.resource_archive_day WHERE op_date=day;
 IF active IS DISTINCT FROM previous THEN RAISE EXCEPTION 'COMPACTION_REVISION_CONFLICT'; END IF;
 IF active IS NOT NULL AND NOT (SELECT source_batches <@ normalized FROM log_economy.resource_compaction_revision WHERE revision_id=active)
  THEN RAISE EXCEPTION 'COMPACTION_COVERAGE_REGRESSION'; END IF;
 IF (SELECT count(*) FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized) AND op_date=day
     AND status='marked' AND verified_at IS NOT NULL AND marked_at IS NOT NULL)<>cardinality(normalized)
  THEN RAISE EXCEPTION 'COMPACTION_SOURCE_NOT_MARKED'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(outputs) o WHERE
   jsonb_typeof(o->'object_key') IS DISTINCT FROM 'string' OR length(o->>'object_key') NOT BETWEEN 1 AND 1000
   OR COALESCE(o->>'file_sha256','') !~ '^[a-f0-9]{64}$' OR COALESCE(o->>'member_sha256','') !~ '^[a-f0-9]{64}$'
   OR jsonb_typeof(o->'row_count') IS DISTINCT FROM 'number' OR (o->>'row_count')::numeric NOT BETWEEN 1 AND 1000000
   OR (o->>'row_count')::numeric<>trunc((o->>'row_count')::numeric))
  OR (SELECT count(DISTINCT o->>'object_key') FROM jsonb_array_elements(outputs) o)<>jsonb_array_length(outputs)
  THEN RAISE EXCEPTION 'INVALID_COMPACTION_OUTPUT'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(outputs) LOOP
  IF item ? 'min_user_id' OR item ? 'max_user_id' THEN
   IF jsonb_typeof(item->'min_user_id') IS DISTINCT FROM 'string' OR jsonb_typeof(item->'max_user_id') IS DISTINCT FROM 'string'
    OR NOT pg_input_is_valid(item->>'min_user_id','uuid') OR NOT pg_input_is_valid(item->>'max_user_id','uuid')
    THEN RAISE EXCEPTION 'INVALID_COMPACTION_USER_RANGE'; END IF;
   IF (item->>'min_user_id')::uuid>(item->>'max_user_id')::uuid THEN RAISE EXCEPTION 'INVALID_COMPACTION_USER_RANGE'; END IF;
  END IF;
 END LOOP;
 SELECT sum(row_count),encode(sha256(convert_to(jsonb_agg(jsonb_build_array(batch_id,op_date,row_count,member_sha256)
  ORDER BY batch_id)::text,'UTF8')),'hex') INTO total,digest
  FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized);
 SELECT sum((o->>'row_count')::bigint) INTO output_count FROM jsonb_array_elements(outputs) o;
 IF total<>output_count OR digest IS DISTINCT FROM root_hash OR total<>(SELECT sum(row_count) FROM log_economy.resource_export_batch WHERE batch_id=ANY(normalized))
  THEN RAISE EXCEPTION 'COMPACTION_VERIFICATION_FAILED'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_compaction_revision r,jsonb_array_elements(r.objects) old,
  jsonb_array_elements(outputs) new WHERE old->>'object_key'=new->>'object_key' AND old->>'file_sha256'<>new->>'file_sha256')
  THEN RAISE EXCEPTION 'COMPACTION_OBJECT_CONFLICT'; END IF;
 INSERT INTO log_economy.resource_compaction_revision
  (revision_id,op_date,previous_revision,request_hash,source_batches,objects,row_count,member_sha256,source_root_format)
  VALUES(revision,day,previous,request_digest,normalized,outputs,total,digest,'batch-root-v2');
 INSERT INTO log_economy.resource_compaction_source SELECT revision,unnest(normalized);
 INSERT INTO log_economy.resource_archive_day VALUES(day,revision) ON CONFLICT(op_date) DO UPDATE SET revision_id=EXCLUDED.revision_id;
 RETURN revision;
END $$;

CREATE OR REPLACE VIEW log_economy.resource_archive_groups AS
 SELECT 'raw:'||b.batch_id AS group_id,b.op_date,ARRAY[b.batch_id] AS source_batches,b.row_count::bigint,b.member_sha256,
  jsonb_build_array(jsonb_build_object('object_key',b.object_key,'file_sha256',b.file_sha256,'row_count',b.row_count,'member_sha256',b.member_sha256)) AS objects
 FROM log_economy.resource_export_batch b WHERE b.status='marked' AND b.verified_at IS NOT NULL AND b.marked_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_source s ON s.revision_id=d.revision_id
  WHERE d.op_date=b.op_date AND b.batch_id=s.batch_id)
 UNION ALL
 SELECT 'compact:'||r.revision_id,r.op_date,r.source_batches,r.row_count,r.member_sha256,r.objects
 FROM log_economy.resource_archive_day d JOIN log_economy.resource_compaction_revision r ON d.revision_id=r.revision_id;

CREATE OR REPLACE FUNCTION log_economy.resource_archive_groups_for_owner(who UUID,character_scope TEXT,first_day DATE,last_day DATE)
RETURNS TABLE(group_id TEXT,op_date DATE,source_batches UUID[],row_count BIGINT,member_sha256 TEXT,objects JSONB,selected_rows BIGINT)
LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy,pg_temp AS $$
 WITH target AS (
  SELECT m.batch_id,count(*) AS n FROM log_economy.resource_export_member m
  WHERE m.user_id=who AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day GROUP BY m.batch_id
 ) SELECT g.group_id,g.op_date,s.batches,g.row_count,g.member_sha256,
  (SELECT COALESCE(jsonb_agg(obj ORDER BY ordinal),'[]') FROM jsonb_array_elements(g.objects) WITH ORDINALITY q(obj,ordinal)
   WHERE NOT(obj ? 'min_user_id') OR ((obj->>'min_user_id')::uuid<=who AND (obj->>'max_user_id')::uuid>=who)),s.n
 FROM log_economy.resource_archive_groups g CROSS JOIN LATERAL (
  SELECT array_agg(t.batch_id ORDER BY t.batch_id) AS batches,sum(t.n)::bigint AS n FROM target t WHERE t.batch_id=ANY(g.source_batches)
 ) s WHERE g.op_date BETWEEN first_day AND last_day AND s.n>0;
$$;

CREATE TABLE IF NOT EXISTS log_economy.resource_archive_reader (
 principal NAME PRIMARY KEY,allowed_scopes TEXT[] NOT NULL,enabled BOOL NOT NULL DEFAULT TRUE,
 max_days INT NOT NULL CHECK(max_days BETWEEN 1 AND 366),max_objects INT NOT NULL CHECK(max_objects BETWEEN 1 AND 10000),
 max_rows INT NOT NULL CHECK(max_rows BETWEEN 1 AND 1000000)
);
CREATE TABLE IF NOT EXISTS log_economy.resource_archive_query (
 query_id UUID PRIMARY KEY,principal NAME NOT NULL,owner UUID NOT NULL,scope TEXT NOT NULL,
 from_date DATE NOT NULL,to_date DATE NOT NULL,status TEXT NOT NULL CHECK(status IN('planned','success','failed','denied')),
 plan JSONB,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),lease_until TIMESTAMPTZ NOT NULL,
 finished_at TIMESTAMPTZ,error_code TEXT,result_rows INT
);
CREATE INDEX IF NOT EXISTS resource_archive_query_lease_idx ON log_economy.resource_archive_query(lease_until) WHERE status='planned';
CREATE OR REPLACE FUNCTION log_economy.begin_resource_archive_query(who UUID,character_scope TEXT,first_day DATE,last_day DATE,lease_seconds INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp SET timezone='UTC' AS $$
DECLARE policy log_economy.resource_archive_reader; id UUID:=gen_random_uuid(); code TEXT;
 groups JSONB; hot JSONB; total BIGINT; object_count BIGINT; hot_count BIGINT; snapshot JSONB;
BEGIN
 IF current_setting('transaction_isolation') NOT IN('repeatable read','serializable') THEN RAISE EXCEPTION 'QUERY_REQUIRES_SNAPSHOT'; END IF;
 SELECT * INTO policy FROM log_economy.resource_archive_reader WHERE principal=session_user AND enabled;
 IF NOT FOUND OR NOT (character_scope=ANY(policy.allowed_scopes) OR '*'=ANY(policy.allowed_scopes)) THEN code:='QUERY_FORBIDDEN';
 ELSIF who IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day+1>policy.max_days
  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 30 AND 900 THEN code:='QUERY_RANGE_LIMIT';
 ELSE
  IF EXISTS(SELECT 1 FROM log_economy.resource_export_member m JOIN log_economy.resource_export_batch b USING(batch_id)
   WHERE m.user_id=who AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day AND b.status='marked'
    AND (b.verified_at IS NULL OR b.marked_at IS NULL OR b.object_key IS NULL OR b.file_sha256 IS NULL)) THEN code:='QUERY_ARCHIVE_STATE'; END IF;
  SELECT COALESCE(sum(selected_rows),0),COALESCE(sum(jsonb_array_length(objects)),0) INTO total,object_count
   FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day);
  SELECT count(*) INTO hot_count FROM log_economy.resource_ledger
   WHERE user_id=who AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
  IF code IS NOT NULL THEN NULL;
  ELSIF object_count>policy.max_objects OR total+hot_count>policy.max_rows THEN code:='QUERY_SOURCE_LIMIT';
  ELSE
   SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY op_date,group_id),'[]') INTO groups FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day) g;
   SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id',l.operation_id,'entry_no',l.entry_no,'op_date',l.op_date,
    'payload_sha256',encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')) ORDER BY l.op_date,l.operation_id COLLATE "C",l.entry_no),'[]') INTO hot
    FROM log_economy.resource_ledger l WHERE user_id=who AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
   snapshot:=jsonb_build_object('groups',groups,'hot_refs',hot,'hot_rows',hot_count,'source_rows',total+hot_count,'object_count',object_count);
  END IF;
 END IF;
 INSERT INTO log_economy.resource_archive_query(query_id,principal,owner,scope,from_date,to_date,status,plan,lease_until,error_code)
  VALUES(id,session_user,who,character_scope,first_day,last_day,CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,snapshot,
   clock_timestamp()+make_interval(secs=>CASE WHEN code IS NULL THEN lease_seconds ELSE 0 END),code);
 RETURN jsonb_build_object('query_id',id,'status',CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,'code',code,'plan',snapshot);
END $$;

DROP FUNCTION IF EXISTS log_economy.resource_archive_query_members(UUID);
CREATE OR REPLACE FUNCTION log_economy.resource_archive_query_members(id UUID,byte_budget INT DEFAULT 33554432)
RETURNS TABLE(group_id TEXT,payload_text TEXT,payload_sha256 TEXT,member_tuple_text TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp SET timezone='UTC' AS $$
DECLARE q log_economy.resource_archive_query; hot_count BIGINT; member_bytes BIGINT; hot_bytes BIGINT;
BEGIN
 SELECT * INTO q FROM log_economy.resource_archive_query WHERE query_id=id AND principal=session_user AND status='planned' AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'QUERY_LEASE_LOST'; END IF;
 IF byte_budget IS NULL OR byte_budget NOT BETWEEN 1 AND 268435456 THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 SELECT COALESCE(sum(octet_length(m.payload_text)+octet_length(jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text)+64+octet_length(g->>'group_id')),0)
  INTO member_bytes FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=q.owner AND m.scope=q.scope;
 SELECT COALESCE(sum(octet_length(log_economy.ledger_archive_payload(to_jsonb(l))::text)+
  octet_length(jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text)+67),0) INTO hot_bytes
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date;
 IF member_bytes+hot_bytes>byte_budget THEN RAISE EXCEPTION 'QUERY_MEMBER_BUDGET'; END IF;
 RETURN QUERY SELECT g->>'group_id',m.payload_text,m.payload_sha256,
  jsonb_build_array(m.operation_id,m.entry_no,m.op_date,m.payload_sha256)::text
  FROM jsonb_array_elements(q.plan->'groups') g JOIN log_economy.resource_export_member m
   ON m.batch_id IN(SELECT value::uuid FROM jsonb_array_elements_text(g->'source_batches'))
   WHERE m.user_id=q.owner AND m.scope=q.scope;
 SELECT count(*) INTO hot_count FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
  ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=q.owner AND l.scope=q.scope AND encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')=ref->>'payload_sha256';
 IF hot_count<>jsonb_array_length(q.plan->'hot_refs') THEN RAISE EXCEPTION 'QUERY_HOT_DRIFT'; END IF;
 RETURN QUERY SELECT 'hot'::text,log_economy.ledger_archive_payload(to_jsonb(l))::text,ref->>'payload_sha256',
  jsonb_build_array(l.operation_id,l.entry_no,l.op_date,ref->>'payload_sha256')::text
  FROM jsonb_array_elements(q.plan->'hot_refs') ref JOIN log_economy.resource_ledger l
   ON l.operation_id=ref->>'operation_id' AND l.entry_no=(ref->>'entry_no')::int AND l.op_date=(ref->>'op_date')::date
  WHERE l.user_id=q.owner AND l.scope=q.scope;
END $$;
CREATE OR REPLACE FUNCTION log_economy.finish_resource_archive_query(id UUID,succeeded BOOL,rows_returned INT,failure TEXT)
RETURNS BOOL LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE q log_economy.resource_archive_query; code TEXT;
BEGIN
 SELECT * INTO q FROM log_economy.resource_archive_query WHERE query_id=id AND principal=session_user FOR UPDATE;
 IF NOT FOUND OR q.status<>'planned' THEN RAISE EXCEPTION 'QUERY_NOT_OWNED'; END IF;
 IF rows_returned IS NULL OR rows_returned<0 OR rows_returned>1000000 OR failure IS NOT NULL AND failure !~ '^[A-Z0-9_]{1,64}$' THEN RAISE EXCEPTION 'INVALID_QUERY_RESULT'; END IF;
 code:=CASE WHEN q.lease_until<=clock_timestamp() THEN 'QUERY_LEASE_LOST' ELSE failure END;
 UPDATE log_economy.resource_archive_query SET status=CASE WHEN succeeded AND code IS NULL THEN 'success' ELSE 'failed' END,
  result_rows=CASE WHEN succeeded AND code IS NULL THEN rows_returned ELSE 0 END,error_code=code,finished_at=clock_timestamp() WHERE query_id=id;
 RETURN succeeded AND code IS NULL;
END $$;
REVOKE ALL ON log_economy.resource_compaction_revision,log_economy.resource_archive_day,log_economy.resource_archive_groups,
 log_economy.resource_compaction_source,log_economy.resource_archive_reader,log_economy.resource_archive_query FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.resource_archive_groups_for_owner(UUID,TEXT,DATE,DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.publish_resource_compaction(UUID,DATE,UUID,UUID[],JSONB,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.begin_resource_archive_query(UUID,TEXT,DATE,DATE,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.resource_archive_query_members(UUID,INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.finish_resource_archive_query(UUID,BOOL,INT,TEXT) FROM PUBLIC;
COMMIT;
