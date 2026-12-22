-- Run via tools/migrate_c239_388.cjs. The C259 projection is validated before
-- calling this transaction-local function. Fresh installs use the JSON seed.
CREATE OR REPLACE FUNCTION pg_temp.c239_388(
    expected_revision bigint, expected_release bigint, changes jsonb,
    old_profiles jsonb, new_profiles jsonb, projection jsonb
) RETURNS jsonb LANGUAGE plpgsql AS $migration$
DECLARE
    actor constant text := 'operator:c239-388';
    next_revision bigint;
    result jsonb;
    live_profiles jsonb;
    previous jsonb;
BEGIN
    PERFORM set_config('lock_timeout','10s',true);
    PERFORM 1 FROM enemy_catalog_state WHERE id=1 AND revision=expected_revision
        AND active_release=expected_release FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'C239_388_CATALOG_CONFLICT'; END IF;
    SELECT snapshot INTO STRICT previous FROM enemy_catalog_releases WHERE version=expected_release;
    SELECT value#>'{stat_engine_v2,characters}' INTO STRICT live_profiles
        FROM game_config WHERE key='progression' AND value->'enemy_framework'=previous->'framework'
        AND value#>>'{combat_speed,enemy_source_unit}'='spd_points'
        AND value#>>'{combat_speed,version}'='2' FOR UPDATE;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(previous->'waves') w
        LEFT JOIN game_stage_waves g ON g.stage_id=w->>'stage_id' AND g.wave_index=(w->>'wave_index')::int
        WHERE g.entries IS DISTINCT FROM w->'entries'
    ) THEN RAISE EXCEPTION 'C239_388_WAVE_CONFLICT'; END IF;
    IF live_profiles IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_object_keys(new_profiles) k
        WHERE live_profiles->k IS DISTINCT FROM old_profiles->k
    ) THEN RAISE EXCEPTION 'C239_388_PROFILE_CONFLICT'; END IF;
    IF (previous->'framework') - 'species' - 'catalog_version' IS DISTINCT FROM
       (projection->'framework') - 'species' - 'catalog_version'
       OR previous-'waves'-'framework' IS DISTINCT FROM projection-'waves'-'framework'
       OR EXISTS (
          SELECT 1 FROM jsonb_each(previous#>'{framework,species}') s
          WHERE NOT new_profiles ? s.key AND s.value IS DISTINCT FROM projection#>ARRAY['framework','species',s.key]
       ) THEN RAISE EXCEPTION 'C239_388_UNRELATED_CHANGE'; END IF;
    next_revision := (enemy_catalog_batch(changes,expected_revision,actor)->>'draft_revision')::bigint;
    UPDATE game_config SET value=jsonb_set(value,'{stat_engine_v2,characters}',live_profiles||new_profiles)
        WHERE key='progression';
    result := enemy_catalog_publish(projection,next_revision,actor,'C239 1.10.0 Arc 1-6 awakened creeps');
    IF NOT EXISTS (SELECT 1 FROM game_config WHERE key='progression'
        AND value#>'{enemy_framework,species}' = projection#>'{framework,species}'
        AND value#>'{stat_engine_v2,characters}' @> new_profiles)
        OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(projection->'waves') w
            LEFT JOIN game_stage_waves g ON g.stage_id=w->>'stage_id' AND g.wave_index=(w->>'wave_index')::int
            WHERE g.entries IS DISTINCT FROM w->'entries'
        ) THEN RAISE EXCEPTION 'C239_388_READBACK_FAILED'; END IF;
    RETURN result;
END $migration$;
