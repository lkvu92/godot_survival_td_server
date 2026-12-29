-- Follow 418 with the rank ranges in the tooltip and the combat release.
WITH incoming(module,key,vi,en,zh,note,updated_by,updated_at) AS (VALUES
('skill','sk_kiem_y_s1_s2_s3_gam_tan_anh_kiem_khap_ch','S1/S2/S3 găm Tàn Ảnh Kiếm không giới hạn. Cứ 10 giây, thu toàn bộ kiếm và nhận khiên trong 4 giây. Kể cả khi không có kiếm, khiên nền bằng 2–3% HP tối đa. Mỗi kiếm cộng 0,1% HP tối đa, trần khiên 5–7% tùy cấp. Thu được kiếm còn tăng 6% né và 8–20% tốc chạy trong 4 giây. Trọng số của Cường Thủ gồm 70% Phòng thủ, 20% Công và 10% HP.','S1/S2/S3 embed unlimited Phantom Blades. Every 10s, recall all blades and gain a 4s shield worth 2–3% of max HP even with no blades. Each blade adds 0.1% of max HP, up to a total of 5–7% by rank. Recalling at least one blade also grants 6% dodge and 8–20% movement speed for 4s. Scaling uses 70% DEF, 20% ATK and 10% HP.','S1/S2/S3留下的残影剑数量不限。每10秒收回全部残影剑并获得持续4秒的护盾。即使无剑也能获得生命上限2–3%的基础护盾。每把剑额外提供生命上限0.1%的护盾，护盾总上限随等级为5–7%。收回至少一把剑时，闪避提高6%，移速提高8–20%，持续4秒。属性权重为70%防御、20%攻击、10%生命。','','migration:419', now())
), changed AS (
INSERT INTO public.lang_keys AS t (module,key,vi,en,zh,note,updated_by,updated_at) SELECT * FROM incoming WHERE true
ON CONFLICT (module,key) DO UPDATE SET vi=excluded.vi,en=excluded.en,zh=excluded.zh,updated_by=excluded.updated_by,updated_at=now()
WHERE (t.vi,t.en,t.zh) IS DISTINCT FROM (excluded.vi,excluded.en,excluded.zh)
RETURNING key
), patches AS (
SELECT l.locale,jsonb_object_agg(i.key,to_jsonb(i)->>l.locale) AS delta
FROM incoming i CROSS JOIN (VALUES ('vi'),('en'),('zh')) l(locale) GROUP BY l.locale
), published AS (
UPDATE public.lang_published_bundles b
SET payload=b.payload || p.delta, version=greatest(25,b.version+1),published_at=now()
FROM patches p WHERE b.module='skill' AND b.locale=p.locale
AND (b.version<25 OR NOT b.payload @> p.delta)
RETURNING b.*
)
UPDATE public.lang_module_versions v SET version=p.version,published_at=p.published_at,
content_hash=(SELECT encode(sha256(convert_to('{' || string_agg(to_json(key)::text || ':' || value::text, ',' ORDER BY key COLLATE "C") || '}', 'UTF8')), 'hex') FROM jsonb_each(p.payload))
FROM published p WHERE v.locale=p.locale AND v.module=p.module;

WITH authored(body) AS (VALUES ('S1/S2/S3 găm Tàn Ảnh Kiếm không giới hạn. Cứ 10 giây, thu toàn bộ kiếm và nhận khiên trong 4 giây. Kể cả khi không có kiếm, khiên nền bằng 2–3% HP tối đa. Mỗi kiếm cộng 0,1% HP tối đa, trần khiên 5–7% tùy cấp. Thu được kiếm còn tăng 6% né và 8–20% tốc chạy trong 4 giây. Trọng số của Cường Thủ gồm 70% Phòng thủ, 20% Công và 10% HP.'))
UPDATE public.game_skills g SET description=a.body,
    metadata=jsonb_set(g.metadata,'{ui_description}',to_jsonb(a.body)), updated_at=now()
FROM authored a WHERE g.id='hero_3_skill_4'
    AND (g.description,g.metadata->>'ui_description') IS DISTINCT FROM (a.body,a.body);

-- Rebuild the active V4 manifest from its own snapshot. Only S4 levels change.
DO $recall$
DECLARE
    previous_id text;
    next_id text;
    skill_levels jsonb;
BEGIN
    SELECT release_id INTO previous_id FROM log_economy.content_release_active WHERE id = 1 FOR UPDATE;
    IF previous_id IS NULL THEN RETURN; END IF;
    SELECT levels INTO STRICT skill_levels FROM public.game_skills WHERE id = 'hero_3_skill_4';
    IF NOT EXISTS (
        SELECT 1 FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b USING (entity_kind, blob_sha256)
        WHERE e.release_id = previous_id AND e.entity_kind = 'hero_skill'
          AND e.entity_id = 'hero_3_skill_4' AND b.payload->'levels' IS DISTINCT FROM skill_levels
    ) THEN RETURN; END IF;

    SELECT log_economy.commit_content_release(
        jsonb_build_object(
            'content_version', r.content_version, 'config_version', r.config_version,
            'combat_rules', cr.payload, 'combat_leveling', cl.payload,
            'talisman_rules', tr.payload, 'than_luan', tl.payload,
            'stamina_rules', r.stamina_rules_json, 'sweep_rules', r.sweep_rules_json
        ),
        (SELECT jsonb_agg(jsonb_build_object(
            'kind', e.entity_kind, 'id', e.entity_id,
            'payload', CASE WHEN e.entity_kind = 'hero_skill' AND e.entity_id = 'hero_3_skill_4'
                THEN jsonb_set(b.payload, '{levels}', skill_levels) ELSE b.payload END
        )) FROM log_economy.content_release_entity e
        JOIN log_economy.content_release_blob b USING (entity_kind, blob_sha256)
        WHERE e.release_id = previous_id),
        (SELECT jsonb_agg(to_jsonb(st)) FROM log_economy.content_release_stage st WHERE st.release_id = previous_id),
        rm.roadmap
    ) INTO STRICT next_id
    FROM log_economy.content_release r
    JOIN log_economy.roadmap_catalog rm USING (roadmap_sha256)
    JOIN log_economy.content_release_blob cr ON cr.blob_sha256 = r.combat_rules_sha256
    JOIN log_economy.content_release_blob cl ON cl.blob_sha256 = r.combat_leveling_sha256
    JOIN log_economy.content_release_blob tr ON tr.blob_sha256 = r.talisman_rules_sha256
    JOIN log_economy.content_release_blob tl ON tl.blob_sha256 = r.than_luan_sha256
    WHERE r.release_id = previous_id;
    IF EXISTS (
        SELECT stage_id, difficulty_id, stage_sha256 FROM log_economy.content_release_stage WHERE release_id = previous_id
        EXCEPT SELECT stage_id, difficulty_id, stage_sha256 FROM log_economy.content_release_stage WHERE release_id = next_id
    ) OR EXISTS (
        SELECT entity_kind, entity_id, blob_sha256 FROM log_economy.content_release_entity
        WHERE release_id = previous_id AND (entity_kind, entity_id) <> ('hero_skill', 'hero_3_skill_4')
        EXCEPT SELECT entity_kind, entity_id, blob_sha256 FROM log_economy.content_release_entity WHERE release_id = next_id
    ) THEN RAISE EXCEPTION 'Unexpected changes outside hero_3_skill_4'; END IF;
END $recall$;
