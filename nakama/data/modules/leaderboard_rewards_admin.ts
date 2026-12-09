// C135 v2.0.0: Dedicated DB tables, resolution, migration and admin CRUD RPCs for leaderboard rewards.

const LBR_GLOBAL_SERVER_ID = "__global__";

interface LbrBoardDefinition {
    board_id: string;
    display_name: string;
    description: string;
    nakama_board_id: string;
    weekly_scoring_active: boolean;
}

const LBR_BOARD_DEFINITIONS: LbrBoardDefinition[] = [
    {
        board_id: "cultivation_realm",
        display_name: "Tu Vi (Cảnh Giới)",
        description: "Xếp hạng theo cấp độ và tầng cảnh giới tu vi của đạo hữu.",
        nakama_board_id: "cultivation_realm",
        weekly_scoring_active: true,
    },
    {
        board_id: "campaign_stage",
        display_name: "Lịch Duyệt (Vượt Ải)",
        description: "Xếp hạng theo số ải chiến dịch cao nhất đạo hữu đã thông quan.",
        nakama_board_id: "campaign_stage",
        weekly_scoring_active: false,
    },
    {
        board_id: "enlightenment",
        display_name: "Lĩnh Ngộ",
        description: "Điểm tuần theo mức tăng tổng cấp Linh Căn, số node Khai Khiếu và cấp Thần Luân.",
        nakama_board_id: "enlightenment",
        weekly_scoring_active: true,
    },
    {
        board_id: "combat_power",
        display_name: "Chiến Lực (Lực Chiến)",
        description: "Xếp hạng theo tổng lực chiến hiện tại của tướng xuất chiến.",
        nakama_board_id: "combat_power_v2",
        weekly_scoring_active: true,
    },
    {
        board_id: "best_wave",
        display_name: "Đợt Quái Cao Nhất",
        description: "Bảng thành tích đợt quái cao nhất vượt qua trong trận.",
        nakama_board_id: "best_wave",
        weekly_scoring_active: false,
    },
    {
        board_id: "most_kills",
        display_name: "Trảm Yêu Nhiều Nhất",
        description: "Bảng thành tích tổng số yêu ma đã đánh bại.",
        nakama_board_id: "most_kills",
        weekly_scoring_active: false,
    },
    {
        board_id: "total_wins",
        display_name: "Tổng Thắng Trận",
        description: "Bảng thành tích tổng số trận thắng tích lũy.",
        nakama_board_id: "total_wins",
        weekly_scoring_active: false,
    },
];

const LBR_BOARD_IDS: string[] = LBR_BOARD_DEFINITIONS.map((b) => b.board_id);

const LBR_DEFAULT_SEED_ROWS: { id: string; board_id: string; name: string; description: string }[] = [
    {
        id: "00000000-0000-4000-8000-000000000101",
        board_id: "cultivation_realm",
        name: "Mặc định Top 500 — Tu Vi",
        description: "Bảng thưởng mặc định 13 mốc (Top 1–500) cho bảng Cảnh Giới Tu Vi.",
    },
    {
        id: "00000000-0000-4000-8000-000000000104",
        board_id: "enlightenment",
        name: "Mặc định Top 500 — Lĩnh Ngộ",
        description: "Bảng thưởng mặc định 13 mốc (Top 1–500) cho điểm Lĩnh Ngộ tăng trong tuần.",
    },
    {
        id: "00000000-0000-4000-8000-000000000103",
        board_id: "combat_power",
        name: "Mặc định Top 500 — Chiến Lực",
        description: "Bảng thưởng mặc định 13 mốc (Top 1–500) cho bảng Chiến Lực.",
    },
];

function lbrBuildDefaultTiers(): { [boardId: string]: any[] } {
    const ranges: [number, number][] = [
        [1, 1], [2, 2], [3, 3], [4, 4], [5, 5],
        [6, 6], [7, 7], [8, 8], [9, 9], [10, 10],
        [11, 50], [51, 200], [201, 500],
    ];
    const gems = [300, 250, 220, 200, 180, 160, 140, 120, 110, 100, 80, 50, 30];
    const gold = [100000, 90000, 80000, 75000, 70000, 65000, 60000, 55000, 50000, 45000, 35000, 25000, 15000];
    const charms = [3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 0];
    const fragments = [15, 12, 10, 9, 8, 7, 6, 5, 4, 3, 3, 2, 1];
    const fragmentPool: string[] = [];
    for (let i = 1; i <= 15; i++) fragmentPool.push("talisman_fragment_" + i);

    const buildFor = (boardId: string): any[] => {
        return ranges.map((range, idx) => {
            const rewards: any[] = [
                { type: "resource", id: "gems", amount: gems[idx] },
                { type: "resource", id: "gold", amount: gold[idx] },
            ];
            if (boardId === "cultivation_realm" && charms[idx] > 0) {
                rewards.push({ type: "item", id: "element_enlightenment_charm", amount: charms[idx] });
            } else if ((boardId === "campaign_stage" || boardId === "enlightenment") && fragments[idx] > 0) {
                rewards.push({ type: "random_item", pool: fragmentPool.slice(), amount: fragments[idx] });
            } else if (boardId === "combat_power" && charms[idx] > 0) {
                rewards.push({ type: "item", id: "talisman_enhance_charm", amount: charms[idx] });
            }
            return { from: range[0], to: range[1], rewards };
        });
    };

    return {
        cultivation_realm: buildFor("cultivation_realm"),
        campaign_stage: buildFor("campaign_stage"),
        enlightenment: buildFor("enlightenment"),
        combat_power: buildFor("combat_power"),
    };
}

const LBR_DEFAULT_TIERS_BY_BOARD = lbrBuildDefaultTiers();

function lbrParseJsonb(val: any): any {
    if (typeof parseJsonb === "function") return parseJsonb(val);
    if (val === null || val === undefined) return null;
    if (typeof val === "string") {
        try { return JSON.parse(val); } catch (_e) { return val; }
    }
    const isByteView = typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(val);
    if (Array.isArray(val) || isByteView) {
        const bytes: number[] = Array.isArray(val) ? val : Array.prototype.slice.call(val);
        if (bytes.length > 0 && typeof bytes[0] === "number") {
            try {
                let s = "";
                for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
                return JSON.parse(decodeURIComponent(escape(s)));
            } catch (_e) {
                return val;
            }
        }
    }
    return val;
}

function lbrIsConfigAdmin(ctx: nkruntime.Context): boolean {
    if (typeof isConfigAdmin === "function") return isConfigAdmin(ctx);
    const uid = String(ctx && ctx.userId || "").trim().toLowerCase();
    if (!uid) return false;
    const allowed = String(ctx && ctx.env && ctx.env.CONFIG_ADMIN_USER_ID || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0);
    return allowed.indexOf(uid) >= 0;
}

function lbrRequireAdmin(ctx: nkruntime.Context): void {
    if (!ctx || !ctx.userId) throw { message: "Authentication required", code: 16 };
    if (!lbrIsConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
}

function lbrError(code: number, message: string): string {
    return JSON.stringify({ success: false, code, message });
}

function lbrValidUuid(val: any): boolean {
    return typeof val === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

function lbrValidBoardId(val: any): boolean {
    return typeof val === "string" && LBR_BOARD_IDS.indexOf(val) >= 0;
}

function lbrValidServerIdSyntax(val: any): boolean {
    return val === LBR_GLOBAL_SERVER_ID || (typeof val === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(val));
}

function lbrParseRevision(val: any): string | null {
    if (typeof val === "number" && Number.isSafeInteger(val) && val >= 1) return String(val);
    if (typeof val === "string" && /^[1-9][0-9]{0,17}$/.test(val.trim())) return val.trim();
    return null;
}

function lbrParseIsoDate(val: any): string | null {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed || !/([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)) return null;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
}

function lbrAssertServerExists(nk: nkruntime.Nakama, serverId: string): string | null {
    if (serverId === LBR_GLOBAL_SERVER_ID) return null;
    if (!lbrValidServerIdSyntax(serverId)) return "Mã máy chủ không hợp lệ.";
    try {
        const reg = nk.sqlQuery("SELECT to_regclass('game_servers')::TEXT AS reg", []);
        if (!reg.length || !reg[0].reg) return null;
        const rows = nk.sqlQuery(
            "SELECT server_id, status FROM game_servers WHERE server_id = $1",
            [serverId]
        );
        if (!rows.length || rows[0].status === "deleted" || rows[0].status === "failed") {
            return "Máy chủ '" + serverId + "' không tồn tại hoặc đã bị xóa.";
        }
    } catch (_e) {
        return null;
    }
    return null;
}

function lbrNormalizeAndValidateTiers(rawTiers: any): { tiers?: any[]; error?: string } {
    if (!Array.isArray(rawTiers) || rawTiers.length < 1 || rawTiers.length > 50) {
        return { error: "Danh sách mốc hạng phải có từ 1 đến 50 mốc." };
    }
    const normalized: any[] = [];
    for (let i = 0; i < rawTiers.length; i++) {
        const t = rawTiers[i];
        if (!t || typeof t !== "object" || Array.isArray(t)) {
            return { error: "Mốc hạng thứ " + (i + 1) + " không hợp lệ." };
        }
        const from = Number(t.from);
        const to = Number(t.to);
        if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to > 100000) {
            return { error: "Mốc hạng thứ " + (i + 1) + " phải thỏa 1 <= from <= to <= 100000." };
        }
        if (!Array.isArray(t.rewards) || t.rewards.length < 1 || t.rewards.length > 12) {
            return { error: "Mốc hạng [" + from + "-" + to + "] phải có từ 1 đến 12 phần thưởng." };
        }
        const rewards: any[] = [];
        for (let j = 0; j < t.rewards.length; j++) {
            const r = t.rewards[j];
            if (!r || typeof r !== "object" || Array.isArray(r)) {
                return { error: "Phần thưởng #" + (j + 1) + " ở mốc [" + from + "-" + to + "] không hợp lệ." };
            }
            const amount = Number(r.amount);
            if (r.type === "resource") {
                const resId = String(r.id || "");
                if (resId !== "gems" && resId !== "gold") {
                    return { error: "Tài nguyên ở mốc [" + from + "-" + to + "] chỉ hỗ trợ 'gems' hoặc 'gold'." };
                }
                if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) {
                    return { error: "Số lượng tài nguyên ở mốc [" + from + "-" + to + "] phải từ 1 đến 10,000,000." };
                }
                rewards.push({ type: "resource", id: resId, amount });
            } else if (r.type === "item") {
                const itemId = typeof r.id === "string" ? r.id.trim() : "";
                if (!/^[a-z0-9_]{1,100}$/.test(itemId)) {
                    return { error: "Mã vật phẩm không hợp lệ ở mốc [" + from + "-" + to + "]." };
                }
                if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000) {
                    return { error: "Số lượng vật phẩm ở mốc [" + from + "-" + to + "] phải từ 1 đến 1,000." };
                }
                rewards.push({ type: "item", id: itemId, amount });
            } else if (r.type === "random_item") {
                if (!Array.isArray(r.pool) || r.pool.length < 1 || r.pool.length > 128) {
                    return { error: "Bể ngẫu nhiên ở mốc [" + from + "-" + to + "] phải có từ 1 đến 128 vật phẩm." };
                }
                const seen: { [id: string]: boolean } = {};
                const pool: string[] = [];
                for (let k = 0; k < r.pool.length; k++) {
                    const pid = typeof r.pool[k] === "string" ? r.pool[k].trim() : "";
                    if (!/^[a-z0-9_]{1,100}$/.test(pid)) {
                        return { error: "Mã vật phẩm trong bể ngẫu nhiên ở mốc [" + from + "-" + to + "] không hợp lệ." };
                    }
                    if (seen[pid]) {
                        return { error: "Bể ngẫu nhiên ở mốc [" + from + "-" + to + "] bị trùng mã vật phẩm '" + pid + "'." };
                    }
                    seen[pid] = true;
                    pool.push(pid);
                }
                if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000) {
                    return { error: "Số lượng random_item ở mốc [" + from + "-" + to + "] phải từ 1 đến 1,000." };
                }
                rewards.push({ type: "random_item", pool, amount });
            } else {
                return { error: "Loại phần thưởng '" + String(r.type || "") + "' không được hỗ trợ." };
            }
        }
        normalized.push({ from, to, rewards });
    }

    normalized.sort((a, b) => (a.from - b.from) || (a.to - b.to));
    for (let i = 1; i < normalized.length; i++) {
        if (normalized[i].from <= normalized[i - 1].to) {
            return {
                error: "Khoảng hạng bị chồng lấn giữa [" +
                    normalized[i - 1].from + "-" + normalized[i - 1].to +
                    "] và [" + normalized[i].from + "-" + normalized[i].to + "].",
            };
        }
    }
    return { tiers: normalized };
}

function lbrFindMissingItems(nk: nkruntime.Nakama, tiers: any[]): string[] {
    const unique: { [id: string]: boolean } = {};
    const ids: string[] = [];
    for (let i = 0; i < tiers.length; i++) {
        const rewards = tiers[i].rewards || [];
        for (let j = 0; j < rewards.length; j++) {
            const reward = rewards[j];
            if (reward.type === "item") {
                if (!unique[reward.id]) { unique[reward.id] = true; ids.push(reward.id); }
            } else if (reward.type === "random_item" && Array.isArray(reward.pool)) {
                for (let k = 0; k < reward.pool.length; k++) {
                    const pid = reward.pool[k];
                    if (!unique[pid]) { unique[pid] = true; ids.push(pid); }
                }
            }
        }
    }
    if (!ids.length) return [];
    const foundRows = nk.sqlQuery(
        "SELECT id FROM game_items WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))",
        [JSON.stringify(ids)]
    );
    const foundMap: { [id: string]: boolean } = {};
    for (let i = 0; i < foundRows.length; i++) foundMap[String(foundRows[i].id)] = true;
    return ids.filter((id) => !foundMap[id]);
}

function lbrEnsureTables(nk: nkruntime.Nakama): void {
    const statements = [
        `CREATE TABLE IF NOT EXISTS leaderboard_reward_lists (
            id              UUID PRIMARY KEY,
            server_id       TEXT NOT NULL DEFAULT '__global__',
            board_id        TEXT NOT NULL CHECK (board_id IN (
                'cultivation_realm', 'campaign_stage', 'enlightenment', 'combat_power',
                'best_wave', 'most_kills', 'total_wins'
            )),
            name            TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
            description     TEXT NOT NULL DEFAULT '',
            active_date     TIMESTAMPTZ NOT NULL,
            enabled         BOOLEAN NOT NULL DEFAULT TRUE,
            claim_days      INT NOT NULL DEFAULT 30 CHECK (claim_days BETWEEN 1 AND 90),
            tiers           JSONB NOT NULL DEFAULT '[]'::jsonb,
            revision        BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
            created_by      TEXT NOT NULL DEFAULT 'system',
            updated_by      TEXT NOT NULL DEFAULT 'system',
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `ALTER TABLE leaderboard_reward_lists DROP CONSTRAINT IF EXISTS leaderboard_reward_lists_board_id_check`,
        `ALTER TABLE leaderboard_reward_lists ADD CONSTRAINT leaderboard_reward_lists_board_id_check CHECK (board_id IN (
            'cultivation_realm','campaign_stage','enlightenment','combat_power','best_wave','most_kills','total_wins'))`,
        `CREATE INDEX IF NOT EXISTS leaderboard_reward_lists_resolve_idx
            ON leaderboard_reward_lists (server_id, board_id, enabled, active_date DESC, updated_at DESC, id DESC)`,
        `CREATE TABLE IF NOT EXISTS leaderboard_reward_audit (
            id              BIGSERIAL PRIMARY KEY,
            list_id         UUID,
            server_id       TEXT NOT NULL,
            board_id        TEXT NOT NULL,
            actor           TEXT NOT NULL,
            action          TEXT NOT NULL,
            details         JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS leaderboard_reward_audit_lookup_idx
            ON leaderboard_reward_audit (server_id, board_id, created_at DESC)`,
    ];
    for (let i = 0; i < statements.length; i++) {
        nk.sqlExec(statements[i], []);
    }
}

function migrateLegacyLeaderboardRewards(nk: nkruntime.Nakama, logger?: nkruntime.Logger): void {
    const done = nk.sqlQuery(
        "SELECT 1 FROM leaderboard_reward_audit WHERE action = 'legacy_migration' LIMIT 1",
        []
    );
    if (done.length > 0) return;

    const existingCount = nk.sqlQuery("SELECT COUNT(*)::INT AS c FROM leaderboard_reward_lists", []);
    if (existingCount.length > 0 && Number(existingCount[0].c || 0) > 0) {
        try {
            nk.sqlExec("DELETE FROM remote_config_settings WHERE module = 'system' AND key = 'leaderboard_rewards'", []);
        } catch (_e) { }
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
             VALUES (NULL, $1, '__all__', 'system', 'legacy_migration', $2::jsonb)`,
            [LBR_GLOBAL_SERVER_ID, JSON.stringify({ skipped: true, reason: "table_already_populated" })]
        );
        return;
    }

    let legacyCfg: any = null;
    try {
        const relRows = nk.sqlQuery(
            "SELECT snapshot->'system'->'leaderboard_rewards' AS cfg FROM remote_config_releases ORDER BY config_version DESC LIMIT 1",
            []
        );
        if (relRows.length > 0 && relRows[0].cfg !== null && relRows[0].cfg !== undefined) {
            legacyCfg = lbrParseJsonb(relRows[0].cfg);
        }
    } catch (_e) { }

    if (!legacyCfg) {
        try {
            const setRows = nk.sqlQuery(
                "SELECT value FROM remote_config_settings WHERE module = 'system' AND key = 'leaderboard_rewards' LIMIT 1",
                []
            );
            if (setRows.length > 0 && setRows[0].value) {
                legacyCfg = JSON.parse(String(setRows[0].value));
            }
        } catch (_e) { }
    }

    if (!legacyCfg || typeof legacyCfg !== "object" || !legacyCfg.boards || typeof legacyCfg.boards !== "object") {
        return;
    }

    const globalEnabled = legacyCfg.enabled !== false;
    const rawClaimDays = Number(legacyCfg.claim_days || 30);
    const claimDays = Number.isSafeInteger(rawClaimDays) && rawClaimDays >= 1 && rawClaimDays <= 90 ? rawClaimDays : 30;
    const migratedBoards: string[] = [];

    for (let i = 0; i < LBR_BOARD_DEFINITIONS.length; i++) {
        const def = LBR_BOARD_DEFINITIONS[i];
        const boardCfg = legacyCfg.boards[def.board_id];
        if (!boardCfg || !Array.isArray(boardCfg.tiers) || !boardCfg.tiers.length) continue;
        const checked = lbrNormalizeAndValidateTiers(boardCfg.tiers);
        if (!checked.tiers) continue;

        const listId = nk.uuidv4();
        const isEnabled = globalEnabled && Boolean(boardCfg.enabled !== false);
        const listName = "Mặc định (di chuyển từ System Config) — " + def.display_name;
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_lists
                (id, server_id, board_id, name, description, active_date, enabled, claim_days, tiers, revision, created_by, updated_by)
             VALUES ($1::UUID, $2, $3, $4, $5, '2025-01-01T00:00:00Z'::TIMESTAMPTZ, $6, $7, $8::JSONB, 1, 'migration', 'migration')`,
            [
                listId,
                LBR_GLOBAL_SERVER_ID,
                def.board_id,
                listName.slice(0, 120),
                "Dữ liệu di chuyển tự động từ system.leaderboard_rewards.",
                isEnabled,
                claimDays,
                JSON.stringify(checked.tiers),
            ]
        );
        migratedBoards.push(def.board_id);
    }

    try {
        nk.sqlExec("DELETE FROM remote_config_settings WHERE module = 'system' AND key = 'leaderboard_rewards'", []);
    } catch (_e) { }

    nk.sqlExec(
        `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
         VALUES (NULL, $1, '__all__', 'system', 'legacy_migration', $2::jsonb)`,
        [LBR_GLOBAL_SERVER_ID, JSON.stringify({ migrated_boards: migratedBoards })]
    );
    if (logger && logger.info) {
        logger.info("Migrated legacy system.leaderboard_rewards to leaderboard_reward_lists: " + migratedBoards.join(", "));
    }
}

function createLeaderboardRewardTables(nk: nkruntime.Nakama, logger?: nkruntime.Logger): void {
    lbrEnsureTables(nk);
    migrateLegacyLeaderboardRewards(nk, logger);
}

function seedDefaultLeaderboardRewards(nk: nkruntime.Nakama): void {
    lbrEnsureTables(nk);
    for (let i = 0; i < LBR_DEFAULT_SEED_ROWS.length; i++) {
        const meta = LBR_DEFAULT_SEED_ROWS[i];
        const tiers = LBR_DEFAULT_TIERS_BY_BOARD[meta.board_id] || [];
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_lists
                (id, server_id, board_id, name, description, active_date, enabled, claim_days, tiers, revision, created_by, updated_by)
             SELECT $1::UUID, '__global__', $2, $3, $4, '2025-01-01T00:00:00Z'::TIMESTAMPTZ, TRUE, 30, $5::JSONB, 1, 'system', 'system'
             WHERE NOT EXISTS (SELECT 1 FROM leaderboard_reward_lists WHERE server_id = '__global__' AND board_id = $2)
               AND NOT EXISTS (SELECT 1 FROM leaderboard_reward_audit WHERE action IN ('seed_defaults', 'legacy_migration'))`,
            [meta.id, meta.board_id, meta.name, meta.description, JSON.stringify(tiers)]
        );
    }
    // A deployed legacy catalog already has seed_defaults audit; add the new
    // board once without changing its existing reward rows or frozen periods.
    const enlightenment = LBR_DEFAULT_SEED_ROWS.find((row) => row.board_id === "enlightenment")!;
    nk.sqlExec(
        `INSERT INTO leaderboard_reward_lists
            (id, server_id, board_id, name, description, active_date, enabled, claim_days, tiers, revision, created_by, updated_by)
         SELECT $1::UUID, '__global__', $2, $3, $4, '2025-01-01T00:00:00Z'::TIMESTAMPTZ, TRUE, 30, $5::JSONB, 1, 'system', 'system'
         WHERE NOT EXISTS (SELECT 1 FROM leaderboard_reward_lists WHERE server_id='__global__' AND board_id=$2)`,
        [enlightenment.id, enlightenment.board_id, enlightenment.name, enlightenment.description,
            JSON.stringify(LBR_DEFAULT_TIERS_BY_BOARD.enlightenment)]
    );
    nk.sqlExec(
        `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
         SELECT NULL, '__global__', '__all__', 'system', 'seed_defaults', '{"seeded":true}'::jsonb
         WHERE NOT EXISTS (SELECT 1 FROM leaderboard_reward_audit WHERE action = 'seed_defaults')`,
        []
    );
}

function resolveLeaderboardRewardsConfig(nk: nkruntime.Nakama, serverId?: string): { config: any; version: number } {
    const targetServer = serverId && String(serverId).trim() ? String(serverId).trim() : LBR_GLOBAL_SERVER_ID;
    const rows = nk.sqlQuery(
        `WITH ranked AS (
            SELECT
                id::TEXT AS list_id,
                server_id,
                board_id,
                name,
                EXTRACT(EPOCH FROM active_date) * 1000 AS active_date_ms,
                claim_days,
                tiers,
                revision,
                ROW_NUMBER() OVER (
                    PARTITION BY board_id
                    ORDER BY
                        CASE WHEN server_id = $1 THEN 0 ELSE 1 END ASC,
                        active_date DESC,
                        updated_at DESC,
                        id DESC
                ) AS rn
            FROM leaderboard_reward_lists
            WHERE enabled = TRUE
              AND active_date < clock_timestamp()
              AND server_id IN ($1, '__global__')
        )
        SELECT list_id, server_id, board_id, name, active_date_ms, claim_days, tiers, revision
        FROM ranked
        WHERE rn = 1`,
        [targetServer]
    );

    if (!rows || !rows.length) return { config: null, version: 0 };

    const boards: { [boardId: string]: any } = {};
    let maxVersion = 0;
    let defaultClaimDays = 30;
    let firstClaimCaptured = false;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const boardId = String(row.board_id);
        const tiers = lbrParseJsonb(row.tiers);
        if (!Array.isArray(tiers) || !tiers.length) continue;
        const claimDays = Number(row.claim_days || 30);
        const rev = Number(row.revision || 1);
        if (!firstClaimCaptured) {
            defaultClaimDays = claimDays;
            firstClaimCaptured = true;
        }
        if (rev > maxVersion) maxVersion = rev;
        boards[boardId] = {
            enabled: true,
            claim_days: claimDays,
            tiers,
            source_list_id: String(row.list_id),
            source_list_name: String(row.name),
            source_server_id: String(row.server_id),
            source_active_date_ms: Math.floor(Number(row.active_date_ms || 0)),
            source_revision: String(row.revision || "1"),
        };
    }
    // Legacy rows remain available to claims through their frozen period config.
    // Never re-enable campaign_stage in a newly opened period if enlightenment is disabled.
    delete boards.campaign_stage;

    if (!Object.keys(boards).length) return { config: null, version: 0 };

    return {
        config: {
            schema_version: 2,
            enabled: true,
            claim_days: defaultClaimDays,
            boards,
        },
        version: maxVersion > 0 ? maxVersion : 1,
    };
}

function lbrMaxRank(tiers: any[]): number {
    let maxRank = 0;
    for (let i = 0; i < tiers.length; i++) {
        const to = Number(tiers[i] && tiers[i].to || 0);
        if (to > maxRank) maxRank = to;
    }
    return maxRank;
}

function lbrComputeStatus(row: any, activeListIdForScope: string | null): string {
    if (!row.enabled) return "disabled";
    if (row.is_scheduled) return "scheduled";
    if (activeListIdForScope && String(row.id) === activeListIdForScope) return "active";
    return "superseded";
}

function lbrFormatDetail(row: any, activeListIdForScope: string | null): any {
    const tiers = lbrParseJsonb(row.tiers);
    const safeTiers = Array.isArray(tiers) ? tiers : [];
    const status = lbrComputeStatus(row, activeListIdForScope);
    return {
        id: String(row.id),
        server_id: String(row.server_id),
        board_id: String(row.board_id),
        name: String(row.name),
        description: String(row.description || ""),
        active_date: String(row.active_date),
        enabled: Boolean(row.enabled),
        claim_days: Number(row.claim_days),
        tiers: safeTiers,
        tier_count: safeTiers.length,
        max_rank: lbrMaxRank(safeTiers),
        status,
        is_effective: status === "active",
        revision: String(row.revision),
        created_by: String(row.created_by || ""),
        updated_by: String(row.updated_by || ""),
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
    };
}

function lbrFetchListRowWithStatus(nk: nkruntime.Nakama, id: string): { detail: any; server_time_ms: string } | null {
    const rows = nk.sqlQuery(
        `SELECT
            id::TEXT AS id,
            server_id,
            board_id,
            name,
            description,
            to_char(active_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS active_date,
            enabled,
            claim_days,
            tiers,
            revision::TEXT AS revision,
            created_by,
            updated_by,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
            (active_date >= clock_timestamp()) AS is_scheduled,
            (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::BIGINT::TEXT AS server_time_ms
         FROM leaderboard_reward_lists
         WHERE id = $1::UUID`,
        [id]
    );
    if (!rows.length) return null;
    const row = rows[0];
    const activeRows = nk.sqlQuery(
        `SELECT id::TEXT AS active_id
         FROM leaderboard_reward_lists
         WHERE server_id = $1 AND board_id = $2 AND enabled = TRUE AND active_date < clock_timestamp()
         ORDER BY active_date DESC, updated_at DESC, id DESC
         LIMIT 1`,
        [row.server_id, row.board_id]
    );
    const activeId = activeRows.length ? String(activeRows[0].active_id) : null;
    return {
        detail: lbrFormatDetail(row, activeId),
        server_time_ms: String(row.server_time_ms || Date.now()),
    };
}

function lbrListAvailableServers(nk: nkruntime.Nakama): any[] {
    const servers: any[] = [
        {
            server_id: LBR_GLOBAL_SERVER_ID,
            display_name: "Mặc định toàn cụm",
            status: "open",
            generation: 1,
            is_global: true,
        },
    ];
    try {
        const reg = nk.sqlQuery("SELECT to_regclass('game_servers')::TEXT AS reg", []);
        if (!reg.length || !reg[0].reg) return servers;
        const rows = nk.sqlQuery(
            `SELECT server_id, display_name, status, generation
             FROM game_servers
             WHERE status NOT IN ('deleted', 'failed')
             ORDER BY created_at DESC, server_id ASC`,
            []
        );
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            servers.push({
                server_id: String(r.server_id),
                display_name: String(r.display_name || r.server_id),
                status: String(r.status || "open"),
                generation: Number(r.generation || 1),
                is_global: false,
            });
        }
    } catch (_e) { }
    return servers;
}

function rpcAdminLeaderboardRewardList(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    lbrRequireAdmin(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return lbrError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return lbrError(400, "Payload phải là JSON object.");

    const selectedServerId = req.server_id !== undefined && req.server_id !== "" ? String(req.server_id) : LBR_GLOBAL_SERVER_ID;
    const serverErr = lbrAssertServerExists(nk, selectedServerId);
    if (serverErr) return lbrError(404, serverErr);

    const filterBoardId = req.board_id !== undefined && req.board_id !== "" ? String(req.board_id) : "";
    if (filterBoardId && !lbrValidBoardId(filterBoardId)) {
        return lbrError(400, "Board '" + filterBoardId + "' không hợp lệ.");
    }

    const servers = lbrListAvailableServers(nk);
    const nowRows = nk.sqlQuery("SELECT (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::BIGINT::TEXT AS server_time_ms", []);
    const serverTimeMs = nowRows.length ? String(nowRows[0].server_time_ms) : String(Date.now());

    // Fetch all lists for selected server (ordered newest active_date first)
    const rows = nk.sqlQuery(
        `SELECT
            id::TEXT AS id,
            server_id,
            board_id,
            name,
            description,
            to_char(active_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS active_date,
            enabled,
            claim_days,
            tiers,
            revision::TEXT AS revision,
            created_by,
            updated_by,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
            (enabled AND active_date < clock_timestamp()) AS is_eligible,
            (active_date >= clock_timestamp()) AS is_scheduled
         FROM leaderboard_reward_lists
         WHERE server_id = $1
         ORDER BY active_date DESC, updated_at DESC, id DESC`,
        [selectedServerId]
    );

    // Determine effective active list per board strictly within selected_server_id
    const scopedActiveByBoard: { [boardId: string]: string } = {};
    const listCountByBoard: { [boardId: string]: number } = {};
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const bId = String(r.board_id);
        listCountByBoard[bId] = (listCountByBoard[bId] || 0) + 1;
        if (r.is_eligible && !scopedActiveByBoard[bId]) {
            scopedActiveByBoard[bId] = String(r.id);
        }
    }

    // Resolve cluster/server effective lists (with __global__ fallback) for per-board summary
    const effectiveRows = nk.sqlQuery(
        `WITH ranked AS (
            SELECT
                id::TEXT AS id,
                server_id,
                board_id,
                name,
                to_char(active_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS active_date,
                claim_days,
                tiers,
                ROW_NUMBER() OVER (
                    PARTITION BY board_id
                    ORDER BY
                        CASE WHEN server_id = $1 THEN 0 ELSE 1 END ASC,
                        active_date DESC,
                        updated_at DESC,
                        id DESC
                ) AS rn
            FROM leaderboard_reward_lists
            WHERE enabled = TRUE
              AND active_date < clock_timestamp()
              AND server_id IN ($1, '__global__')
        )
        SELECT id, server_id, board_id, name, active_date, claim_days, tiers
        FROM ranked
        WHERE rn = 1`,
        [selectedServerId]
    );

    const effectiveByBoard: { [boardId: string]: any } = {};
    for (let i = 0; i < effectiveRows.length; i++) {
        const er = effectiveRows[i];
        effectiveByBoard[String(er.board_id)] = er;
    }

    const boards = LBR_BOARD_DEFINITIONS.map((def) => {
        const eff = effectiveByBoard[def.board_id];
        const effTiers = eff ? lbrParseJsonb(eff.tiers) : [];
        const safeEffTiers = Array.isArray(effTiers) ? effTiers : [];
        const activeServerId = eff ? String(eff.server_id) : null;
        return {
            board_id: def.board_id,
            display_name: def.display_name,
            description: def.description,
            nakama_board_id: def.nakama_board_id,
            weekly_scoring_active: def.weekly_scoring_active,
            list_count: listCountByBoard[def.board_id] || 0,
            active_list_id: eff ? String(eff.id) : null,
            active_list_name: eff ? String(eff.name) : null,
            active_server_id: activeServerId,
            active_date: eff ? String(eff.active_date) : null,
            active_claim_days: eff ? Number(eff.claim_days) : null,
            active_tier_count: safeEffTiers.length,
            active_max_rank: lbrMaxRank(safeEffTiers),
            is_inheriting_global: selectedServerId !== LBR_GLOBAL_SERVER_ID && activeServerId === LBR_GLOBAL_SERVER_ID,
        };
    });

    const lists: any[] = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const bId = String(r.board_id);
        if (filterBoardId && bId !== filterBoardId) continue;
        const tiers = lbrParseJsonb(r.tiers);
        const safeTiers = Array.isArray(tiers) ? tiers : [];
        const status = lbrComputeStatus(r, scopedActiveByBoard[bId] || null);
        lists.push({
            id: String(r.id),
            server_id: String(r.server_id),
            board_id: bId,
            name: String(r.name),
            description: String(r.description || ""),
            active_date: String(r.active_date),
            enabled: Boolean(r.enabled),
            claim_days: Number(r.claim_days),
            tier_count: safeTiers.length,
            max_rank: lbrMaxRank(safeTiers),
            status,
            is_effective: status === "active",
            revision: String(r.revision),
            created_by: String(r.created_by || ""),
            updated_by: String(r.updated_by || ""),
            created_at: String(r.created_at),
            updated_at: String(r.updated_at),
        });
    }

    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: serverTimeMs,
            selected_server_id: selectedServerId,
            servers,
            boards,
            lists,
        },
    });
}

function rpcAdminLeaderboardRewardGet(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    lbrRequireAdmin(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return lbrError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || !lbrValidUuid(req.id)) {
        return lbrError(400, "Mã danh sách thưởng (UUID) không hợp lệ.");
    }
    const found = lbrFetchListRowWithStatus(nk, String(req.id).trim());
    if (!found) return lbrError(404, "Không tìm thấy danh sách thưởng.");
    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: found.server_time_ms,
            item: found.detail,
        },
    });
}

function rpcAdminLeaderboardRewardSave(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    lbrRequireAdmin(ctx);
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return lbrError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return lbrError(400, "Payload phải là JSON object.");
    }

    const isUpdate = req.id !== undefined && req.id !== null && String(req.id).trim() !== "";
    let listId = "";
    let expectedRevision: string | null = null;
    if (isUpdate) {
        if (!lbrValidUuid(req.id)) return lbrError(400, "Mã danh sách thưởng (UUID) không hợp lệ.");
        listId = String(req.id).trim();
        expectedRevision = lbrParseRevision(req.expected_revision);
        if (!expectedRevision) return lbrError(400, "Thiếu expected_revision hợp lệ khi cập nhật.");
    }

    const serverId = typeof req.server_id === "string" ? req.server_id.trim() : "";
    const serverErr = lbrAssertServerExists(nk, serverId);
    if (serverErr) return lbrError(422, serverErr);

    const boardId = typeof req.board_id === "string" ? req.board_id.trim() : "";
    if (!lbrValidBoardId(boardId)) return lbrError(422, "Mã bảng xếp hạng không hợp lệ.");

    const name = typeof req.name === "string" ? req.name.trim() : "";
    if (!name || name.length > 120) return lbrError(422, "Tên danh sách thưởng phải dài từ 1 đến 120 ký tự.");

    const description = typeof req.description === "string" ? req.description.trim() : "";
    if (description.length > 500) return lbrError(422, "Mô tả không được vượt quá 500 ký tự.");

    const activeDateIso = lbrParseIsoDate(req.active_date);
    if (!activeDateIso) return lbrError(422, "Thời điểm hiệu lực (active_date) phải là chuỗi ISO 8601 có múi giờ.");

    if (typeof req.enabled !== "boolean") return lbrError(422, "Trạng thái enabled phải là boolean.");

    const claimDays = Number(req.claim_days);
    if (!Number.isSafeInteger(claimDays) || claimDays < 1 || claimDays > 90) {
        return lbrError(422, "Hạn nhận thưởng (claim_days) phải từ 1 đến 90 ngày.");
    }

    const tierCheck = lbrNormalizeAndValidateTiers(req.tiers);
    if (!tierCheck.tiers) return lbrError(422, tierCheck.error || "Mốc hạng không hợp lệ.");

    const missingItems = lbrFindMissingItems(nk, tierCheck.tiers);
    if (missingItems.length > 0) {
        return lbrError(422, "Vật phẩm không tồn tại trong catalog: " + missingItems.join(", "));
    }

    const actor = String(ctx.userId || "admin");

    if (!isUpdate) {
        listId = nk.uuidv4();
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_lists
                (id, server_id, board_id, name, description, active_date, enabled, claim_days, tiers, revision, created_by, updated_by)
             VALUES ($1::UUID, $2, $3, $4, $5, $6::TIMESTAMPTZ, $7, $8, $9::JSONB, 1, $10, $10)`,
            [
                listId,
                serverId,
                boardId,
                name,
                description,
                activeDateIso,
                req.enabled,
                claimDays,
                JSON.stringify(tierCheck.tiers),
                actor,
            ]
        );
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
             VALUES ($1::UUID, $2, $3, $4, 'create', $5::JSONB)`,
            [
                listId,
                serverId,
                boardId,
                actor,
                JSON.stringify({ name, active_date: activeDateIso, enabled: req.enabled, claim_days: claimDays, tier_count: tierCheck.tiers.length }),
            ]
        );
    } else {
        const beforeRows = nk.sqlQuery(
            "SELECT server_id, board_id, revision::TEXT AS revision FROM leaderboard_reward_lists WHERE id = $1::UUID",
            [listId]
        );
        if (!beforeRows.length) return lbrError(404, "Không tìm thấy danh sách thưởng để cập nhật.");
        if (String(beforeRows[0].revision) !== expectedRevision) {
            return lbrError(409, "Danh sách thưởng vừa được người khác cập nhật. Vui lòng tải lại trước khi lưu.");
        }
        const updated = nk.sqlQuery(
            `UPDATE leaderboard_reward_lists
             SET server_id = $3,
                 board_id = $4,
                 name = $5,
                 description = $6,
                 active_date = $7::TIMESTAMPTZ,
                 enabled = $8,
                 claim_days = $9,
                 tiers = $10::JSONB,
                 revision = revision + 1,
                 updated_at = NOW(),
                 updated_by = $11
             WHERE id = $1::UUID AND revision = $2::BIGINT
             RETURNING id::TEXT AS id, revision::TEXT AS revision`,
            [
                listId,
                expectedRevision,
                serverId,
                boardId,
                name,
                description,
                activeDateIso,
                req.enabled,
                claimDays,
                JSON.stringify(tierCheck.tiers),
                actor,
            ]
        );
        if (!updated.length) {
            return lbrError(409, "Danh sách thưởng vừa thay đổi. Vui lòng tải lại và thử lại.");
        }
        nk.sqlExec(
            `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
             VALUES ($1::UUID, $2, $3, $4, 'update', $5::JSONB)`,
            [
                listId,
                serverId,
                boardId,
                actor,
                JSON.stringify({
                    name,
                    active_date: activeDateIso,
                    enabled: req.enabled,
                    claim_days: claimDays,
                    tier_count: tierCheck.tiers.length,
                    new_revision: String(updated[0].revision),
                }),
            ]
        );
    }

    const saved = lbrFetchListRowWithStatus(nk, listId);
    if (!saved) return lbrError(500, "Không thể đọc lại danh sách thưởng sau khi lưu.");
    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: saved.server_time_ms,
            item: saved.detail,
        },
    });
}

function rpcAdminLeaderboardRewardDelete(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    lbrRequireAdmin(ctx);
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return lbrError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || !lbrValidUuid(req.id)) {
        return lbrError(400, "Mã danh sách thưởng (UUID) không hợp lệ.");
    }
    const listId = String(req.id).trim();
    const expectedRevision = lbrParseRevision(req.expected_revision);
    if (!expectedRevision) return lbrError(400, "Thiếu expected_revision hợp lệ khi xóa.");
    const reason = typeof req.reason === "string" ? req.reason.trim().slice(0, 300) : "";

    const existing = nk.sqlQuery(
        "SELECT id::TEXT AS id, server_id, board_id, name, revision::TEXT AS revision FROM leaderboard_reward_lists WHERE id = $1::UUID",
        [listId]
    );
    if (!existing.length) return lbrError(404, "Không tìm thấy danh sách thưởng để xóa.");
    if (String(existing[0].revision) !== expectedRevision) {
        return lbrError(409, "Danh sách thưởng vừa thay đổi. Vui lòng tải lại trước khi xóa.");
    }

    const deleted = nk.sqlQuery(
        `DELETE FROM leaderboard_reward_lists
         WHERE id = $1::UUID AND revision = $2::BIGINT
         RETURNING id::TEXT AS id, server_id, board_id, name`,
        [listId, expectedRevision]
    );
    if (!deleted.length) return lbrError(409, "Xung đột phiên bản khi xóa danh sách thưởng.");

    nk.sqlExec(
        `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
         VALUES ($1::UUID, $2, $3, $4, 'delete', $5::JSONB)`,
        [
            listId,
            String(deleted[0].server_id),
            String(deleted[0].board_id),
            String(ctx.userId || "admin"),
            JSON.stringify({ name: String(deleted[0].name), deleted_revision: expectedRevision, reason }),
        ]
    );

    return JSON.stringify({
        success: true,
        data: { deleted_id: String(deleted[0].id) },
    });
}

function rpcAdminLeaderboardRewardClone(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    lbrRequireAdmin(ctx);
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return lbrError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || !lbrValidUuid(req.source_id)) {
        return lbrError(400, "Mã danh sách nguồn (source_id) không hợp lệ.");
    }

    const sourceId = String(req.source_id).trim();
    const targetServerId = typeof req.target_server_id === "string" ? req.target_server_id.trim() : "";
    const serverErr = lbrAssertServerExists(nk, targetServerId);
    if (serverErr) return lbrError(422, serverErr);

    const srcRows = nk.sqlQuery(
        `SELECT id::TEXT AS id, server_id, board_id, name, description,
                to_char(active_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS active_date,
                enabled, claim_days, tiers
         FROM leaderboard_reward_lists
         WHERE id = $1::UUID`,
        [sourceId]
    );
    if (!srcRows.length) return lbrError(404, "Không tìm thấy danh sách nguồn để nhân bản.");
    const src = srcRows[0];

    const targetBoardId = req.target_board_id !== undefined && String(req.target_board_id).trim() !== ""
        ? String(req.target_board_id).trim()
        : String(src.board_id);
    if (!lbrValidBoardId(targetBoardId)) return lbrError(422, "Bảng xếp hạng đích không hợp lệ.");

    const defaultName = (String(src.name) + " (Bản sao)").slice(0, 120);
    const name = req.name !== undefined && String(req.name).trim() !== "" ? String(req.name).trim() : defaultName;
    if (!name || name.length > 120) return lbrError(422, "Tên danh sách mới phải dài từ 1 đến 120 ký tự.");

    let activeDateIso = String(src.active_date);
    if (req.active_date !== undefined && String(req.active_date).trim() !== "") {
        const parsedDate = lbrParseIsoDate(req.active_date);
        if (!parsedDate) return lbrError(422, "Thời điểm hiệu lực (active_date) không hợp lệ.");
        activeDateIso = parsedDate;
    }

    let enabled = Boolean(src.enabled);
    if (req.enabled !== undefined) {
        if (typeof req.enabled !== "boolean") return lbrError(422, "Trạng thái enabled phải là boolean.");
        enabled = req.enabled;
    }

    const rawTiers = lbrParseJsonb(src.tiers);
    const tierCheck = lbrNormalizeAndValidateTiers(rawTiers);
    if (!tierCheck.tiers) return lbrError(422, tierCheck.error || "Dữ liệu mốc hạng nguồn không hợp lệ.");

    const missingItems = lbrFindMissingItems(nk, tierCheck.tiers);
    if (missingItems.length > 0) {
        return lbrError(422, "Vật phẩm trong danh sách nguồn không còn tồn tại: " + missingItems.join(", "));
    }

    const newId = nk.uuidv4();
    const actor = String(ctx.userId || "admin");
    nk.sqlExec(
        `INSERT INTO leaderboard_reward_lists
            (id, server_id, board_id, name, description, active_date, enabled, claim_days, tiers, revision, created_by, updated_by)
         VALUES ($1::UUID, $2, $3, $4, $5, $6::TIMESTAMPTZ, $7, $8, $9::JSONB, 1, $10, $10)`,
        [
            newId,
            targetServerId,
            targetBoardId,
            name,
            String(src.description || ""),
            activeDateIso,
            enabled,
            Number(src.claim_days || 30),
            JSON.stringify(tierCheck.tiers),
            actor,
        ]
    );
    nk.sqlExec(
        `INSERT INTO leaderboard_reward_audit (list_id, server_id, board_id, actor, action, details)
         VALUES ($1::UUID, $2, $3, $4, 'clone', $5::JSONB)`,
        [
            newId,
            targetServerId,
            targetBoardId,
            actor,
            JSON.stringify({ source_id: sourceId, source_server_id: String(src.server_id), source_board_id: String(src.board_id), name }),
        ]
    );

    const created = lbrFetchListRowWithStatus(nk, newId);
    if (!created) return lbrError(500, "Không thể đọc lại bản sao vừa tạo.");
    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: created.server_time_ms,
            item: created.detail,
        },
    });
}
