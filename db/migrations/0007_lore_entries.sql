-- 0007_lore_entries.sql
-- Lore catalog table + initial i18n seed for module 'lore' (C367).
-- Note: `format` stores ONLY UI display parameters (text_color, tag_color, outline_color,
-- font_size, tag_font_size, font_weight). Content stays strictly in `lang_keys` (module='lore').

CREATE TABLE IF NOT EXISTS public.lore_entries (
    id text PRIMARY KEY CHECK (id ~ '^lore_[a-z0-9_]{1,60}$'),
    type text NOT NULL CHECK (type IN (
        'general', 'login', 'campaign',
        'arc_1', 'arc_2', 'arc_3', 'arc_4', 'arc_5',
        'arc_6', 'arc_7', 'arc_8', 'arc_9', 'arc_10',
        'tribulation', 'tower', 'ruins', 'thien_dao'
    )),
    format jsonb NOT NULL DEFAULT '{}'::jsonb,
    weight integer NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
    enabled boolean NOT NULL DEFAULT true,
    sort_order integer NOT NULL DEFAULT 0,
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lore_entries_type_enabled
    ON public.lore_entries (type, enabled);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.lore_entries TO ttl_game_runtime;
    END IF;
END $$;

-- Initial lore_entries seed
INSERT INTO public.lore_entries (id, type, format, weight, enabled, sort_order, updated_at)
VALUES
    ('lore_general_01', 'general', '{}'::jsonb, 2, true, 10, NOW()),
    ('lore_general_02', 'general', '{}'::jsonb, 1, true, 20, NOW()),
    ('lore_general_03', 'general', '{}'::jsonb, 2, true, 30, NOW()),
    ('lore_general_04', 'general', '{}'::jsonb, 1, true, 40, NOW()),
    ('lore_general_05', 'general', '{}'::jsonb, 1, true, 50, NOW()),
    ('lore_general_06', 'general', '{}'::jsonb, 1, true, 60, NOW()),
    ('lore_general_07', 'general', '{}'::jsonb, 1, true, 70, NOW()),
    ('lore_general_08', 'general', '{}'::jsonb, 1, true, 80, NOW()),
    ('lore_general_09', 'general', '{}'::jsonb, 1, true, 90, NOW()),
    ('lore_general_10', 'general', '{}'::jsonb, 1, true, 100, NOW()),
    ('lore_general_11', 'general', '{}'::jsonb, 1, true, 110, NOW()),
    ('lore_general_12', 'general', '{}'::jsonb, 1, true, 120, NOW()),
    ('lore_login_01', 'login', '{"tag_color": "#E8D9A0", "font_size": 20}'::jsonb, 2, true, 210, NOW()),
    ('lore_login_02', 'login', '{"tag_color": "#E8D9A0", "font_size": 20}'::jsonb, 1, true, 220, NOW()),
    ('lore_login_03', 'login', '{"tag_color": "#E8D9A0", "font_size": 20}'::jsonb, 1, true, 230, NOW()),
    ('lore_login_04', 'login', '{"tag_color": "#E8D9A0", "font_size": 20}'::jsonb, 1, true, 240, NOW()),
    ('lore_login_05', 'login', '{"tag_color": "#E8D9A0", "font_size": 20}'::jsonb, 1, true, 250, NOW()),
    ('lore_campaign_01', 'campaign', '{"tag_color": "#E8D9A0"}'::jsonb, 2, true, 310, NOW()),
    ('lore_campaign_02', 'campaign', '{"tag_color": "#E8D9A0"}'::jsonb, 1, true, 320, NOW()),
    ('lore_campaign_03', 'campaign', '{"tag_color": "#E8D9A0"}'::jsonb, 1, true, 330, NOW()),
    ('lore_campaign_04', 'campaign', '{"tag_color": "#E8D9A0"}'::jsonb, 1, true, 340, NOW()),
    ('lore_campaign_05', 'campaign', '{"tag_color": "#E8D9A0"}'::jsonb, 1, true, 350, NOW()),
    ('lore_tribulation_01', 'tribulation', '{"tag_color": "#FFD97D", "outline_color": "#0C0A1E", "font_weight": "medium"}'::jsonb, 2, true, 410, NOW()),
    ('lore_tribulation_02', 'tribulation', '{"tag_color": "#FFD97D", "outline_color": "#0C0A1E", "font_weight": "medium"}'::jsonb, 1, true, 420, NOW()),
    ('lore_tribulation_03', 'tribulation', '{"tag_color": "#FFD97D", "outline_color": "#0C0A1E", "font_weight": "medium"}'::jsonb, 1, true, 430, NOW()),
    ('lore_tribulation_04', 'tribulation', '{"tag_color": "#FFD97D", "outline_color": "#0C0A1E", "font_weight": "medium"}'::jsonb, 1, true, 440, NOW()),
    ('lore_tribulation_05', 'tribulation', '{"tag_color": "#FFD97D", "outline_color": "#0C0A1E", "font_weight": "medium"}'::jsonb, 1, true, 450, NOW()),
    ('lore_tower_01', 'tower', '{"tag_color": "#E8D9A0", "font_weight": "medium"}'::jsonb, 2, true, 510, NOW()),
    ('lore_tower_02', 'tower', '{"tag_color": "#E8D9A0", "font_weight": "medium"}'::jsonb, 1, true, 520, NOW()),
    ('lore_tower_03', 'tower', '{"tag_color": "#E8D9A0", "font_weight": "medium"}'::jsonb, 1, true, 530, NOW()),
    ('lore_tower_04', 'tower', '{"tag_color": "#E8D9A0", "font_weight": "medium"}'::jsonb, 1, true, 540, NOW()),
    ('lore_ruins_01', 'ruins', '{"tag_color": "#9DE8D6", "text_color": "#ECFBF7"}'::jsonb, 2, true, 610, NOW()),
    ('lore_ruins_02', 'ruins', '{"tag_color": "#9DE8D6", "text_color": "#ECFBF7"}'::jsonb, 1, true, 620, NOW()),
    ('lore_ruins_03', 'ruins', '{"tag_color": "#9DE8D6", "text_color": "#ECFBF7"}'::jsonb, 1, true, 630, NOW()),
    ('lore_ruins_04', 'ruins', '{"tag_color": "#9DE8D6", "text_color": "#ECFBF7"}'::jsonb, 1, true, 640, NOW()),
    ('lore_thien_dao_01', 'thien_dao', '{"tag_color": "#F6D47E", "font_weight": "medium"}'::jsonb, 2, true, 710, NOW()),
    ('lore_thien_dao_02', 'thien_dao', '{"tag_color": "#F6D47E", "font_weight": "medium"}'::jsonb, 1, true, 720, NOW()),
    ('lore_thien_dao_03', 'thien_dao', '{"tag_color": "#F6D47E", "font_weight": "medium"}'::jsonb, 1, true, 730, NOW()),
    ('lore_thien_dao_04', 'thien_dao', '{"tag_color": "#F6D47E", "font_weight": "medium"}'::jsonb, 1, true, 740, NOW()),
    ('lore_thien_dao_05', 'thien_dao', '{"tag_color": "#F6D47E", "font_weight": "medium"}'::jsonb, 1, true, 750, NOW())
ON CONFLICT (id) DO NOTHING;

-- Initial lang_keys seed for module 'lore' (vi / en / zh)
INSERT INTO public.lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
VALUES
    ('lore', 'lore_general_01_content', 'Thủy khắc Hỏa, Hỏa khắc Kim, Kim khắc Mộc, Mộc khắc Thổ, Thổ khắc Thủy — chọn đúng hệ tướng sẽ dễ thắng hơn nhiều.', 'Water counters Fire, Fire counters Metal, Metal counters Wood, Wood counters Earth, Earth counters Water — pick the right element.', '水克火、火克金、金克木、木克土、土克水，选对相克英雄事半功倍。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_01_tag', '《Ngũ Hành Chí》', 'Five Elements', '《五行志》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_02_content', 'Từ một phàm nhân bước qua Tiên Môn, mỗi trận chiến đều đưa bạn tiến gần hơn tới Thông Thiên Lộ.', 'From a mortal stepping through the Immortal Gate, every battle brings you closer to the Skyward Path.', '自凡人踏入仙门起，每一场历练都在助你一步步走近通天路。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_02_tag', '《Thông Thiên Lộ》', 'Skyward Path', '《通天路》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_03_content', 'Tu vi chạm đỉnh mỗi cảnh giới cần vượt Thiên Kiếp để đột phá, mở khóa sức mạnh và giới hạn cấp mới.', 'At the peak of each realm, pass the Heavenly Tribulation to break through and unlock higher power.', '修为抵达境界巅峰后，须渡过天劫方能突破，解锁更高战力与等级上限。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_03_tag', '《Cảnh Giới》', 'Realm Breakthrough', '《境界篇》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_04_content', 'Bồi dưỡng Linh Căn giúp tăng mạnh sát thương và kháng tính theo Ngũ Hành cho vị tướng bạn đang dùng.', 'Nurturing your Spirit Root boosts elemental damage and resistance for your chosen hero.', '悉心培育灵根，可大幅提升英雄对应五行的伤害与元素抗性。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_04_tag', '《Linh Căn》', 'Spirit Root', '《灵根记》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_05_content', 'Pháp Bảo đồng hành sẽ tự động khai hỏa hỗ trợ trong trận — nhớ bồi dưỡng và nâng bậc để tăng uy lực.', 'Your companion Artifact fires automatically in battle — refine and upgrade it to unleash greater might.', '随身法宝会在战中自动助阵，记得勤加祭炼升阶，威力更胜从前。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_05_tag', '《Pháp Bảo》', 'Artifacts', '《法宝鉴》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_06_content', 'Khai thông từng huyệt vị Kinh Mạch giúp tăng máu, công, thủ bền vững cho mọi chế độ chiến đấu.', 'Opening Meridian acupoints grants permanent HP, ATK, and DEF across every game mode.', '打通周身经脉窍穴，可在所有玩法中稳步提升生命、攻击与防御。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_06_tag', '《Kinh Mạch》', 'Meridians', '《经脉图》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_07_content', 'Ngưng tụ và nâng cấp Thần Luân sẽ cộng thẳng các chỉ số quý hiếm cho toàn bộ hành trình tu luyện.', 'Condensing and upgrading the Divine Wheel grants rare combat bonuses throughout your cultivation.', '凝聚并提升神轮，可为整条仙途直接加持珍稀战斗属性。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_07_tag', '《Thần Luân》', 'Divine Wheel', '《神轮典》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_08_content', 'Đạt cấp 70 sẽ mở khóa Lĩnh Vực — nâng lên Tầng 2 và Tầng 3 để kích hoạt thêm hiệu ứng áp chế địch.', 'Reach Lv.70 to awaken Hero Domains — upgrade to Tier 2 and Tier 3 to unlock extra battlefield effects.', '达到70级即可开启英雄领域，升至二层与三层还将解锁更强压制效果。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_08_tag', '《Lĩnh Vực》', 'Hero Domain', '《领域志》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_09_content', 'Đừng bỏ qua tài nguyên bồi dưỡng mỗi ngày; tích tiểu thành đại là bí quyết đi đường dài của người tu tiên.', 'Never skip daily cultivation resources; steady growth is the true secret of every immortal.', '莫轻视每日修行资源，积少成多方为修士长远之道。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_09_tag', '《Tích Tiểu Thành Đại》', 'Daily Cultivation', '《积微成著》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_10_content', 'Trong trận đừng đứng yên chịu đòn; giữ nhịp di chuyển linh hoạt để vừa né chiêu vừa giữ tầm đánh.', 'Never stand still under heavy fire; keep moving smoothly to dodge danger while staying in attack range.', '战中切忌站桩硬扛，灵动走位方能边躲技能边保持输出。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_10_tag', '《Thân Pháp》', 'Footwork', '《身法要诀》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_11_content', 'Mỗi vị tướng sở hữu bộ tuyệt kỹ và Lĩnh Vực riêng — hãy thử nhiều lối đánh để tìm vị tướng hợp tay nhất.', 'Each hero commands unique skills and a signature Domain — experiment to find the style that fits you best.', '每位英雄皆有独门绝技与专属领域，多加尝试方能寻得最称手的战法。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_11_tag', '《Bản Mệnh》', 'Chosen Hero', '《本命仙师》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_12_content', 'Đường tu tiên không cần vội vã; mỗi ngày mạnh thêm một chút, rồi cũng có ngày phá toái hư không.', 'Cultivation is never a sprint; grow a little stronger each day until you shatter the heavens.', '修仙不必急于一时，日日精进，终有破碎虚空之日。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_12_tag', '《Đạo Tâm》', 'Dao Heart', '《道心篇》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_login_01_content', 'Cửu tiêu mây mở, Tiên Môn hiện ra — chào mừng đạo hữu trở lại hành trình Thông Thiên Lộ.', 'The clouds part before the Immortal Gate — welcome back to your journey along the Skyward Path.', '九霄云开，仙门再现——欢迎道友重返通天路。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_01_tag', '《Tiên Môn Khai Mở》', 'Immortal Gate', '《仙门初开》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_02_content', 'Đời người trăm năm như gió thoảng, chỉ kẻ giữ vững đạo tâm mới chạm tới con đường trường sinh.', 'A mortal century passes like the wind; only a steady Dao Heart reaches the road to immortality.', '人生百年如白驹过隙，惟守道心者，方能踏上长生路。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_02_tag', '《Phàm Tâm Cầu Tiên》', 'Mortal Vow', '《凡心求仙》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_03_content', 'Yêu thú đang tràn về ngoài biên ải, các vị tiên sư đã sẵn sàng cùng bạn giữ vững tiên giới.', 'Demon hordes gather beyond the frontier — your heroes stand ready to defend the immortal realm.', '边荒妖潮渐起，诸位仙师已整装待发，与你共护仙界。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_03_tag', '《Yêu Triều Biên Ải》', 'Demon Tide', '《边荒妖潮》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_04_content', 'Từ phàm thể khai khiếu đến ngưng tụ Đạo Luân, mọi kỳ tích đều bắt đầu từ bước chân hôm nay.', 'From opening your first acupoint to forming the Dao Wheel, every legend begins with today''s step.', '从凡躯开窍到凝聚道轮，万般传奇皆始于今日之步。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_04_tag', '《Khai Khiếu Luyện Thể》', 'First Step', '《开窍炼体》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_05_content', 'Mây tan lộ đường, kiếm đã ra khỏi vỏ — hãy tiếp tục hành trình chinh phục Thông Thiên Lộ!', 'The mist clears and blades are drawn — continue your ascent along the Skyward Path!', '云散路显，灵剑出鞘——继续你的通天征程吧！', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_05_tag', '《Nhập Giới》', 'Enter the Realm', '《踏入仙途》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_campaign_01_content', 'Khi vòng pháp trận cảnh báo sáng dưới chân là Boss sắp tung đại chiêu — hãy né nhanh ra ngoài phạm vi!', 'When a warning ring lights up beneath you, the Boss is charging a heavy skill — step out fast!', '脚下警戒法阵亮起时，首领正在蓄力大招，快闪出范围！', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_01_tag', '《Cảnh Báo Chiêu》', 'Danger Ring', '《预警法阵》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_02_content', 'Xem trước hệ Ngũ Hành của quái trong ải để chọn tướng khắc hệ, vượt ải sẽ nhẹ nhàng hơn nhiều.', 'Check the stage''s enemy elements before battle and bring a countering hero for a smoother clear.', '出战前先看关卡怪物五行，选用克制英雄通关更轻松。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_02_tag', '《Khắc Chế Hệ》', 'Element Advantage', '《五行克制》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_03_content', 'Mỗi lần lên cấp trong trận hãy ưu tiên ghép sớm các bí kíp chủ lực để tăng mạnh sát thương.', 'On each in-battle level-up, prioritize your core secret tomes early to spike your damage.', '战中升级时优先凑齐核心秘笈，能迅速拉高整体输出。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_03_tag', '《Bí Kíp Chiến Trận》', 'Battle Tomes', '《战中秘笈》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_04_content', 'Gặp quái giáp dày hoặc Boss cứng, chỉ số chí mạng và xuyên giáp sẽ giúp bạn kết liễu nhanh hơn.', 'Against heavily armored foes and tough Bosses, critical hits and armor pierce finish fights much faster.', '面对高防怪物与强力首领，暴击与无视防御能帮你更快破敌。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_04_tag', '《Phá Giáp》', 'Armor Break', '《破甲要诀》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_05_content', 'Đừng để đàn yêu quái ép vào góc tường; chạy vòng quanh sân để gom quái và dọn sóng an toàn.', 'Never let the horde trap you in a corner; kite in wide circles to group enemies and clear waves safely.', '别被妖群逼入墙角，绕场拉怪才能稳妥清波。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_05_tag', '《Giữ Vị Trí》', 'Positioning', '《走位控场》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_tribulation_01_content', 'Muốn phá cảnh lên tầng tu vi mới, đạo hữu phải trực tiếp vượt qua thử thách Thiên Kiếp từ Lôi Linh.', 'To ascend to a new cultivation realm, you must face the Thunder Spirit and survive the Heavenly Tribulation.', '欲破境晋升更高修为，必先直面雷灵，渡过天劫考验。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_01_tag', '《Độ Kiếp Phá Cảnh》', 'Heavenly Tribulation', '《渡劫破境》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_02_content', 'Trước khi bấm Đột Phá, hãy nâng đủ Kinh Mạch, Linh Căn và Pháp Bảo để trụ vững trước lôi đình.', 'Before triggering a Breakthrough, upgrade Meridians, Spirit Roots, and Artifacts to withstand the lightning.', '点击突破前，先强化经脉、灵根与法宝，方能扛住雷劫之威。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_02_tag', '《Chuẩn Bị Căn Cơ》', 'Prepare Well', '《夯实根基》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_03_content', 'Lôi Linh ra đòn rất dứt khoát — chú ý vòng cảnh báo dưới chân để tránh trúng sét liên tiếp.', 'The Thunder Spirit strikes without mercy — watch the ground warning rings to avoid chained lightning hits.', '雷灵出手凌厉，盯紧脚下预警圈，切莫连续吃雷。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_03_tag', '《Né Lôi Đình》', 'Dodge the Bolt', '《闪避天雷》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_04_content', 'Nếu chưa vượt qua Thiên Kiếp lần này, đừng nản lòng; rèn thêm căn cơ rồi quay lại phục thù.', 'If the tribulation overwhelms you, do not lose heart — strengthen your foundation and challenge it again.', '一时未能渡劫无须气馁，回去打磨战力后再来破关。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_04_tag', '《Bền Chí Độ Kiếp》', 'Try Again', '《再战天劫》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_05_content', 'Vượt qua Thiên Kiếp thành công sẽ mở khóa giới hạn cấp độ mới và bước vào cảnh giới cao hơn.', 'Passing the Heavenly Tribulation unlocks a higher level cap and ushers you into a greater realm.', '成功渡劫后将解锁全新等级上限，正式步入更高境界。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_05_tag', '《Thăng Cảnh》', 'Ascension', '《晋升新境》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tower_01_content', 'Tháp Thí Luyện là nơi đối diện Tâm Ma và thử thách bản lĩnh thực sự của từng vị tướng.', 'The Trial Tower is where you face your inner demons and prove each hero''s true strength.', '试炼之塔既是直面心魔之地，也是检验各位英雄真正实力的试金石。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_01_tag', '《Tháp Thí Luyện》', 'Trial Tower', '《试炼之塔》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_02_content', 'Càng lên tầng cao, yêu ma càng hung hãn — chọn bí kíp ứng biến đúng lúc quan trọng hơn đánh liều.', 'Higher floors bring fiercer foes — picking the right tactical tomes matters more than brute force.', '层数越高妖魔越强，临场选对秘笈远胜盲目硬拼。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_02_tag', '《Ứng Biến Leo Tháp》', 'Tower Tactics', '《登塔应变》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_03_content', 'Vượt mỗi mốc tầng trong Tháp Thí Luyện sẽ mang về nhiều tài nguyên quý để bồi dưỡng nhân vật.', 'Clearing milestone floors in the Trial Tower rewards valuable materials to power up your roster.', '突破试炼塔每一里程碑层数，皆可收获丰厚养成资源。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_03_tag', '《Kho Báu Tháp Cổ》', 'Tower Rewards', '《古塔机缘》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_04_content', 'Kẹt ở một tầng? Hãy thử đổi tướng khắc hệ hoặc nâng thêm Kinh Mạch, Pháp Bảo rồi quay lại leo tiếp!', 'Stuck on a floor? Try swapping to a countering hero or upgrading Meridians and Artifacts before climbing again!', '卡层了吗？不妨换上克制英雄，或强化经脉与法宝后再来挑战！', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_04_tag', '《Đổi Chiến Thuật》', 'Adapt & Climb', '《变阵再攀》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_ruins_01_content', 'Thần thú thượng cổ Bạch Trạch trấn giữ Di Tích, mang sức mạnh Ngũ Hành luân chuyển đầy biến hóa.', 'The ancient divine beast Bai Ze guards the Ruins with shifting powers of the Five Elements.', '上古神兽白泽镇守遗迹，身怀五行流转之威，变化莫测。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_01_tag', '《Di Tích Bạch Trạch》', 'Bai Ze Ruins', '《白泽遗迹》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_02_content', 'Khiêu chiến Di Tích Bạch Trạch qua 3 phẩm để thu thập Đá Khai Khiếu và nhiều linh bảo quý hiếm.', 'Challenge all 3 tiers of the Bai Ze Ruins to gather Acupoint Stones and rare spirit treasures.', '挑战白泽遗迹三品秘境，收集开窍石与诸多稀有灵宝。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_02_tag', '《Đá Khai Khiếu》', 'Acupoint Stones', '《开窍灵石》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_03_content', 'Chú ý biến đổi chiêu thức của Bạch Trạch trong bí cảnh; giữ máu ổn định để đánh trọn thời gian.', 'Watch Bai Ze''s changing attack patterns closely and keep your HP steady to last the full encounter.', '留意秘境中白泽的招式变化，稳住血线方能打满全程输出。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_03_tag', '《Giữ Nhịp Chiến Đấu》', 'Steady Pace', '《稳守战局》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_04_content', 'Nhớ dùng hết lượt khiêu chiến Di Tích mỗi tuần để không bỏ lỡ nguồn Đá Khai Khiếu nâng Kinh Mạch.', 'Use all your weekly Ruins attempts so you never miss out on Acupoint Stones for your Meridians.', '记得用完每周遗迹挑战次数，别错过升级经脉所需的开窍石。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_04_tag', '《Lượt Tuần Di Tích》', 'Weekly Runs', '《每周必刷》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_01_content', 'Thiên Đạo Hư Ảnh hạ giới với uy áp kinh thiên — toàn thể đạo hữu trong máy chủ hãy chung sức công phá!', 'The Avatar of the Heavenly Dao descends in awe-inspiring might — unite across the server to push it back!', '天道虚影携惊天威压降世，全服道友齐心协力共破强敌！', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_01_tag', '《Thiên Đạo Hạ Giới》', 'Heavenly Dao Descends', '《天道降世》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_02_content', 'Mỗi đòn đánh của bạn đều cộng thẳng vào tổng chiến tích toàn máy chủ để đánh bại Thiên Đạo.', 'Every strike you land adds directly to the server''s combined battle score against the Heavenly Dao.', '你的每一次出手都将计入全服总战绩，众人拾柴共撼天道。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_02_tag', '《Hợp Lực Tranh Phong》', 'Shared Might', '《全服合力》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_03_content', 'Chú ý các vòng pháp trận lớn trên mặt đất khi Thiên Đạo tụ lực để né đòn và trụ lâu nhất có thể.', 'Watch the giant ground arrays as the Heavenly Dao charges — dodge cleanly to survive as long as possible.', '天道蓄力时紧盯地面巨阵，灵巧闪避才能活到最后打出高伤。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_03_tag', '《Thiên Trận》', 'Celestial Array', '《天道法阵》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_04_content', 'Gây sát thương tích lũy càng cao, thứ hạng và phần thưởng cuối mùa chinh phạt của bạn càng rực rỡ.', 'The higher your cumulative damage, the greater your rank and rewards at the end of the season.', '累计伤害越高，赛季结算时的金榜名次与奖励便越丰厚。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_04_tag', '《Bảng Vàng Cuối Mùa》', 'Season Ranking', '《赛季金榜》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_05_content', 'Đối diện Thiên Đạo là thử thách lớn nhất trên hành trình nghịch thiên cầu tiên — hãy dốc toàn lực!', 'Standing before the Heavenly Dao is the ultimate trial on the road to immortality — give it your all!', '直面天道乃逆天求仙之终极试炼，道友且全力以赴！', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_05_tag', '《Nghịch Thiên Cầu Tiên》', 'Defy the Heavens', '《逆天求仙》', 'Lore tag (thien_dao)', 'seed', NOW())
ON CONFLICT (module, key) DO NOTHING;
