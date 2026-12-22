-- C178 v2.4.2: Fix missing x1000 scale on Pháp Tắc (Thần Luân) upgrade gold_cost
-- Previously seeded as 14..780 instead of 14,000..780,000 (matching Pháp Bảo Lv.2..30
-- and scaling +20,000/level up to Lv.50).
-- Idempotent: only scales legacy rows where level >= 2 and gold_cost is in (0, 1000).

BEGIN;

DO $$
BEGIN
	IF to_regclass('public.game_than_luan_levels') IS NOT NULL THEN
		UPDATE game_than_luan_levels
		SET gold_cost = gold_cost * 1000,
			updated_at = NOW()
		WHERE level >= 2
		  AND gold_cost > 0
		  AND gold_cost < 1000;
	END IF;
END $$;

COMMIT;
