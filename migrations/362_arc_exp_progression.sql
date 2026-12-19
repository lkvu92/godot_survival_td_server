BEGIN;

-- Cumulative account EXP curve stays unchanged. A stage-start reward snapshot
-- freezes exp_weight, so active matches keep their original reward value.
WITH arc_weights(arc_id, expected_order, exp_weight) AS (
    VALUES
    ('arc_flame_frontier', 1, 1.0000::real),
    ('arc_frozen_realm', 2, 1.1889::real),
    ('arc_verdant_realm', 3, 1.3778::real),
    ('arc_iron_bastion', 4, 1.5667::real),
    ('arc_titan_realm', 5, 1.7556::real),
    ('arc_ngu_to_quy_khu', 6, 1.9444::real),
    ('arc_van_yeu_co_linh', 7, 2.1333::real),
    ('arc_ma_uyen', 8, 2.3222::real),
    ('arc_thien_ma_xam_lan', 9, 2.5111::real),
    ('arc_thien_ma_do_bo', 10, 2.7000::real)
)
UPDATE game_stages s
SET exp_weight = w.exp_weight, updated_at = NOW()
FROM arc_weights w
WHERE s.arc_id = w.arc_id
  AND (s.stage_rules->>'campaign_arc_order')::int = w.expected_order
  AND s.exp_weight IS DISTINCT FROM w.exp_weight;

DO $$
BEGIN
    IF (SELECT count(*) FROM game_stages WHERE arc_id <> 'arc_0') <> 100
       OR (SELECT count(*) FROM game_stages
           WHERE arc_id <> 'arc_0' AND exp_weight IS DISTINCT FROM
             round((1 + ((stage_rules->>'campaign_arc_order')::numeric - 1) * 1.7 / 9)::numeric, 4)::real) <> 0
    THEN RAISE EXCEPTION 'ARC_EXP_CATALOG_MISMATCH';
    END IF;
END $$;

COMMIT;
