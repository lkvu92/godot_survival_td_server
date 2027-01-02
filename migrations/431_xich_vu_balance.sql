-- C371. Publish skill/cultivation translations and Content Release V4 after commit.
DO $balance$
DECLARE
    latest remote_config_releases%ROWTYPE;
    vi_note constant text := 'Mỗi quyền gây 100% sát thương lên mục tiêu đầu tiên, 50% lên các mục tiêu sau.';
    en_note constant text := 'Each punch deals 100% damage to the first target and 50% to subsequent targets.';
    changed boolean;
BEGIN
    LOCK TABLE remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
    SELECT * INTO STRICT latest FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
    IF NOT EXISTS (SELECT 1 FROM game_skills WHERE id='hero_9_skill_1' AND jsonb_array_length(levels)=5)
       OR NOT EXISTS (SELECT 1 FROM game_hero_domain_kits WHERE hero_id='hero_9' AND tier_effects ?& ARRAY['tier_1','tier_3']) THEN
        RAISE EXCEPTION 'Missing Xich Vu skill or domain';
    END IF;

    UPDATE lang_keys k SET vi=v.vi, en=v.en, zh=v.zh, updated_at=now(), updated_by='migration_431'
    FROM (VALUES
        ('hero_9_skill_1_description', 'Xích Vũ dồn hỏa khí vào đôi quyền giáp, tung hai quyền nhanh rồi đánh bồi một trọng quyền theo cùng hướng. Mỗi quyền gây sát thương Hỏa lên kẻ địch trên đường đánh. Mỗi quyền gây 100% sát thương lên mục tiêu đầu tiên, 50% lên các mục tiêu sau.', 'Xich Vu channels fire qi into her gauntlets, delivering two fast punches followed by a heavy finishing punch along the same line. Each punch deals Fire damage to enemies in its path. Each punch deals 100% damage to the first target and 50% to subsequent targets.', '赤羽将火气灌注双拳甲，沿同一方向打出两记快拳与一记重拳。每拳造成火系伤害。 每拳对首个目标造成100%伤害，对后续目标造成50%伤害。'),
        ('hero_9_skill_1_ui_description', 'Tung hai quyền nhanh rồi đánh bồi một trọng quyền cùng hướng. Mỗi quyền gây 100% sát thương lên mục tiêu đầu tiên, 50% lên các mục tiêu sau.', 'Two quick jabs lead into a heavy punch in the same direction. Each punch deals 100% damage to the first target and 50% to subsequent targets.', '连续两记快拳后，向同一方向打出重拳。 每拳对首个目标造成100%伤害，对后续目标造成50%伤害。'),
        ('card_hero_9_skill_1_text', 'Hai quyền đầu gây {damage_pct}% sát thương Hỏa mỗi quyền.
Trọng quyền kết thúc gây {heavy_damage}% sát thương trên đường đánh. Mỗi quyền gây 100% sát thương lên mục tiêu đầu tiên, 50% lên các mục tiêu sau.', 'The first two punches each deal {damage_pct}% Fire damage.
The finishing blow deals {heavy_damage}% damage along its path. Each punch deals 100% damage to the first target and 50% to subsequent targets.', '前两拳各造成{damage_pct}%火系伤害。
最后一记重拳对沿途敌人造成{heavy_damage}%伤害。 每拳对首个目标造成100%伤害，对后续目标造成50%伤害。'),
        ('domain_sum_h9_t1', 'Mỗi 2 giây mục tiêu trong phạm vi bị kích nổ gây 38%→64% công kích hệ Hỏa, tích 1 Hỏa Ấn (2 ấn với Tướng/Boss) và thiêu đốt 15% ATK/giây trong 2 giây.', 'Every 2s enemies inside explode for 38%→64% Fire ATK, grant +1 Fire Seal (+2 vs Heroes/Bosses), and burn for 15% ATK per second for 2s.', '每2秒引爆范围内敌人造成38%→64%火系攻击伤害，叠加1层火印（命中英雄/首领为2层）并灼烧2秒，每秒造成15%攻击力伤害。'),
        ('domain_sum_h9_t3', 'Mỗi 4 giây chân trụ nện đất phóng vòng chấn lực gây 55%→90% công kích hệ Hỏa toàn lĩnh vực và làm mới thiêu đốt trong 2 giây (không cộng thêm Hỏa Ấn).', 'Every 4s stomps emit a shockwave dealing 55%→90% Fire ATK across the domain and refreshing Burn for 2s (no extra Fire Seals).', '每4秒震地释放冲击波造成55%→90%火系攻击伤害并刷新灼烧至2秒（不额外叠加火印）。')
    ) v(key,vi,en,zh)
    WHERE k.key=v.key AND k.module=CASE WHEN v.key LIKE 'domain%' THEN 'cultivation' ELSE 'skill' END
      AND (k.vi,k.en,k.zh) IS DISTINCT FROM (v.vi,v.en,v.zh);

    UPDATE game_hero_domain_kits SET tier_effects=tier_effects || jsonb_build_object(
        'tier_1', (tier_effects->'tier_1') || jsonb_build_object('burn_dps_pct',15,'burn_duration',2,'summary','Mỗi 2 giây mục tiêu trong phạm vi bị kích nổ gây 38%→64% công kích hệ Hỏa, tích 1 Hỏa Ấn (2 ấn với Tướng/Boss) và thiêu đốt 15% ATK/giây trong 2 giây.'),
        'tier_3', (tier_effects->'tier_3') || jsonb_build_object('quake_damage_pct_min',55,'quake_damage_pct_max',90,'burn_refresh_duration',2,'summary','Mỗi 4 giây chân trụ nện đất phóng vòng chấn lực gây 55%→90% công kích hệ Hỏa toàn lĩnh vực và làm mới thiêu đốt trong 2 giây (không cộng thêm Hỏa Ấn).')
    ), updated_at=now()
    WHERE hero_id='hero_9' AND NOT tier_effects @> '{"tier_1":{"burn_dps_pct":15,"burn_duration":2},"tier_3":{"quake_damage_pct_min":55,"quake_damage_pct_max":90,"burn_refresh_duration":2}}';
    changed := FOUND;
    IF changed THEN
        UPDATE game_hero_domain_config SET version=version+1, updated_at=now() WHERE id='default';
    END IF;

    UPDATE game_skills SET levels=(
        SELECT jsonb_agg(jsonb_set(l,'{stats,secondary_damage_ratio}','0.5') || jsonb_build_object(
            'description_rows', (l->'description_rows') || jsonb_build_array(en_note),
            'ui_description_rows', (l->'ui_description_rows') || jsonb_build_array(vi_note)
        ) ORDER BY n) FROM jsonb_array_elements(levels) WITH ORDINALITY a(l,n)
    ), description=description || ' ' || vi_note,
    metadata=jsonb_set(metadata,'{ui_description}',to_jsonb((metadata->>'ui_description') || ' ' || vi_note)), updated_at=now()
    WHERE id='hero_9_skill_1' AND EXISTS (
        SELECT FROM jsonb_array_elements(levels) l WHERE l#>'{stats,secondary_damage_ratio}' IS DISTINCT FROM '0.5'::jsonb
    );
    IF FOUND OR changed THEN
        INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
        VALUES(latest.config_version+1,latest.snapshot,latest.min_app_version,latest.latest_app_version,latest.store_url,'migration_431');
    END IF;
END
$balance$;
