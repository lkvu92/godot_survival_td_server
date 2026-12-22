BEGIN;
-- C366 v0.2.0: Profession & Multi-Stat Skill Scaling Schema + Backup/Audit Table + Weight Validator
-- Idempotent migration; preserves all historical snapshots (log_economy.*) and player_v2_roster entries.

ALTER TABLE public.game_heroes
  ADD COLUMN IF NOT EXISTS profession_id TEXT,
  ADD COLUMN IF NOT EXISTS scaling_override JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.game_heroes.profession_id IS 'C366 playable Dao profession_id (strictly excludes dao=creep professions).';
COMMENT ON COLUMN public.game_heroes.scaling_override IS 'C366 optional character-level skill scaling weight override ({mode, weights, profession_id}).';

ALTER TABLE public.game_skills
  ADD COLUMN IF NOT EXISTS scaling_config JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.game_skills.scaling_config IS 'C366 skill-level & per-level/effect scaling configuration ({mode: atk_only|weighted, scaling_version, weights_override, per_level_overrides}).';

CREATE TABLE IF NOT EXISTS public.c366_migration_backups (
    backup_id TEXT PRIMARY KEY,
    contract_version TEXT NOT NULL DEFAULT '0.2.0',
    catalog_version INTEGER,
    pre_hash TEXT NOT NULL,
    post_hash TEXT,
    mapping_ledger JSONB NOT NULL DEFAULT '{}'::jsonb,
    pre_snapshot JSONB NOT NULL,
    applied_by TEXT NOT NULL DEFAULT 'c366_migrate',
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION public.c366_validate_weights(
    p_weights JSONB,
    p_profession_id TEXT DEFAULT NULL
) RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    v_atk NUMERIC;
    v_hp NUMERIC;
    v_def NUMERIC;
    v_spd NUMERIC;
    v_sum NUMERIC;
BEGIN
    IF p_weights IS NULL OR jsonb_typeof(p_weights) <> 'object' THEN
        RETURN FALSE;
    END IF;
    v_atk := COALESCE((p_weights->>'atk')::numeric, 0);
    v_hp := COALESCE((p_weights->>'hp')::numeric, 0);
    v_def := COALESCE((p_weights->>'def')::numeric, 0);
    v_spd := COALESCE((p_weights->>'attack_speed')::numeric, 0);
    IF v_atk < 0 OR v_hp < 0 OR v_def < 0 OR v_spd < 0 THEN
        RETURN FALSE;
    END IF;
    IF round(v_atk, 4) <> v_atk OR round(v_hp, 4) <> v_hp OR round(v_def, 4) <> v_def OR round(v_spd, 4) <> v_spd THEN
        RETURN FALSE;
    END IF;
    v_sum := round(v_atk + v_hp + v_def + v_spd, 4);
    IF v_sum = 100 THEN
        RETURN TRUE;
    END IF;
    IF p_profession_id = 'phap_the_song_tu' AND v_sum = 120 THEN
        RETURN TRUE;
    END IF;
    RETURN FALSE;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT, UPDATE ON public.c366_migration_backups TO ttl_game_runtime;
        GRANT EXECUTE ON FUNCTION public.c366_validate_weights(JSONB, TEXT) TO ttl_game_runtime;
    END IF;
END $$;

COMMIT;
