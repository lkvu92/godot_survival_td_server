BEGIN;
CREATE OR REPLACE FUNCTION log_economy.lock_retention_if_clear()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 LOCK TABLE log_economy.resource_retention_hold IN SHARE MODE;
 RETURN NOT EXISTS (SELECT FROM log_economy.resource_retention_hold WHERE released_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION log_economy.lock_retention_if_clear() FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.lock_retirement_batch(ids text[])
RETURNS SETOF log_economy.resource_operation LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
BEGIN
 IF cardinality(ids) NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'INVALID_RETIRE_BATCH'; END IF;
 RETURN QUERY SELECT o.* FROM log_economy.resource_operation o
 WHERE o.operation_id=ANY(ids) AND o.created_at<current_timestamp-interval '60 days'
 AND EXISTS (SELECT FROM log_economy.resource_retired_week w WHERE w.week_start=date_trunc('week',o.op_date)::date)
 ORDER BY o.operation_id FOR UPDATE OF o;
END $$;
REVOKE ALL ON FUNCTION log_economy.lock_retirement_batch(text[]) FROM PUBLIC;
COMMIT;
