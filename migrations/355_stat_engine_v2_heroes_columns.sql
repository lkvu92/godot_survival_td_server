BEGIN;
-- C310 Live Hero V2 Schema Columns: formula_version, balance_stats, combat_rates on public.game_heroes
-- Backward compatible: defaults preserve existing V1 rows until coordinated cutover sets formula_version = 2.

ALTER TABLE public.game_heroes
  ADD COLUMN IF NOT EXISTS formula_version SMALLINT NOT NULL DEFAULT 1
    CHECK (formula_version IN (1, 2)),
  ADD COLUMN IF NOT EXISTS balance_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS combat_rates JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.game_heroes.formula_version IS 'Stat Engine formula version (1 = legacy V1, 2 = C310 V2 additive cumulative).';
COMMENT ON COLUMN public.game_heroes.balance_stats IS 'C310 V2 per-stat contiguous Balance X bands overriding default balance_x.';
COMMENT ON COLUMN public.game_heroes.combat_rates IS 'C310 V2 per-combat-level additive rates for hp, atk, def (length = combat_max_level - 1).';

COMMIT;
