BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_tribulation_profile_audit (
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    previous_config JSONB NOT NULL,
    published_config JSONB NOT NULL,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $grant$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT INSERT ON public.admin_tribulation_profile_audit TO ttl_game_runtime;
        GRANT SELECT (published_config) ON public.admin_tribulation_profile_audit TO ttl_game_runtime;
    END IF;
END
$grant$;

COMMIT;
