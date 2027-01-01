-- Run with psql -v ON_ERROR_STOP=1 after publishing C382 then C383 or loading init_data.
DO $check$
DECLARE
    fw jsonb;
    rid text;
    counts integer[];
BEGIN
    SELECT r.snapshot->'framework', a.release_id INTO STRICT fw, rid
    FROM enemy_catalog_state s
    JOIN enemy_catalog_releases r ON r.version = s.active_release
    JOIN game_config g ON g.key='progression' AND g.value->'enemy_framework'=r.snapshot->'framework'
    JOIN log_economy.content_release c ON c.content_version::text=s.active_release::text
    JOIN log_economy.content_release_active a ON a.release_id=c.release_id
    WHERE s.id=1 AND s.metadata#>'{framework,loadout_templates}'=r.snapshot#>'{framework,loadout_templates}';

    SELECT ARRAY[
        count(*) FILTER (WHERE id ~ '^AM7_a7_arc7_'),
        count(*) FILTER (WHERE id ~ '^arc8_' AND data ? 'ai'),
        count(*) FILTER (WHERE id ~ '^thien_ma_'),
        count(*) FILTER (WHERE id ~ '^AM[345]_a[345]_.*_epic$' AND
            data#>'{levels,0,payload,params,ai,opening}'='true'::jsonb)
    ] INTO counts FROM enemy_skill_catalog
    WHERE active AND fw->'skill_atlas'->id=data AND
        (data ? 'ai' OR (jsonb_array_length(data->'levels')>0 AND NOT EXISTS (
            SELECT FROM jsonb_array_elements(data->'levels') l
            WHERE l#>>'{payload,params,ai,version}' IS DISTINCT FROM '1')));
    IF counts <> ARRAY[66,5,8,12] THEN
        RAISE EXCEPTION 'Unexpected creep AI counts %', counts;
    END IF;

    IF EXISTS (
        SELECT FROM (VALUES ('enemy_skill','skill_atlas'),('loadout_template','loadout_templates')) k(kind,field)
        CROSS JOIN LATERAL jsonb_each(fw->k.field) v
        LEFT JOIN log_economy.content_release_entity e
          ON e.release_id=rid AND e.entity_kind=k.kind AND e.entity_id=v.key
        LEFT JOIN log_economy.content_release_blob b ON b.blob_sha256=e.blob_sha256
        WHERE b.payload IS DISTINCT FROM v.value
    ) THEN
        RAISE EXCEPTION 'Skill or loadout mismatch in release %', rid;
    END IF;
    RAISE NOTICE 'C382/C383 OK release % counts %', rid, counts;
END
$check$;
