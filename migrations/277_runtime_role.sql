-- Explicit operator step AFTER schema bootstrap. Not part of automatic migrations.
-- psql -v runtime_role=ttl_game_runtime -f 277_runtime_role.sql
-- Provision the LOGIN password through a private operator channel beforehand.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('c277.runtime_role', :'runtime_role', true);
DO $grant$
DECLARE target text:=current_setting('c277.runtime_role'); r record; f record;
 names text[]:=ARRAY['admin_storage_result','commit_admin_storage','resolve_owner_aliases','admin_character_update',
 'abandon_profile_session','apply_match_progression','commit_checkin_operation',
 'commit_event_operation','commit_profile_event_operation','commit_profile_operation',
 'commit_profile_rejection','commit_profile_rename','hydrate_match_snapshot',
 'profile_command_result','profile_settlement_result','read_meridian_character_history',
 'read_match_progression','record_admin_audit',
 'session_start_result','settle_profile_session','settle_profile_session_events',
 'settle_profile_session_shadow','start_profile_session','start_profile_session_events',
 'start_profile_session_events_ref','register_campaign_wave_pack',
 'commit_player_action','commit_content_release','ensure_telemetry_month','commit_refund_projection','resolve_canonical_owner',
 'scope_admission_state','onboard_profile_resources','transfer_account_economy',
 'create_regulatory_export_job_v2','list_regulatory_export_jobs','download_regulatory_export_job','admin_log_health_summary',
 'thien_dao_stream_claim','thien_dao_stream_ack','thien_dao_announcement_claim','thien_dao_announcement_ack'];
BEGIN
 SELECT * INTO r FROM pg_roles WHERE rolname=target;
 IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
  OR r.rolreplication OR r.rolbypassrls
  OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
  OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
  OR EXISTS(SELECT 1 FROM pg_class WHERE relowner=r.oid)
 THEN RAISE EXCEPTION 'C277_RUNTIME_ROLE_NOT_RESTRICTED'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(names) x
  WHERE (to_regclass('log_economy.regulatory_export_job') IS NOT NULL
         OR x NOT IN ('create_regulatory_export_job_v2','list_regulatory_export_jobs','download_regulatory_export_job','admin_log_health_summary'))
    AND (to_regclass('log_economy.thien_dao_stream_delivery') IS NOT NULL
         OR x NOT IN ('thien_dao_stream_claim','thien_dao_stream_ack'))
    AND (to_regclass('log_economy.thien_dao_announcement_outbox') IS NOT NULL
         OR x NOT IN ('thien_dao_announcement_claim','thien_dao_announcement_ack'))
    AND (to_regclass('public.player_action_processes') IS NOT NULL OR x <> 'commit_player_action')
    AND (to_regclass('log_economy.content_release') IS NOT NULL OR x <> 'commit_content_release')
    AND (to_regclass('log_economy.telemetry_event') IS NOT NULL OR x <> 'ensure_telemetry_month')
    AND (to_regclass('public.refund_cases') IS NOT NULL OR x <> 'commit_refund_projection')
    AND (to_regclass('log_economy.owner_alias') IS NOT NULL OR x <> 'resolve_canonical_owner')
    AND NOT EXISTS(
     SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='log_economy' AND p.proname=x))
 THEN RAISE EXCEPTION 'C277_RUNTIME_ENTRYPOINT_MISSING'; END IF;
 -- A runtime-created trigger/function could otherwise run inside a privileged commit.
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 EXECUTE format('REVOKE ALL ON SCHEMA public,log_economy FROM %I',target);
 EXECUTE format('GRANT USAGE ON SCHEMA public,log_economy TO %I',target);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO %I',target);
 EXECUTE format('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO %I',target);
 EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA log_economy FROM %I',target);
 REVOKE ALL ON ALL FUNCTIONS IN SCHEMA log_economy FROM PUBLIC;
 EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA log_economy TO %I',target);
 FOR f IN SELECT p.oid::regprocedure AS signature,p.proowner,n.nspowner
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='log_economy' AND p.proname=ANY(names)
 LOOP
  IF f.proowner<>f.nspowner THEN RAISE EXCEPTION 'C277_RUNTIME_FUNCTION_OWNER_MISMATCH'; END IF;
  EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER',f.signature);
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,log_economy,pg_temp',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f.signature,target);
 END LOOP;
END $grant$;
COMMIT;
