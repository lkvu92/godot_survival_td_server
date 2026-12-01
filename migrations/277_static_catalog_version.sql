-- C277 Explicit static catalog config_version counter & statement-level invalidation triggers.
-- Additive migration: safe to run before rolling out Nakama nodes and idempotent on re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS public.static_catalog_version (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    config_version BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.static_catalog_version(id, config_version)
VALUES (1, 1)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bump_static_catalog_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    UPDATE public.static_catalog_version
    SET config_version = config_version + 1,
        updated_at = NOW()
    WHERE id = 1;
    RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.bump_static_catalog_version() FROM PUBLIC;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'game_config',
        'remote_config_releases',
        'enemy_catalog_state',
        'game_heroes',
        'game_skills',
        'game_items',
        'game_spirit_roots',
        'game_spirit_root_levels',
        'game_spirit_root_level_templates',
        'game_than_luan_config',
        'game_than_luan_levels',
        'game_arcs',
        'game_stages',
        'game_stage_levels',
        'game_stage_waves',
        'game_talismans',
        'game_content_configs'
    ]
    LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('DROP TRIGGER IF EXISTS c277_bump_static_catalog_version ON public.%I;', tbl);
            EXECUTE format(
                'CREATE TRIGGER c277_bump_static_catalog_version AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.bump_static_catalog_version();',
                tbl
            );
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT ON public.static_catalog_version TO ttl_game_runtime;
    END IF;
END $$;

COMMIT;
