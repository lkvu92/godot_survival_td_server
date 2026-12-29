-- Fixed 15-second Hero 3 recall, including empty cycles.
WITH incoming(module,key,vi,en,zh,note,updated_by,updated_at) AS (VALUES
('skill','sk_kiem_y_s1_s2_s3_gam_tan_anh_kiem_khap_ch','S1/S2/S3 găm Tàn Ảnh Kiếm không giới hạn. Cứ 15 giây, thu toàn bộ kiếm và nhận khiên trong 4 giây. Kể cả khi không có kiếm, khiên nền bằng 2–3% HP tối đa. Mỗi kiếm cộng 0,1% HP tối đa, trần khiên 5–7% tùy cấp. Thu được kiếm còn tăng 6% né và 8–20% tốc chạy trong 4 giây. Trọng số của Cường Thủ gồm 70% Phòng thủ, 20% Công và 10% HP.','S1/S2/S3 embed unlimited Phantom Blades. Every 15s, recall all blades and gain a 4s shield worth 2–3% of max HP even with no blades. Each blade adds 0.1% of max HP, up to a total of 5–7% by rank. Recalling at least one blade also grants 6% dodge and 8–20% movement speed for 4s. Scaling uses 70% DEF, 20% ATK and 10% HP.','S1/S2/S3留下的残影剑数量不限。每15秒收回全部残影剑并获得持续4秒的护盾。即使无剑也能获得生命上限2–3%的基础护盾。每把剑额外提供生命上限0.1%的护盾，护盾总上限随等级为5–7%。收回至少一把剑时，闪避提高6%，移速提高8–20%，持续4秒。属性权重为70%防御、20%攻击、10%生命。','','migration:420',now()),
('skill','card_hero_3_skill_4_text','Né +{dodge_pct}%, giảm {skill_2_cooldown_reduction_pct}% hồi S2. Mỗi {recall_interval} giây thu mọi kiếm, mỗi kiếm gây {recall_damage_pct}%.
Khiên 4 giây kể cả khi không có kiếm. Nền {min_shield_pct_pct}% HP + 0,1% mỗi kiếm, tối đa {max_shield_pct_pct}%.','Dodge +{dodge_pct}%, S2 cooldown −{skill_2_cooldown_reduction_pct}%. Recall all blades every {recall_interval}s at {recall_damage_pct}% each.
4s shield even at zero blades: {min_shield_pct_pct}% max HP + 0.1% per blade, up to {max_shield_pct_pct}%.','闪避+{dodge_pct}%，S2冷却减少{skill_2_cooldown_reduction_pct}%。每{recall_interval}秒收回全部剑，每把造成{recall_damage_pct}%伤害。
无剑也有4秒护盾，基础为生命上限的{min_shield_pct_pct}%，每剑+0.1%，上限{max_shield_pct_pct}%。','','migration:420',now())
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
SET payload=b.payload || p.delta, version=greatest(26,b.version+1),published_at=now()
FROM patches p WHERE b.module='skill' AND b.locale=p.locale
AND (b.version<26 OR NOT b.payload @> p.delta)
RETURNING b.*
)
UPDATE public.lang_module_versions v SET version=p.version,published_at=p.published_at,
content_hash=(SELECT encode(sha256(convert_to('{' || string_agg(to_json(key)::text || ':' || value::text, ',' ORDER BY key COLLATE "C") || '}', 'UTF8')), 'hex') FROM jsonb_each(p.payload))
FROM published p WHERE v.locale=p.locale AND v.module=p.module;

WITH authored(body,levels) AS (VALUES ('S1/S2/S3 găm Tàn Ảnh Kiếm không giới hạn. Cứ 15 giây, thu toàn bộ kiếm và nhận khiên trong 4 giây. Kể cả khi không có kiếm, khiên nền bằng 2–3% HP tối đa. Mỗi kiếm cộng 0,1% HP tối đa, trần khiên 5–7% tùy cấp. Thu được kiếm còn tăng 6% né và 8–20% tốc chạy trong 4 giây. Trọng số của Cường Thủ gồm 70% Phòng thủ, 20% Công và 10% HP.','[{"level": 1, "stats": {"cooldown": 15, "dodge_pct": 8, "vfx_scale": 0.24, "recall_speed": 920, "recall_radius": 36, "max_shield_pct": 0.05, "recall_interval": 15, "recall_vfx_scale": 0.36, "recall_damage_pct": 19.5888, "recall_dodge_bonus": 0.06, "recall_buff_duration": 4, "repeat_hit_threshold": 3, "recall_move_speed_pct": 8, "repeat_hit_multiplier": 0.45, "skill_3_crit_damage_bonus": 0.1, "skill_2_cooldown_reduction": 0.15, "min_shield_pct": 0.02, "shield_pct_per_blade": 0.001}, "passive_effects": [{"stat": "dodge_rate", "type": "stat_flat", "value": 0.08}], "description_rows": ["Base Dodge +8% | S2 CD -15% | S3 Crit DMG +10%", "S1/S2/S3 embed unlimited Phantom Blades. Recall all every 15s.", "Recalled blades pierce back for 19.5888% skill power each (0.45x from 3rd hit/target)", "4s shield even with no blades: 2% max HP + 0.1% per blade, capped at 5%. With blades, gain +6% dodge and +8% move speed for 4s."], "ui_description_rows": ["Tăng +8% Né Tránh nền, giảm 15% hồi chiêu Kiếm Ấn và +10% sát thương chí mạng Vạn Kiếm", "S1/S2/S3 găm kiếm không giới hạn. Mỗi 15 giây thu toàn bộ, mỗi kiếm gây 19.5888% sức mạnh kỹ năng.", "Khiên 4 giây kể cả khi không có kiếm. Khiên nền 2% HP tối đa, mỗi kiếm cộng 0,1%, trần 5%. Có kiếm thì tăng 6% né và 8% tốc chạy trong 4 giây."]}, {"level": 2, "stats": {"cooldown": 15, "dodge_pct": 12, "vfx_scale": 0.24, "recall_speed": 920, "recall_radius": 36, "max_shield_pct": 0.055, "recall_interval": 15, "recall_vfx_scale": 0.36, "recall_damage_pct": 22.3872, "recall_dodge_bonus": 0.06, "recall_buff_duration": 4, "repeat_hit_threshold": 3, "recall_move_speed_pct": 11, "repeat_hit_multiplier": 0.45, "skill_3_crit_damage_bonus": 0.15, "skill_2_cooldown_reduction": 0.2, "min_shield_pct": 0.0225, "shield_pct_per_blade": 0.001}, "passive_effects": [{"stat": "dodge_rate", "type": "stat_flat", "value": 0.04}], "description_rows": ["Base Dodge +12% | S2 CD -20% | S3 Crit DMG +15%", "S1/S2/S3 embed unlimited Phantom Blades. Recall all every 15s.", "Recalled blades pierce back for 22.3872% skill power each (0.45x from 3rd hit/target)", "4s shield even with no blades: 2.25% max HP + 0.1% per blade, capped at 5.5%. With blades, gain +6% dodge and +11% move speed for 4s."], "ui_description_rows": ["Tăng +12% Né Tránh nền, giảm 20% hồi chiêu Kiếm Ấn và +15% sát thương chí mạng Vạn Kiếm", "S1/S2/S3 găm kiếm không giới hạn. Mỗi 15 giây thu toàn bộ, mỗi kiếm gây 22.3872% sức mạnh kỹ năng.", "Khiên 4 giây kể cả khi không có kiếm. Khiên nền 2.25% HP tối đa, mỗi kiếm cộng 0,1%, trần 5.5%. Có kiếm thì tăng 6% né và 11% tốc chạy trong 4 giây."]}, {"level": 3, "stats": {"cooldown": 15, "dodge_pct": 16, "vfx_scale": 0.24, "recall_speed": 920, "recall_radius": 36, "max_shield_pct": 0.06, "recall_interval": 15, "recall_vfx_scale": 0.36, "recall_damage_pct": 25.1856, "recall_dodge_bonus": 0.06, "recall_buff_duration": 4, "repeat_hit_threshold": 3, "recall_move_speed_pct": 14, "repeat_hit_multiplier": 0.45, "skill_3_crit_damage_bonus": 0.2, "skill_2_cooldown_reduction": 0.25, "min_shield_pct": 0.025, "shield_pct_per_blade": 0.001}, "passive_effects": [{"stat": "dodge_rate", "type": "stat_flat", "value": 0.04}], "description_rows": ["Base Dodge +16% | S2 CD -25% | S3 Crit DMG +20%", "S1/S2/S3 embed unlimited Phantom Blades. Recall all every 15s.", "Recalled blades pierce back for 25.1856% skill power each (0.45x from 3rd hit/target)", "4s shield even with no blades: 2.5% max HP + 0.1% per blade, capped at 6%. With blades, gain +6% dodge and +14% move speed for 4s."], "ui_description_rows": ["Tăng +16% Né Tránh nền, giảm 25% hồi chiêu Kiếm Ấn và +20% sát thương chí mạng Vạn Kiếm", "S1/S2/S3 găm kiếm không giới hạn. Mỗi 15 giây thu toàn bộ, mỗi kiếm gây 25.1856% sức mạnh kỹ năng.", "Khiên 4 giây kể cả khi không có kiếm. Khiên nền 2.5% HP tối đa, mỗi kiếm cộng 0,1%, trần 6%. Có kiếm thì tăng 6% né và 14% tốc chạy trong 4 giây."]}, {"level": 4, "stats": {"cooldown": 15, "dodge_pct": 20, "vfx_scale": 0.24, "recall_speed": 920, "recall_radius": 36, "max_shield_pct": 0.065, "recall_interval": 15, "recall_vfx_scale": 0.36, "recall_damage_pct": 29.3832, "recall_dodge_bonus": 0.06, "recall_buff_duration": 4, "repeat_hit_threshold": 3, "recall_move_speed_pct": 17, "repeat_hit_multiplier": 0.45, "skill_3_crit_damage_bonus": 0.25, "skill_2_cooldown_reduction": 0.3, "min_shield_pct": 0.0275, "shield_pct_per_blade": 0.001}, "passive_effects": [{"stat": "dodge_rate", "type": "stat_flat", "value": 0.04}], "description_rows": ["Base Dodge +20% | S2 CD -30% | S3 Crit DMG +25%", "S1/S2/S3 embed unlimited Phantom Blades. Recall all every 15s.", "Recalled blades pierce back for 29.3832% skill power each (0.45x from 3rd hit/target)", "4s shield even with no blades: 2.75% max HP + 0.1% per blade, capped at 6.5%. With blades, gain +6% dodge and +17% move speed for 4s."], "ui_description_rows": ["Tăng +20% Né Tránh nền, giảm 30% hồi chiêu Kiếm Ấn và +25% sát thương chí mạng Vạn Kiếm", "S1/S2/S3 găm kiếm không giới hạn. Mỗi 15 giây thu toàn bộ, mỗi kiếm gây 29.3832% sức mạnh kỹ năng.", "Khiên 4 giây kể cả khi không có kiếm. Khiên nền 2.75% HP tối đa, mỗi kiếm cộng 0,1%, trần 6.5%. Có kiếm thì tăng 6% né và 17% tốc chạy trong 4 giây."]}, {"level": 5, "stats": {"cooldown": 15, "dodge_pct": 24, "vfx_scale": 0.24, "recall_speed": 920, "recall_radius": 36, "max_shield_pct": 0.07, "recall_interval": 15, "recall_vfx_scale": 0.36, "recall_damage_pct": 33.5808, "recall_dodge_bonus": 0.06, "recall_buff_duration": 4, "repeat_hit_threshold": 3, "recall_move_speed_pct": 20, "repeat_hit_multiplier": 0.45, "skill_3_crit_damage_bonus": 0.3, "skill_2_cooldown_reduction": 0.35, "min_shield_pct": 0.03, "shield_pct_per_blade": 0.001}, "passive_effects": [{"stat": "dodge_rate", "type": "stat_flat", "value": 0.04}], "description_rows": ["Base Dodge +24% | S2 CD -35% | S3 Crit DMG +30%", "S1/S2/S3 embed unlimited Phantom Blades. Recall all every 15s.", "Recalled blades pierce back for 33.5808% skill power each (0.45x from 3rd hit/target)", "4s shield even with no blades: 3% max HP + 0.1% per blade, capped at 7%. With blades, gain +6% dodge and +20% move speed for 4s."], "ui_description_rows": ["Tăng +24% Né Tránh nền, giảm 35% hồi chiêu Kiếm Ấn và +30% sát thương chí mạng Vạn Kiếm", "S1/S2/S3 găm kiếm không giới hạn. Mỗi 15 giây thu toàn bộ, mỗi kiếm gây 33.5808% sức mạnh kỹ năng.", "Khiên 4 giây kể cả khi không có kiếm. Khiên nền 3% HP tối đa, mỗi kiếm cộng 0,1%, trần 7%. Có kiếm thì tăng 6% né và 20% tốc chạy trong 4 giây."]}]'::jsonb))
UPDATE public.game_skills g SET description=a.body, levels=a.levels,
    metadata=jsonb_set(g.metadata,'{ui_description}',to_jsonb(a.body)), updated_at=now()
FROM authored a WHERE g.id='hero_3_skill_4'
    AND (g.description,g.metadata->>'ui_description',g.levels) IS DISTINCT FROM (a.body,a.body,a.levels);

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
