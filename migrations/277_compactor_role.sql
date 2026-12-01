-- Explicit operator step AFTER schema bootstrap and 277_compaction_jobs.sql.
-- psql -v compactor_role=ttl_log_compactor -f 277_compactor_role.sql
-- Provision the LOGIN password through a private operator channel beforehand.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('c277.compactor_role', :'compactor_role', true);
DO $grant$
DECLARE target text:=current_setting('c277.compactor_role'); r record; f record;
 names text[]:=ARRAY[
  'claim_resource_compaction',
  'renew_resource_compaction',
  'finish_resource_compaction',
  'quarantine_resource_compaction',
  'resource_compaction_candidates'
 ];
BEGIN
 SELECT * INTO r FROM pg_roles WHERE rolname=target;
 IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
  OR r.rolreplication OR r.rolbypassrls
  OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
  OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
  OR EXISTS(SELECT 1 FROM pg_class WHERE relowner=r.oid)
 THEN RAISE EXCEPTION 'C277_COMPACTOR_ROLE_NOT_RESTRICTED'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(names) x WHERE NOT EXISTS(
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='log_economy' AND p.proname=x))
 THEN RAISE EXCEPTION 'C277_COMPACTOR_ENTRYPOINT_MISSING'; END IF;
 EXECUTE format('REVOKE ALL ON SCHEMA public,log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public,log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public,log_economy FROM %I',target);
 EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public,log_economy FROM %I',target);
 EXECUTE format('GRANT USAGE ON SCHEMA log_economy TO %I',target);
 EXECUTE format('GRANT SELECT ON log_economy.resource_archive_groups,log_economy.resource_export_batch,log_economy.resource_export_member,log_economy.resource_compaction_job,log_economy.resource_compaction_revision,log_economy.resource_compaction_source,log_economy.resource_archive_day,log_economy.resource_compaction_quarantine TO %I',target);
 FOR f IN SELECT p.oid::regprocedure AS signature,p.proowner,n.nspowner
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='log_economy' AND p.proname=ANY(names)
 LOOP
  IF f.proowner<>f.nspowner THEN RAISE EXCEPTION 'C277_COMPACTOR_FUNCTION_OWNER_MISMATCH'; END IF;
  EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER',f.signature);
  EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,log_economy,pg_temp',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f.signature,target);
 END LOOP;
END $grant$;
COMMIT;
