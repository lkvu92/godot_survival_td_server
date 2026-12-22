// Survival TD — Leaderboard RPCs (Server-Authoritative from Real Database Profiles)
// C018 v1.4.0 / C118 v1.0.0: permanent-loadout combat power.

function getLeaderboardRealmTitle(level: number): string {
    const safeLvl = Math.max(1, Math.floor(level));
    const tier = safeLvl < 10 ? safeLvl : (safeLvl % 10) + 1;
    const realms = ["Luyện Khí", "Trúc Cơ", "Kim Đan", "Nguyên Anh", "Hóa Thần",
        "Luyện Hư", "Hợp Thể", "Đại Thừa", "Độ Kiếp", "Chân Tiên"];
    const realm = realms[Math.min(realms.length - 1, Math.floor(safeLvl / 10))];
    return `${realm} Tầng ${tier}`;
}

function formatThousandsNumber(num: number): string {
    return Math.floor(num).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatLeaderboardScore(boardId: string, score: number, meta: any): string {
    if (boardId === "cultivation_realm") {
        return (meta && meta.realm) ? String(meta.realm) : getLeaderboardRealmTitle(score);
    } else if (boardId === "campaign_stage") {
        return `Ải ${score}`;
    } else {
        return formatThousandsNumber(score);
    }
}

function combatPowerBoard(id: string): string {
    return id === "combat_power" ? "combat_power_v2" : id;
}

const VALID_LEADERBOARD_IDS = [
    "cultivation_realm",
    "campaign_stage",
    "enlightenment",
    "combat_power",
    "combat_power_v2",
    "best_wave",
    "most_kills",
    "total_wins"
];

function resolveLeaderboardPlayerIdentity(nk: nkruntime.Nakama, userId: string, profile: any, displayName?: string): { name: string; level: number; vip: number; avatarUrl: string; realmTitle: string } {
    const level = Math.max(1, Math.min(progressionMaxUserLevel(nk), Number(profile && profile.level || 1)));
    const vip = Number((profile && (profile.vip || (profile.vip_progress ? profile.vip_progress.level : 0))) || 0);
    const avatarUrl = String((profile && profile.avatar_url) || "hero_1");
    let name = String(displayName || (profile && profile.display_name) || "").trim();
    if (!name) {
        try {
            const acc = nk.accountGetId(userId);
            name = (acc && acc.user && (acc.user.displayName || acc.user.username)) ? (acc.user.displayName || acc.user.username) : "Đạo Hữu";
        } catch (_e) {
            name = "Đạo Hữu";
        }
    }
    return { name, level, vip, avatarUrl, realmTitle: getLeaderboardRealmTitle(level) };
}

function leaderboardRecordScore(rec: any, fallback: number): number {
    if (rec && rec.score !== undefined) {
        const parsed = Number(rec.score);
        if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
    }
    return fallback;
}

function readEnlightenmentScore(nk: nkruntime.Nakama, userId: string, profile: any): any {
    const roots = srCurrentRoots(nk).filter((root) => root.active);
    if (!roots.length) throw new Error("Spirit root configuration unavailable");
    const owned = cpObject(profile.elements);
    let spiritRoots = 0;
    for (const root of roots) {
        const level = Number(Object.prototype.hasOwnProperty.call(owned, root.id) ? owned[root.id] : 0);
        if (!Number.isSafeInteger(level) || level < 0 || level > root.max_level) throw new Error("Invalid spirit root progress");
        spiritRoots += level;
    }
    const meridianBundle = mrdReadBundle(nk);
    if (!meridianBundle || mrdValidateBundle(meridianBundle)) throw new Error("Meridian configuration unavailable");
    const meridianProgress = mrdReadPlayerRows(nk, userId, profile);
    const meridianNodes = meridianBundle.nodes.filter((node) => node.role !== "root"
        && meridianProgress[node.id] && meridianProgress[node.id].unlocked === true).length;
    if (!Number.isSafeInteger(meridianNodes) || meridianNodes < 0) throw new Error("Invalid meridian progress");
    const thanConfig = thanLuanConfig(nk);
    const thanLuan = Number(cpObject(profile.than_luan).level || 0);
    if (!Number.isSafeInteger(thanLuan) || thanLuan < 0 || thanLuan > Number(thanConfig.max_level))
        throw new Error("Invalid Than Luan progress");
    let heroDomains = 0;
    const domainContainer = cpObject(profile.hero_domains);
    const domainHeroes = cpObject(domainContainer.heroes);
    const domainBundle = typeof hdReadBundle === "function" ? hdReadBundle(nk) : null;
    const domainBundleValid = Boolean(domainBundle && (typeof hdValidateBundle !== "function" || !hdValidateBundle(domainBundle)));
    const domainMaxLevel = domainBundleValid ? Number(domainBundle.config.max_level || 30) : 30;
    const validKitIds: Record<string, boolean> | null = domainBundleValid && Array.isArray(domainBundle.kits)
        ? domainBundle.kits.reduce((acc: Record<string, boolean>, kit: any) => {
            const hid = String(kit && kit.hero_id || "");
            if (hid) acc[hid] = true;
            return acc;
        }, {})
        : null;
    for (const heroId of Object.keys(domainHeroes)) {
        if (validKitIds && !validKitIds[heroId]) continue;
        const entry = cpObject(domainHeroes[heroId]);
        const level = Number(Object.prototype.hasOwnProperty.call(entry, "level") ? entry.level : 0);
        if (!Number.isSafeInteger(level) || level < 0 || level > domainMaxLevel)
            throw new Error("Invalid hero domain progress");
        heroDomains += level;
    }
    return {
        score: spiritRoots + meridianNodes + thanLuan + heroDomains,
        spirit_roots: spiritRoots,
        meridian_nodes: meridianNodes,
        than_luan: thanLuan,
        hero_domains: heroDomains
    };
}

function previousEnlightenmentScore(nk: nkruntime.Nakama, userId: string, current: number, progressDelta: number): number {
    try {
        const listed = nk.leaderboardRecordsList("enlightenment", [userId], 1, "", 0);
        const prior = cpArray(listed.ownerRecords).concat(cpArray(listed.records)).find((row:any) => row.ownerId === userId);
        return prior ? leaderboardRecordScore(prior, current) : Math.max(0, current - progressDelta);
    } catch (error) {
        const message = String(error).toLowerCase();
        if (message.indexOf("not found") >= 0 || message.indexOf("does not exist") >= 0)
            return Math.max(0, current - progressDelta);
        throw error;
    }
}

// Đồng bộ toàn bộ tài khoản người chơi thực tế trong DB vào Bảng Xếp Hạng
function syncAllStoredProfilesToLeaderboards(nk: nkruntime.Nakama, logger: nkruntime.Logger): number {
    if((nk as any).__characterContext)throw new Error('Use a server-scoped rebuild job instead of scanning every profile');
    try {
        const rows = nk.sqlQuery(
            "SELECT s.user_id, COALESCE(NULLIF(u.display_name, ''), u.username, 'Đạo Hữu') as username " +
            "FROM storage s " +
            "LEFT JOIN users u ON s.user_id = u.id " +
            "WHERE s.collection = 'player_profiles' AND s.key = 'main' AND NOT EXISTS (SELECT 1 FROM account_link_state als WHERE als.user_id=s.user_id AND als.status='archived')",
            []
        );

        if (!rows || rows.length === 0) return 0;

        const reads: nkruntime.StorageReadRequest[] = [];
        const usernameMap: any = {};
        for (const r of rows) {
            const uid = String(r.user_id || "");
            if (!uid || uid.startsWith("00000000")) continue;
            reads.push({ collection: "player_profiles", key: "main", userId: uid });
            usernameMap[uid] = String(r.username || "Đạo Hữu");
        }

        const objects = nk.storageRead(reads);
        let count = 0;
        for (const obj of objects) {
            const userId = obj.userId;
            const profile = obj.value || {};
            const displayName = String(profile.display_name || usernameMap[userId] || "Đạo Hữu");
            writePlayerLeaderboardRecords(nk, userId, profile, displayName, false);
            count++;
        }
        logger.info(`Synced ${count} real player profiles from DB to leaderboards.`);
        return count;
    } catch (err: any) {
        logger.warn("Bulk leaderboard sync incomplete");
        return -1;
    }
}

// The physical combat-power board resets every Monday. Restore the current
// score of ready characters after rollover, including players who are offline.
// A bounded batch keeps the scheduler RPC responsive as the server grows.
function refreshMissingServerCombatPowerRecords(nk: nkruntime.Nakama, logger: nkruntime.Logger,
    scope: GameServerContext): { refreshed: number; failed: number } {
    const board = scope.serverId + ":g" + scope.generation + ":combat_power_v2";
    const missing = nk.sqlQuery(`SELECT c.account_id AS user_id FROM player_characters c
        JOIN storage s ON s.user_id=c.account_id AND s.collection='player_profiles'
            AND s.key=c.server_id||':g'||c.generation||':main'
        LEFT JOIN leaderboard_record r ON r.leaderboard_id=$3 AND r.owner_id=c.account_id
            AND r.expiry_time>clock_timestamp()
        WHERE c.server_id=$1 AND c.generation=$2 AND c.status='ready' AND r.owner_id IS NULL
        ORDER BY c.account_id LIMIT 100`, [scope.serverId, scope.generation, board]);
    if (!missing.length) return {refreshed: 0, failed: 0};
    const catalog = readCombatPowerCatalog(nk);
    let refreshed = 0, failed = 0;
    for (const row of missing) {
        try {
            const userId = String(row.user_id);
            const runtime = characterRuntime(nk, {accountId:userId, serverId:scope.serverId, generation:scope.generation});
            const stored = runtime.storageRead([{collection:"player_profiles", key:"main", userId}]);
            if (!stored.length) throw new Error("Missing character profile");
            const profile = stored[0].value || {};
            const power = readPlayerCombatPower(runtime, userId, profile, catalog);
            if (!power || power.configured !== true || !Number.isSafeInteger(power.score) || power.score < 0)
                throw new Error("Combat power configuration unavailable");
            const identity = resolveLeaderboardPlayerIdentity(runtime, userId, profile);
            runtime.leaderboardRecordWrite("combat_power_v2", userId, identity.name, power.score, 0, {
                display_name:identity.name, avatar_url:identity.avatarUrl, hero_id:identity.avatarUrl,
                vip:identity.vip, level:identity.level, realm:identity.realmTitle,
                combat_power:power.score, power_version:power.version, power_hero_id:power.hero_id
            });
            refreshed++;
        } catch (_error) {
            failed++;
            logger.warn("Weekly combat power refresh failed for a character");
        }
    }
    return {refreshed, failed};
}

function writePlayerLeaderboardRecords(nk: nkruntime.Nakama, userId: string, profile: any, displayName?: string,
    weeklyActive: boolean = true, progressDelta: number = 0, precomputedPower: any = null, scoreOnly=false): any {
    const identity = resolveLeaderboardPlayerIdentity(nk, userId, profile, displayName);
    const { name, level, vip, avatarUrl: heroId, realmTitle } = identity;

    let highestStage = 1;
    if (Array.isArray(profile.unlocked_stages)) {
        highestStage = Math.max(1, profile.unlocked_stages.length);
    }
    let power: any = { score: 0, version: 2, hero_id: heroId };
    if (precomputedPower && precomputedPower.configured === true && Number.isSafeInteger(precomputedPower.score) && precomputedPower.score >= 0) {
        power = precomputedPower;
    } else {
        const catalog = readCombatPowerCatalog(nk);
        power = readPlayerCombatPower(nk, userId, profile, catalog, scoreOnly);
    }
    if (!power || power.configured !== true || !Number.isSafeInteger(power.score) || power.score < 0) {
        throw new Error("Combat power configuration unavailable");
    }
    const combatPower = Number(power.score || 0);
    const enlightenment = readEnlightenmentScore(nk, userId, profile);
    const previousEnlightenment = weeklyActive ? previousEnlightenmentScore(nk, userId, enlightenment.score, progressDelta) : enlightenment.score;

    const metadata: any = {
        display_name: name,
        avatar_url: heroId,
        hero_id: heroId,
        vip: vip,
        level: level,
        realm: realmTitle,
        stage: highestStage,
        combat_power: combatPower,
        power_version: power.version,
        power_hero_id: power.hero_id
    };
    metadata.enlightenment_detail = {
        spirit_roots: enlightenment.spirit_roots,
        meridian_nodes: enlightenment.meridian_nodes,
        than_luan: enlightenment.than_luan,
        hero_domains: enlightenment.hero_domains
    };

    nk.leaderboardRecordWrite("cultivation_realm", userId, name, level, 0, metadata);
    nk.leaderboardRecordWrite("campaign_stage", userId, name, highestStage, 0, metadata);
    nk.leaderboardRecordWrite("combat_power_v2", userId, name, combatPower, 0, metadata);
    nk.leaderboardRecordWrite("enlightenment", userId, name, enlightenment.score, 0, metadata);

    if (weeklyActive && typeof recordWeeklyLeaderboardScores === "function") {
        recordWeeklyLeaderboardScores(nk, userId, name, {cultivation_realm:level,campaign_stage:highestStage,combat_power:combatPower,
            enlightenment:{total:enlightenment.score,previous:previousEnlightenment}});
    }
    return { metadata, power, level, highestStage, combatPower, enlightenment, name };
}

function writeStageRunLeaderboardRecords(
    nk: nkruntime.Nakama,
    userId: string,
    profile: any,
    runStats: { wave_reached: number; killed_enemies: number; won: boolean; stage_id: string; difficulty_id: string; hero_id: string; is_training?: boolean },
    displayName?: string,
    weeklyActive: boolean = true
): any {
    if (!runStats || runStats.is_training) return null;
    const identity = resolveLeaderboardPlayerIdentity(nk, userId, profile, displayName);
    const { name, level, vip, avatarUrl, realmTitle } = identity;
    const heroId = String(runStats.hero_id || avatarUrl || "hero_1");
    const waveReached = Math.max(0, Math.floor(Number(runStats.wave_reached || 0)));
    const killedEnemies = Math.max(0, Math.floor(Number(runStats.killed_enemies || 0)));
    const metadata = {
        display_name: name,
        avatar_url: avatarUrl,
        hero_id: heroId,
        vip: vip,
        level: level,
        realm: realmTitle,
        stage: String(runStats.stage_id || ""),
        difficulty: String(runStats.difficulty_id || "")
    };
    const weeklyScores: any = {};
    if (waveReached > 0) {
        const waveRec = nk.leaderboardRecordWrite("best_wave", userId, name, waveReached, 0, metadata);
        weeklyScores.best_wave = leaderboardRecordScore(waveRec, waveReached);
    }
    if (killedEnemies > 0) {
        const killsRec = nk.leaderboardRecordWrite("most_kills", userId, name, killedEnemies, 0, metadata);
        weeklyScores.most_kills = leaderboardRecordScore(killsRec, killedEnemies);
    }
    if (runStats.won === true) {
        const winsRec = nk.leaderboardRecordWrite("total_wins", userId, name, 1, 0, metadata);
        weeklyScores.total_wins = leaderboardRecordScore(winsRec, 1);
    }
    if (weeklyActive && Object.keys(weeklyScores).length > 0 && typeof recordWeeklyLeaderboardScores === "function") {
        recordWeeklyLeaderboardScores(nk, userId, name, weeklyScores);
    }
    return { scores: weeklyScores, metadata };
}

const syncPlayerLeaderboards: nkruntime.RpcFunction = (ctx, logger, nk, _payload) => {
    if (!ctx.userId) return JSON.stringify({ success: false, code: 401, message: "Unauthorized" });
    const stored = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (!stored || stored.length === 0) {
        return JSON.stringify({ success: false, code: 404, message: "Profile not found" });
    }
    const profile = stored[0].value || {};
    const displayName = String(profile.display_name || ctx.username || "Đạo Hữu");

    let result: any;
    try {
        result = writePlayerLeaderboardRecords(nk, ctx.userId, profile, displayName);
    } catch (e: any) {
        if (logger && logger.error) logger.error("Failed to write leaderboard records");
        return JSON.stringify({ success: false, code: 503, message: "Leaderboard sync unavailable; please retry" });
    }

    return JSON.stringify({
        success: true,
        scores: {
            cultivation_realm: result.level,
            campaign_stage: result.highestStage,
            enlightenment: result.enlightenment.score,
            combat_power: result.combatPower
        },
        enlightenment_detail: result.enlightenment,
        metadata: result.metadata,
        combat_power_detail: result.power
    });
};

const LEADERBOARD_TOP_LIMIT = 15;
const LEADERBOARD_TOP_TTL = 30;
const LEADERBOARD_OWNER_TTL = 15;

function leaderboardDisplayRow(boardId: string, record: nkruntime.LeaderboardRecord, profile?: any) {
    const meta = record.metadata || {};
    return {
        rank: record.rank,
        user_id: record.ownerId,
        username: String(profile?.display_name || meta.display_name || record.username || "Đạo Hữu"),
        hero_id: meta.hero_id || meta.avatar_url || "hero_1",
        avatar_url: String(profile?.avatar_url || meta.avatar_url || meta.hero_id || "hero_1"),
        vip: Number(meta.vip || 0),
        level: Number(meta.level || record.score),
        score: record.score,
        enlightenment_detail: meta.enlightenment_detail || null,
        display_score: formatLeaderboardScore(boardId, record.score, meta)
    };
}

function leaderboardDisplayRows(nk: nkruntime.Nakama, boardId: string, rows: nkruntime.LeaderboardRecord[]) {
    const profiles = new Map<string, any>();
    if (rows.length) {
        const stored = nk.storageRead(rows.map(row => ({collection: "player_profiles", key: "main", userId: row.ownerId})));
        for (const profile of stored) profiles.set(profile.userId, profile.value);
    }
    return rows.map(row => leaderboardDisplayRow(boardId, row, profiles.get(row.ownerId)));
}

function leaderboardNotFound(error: unknown): boolean {
    const message = String(error).toLowerCase();
    return message.includes("not found") || message.includes("does not exist");
}

const getLeaderboardRecords: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({success: false, code: 401, message: "Unauthorized"});
    let req: {board_id?: string; limit?: number};
    try { req = JSON.parse(payload || "{}"); } catch (_error) {
        return JSON.stringify({success: false, code: 400, message: "Invalid leaderboard request"});
    }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return JSON.stringify({success: false, code: 400, message: "Invalid leaderboard request"});
    }
    const boardId = req.board_id || "cultivation_realm";
    if (VALID_LEADERBOARD_IDS.indexOf(boardId) < 0) {
        return JSON.stringify({success: false, code: 400, message: "Unknown leaderboard"});
    }
    const limit = Number.isFinite(req.limit) ? Math.min(LEADERBOARD_TOP_LIMIT, Math.max(1, Math.floor(req.limit!))) : LEADERBOARD_TOP_LIMIT;
    const physicalBoard = combatPowerBoard(boardId);
    const scope = characterContext(nk);
    const cacheKey = "leaderboard:v2:" + (scope ? scope.serverId + ":g" + scope.generation : "legacy") + ":" + physicalBoard;

    let records: ReturnType<typeof leaderboardDisplayRows>;
    try {
        const cached = nk.localcacheGet?.(cacheKey);
        if (typeof cached === "string") {
            records = JSON.parse(cached);
        } else {
            let listed: nkruntime.LeaderboardRecord[] = [];
            try {
                listed = nk.leaderboardRecordsList(physicalBoard, [], LEADERBOARD_TOP_LIMIT, "", 0).records || [];
            } catch (error) {
                if (!leaderboardNotFound(error)) throw error;
            }
            records = leaderboardDisplayRows(nk, physicalBoard, listed);
            nk.localcachePut?.(cacheKey, JSON.stringify(records), LEADERBOARD_TOP_TTL);
        }
    } catch (_error) {
        logger.warn("Failed to list leaderboard");
        return JSON.stringify({success: false, code: 500, message: "Cannot load leaderboard"});
    }

    let myRecord = records.find(record => record.user_id === ctx.userId) || null;
    if (!myRecord) {
        const ownerKey = cacheKey + ":owner:" + ctx.userId;
        try {
            const cached = nk.localcacheGet?.(ownerKey);
            if (typeof cached === "string") {
                myRecord = JSON.parse(cached);
            } else {
                let owners: nkruntime.LeaderboardRecord[] = [];
                try {
                    owners = nk.leaderboardRecordsList(physicalBoard, [ctx.userId], 0, "", 0).ownerRecords || [];
                } catch (error) {
                    if (!leaderboardNotFound(error)) throw error;
                }
                myRecord = leaderboardDisplayRows(nk, physicalBoard, owners)[0] || null;
                nk.localcachePut?.(ownerKey, JSON.stringify(myRecord), LEADERBOARD_OWNER_TTL);
            }
        } catch (_error) {
            logger.warn("Failed to load personal leaderboard record");
        }
    }

    return JSON.stringify({
        success: true,
        board_id: boardId,
        power_version: physicalBoard === "combat_power_v2" ? 2 : undefined,
        records: records.slice(0, limit),
        my_record: myRecord
    });
};

const gatedSyncPlayerLeaderboards: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, syncPlayerLeaderboards);
const gatedGetLeaderboardRecords: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, getLeaderboardRecords);
const rpcSyncAllLeaderboards: nkruntime.RpcFunction = (ctx, logger, nk, _payload) => {
    // Userless calls are authenticated by the runtime HTTP key at the gateway; user calls must be admin.
    if (ctx.userId && !isConfigAdmin(ctx)) return JSON.stringify({success:false,code:403,message:"Forbidden"});
    const count = syncAllStoredProfilesToLeaderboards(nk, logger);
    return count < 0 ? JSON.stringify({success:false,code:503,message:"Leaderboard backfill incomplete; inspect server config/logs"})
        : JSON.stringify({ success: true, synced:count, message: "All profiles synced to leaderboards" });
};
