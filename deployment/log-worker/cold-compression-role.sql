BEGIN;
CREATE ROLE ttl_cold_compression NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA log_economy TO ttl_cold_compression;
GRANT SELECT(match_id,user_id,scope,mode,rule_version,status,verdict,pack_sha256,started_at,settled_at,abandoned_at,expires_at,request_id,request_hash,report_hash,decision_hash,result,snapshot,submitted_report) ON log_economy.match_session TO ttl_cold_compression;
GRANT SELECT(match_id,event_id,rule_version,observed_verdict,enforcement_decision,reason_codes,observed_at,client_build) ON log_economy.campaign_wave_observation TO ttl_cold_compression;
GRANT SELECT(operation_id,user_id,scope,source,ref_id,op_date,created_at,ledger_entry_count,request_hash,command_hash,result) ON log_economy.resource_operation TO ttl_cold_compression;
GRANT SELECT(operation_id,user_id,scope,source,ref_id,op_date,created_at,ledger_entry_count,request_hash,command_hash,result_decoded) ON log_economy.v_resource_operation_decoded TO ttl_cold_compression;
GRANT SELECT(dataset,op_date,object_key,file_sha256) ON log_economy.cold_archive_export TO ttl_cold_compression;
GRANT SELECT(match_id) ON log_economy.cold_match_archive_member TO ttl_cold_compression;
GRANT EXECUTE ON FUNCTION log_economy.record_cold_archive_export(text,date,text,text,text,bigint),
 log_economy.record_cold_match_archive_export(date,text,text,text,bigint,uuid[]) TO ttl_cold_compression;
COMMIT;
