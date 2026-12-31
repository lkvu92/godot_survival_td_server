BEGIN;
CREATE ROLE ttl_log_retention NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA log_economy TO ttl_log_retention;
GRANT SELECT ON log_economy.cold_archive_export,log_economy.resource_retired_week,
 log_economy.retired_operation_key TO ttl_log_retention;
GRANT SELECT(operation_id) ON log_economy.profile_command_receipt TO ttl_log_retention;
GRANT SELECT,INSERT ON log_economy.attribution_archive_day TO ttl_log_retention;
GRANT SELECT,DELETE ON log_economy.resource_operation,log_economy.settlement_event_attribution TO ttl_log_retention;
GRANT SELECT(operation_id,user_id,scope,source,ref_id,op_date,created_at,ledger_entry_count,request_hash,command_hash,result_decoded) ON log_economy.v_resource_operation_decoded TO ttl_log_retention;
GRANT EXECUTE ON FUNCTION log_economy.lock_retention_if_clear(), log_economy.lock_retirement_batch(text[]),
 log_economy.prune_retired_export_members(date,int) TO ttl_log_retention;
COMMIT;
