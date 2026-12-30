function seedExtensionColumns(): {[table: string]: {[column: string]: string}} {
    return {
    "heroes": {
        "basic_attack_range": "REAL"
    },
    "enemies": {
        "collision_radius": "REAL",
        "balance_reference_level": "INT"
    },
    "arcs": {
        "boss_skill_ids": "JSONB",
        "enemy_visual_scale_multiplier": "REAL"
    },
    "stages": {
        "boss_skill_ids": "JSONB",
        "boss_skill_entry_indexes": "JSONB",
        "fragment_drop": "JSONB",
        "spawn_sequence": "JSONB",
        "stage_rules": "JSONB"
    },
    "cards": {
        "min_hero_level": "INT",
        "tier": "TEXT",
        "selection_weight": "REAL",
        "support_family": "TEXT"
    },
    "talismans": {
        "item_id": "TEXT",
        "skill_id": "TEXT",
        "skill_name": "TEXT",
        "skill_description": "TEXT",
        "category": "TEXT",
        "quality": "TEXT",
        "severe_repair_item_id": "TEXT",
        "base_stats": "JSONB",
        "stat_growth": "JSONB",
        "max_battle_uses": "INT",
        "durability_cost_per_cast": "INT",
        "durability_cost_per_battle": "INT",
        "repair_cost_per_point": "INT",
        "severe_repair_item_quantity": "INT"
    },
    "skills": {
        "metadata": "JSONB"
    }
};
}

function createGameConfigTables(nk: nkruntime.Nakama, logger: nkruntime.Logger) {
    // ── heroes ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_heroes (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            role            TEXT DEFAULT '',
            element         TEXT DEFAULT '',
            description     TEXT DEFAULT '',
            auto_basic_attack BOOLEAN DEFAULT true,
            visual_scale    REAL DEFAULT 1.0,
            price           JSONB DEFAULT '{}',
            require         JSONB DEFAULT '{}',
            attributes      JSONB NOT NULL DEFAULT '{}',
            level_up_stats  JSONB DEFAULT '{}',
            starting_skills JSONB DEFAULT '[]',
            skill_pool      JSONB DEFAULT '[]',
            created_at      TIMESTAMPTZ DEFAULT NOW(),
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    try {
        nk.sqlExec("ALTER TABLE game_heroes ADD COLUMN IF NOT EXISTS visual_scale REAL DEFAULT 1.0", []);
    } catch (e) {
    }

    nk.sqlExec("ALTER TABLE game_heroes ADD COLUMN IF NOT EXISTS balance_x JSONB NOT NULL DEFAULT '[]'", []);
    nk.sqlExec("ALTER TABLE game_heroes ADD COLUMN IF NOT EXISTS formula_version SMALLINT NOT NULL DEFAULT 1", []);
    nk.sqlExec("ALTER TABLE game_heroes ADD COLUMN IF NOT EXISTS balance_stats JSONB NOT NULL DEFAULT '{}'", []);
    nk.sqlExec("ALTER TABLE game_heroes ADD COLUMN IF NOT EXISTS combat_rates JSONB NOT NULL DEFAULT '{}'", []);

    // ── enemies ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_enemies (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            element         TEXT DEFAULT '',
            attack_type     TEXT DEFAULT 'melee',
            visual_scale    REAL DEFAULT 0.364,
            boss_visual_scale REAL DEFAULT 0.442,
            exp             INT DEFAULT 0,
            is_boss         BOOLEAN DEFAULT false,
            boss_scale      REAL DEFAULT 1.0,
            attributes      JSONB NOT NULL DEFAULT '{}',
            skills          JSONB DEFAULT '[]',
            attack_effects  JSONB DEFAULT '[]',
            attack_skill    JSONB,
            generic_skills  JSONB DEFAULT '[]',
            boss_skills     JSONB DEFAULT '[]',
            reward          JSONB DEFAULT '{}',
            created_at      TIMESTAMPTZ DEFAULT NOW(),
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);
    nk.sqlExec("ALTER TABLE game_enemies ADD COLUMN IF NOT EXISTS generic_skills JSONB DEFAULT '[]'", []);
    nk.sqlExec("ALTER TABLE game_enemies ADD COLUMN IF NOT EXISTS attack_effects JSONB DEFAULT '[]'", []);
    nk.sqlExec("ALTER TABLE game_enemies ADD COLUMN IF NOT EXISTS attack_skill JSONB", []);
    nk.sqlExec("ALTER TABLE game_enemies ADD COLUMN IF NOT EXISTS visual_scale REAL DEFAULT 0.364", []);
    nk.sqlExec("ALTER TABLE game_enemies ADD COLUMN IF NOT EXISTS boss_visual_scale REAL DEFAULT 0.442", []);

    // ── items ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_items (
            id                  TEXT PRIMARY KEY,
            display_name        TEXT NOT NULL,
            description         TEXT DEFAULT '',
            category            TEXT DEFAULT '',
            rarity              TEXT DEFAULT 'common',
            icon_id             TEXT DEFAULT '',
            stackable           BOOLEAN DEFAULT true,
            max_stack           INT DEFAULT 999,
            sort_order          INT DEFAULT 0,
            expires_after_hours INT DEFAULT 0,
            tags                JSONB DEFAULT '[]',
            attributes          JSONB DEFAULT '{}',
            created_at          TIMESTAMPTZ DEFAULT NOW(),
            updated_at          TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    // C270: existing admin item RPCs require this additive catalog flag.
    nk.sqlExec("ALTER TABLE game_items ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE", []);

    // ── skills (47KB — lưu levels dạng JSONB blob per skill) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_skills (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            category        TEXT DEFAULT 'combat',
            skill_class     TEXT DEFAULT '',
            activation      TEXT DEFAULT 'auto',
            skill_type      TEXT DEFAULT '',
            element         TEXT DEFAULT '',
            description     TEXT DEFAULT '',
            positioning     JSONB DEFAULT '{}',
            deployment      JSONB DEFAULT '{}',
            vfx_frames      JSONB DEFAULT '[]',
            cast_config     JSONB DEFAULT '{}',
            description_rows JSONB DEFAULT '[]',
            criteria_unlock JSONB DEFAULT '{}',
			hero_level_unlock INT NOT NULL DEFAULT 1,
            levels          JSONB NOT NULL DEFAULT '[]',
            created_at      TIMESTAMPTZ DEFAULT NOW(),
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    // ── arcs ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_arcs (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            description     TEXT DEFAULT '',
            level_min       INT DEFAULT 1,
            level_max       INT DEFAULT 10,
            element         TEXT DEFAULT '',
            sort_order      INT DEFAULT 0,
            enabled_if      JSONB DEFAULT '{}',
            stage_ids       JSONB DEFAULT '[]',
            created_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    try {
        nk.sqlExec("ALTER TABLE game_arcs ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0", []);
    } catch (e) {
        // Ignore if already exists
    }

    // ── stages (header only, waves tách riêng) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_stages (
            id              TEXT PRIMARY KEY,
            arc_id          TEXT NOT NULL,
            level           INT DEFAULT 1,
            display_name    TEXT NOT NULL,
            description     TEXT DEFAULT '',
            sort_order      INT DEFAULT 0,
            exp_weight      REAL DEFAULT 1.0,
			is_boss         BOOLEAN DEFAULT false,
            background      TEXT DEFAULT '',
            music           TEXT DEFAULT '',
            enabled_if      JSONB DEFAULT '{}',
            difficulty_levels JSONB DEFAULT '[]',
            loot_table      JSONB DEFAULT '[]',
            created_at      TIMESTAMPTZ DEFAULT NOW(),
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    try {
        nk.sqlExec("ALTER TABLE game_stages ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0", []);
    } catch (e) {
        // Ignore if already exists
    }
    try {
        nk.sqlExec("ALTER TABLE game_stages ADD COLUMN IF NOT EXISTS difficulty_levels JSONB DEFAULT '[]'", []);
    } catch (e) {
        // Ignore if already exists
    }
	nk.sqlExec("ALTER TABLE game_stages ADD COLUMN IF NOT EXISTS is_boss BOOLEAN DEFAULT false", []);

    // ── stage waves (relational — 1 stage has N waves, 1 wave has N entries) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_stage_waves (
            id              SERIAL PRIMARY KEY,
            stage_id        TEXT NOT NULL,
            wave_index      INT NOT NULL,
            wave_id         TEXT DEFAULT '',
            display_name    TEXT DEFAULT '',
            entries         JSONB NOT NULL DEFAULT '[]',
            UNIQUE(stage_id, wave_index)
        )
    `, []);

    // ── stage levels (one configurable difficulty tier per stage) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_stage_levels (
            id                  TEXT PRIMARY KEY,
            stage_id            TEXT NOT NULL REFERENCES game_stages(id) ON DELETE CASCADE,
            level_id            TEXT NOT NULL,
            display_name        TEXT NOT NULL,
            description         TEXT DEFAULT '',
            sort_order          INT DEFAULT 0,
            recommended_power   INT DEFAULT 0,
            exp_multiplier      REAL DEFAULT 1.0,
			stamina_cost        INT DEFAULT 1,
			gold_reward         INT DEFAULT 0,
            enemy_modifiers     JSONB DEFAULT '{}',
            loot_table          JSONB DEFAULT '[]',
			boss_loot_table     JSONB DEFAULT '[]',
            unlock_condition    JSONB DEFAULT '{}',
            stage_rules         JSONB DEFAULT '{}',
            ui                  JSONB DEFAULT '{}',
            created_at          TIMESTAMPTZ DEFAULT NOW(),
            updated_at          TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE(stage_id, level_id)
        )
    `, []);
    nk.sqlExec("ALTER TABLE game_stage_levels ADD COLUMN IF NOT EXISTS stamina_cost INT DEFAULT 1", []);
	nk.sqlExec("ALTER TABLE game_stage_levels ADD COLUMN IF NOT EXISTS gold_reward INT DEFAULT 0", []);
    nk.sqlExec("ALTER TABLE game_stage_levels ADD COLUMN IF NOT EXISTS boss_loot_table JSONB DEFAULT '[]'", []);

    // ── stage lowest clear records (per server_id & generation) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS stage_lowest_clear_records (
            server_id    TEXT NOT NULL,
            generation   INT NOT NULL,
            stage_id     TEXT NOT NULL,
            level_id     TEXT NOT NULL,
            lowest_power BIGINT NOT NULL,
            user_id      TEXT NOT NULL,
            display_name TEXT NOT NULL DEFAULT '',
            avatar_url   TEXT NOT NULL DEFAULT 'hero_1',
            hero_id      TEXT NOT NULL DEFAULT 'hero_1',
            achieved_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (server_id, generation, stage_id, level_id)
        )
    `, []);
    nk.sqlExec("ALTER TABLE stage_lowest_clear_records ADD COLUMN IF NOT EXISTS hero_id TEXT NOT NULL DEFAULT 'hero_1'", []);

    // ── cards ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_cards (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            card_type       TEXT DEFAULT '',
            rarity          TEXT DEFAULT 'common',
            icon_id         TEXT DEFAULT '',
            description     TEXT DEFAULT '',
            effect_description TEXT DEFAULT '',
            effect          JSONB DEFAULT '{}',
            created_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    // ── effects ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_effects (
            id              TEXT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            description     TEXT DEFAULT '',
            default_props   JSONB DEFAULT '{}',
			metadata        JSONB DEFAULT '{}',
            created_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);
    // Forward-compatible migration for databases created before generic cast
    // families were introduced. CREATE TABLE IF NOT EXISTS does not add fields.
    nk.sqlExec(`ALTER TABLE game_skills ADD COLUMN IF NOT EXISTS element TEXT DEFAULT ''`, []);
    nk.sqlExec(`ALTER TABLE game_skills ADD COLUMN IF NOT EXISTS cast_config JSONB DEFAULT '{}'`, []);
    nk.sqlExec(`ALTER TABLE game_skills ADD COLUMN IF NOT EXISTS description_rows JSONB DEFAULT '[]'`, []);
	nk.sqlExec(`ALTER TABLE game_skills ADD COLUMN IF NOT EXISTS hero_level_unlock INT NOT NULL DEFAULT 1`, []);
	// Existing local databases predate effect presentation metadata.
	nk.sqlExec("ALTER TABLE game_effects ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'", []);

    // ── talismans ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_talismans (
            id              INT PRIMARY KEY,
            display_name    TEXT NOT NULL,
            tier            TEXT DEFAULT '',
            element         TEXT DEFAULT 'metal',
            type            TEXT DEFAULT 'attack',
            level           INT DEFAULT 1,
            max_level       INT DEFAULT 30,
            is_equipped     BOOLEAN DEFAULT false,
            description     TEXT DEFAULT '',
            skill           TEXT DEFAULT '',
            stats           JSONB NOT NULL DEFAULT '{}',
            upgrade_exp     INT DEFAULT 0,
            upgrade_max_exp INT DEFAULT 20,
            materials       JSONB DEFAULT '[]',
            created_at      TIMESTAMPTZ DEFAULT NOW(),
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);
    try {
        nk.sqlExec(`
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS element TEXT DEFAULT 'metal';
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS item_id TEXT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS skill_id TEXT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS category TEXT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS quality TEXT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS severe_repair_item_id TEXT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS stat_growth JSONB;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS max_battle_uses INT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS durability_cost_per_cast INT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS durability_cost_per_battle INT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS repair_cost_per_point INT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS severe_repair_item_quantity INT;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS skill_name TEXT NOT NULL DEFAULT '';
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS skill_description TEXT NOT NULL DEFAULT '';
            ALTER TABLE game_talismans ADD COLUMN IF NOT EXISTS base_stats JSONB NOT NULL DEFAULT '{}';
        `, []);
    } catch (e) {
    }

    // ── progression (key-value config) ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_config (
            key             TEXT PRIMARY KEY,
            value           JSONB NOT NULL DEFAULT '{}',
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        )
    `, []);

    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS game_content_configs (
            id          TEXT PRIMARY KEY,
            payload     JSONB NOT NULL DEFAULT '{}',
            active      BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `, []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS admin_ruins_config_audit (
            revision TEXT PRIMARY KEY,
            previous_revision TEXT,
            actor TEXT NOT NULL,
            previous_config JSONB,
            published_config JSONB NOT NULL,
            published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `, []);

    nk.sqlExec(`CREATE TABLE IF NOT EXISTS admin_tribulation_profile_audit (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, previous_config JSONB NOT NULL,
        published_config JSONB NOT NULL, published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`, []);
    if (typeof createTrialTowerAdminTables === "function") {
        createTrialTowerAdminTables(nk);
    }

    // Published settings are immutable snapshots. Draft values can be edited in
    // remote_config_settings then published as the next release by backend ops.
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS remote_config_settings (
            module TEXT NOT NULL CHECK (module IN ('system', 'game_play')),
            key TEXT NOT NULL,
            value_type TEXT NOT NULL CHECK (value_type IN ('int', 'float', 'bool', 'string', 'json')),
            value TEXT NOT NULL,
            description TEXT DEFAULT '',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_by TEXT DEFAULT '',
            PRIMARY KEY (module, key)
        )
    `, []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS remote_config_releases (
            config_version INT PRIMARY KEY,
            snapshot JSONB NOT NULL,
            min_app_version TEXT NOT NULL,
            latest_app_version TEXT NOT NULL,
            store_url TEXT NOT NULL DEFAULT '',
            published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            published_by TEXT NOT NULL DEFAULT 'system'
        )
    `, []);

    const extensions = seedExtensionColumns();
    Object.keys(extensions).forEach(table => Object.keys(extensions[table]).forEach(column => {
        // Names/types come exclusively from the static allowlist above.
        nk.sqlExec(`ALTER TABLE game_${table} ADD COLUMN IF NOT EXISTS ${column} ${extensions[table][column]}`, []);
    }));
    logger.info("Game config tables created/verified.");
}

const BOOTSTRAP_SETTING_DESCRIPTIONS: { [fullKey: string]: string } = {
    "game_play.linh_co_general": "Linh Cơ · S4. JSON ghi đè các thông số Thần Tướng cho mọi cấp. Ví dụ {\"quake_radius\":244,\"fists_count\":6}. Dùng {} để lấy mặc định từng cấp.",
    "game_play.boss_enrage_after_sec": "Thời gian (giây) từ lúc Boss xuất hiện đến khi kích hoạt trạng thái Cuồng Nộ (mặc định 240s cho mọi Boss)",
    "game_play.boss_enrage_hero_atk_per_sec": "[Legacy] Hệ số cũ; hiện dùng boss_enrage_atk_pct_per_sec (tăng % Base ATK Boss mỗi giây)",
    "game_play.boss_enrage_atk_pct_per_sec": "Hệ số tăng Base ATK Boss mỗi giây sau khi Cuồng Nộ (0.01 = +1%/giây)",
    "game_play.boss_enrage_cc_resist_per_sec": "Hệ số tăng kháng hiệu ứng khống chế cho Boss mỗi giây sau khi Cuồng Nộ (0.01 = +1%/giây, trần 100%)",
    "game_play.boss_time_limit_sec": "Giới hạn thời gian (giây) của wave Boss / trận PK (mặc định 360s = 6 phút)",
    "game_play.element_upgrade_stones": "[Legacy/Migration] Bảng số lượng đá nâng cấp linh căn cũ theo bậc; hiện chỉ dùng cho script migration, gameplay đọc từ game_spirit_root_levels",
    "game_play.exp_to_level": "[Legacy/Migration] Bảng EXP tích lũy theo cấp cũ (51 mốc); hiện chỉ dùng để quy đổi dữ liệu legacy sang progression.persistent_leveling",
    "game_play.regular_wave_warning_delay_sec": "Thời gian ân hạn (giây) đếm ngược sau khi hiện cảnh báo timeout wave thường trước khi tự động ép sang wave tiếp theo",
    "game_play.regular_wave_warning_sec": "Thời gian (giây) của một wave quái thường trước khi hiện cảnh báo sắp sang wave kế tiếp (bỏ qua ở wave Boss, wave cuối và màn designer)",
    "system.account_archive_operations": "Chính sách vận hành kho lưu trữ tài khoản đã xóa (bật/tắt, batch_size và phê duyệt hết hạn/xóa dữ liệu định danh identity_expiry)",
    "system.account_deletion": "Chính sách xóa tài khoản (bật/tắt, số ngày xóa mềm chờ khôi phục, TTL xác thực lại, cấu hình worker và chu kỳ xử lý từng nhóm dữ liệu)",
    "system.account_history": "Cấu hình tra cứu lịch sử giao dịch & hoạt động tài khoản (số dòng/trang, trang tối đa, bộ lọc trạng thái hợp lệ và múi giờ hiển thị)",
    "system.ads_enabled": "Cờ bật/tắt quảng cáo ở môi trường production (kiểm tra cả client AdGate và server confirmRewardedAd; môi trường dev tự cho phép test)",
    "system.ads_interval_sec": "Thời gian chờ tối thiểu (giây) giữa 2 lần hiện quảng cáo xen kẽ (interstitial) ở client AdGate (hiện tại AdGate chỉ bật rewarded)",
    "system.bonus_pct": "Phần trăm thưởng thêm Gem và Vàng cho các gói nạp IAP (0 = tắt, số nguyên 0–500%; làm tròn nguyên không chữ số thập phân; áp dụng cả dòng thưởng lần đầu; không nhân vật phẩm, thẻ hay VIP EXP)",
    "system.campaign_wave_pressure": "Quy tắc tăng áp lực quái thường theo wave cho ải chiến dịch legacy (arc order >= 1, non-v2): chu kỳ tăng HP, DEF và hồi chiêu quái",
    "system.compliance_policy": "Chính sách tuân thủ pháp luật VN: xác thực KYC & OTP SĐT (SpeedSMS/mock), giới hạn SĐT giám hộ dưới 16 tuổi và hạn mức giờ chơi theo độ tuổi",
    "system.default_language": "Mã ngôn ngữ mặc định trả về trong bootstrap config cho client (hiện là 'vi' - Tiếng Việt)",
    "system.feature_unlocks": "Cấu hình điều kiện mở khóa 15 tính năng (cấp độ yêu cầu, trạng thái phát hành, tour hướng dẫn và nội dung thư thông báo mở khóa)",
    "system.gameplay_vip": "Yêu cầu cấp VIP tối thiểu để mở khóa tiện ích chiến đấu trong trận: tăng tốc x3 (speed_3x) và tự động chọn Bí Kíp (auto_card_pick)",
    "system.latest_app_version": "Phiên bản ứng dụng mới nhất (SemVer). Nếu client thấp hơn mức này nhưng >= min_app_version, bootstrap trả về soft_update để nhắc cập nhật",
    "system.mailbox": "Cấu hình Hộp thư: số giờ cảnh báo thư sắp hết hạn (warning_hours) và số ngày lưu trữ thêm sau khi hết hạn trước khi xóa (retention_days)",
    "system.min_app_version": "Phiên bản ứng dụng tối thiểu (SemVer). Thiết bị có app_version thấp hơn sẽ bị chặn toàn bộ RPC và ép cập nhật (force_update, code 426)",
    "system.payment_enabled": "Cờ bật/tắt tính năng nạp tiền & thanh toán IAP (kiểm tra khi tạo đơn hàng trên server và GooglePlayBillingProvider ở client)",
    "system.payment_financials": "Chính sách đồng bộ dữ liệu tài chính/hoàn tiền từ Google Orders API cho đơn Android đã giao (bật/tắt, batch_size, chu kỳ retry/resync, lookback_days)",
    "system.payment_reconciliation": "Tham số báo cáo đối soát thanh toán trên Admin Portal (số ngày tra cứu ngược lookback_days, thời gian ân hạn đơn pending và giao hàng)",
    "system.privacy_consent": "Thông báo quyền riêng tư và danh sách mục đích xử lý dữ liệu tùy chọn (purposes) để người chơi xác nhận khi KYC hoặc rút lại trong hồ sơ",
    "system.realm_milestones": "Nội dung thư chúc mừng và chỉ dẫn thiên đạo tự động gửi qua Hộp thư khi người chơi đạt các mốc đột phá cảnh giới (Lv.10–70)",
    "system.retention_assessment": "Cấu hình cho công cụ đánh giá lưu trữ dữ liệu tuân thủ (retention_assessment.cjs): số tháng tối thiểu và trạng thái rà soát pháp lý (chỉ xuất báo cáo)",
    "system.rewarded_ads": "Cấu hình các vị trí xem quảng cáo nhận thưởng (thể lực, mảnh bùa, đổi Bí Kíp, hồi sinh, x2 quà ải, phù): phần thưởng, giới hạn ngày/trận và nhiệm vụ ngày",
    "system.stage_sweep": "Quy tắc càn quét ải chiến dịch: bật/tắt, thời gian/lượt (ms), số lượt tối đa, tiêu hao vé/thể lực, hệ số thưởng hạng S–D và tỷ lệ rơi vé",
    "system.stamina_ad_reward": "Số thể lực cộng thêm khi xem quảng cáo hồi thể lực trong hộp thoại mua thể lực (server cộng trực tiếp, giới hạn bởi stamina_storage_max)",
    "system.stamina_max": "Ngưỡng thể lực tối đa có thể hồi phục tự nhiên theo thời gian (vẫn có thể nhận vượt ngưỡng từ mua/quảng cáo/đan dược đến stamina_storage_max)",
    "system.stamina_purchase_amount": "Số thể lực nhận được cho mỗi lần mua bằng Ngọc Tiên (Gems) qua RPC purchase_stamina",
    "system.stamina_purchase_prices": "Bảng giá Ngọc Tiên theo từng lượt mua thể lực trong ngày; độ dài mảng đồng thời là số lượt mua tối đa mỗi ngày (hiện 5 lượt: 22→75 Ngọc)",
    "system.stamina_regen_amount": "Lượng thể lực hồi phục tự nhiên sau mỗi chu kỳ stamina_regen_interval_sec (khi thể lực hiện tại thấp hơn stamina_max)",
    "system.stamina_regen_interval_sec": "Chu kỳ thời gian (giây) để tự động hồi 1 lần thể lực (stamina_regen_amount) theo đồng hồ server UTC (300 giây = 5 phút)",
    "system.stamina_storage_max": "Trần tích trữ thể lực tối đa tuyệt đối khi nhận thêm từ mua bằng Ngọc, xem quảng cáo hoặc dùng đan dược",
    "system.supported_languages": "Danh sách mã ngôn ngữ được công bố hỗ trợ trong bootstrap config cho client (hiện gồm 'vi' và 'en')",
    "system.tower_sweep": "Quy tắc càn quét Tháp Thí Luyện: bật/tắt, thời gian/lượt, số lượt tối đa, tiêu hao (2 thể lực + 1 lượt tháp + 1 vé) và tỷ lệ rơi vé ở Boss cuối",
};

// Called only by the initial seed planner; normal startup creates schema only.
function seedBootstrapDefaults(nk: nkruntime.Nakama): void {
    const defaultSettings: any = {
        system: {
            account_archive_operations: {"schema_version":1,"revision":"unapproved-default","enabled":false,"batch_size":25,"identity_expiry":{"enabled":false,"approval_reference":null,"approved_by":null,"effective_at":null}},
            account_deletion: {"schema_version":2,"revision":"archive-v3-initial","enabled":false,"timezone":"Asia/Ho_Chi_Minh","soft_delete_days":14,"restore_before_deadline_only":true,"identity_release_event":"archive_committed","minimal_user_mode":"retained_tombstone","archive_transition_enabled":false,"gameplay_purge_enabled":false,"retention_key_id":"configure-before-enabling","notice_template_revision":"archive-1","worker":{"scan_interval_seconds":86400,"batch_size":50,"lease_seconds":120,"retry_backoff_seconds":60,"max_attempts":12},"reauth":{"google_max_age_seconds":300,"email_link_ttl_seconds":900},"datasets":[{"id":"gameplay","processor":"account_gameplay_cleanup_v1","trigger":"archive_committed","calendar_months":3},{"id":"player_identity","processor":"protected_identity_archive_v1","trigger":"confirmed_deletion","calendar_months":6},{"id":"billing_transaction","mode":"retain_review_required"},{"id":"minimal_user","mode":"retain_review_required"}]},
            retention_assessment: {schema_version:1,revision:1,enabled:false,minimum_calendar_months:6,trigger:'explicit_service_stop',legal_reviewed:false},
            payment_financials: {schema_version:1,revision:1,enabled:false,batch_size:20,retry_seconds:300,resync_seconds:86400,lookback_days:365},
            account_history: {schema_version:1,revision:1,page_size:10,max_page_size:30,allowed_statuses:['pending','validated','fulfilled','failed','cancelled','expired','voided','granted','verified','consumed'],display_utc_offset_seconds:25200},
            payment_reconciliation: {schema_version:1,revision:1,lookback_days:30,pending_grace_seconds:86400,delivery_grace_seconds:600},
            compliance_policy: {schema_version:1,revision:1,game_id:'thong_thien_lo',min_age:12,guardian_below_age:16,guardian_phone_max_accounts:2,tos_version:'v1.0',provider:'mock',otp_ttl_seconds:300,otp_max_attempts:5,otp_resend_seconds:60,otp_rate_window_seconds:3600,otp_rate_account_max:5,otp_rate_phone_max:5,otp_rate_ip_max:30,lease_seconds:45,warning_seconds:[900,600,300],age_bands:[{below_age:18,per_game_seconds:3600,total_seconds:10800}],notice:'Theo quy định của pháp luật Việt Nam, đạo hữu cần xác thực số điện thoại di động để kích hoạt quyền tham gia trò chơi.'},
            campaign_wave_pressure: {version:1, opening_wave_count:4, opening_count_multiplier:0.85, growth_interval:4, hp_growth:0.05, def_growth:0.05, skill_recovery_growth:0.05},
            feature_unlocks: FEATURE_DEFAULTS,
            realm_milestones: REALM_MILESTONE_DEFAULTS,
            stage_sweep: SWEEP_DEFAULTS,
            tower_sweep: TOWER_SWEEP_DEFAULTS,
            min_app_version: "1.0.57", latest_app_version: "1.0.57",
            store_urls: {android: "https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd", ios: ""},
            supported_languages: ["vi", "en", "zh"], default_language: "vi",
            stamina_regen_interval_sec: 300, stamina_regen_amount: 1,
            // Stamina economy.  Keep every stamina grant server-authoritative.
            stamina_max: 30, stamina_storage_max: 200,
            stamina_ad_reward: 15, stamina_purchase_amount: 15,
            stamina_purchase_prices: [22, 30, 40, 50, 75],
            ads_enabled: false, ads_interval_sec: 120, bonus_pct: 0, payment_enabled: false,
            gameplay_vip: {speed_3x: 3, auto_card_pick: 4},
            rewarded_ads: {
                schema_version: 2,
                placements: {
                    stamina_dialog_ad: {type: "stamina", amount: 15, daily_limit: 3},
                    daily_mission_talisman_fragment_ad: {type: "daily_fragment", amount: 1, daily_limit: 3},
                    card_reroll_ad: {type: "card_reroll", amount: 1, run_limit: 3},
                    combat_revive_ad: {type: "combat_revive", amount: 1, run_limit: 1},
                    stage_reward_x2_ad: {type: "stage_reward_x2", amount: 2, daily_limit: 5},
                    talisman_enhance_charm_ad: {type: "item", amount: 1, item_id: "talisman_enhance_charm", daily_limit: 1},
                    element_enlightenment_charm_ad: {type: "item", amount: 1, item_id: "element_enlightenment_charm", daily_limit: 1},
                    ruins_ticket_ad: {type: "ruins_ticket", amount: 1, weekly_limit: 3}
                },
                daily_mission: {completion_count: 3, fragment_quality: "low"}
            }
        },
        game_play: {
            linh_co_general: {},
            boss_enrage_after_sec: 240, boss_enrage_hero_atk_per_sec: 0.01,
            boss_enrage_atk_pct_per_sec: 0.01, boss_enrage_cc_resist_per_sec: 0.01,
            boss_time_limit_sec: 360,
            regular_wave_warning_sec: 120, regular_wave_warning_delay_sec: 10,
            exp_to_level: [0, 1000, 2228, 5894, 13516, 26718, 47211, 76776, 117254, 170541, 238580, 323359, 426906, 551285, 698596, 870972, 1070576, 1299600, 1560264, 1854813, 2185519, 2554677, 2964606, 3417646, 3916159, 4462528, 5059155, 5708462, 6412889, 7174895, 7996957, 8881567, 9831236, 10848491, 11935873, 13095940, 14331265, 15644436, 17038054, 18514736, 20077111, 21727823, 23469528, 25304896, 27236610, 29267364, 31399865, 33636833, 35980999, 38435105, 41001905],
            element_upgrade_stones: [10, 25, 50, 100, 200]
        }
    };
    const typeOf = (value: any): string => {
        if (typeof value === "boolean") return "bool";
        if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
        if (typeof value === "string") return "string";
        return "json";
    };
    Object.keys(defaultSettings).forEach((module: string) => Object.keys(defaultSettings[module]).forEach((key: string) => {
        const value = defaultSettings[module][key];
        const description = BOOTSTRAP_SETTING_DESCRIPTIONS[`${module}.${key}`] || "Bootstrap setting";
        nk.sqlExec(`INSERT INTO remote_config_settings (module, key, value_type, value, description)
                    VALUES ($1, $2, $3, $4, $5) ON CONFLICT (module, key) DO NOTHING`,
            [module, key, typeOf(value), typeof value === "string" ? value : JSON.stringify(value), description]);
    }));
    nk.sqlExec(`INSERT INTO remote_config_releases
                    (config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
                VALUES (1, $1::jsonb, '1.0.57', '1.0.57', 'https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd', 'system')
                ON CONFLICT (config_version) DO NOTHING`, [JSON.stringify(defaultSettings)]);
    if (typeof seedDefaultLeaderboardRewards === "function") {
        seedDefaultLeaderboardRewards(nk);
    }

    // ── C367: Multi-Language Localization tables ──
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS lang_keys (
            module      TEXT NOT NULL,
            key         TEXT NOT NULL,
            vi          TEXT NOT NULL,
            en          TEXT NOT NULL DEFAULT '',
            zh          TEXT NOT NULL DEFAULT '',
            note        TEXT NOT NULL DEFAULT '',
            updated_by  TEXT NOT NULL DEFAULT '',
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (module, key)
        )
    `, []);
    nk.sqlExec("CREATE INDEX IF NOT EXISTS idx_lang_keys_module ON lang_keys (module)", []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS lang_module_versions (
            locale       TEXT NOT NULL,
            module       TEXT NOT NULL,
            version      INT NOT NULL DEFAULT 1,
            content_hash TEXT NOT NULL DEFAULT '',
            published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (locale, module)
        )
    `, []);
    nk.sqlExec(`
        CREATE TABLE IF NOT EXISTS lang_published_bundles (
            locale       TEXT NOT NULL,
            module       TEXT NOT NULL,
            version      INT NOT NULL DEFAULT 1,
            payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
            published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (locale, module)
        )
    `, []);

}
