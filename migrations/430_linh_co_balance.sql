-- C373. After commit publish admin_lang_publish (skill) and
-- admin_publish_content_release, then run tools/check_content_release.sql.
DO $balance$
DECLARE
    skill record;
    revised jsonb;
    changed boolean := false;
    latest remote_config_releases%ROWTYPE;
BEGIN
    LOCK TABLE remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
    SELECT * INTO STRICT latest FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
    IF (SELECT count(*) FROM game_skills WHERE id IN ('hero_7_skill_3','hero_7_skill_4')) <> 2 THEN
        RAISE EXCEPTION 'Missing Linh Co skills';
    END IF;
    FOR skill IN SELECT * FROM game_skills WHERE id IN ('hero_7_skill_3','hero_7_skill_4') FOR UPDATE LOOP
        IF jsonb_array_length(skill.levels) IS DISTINCT FROM 5 THEN
            RAISE EXCEPTION 'Unexpected levels for %', skill.id;
        END IF;
        SELECT jsonb_agg(CASE WHEN skill.id = 'hero_7_skill_3' THEN
            jsonb_set(replace(regexp_replace(l::text, 'CD [0-9.]+s', 'CD 15s', 'g'), '40%', '30%')::jsonb,
                '{stats}', (l->'stats') || '{"cooldown":15,"repair_ratio":0.3,"resonance_heal":0.1}'::jsonb)
        ELSE
            jsonb_set(jsonb_set(regexp_replace(regexp_replace(l::text, 'CD [0-9.]+s', 'CD 16s', 'g'),
                'large knockback [0-9]+px', 'large knockback 150px', 'g')::jsonb,
                '{stats}', (l->'stats') || '{"cooldown":16,"knockback_distance":150,"quake_stun":0.8}'::jsonb),
                '{effects}', (SELECT jsonb_agg(CASE WHEN e->>'id'='knockback'
                    THEN jsonb_set(e,'{distance}','150') ELSE e END ORDER BY idx)
                    FROM jsonb_array_elements(l->'effects') WITH ORDINALITY effects(e,idx)))
        END ORDER BY n) INTO revised FROM jsonb_array_elements(skill.levels) WITH ORDINALITY levels(l,n);
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(revised) r WHERE r->'stats' IS NULL) THEN
            RAISE EXCEPTION 'Invalid skill level %', skill.id;
        END IF;
        IF revised IS DISTINCT FROM skill.levels THEN
            UPDATE game_skills SET levels=revised, updated_at=now(),
                description=CASE WHEN id='hero_7_skill_3' THEN replace(description,'40%','30%') ELSE description END,
                metadata=CASE WHEN id='hero_7_skill_3' THEN replace(metadata::text,'40%','30%')::jsonb ELSE metadata END
            WHERE id=skill.id;
            changed := true;
        END IF;
    END LOOP;
    UPDATE lang_keys SET vi=replace(vi,'40%','30%'), en=replace(en,'40%','30%'), zh=replace(zh,'40%','30%'),
        updated_at=now(), updated_by='migration_430'
    WHERE module='skill' AND key IN ('hero_7_skill_3_description','hero_7_skill_3_ui_description')
        AND position('40%' in concat(vi,en,zh))>0;
    IF changed THEN
        INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
        VALUES(latest.config_version+1,latest.snapshot,latest.min_app_version,latest.latest_app_version,latest.store_url,'migration_430');
    END IF;
END
$balance$;
