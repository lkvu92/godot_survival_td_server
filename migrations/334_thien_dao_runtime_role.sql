-- Explicit operator step after 308-333 and 335-336, analogous to 277_runtime_role.sql.
-- psql -v runtime_role=ttl_game_runtime -f 334_thien_dao_runtime_role.sql
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('c308.runtime_role', :'runtime_role', true);
DO $grant$
DECLARE
  target TEXT:=current_setting('c308.runtime_role');
  role_row RECORD;
  fn RECORD;
  table_name TEXT;
BEGIN
  SELECT * INTO role_row FROM pg_roles WHERE rolname=target;
  IF NOT FOUND OR NOT role_row.rolcanlogin OR role_row.rolsuper OR role_row.rolcreatedb
    OR role_row.rolcreaterole OR role_row.rolreplication OR role_row.rolbypassrls
    OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=role_row.oid)
  THEN RAISE EXCEPTION 'C308_RUNTIME_ROLE_NOT_RESTRICTED'; END IF;
  IF to_regclass('public.thien_dao_boss_instances') IS NULL
    OR to_regclass('log_economy.thien_dao_damage_receipt') IS NULL
    OR to_regprocedure('public.thien_dao_admit_fight_built(uuid,text,integer,text,text,text,integer,bigint,jsonb)') IS NULL
  THEN RAISE EXCEPTION 'C308_SCHEMA_NOT_READY'; END IF;
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.thien_dao_boss_instances,public.thien_dao_weekly_attempts TO %I',target);
  FOREACH table_name IN ARRAY ARRAY[
    'thien_dao_admin_receipt','thien_dao_fight','thien_dao_outbox',
    'thien_dao_damage_receipt','thien_dao_report_review',
    'thien_dao_stream_delivery','thien_dao_talisman_cast',
    'thien_dao_announcement_outbox','thien_dao_pass_mail_awards']
  LOOP
    EXECUTE format('REVOKE ALL ON log_economy.%I FROM %I',table_name,target);
    EXECUTE format('GRANT SELECT ON log_economy.%I TO %I',table_name,target);
  END LOOP;
  FOR fn IN SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('public','log_economy') AND p.proname LIKE 'thien_dao_%'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER',fn.signature);
    EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,public,log_economy,pg_temp',fn.signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',fn.signature,target);
  END LOOP;
END $grant$;
COMMIT;
