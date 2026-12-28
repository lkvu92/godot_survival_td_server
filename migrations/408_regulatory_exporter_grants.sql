-- ============================================================================
-- Migration 408: Least-Privilege Read Grants for Regulatory Export Worker
-- Mirror of server/db/migrations/0010_regulatory_exporter_grants.sql
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    IF to_regclass('public.users') IS NOT NULL THEN
      GRANT SELECT (
        id, username, display_name, email, lang_tag, location, timezone,
        create_time, update_time, verify_time, disable_time, custom_id
      ) ON public.users TO ttl_log_exporter;
    END IF;

    FOREACH v_tbl IN ARRAY ARRAY[
      'public.player_characters',
      'public.storage',
      'public.account_identity_deletions',
      'public.monetization_purchase_orders',
      'public.payment_financial_records',
      'public.payment_financial_snapshots'
    ]
    LOOP
      IF to_regclass(v_tbl) IS NOT NULL THEN
        EXECUTE format('GRANT SELECT ON %s TO ttl_log_exporter', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;

COMMIT;
