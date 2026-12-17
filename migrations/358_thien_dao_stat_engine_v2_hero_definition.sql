-- Sync C310 Stat Engine V2 hero_definition columns (formula_version, combat_rates, balance_stats)
-- into public.thien_dao_admit_fight_built so V2 heroes pass hero_definition parity check.
BEGIN;

DO $migration$
DECLARE
    admission REGPROCEDURE := COALESCE(
        to_regprocedure('public.thien_dao_admit_fight_built_v318(uuid,text,integer,text,text,text,integer,bigint,jsonb)'),
        to_regprocedure('public.thien_dao_admit_fight_built(uuid,text,integer,text,text,text,integer,bigint,jsonb)')
    );
    definition TEXT;
    before_clause CONSTANT TEXT := 'CASE WHEN balance_x <> ''[]''::jsonb THEN jsonb_build_object(''balance_x'',balance_x) ELSE ''{}''::jsonb END INTO v_hero_definition';
    after_clause CONSTANT TEXT := 'CASE WHEN COALESCE(formula_version, 1) = 2 THEN jsonb_build_object(''formula_version'', 2, ''combat_rates'', COALESCE(combat_rates, ''{}''::jsonb), ''balance_stats'', COALESCE(balance_stats, ''{}''::jsonb)) ELSE ''{}''::jsonb END ||
    CASE WHEN balance_x <> ''[]''::jsonb THEN jsonb_build_object(''balance_x'',balance_x) ELSE ''{}''::jsonb END INTO v_hero_definition';
BEGIN
    IF admission IS NOT NULL THEN
        definition := pg_get_functiondef(admission);
        IF strpos(definition, 'formula_version') = 0 THEN
            IF strpos(definition, before_clause) = 0 THEN
                RAISE EXCEPTION 'Unexpected Thien Dao admission definition for C310 hero_definition sync';
            END IF;
            EXECUTE replace(definition, before_clause, after_clause);
        END IF;
    END IF;
END
$migration$;

COMMIT;
