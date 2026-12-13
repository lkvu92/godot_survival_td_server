-- Explicit operator admission: psql -v export_role=ttl_log_exporter -f this-file.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('c277.export_role', :'export_role', true);
DO $grant$
DECLARE target text:=current_setting('c277.export_role'); r record; f record;
 names text[]:=ARRAY['claim_resource_export','renew_resource_export','record_resource_upload',
  'verify_resource_export','mark_resource_export','campaign_shadow_stream_envelope',
  'pending_campaign_shadow_stream','record_campaign_shadow_stream','resource_pipeline_health',
  'prune_profile_command_receipts','record_cold_archive_export','record_cold_match_archive_export',
  'prune_terminal_match_sessions','prune_retired_export_members',
  'complete_regulatory_export_job','fail_regulatory_export_job','expire_regulatory_export_jobs'];
BEGIN
 SELECT * INTO r FROM pg_roles WHERE rolname=target;
 IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
  OR r.rolreplication OR r.rolbypassrls
  OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
  OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
 THEN RAISE EXCEPTION 'C277_EXPORT_ROLE_NOT_RESTRICTED'; END IF;
 EXECUTE format('REVOKE ALL ON SCHEMA log_economy FROM %I',target);
 EXECUTE format('GRANT USAGE ON SCHEMA log_economy TO %I',target);
 EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA log_economy FROM %I',target);
 EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA log_economy TO %I',target);
 IF EXISTS(SELECT 1 FROM unnest(names) x WHERE NOT EXISTS(SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='log_economy' AND p.proname=x))
 THEN RAISE EXCEPTION 'C277_EXPORT_ENTRYPOINT_MISSING'; END IF;
 FOR f IN SELECT p.oid::regprocedure signature,p.proowner,n.nspowner FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='log_economy' AND p.proname=ANY(names)
 LOOP
  IF f.proowner<>f.nspowner THEN RAISE EXCEPTION 'C277_EXPORT_FUNCTION_OWNER_MISMATCH'; END IF;
  EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER',f.signature);
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,log_economy,pg_temp',f.signature);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f.signature,target);
 END LOOP;
END $grant$;
COMMIT;
