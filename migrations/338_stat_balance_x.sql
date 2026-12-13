BEGIN;

ALTER TABLE public.game_heroes ADD COLUMN IF NOT EXISTS balance_x JSONB NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS public.hero_balance_audit (
    id BIGSERIAL PRIMARY KEY,
    actor_id TEXT NOT NULL,
    hero_id TEXT NOT NULL,
    previous_balance JSONB NOT NULL,
    new_balance JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.save_hero_balance_x(p_hero_id TEXT, p_balance JSONB, p_expected JSONB, p_actor TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $balance$
DECLARE
    band JSONB;
    previous_end NUMERIC := 0;
    first_level NUMERIC;
    last_level NUMERIC;
    factor NUMERIC;
BEGIN
    IF jsonb_typeof(p_balance) IS DISTINCT FROM 'array' OR p_actor IS NULL OR p_actor = '' THEN
        RAISE EXCEPTION 'Invalid Balance X';
    END IF;
    FOR band IN SELECT value FROM jsonb_array_elements(p_balance) LOOP
        IF jsonb_typeof(band) IS DISTINCT FROM 'object'
            OR jsonb_typeof(band->'from_level') IS DISTINCT FROM 'number'
            OR jsonb_typeof(band->'to_level') IS DISTINCT FROM 'number'
            OR jsonb_typeof(band->'factor') IS DISTINCT FROM 'number'
            OR band - ARRAY['from_level','to_level','factor'] <> '{}'::jsonb THEN
            RAISE EXCEPTION 'Invalid Balance X range';
        END IF;
        first_level := (band->>'from_level')::numeric;
        last_level := (band->>'to_level')::numeric;
        factor := (band->>'factor')::numeric;
        IF first_level <> trunc(first_level) OR last_level <> trunc(last_level)
            OR first_level <= previous_end OR last_level < first_level OR last_level > 10000
            OR factor NOT BETWEEN 0 AND 1000000 THEN
            RAISE EXCEPTION 'Invalid Balance X range';
        END IF;
        previous_end := last_level;
    END LOOP;

    UPDATE public.game_heroes SET balance_x=p_balance, updated_at=NOW()
    WHERE id=p_hero_id AND balance_x=p_expected;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO public.hero_balance_audit(actor_id,hero_id,previous_balance,new_balance)
    VALUES (p_actor,p_hero_id,p_expected,p_balance);
    RETURN p_balance;
END
$balance$;

REVOKE ALL ON FUNCTION public.save_hero_balance_x(TEXT,JSONB,JSONB,TEXT) FROM PUBLIC;
DO $migration$
DECLARE
    admission REGPROCEDURE := COALESCE(
        to_regprocedure('public.thien_dao_admit_fight_built_v318(uuid,text,integer,text,text,text,integer,bigint,jsonb)'),
        to_regprocedure('public.thien_dao_admit_fight_built(uuid,text,integer,text,text,text,integer,bigint,jsonb)')
    );
    definition TEXT;
    before_clause CONSTANT TEXT := '''skill_pool'',skill_pool) INTO v_hero_definition';
    after_clause CONSTANT TEXT := '''skill_pool'',skill_pool) ||
    CASE WHEN balance_x <> ''[]''::jsonb THEN jsonb_build_object(''balance_x'',balance_x) ELSE ''{}''::jsonb END INTO v_hero_definition';
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT EXECUTE ON FUNCTION public.save_hero_balance_x(TEXT,JSONB,JSONB,TEXT) TO ttl_game_runtime;
    END IF;
    IF admission IS NOT NULL THEN
        definition := pg_get_functiondef(admission);
        IF strpos(definition, after_clause) = 0 THEN
            IF strpos(definition, before_clause) = 0 THEN
                RAISE EXCEPTION 'Unexpected Thien Dao admission definition';
            END IF;
            EXECUTE replace(definition, before_clause, after_clause);
        END IF;
    END IF;
END
$migration$;

COMMIT;
