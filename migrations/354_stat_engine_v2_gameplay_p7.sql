BEGIN;
-- C310 P7.2: 64-bit safe Season Boss budget (separated from combat stats), phase state,
-- and idempotent per-player server-wide contribution ledger.

CREATE OR REPLACE FUNCTION public.c310_season_boss_budget(
    p_expected_damage bigint,
    p_expected_players integer,
    p_attempts_per_player integer,
    p_difficulty_factor numeric
) RETURNS bigint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
    v_raw numeric;
BEGIN
    IF p_expected_damage IS NULL OR p_expected_damage <= 0
       OR p_expected_players IS NULL OR p_expected_players <= 0
       OR p_attempts_per_player IS NULL OR p_attempts_per_player <= 0
       OR p_difficulty_factor IS NULL OR p_difficulty_factor <= 0 THEN
        RETURN -1;
    END IF;
    v_raw := round(p_expected_damage::numeric * p_expected_players::numeric * p_attempts_per_player::numeric * p_difficulty_factor);
    IF v_raw < 1 OR v_raw > 9007199254740991 THEN
        RETURN -1;
    END IF;
    RETURN v_raw::bigint;
END;
$$;

CREATE TABLE IF NOT EXISTS public.c310_season_boss_state (
    season_id text PRIMARY KEY,
    character_id text NOT NULL,
    total_hp_budget bigint NOT NULL CHECK (total_hp_budget >= 1),
    remaining_hp bigint NOT NULL CHECK (remaining_hp >= 0 AND remaining_hp <= total_hp_budget),
    phase_index smallint NOT NULL DEFAULT 1 CHECK (phase_index BETWEEN 1 AND 5),
    combat_attributes jsonb NOT NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'defeated', 'ended')),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.c310_season_boss_contribution (
    season_id text NOT NULL REFERENCES public.c310_season_boss_state(season_id),
    user_id uuid NOT NULL,
    total_damage bigint NOT NULL DEFAULT 0 CHECK (total_damage >= 0),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (season_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.c310_season_boss_receipt (
    receipt_id text PRIMARY KEY,
    season_id text NOT NULL REFERENCES public.c310_season_boss_state(season_id),
    user_id uuid NOT NULL,
    applied_damage bigint NOT NULL CHECK (applied_damage >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION public.c310_apply_season_boss_contribution(
    p_season_id text,
    p_user_id uuid,
    p_receipt_id text,
    p_damage bigint
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    v_state public.c310_season_boss_state%ROWTYPE;
    v_prior public.c310_season_boss_receipt%ROWTYPE;
    v_applied bigint;
    v_remaining bigint;
    v_phase smallint;
    v_ratio numeric;
    v_user_total bigint;
BEGIN
    IF p_damage IS NULL OR p_damage < 0 OR p_damage > 9007199254740991 OR coalesce(length(p_receipt_id), 0) = 0 THEN
        RAISE EXCEPTION 'INVALID_SEASON_CONTRIBUTION';
    END IF;
    SELECT * INTO v_state FROM public.c310_season_boss_state WHERE season_id = p_season_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SEASON_BOSS_NOT_FOUND'; END IF;

    SELECT * INTO v_prior FROM public.c310_season_boss_receipt WHERE receipt_id = p_receipt_id;
    IF FOUND THEN
        SELECT total_damage INTO v_user_total FROM public.c310_season_boss_contribution
         WHERE season_id = p_season_id AND user_id = p_user_id;
        RETURN jsonb_build_object(
            'replayed', true, 'applied_damage', v_prior.applied_damage,
            'remaining_hp', v_state.remaining_hp, 'phase_index', v_state.phase_index,
            'status', v_state.status, 'user_total_damage', coalesce(v_user_total, 0)
        );
    END IF;

    v_applied := CASE WHEN v_state.status = 'active' THEN least(v_state.remaining_hp, p_damage) ELSE 0 END;
    v_remaining := v_state.remaining_hp - v_applied;
    v_ratio := v_remaining::numeric / v_state.total_hp_budget::numeric;
    v_phase := CASE
        WHEN v_remaining = 0 THEN 5
        WHEN v_ratio <= 0.25 THEN 4
        WHEN v_ratio <= 0.50 THEN 3
        WHEN v_ratio <= 0.75 THEN 2
        ELSE 1
    END;

    UPDATE public.c310_season_boss_state
       SET remaining_hp = v_remaining,
           phase_index = v_phase,
           status = CASE WHEN v_remaining = 0 THEN 'defeated' ELSE status END,
           updated_at = clock_timestamp()
     WHERE season_id = p_season_id;

    INSERT INTO public.c310_season_boss_receipt(receipt_id, season_id, user_id, applied_damage)
    VALUES (p_receipt_id, p_season_id, p_user_id, v_applied);

    INSERT INTO public.c310_season_boss_contribution(season_id, user_id, total_damage, attempts)
    VALUES (p_season_id, p_user_id, v_applied, 1)
    ON CONFLICT (season_id, user_id) DO UPDATE
      SET total_damage = public.c310_season_boss_contribution.total_damage + EXCLUDED.total_damage,
          attempts = public.c310_season_boss_contribution.attempts + 1,
          updated_at = clock_timestamp()
    RETURNING total_damage INTO v_user_total;

    RETURN jsonb_build_object(
        'replayed', false, 'applied_damage', v_applied,
        'remaining_hp', v_remaining, 'phase_index', v_phase,
        'status', CASE WHEN v_remaining = 0 THEN 'defeated' ELSE v_state.status END,
        'user_total_damage', v_user_total
    );
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT, UPDATE ON
            public.c310_season_boss_state,
            public.c310_season_boss_contribution,
            public.c310_season_boss_receipt
        TO ttl_game_runtime;
        GRANT EXECUTE ON FUNCTION
            public.c310_season_boss_budget(bigint, integer, integer, numeric),
            public.c310_apply_season_boss_contribution(text, uuid, text, bigint)
        TO ttl_game_runtime;
    END IF;
END $$;

COMMIT;
