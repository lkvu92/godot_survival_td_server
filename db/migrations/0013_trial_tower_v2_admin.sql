-- 0013_trial_tower_v2_admin.sql
-- C181 Trial Tower V2 admin draft & release history tables + least-privilege runtime grants.
-- Runtime role `ttl_game_runtime` does not have CREATE on schema public; tables must be
-- created via migration and granted DML/sequence privileges explicitly.

BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_trial_tower_draft (
    id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
    config JSONB NOT NULL,
    revision INT NOT NULL DEFAULT 1,
    base_release_id TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.admin_trial_tower_releases (
    release_id TEXT PRIMARY KEY,
    seq BIGSERIAL,
    revision INT NOT NULL,
    config JSONB NOT NULL,
    diff_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    reason TEXT NOT NULL DEFAULT '',
    published_by TEXT NOT NULL DEFAULT '',
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    source_release_id TEXT,
    is_rollback BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_admin_trial_tower_releases_seq
    ON public.admin_trial_tower_releases (seq DESC);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_trial_tower_draft TO ttl_game_runtime;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_trial_tower_releases TO ttl_game_runtime;
        GRANT USAGE, SELECT ON SEQUENCE public.admin_trial_tower_releases_seq_seq TO ttl_game_runtime;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_query') THEN
        GRANT SELECT ON TABLE public.admin_trial_tower_draft TO ttl_log_query;
        GRANT SELECT ON TABLE public.admin_trial_tower_releases TO ttl_log_query;
    END IF;
END $$;

COMMIT;
