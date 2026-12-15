BEGIN;

-- Repair databases where migration 349 ran after runtime role provisioning.
DO $grant$
BEGIN
    IF to_regclass('public.admin_tribulation_profile_audit') IS NULL THEN
        RAISE EXCEPTION 'admin_tribulation_profile_audit is missing; apply migration 349 first';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT INSERT ON public.admin_tribulation_profile_audit TO ttl_game_runtime;
        GRANT SELECT (published_config) ON public.admin_tribulation_profile_audit TO ttl_game_runtime;
    END IF;
END
$grant$;

COMMIT;
