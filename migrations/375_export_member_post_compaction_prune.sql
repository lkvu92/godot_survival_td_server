-- C277 P3.14.2 (opt-in): Decouple post-compaction resource_export_member pruning (7-day grace)
-- from 60-day resource_retired_week floor while preserving all hold/quarantine/marked/S3 guards.
-- Does NOT alter existing prune_retired_export_members(DATE, INT).
BEGIN;

CREATE OR REPLACE FUNCTION log_economy.prune_compacted_export_members(
 p_cutoff DATE, p_limit INT DEFAULT 5000
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE today_utc DATE := (clock_timestamp() AT TIME ZONE 'UTC')::date;
 deleted_cnt BIGINT := 0;
BEGIN
 IF p_cutoff IS NULL OR NOT isfinite(p_cutoff) OR p_cutoff > today_utc - 7 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_CUTOFF';
 END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20000 THEN
  RAISE EXCEPTION 'INVALID_MEMBER_PRUNE_LIMIT';
 END IF;
 -- Acquire SHARE lock on resource_retention_hold to prevent concurrent hold placement during prune.
 LOCK TABLE log_economy.resource_retention_hold IN SHARE MODE;
 IF EXISTS(SELECT 1 FROM log_economy.resource_retention_hold WHERE released_at IS NULL) THEN
  RETURN jsonb_build_object('status','HELD','deleted_rows',0,'cutoff',p_cutoff);
 END IF;
 PERFORM set_config('c277.retiring_members', 'on', true);
 WITH victims AS (
  SELECT m.ctid AS rid, m.op_date
  FROM log_economy.resource_export_member m
  JOIN log_economy.resource_export_batch b ON b.batch_id = m.batch_id
  WHERE m.op_date < p_cutoff
    AND b.status = 'marked'
    AND b.verified_at IS NOT NULL
    AND b.marked_at IS NOT NULL
    -- Require verified compacted archive day on S3 (read-back SHA-256 already confirmed by compactor).
    AND EXISTS (
     SELECT 1 FROM log_economy.resource_archive_day ad WHERE ad.op_date = m.op_date
    )
    -- Block if any un-marked/in-flight export batch still exists on the same op_date.
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_export_batch b2
     WHERE b2.op_date = m.op_date AND b2.status <> 'marked'
    )
    -- Block if day is quarantined or held.
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_compaction_quarantine q WHERE q.op_date = m.op_date
    )
    AND NOT EXISTS (
     SELECT 1 FROM log_economy.resource_retention_hold h WHERE h.op_date = m.op_date AND h.released_at IS NULL
    )
  ORDER BY m.op_date, m.operation_id, m.entry_no
  LIMIT p_limit
 ), deleted AS (
  DELETE FROM log_economy.resource_export_member m
  USING victims v
  WHERE m.ctid = v.rid
  RETURNING m.op_date
 ), summary AS (
  SELECT d.op_date, count(*)::bigint AS n FROM deleted d GROUP BY d.op_date
 ), upserted AS (
  INSERT INTO log_economy.resource_member_retired_day(op_date, revision_id, retired_rows)
  SELECT s.op_date, ad.revision_id, s.n
  FROM summary s
  JOIN log_economy.resource_archive_day ad ON ad.op_date = s.op_date
  ON CONFLICT (op_date) DO UPDATE SET
   revision_id = EXCLUDED.revision_id,
   retired_rows = log_economy.resource_member_retired_day.retired_rows + EXCLUDED.retired_rows,
   retired_at = clock_timestamp()
  RETURNING retired_rows
 )
 SELECT COALESCE(sum(n), 0) INTO deleted_cnt FROM summary;
 RETURN jsonb_build_object('status','PASS','deleted_rows',deleted_cnt,'cutoff',p_cutoff);
END $$;

REVOKE ALL ON FUNCTION log_economy.prune_compacted_export_members(DATE, INT) FROM PUBLIC;

-- Upgrade archive query reader functions so days whose resource_export_member rows were safely pruned
-- (recorded in resource_member_retired_day) transparently fall back to verified compacted S3 revisions
-- (resource_archive_day + resource_compaction_revision) with selected_rows = -1 sentinel.
CREATE OR REPLACE FUNCTION log_economy.resource_archive_groups_for_owner(who UUID,character_scope TEXT,first_day DATE,last_day DATE)
RETURNS TABLE(group_id TEXT,op_date DATE,source_batches UUID[],row_count BIGINT,member_sha256 TEXT,objects JSONB,selected_rows BIGINT)
LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy,pg_temp AS $$
 WITH aliases AS MATERIALIZED (
  SELECT CASE WHEN to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL
              THEN log_economy.resolve_owner_aliases(who)
              ELSE ARRAY[who] END AS ids
 ),
 target AS (
  SELECT m.batch_id, count(*) AS n FROM log_economy.resource_export_member m, aliases a
  WHERE m.user_id = ANY(a.ids) AND m.scope = character_scope AND m.op_date BETWEEN first_day AND last_day
  GROUP BY m.batch_id
 ),
 active_groups AS (
  SELECT g.group_id, g.op_date, s.batches AS source_batches, g.row_count, g.member_sha256,
   (SELECT COALESCE(jsonb_agg(obj ORDER BY ordinal),'[]') FROM jsonb_array_elements(g.objects) WITH ORDINALITY q(obj,ordinal)
    WHERE NOT(obj ? 'min_user_id') OR EXISTS(
     SELECT 1 FROM aliases a, LATERAL unnest(a.ids) u WHERE (obj->>'min_user_id')::uuid <= u AND (obj->>'max_user_id')::uuid >= u)) AS objects,
   s.n AS selected_rows
  FROM log_economy.resource_archive_groups g CROSS JOIN LATERAL (
   SELECT array_agg(t.batch_id ORDER BY t.batch_id) AS batches, sum(t.n)::bigint AS n
   FROM target t WHERE t.batch_id = ANY(g.source_batches)
  ) s
  WHERE g.op_date BETWEEN first_day AND last_day AND s.n > 0
 ),
 retired_groups AS (
  SELECT 'compact:' || r.revision_id AS group_id, r.op_date, r.source_batches, r.row_count, r.member_sha256,
   (SELECT COALESCE(jsonb_agg(obj ORDER BY ordinal),'[]') FROM jsonb_array_elements(r.objects) WITH ORDINALITY q(obj,ordinal)
    WHERE NOT(obj ? 'min_user_id') OR EXISTS(
     SELECT 1 FROM aliases a, LATERAL unnest(a.ids) u WHERE (obj->>'min_user_id')::uuid <= u AND (obj->>'max_user_id')::uuid >= u)) AS objects,
   (-1)::bigint AS selected_rows
  FROM log_economy.resource_member_retired_day rd
  JOIN log_economy.resource_archive_day ad ON ad.op_date = rd.op_date
  JOIN log_economy.resource_compaction_revision r ON r.revision_id = ad.revision_id AND r.op_date = ad.op_date
  WHERE rd.op_date BETWEEN first_day AND last_day
    AND NOT EXISTS (SELECT 1 FROM active_groups ag WHERE ag.op_date = rd.op_date)
 )
 SELECT * FROM active_groups
 UNION ALL
 SELECT * FROM retired_groups WHERE jsonb_array_length(objects) > 0;
$$;

CREATE OR REPLACE FUNCTION log_economy.begin_resource_archive_query(who UUID,character_scope TEXT,first_day DATE,last_day DATE,lease_seconds INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp SET timezone='UTC' AS $$
DECLARE policy log_economy.resource_archive_reader; id UUID:=gen_random_uuid(); code TEXT;
 groups JSONB; hot JSONB; total BIGINT; budget_rows BIGINT; object_count BIGINT; hot_count BIGINT; snapshot JSONB;
 aliases UUID[]; has_retired_members BOOLEAN:=FALSE;
 BEGIN
 IF current_setting('transaction_isolation') NOT IN('repeatable read','serializable') THEN RAISE EXCEPTION 'QUERY_REQUIRES_SNAPSHOT'; END IF;
 SELECT * INTO policy FROM log_economy.resource_archive_reader WHERE principal=session_user AND enabled;
 IF NOT FOUND OR NOT (character_scope=ANY(policy.allowed_scopes) OR '*'=ANY(policy.allowed_scopes)) THEN code:='QUERY_FORBIDDEN';
 ELSIF who IS NULL OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR first_day IS NULL OR last_day IS NULL OR last_day<first_day OR last_day-first_day+1>policy.max_days
  OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 30 AND 900 THEN code:='QUERY_RANGE_LIMIT';
 ELSE
  IF to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL THEN
   aliases:=log_economy.resolve_owner_aliases(who);
  ELSE
   aliases:=ARRAY[who];
  END IF;
  IF EXISTS(SELECT 1 FROM log_economy.resource_export_member m JOIN log_economy.resource_export_batch b USING(batch_id)
   WHERE m.user_id=ANY(aliases) AND m.scope=character_scope AND m.op_date BETWEEN first_day AND last_day AND b.status='marked'
    AND (b.verified_at IS NULL OR b.marked_at IS NULL OR b.object_key IS NULL OR b.file_sha256 IS NULL)) THEN code:='QUERY_ARCHIVE_STATE'; END IF;
  SELECT COALESCE(sum(GREATEST(selected_rows,0)),0),
         COALESCE(sum(CASE WHEN selected_rows < 0 THEN row_count ELSE selected_rows END),0),
         COALESCE(sum(jsonb_array_length(objects)),0),
         COALESCE(bool_or(selected_rows < 0), FALSE)
    INTO total, budget_rows, object_count, has_retired_members
   FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day);
  SELECT count(*) INTO hot_count FROM log_economy.resource_ledger
   WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
  IF code IS NOT NULL THEN NULL;
  ELSIF object_count>policy.max_objects OR budget_rows+hot_count>policy.max_rows THEN code:='QUERY_SOURCE_LIMIT';
  ELSE
   SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY op_date,group_id),'[]') INTO groups FROM log_economy.resource_archive_groups_for_owner(who,character_scope,first_day,last_day) g;
   SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id',l.operation_id,'entry_no',l.entry_no,'op_date',l.op_date,
    'payload_sha256',encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex')) ORDER BY l.op_date,l.operation_id COLLATE "C",l.entry_no),'[]') INTO hot
    FROM log_economy.resource_ledger l WHERE user_id=ANY(aliases) AND scope=character_scope AND op_date BETWEEN first_day AND last_day AND exported_at IS NULL;
   snapshot:=jsonb_build_object('groups',groups,'hot_refs',hot,'hot_rows',hot_count,'source_rows',total+hot_count,'object_count',object_count,'members_retired',has_retired_members);
  END IF;
 END IF;
 INSERT INTO log_economy.resource_archive_query(query_id,principal,owner,scope,from_date,to_date,status,plan,lease_until,error_code)
  VALUES(id,session_user,who,character_scope,first_day,last_day,CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,snapshot,
   clock_timestamp()+make_interval(secs=>CASE WHEN code IS NULL THEN lease_seconds ELSE 0 END),code);
 RETURN jsonb_build_object('query_id',id,'status',CASE WHEN code IS NULL THEN 'planned' ELSE 'denied' END,'code',code,'plan',snapshot);
END $$;

REVOKE ALL ON FUNCTION log_economy.resource_archive_groups_for_owner(UUID,TEXT,DATE,DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.begin_resource_archive_query(UUID,TEXT,DATE,DATE,INT) FROM PUBLIC;
DO $$
BEGIN
 IF to_regrole('ttl_log_retention') IS NOT NULL THEN
  GRANT EXECUTE ON FUNCTION log_economy.prune_compacted_export_members(DATE, INT) TO ttl_log_retention;
 END IF;
END $$;

COMMIT;
