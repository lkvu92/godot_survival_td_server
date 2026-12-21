// Per-server/generation Stage Lowest Combat Power Clear Records.
// Uses an in-memory fast-path cache + atomic SQL UPSERT to avoid DB contention.

interface StageLowestClearRecord {
    lowest_power: number;
    user_id: string;
    display_name: string;
    avatar_url: string;
    hero_id: string;
}

const STAGE_LOWEST_LIST_TTL_MS = 30000;
const stageLowestPowerCache: Record<string, number> = {};
const stageLowestListCache: Record<string, { expiresAt: number; records: Record<string, StageLowestClearRecord> }> = {};
let stageLowestTableReady = false;

function ensureStageLowestClearTable(nk: nkruntime.Nakama): void {
    if (stageLowestTableReady) return;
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
    stageLowestTableReady = true;
}

function stageLowestScopeKey(serverId: string, generation: number): string {
    return `${serverId}:g${generation}`;
}

function stageLowestRecordKey(serverId: string, generation: number, stageId: string, levelId: string): string {
    return `${serverId}:g${generation}:${stageId}:${levelId}`;
}

function extractCombatPowerScore(raw: unknown): number {
    if (typeof raw === "number" && isFinite(raw)) {
        return Math.floor(raw);
    }
    if (!raw || typeof raw !== "object") return 0;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.score === "number" && isFinite(obj.score)) {
        return Math.floor(obj.score);
    }
    if (typeof obj.total === "number" && isFinite(obj.total)) {
        return Math.floor(obj.total);
    }
    if (typeof obj.power === "number" && isFinite(obj.power)) {
        return Math.floor(obj.power);
    }
    if (obj.combat_power !== undefined) {
        return extractCombatPowerScore(obj.combat_power);
    }
    return 0;
}

function extractProfileCombatPower(
    nk: nkruntime.Nakama,
    userId: string,
    profileHint?: Record<string, unknown> | null
): { power: number; displayName: string; avatarUrl: string } {
    let profile: Record<string, unknown> = profileHint && typeof profileHint === "object" ? profileHint : {};
    if (!profileHint) {
        try {
            const rows = nk.storageRead([{ collection: "player_profiles", key: "main", userId }]);
            if (rows.length && rows[0].value && typeof rows[0].value === "object") {
                profile = rows[0].value as Record<string, unknown>;
            }
        } catch (_e) {}
    }

    let power = extractCombatPowerScore(profile.combat_power);
    if (power <= 0 && typeof readCombatPowerCatalog === "function" && typeof readPlayerCombatPower === "function") {
        try {
            const catalog = readCombatPowerCatalog(nk);
            const computed = readPlayerCombatPower(nk, userId, profile, catalog, true);
            power = extractCombatPowerScore(computed);
        } catch (_e) {}
    }

    let displayName = String(profile.display_name || "").trim();
    let avatarUrl = String(profile.avatar_url || "").trim();

    if ((!displayName || !avatarUrl) && typeof nk.usersGetId === "function") {
        try {
            const users = nk.usersGetId([userId]);
            if (users && users.length) {
                const u = users[0];
                if (!displayName) displayName = String(u.displayName || u.username || "").trim();
                if (!avatarUrl) avatarUrl = String(u.avatarUrl || "").trim();
            }
        } catch (_e) {}
    }

    if (!displayName) displayName = "Đạo Hữu";
    if (!avatarUrl) avatarUrl = "hero_1";
    return { power, displayName, avatarUrl };
}

function maybeRecordStageLowestClear(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger | null,
    nk: nkruntime.Nakama,
    stageId: string,
    levelId: string,
    heroPower: number,
    displayNameHint?: string,
    avatarUrlHint?: string,
    heroIdHint?: string
): void {
    try {
        if (!ctx || !ctx.userId) return;
        const sid = String(stageId || "").trim();
        const lid = String(levelId || "").trim();
        if (!sid || !lid || sid === "stage_0_admin_test" || sid === "stage_0_admin_performance") return;

        const charCtx = typeof characterContext === "function" ? characterContext(nk) : null;
        if (!charCtx || !charCtx.serverId || !Number.isSafeInteger(charCtx.generation) || charCtx.generation < 1) {
            return;
        }

        const power = Math.floor(Number(heroPower || 0));
        if (!isFinite(power) || power <= 0) return;

        // Fast-path RAM check: skip DB completely if current power does not beat cached lowest.
        const cacheKey = stageLowestRecordKey(charCtx.serverId, charCtx.generation, sid, lid);
        const cached = stageLowestPowerCache[cacheKey];
        if (cached && cached > 0 && power >= cached) {
            return;
        }

        let displayName = String(displayNameHint || "").trim();
        let avatarUrl = String(avatarUrlHint || "").trim();
        if ((!displayName || !avatarUrl) && typeof nk.usersGetId === "function") {
            try {
                const users = nk.usersGetId([ctx.userId]);
                if (users && users.length) {
                    if (!displayName) displayName = String(users[0].displayName || users[0].username || "").trim();
                    if (!avatarUrl) avatarUrl = String(users[0].avatarUrl || "").trim();
                }
            } catch (_e) {}
        }
        if (!displayName) displayName = "Đạo Hữu";
        if (!avatarUrl) avatarUrl = "hero_1";
        const heroId = String(heroIdHint || "").trim() || avatarUrl || "hero_1";

        const rows = nk.sqlQuery(
            `INSERT INTO stage_lowest_clear_records
                (server_id, generation, stage_id, level_id, lowest_power, user_id, display_name, avatar_url, hero_id, achieved_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
             ON CONFLICT (server_id, generation, stage_id, level_id) DO UPDATE
             SET lowest_power = EXCLUDED.lowest_power,
                 user_id      = EXCLUDED.user_id,
                 display_name = EXCLUDED.display_name,
                 avatar_url   = EXCLUDED.avatar_url,
                 hero_id      = EXCLUDED.hero_id,
                 achieved_at  = NOW()
             WHERE EXCLUDED.lowest_power < stage_lowest_clear_records.lowest_power
             RETURNING lowest_power`,
            [charCtx.serverId, charCtx.generation, sid, lid, power, ctx.userId, displayName, avatarUrl, heroId]
        );

        const scopeKey = stageLowestScopeKey(charCtx.serverId, charCtx.generation);
        if (rows && rows.length) {
            stageLowestPowerCache[cacheKey] = Number(rows[0].lowest_power || power);
            delete stageLowestListCache[scopeKey];
        } else {
            // Someone else beat it concurrently or DB already has a lower record; refresh cache once.
            const existing = nk.sqlQuery(
                `SELECT lowest_power FROM stage_lowest_clear_records
                 WHERE server_id = $1 AND generation = $2 AND stage_id = $3 AND level_id = $4`,
                [charCtx.serverId, charCtx.generation, sid, lid]
            );
            if (existing && existing.length) {
                const dbLowest = Math.floor(Number(existing[0].lowest_power || 0));
                if (dbLowest > 0) stageLowestPowerCache[cacheKey] = dbLowest;
            }
        }
    } catch (err) {
        if (logger && typeof logger.warn === "function") {
            logger.warn("stage_lowest_clear record failed: %s", String(err));
        }
    }
}

const rpcGetStageLowestClears: nkruntime.RpcFunction = (
    _ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string => {
    try {
        const charCtx = typeof characterContext === "function" ? characterContext(nk) : null;
        if (!charCtx || !charCtx.serverId || !Number.isSafeInteger(charCtx.generation) || charCtx.generation < 1) {
            return JSON.stringify({ ok: true, records: {} });
        }

        const scopeKey = stageLowestScopeKey(charCtx.serverId, charCtx.generation);
        const now = Date.now();
        const cachedList = stageLowestListCache[scopeKey];
        if (cachedList && cachedList.expiresAt > now) {
            return JSON.stringify({ ok: true, records: cachedList.records });
        }

        const rows = nk.sqlQuery(
            `SELECT stage_id, level_id, lowest_power, user_id, display_name, avatar_url, hero_id
             FROM stage_lowest_clear_records
             WHERE server_id = $1 AND generation = $2`,
            [charCtx.serverId, charCtx.generation]
        );

        const records: Record<string, StageLowestClearRecord> = {};
        for (const row of rows || []) {
            const sid = String(row.stage_id || "");
            const lid = String(row.level_id || "");
            const lowestPower = Math.floor(Number(row.lowest_power || 0));
            if (!sid || !lid || lowestPower <= 0) continue;
            const avatarUrl = String(row.avatar_url || "hero_1");
            records[`${sid}:${lid}`] = {
                lowest_power: lowestPower,
                user_id: String(row.user_id || ""),
                display_name: String(row.display_name || "Đạo Hữu"),
                avatar_url: avatarUrl,
                hero_id: String(row.hero_id || avatarUrl || "hero_1"),
            };
            stageLowestPowerCache[stageLowestRecordKey(charCtx.serverId, charCtx.generation, sid, lid)] = lowestPower;
        }

        stageLowestListCache[scopeKey] = {
            expiresAt: now + STAGE_LOWEST_LIST_TTL_MS,
            records,
        };
        return JSON.stringify({ ok: true, records });
    } catch (err) {
        if (logger && typeof logger.warn === "function") {
            logger.warn("get_stage_lowest_clears failed: %s", String(err));
        }
        return JSON.stringify({ ok: true, records: {} });
    }
};
