-- Hero 5 skill text only. Preserve unrelated drafts and published keys.
WITH incoming(module,key,vi,en,zh,note,updated_by,updated_at) AS (VALUES
('skill','sk_diem_xuat_hoang_kim_chi_mang_theo_phat_q','Hoàng Kim Chỉ bắn các tia cách nhau 5°, gây sát thương, phát nổ diện rộng và đẩy lùi mục tiêu. Trọng số theo chỉ số chuẩn của Pháp Thể Song Tu: ⅓ Công, ⅓ HP, ⅓ Phòng thủ.','Golden rays spread 5° apart, explode on contact and knock enemies back. Scaling is split equally between ATK, HP and DEF.','金光间隔5°，命中爆炸并击退敌人。 攻击、生命、防御权重各占三分之一。','','migration:416',now()),
('skill','sk_hoa_than_van_truong_kim_than_thanh_tay_m','Kim Thân giải trừ bất lợi, miễn nhiễm 0,5 giây và tung quyền hệ Kim. Đếm quyền trúng từng địch trong 4 giây. Mốc 4 và 20 gây choáng, mốc 8, 12 và 16 lần lượt giảm tốc chạy, Công và Phòng thủ trong 4 giây. Trọng số theo chỉ số chuẩn của Pháp Thể Song Tu: ⅓ Công, ⅓ HP, ⅓ Phòng thủ.','Cleanse debuffs and gain immunity for 0.5s. Count Metal punches per target for 4s. Hits 4 and 20 stun. Hits 8, 12 and 16 reduce movement, ATK and DEF respectively for 4s. Scaling is split equally between ATK, HP and DEF.','净化负面状态并免疫0.5秒。金属性拳击对每个目标独立计数4秒。第4、20拳眩晕，第8、12、16拳依次降低移速、攻击、防御，持续4秒。 攻击、生命、防御权重各占三分之一。','','migration:416',now()),
('skill','sk_trieu_hoi_doa_cuu_pham_kim_lien_chin_tan','Kim Liên hút địch vào tâm, gây choáng và phát 3 sóng làm suy yếu. Mỗi sóng có 35% cơ hội choáng 0,3 giây. Mỗi quái thường bị chiêu hạ hồi 0,25% HP tối đa, tối đa 10% mỗi lần dùng. Trọng số theo chỉ số chuẩn của Pháp Thể Song Tu: ⅓ Công, ⅓ HP, ⅓ Phòng thủ.','Pull enemies in and stun them. Each of 3 weakening waves has a 35% chance to stun for 0.3s. Each creep killed heals 0.25% max HP, up to 10% per cast. Scaling is split equally between ATK, HP and DEF.','吸引并眩晕敌人，释放3道削弱波，每波有35%概率眩晕0.3秒。每击杀一只小怪回复生命上限的0.25%，每次最多10%。 攻击、生命、防御权重各占三分之一。','','migration:416',now()),
('skill','sk_van_nhu_lai_than_chuong_tu_tang_may_ep_x','Hai chưởng cách nhau 0,5 giây. Chưởng đầu làm chậm 50%. Chưởng sau lớn hơn 25%, đẩy địch khỏi tâm và gây 40% sát thương chưởng đầu. Cả hai tạo địa liệt và sóng có thể gây choáng. Trọng số theo chỉ số chuẩn của Pháp Thể Song Tu: ⅓ Công, ⅓ HP, ⅓ Phòng thủ.','Strike twice, 0.5s apart. The first palm slows by 50%. The second is 25% larger, pushes outward and deals 40% of the first palm’s damage. Both create fissures and waves that can stun. Scaling is split equally between ATK, HP and DEF.','两掌间隔0.5秒，首掌减速50%，第二掌扩大25%，向外击退并造成首掌40%的伤害。两掌均产生地裂与可眩晕的冲击波。 攻击、生命、防御权重各占三分之一。','','migration:416',now()),
('skill','uirow_hoi_chieu_giay','Hồi chiêu: {0} giây','Cooldown: {0} seconds','冷却：{0} 秒','','migration:416',now()),
('skill','card_hero_5_skill_1_name','Hoàng Kim Chỉ','Golden Finger','黄金指','','migration:416',now()),
('skill','card_hero_5_skill_1_text','{projectile_count} tia cách nhau {fan_angle}°, mỗi tia gây {damage_pct}%.
Nổ thêm {explosion_damage_pct}% trong bán kính {aoe_radius}, đẩy lùi {knockback_distance} đơn vị.','{projectile_count} rays spaced {fan_angle}° apart deal {damage_pct}% each.
Explode for {explosion_damage_pct}% within radius {aoe_radius} and push back {knockback_distance} units.','发射{projectile_count}道间隔{fan_angle}°的金光，每道造成{damage_pct}%伤害。
半径{aoe_radius}内爆炸追加{explosion_damage_pct}%伤害，击退{knockback_distance}单位。','','migration:416',now()),
('skill','card_hero_5_skill_2_name','Cửu Phẩm Kim Liên','Nine-Petal Golden Lotus','九品金莲','','migration:416',now()),
('skill','card_hero_5_skill_2_text','Hút địch, nổ {damage_pct}%. Mỗi đợt trong {wave_count} sóng có {stun_chance_pct}% cơ hội choáng {stun_duration} giây.
Mỗi quái thường bị hạ hồi {kill_heal_pct_pct}% HP tối đa, giới hạn {kill_heal_cap_pct}% mỗi lần dùng.','Pull inward and burst for {damage_pct}%. Each of {wave_count} waves has a {stun_chance_pct}% chance to stun for {stun_duration}s.
Heal {kill_heal_pct_pct}% max HP per creep killed, up to {kill_heal_cap_pct}% per cast.','吸引敌人并爆发造成{damage_pct}%伤害。{wave_count}道波每道有{stun_chance_pct}%概率眩晕{stun_duration}秒。
每击杀一只小怪回复生命上限的{kill_heal_pct_pct}%，每次最多{kill_heal_cap_pct}%。','','migration:416',now()),
('skill','card_hero_5_skill_3_name','Như Lai Thần Chưởng','Tathagata''s Palm','如来神掌','','migration:416',now()),
('skill','card_hero_5_skill_3_text','Chưởng đầu gây {damage_pct}%, làm chậm {first_slow_pct}%. Sau {second_delay} giây, chưởng thứ hai rộng hơn 25%, gây {second_multiplier_pct}% nhịp đầu và đẩy lùi.
Mỗi chưởng phát {wave_count} sóng, mỗi sóng có {wave_stun_chance_pct}% cơ hội choáng.','First palm deals {damage_pct}% and slows by {first_slow_pct}%. After {second_delay}s, a 25% larger palm deals {second_multiplier_pct}% of the first and pushes outward.
Each palm emits {wave_count} waves with a {wave_stun_chance_pct}% stun chance each.','首掌造成{damage_pct}%伤害并减速{first_slow_pct}%。{second_delay}秒后第二掌扩大25%，造成首掌{second_multiplier_pct}%的伤害并击退。
每掌释放{wave_count}道波，每波有{wave_stun_chance_pct}%概率眩晕。','','migration:416',now()),
('skill','card_hero_5_skill_4_name','Vạn Trượng Kim Thân','Ten-Thousand-Zhang Golden Body','万丈金身','','migration:416',now()),
('skill','card_hero_5_skill_4_text','Kim Thân {golden_duration} giây, tung {punch_count} quyền hệ Kim, mỗi quyền gây {damage_pct}%.
Trong 4 giây, quyền 4/20 gây choáng, quyền 8/12/16 giảm tốc chạy/Công/Phòng thủ.','Transform for {golden_duration}s and launch {punch_count} Metal punches at {damage_pct}% each.
Within 4s, hits 4/20 stun and hits 8/12/16 reduce movement/ATK/DEF.','金身持续{golden_duration}秒，打出{punch_count}记金属性拳击，每拳造成{damage_pct}%伤害。
4秒内第4、20拳眩晕，第8、12、16拳降低移速、攻击、防御。','','migration:416',now()),
('skill','uirow_hero5_1','Chưởng đầu gây {0}% sức mạnh kỹ năng trong bán kính {1}, làm chậm {2}% trong {3},{4} giây.','The first palm deals {0}% Skill Power within radius {1} and slows by {2}% for {3}.{4}s.','首掌在半径{1}内造成{0}%技能强度的伤害，减速{2}%，持续{3}.{4}秒。','','migration:416',now()),
('skill','uirow_hero5_2','Giảm {0}% Công trong {1} giây. Mỗi sóng có {2}% cơ hội choáng {3},{4} giây.','Reduces ATK by {0}% for {1}s. Each wave has a {2}% chance to stun for {3}.{4}s.','攻击降低{0}%，持续{1}秒。每波有{2}%概率眩晕{3}.{4}秒。','','migration:416',now()),
('skill','uirow_hero5_3','Hút địch trong bán kính {0}, nổ {1}% sức mạnh kỹ năng trong bán kính {2}, choáng {3} giây.','Pull enemies within radius {0} inward. The bloom deals {1}% Skill Power within radius {2} and stuns for {3}s.','吸引半径{0}内的敌人，在半径{2}内造成{1}%技能强度的伤害并眩晕{3}秒。','','migration:416',now()),
('skill','uirow_hero5_4','Kim Thân {0} giây, giải trừ bất lợi, miễn nhiễm {1},{2} giây và đẩy lùi {3} đơn vị.','Transform for {0}s, cleanse debuffs, gain immunity for {1}.{2}s and push enemies back {3} units.','金身持续{0}秒，净化负面状态，免疫{1}.{2}秒并击退敌人{3}单位。','','migration:416',now()),
('skill','uirow_hero5_5','Mỗi quái thường bị chiêu hạ hồi {0},{1}% HP tối đa, tối đa {2}% mỗi lần dùng.','Each creep killed by this skill restores {0}.{1}% max HP, up to {2}% per cast.','每击杀一只小怪回复生命上限的{0}.{1}%，每次施放最多回复{2}%。','','migration:416',now()),
('skill','uirow_hero5_6','Mỗi sóng của cả hai nhịp có {0}% cơ hội choáng {1} giây.','Each wave from either palm has a {0}% chance to stun for {1}s.','两掌的每道冲击波均有{0}%概率眩晕{1}秒。','','migration:416',now()),
('skill','uirow_hero5_7','Nổ thêm {0}% sức mạnh kỹ năng trong bán kính {1}, đẩy lùi {2} đơn vị.','The explosion deals an extra {0}% Skill Power within radius {1}. Knockback distance is {2} units.','爆炸在半径{1}内额外造成{0}%技能强度的伤害，击退距离为{2}单位。','','migration:416',now()),
('skill','uirow_hero5_8','Quyền thứ {0} giảm {1}% tốc chạy, thứ {2} giảm {3}% Công, thứ {4} giảm {5}% Phòng thủ. Mỗi hiệu ứng kéo dài {6} giây.','Hit {0} reduces movement speed by {1}%, hit {2} reduces ATK by {3}%, and hit {4} reduces DEF by {5}%. Each lasts {6}s.','第{0}拳降低{1}%移速，第{2}拳降低{3}%攻击，第{4}拳降低{5}%防御，各持续{6}秒。','','migration:416',now()),
('skill','uirow_hero5_9','Sau {0},{1} giây, chưởng thứ hai tăng {2}% kích thước và bán kính, đẩy lùi {3} đơn vị. Chưởng, sóng và địa liệt gây {4}% sát thương nhịp đầu.','After {0}.{1}s, the second palm gains {2}% size and radius and pushes enemies back {3} units. Its impact, waves and fissure deal {4}% of the first palm’s damage.','{0}.{1}秒后第二掌落下，大小与半径增加{2}%，向外击退{3}单位。掌击、冲击波和地裂伤害均为首掌的{4}%。','','migration:416',now()),
('skill','uirow_hero5_10','Tung {0} quyền hệ Kim trong tầm {1}, mỗi quyền gây {2}% sức mạnh kỹ năng. Trúng lại cùng mục tiêu trong lần dùng này còn {3}% sát thương.','Launch {0} Metal punches within range {1}, each dealing {2}% Skill Power. Repeat hits on the same enemy deal {3}% damage per cast.','在{1}范围内打出{0}记金属性拳击，每拳造成{2}%技能强度的伤害。单次施放内重复命中同一目标时伤害降至{3}%。','','migration:416',now()),
('skill','uirow_hero5_11','{0} sóng bán kính {1}, mỗi sóng gây {2}% sức mạnh kỹ năng và {3}% HP tối đa của địch. Phần sát thương theo HP lên boss tối đa {4}% sức mạnh kỹ năng mỗi sóng.','Each of {0} waves (radius {1}) deals {2}% Skill Power plus {3}% of enemy max HP. Against bosses, the HP portion is capped at {4}% Skill Power per wave.','释放{0}道半径{1}的波，每波造成{2}%技能强度加目标生命上限{3}%的伤害。对首领每波的生命值伤害部分上限为技能强度的{4}%。','','migration:416',now()),
('skill','uirow_hero5_12','{0} tia cách nhau {1}°, mỗi tia gây {2}% sức mạnh kỹ năng.','Fire {0} rays spaced {1}° apart, each dealing {2}% Skill Power.','发射{0}道间隔{1}°的金光，每道造成{2}%技能强度的伤害。','','migration:416',now()),
('skill','uirow_hero5_13','Đếm riêng trên từng địch trong {0} giây từ lần trúng đầu. Quyền thứ {1} và {2} gây choáng lần lượt {3},{4} và {5},{6} giây.','Count hits per enemy for {0}s from the first hit. Hits {1} and {2} stun for {3}.{4}s and {5}.{6}s respectively.','首拳命中后对每个敌人独立计数{0}秒。第{1}拳眩晕{3}.{4}秒，第{2}拳眩晕{5}.{6}秒。','','migration:416',now()),
('skill','uirow_hero5_14','Địa liệt gây {0}% HP tối đa của địch trong {1} giây. Mỗi chưởng phát {2} sóng, mỗi sóng nhịp đầu gây {3}% sức mạnh kỹ năng trong bán kính {4}.','The fissure deals {0}% of enemy max HP over {1}s. Each palm emits {2} waves. Each first-palm wave deals {3}% Skill Power within radius {4}.','地裂在{1}秒内造成目标生命上限{0}%的伤害。每掌释放{2}道冲击波，首掌每波在半径{4}内造成{3}%技能强度的伤害。','','migration:416',now())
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
SET payload=b.payload || p.delta, version=greatest(22,b.version+1),published_at=now()
FROM patches p WHERE b.module='skill' AND b.locale=p.locale
AND (b.version<22 OR NOT b.payload @> p.delta)
RETURNING b.*
)
UPDATE public.lang_module_versions v SET version=p.version,published_at=p.published_at,
content_hash=(SELECT encode(sha256(convert_to('{' || string_agg(to_json(key)::text || ':' || value::text, ',' ORDER BY key COLLATE "C") || '}', 'UTF8')), 'hex') FROM jsonb_each(p.payload))
FROM published p WHERE v.locale=p.locale AND v.module=p.module;
