-- Per-server/generation Stage Lowest Combat Power Clear Records.
-- Idempotent migration for both dev and production (including restricted ttl_game_runtime role).

CREATE TABLE IF NOT EXISTS public.stage_lowest_clear_records (
    server_id    TEXT NOT NULL,
    generation   INT NOT NULL,
    stage_id     TEXT NOT NULL,
    level_id     TEXT NOT NULL,
    lowest_power BIGINT NOT NULL,
    user_id      TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    avatar_url   TEXT NOT NULL DEFAULT 'hero_1',
    hero_id      TEXT NOT NULL DEFAULT 'hero_1',
    achieved_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (server_id, generation, stage_id, level_id)
);

ALTER TABLE public.stage_lowest_clear_records
    ADD COLUMN IF NOT EXISTS hero_id TEXT NOT NULL DEFAULT 'hero_1';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nakama') THEN
        ALTER TABLE public.stage_lowest_clear_records OWNER TO nakama;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stage_lowest_clear_records TO ttl_game_runtime;
    END IF;
END $$;
