\set ON_ERROR_STOP on
DO $check$
DECLARE
    v record;
BEGIN
    SELECT r.release_id, r.content_version::text AS content, r.config_version AS config,
           e.active_release::text AS catalog,
           (SELECT max(config_version) FROM remote_config_releases) AS latest,
           g.value #>> '{enemy_framework,catalog_version}' AS framework,
           (SELECT count(*) FROM log_economy.content_release_stage s WHERE s.release_id = r.release_id) AS stages
    INTO STRICT v
    FROM log_economy.content_release_active a
    JOIN log_economy.content_release r USING (release_id)
    CROSS JOIN enemy_catalog_state e
    JOIN game_config g ON g.key = 'progression';

    IF v.content IS NULL OR v.content = '0' OR v.config IS NULL OR v.stages = 0
       OR v.content IS DISTINCT FROM v.catalog OR v.content IS DISTINCT FROM v.framework
       OR v.config IS DISTINCT FROM v.latest THEN
        RAISE EXCEPTION 'Content Release V4 mismatch: %', row_to_json(v);
    END IF;
    RAISE NOTICE 'Content Release V4 OK: %', row_to_json(v);
END
$check$;
