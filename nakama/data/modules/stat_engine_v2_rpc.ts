// C310 P7 Server-Authoritative Gameplay RPCs:
// - v2_capture_boss: Boss -> Hero capture with role multiplier & exclusive boss skill stripping
// - v2_change_profession: Retroactive profession switch preserving level & aptitude
// - v2_set_aptitude: Persist bounded player_growth_bonus (Growth-only, zero Final double-count)
// - v2_season_boss_status: Read 64-bit BIGINT Season Boss state & player contribution
// - v2_season_boss_contribute: Atomic idempotent 64-bit BIGINT Season Boss damage contribution

const V2_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const V2_RECEIPT_RE = /^[A-Za-z0-9_-]{8,100}$/;
const V2_APTITUDE_KEYS = ["hp", "atk", "def", "move_speed", "attack_speed", "attack_range", "crit_rate", "crit_damage", "dodge_rate", "regen_percent_per_10s", "luck"];

function v2Fail(code: number, reason: string, message: string): string {
    return JSON.stringify({ success: false, code, reason, message });
}

function v2ReadCatalog(nk: nkruntime.Nakama): any | null {
    const cached = (nk as any).__c277Catalog?.progression?.stat_engine_v2;
    if (cached && typeof cached === "object" && cached.version === 2) return cached;
    const rows = nk.sqlQuery("SELECT value->'stat_engine_v2' AS v2 FROM game_config WHERE key = 'progression' LIMIT 1", []);
    if (!rows.length || !rows[0].v2) return null;
    const v2 = parseJsonb(rows[0].v2);
    return v2 && typeof v2 === "object" && v2.version === 2 ? v2 : null;
}

function v2ReadRoster(nk: nkruntime.Nakama, userId: string): { roster: Record<string, any>; version: string } {
    const objs = nk.storageRead([{ collection: "player_v2_roster", key: "roster", userId }]);
    if (!objs.length || !objs[0].value || typeof objs[0].value !== "object") {
        return { roster: {}, version: "" };
    }
    const entries = objs[0].value.entries;
    return {
        roster: entries && typeof entries === "object" && !Array.isArray(entries) ? Object.assign({}, entries) : {},
        version: objs[0].version || "",
    };
}

function v2WriteRoster(nk: nkruntime.Nakama, userId: string, roster: Record<string, any>, version: string): void {
    const req: nkruntime.StorageWriteRequest = {
        collection: "player_v2_roster",
        key: "roster",
        userId,
        value: { version: 2, entries: roster, updated_at_ms: Date.now() },
        version: version || "*",
        permissionRead: 0,
        permissionWrite: 0,
    };
    nk.storageWrite([req]);
}

function v2ParseAptitude(raw: any): Record<string, number> | null {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== "object" || Array.isArray(raw)) return null;
    const out: Record<string, number> = {};
    for (const key of Object.keys(raw)) {
        if (V2_APTITUDE_KEYS.indexOf(key) < 0) return null;
        const val = Number(raw[key]);
        if (!Number.isFinite(val) || val < 0 || val > 2.0) return null;
        out[key] = val;
    }
    return out;
}

const v2CaptureBoss: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return v2Fail(401, "UNAUTHENTICATED", "User authentication required.");
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "Invalid JSON payload."); }
    const charId = typeof req.character_id === "string" ? req.character_id.trim() : "";
    if (!V2_ID_RE.test(charId)) return v2Fail(400, "INVALID_CHARACTER_ID", "Valid character_id is required.");

    const catalog = v2ReadCatalog(nk);
    if (!catalog || !catalog.characters || !catalog.characters[charId]) {
        return v2Fail(404, "CHARACTER_NOT_FOUND", "Character not found in Stat Engine V2 catalog.");
    }
    const cap = Number(catalog.cap_level) || 200;
    const level = req.level === undefined ? 1 : Math.floor(Number(req.level));
    if (!Number.isSafeInteger(level) || level < 1 || level > cap) {
        return v2Fail(400, "INVALID_LEVEL", "Level must be between 1 and " + cap + ".");
    }
    const aptitude = v2ParseAptitude(req.player_growth_bonus);
    if (aptitude === null) return v2Fail(400, "INVALID_APTITUDE", "Aptitude bonus values must be finite numbers in [0, 2.0].");

    const captured = captureBossV2(catalog, charId, level, cap, aptitude);
    if (!captured) {
        return v2Fail(422, "CAPTURE_NOT_ALLOWED", "Character is not eligible for Boss->Hero capture.");
    }

    const { roster, version } = v2ReadRoster(nk, ctx.userId);
    roster[charId] = {
        character_id: charId,
        profession_id: captured.profession_id,
        role: "hero",
        level: captured.level,
        player_growth_bonus: aptitude,
        captured_from_boss: true,
        stripped_skills: captured.stripped_boss_skills,
        captured_at_ms: Date.now(),
    };
    try {
        v2WriteRoster(nk, ctx.userId, roster, version);
    } catch (_e) {
        return v2Fail(409, "CONFLICT", "Concurrent roster update; retry.");
    }
    return JSON.stringify({
        success: true,
        captured_hero: Object.assign({}, captured, {
            role: captured.role_id,
            stripped_skills: captured.stripped_boss_skills,
        }),
    });
};

const v2ChangeProfession: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return v2Fail(401, "UNAUTHENTICATED", "User authentication required.");
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "Invalid JSON payload."); }
    const charId = typeof req.character_id === "string" ? req.character_id.trim() : "";
    const newProfId = typeof req.new_profession_id === "string" ? req.new_profession_id.trim() : "";
    if (!V2_ID_RE.test(charId) || !V2_ID_RE.test(newProfId)) {
        return v2Fail(400, "INVALID_REQUEST", "Valid character_id and new_profession_id are required.");
    }

    const catalog = v2ReadCatalog(nk);
    if (!catalog || !catalog.characters || !catalog.characters[charId]) {
        return v2Fail(404, "CHARACTER_NOT_FOUND", "Character not found in Stat Engine V2 catalog.");
    }
    const prof = catalog.professions && catalog.professions[newProfId];
    if (!prof || prof.dao === "creep") {
        return v2Fail(422, "INVALID_PROFESSION", "Target profession must be a playable Dao profession.");
    }
    const cap = Number(catalog.cap_level) || 200;
    const { roster, version } = v2ReadRoster(nk, ctx.userId);
    const existing = roster[charId] || {};
    const level = req.level !== undefined ? Math.floor(Number(req.level)) : Math.max(1, Number(existing.level) || 1);
    if (!Number.isSafeInteger(level) || level < 1 || level > cap) {
        return v2Fail(400, "INVALID_LEVEL", "Level must be between 1 and " + cap + ".");
    }
    const aptitude = v2ParseAptitude(existing.player_growth_bonus) || {};
    const ownedState = {
        owned_hero_id: charId,
        character_id: charId,
        profession_id: existing.profession_id || catalog.characters[charId].profession_id,
        level,
        aptitude,
    };

    const changed = changeProfessionV2(catalog, ownedState, newProfId, cap);
    if (!changed) return v2Fail(422, "PROFESSION_SWITCH_FAILED", "Unable to recalculate stats for target profession.");

    roster[charId] = Object.assign({}, existing, {
        character_id: charId,
        profession_id: newProfId,
        dao: changed.dao || String(prof.dao || ""),
        role: "hero",
        level,
        player_growth_bonus: aptitude,
        scaling_override: null,
        scaling_version: Number(catalog.scaling_version || 1),
        updated_at_ms: Date.now(),
    });
    try {
        v2WriteRoster(nk, ctx.userId, roster, version);
    } catch (_e) {
        return v2Fail(409, "CONFLICT", "Concurrent roster update; retry.");
    }
    return JSON.stringify({
        success: true,
        character_id: charId,
        profession_id: newProfId,
        dao: changed.dao || String(prof.dao || ""),
        scaling_version: Number(catalog.scaling_version || 1),
        c366_version: String(catalog.c366_version || "0.2.0"),
        skill_scaling: changed.skill_scaling || null,
        level,
        player_growth_bonus: aptitude,
        attributes: changed.attributes,
    });
};

const v2SetAptitude: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return v2Fail(401, "UNAUTHENTICATED", "User authentication required.");
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "Invalid JSON payload."); }
    const charId = typeof req.character_id === "string" ? req.character_id.trim() : "";
    if (!V2_ID_RE.test(charId)) return v2Fail(400, "INVALID_CHARACTER_ID", "Valid character_id is required.");
    const aptitude = v2ParseAptitude(req.player_growth_bonus);
    if (aptitude === null) return v2Fail(400, "INVALID_APTITUDE", "Aptitude bonus values must be finite numbers in [0, 2.0].");

    const catalog = v2ReadCatalog(nk);
    if (!catalog || !catalog.characters || !catalog.characters[charId]) {
        return v2Fail(404, "CHARACTER_NOT_FOUND", "Character not found in Stat Engine V2 catalog.");
    }
    const cap = Number(catalog.cap_level) || 200;
    const { roster, version } = v2ReadRoster(nk, ctx.userId);
    const existing = roster[charId] || {};
    const level = req.level !== undefined ? Math.floor(Number(req.level)) : Math.max(1, Number(existing.level) || 1);
    if (!Number.isSafeInteger(level) || level < 1 || level > cap) {
        return v2Fail(400, "INVALID_LEVEL", "Level must be between 1 and " + cap + ".");
    }
    const baseChar = Object.assign({}, catalog.characters[charId]);
    if (existing.profession_id) baseChar.profession_id = existing.profession_id;

    const evaluated = evaluateCharacterV2(catalog, baseChar, "hero", level, cap, aptitude, "normal");
    if (!evaluated) return v2Fail(422, "EVALUATION_FAILED", "Failed to evaluate V2 character attributes.");

    roster[charId] = Object.assign({}, existing, {
        character_id: charId,
        profession_id: baseChar.profession_id,
        role: "hero",
        level,
        player_growth_bonus: aptitude,
        updated_at_ms: Date.now(),
    });
    try {
        v2WriteRoster(nk, ctx.userId, roster, version);
    } catch (_e) {
        return v2Fail(409, "CONFLICT", "Concurrent roster update; retry.");
    }
    return JSON.stringify({
        success: true,
        character_id: charId,
        profession_id: baseChar.profession_id,
        level,
        player_growth_bonus: aptitude,
        attributes: evaluated.attributes,
    });
};

const v2SeasonBossStatus: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return v2Fail(401, "UNAUTHENTICATED", "User authentication required.");
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "Invalid JSON payload."); }
    const seasonId = typeof req.season_id === "string" ? req.season_id.trim() : "";
    if (!V2_ID_RE.test(seasonId)) {
        return v2Fail(400, "INVALID_REQUEST", "Valid season_id is required.");
    }

    const stateRows = nk.sqlQuery(
        `SELECT season_id, character_id,
                total_hp_budget::TEXT AS total_hp_budget,
                remaining_hp::TEXT AS remaining_hp,
                phase_index, combat_attributes, status, updated_at
         FROM public.c310_season_boss_state
         WHERE season_id = $1 LIMIT 1`,
        [seasonId]
    );
    if (!stateRows.length) {
        const ed = Math.max(1, Math.floor(Number(req.expected_damage || 1000000)));
        const ep = Math.max(1, Math.floor(Number(req.expected_players || 1000)));
        const ap = Math.max(1, Math.floor(Number(req.attempts_per_player || 7)));
        const df = Math.max(0.1, Number(req.difficulty_factor || 1.0));
        return JSON.stringify({
            success: true,
            initialized: false,
            season_id: seasonId,
            estimated_total_hp_budget: String(seasonBossBudgetV2(ed, ep, ap, df)),
        });
    }
    const row = stateRows[0];
    const meRows = nk.sqlQuery(
        `SELECT total_damage::TEXT AS total_damage, attempts
         FROM public.c310_season_boss_contribution
         WHERE season_id = $1 AND user_id = $2::uuid LIMIT 1`,
        [seasonId, ctx.userId]
    );
    const topRows = nk.sqlQuery(
        `SELECT user_id::TEXT AS user_id, total_damage::TEXT AS total_damage, attempts
         FROM public.c310_season_boss_contribution
         WHERE season_id = $1
         ORDER BY total_damage DESC, user_id ASC LIMIT 20`,
        [seasonId]
    );
    return JSON.stringify({
        success: true,
        initialized: true,
        season_id: String(row.season_id),
        character_id: String(row.character_id),
        total_hp_budget: String(row.total_hp_budget),
        remaining_hp: String(row.remaining_hp),
        phase_index: Number(row.phase_index),
        combat_attributes: parseJsonb(row.combat_attributes) || {},
        status: String(row.status),
        player_damage: meRows.length ? String(meRows[0].total_damage) : "0",
        player_attempts: meRows.length ? Number(meRows[0].attempts) : 0,
        top_contributors: topRows.map((r: any) => ({
            user_id: String(r.user_id),
            total_damage: String(r.total_damage),
            attempts: Number(r.attempts),
        })),
    });
};

const v2SeasonBossContribute: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return v2Fail(401, "UNAUTHENTICATED", "User authentication required.");
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "Invalid JSON payload."); }
    const seasonId = typeof req.season_id === "string" ? req.season_id.trim() : "";
    const receiptId = typeof req.receipt_id === "string" ? req.receipt_id.trim() : "";
    if (!V2_ID_RE.test(seasonId) || !V2_RECEIPT_RE.test(receiptId)) {
        return v2Fail(400, "INVALID_REQUEST", "Valid season_id and receipt_id are required.");
    }
    const rawDamage = typeof req.damage === "string" ? req.damage.trim() : String(Math.floor(Number(req.damage)));
    if (!/^[1-9][0-9]{0,15}$/.test(rawDamage)) {
        return v2Fail(400, "INVALID_DAMAGE", "damage must be a positive safe 64-bit integer.");
    }
    try {
        const rows = nk.sqlQuery(
            `SELECT public.c310_apply_season_boss_contribution($1, $2::uuid, $3, $4::bigint) AS res`,
            [seasonId, ctx.userId, receiptId, rawDamage]
        );
        if (!rows.length || !rows[0].res) {
            return v2Fail(500, "CONTRIBUTION_FAILED", "Season boss contribution returned empty result.");
        }
        const res = parseJsonb(rows[0].res);
        return JSON.stringify(Object.assign({ success: true }, res));
    } catch (e: any) {
        const msg = String(e?.message || e || "");
        if (msg.indexOf("SEASON_BOSS_NOT_FOUND") >= 0) {
            return v2Fail(404, "SEASON_BOSS_NOT_FOUND", "Season boss state is not initialized.");
        }
        if (msg.indexOf("INVALID_SEASON_CONTRIBUTION") >= 0) {
            return v2Fail(400, "INVALID_DAMAGE", "Invalid season boss damage contribution.");
        }
        return v2Fail(500, "CONTRIBUTION_ERROR", "Failed to apply season boss contribution.");
    }
};

// ── Admin RPCs for Web Client Stat Engine V2 Studio & Season Boss & NĐ 147 Audit ──

function v2AdminCheck(ctx: nkruntime.Context): void {
    if (typeof isConfigAdmin !== "function" || !isConfigAdmin(ctx)) {
        throw { message: "Forbidden", code: 7 };
    }
}

const rpcAdminStatEngineV2Get: nkruntime.RpcFunction = (ctx, _logger, nk, _payload) => {
    v2AdminCheck(ctx);
    const rows = nk.sqlQuery(
        `SELECT
            value->'combat_speed' AS combat_speed,
            value->'stat_engine_v2' AS stat_engine_v2,
            md5(COALESCE(value->'stat_engine_v2', '{}'::jsonb)::text) AS revision,
            (SELECT count(*)::int FROM public.game_heroes WHERE formula_version = 2) AS heroes_v2,
            (SELECT count(*)::int FROM public.game_heroes) AS heroes_total,
            (SELECT count(*)::int FROM jsonb_each(COALESCE(value->'enemy_framework'->'species', '{}'::jsonb)) AS t(k, v) WHERE (v->>'formula_version')::int = 2) AS species_v2,
            (SELECT count(*)::int FROM jsonb_each(COALESCE(value->'enemy_framework'->'species', '{}'::jsonb))) AS species_total
         FROM public.game_config WHERE key = 'progression' LIMIT 1`,
        []
    );
    if (!rows.length || !rows[0].stat_engine_v2) {
        return v2Fail(404, "STAT_ENGINE_V2_NOT_CONFIGURED", "Chưa có cấu hình stat_engine_v2 trong game_config.");
    }
    const r = rows[0];
    return JSON.stringify({
        success: true,
        data: {
            revision: String(r.revision),
            combat_speed: parseJsonb(r.combat_speed) || {},
            stat_engine_v2: parseJsonb(r.stat_engine_v2),
            summary: {
                heroes_v2: Number(r.heroes_v2 || 0),
                heroes_total: Number(r.heroes_total || 0),
                species_v2: Number(r.species_v2 || 0),
                species_total: Number(r.species_total || 0),
            },
        },
    });
};

const rpcAdminStatEngineV2Save: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    v2AdminCheck(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "JSON không hợp lệ."); }
    const expectedRev = typeof req.expected_revision === "string" ? req.expected_revision.trim() : "";
    const reason = typeof req.reason === "string" ? req.reason.trim() : "";
    if (!/^[0-9a-f]{32}$/.test(expectedRev)) return v2Fail(400, "INVALID_REVISION", "Thiếu expected_revision hợp lệ.");
    if (reason.length < 2 || reason.length > 500) return v2Fail(400, "REASON_REQUIRED", "Cần nhập lý do thay đổi (2–500 ký tự).");

    const curRows = nk.sqlQuery(
        `SELECT value->'stat_engine_v2' AS v2, md5(COALESCE(value->'stat_engine_v2', '{}'::jsonb)::text) AS rev
         FROM public.game_config WHERE key = 'progression' LIMIT 1`,
        []
    );
    if (!curRows.length || !curRows[0].v2) return v2Fail(404, "STAT_ENGINE_V2_NOT_CONFIGURED", "Không tìm thấy stat_engine_v2.");
    if (String(curRows[0].rev) !== expectedRev) {
        return v2Fail(409, "REVISION_CONFLICT", "Cấu hình Stat Engine V2 đã thay đổi bởi quản trị viên khác. Hãy tải lại.");
    }

    const current = parseJsonb(curRows[0].v2);
    const next = Object.assign({}, current);
    const capLevel = Number(next.cap_level) || 200;

    if (req.global_base_stats !== undefined) {
        if (!req.global_base_stats || typeof req.global_base_stats !== "object" || Array.isArray(req.global_base_stats)) {
            return v2Fail(422, "INVALID_GLOBAL_BASE", "global_base_stats không hợp lệ.");
        }
        const clean: Record<string, number> = {};
        for (const k of Object.keys(req.global_base_stats)) {
            const v = Number(req.global_base_stats[k]);
            if (!Number.isFinite(v) || v < 0 || v > 1e9) return v2Fail(422, "INVALID_GLOBAL_BASE", "Giá trị nền không hợp lệ: " + k);
            clean[k] = v;
        }
        if (!(clean.hp > 0) || !(clean.atk > 0)) return v2Fail(422, "INVALID_GLOBAL_BASE", "HP và ATK nền phải lớn hơn 0.");
        next.global_base_stats = clean;
    }

    if (req.stat_profiles !== undefined) {
        if (!req.stat_profiles || typeof req.stat_profiles !== "object" || Array.isArray(req.stat_profiles)) {
            return v2Fail(422, "INVALID_STAT_PROFILES", "stat_profiles không hợp lệ.");
        }
        next.stat_profiles = req.stat_profiles;
    }
    if (req.growth_profiles !== undefined) {
        if (!req.growth_profiles || typeof req.growth_profiles !== "object" || Array.isArray(req.growth_profiles)) {
            return v2Fail(422, "INVALID_GROWTH_PROFILES", "growth_profiles không hợp lệ.");
        }
        next.growth_profiles = req.growth_profiles;
    }
    if (req.combat_roles !== undefined) {
        if (!req.combat_roles || typeof req.combat_roles !== "object" || Array.isArray(req.combat_roles)) {
            return v2Fail(422, "INVALID_COMBAT_ROLES", "combat_roles không hợp lệ.");
        }
        for (const roleId of Object.keys(req.combat_roles)) {
            const m = req.combat_roles[roleId]?.multipliers;
            if (!m || typeof m !== "object") return v2Fail(422, "INVALID_COMBAT_ROLES", "Thiếu multipliers cho vai trò: " + roleId);
            for (const sk of Object.keys(m)) {
                const v = Number(m[sk]);
                if (!Number.isFinite(v) || v <= 0 || v > 100000) return v2Fail(422, "INVALID_COMBAT_ROLES", `Hệ số không hợp lệ: ${roleId}.${sk}`);
            }
        }
        next.combat_roles = req.combat_roles;
    }
    if (req.difficulty_profiles !== undefined) {
        if (!req.difficulty_profiles || typeof req.difficulty_profiles !== "object" || Array.isArray(req.difficulty_profiles)) {
            return v2Fail(422, "INVALID_DIFFICULTY", "difficulty_profiles không hợp lệ.");
        }
        for (const diffId of Object.keys(req.difficulty_profiles)) {
            const m = req.difficulty_profiles[diffId]?.multipliers;
            if (!m || typeof m !== "object") return v2Fail(422, "INVALID_DIFFICULTY", "Thiếu multipliers cho độ khó: " + diffId);
            for (const sk of Object.keys(m)) {
                const v = Number(m[sk]);
                if (!Number.isFinite(v) || v <= 0 || v > 100) return v2Fail(422, "INVALID_DIFFICULTY", `Hệ số độ khó không hợp lệ: ${diffId}.${sk}`);
            }
        }
        next.difficulty_profiles = req.difficulty_profiles;
    }
    if (req.balance_profiles !== undefined) {
        if (!req.balance_profiles || typeof req.balance_profiles !== "object" || Array.isArray(req.balance_profiles)) {
            return v2Fail(422, "INVALID_BALANCE_PROFILES", "balance_profiles không hợp lệ.");
        }
        for (const bpId of Object.keys(req.balance_profiles)) {
            const resolved = resolveBalanceBandsV2(req.balance_profiles[bpId], "hp", capLevel);
            if (!resolved.length) {
                return v2Fail(422, "INVALID_BALANCE_PROFILES", `Balance profile "${bpId}" chưa phủ kín liên tục 1..${capLevel}.`);
            }
        }
        next.balance_profiles = req.balance_profiles;
    }
    if (req.professions !== undefined) {
        if (!req.professions || typeof req.professions !== "object" || Array.isArray(req.professions)) {
            return v2Fail(422, "INVALID_PROFESSIONS", "professions không hợp lệ.");
        }
        for (const pid of Object.keys(req.professions)) {
            const p = req.professions[pid];
            if (!p || typeof p !== "object" || typeof p.dao !== "string") {
                return v2Fail(422, "INVALID_PROFESSIONS", "Nghề thiếu dao: " + pid);
            }
            if (p.dao !== "creep" && C366_PLAYABLE_DAOS.indexOf(p.dao) < 0) {
                return v2Fail(422, "INVALID_PROFESSIONS", "Đạo không hợp lệ cho nghề: " + pid);
            }
        }
        next.professions = req.professions;
    }
    if (req.skill_scaling !== undefined) {
        if (!req.skill_scaling || typeof req.skill_scaling !== "object" || Array.isArray(req.skill_scaling)) {
            return v2Fail(422, "INVALID_SKILL_SCALING", "skill_scaling không hợp lệ.");
        }
        const pw = req.skill_scaling.profession_weights;
        if (!pw || typeof pw !== "object" || Array.isArray(pw)) {
            return v2Fail(422, "INVALID_SKILL_SCALING", "Thiếu profession_weights.");
        }
        for (const pid of Object.keys(pw)) {
            const entry = pw[pid];
            const check = validateWeightsC366(entry?.weights, pid);
            if (!check.ok) {
                return v2Fail(422, "INVALID_SKILL_WEIGHTS", `Trọng số nghề "${pid}" không hợp lệ: ${check.error}`);
            }
            if (entry?.experimental_120_weights !== undefined) {
                const expCheck = validateWeightsC366(entry.experimental_120_weights, pid);
                if (!expCheck.ok) {
                    return v2Fail(422, "INVALID_SKILL_WEIGHTS", `Trọng số 120 của "${pid}" không hợp lệ: ${expCheck.error}`);
                }
            }
        }
        next.skill_scaling = req.skill_scaling;
    }
    if (req.characters !== undefined) {
        if (!req.characters || typeof req.characters !== "object" || Array.isArray(req.characters)) {
            return v2Fail(422, "INVALID_CHARACTERS", "characters không hợp lệ.");
        }
        for (const cid of Object.keys(req.characters)) {
            const ch = req.characters[cid];
            const roles: string[] = Array.isArray(ch?.allowed_roles) ? ch.allowed_roles : [];
            const pid = String(ch?.profession_id || "");
            for (const r of roles) {
                if (pid && !isProfessionAllowedForRoleC366(next, pid, r)) {
                    return v2Fail(422, "INVALID_ROLE_PROFESSION", `Nhân vật "${cid}" (vai trò ${r}) không được gán nghề "${pid}".`);
                }
            }
        }
        next.characters = req.characters;
    }

    const updated = nk.sqlQuery(
        `UPDATE public.game_config
         SET value = jsonb_set(value, '{stat_engine_v2}', $2::jsonb, true), updated_at = NOW()
         WHERE key = 'progression'
           AND md5(COALESCE(value->'stat_engine_v2', '{}'::jsonb)::text) = $1
         RETURNING value->'stat_engine_v2' AS v2, md5((value->'stat_engine_v2')::text) AS rev`,
        [expectedRev, JSON.stringify(next)]
    );
    if (!updated.length) {
        return v2Fail(409, "REVISION_CONFLICT", "Cấu hình vừa thay đổi trong lúc lưu. Hãy tải lại.");
    }
    logger.info(JSON.stringify({
        event: "stat_engine_v2.admin.saved",
        actor: ctx.userId || "admin",
        reason,
        revision: String(updated[0].rev),
    }));
    return JSON.stringify({
        success: true,
        data: {
            revision: String(updated[0].rev),
            stat_engine_v2: parseJsonb(updated[0].v2),
        },
    });
};

const rpcAdminSeasonBossList: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    v2AdminCheck(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { req = {}; }
    const seasonRows = nk.sqlQuery(
        `SELECT s.season_id, s.character_id,
                s.total_hp_budget::TEXT AS total_hp_budget,
                s.remaining_hp::TEXT AS remaining_hp,
                s.phase_index, s.combat_attributes, s.status,
                to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_iso,
                COALESCE((SELECT count(*)::int FROM public.c310_season_boss_contribution c WHERE c.season_id = s.season_id), 0) AS participant_count,
                COALESCE((SELECT sum(c.total_damage)::TEXT FROM public.c310_season_boss_contribution c WHERE c.season_id = s.season_id), '0') AS contributed_damage
         FROM public.c310_season_boss_state s
         ORDER BY s.updated_at DESC, s.season_id DESC LIMIT 50`,
        []
    );
    let topContributors: any[] = [];
    const targetSeason = typeof req.season_id === "string" ? req.season_id.trim() : "";
    if (targetSeason && V2_ID_RE.test(targetSeason)) {
        const top = nk.sqlQuery(
            `SELECT user_id::TEXT AS user_id, total_damage::TEXT AS total_damage, attempts,
                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_iso
             FROM public.c310_season_boss_contribution
             WHERE season_id = $1
             ORDER BY total_damage DESC, user_id ASC LIMIT 20`,
            [targetSeason]
        );
        topContributors = top.map((r: any) => ({
            user_id: String(r.user_id),
            total_damage: String(r.total_damage),
            attempts: Number(r.attempts),
            updated_iso: String(r.updated_iso),
        }));
    }
    return JSON.stringify({
        success: true,
        data: {
            seasons: seasonRows.map((r: any) => ({
                season_id: String(r.season_id),
                character_id: String(r.character_id),
                total_hp_budget: String(r.total_hp_budget),
                remaining_hp: String(r.remaining_hp),
                phase_index: Number(r.phase_index),
                combat_attributes: parseJsonb(r.combat_attributes) || {},
                status: String(r.status),
                updated_iso: String(r.updated_iso),
                participant_count: Number(r.participant_count || 0),
                contributed_damage: String(r.contributed_damage || "0"),
            })),
            top_contributors: topContributors,
        },
    });
};

const rpcAdminSeasonBossInit: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    v2AdminCheck(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return v2Fail(400, "INVALID_JSON", "JSON không hợp lệ."); }
    const seasonId = typeof req.season_id === "string" ? req.season_id.trim() : "";
    const charId = typeof req.character_id === "string" ? req.character_id.trim() : "";
    const reason = typeof req.reason === "string" ? req.reason.trim() : "";
    if (!V2_ID_RE.test(seasonId) || !V2_ID_RE.test(charId)) {
        return v2Fail(400, "INVALID_REQUEST", "season_id và character_id không hợp lệ.");
    }
    if (reason.length < 2 || reason.length > 500) {
        return v2Fail(400, "REASON_REQUIRED", "Cần nhập lý do khởi tạo mùa giải.");
    }
    const rawExpectedDamage = typeof req.expected_damage === "string"
        ? req.expected_damage.trim()
        : String(Math.floor(Number(req.expected_damage)));
    const expectedPlayers = Math.floor(Number(req.expected_players));
    const attemptsPerPlayer = Math.floor(Number(req.attempts_per_player));
    const difficultyFactor = Number(req.difficulty_factor);
    const level = Math.max(1, Math.min(200, Math.floor(Number(req.level || 100))));

    if (!/^[1-9][0-9]{0,14}$/.test(rawExpectedDamage)
        || !Number.isSafeInteger(expectedPlayers) || expectedPlayers < 1 || expectedPlayers > 10000000
        || !Number.isSafeInteger(attemptsPerPlayer) || attemptsPerPlayer < 1 || attemptsPerPlayer > 1000
        || !Number.isFinite(difficultyFactor) || difficultyFactor <= 0 || difficultyFactor > 100) {
        return v2Fail(422, "INVALID_BUDGET_INPUT", "Tham số tính ngân sách HP 64-bit không hợp lệ.");
    }

    const catalog = v2ReadCatalog(nk);
    const character = catalog?.characters?.[charId];
    if (!catalog || !character) {
        return v2Fail(404, "CHARACTER_NOT_FOUND", "Không tìm thấy nhân vật trong stat_engine_v2.");
    }
    const evaluated = evaluateCharacterV2(catalog, character, "season_boss", level, Number(catalog.cap_level) || 200, {}, "");
    if (!evaluated) {
        return v2Fail(422, "ROLE_NOT_ALLOWED", "Nhân vật này không được phép dùng vai trò season_boss.");
    }

    const budgetRow = nk.sqlQuery(
        `SELECT public.c310_season_boss_budget($1::bigint, $2, $3, $4::numeric)::TEXT AS budget`,
        [rawExpectedDamage, expectedPlayers, attemptsPerPlayer, difficultyFactor]
    )[0];
    const budget = String(budgetRow?.budget || "-1");
    if (budget === "-1" || !/^[1-9][0-9]{0,15}$/.test(budget)) {
        return v2Fail(422, "BUDGET_OVERFLOW", "Ngân sách HP vượt giới hạn an toàn 64-bit.");
    }

    try {
        const inserted = nk.sqlQuery(
            `INSERT INTO public.c310_season_boss_state(season_id, character_id, total_hp_budget, remaining_hp, phase_index, combat_attributes, status)
             VALUES ($1, $2, $3::bigint, $3::bigint, 1, $4::jsonb, 'active')
             RETURNING season_id, character_id, total_hp_budget::TEXT AS total_hp_budget, remaining_hp::TEXT AS remaining_hp, phase_index, combat_attributes, status`,
            [seasonId, charId, budget, JSON.stringify(evaluated.attributes)]
        );
        logger.info(JSON.stringify({
            event: "season_boss.admin.initialized",
            actor: ctx.userId || "admin",
            season_id: seasonId,
            character_id: charId,
            total_hp_budget: budget,
            reason,
        }));
        const row = inserted[0];
        return JSON.stringify({
            success: true,
            data: {
                season_id: String(row.season_id),
                character_id: String(row.character_id),
                total_hp_budget: String(row.total_hp_budget),
                remaining_hp: String(row.remaining_hp),
                phase_index: Number(row.phase_index),
                combat_attributes: parseJsonb(row.combat_attributes) || {},
                status: String(row.status),
            },
        });
    } catch (e: any) {
        if (String(e?.message || e || "").indexOf("duplicate key") >= 0) {
            return v2Fail(409, "SEASON_ALREADY_EXISTS", "Mã mùa giải (season_id) đã tồn tại.");
        }
        return v2Fail(500, "INIT_FAILED", "Không thể khởi tạo Boss Mùa Giải.");
    }
};

const rpcAdminHistoryAuditList: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    v2AdminCheck(ctx);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { req = {}; }
    const source = req.source === "thien_dao_fight" ? "thien_dao_fight" : "match_session";
    const recordId = typeof req.record_id === "string" ? req.record_id.trim() : "";

    if (recordId) {
        if (!/^[0-9a-f-]{36}$/i.test(recordId)) return v2Fail(400, "INVALID_UUID", "record_id không hợp lệ.");
        const auditRows = nk.sqlQuery(
            `SELECT log_economy.c310_audit_history_record($1, $2::uuid) AS audit`,
            [source, recordId]
        );
        const audit = auditRows.length && auditRows[0].audit ? parseJsonb(auditRows[0].audit) : null;
        if (!audit) return v2Fail(404, "RECORD_NOT_FOUND", "Không tìm thấy bản ghi lịch sử.");
        return JSON.stringify({ success: true, data: { source, record_id: recordId, audit } });
    }

    const limit = Math.max(1, Math.min(100, Math.floor(Number(req.limit || 25))));
    const fvFilter = req.formula_version === 1 || req.formula_version === 2 ? req.formula_version : null;

    if (source === "thien_dao_fight") {
        const stats = nk.sqlQuery(
            `SELECT
                count(*) FILTER (WHERE formula_version = 1)::int AS v1_count,
                count(*) FILTER (WHERE formula_version = 2)::int AS v2_count,
                count(*) FILTER (WHERE formula_version IS NULL)::int AS missing_count
             FROM log_economy.thien_dao_fight`,
            []
        )[0] || {};
        const rows = nk.sqlQuery(
            `SELECT fight_id::TEXT AS record_id, server_id, user_id::TEXT AS user_id,
                    status, COALESCE(verdict, '') AS verdict,
                    formula_version, speed_version, COALESCE(catalog_version, '') AS catalog_version,
                    to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_iso
             FROM log_economy.thien_dao_fight
             WHERE ($1::smallint IS NULL OR formula_version = $1::smallint)
             ORDER BY started_at DESC, fight_id DESC LIMIT $2`,
            [fvFilter, limit]
        );
        return JSON.stringify({
            success: true,
            data: {
                source,
                counts: {
                    v1: Number(stats.v1_count || 0),
                    v2: Number(stats.v2_count || 0),
                    missing: Number(stats.missing_count || 0),
                },
                rows: rows.map((r: any) => ({
                    record_id: String(r.record_id),
                    scope: String(r.server_id || ""),
                    user_id: String(r.user_id || ""),
                    status: String(r.status || ""),
                    verdict: String(r.verdict || ""),
                    formula_version: r.formula_version === null ? null : Number(r.formula_version),
                    speed_version: r.speed_version === null ? null : Number(r.speed_version),
                    catalog_version: String(r.catalog_version || ""),
                    created_iso: String(r.created_iso || ""),
                })),
            },
        });
    }

    const stats = nk.sqlQuery(
        `SELECT
            count(*) FILTER (WHERE formula_version = 1)::int AS v1_count,
            count(*) FILTER (WHERE formula_version = 2)::int AS v2_count,
            count(*) FILTER (WHERE formula_version IS NULL)::int AS missing_count
         FROM log_economy.match_session`,
        []
    )[0] || {};
    const rows = nk.sqlQuery(
        `SELECT match_id::TEXT AS record_id, scope, user_id::TEXT AS user_id,
                status, COALESCE(verdict, '') AS verdict,
                formula_version, speed_version, COALESCE(catalog_version, '') AS catalog_version,
                to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_iso
         FROM log_economy.match_session
         WHERE ($1::smallint IS NULL OR formula_version = $1::smallint)
         ORDER BY started_at DESC, match_id DESC LIMIT $2`,
        [fvFilter, limit]
    );
    return JSON.stringify({
        success: true,
        data: {
            source,
            counts: {
                v1: Number(stats.v1_count || 0),
                v2: Number(stats.v2_count || 0),
                missing: Number(stats.missing_count || 0),
            },
            rows: rows.map((r: any) => ({
                record_id: String(r.record_id),
                scope: String(r.scope || ""),
                user_id: String(r.user_id || ""),
                status: String(r.status || ""),
                verdict: String(r.verdict || ""),
                formula_version: r.formula_version === null ? null : Number(r.formula_version),
                speed_version: r.speed_version === null ? null : Number(r.speed_version),
                catalog_version: String(r.catalog_version || ""),
                created_iso: String(r.created_iso || ""),
            })),
        },
    });
};
