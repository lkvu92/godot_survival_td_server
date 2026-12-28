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
    ('lore', 'lore_general_01_content', 'Ngũ Hành tương sinh tương khắc — mượn Thủy chế Hỏa, lấy thế thắng lực, ấy là thượng sách của bậc tu hành.', 'The Five Elements cycle in restraint — quelling Flame with Water to triumph through harmony is the mark of a true cultivator.', '五行相生相克，以水制火、借势破力，方为修士上策。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_01_tag', '《Ngũ Hành Chí》', 'Chronicles of the Five Elements', '《五行志》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_02_content', 'Thông Thiên Lộ không dung kẻ do dự; mỗi bước phá cảnh đều là một lần đánh đổi giữa đạo tâm và sinh tử.', 'The Skyward Path spares no waverer; every realm breakthrough is a wager between one''s Dao Heart and mortality.', '通天路不留犹豫者，每一步破境，皆是道心与生死之博弈。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_02_tag', '《Thông Thiên Lục》', 'Records of the Skyward Path', '《通天录》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_03_content', 'Tu hành vốn không chỉ tích tụ linh khí, mà còn phải tôi luyện căn cơ cho vững trước khi chạm tới đại kiếp.', 'Cultivation is not merely gathering spiritual Qi; one must temper a solid foundation before facing the great tribulation.', '修行非止积聚灵气，更须锤炼根基，方能直面大劫。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_03_tag', '《Cảnh Giới Thiên》', 'Treatise on Realms', '《境界篇》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_04_content', 'Linh căn là thiên phú bẩm sinh, nhưng kẻ kiên trì bồi dưỡng có thể biến phàm chất thành tiên duyên.', 'A Spirit Root is a gift of birth, yet steadfast nurturing can turn humble potential into an immortal destiny.', '灵根乃天生禀赋，然持之以恒者，亦可化凡质为仙缘。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_04_tag', '《Linh Căn Ký》', 'Scroll of Spirit Roots', '《灵根记》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_05_content', 'Pháp bảo thượng cổ ngủ quên ngàn năm, chỉ thức tỉnh trọn vẹn khi gặp đúng đạo hữu có cùng linh mạch.', 'Ancient artifacts slumber for millennia, awakening fully only for a cultivator whose meridians resonate with theirs.', '上古法宝沉睡千载，唯有灵脉相契之修士，方能令其尽数复苏。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_05_tag', '《Pháp Bảo Giám》', 'Compendium of Artifacts', '《法宝鉴》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_06_content', 'Mỗi khiếu huyệt khai thông là một khe suối mở ra, dẫn thiên địa linh khí chảy trọn quanh chu thiên.', 'Each opened acupoint is a spring unlocked, guiding heaven and earth''s Qi seamlessly through the celestial circuit.', '每开一处窍穴，便如启一泓灵泉，引天地灵气周流不息。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_06_tag', '《Kinh Mạch Đồ》', 'Atlas of Meridians', '《经脉图》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_07_content', 'Thần Luân xoay chuyển nhật nguyệt trong đan điền; cảnh giới càng cao, dị tượng quanh thân càng uy nghiêm.', 'The Divine Wheel turns sun and moon within the dantian; the higher the realm, the grander the aura surrounding one''s form.', '神轮运日月于丹田，境界愈高，周身异象愈显威严。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_07_tag', '《Thần Luân Điển》', 'Codex of the Divine Wheel', '《神轮典》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_08_content', 'Chiến thắng không chỉ thuộc về kẻ ra tay mạnh nhất, mà thuộc về kẻ biết nhìn rõ sát khí trước khi giáng xuống.', 'Victory favors not only the fiercest strike, but the eye that discerns killing intent before it falls.', '胜机非独属力强者，更属能在杀劫落前洞悉先机之人。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_08_tag', '《Thiên Cơ Lục》', 'Book of Celestial Secrets', '《天机录》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_09_content', 'Linh dược khó cầu, hỏa hầu khó giữ; dùng đúng lúc nguy cấp mới phát huy trọn tinh hoa thiên địa.', 'Spirit herbs are scarce and flame control exacting; used in dire need, a pill yields the full essence of heaven and earth.', '灵药难求，火候难掌，惟危急之时方显天地精华。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_09_tag', '《Đan Đạo Ký》', 'Notes on Alchemy', '《丹道记》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_10_content', 'Mọi công pháp tuy khác đường, đến tận cùng đều quy về một chữ: thuận thế mà hành, nghịch mệnh mà tiến.', 'Though techniques tread different paths, all converge on one truth: move with the tide, yet defy fate to ascend.', '万般功法虽异途，终归一言：顺势而行，逆命而进。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_10_tag', '《Vạn Tượng Thư》', 'Book of Myriad Forms', '《万象书》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_11_content', 'Đạo hữu đồng hành là phúc duyên khó gặp; trong loạn thế yêu ma, một lời nhắc nhở có thể cứu cả tính mạng.', 'Fellow cultivators on the road are a rare blessing; amidst surging demons, a single warning may save a life.', '同行道友乃难得福缘，妖魔乱世中，一言或可救命。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_11_tag', '《Tiên Môn Giới》', 'Precepts of the Immortal Sect', '《仙门戒》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_general_12_content', 'Tu tiên dẫu xa hồng trần, lòng tĩnh mới nghe được tiếng gió chuyển linh khí khắp núi non.', 'Though immortals leave mortal dust behind, only a still heart hears the wind shifting Qi across the peaks.', '仙路虽远红尘，惟心静者，方闻群山灵气流转之声。', 'Lore content (general)', 'seed', NOW()),
    ('lore', 'lore_general_12_tag', '《Hồng Trần Ngữ》', 'Whispers of the Mortal Dust', '《红尘语》', 'Lore tag (general)', 'seed', NOW()),
    ('lore', 'lore_login_01_content', 'Cửu tiêu mây mở, Thông Thiên Lộ hiện giữa biển sương — người hữu duyên, hãy bước vào tiên giới.', 'Nine heavens part the clouds, revealing the Skyward Path amidst the mist — step forward, destined one.', '九霄云开，通天路现于雾海之中——有缘人，请入仙界。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_01_tag', '《Khai Thiên Lục》', 'Chronicle of Dawn', '《开天录》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_02_content', 'Mỗi phàm nhân sinh ra đều mang một tia linh quang; kẻ dám theo đuổi đến cùng mới chạm tới trường sinh.', 'Every mortal is born with a spark of spirit light; only those who pursue it to the end touch immortality.', '凡人降世皆怀一丝灵光，唯有追寻到底者，方触长生。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_02_tag', '《Thông Thiên Lục》', 'Records of the Skyward Path', '《通天录》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_03_content', 'Yêu triều trỗi dậy ngoài biên ải, các đại tông môn mở lại cổ trận chờ người gánh vác khí vận nhân gian.', 'Demon tides rise beyond the border; the great sects reopen ancient formations for those who bear the realm''s fortune.', '妖潮起于边荒，诸大宗重启古阵，静待执掌苍生气运之人。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_03_tag', '《Cổ Giới Chí》', 'Annals of the Ancient Realm', '《古界志》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_04_content', 'Gió qua tầng mây mang theo hương linh trà; đường tu còn dài, chớ quên thuở ban sơ lập thệ.', 'Mountain winds bear the scent of spirit tea; the road is long — forget not the vow you swore at dawn.', '风过云层带灵茶清香，仙途漫漫，莫忘初立之誓。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_04_tag', '《Vân Mộng Ký》', 'Dream of Clouds', '《云梦记》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_login_05_content', 'Linh đài đã định, trận đồ đã khai; một lần nhập giới, muôn kiếp phong vân theo đó mà chuyển.', 'The spirit terrace stands ready and the array unfolds; once you enter, ten thousand storms turn with your fate.', '灵台已定，阵图已开，一朝入界，万劫风云随之而动。', 'Lore content (login)', 'seed', NOW()),
    ('lore', 'lore_login_05_tag', '《Thiên Mệnh Thư》', 'Scroll of Destiny', '《天命书》', 'Lore tag (login)', 'seed', NOW()),
    ('lore', 'lore_campaign_01_content', 'Khi vòng pháp trận cảnh báo rực sáng dưới chân, đó là khoảnh khắc đại yêu đang tụ lực — né hoặc ngắt chiêu ngay.', 'When the warning array blazes beneath your feet, the great demon gathers force — evade or interrupt at once.', '脚下警戒法阵亮起之际，正是大妖蓄力之时，速避或打断。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_01_tag', '《Chiến Pháp Lục》', 'Scroll of War Arts', '《战法录》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_02_content', 'Quan sát hệ của bầy yêu trước khi xuất trận; chọn đúng công pháp khắc chế sẽ nhẹ gánh muôn phần.', 'Read the element of the approaching horde before battle; a countering technique turns peril into ease.', '出战前先观妖群五行，择相克功法，事半功倍。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_02_tag', '《Ngũ Hành Chí》', 'Chronicles of the Five Elements', '《五行志》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_03_content', 'Mỗi lần thăng cấp trong trận là một cơ duyên; ghép đúng bí kíp chủ lực sớm sẽ xoay chuyển cả chiến cuộc.', 'Every in-battle breakthrough is a stroke of fortune; uniting core secret arts early turns the tide of war.', '战中每一次晋阶皆为机缘，早成核心秘笈组合，可扭转战局。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_03_tag', '《Bí Kíp Thiên》', 'Tome of Secret Arts', '《秘笈篇》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_04_content', 'Trước những bức tường giáp sắt dày đặc, chỉ sát thương chí mạng mới xuyên thấu được lớp hộ thể cổ xưa.', 'Against walls of forged iron, only critical strikes can pierce the ancient protective guard.', '面对铁甲壁垒，唯有会心一击，方能击穿古老护体。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_04_tag', '《Chiến Pháp Lục》', 'Scroll of War Arts', '《战法录》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_05_content', 'Đừng để bầy yêu dồn vào góc chết; giữ nhịp di chuyển mềm mại như nước chảy mới sống sót qua sóng cuối.', 'Never let the horde corner you; flow with the lightness of water to endure until the final wave.', '切勿被妖群逼入死角，身法如流水般灵动，方能挺至末波。', 'Lore content (campaign)', 'seed', NOW()),
    ('lore', 'lore_campaign_05_tag', '《Hành Quân Ký》', 'Field Journal', '《行军记》', 'Lore tag (campaign)', 'seed', NOW()),
    ('lore', 'lore_tribulation_01_content', 'Thiên Lôi giáng xuống chẳng phải để hủy diệt, mà để rèn lại đạo tâm của kẻ dám nghịch thiên phá cảnh.', 'Heavenly Lightning descends not to destroy, but to temper the Dao Heart of those who dare defy fate.', '天雷降世非为毁灭，乃为淬炼逆天破境者之道心。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_01_tag', '《Độ Kiếp Bí Điển》', 'Secret Canon of Tribulation', '《渡劫秘典》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_02_content', 'Kiếp vân tụ đỉnh là dấu hiệu trời đất thử lòng; giữ vững hơi thở, từng đạo lôi đình rồi sẽ hóa thành bậc thang.', 'Storm clouds crowning the peak test your resolve; steady your breath, and each bolt becomes a rung upward.', '劫云压顶乃天地试心，稳住气息，道道雷霆终化登天阶。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_02_tag', '《Lôi Phạt Ký》', 'Records of Thunder Judgment', '《雷罚记》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_03_content', 'Lôi Linh không biết thương xót, chỉ tôn trọng kẻ đứng vững sau từng đợt thiên phạt.', 'The Thunder Spirit knows no mercy, yielding respect only to those still standing after the storm.', '雷灵无情，惟敬劫后仍能屹立不倒之辈。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_03_tag', '《Độ Kiếp Bí Điển》', 'Secret Canon of Tribulation', '《渡劫秘典》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_04_content', 'Một lần độ kiếp thành công bằng trăm năm khổ tu trong động phủ yên tĩnh.', 'A single triumph over tribulation rivals a hundred years of quiet seclusion inside a spirit cavern.', '一朝渡劫功成，胜过静室百载苦修。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_04_tag', '《Cửu Lôi Thư》', 'Book of Nine Thunders', '《九雷书》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_05_content', 'Sấm sét ngoài thân chỉ đáng sợ một phần; sợ hãi trong tâm mới là lưỡi kiếm sắc nhất giữa thiên kiếp.', 'Outer lightning is only part of the trial; fear within the mind is the sharpest blade inside the tribulation.', '外雷仅占其一，心中畏惧方为天劫最利之刃。', 'Lore content (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tribulation_05_tag', '《Tâm Ma Ngữ》', 'Notes on Inner Demons', '《心魔语》', 'Lore tag (tribulation)', 'seed', NOW()),
    ('lore', 'lore_tower_01_content', 'Tháp Thí Luyện nghìn tầng chẳng hỏi xuất thân, chỉ ghi tên kẻ đủ bản lĩnh bước qua bóng tối của chính mình.', 'The thousand-tier Trial Tower asks no lineage; it inscribes only those who outlast their own shadow.', '千层试炼塔不问出身，只录能胜过自身心影之人。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_01_tag', '《Tháp Chí》', 'Tower Annals', '《塔志》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_02_content', 'Mỗi tầng tháp là một bàn cờ mới; chọn bí kíp ứng biến đúng lúc còn quý hơn manh động bằng sức.', 'Every floor is a fresh chessboard; choosing an adaptable art in time outweighs reckless strength.', '每层皆为新棋局，适时应变之术胜过蛮力。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_02_tag', '《Thí Luyện Lục》', 'Chronicle of Trials', '《试炼录》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_03_content', 'Đỉnh tháp mờ sương chưa từng đón kẻ vội vã — bình tâm đọc chiêu, từng bước vượt ải.', 'The mist-veiled spire never welcomes the hasty — read each move calmly and ascend step by step.', '云深塔顶不迎急躁者，静观招式，步步登高。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_03_tag', '《Tháp Chí》', 'Tower Annals', '《塔志》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_04_content', 'Thua một tầng không phải ngã gục; hiểu ra sơ hở mới là cơ duyên thật sự của người leo tháp.', 'Falling on a floor is not defeat; uncovering the flaw is the climber''s true fortune.', '止步一层非败也，洞悉破绽方为登塔真机缘。', 'Lore content (tower)', 'seed', NOW()),
    ('lore', 'lore_tower_04_tag', '《Đạo Tâm Ký》', 'Record of the Dao Heart', '《道心记》', 'Lore tag (tower)', 'seed', NOW()),
    ('lore', 'lore_ruins_01_content', 'Tương truyền Bạch Trạch thông hiểu vạn yêu trong thiên hạ; vượt qua thử thách của Thần Thú mới xứng đoạt cổ thư.', 'Legend tells that Bai Ze knows every demon under heaven; only those who endure its trial may claim the ancient scrolls.', '相传白泽通晓天下万妖，唯有通过神兽试炼者，方可得其古卷。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_01_tag', '《Cổ Tích Ký》', 'Scroll of Ancient Ruins', '《古迹记》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_02_content', 'Dưới lớp rêu phong ngàn năm vẫn còn lưu lại trận văn thượng cổ, chờ người có duyên khai mở.', 'Beneath a millennium of moss, primordial formation runes still linger, awaiting a fated hand to awaken them.', '千年苔藓之下，上古阵纹犹存，静待有缘人启封。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_02_tag', '《Di Tích Chí》', 'Records of the Lost Sanctuary', '《遗迹志》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_03_content', 'Bạch Trạch không ghét người phàm, nó chỉ thử xem đạo tâm của ngươi có đủ sáng để gánh cơ duyên hay không.', 'Bai Ze bears no malice toward mortals; it merely tests whether your Dao Heart shines brightly enough for the reward.', '白泽不厌凡尘，惟试道心是否澄明，足以承此机缘。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_03_tag', '《Thần Thú Phổ》', 'Bestiary of Divine Beasts', '《神兽谱》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_04_content', 'Cổ thư trong di tích không ghi chiêu thức sát phạt, mà chép cách nhìn thấu bản chất của vạn vật.', 'The ancient scrolls hold no brutal tricks, only wisdom to see through the true nature of all things.', '遗迹古卷所载非杀伐之术，乃洞彻万物本源之智。', 'Lore content (ruins)', 'seed', NOW()),
    ('lore', 'lore_ruins_04_tag', '《Cổ Tích Ký》', 'Scroll of Ancient Ruins', '《古迹记》', 'Lore tag (ruins)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_01_content', 'Khi Thiên Đạo Hư Ảnh hạ giới, vạn dặm linh khí đều run rẩy — đồng đạo toàn giới hãy hợp lực tranh phong.', 'When the Heavenly Dao Phantom descends, spiritual Qi trembles for ten thousand miles — cultivators across the realm unite.', '天道虚影降临之际，万里灵气震颤，诸界道友当共御锋芒。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_01_tag', '《Thiên Đạo Chí》', 'Annals of the Heavenly Dao', '《天道志》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_02_content', 'Không ai có thể đơn độc khuất phục hư ảnh thiên đạo; từng tia công kích góp lại mới lay chuyển được thần uy.', 'No soul alone can subdue the Heavenly Phantom; only countless strikes joined together shake its divine majesty.', '无人可独镇天道虚影，千击汇聚，方撼神威。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_02_tag', '《Thiên Đạo Chí》', 'Annals of the Heavenly Dao', '《天道志》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_03_content', 'Pháp trận xoay chuyển trên mặt đất là nhịp thở của hư ảnh; giữ mắt tỉnh táo trước mọi biến đổi.', 'The spinning formation beneath is the phantom''s very breath; keep a sharp eye on every turn.', '地上运转之法阵即虚影呼吸，须时刻警惕其变。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_03_tag', '《Thần Trận Lục》', 'Book of Divine Formations', '《神阵录》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_04_content', 'Tên tuổi kẻ dám đối diện Thiên Đạo luôn được khắc sâu trên bảng vàng cuối mùa chinh phạt.', 'Names of those who dare face the Heavenly Dao are engraved upon the golden roll at season''s end.', '敢于直面天道者，其名必铭刻于赛季金榜。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_04_tag', '《Quần Tiên Bảng》', 'Roll of Immortals', '《群仙榜》', 'Lore tag (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_05_content', 'Nghịch thiên chưa bao giờ dễ dàng, nhưng mỗi lần chạm tới giới hạn đều đưa ngươi gần thêm một bước tới đại đạo.', 'Defying heaven is never easy, yet every limit brushed brings you one step closer to the Great Dao.', '逆天向非易事，然每一次触及极限，皆距大道更近一步。', 'Lore content (thien_dao)', 'seed', NOW()),
    ('lore', 'lore_thien_dao_05_tag', '《Vô Thượng Kinh》', 'Supreme Sutra', '《无上经》', 'Lore tag (thien_dao)', 'seed', NOW())
ON CONFLICT (module, key) DO NOTHING;

-- Ensure initial lang_module_versions rows exist for module 'lore'
INSERT INTO public.lang_module_versions (locale, module, version, content_hash, published_at)
VALUES
    ('vi', 'lore', 1, '', NOW()),
    ('en', 'lore', 1, '', NOW()),
    ('zh', 'lore', 1, '', NOW())
ON CONFLICT (locale, module) DO NOTHING;
