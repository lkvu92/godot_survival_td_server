// C181 — Tâm Ma Tháp V2 (schema_version = 2)
// Shared resolvers, structural validator, preview, draft/publish/history/rollback admin RPCs.

const TOWER_V2_STAT_KEYS = [
    "hp",
    "atk",
    "def",
    "move_speed",
    "attack_speed",
    "attack_range",
    "crit_rate",
    "crit_damage",
    "regen_percent_per_10s",
    "element_resist_pct",
] as const;

const TOWER_V2_POSITIVE_STATS: Record<string, boolean> = {
    hp: true,
    atk: true,
    move_speed: true,
    attack_speed: true,
    attack_range: true,
};

const TOWER_V2_EXP_PRESETS = ["current_level_floor_percent", "fixed_exp", "level_percent_exp"] as const;

const TOWER_V2_DEFAULT_HERO_BY_FLOOR: Record<number, string> = {
    1: "hero_1", 2: "hero_2", 3: "hero_3", 4: "hero_4", 5: "hero_5",
    6: "hero_1", 7: "hero_2", 8: "hero_3", 9: "hero_4", 10: "hero_5",
    11: "hero_1", 12: "hero_2", 13: "hero_3", 14: "hero_4", 15: "hero_5",
    16: "hero_1", 17: "hero_2", 18: "hero_3", 19: "hero_4", 20: "hero_5",
    21: "hero_10", 22: "hero_9", 23: "hero_7", 24: "hero_8", 25: "hero_6",
    26: "hero_10", 27: "hero_9", 28: "hero_7", 29: "hero_8", 30: "hero_6",
};

const TOWER_V2_DEFAULT_DOMAIN_BY_FLOOR: Record<number, number> = {
    21: 15, 22: 17, 23: 18, 24: 19, 25: 21,
    26: 23, 27: 24, 28: 25, 29: 26, 30: 27,
};

interface TowerValidationIssue {
    path: string;
    code: string;
    message: string;
}

function towerRound4(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 10000) / 10000;
}

function towerObj(value: unknown): Record<string, any> {
    if (typeof parseJsonb === "function") value = parseJsonb(value);
    if (typeof value === "string") {
        try { value = JSON.parse(value); } catch (_) { return {}; }
    }
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, any>)
        : {};
}

function towerArr(value: unknown): any[] {
    if (typeof parseJsonb === "function") value = parseJsonb(value);
    if (typeof value === "string") {
        try { value = JSON.parse(value); } catch (_) { return []; }
    }
    return Array.isArray(value) ? value : [];
}

function createTrialTowerAdminTables(_nk: nkruntime.Nakama): void {
    // Tables `public.admin_trial_tower_draft` and `public.admin_trial_tower_releases`
    // are provisioned by DB migration `server/db/migrations/0013_trial_tower_v2_admin.sql`
    // with explicit DML/sequence grants to `ttl_game_runtime` (no runtime DDL on schema public).
}

function towerDefaultHeroForFloor(floorNumber: number): string {
    if (TOWER_V2_DEFAULT_HERO_BY_FLOOR[floorNumber]) return TOWER_V2_DEFAULT_HERO_BY_FLOOR[floorNumber];
    if (floorNumber <= 20) return ["hero_1", "hero_2", "hero_3", "hero_4", "hero_5"][(floorNumber - 1) % 5];
    return ["hero_10", "hero_9", "hero_7", "hero_8", "hero_6"][(floorNumber - 21) % 5];
}

function towerUpgradeV1ToV2(rawInput: unknown): Record<string, any> | null {
    const raw = towerObj(rawInput);
    if (!Object.keys(raw).length) return null;
    if (Number(raw.schema_version) === 2) return JSON.parse(JSON.stringify(raw));
    // Only upgrade structurally recognizable V1 configs (must have floors array)
    if (!Array.isArray(raw.floors) || raw.floors.length === 0) return null;
    const baseStat = Number.isFinite(Number(raw.base_stat_multiplier)) ? Number(raw.base_stat_multiplier) : 0.7;
    const statStep = Number.isFinite(Number(raw.stat_increase_per_floor)) ? Number(raw.stat_increase_per_floor) : 0.1;
    const speedStep = Number.isFinite(Number(raw.speed_increase_per_floor)) ? Number(raw.speed_increase_per_floor) : 0.05;
    const dailyTickets = Number.isInteger(Number(raw.daily_tickets)) ? Number(raw.daily_tickets) : 2;
    const ticketCap = Number.isInteger(Number(raw.ticket_cap)) ? Number(raw.ticket_cap) : 20;
    const floors = raw.floors.map((src: any, idx: number) => {
        const floorNum = Number.isInteger(Number(src && src.floor)) ? Number(src.floor) : idx + 1;
        const statMul = towerRound4(baseStat + (floorNum - 1) * statStep);
        const speedMul = towerRound4(baseStat + (floorNum - 1) * speedStep);
        return {
            floor: floorNum,
            hero_id: towerDefaultHeroForFloor(floorNum),
            hero_level: { mode: "mirror_player", level: null },
            stat_multipliers: {
                hp: statMul,
                atk: statMul,
                def: statMul,
                move_speed: 1,
                attack_speed: speedMul,
                attack_range: 1,
                crit_rate: 1,
                crit_damage: 1,
                regen_percent_per_10s: 1,
                element_resist_pct: 1,
            },
            cooldown_speed_multiplier: speedMul,
            than_luan: floorNum >= 11 ? { mode: "mirror_player", level: null } : { mode: "disabled", level: 0 },
            domain: floorNum >= 21
                ? { mode: "fixed_level", level: TOWER_V2_DEFAULT_DOMAIN_BY_FLOOR[floorNum] || Math.min(30, 15 + (floorNum - 21)) }
                : { mode: "disabled", level: 0 },
            first_rewards: JSON.parse(JSON.stringify(Array.isArray(src && src.first_rewards) ? src.first_rewards : [])),
            repeat_rewards: JSON.parse(JSON.stringify(Array.isArray(src && src.repeat_rewards) ? src.repeat_rewards : [])),
        };
    });
    const combatRules = Object.assign({
        damage_multiplier: 0.5,
        frenzy_after_sec: 90,
        frenzy_atk_per_sec: 0.05,
        frenzy_resist_per_sec: 0.5,
        frenzy_resist_cap: 90,
        frenzy_control_resist_per_sec: 0.02,
    }, towerObj(raw.combat_rules));
    return {
        schema_version: 2,
        settings: { enabled: true, daily_tickets: dailyTickets, ticket_cap: ticketCap },
        arena: JSON.parse(JSON.stringify(towerObj(raw.arena))),
        preparation: JSON.parse(JSON.stringify(towerObj(raw.preparation))),
        combat_rules: combatRules,
        reward_rules: {
            exp_preset: "current_level_floor_percent",
            exp_factor: 0.005,
            exp_round_step: 5000,
            exp_min_amount: 0,
            exp_fixed_amount: 0,
            exp_level_percent: 0,
        },
        floors,
    };
}

function towerReadLiveConfig(nk: nkruntime.Nakama): { config: Record<string, any> | null; releaseId: string } {
    const raw = readContentConfig(nk, "trial_tower");
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.keys(raw).length) {
        return { config: null, releaseId: "" };
    }
    const config = Number(raw.schema_version) === 2 ? raw : towerUpgradeV1ToV2(raw);
    let releaseId = "";
    if (typeof getActiveContentReleaseId === "function") {
        releaseId = getActiveContentReleaseId(nk) || "";
    }
    if (!releaseId) {
        try {
            const relRows = nk.sqlQuery("SELECT release_id FROM admin_trial_tower_releases ORDER BY seq DESC LIMIT 1", []);
            if (relRows.length && relRows[0].release_id) releaseId = String(relRows[0].release_id);
        } catch (_) { /* table may not exist in minimal unit test mocks */ }
    }
    return { config, releaseId };
}

function towerReadReleaseConfig(nk: nkruntime.Nakama, towerReleaseId: string): Record<string, any> | null {
    if (!towerReleaseId) return null;
    try {
        const rows = nk.sqlQuery("SELECT config FROM admin_trial_tower_releases WHERE release_id = $1 LIMIT 1", [towerReleaseId]);
        if (rows.length && rows[0].config) {
            return parseJsonb(rows[0].config);
        }
    } catch (_) { /* ignore when release table is absent */ }
    try {
        if (typeof c401LoadEntityBlob === "function") {
            const blob = c401LoadEntityBlob(nk, towerReleaseId, "tower_floor", "active");
            if (blob && blob.payload && Object.keys(blob.payload).length) {
                return Number(blob.payload.schema_version) === 2 ? blob.payload : towerUpgradeV1ToV2(blob.payload);
            }
        }
    } catch (_) { /* fallback to live */ }
    return null;
}

function towerResolveFloor(config: Record<string, any>, floorNumber: number): Record<string, any> | null {
    if (!config || !Array.isArray(config.floors) || !Number.isInteger(floorNumber) || floorNumber < 1 || floorNumber > config.floors.length) {
        return null;
    }
    const f = config.floors[floorNumber - 1];
    if (!f || Number(f.floor) !== floorNumber) {
        return config.floors.find((row: any) => row && Number(row.floor) === floorNumber) || null;
    }
    return f;
}

function towerResolveHeroLevel(
    nk: nkruntime.Nakama,
    floorDef: Record<string, any>,
    playerHeroLevel: number,
    maxHeroLevelOverride?: number
): { mode: string; requested_level: number | null; resolved_level: number } {
    const cap = maxHeroLevelOverride && maxHeroLevelOverride > 0
        ? maxHeroLevelOverride
        : (typeof progressionMaxHeroLevel === "function" ? progressionMaxHeroLevel(nk) : 99);
    const spec = towerObj(floorDef.hero_level);
    const mode = String(spec.mode || "mirror_player");
    if (mode === "fixed_level") {
        const lvl = Number(spec.level);
        if (!Number.isInteger(lvl) || lvl < 1 || lvl > cap) {
            throw Error("TOWER_HERO_LEVEL_INVALID");
        }
        return { mode, requested_level: lvl, resolved_level: lvl };
    }
    if (mode === "mirror_player") {
        const clamped = Math.max(1, Math.min(cap, Math.floor(Number(playerHeroLevel) || 1)));
        return { mode, requested_level: null, resolved_level: clamped };
    }
    throw Error("TOWER_HERO_LEVEL_MODE_INVALID");
}

function towerResolveThanLuan(
    nk: nkruntime.Nakama,
    floorDef: Record<string, any>,
    profile: Record<string, any>,
    tlCfgOverride?: Record<string, any> | null
): { mode: string; requested_level: number | null; resolved_level: number; stats: Record<string, number>; snapshot: Record<string, any> } {
    const spec = towerObj(floorDef.than_luan);
    const mode = String(spec.mode || "disabled");
    if (mode === "disabled") {
        return { mode: "disabled", requested_level: 0, resolved_level: 0, stats: {}, snapshot: {} };
    }
    let tlCfg = tlCfgOverride;
    if (!tlCfg) {
        try {
            tlCfg = thanLuanConfig(nk);
        } catch (_) {
            throw Error("THAN_LUAN_CATALOG_UNAVAILABLE");
        }
    }
    if (!tlCfg || !Array.isArray(tlCfg.levels) || !tlCfg.levels.length || !Number.isInteger(Number(tlCfg.max_level))) {
        throw Error("THAN_LUAN_CATALOG_UNAVAILABLE");
    }
    const maxLvl = Number(tlCfg.max_level);
    if (mode === "fixed_level") {
        const lvl = Number(spec.level);
        if (!Number.isInteger(lvl) || lvl < 1 || lvl > maxLvl) {
            throw Error("TOWER_THAN_LUAN_LEVEL_INVALID");
        }
        const row = tlCfg.levels[lvl - 1];
        if (!row) throw Error("THAN_LUAN_CATALOG_UNAVAILABLE");
        return {
            mode,
            requested_level: lvl,
            resolved_level: lvl,
            stats: Object.assign({}, towerObj(row.stats)),
            snapshot: JSON.parse(JSON.stringify(row)),
        };
    }
    if (mode === "mirror_player") {
        const userLevel = Number(profile && profile.level || 1);
        const unlockLevel = Number(tlCfg.unlock_level || 30);
        const playerTl = towerObj(profile && profile.than_luan);
        const rawLevel = userLevel >= unlockLevel ? Number(playerTl.level || 0) : 0;
        const resolved = Number.isInteger(rawLevel) && rawLevel > 0 ? Math.min(maxLvl, rawLevel) : 0;
        if (resolved <= 0) {
            return { mode, requested_level: null, resolved_level: 0, stats: {}, snapshot: {} };
        }
        const row = tlCfg.levels[resolved - 1];
        if (!row) throw Error("THAN_LUAN_CATALOG_UNAVAILABLE");
        return {
            mode,
            requested_level: null,
            resolved_level: resolved,
            stats: Object.assign({}, towerObj(row.stats)),
            snapshot: JSON.parse(JSON.stringify(row)),
        };
    }
    throw Error("TOWER_THAN_LUAN_MODE_INVALID");
}

function towerBuildDomainSnapshotAtLevel(
    bundle: HeroDomainBundle,
    demonHeroId: string,
    level: number,
    affinities: Record<string, number>
): { self_stats: Record<string, number>; snapshot: Record<string, any> } {
    if (level <= 0) return { self_stats: {}, snapshot: {} };
    const lvlRow = bundle.levels.find((l) => l.level === level);
    const kit = bundle.kits.find((k) => k.hero_id === demonHeroId);
    if (!lvlRow || !kit) throw Error("DOMAIN_KIT_UNAVAILABLE");
    const elemKey = String(kit.element || "").trim().toLowerCase();
    const affinity = Math.max(0, Math.min(400, Number(affinities && affinities[elemKey] || 0)));
    const effectiveAmp = typeof hdComputeEffectiveDomainAmp === "function"
        ? hdComputeEffectiveDomainAmp(lvlRow.domain_amp_pct, affinity)
        : towerRound4(lvlRow.domain_amp_pct * (1 + affinity / 500));
    const t1 = towerObj(towerObj(kit.tier_effects).tier_1);
    const kitPulse = Number(t1.pulse_interval_sec || 0);
    const resolvedPulse = kitPulse >= 0.2 && kitPulse <= 10.0 ? kitPulse : bundle.config.pulse_interval_sec;
    const selfStats = typeof hdComputeSelfStats === "function"
        ? hdComputeSelfStats(bundle, demonHeroId, level)
        : {};
    return {
        self_stats: selfStats,
        snapshot: {
            version: bundle.config.version,
            hero_id: demonHeroId,
            domain_id: kit.domain_id,
            display_name: kit.display_name,
            element: kit.element,
            level,
            tier: lvlRow.tier,
            radius_px: lvlRow.radius_px,
            domain_amp_pct: lvlRow.domain_amp_pct,
            element_affinity: affinity,
            effective_domain_amp_pct: effectiveAmp,
            pulse_interval_sec: resolvedPulse,
            self_stats: selfStats,
            tier_effects: kit.tier_effects,
        },
    };
}

function towerResolveDomain(
    nk: nkruntime.Nakama,
    floorDef: Record<string, any>,
    demonHeroId: string,
    playerHeroId: string,
    playerHeroLevel: number,
    profile: Record<string, any>,
    demonAffinities: Record<string, number>,
    hdBundleOverride?: HeroDomainBundle | null
): { mode: string; requested_level: number | null; resolved_level: number; self_stats: Record<string, number>; snapshot: Record<string, any> } {
    const spec = towerObj(floorDef.domain);
    const mode = String(spec.mode || "disabled");
    if (mode === "disabled") {
        return { mode: "disabled", requested_level: 0, resolved_level: 0, self_stats: {}, snapshot: {} };
    }
    const bundle = hdBundleOverride !== undefined
        ? hdBundleOverride
        : (typeof hdReadBundle === "function" ? hdReadBundle(nk) : null);
    if (!bundle || (typeof hdValidateBundle === "function" && hdValidateBundle(bundle))) {
        throw Error("DOMAIN_CATALOG_UNAVAILABLE");
    }
    const kit = bundle.kits.find((k) => k.hero_id === demonHeroId);
    if (!kit) {
        throw Error("DOMAIN_KIT_MISSING:" + demonHeroId);
    }
    const maxLvl = Number(bundle.config.max_level || 30);
    if (mode === "fixed_level") {
        const lvl = Number(spec.level);
        if (!Number.isInteger(lvl) || lvl < 1 || lvl > maxLvl) {
            throw Error("TOWER_DOMAIN_LEVEL_INVALID");
        }
        const built = towerBuildDomainSnapshotAtLevel(bundle, demonHeroId, lvl, demonAffinities);
        return {
            mode,
            requested_level: lvl,
            resolved_level: lvl,
            self_stats: built.self_stats,
            snapshot: built.snapshot,
        };
    }
    if (mode === "mirror_player") {
        const userLevel = Number(profile && profile.level || 1);
        if (userLevel < bundle.config.unlock_user_level || Number(playerHeroLevel || 1) < bundle.config.unlock_hero_level) {
            return { mode, requested_level: null, resolved_level: 0, self_stats: {}, snapshot: {} };
        }
        const progress = typeof hdReadProfileProgress === "function"
            ? hdReadProfileProgress(profile || {})
            : {};
        const entry = progress[playerHeroId];
        const resolved = entry && Number.isInteger(entry.level) && entry.level > 0
            ? Math.min(maxLvl, entry.level)
            : 0;
        if (resolved <= 0) {
            return { mode, requested_level: null, resolved_level: 0, self_stats: {}, snapshot: {} };
        }
        const built = towerBuildDomainSnapshotAtLevel(bundle, demonHeroId, resolved, demonAffinities);
        return {
            mode,
            requested_level: null,
            resolved_level: resolved,
            self_stats: built.self_stats,
            snapshot: built.snapshot,
        };
    }
    throw Error("TOWER_DOMAIN_MODE_INVALID");
}

function towerEvaluateHeroV2AtLevel(
    heroRow: Record<string, any>,
    level: number,
    cap: number
): Record<string, number> {
    if (!heroRow || Number(heroRow.formula_version) !== 2) {
        throw Error("TOWER_HERO_V2_REQUIRED:" + String(heroRow && heroRow.id || "?"));
    }
    const baseAttrs = towerObj(heroRow.attributes);
    const levelUp = towerObj(heroRow.level_up_stats);
    const balanceX = towerArr(heroRow.balance_x);
    const balanceStats = towerObj(heroRow.balance_stats);
    if (!balanceX.length || cumulativeV2(balanceX, level, cap) < 0) {
        throw Error("TOWER_HERO_BALANCE_V2_INVALID:" + String(heroRow.id || "?"));
    }
    const out: Record<string, number> = {};
    for (const k of Object.keys(baseAttrs)) {
        const v = Number(baseAttrs[k]);
        if (Number.isFinite(v)) out[k] = towerRound4(v);
    }
    for (const stat of Object.keys(levelUp)) {
        const growth = Number(levelUp[stat]);
        if (!Number.isFinite(growth) || growth < 0) {
            throw Error("TOWER_HERO_GROWTH_INVALID:" + stat);
        }
        const bands = Array.isArray(balanceStats[stat]) && balanceStats[stat].length ? balanceStats[stat] : balanceX;
        const factor = cumulativeV2(bands, level, cap);
        if (factor < 0) {
            throw Error("TOWER_HERO_BALANCE_STAT_INVALID:" + stat);
        }
        const baseVal = Number(baseAttrs[stat] || 0);
        out[stat] = towerRound4(baseVal + growth * factor);
    }
    return out;
}

function towerRoundAttributes4(attrs: Record<string, any>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const k of Object.keys(attrs || {})) {
        const n = Number(attrs[k]);
        if (Number.isFinite(n)) out[k] = towerRound4(n);
    }
    return out;
}

function towerBuildDemonAttributes(
    nk: nkruntime.Nakama,
    floorDef: Record<string, any>,
    demonHeroRow: Record<string, any>,
    demonHeroLevel: number,
    tlResolved: { resolved_level: number; stats: Record<string, number> },
    domainResolved: { resolved_level: number; self_stats: Record<string, number> },
    catalog?: { progression?: Record<string, any> } | null,
    maxHeroLevelOverride?: number
): {
    hero_base_at_level: Record<string, number>;
    after_multipliers: Record<string, number>;
    after_than_luan: Record<string, number>;
    final_attributes: Record<string, number>;
} {
    const cap = maxHeroLevelOverride && maxHeroLevelOverride > 0
        ? maxHeroLevelOverride
        : (typeof progressionMaxHeroLevel === "function" ? progressionMaxHeroLevel(nk) : 99);
    const heroBaseAtLevel = towerEvaluateHeroV2AtLevel(demonHeroRow, demonHeroLevel, cap);

    const mults = towerObj(floorDef.stat_multipliers);
    const cdSpeedMul = Number(floorDef.cooldown_speed_multiplier);
    if (!Number.isFinite(cdSpeedMul) || cdSpeedMul <= 0) {
        throw Error("TOWER_COOLDOWN_MULTIPLIER_INVALID");
    }
    const afterMultipliers: Record<string, number> = Object.assign({}, heroBaseAtLevel);
    for (const stat of TOWER_V2_STAT_KEYS) {
        const m = Number(mults[stat]);
        if (!Number.isFinite(m) || (TOWER_V2_POSITIVE_STATS[stat] ? m <= 0 : m < 0)) {
            throw Error("TOWER_STAT_MULTIPLIER_INVALID:" + stat);
        }
        const baseVal = Number(heroBaseAtLevel[stat] || 0);
        afterMultipliers[stat] = towerRound4(baseVal * m);
    }
    // Preserve basic_attack_range fallback when attack_range is missing on hero
    if (afterMultipliers.attack_range === undefined || afterMultipliers.attack_range <= 0) {
        const fallbackRange = Number(demonHeroRow.basic_attack_range || heroBaseAtLevel.attack_range || 500);
        afterMultipliers.attack_range = towerRound4(fallbackRange * Number(mults.attack_range || 1));
    }
    const baseCdMul = Number(afterMultipliers.skill_cooldown_mul || 1);
    afterMultipliers.skill_cooldown_mul = towerRound4(baseCdMul / cdSpeedMul);

    // Apply Than Luan stats (identical semantics to player)
    const afterThanLuan: Record<string, number> = Object.assign({}, afterMultipliers);
    if (tlResolved && tlResolved.resolved_level > 0 && tlResolved.stats) {
        for (const k of Object.keys(tlResolved.stats)) {
            const v = Number(tlResolved.stats[k]);
            if (Number.isFinite(v)) afterThanLuan[k] = towerRound4(v);
        }
    }

    // Apply Domain self_stats via authoritative hdApplyStatsToAttributes
    const prog = towerObj(catalog && catalog.progression);
    const elementCfg = towerObj(prog.element_combat);
    const cpCfg = towerObj(prog.combat_power);
    let finalRaw: Record<string, any> = Object.assign({}, afterThanLuan);
    if (domainResolved && domainResolved.resolved_level > 0 && domainResolved.self_stats && Object.keys(domainResolved.self_stats).length) {
        finalRaw = typeof hdApplyStatsToAttributes === "function"
            ? hdApplyStatsToAttributes(afterThanLuan, domainResolved.self_stats, elementCfg, cpCfg)
            : afterThanLuan;
    }
    const finalAttributes = towerRoundAttributes4(finalRaw);
    if (!(finalAttributes.hp > 0) || !(finalAttributes.atk > 0) || !(finalAttributes.attack_speed > 0)) {
        throw Error("TOWER_DEMON_ATTRIBUTES_INVALID");
    }
    return {
        hero_base_at_level: heroBaseAtLevel,
        after_multipliers: afterMultipliers,
        after_than_luan: afterThanLuan,
        final_attributes: finalAttributes,
    };
}

function towerComputeExpAmount(
    nk: nkruntime.Nakama,
    reward: Record<string, any>,
    userLevel: number,
    floor: number,
    rewardRules?: Record<string, any> | null,
    cachedNextExp?: number
): number {
    const maxUserLvl = cachedNextExp !== undefined ? 999 : (typeof progressionMaxUserLevel === "function" ? progressionMaxUserLevel(nk) : 99);
    if (!Number.isInteger(userLevel) || userLevel < 1 || userLevel > maxUserLvl) {
        throw Error("TOWER_PROFILE_LEVEL_INVALID");
    }
    const rules = towerObj(rewardRules);
    const preset = String(reward.formula || rules.exp_preset || "current_level_floor_percent");
    const step = Math.max(1, Math.floor(Number(reward.round_step ?? rules.exp_round_step ?? 5000) || 5000));
    const minAmount = Math.max(0, Math.floor(Number(reward.min_amount ?? rules.exp_min_amount ?? 0) || 0));

    let computed = 0;
    if (preset === "fixed_exp") {
        const fixed = Number(reward.amount ?? rules.exp_fixed_amount ?? 0);
        if (!Number.isFinite(fixed) || fixed < 0) throw Error("TOWER_REWARD_INVALID");
        computed = Math.floor(fixed);
    } else if (preset === "level_percent_exp") {
        const nextExp = cachedNextExp !== undefined ? cachedNextExp : progressionNextUserExp(nk, userLevel);
        const pct = Number(reward.percent ?? rules.exp_level_percent ?? 0);
        if (!Number.isFinite(pct) || pct < 0 || pct > 1000) throw Error("TOWER_REWARD_INVALID");
        const raw = nextExp * (pct / 100);
        computed = step > 1 ? Math.ceil(raw / step) * step : Math.ceil(raw);
    } else if (preset === "current_level_floor_percent") {
        const nextExp = cachedNextExp !== undefined ? cachedNextExp : progressionNextUserExp(nk, userLevel);
        const factor = Number(reward.factor ?? rules.exp_factor ?? 0.005);
        if (!Number.isFinite(factor) || factor < 0) throw Error("TOWER_REWARD_INVALID");
        const raw = nextExp * factor * userLevel * floor / 100;
        computed = step > 1 ? Math.ceil(raw / step) * step : Math.ceil(raw);
    } else {
        throw Error("TOWER_REWARD_FORMULA_INVALID");
    }
    const finalAmt = Math.max(minAmount, computed);
    if (!Number.isSafeInteger(finalAmt) || finalAmt < 0) throw Error("TOWER_REWARD_INVALID");
    return finalAmt;
}

function towerResolveRewards(
    nk: nkruntime.Nakama,
    rewards: any[],
    profile: Record<string, any>,
    floor: number,
    rewardRules?: Record<string, any> | null,
    itemCatalogMap?: Record<string, Record<string, any>> | null,
    cachedNextExp?: number
): any[] {
    if (!Array.isArray(rewards)) throw Error("TOWER_REWARD_INVALID");
    const userLevel = Number(profile && profile.level || 1);
    return rewards.map((r) => {
        if (!r || typeof r !== "object" || ["exp", "gold", "gems", "item"].indexOf(String(r.kind)) < 0) {
            throw Error("TOWER_REWARD_INVALID");
        }
        const kind = String(r.kind);
        const amount = kind === "exp"
            ? towerComputeExpAmount(nk, r, userLevel, floor, rewardRules, cachedNextExp)
            : Number(r.amount);
        if (!Number.isSafeInteger(amount) || amount < 0 || (kind === "item" && (!r.item_id || typeof r.item_id !== "string"))) {
            throw Error("TOWER_REWARD_INVALID");
        }
        const entry: Record<string, any> = Object.assign({}, r, {
            amount,
            label: kind === "exp" ? `${amount} EXP` : (typeof r.label === "string" && r.label.trim() ? r.label : `${amount} ${kind}`),
        });
        if (kind === "item" && itemCatalogMap && itemCatalogMap[r.item_id]) {
            const meta = itemCatalogMap[r.item_id];
            entry.item_name = String(meta.display_name || meta.name || r.item_id);
            entry.icon_id = String(meta.icon_id || r.item_id);
            entry.rarity = String(meta.rarity || "common");
        }
        return entry;
    });
}

function towerLoadValidationCatalogs(nk: nkruntime.Nakama): {
    heroesById: Record<string, Record<string, any>>;
    itemsById: Record<string, Record<string, any>>;
    skillsById: Record<string, Record<string, any>>;
    thanLuanMax: number;
    domainBundle: HeroDomainBundle | null;
    domainKitsByHero: Record<string, HeroDomainKitRow>;
    maxHeroLevel: number;
    maxUserLevel: number;
} {
    const heroRows = nk.sqlQuery("SELECT * FROM game_heroes ORDER BY id", []).map(processHero);
    const heroesById: Record<string, Record<string, any>> = {};
    for (const h of heroRows) heroesById[String(h.id)] = h;

    const itemRows = nk.sqlQuery("SELECT id, display_name, icon_id, rarity, category AS type FROM game_items ORDER BY sort_order, id", []);
    const itemsById: Record<string, Record<string, any>> = {};
    for (const it of itemRows) itemsById[String(it.id)] = it;

    const skillRows = nk.sqlQuery("SELECT * FROM game_skills ORDER BY id", []).map(processSkill);
    const skillsById: Record<string, Record<string, any>> = {};
    for (const sk of skillRows) skillsById[String(sk.id)] = sk;

    let thanLuanMax = 50;
    try {
        const tl = thanLuanConfig(nk);
        if (tl && Number.isInteger(Number(tl.max_level))) thanLuanMax = Number(tl.max_level);
    } catch (_) { /* fallback */ }

    const domainBundle = typeof hdReadBundle === "function" ? hdReadBundle(nk) : null;
    const domainKitsByHero: Record<string, HeroDomainKitRow> = {};
    if (domainBundle && Array.isArray(domainBundle.kits)) {
        for (const k of domainBundle.kits) domainKitsByHero[k.hero_id] = k;
    }

    const maxHeroLevel = typeof progressionMaxHeroLevel === "function" ? progressionMaxHeroLevel(nk) : 99;
    const maxUserLevel = typeof progressionMaxUserLevel === "function" ? progressionMaxUserLevel(nk) : 99;
    return { heroesById, itemsById, skillsById, thanLuanMax, domainBundle, domainKitsByHero, maxHeroLevel, maxUserLevel };
}

function towerValidateConfig(
    nk: nkruntime.Nakama,
    rawConfig: unknown,
    opts?: { liveConfig?: Record<string, any> | null; checkFloorReduction?: boolean; catalogs?: ReturnType<typeof towerLoadValidationCatalogs> }
): { valid: boolean; errors: TowerValidationIssue[]; warnings: TowerValidationIssue[] } {
    const errors: TowerValidationIssue[] = [];
    const warnings: TowerValidationIssue[] = [];
    const err = (path: string, code: string, message: string) => errors.push({ path, code, message });
    const warn = (path: string, code: string, message: string) => warnings.push({ path, code, message });

    if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
        err("", "INVALID_CONFIG", "Cấu hình Tâm Ma Tháp phải là object JSON.");
        return { valid: false, errors, warnings };
    }
    const cfg = rawConfig as Record<string, any>;
    if (Number(cfg.schema_version) !== 2) {
        err("schema_version", "INVALID_SCHEMA_VERSION", "schema_version phải bằng 2.");
    }

    // settings
    const settings = towerObj(cfg.settings);
    if (typeof settings.enabled !== "boolean") {
        err("settings.enabled", "INVALID_TYPE", "settings.enabled phải là boolean.");
    }
    const dailyTickets = Number(settings.daily_tickets);
    const ticketCap = Number(settings.ticket_cap);
    if (!Number.isInteger(dailyTickets) || dailyTickets < 0 || dailyTickets > 100) {
        err("settings.daily_tickets", "INVALID_RANGE", "Số lượt mỗi ngày phải là số nguyên trong 0..100.");
    }
    if (!Number.isInteger(ticketCap) || ticketCap < 1 || ticketCap > 100 || (Number.isInteger(dailyTickets) && ticketCap < dailyTickets)) {
        err("settings.ticket_cap", "INVALID_RANGE", "Trần lượt phải là số nguyên 1..100 và >= số lượt mỗi ngày.");
    }

    // arena
    const arena = towerObj(cfg.arena);
    const ws = arena.world_size;
    if (!Array.isArray(ws) || ws.length !== 2 || ws.some((v: any) => !Number.isFinite(Number(v)) || Number(v) > 10000)
        || Number(ws[0]) < 720 || Number(ws[1]) < 1280) {
        err("arena.world_size", "INVALID_ARENA", "world_size phải gồm 2 số >= [720, 1280] và <= 10000.");
    } else {
        const edge = Number(arena.edge_margin);
        const gap = Number(arena.spawn_gap);
        if (!Number.isFinite(edge) || edge <= 0 || edge >= Math.min(Number(ws[0]), Number(ws[1])) / 4) {
            err("arena.edge_margin", "INVALID_ARENA", "edge_margin không hợp lệ so với kích thước đấu trường.");
        }
        if (!Number.isFinite(gap) || gap <= 0 || gap >= Number(ws[1]) - 2 * edge) {
            err("arena.spawn_gap", "INVALID_ARENA", "spawn_gap không hợp lệ so với kích thước đấu trường.");
        }
    }

    // preparation
    const prep = towerObj(cfg.preparation);
    const combatLevel = Number(prep.combat_level);
    const upgradeCount = Number(prep.upgrade_count);
    const countdownSec = Number(prep.countdown_sec);
    if (!Number.isInteger(combatLevel) || combatLevel < 1 || combatLevel > 100) {
        err("preparation.combat_level", "INVALID_PREP", "combat_level phải là số nguyên trong 1..100.");
    }
    if (!Number.isInteger(upgradeCount) || upgradeCount < 1 || upgradeCount > 50) {
        err("preparation.upgrade_count", "INVALID_PREP", "upgrade_count phải là số nguyên trong 1..50.");
    }
    if (!Number.isFinite(countdownSec) || countdownSec < 0 || countdownSec > 30) {
        err("preparation.countdown_sec", "INVALID_PREP", "countdown_sec phải trong 0..30 giây.");
    }
    if (!Array.isArray(prep.supports) || prep.supports.length < 5) {
        err("preparation.supports", "INVALID_SUPPORTS", "Cần ít nhất 5 thẻ hỗ trợ chuẩn bị hợp lệ.");
    } else {
        const seenSupports: Record<string, boolean> = {};
        prep.supports.forEach((c: any, idx: number) => {
            if (!towerSupportValid(c)) {
                err(`preparation.supports[${idx}]`, "INVALID_SUPPORT", `Thẻ hỗ trợ tại vị trí ${idx} không hợp lệ.`);
            } else if (seenSupports[c.id]) {
                err(`preparation.supports[${idx}].id`, "DUPLICATE_SUPPORT", `Trùng ID thẻ hỗ trợ '${c.id}'.`);
            } else {
                seenSupports[c.id] = true;
            }
        });
    }

    // combat_rules
    const rules = towerObj(cfg.combat_rules);
    const dmgMul = Number(rules.damage_multiplier);
    if (rules.damage_multiplier === undefined || rules.damage_multiplier === null || rules.damage_multiplier === ""
        || !Number.isFinite(dmgMul) || dmgMul <= 0 || dmgMul > 1) {
        err("combat_rules.damage_multiplier", "INVALID_DAMAGE_MULTIPLIER", "Tỷ lệ sát thương toàn tháp phải > 0% và <= 100% (hệ số trong (0, 1]).");
    }
    if (rules.frenzy_after_sec !== undefined && (!Number.isFinite(Number(rules.frenzy_after_sec)) || Number(rules.frenzy_after_sec) < 0)) {
        err("combat_rules.frenzy_after_sec", "INVALID_COMBAT_RULES", "frenzy_after_sec phải >= 0.");
    }
    if (rules.frenzy_atk_per_sec !== undefined && (!Number.isFinite(Number(rules.frenzy_atk_per_sec)) || Number(rules.frenzy_atk_per_sec) < 0)) {
        err("combat_rules.frenzy_atk_per_sec", "INVALID_COMBAT_RULES", "frenzy_atk_per_sec phải >= 0.");
    }
    if (rules.frenzy_resist_per_sec !== undefined && (!Number.isFinite(Number(rules.frenzy_resist_per_sec)) || Number(rules.frenzy_resist_per_sec) < 0)) {
        err("combat_rules.frenzy_resist_per_sec", "INVALID_COMBAT_RULES", "frenzy_resist_per_sec phải >= 0.");
    }
    if (rules.frenzy_resist_cap !== undefined && (!Number.isFinite(Number(rules.frenzy_resist_cap)) || Number(rules.frenzy_resist_cap) < 0 || Number(rules.frenzy_resist_cap) > 100)) {
        err("combat_rules.frenzy_resist_cap", "INVALID_COMBAT_RULES", "frenzy_resist_cap phải trong 0..100.");
    }
    if (rules.frenzy_control_resist_per_sec !== undefined && (!Number.isFinite(Number(rules.frenzy_control_resist_per_sec)) || Number(rules.frenzy_control_resist_per_sec) < 0)) {
        err("combat_rules.frenzy_control_resist_per_sec", "INVALID_COMBAT_RULES", "frenzy_control_resist_per_sec phải >= 0.");
    }

    // reward_rules
    const rewardRules = towerObj(cfg.reward_rules);
    const expPreset = String(rewardRules.exp_preset || "current_level_floor_percent");
    if ((TOWER_V2_EXP_PRESETS as readonly string[]).indexOf(expPreset) < 0) {
        err("reward_rules.exp_preset", "INVALID_REWARD_RULES", `Preset EXP '${expPreset}' không hợp lệ.`);
    }
    if (rewardRules.exp_factor !== undefined && (!Number.isFinite(Number(rewardRules.exp_factor)) || Number(rewardRules.exp_factor) < 0)) {
        err("reward_rules.exp_factor", "INVALID_REWARD_RULES", "exp_factor phải >= 0.");
    }
    if (rewardRules.exp_round_step !== undefined && (!Number.isInteger(Number(rewardRules.exp_round_step)) || Number(rewardRules.exp_round_step) < 1)) {
        err("reward_rules.exp_round_step", "INVALID_REWARD_RULES", "exp_round_step phải là số nguyên >= 1.");
    }
    if (rewardRules.exp_min_amount !== undefined && (!Number.isInteger(Number(rewardRules.exp_min_amount)) || Number(rewardRules.exp_min_amount) < 0)) {
        err("reward_rules.exp_min_amount", "INVALID_REWARD_RULES", "exp_min_amount phải là số nguyên >= 0.");
    }

    // floors
    const floors = cfg.floors;
    if (!Array.isArray(floors) || floors.length < 1 || floors.length > 200) {
        err("floors", "INVALID_FLOORS", "Danh sách tầng phải có từ 1 đến 200 tầng.");
        return { valid: false, errors, warnings };
    }

    if (opts?.checkFloorReduction && opts.liveConfig && Array.isArray(opts.liveConfig.floors) && floors.length < opts.liveConfig.floors.length) {
        err("floors", "FLOOR_COUNT_REDUCTION_BLOCKED", `Không được giảm số tầng (${opts.liveConfig.floors.length} → ${floors.length}) khi chưa có phương án bảo toàn tiến độ vượt trần mới.`);
    }

    const catalogs = opts?.catalogs || towerLoadValidationCatalogs(nk);
    const domainMax = catalogs.domainBundle ? Number(catalogs.domainBundle.config.max_level || 30) : 30;
    const seenFloors: Record<number, boolean> = {};
    let prevPowerIndex: number | null = null;

    for (let i = 0; i < floors.length; i++) {
        const f = floors[i];
        const prefix = `floors[${i}]`;
        if (!f || typeof f !== "object" || Array.isArray(f)) {
            err(prefix, "INVALID_FLOOR", `Tầng ở vị trí ${i} không hợp lệ.`);
            continue;
        }
        const floorNum = Number(f.floor);
        if (!Number.isInteger(floorNum) || floorNum !== i + 1 || seenFloors[floorNum]) {
            err(`${prefix}.floor`, "FLOOR_SEQUENCE_INVALID", `Số tầng phải liên tục 1..${floors.length} (lỗi tại vị trí ${i}, nhận '${f.floor}').`);
        } else {
            seenFloors[floorNum] = true;
        }

        // hero_id
        const heroId = typeof f.hero_id === "string" ? f.hero_id.trim() : "";
        const hero = catalogs.heroesById[heroId];
        if (!heroId || !hero) {
            err(`${prefix}.hero_id`, "HERO_NOT_FOUND", `Tầng ${floorNum}: hero_id '${heroId}' không tồn tại trong Hero Catalog.`);
        } else {
            if (Number(hero.formula_version) !== 2) {
                err(`${prefix}.hero_id`, "HERO_NOT_V2", `Tầng ${floorNum}: hero '${heroId}' phải dùng Stat Engine V2 (formula_version = 2).`);
            }
            const skillPool = towerArr(hero.skill_pool).map((s: any) => typeof s === "string" ? s : String(s && (s.skill_id || s.id) || ""));
            const starting = towerArr(hero.starting_skills).map((s: any) => typeof s === "string" ? s : String(s && (s.skill_id || s.id) || ""));
            const hasValidStart = starting.some((sid) => !!sid && !!catalogs.skillsById[sid] && (skillPool.length === 0 || skillPool.indexOf(sid) >= 0));
            if (!hasValidStart) {
                err(`${prefix}.hero_id`, "HERO_NO_STARTING_SKILL", `Tầng ${floorNum}: hero '${heroId}' thiếu kỹ năng mở đầu hợp lệ.`);
            }
        }

        // hero_level
        const hl = towerObj(f.hero_level);
        const hlMode = String(hl.mode || "");
        if (hlMode !== "mirror_player" && hlMode !== "fixed_level") {
            err(`${prefix}.hero_level.mode`, "INVALID_MODE", `Tầng ${floorNum}: chế độ cấp hero phải là 'mirror_player' hoặc 'fixed_level'.`);
        } else if (hlMode === "fixed_level") {
            const lvl = Number(hl.level);
            if (!Number.isInteger(lvl) || lvl < 1 || lvl > catalogs.maxHeroLevel) {
                err(`${prefix}.hero_level.level`, "INVALID_LEVEL", `Tầng ${floorNum}: cấp hero cố định phải là số nguyên 1..${catalogs.maxHeroLevel}.`);
            }
        } else if (hl.level !== null && hl.level !== undefined) {
            err(`${prefix}.hero_level.level`, "INVALID_LEVEL", `Tầng ${floorNum}: ở chế độ mirror_player, hero_level.level phải là null.`);
        }

        // stat_multipliers (10 stats)
        const sm = towerObj(f.stat_multipliers);
        for (const stat of TOWER_V2_STAT_KEYS) {
            const val = Number(sm[stat]);
            const rawVal = sm[stat];
            if (rawVal === undefined || rawVal === null || !Number.isFinite(val)) {
                err(`${prefix}.stat_multipliers.${stat}`, "INVALID_MULTIPLIER", `Tầng ${floorNum}: hệ số '${stat}' phải là số hữu hạn.`);
            } else if (TOWER_V2_POSITIVE_STATS[stat] && val <= 0) {
                err(`${prefix}.stat_multipliers.${stat}`, "NON_POSITIVE_MULTIPLIER", `Tầng ${floorNum}: hệ số '${stat}' phải > 0.`);
            } else if (!TOWER_V2_POSITIVE_STATS[stat] && val < 0) {
                err(`${prefix}.stat_multipliers.${stat}`, "NEGATIVE_MULTIPLIER", `Tầng ${floorNum}: hệ số '${stat}' phải >= 0.`);
            }
        }

        // cooldown_speed_multiplier
        const cdm = Number(f.cooldown_speed_multiplier);
        if (!Number.isFinite(cdm) || cdm <= 0) {
            err(`${prefix}.cooldown_speed_multiplier`, "INVALID_COOLDOWN_MUL", `Tầng ${floorNum}: cooldown_speed_multiplier phải > 0.`);
        }

        // than_luan
        const tl = towerObj(f.than_luan);
        const tlMode = String(tl.mode || "");
        if (["disabled", "mirror_player", "fixed_level"].indexOf(tlMode) < 0) {
            err(`${prefix}.than_luan.mode`, "INVALID_MODE", `Tầng ${floorNum}: chế độ Thần Luân không hợp lệ.`);
        } else if (tlMode === "disabled" && Number(tl.level ?? 0) !== 0) {
            err(`${prefix}.than_luan.level`, "INVALID_LEVEL", `Tầng ${floorNum}: Thần Luân disabled phải có level = 0.`);
        } else if (tlMode === "mirror_player" && tl.level !== null && tl.level !== undefined) {
            err(`${prefix}.than_luan.level`, "INVALID_LEVEL", `Tầng ${floorNum}: Thần Luân mirror_player phải có level = null.`);
        } else if (tlMode === "fixed_level") {
            const lvl = Number(tl.level);
            if (!Number.isInteger(lvl) || lvl < 1 || lvl > catalogs.thanLuanMax) {
                err(`${prefix}.than_luan.level`, "INVALID_LEVEL", `Tầng ${floorNum}: cấp Thần Luân cố định phải trong 1..${catalogs.thanLuanMax}.`);
            }
        }

        // domain
        const dm = towerObj(f.domain);
        const dmMode = String(dm.mode || "");
        if (["disabled", "mirror_player", "fixed_level"].indexOf(dmMode) < 0) {
            err(`${prefix}.domain.mode`, "INVALID_MODE", `Tầng ${floorNum}: chế độ Lĩnh Vực không hợp lệ.`);
        } else if (dmMode === "disabled") {
            if (Number(dm.level ?? 0) !== 0) {
                err(`${prefix}.domain.level`, "INVALID_LEVEL", `Tầng ${floorNum}: Lĩnh Vực disabled phải có level = 0.`);
            }
        } else {
            if (!catalogs.domainBundle) {
                err(`${prefix}.domain`, "DOMAIN_CATALOG_MISSING", `Tầng ${floorNum}: catalog Lĩnh Vực chưa sẵn sàng.`);
            } else if (heroId && !catalogs.domainKitsByHero[heroId]) {
                err(`${prefix}.domain`, "DOMAIN_KIT_MISSING", `Tầng ${floorNum}: hero '${heroId}' chưa có bộ Lĩnh Vực trong catalog.`);
            }
            if (dmMode === "mirror_player" && dm.level !== null && dm.level !== undefined) {
                err(`${prefix}.domain.level`, "INVALID_LEVEL", `Tầng ${floorNum}: Lĩnh Vực mirror_player phải có level = null.`);
            } else if (dmMode === "fixed_level") {
                const lvl = Number(dm.level);
                if (!Number.isInteger(lvl) || lvl < 1 || lvl > domainMax) {
                    err(`${prefix}.domain.level`, "INVALID_LEVEL", `Tầng ${floorNum}: cấp Lĩnh Vực cố định phải trong 1..${domainMax}.`);
                }
            }
        }

        // rewards
        for (const rKey of ["first_rewards", "repeat_rewards"]) {
            const list = f[rKey];
            if (!Array.isArray(list) || list.length === 0) {
                err(`${prefix}.${rKey}`, "EMPTY_REWARDS", `Tầng ${floorNum}: ${rKey} không được rỗng.`);
                continue;
            }
            list.forEach((r: any, rIdx: number) => {
                const rPath = `${prefix}.${rKey}[${rIdx}]`;
                if (!r || typeof r !== "object") {
                    err(rPath, "INVALID_REWARD", `Dòng thưởng không hợp lệ.`);
                    return;
                }
                const kind = String(r.kind || "");
                if (["exp", "gold", "gems", "item"].indexOf(kind) < 0) {
                    err(`${rPath}.kind`, "INVALID_REWARD_KIND", `Loại thưởng '${kind}' không hợp lệ.`);
                    return;
                }
                if (typeof r.label !== "string" || !r.label.trim()) {
                    err(`${rPath}.label`, "INVALID_REWARD_LABEL", `Thiếu nhãn hiển thị cho phần thưởng.`);
                }
                if (kind === "exp") {
                    const formula = String(r.formula || expPreset);
                    if ((TOWER_V2_EXP_PRESETS as readonly string[]).indexOf(formula) < 0) {
                        err(`${rPath}.formula`, "INVALID_EXP_FORMULA", `Công thức EXP '${formula}' không hợp lệ.`);
                    }
                    if (formula === "fixed_exp" && (!Number.isSafeInteger(Number(r.amount)) || Number(r.amount) < 0)) {
                        err(`${rPath}.amount`, "INVALID_REWARD_AMOUNT", `EXP cố định phải là số nguyên >= 0.`);
                    }
                } else {
                    const amt = Number(r.amount);
                    if (!Number.isSafeInteger(amt) || amt <= 0) {
                        err(`${rPath}.amount`, "INVALID_REWARD_AMOUNT", `Số lượng thưởng phải là số nguyên dương.`);
                    }
                    if (kind === "item") {
                        const itemId = String(r.item_id || "").trim();
                        if (!itemId || !catalogs.itemsById[itemId]) {
                            err(`${rPath}.item_id`, "ITEM_NOT_FOUND", `Vật phẩm '${itemId}' không tồn tại trong catalog.`);
                        }
                    }
                }
            });
        }

        // Power spike warning between adjacent floors
        const hpM = Number(sm.hp || 0);
        const atkM = Number(sm.atk || 0);
        const spdM = Number(sm.attack_speed || 0);
        const powerIdx = hpM * atkM * Math.max(0.1, spdM);
        if (prevPowerIndex !== null && prevPowerIndex > 0 && powerIdx > 0) {
            const ratio = powerIdx / prevPowerIndex;
            if (ratio > 1.75 || ratio < 0.6) {
                warn(`${prefix}.stat_multipliers`, "POWER_JUMP_WARNING", `Tầng ${floorNum}: biến động chỉ số sức mạnh lớn so với tầng ${floorNum - 1} (${Math.round((ratio - 1) * 100)}%).`);
            }
        }
        prevPowerIndex = powerIdx;
    }

    if (opts?.liveConfig && opts.liveConfig.combat_rules) {
        const oldPct = towerRound4(Number(opts.liveConfig.combat_rules.damage_multiplier ?? 0.5) * 100);
        const newPct = towerRound4(dmgMul * 100);
        if (Number.isFinite(oldPct) && Number.isFinite(newPct) && oldPct !== newPct) {
            warn("combat_rules.damage_multiplier", "DAMAGE_MULTIPLIER_CHANGED", `Tỷ lệ sát thương toàn tháp thay đổi: ${oldPct}% → ${newPct}%.`);
        }
    }

    return { valid: errors.length === 0, errors, warnings };
}

function towerDiffConfigs(liveConfig: Record<string, any> | null, draftConfig: Record<string, any>): Record<string, any> {
    if (!liveConfig) {
        return {
            has_changes: true,
            initial_publish: true,
            damage_multiplier_change: null,
            settings_changed: true,
            arena_changed: true,
            preparation_changed: true,
            combat_rules_changed: true,
            reward_rules_changed: true,
            floors_added: Array.isArray(draftConfig.floors) ? draftConfig.floors.length : 0,
            floors_removed: 0,
            floors_changed: [],
        };
    }
    const oldDmg = Number(liveConfig.combat_rules && liveConfig.combat_rules.damage_multiplier !== undefined ? liveConfig.combat_rules.damage_multiplier : 0.5);
    const newDmg = Number(draftConfig.combat_rules && draftConfig.combat_rules.damage_multiplier !== undefined ? draftConfig.combat_rules.damage_multiplier : 0.5);
    const damageMultiplierChange = oldDmg !== newDmg
        ? {
            from_multiplier: oldDmg,
            to_multiplier: newDmg,
            from_pct: towerRound4(oldDmg * 100),
            to_pct: towerRound4(newDmg * 100),
            label: `${towerRound4(oldDmg * 100)}% → ${towerRound4(newDmg * 100)}%`,
        }
        : null;

    const settingsChanged = JSON.stringify(liveConfig.settings || {}) !== JSON.stringify(draftConfig.settings || {});
    const arenaChanged = JSON.stringify(liveConfig.arena || {}) !== JSON.stringify(draftConfig.arena || {});
    const preparationChanged = JSON.stringify(liveConfig.preparation || {}) !== JSON.stringify(draftConfig.preparation || {});
    const combatRulesChanged = JSON.stringify(liveConfig.combat_rules || {}) !== JSON.stringify(draftConfig.combat_rules || {});
    const rewardRulesChanged = JSON.stringify(liveConfig.reward_rules || {}) !== JSON.stringify(draftConfig.reward_rules || {});

    const liveFloors = Array.isArray(liveConfig.floors) ? liveConfig.floors : [];
    const draftFloors = Array.isArray(draftConfig.floors) ? draftConfig.floors : [];
    const floorsChanged: Array<{ floor: number; fields: string[]; summary: string }> = [];
    const commonLen = Math.min(liveFloors.length, draftFloors.length);
    for (let i = 0; i < commonLen; i++) {
        const a = liveFloors[i] || {};
        const b = draftFloors[i] || {};
        const fields: string[] = [];
        for (const k of ["hero_id", "hero_level", "stat_multipliers", "cooldown_speed_multiplier", "than_luan", "domain", "first_rewards", "repeat_rewards"]) {
            if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) fields.push(k);
        }
        if (fields.length) {
            const parts: string[] = [];
            if (fields.indexOf("hero_id") >= 0) parts.push(`Hero: ${a.hero_id} → ${b.hero_id}`);
            if (fields.indexOf("stat_multipliers") >= 0 || fields.indexOf("cooldown_speed_multiplier") >= 0) parts.push("Hệ số chỉ số");
            if (fields.indexOf("than_luan") >= 0) parts.push("Thần Luân");
            if (fields.indexOf("domain") >= 0) parts.push("Lĩnh Vực");
            if (fields.indexOf("first_rewards") >= 0 || fields.indexOf("repeat_rewards") >= 0) parts.push("Phần thưởng");
            if (fields.indexOf("hero_level") >= 0) parts.push("Cấp Hero");
            floorsChanged.push({ floor: Number(b.floor || i + 1), fields, summary: parts.join(", ") });
        }
    }
    const floorsAdded = Math.max(0, draftFloors.length - liveFloors.length);
    const floorsRemoved = Math.max(0, liveFloors.length - draftFloors.length);
    const hasChanges = Boolean(
        settingsChanged || arenaChanged || preparationChanged || combatRulesChanged || rewardRulesChanged
        || floorsAdded > 0 || floorsRemoved > 0 || floorsChanged.length > 0
    );
    return {
        has_changes: hasChanges,
        initial_publish: false,
        damage_multiplier_change: damageMultiplierChange,
        settings_changed: settingsChanged,
        arena_changed: arenaChanged,
        preparation_changed: preparationChanged,
        combat_rules_changed: combatRulesChanged,
        reward_rules_changed: rewardRulesChanged,
        floors_added: floorsAdded,
        floors_removed: floorsRemoved,
        floors_changed: floorsChanged,
    };
}

function towerEnsureDraftRow(nk: nkruntime.Nakama): {
    liveConfig: Record<string, any>;
    draftConfig: Record<string, any>;
    revision: number;
    releaseId: string;
    baseReleaseId: string;
    updatedBy: string;
    updatedAt: string;
} {
    createTrialTowerAdminTables(nk);
    const live = towerReadLiveConfig(nk);
    if (!live.config) {
        throw Error("TRIAL_TOWER_CONFIG_MISSING");
    }
    let releaseId = live.releaseId;
    const relRows = nk.sqlQuery("SELECT release_id FROM admin_trial_tower_releases ORDER BY seq DESC LIMIT 1", []);
    if (relRows.length && relRows[0].release_id) {
        releaseId = String(relRows[0].release_id);
    } else {
        releaseId = releaseId || "tt_v2_initial";
        nk.sqlExec(
            `INSERT INTO admin_trial_tower_releases (release_id, revision, config, diff_summary, reason, published_by, is_rollback)
             VALUES ($1, 1, $2::jsonb, '{"initial_publish":true}'::jsonb, 'Khởi tạo cấu hình Tâm Ma Tháp V2', 'system', FALSE)
             ON CONFLICT (release_id) DO NOTHING`,
            [releaseId, JSON.stringify(live.config)]
        );
    }
    const draftRows = nk.sqlQuery(
        "SELECT config, revision, base_release_id, updated_by, updated_at::text AS updated_at FROM admin_trial_tower_draft WHERE id = 'default'",
        []
    );
    if (!draftRows.length) {
        nk.sqlExec(
            `INSERT INTO admin_trial_tower_draft (id, config, revision, base_release_id, updated_by, updated_at)
             VALUES ('default', $1::jsonb, 1, $2, 'system', NOW())
             ON CONFLICT (id) DO NOTHING`,
            [JSON.stringify(live.config), releaseId]
        );
        return {
            liveConfig: live.config,
            draftConfig: JSON.parse(JSON.stringify(live.config)),
            revision: 1,
            releaseId,
            baseReleaseId: releaseId,
            updatedBy: "system",
            updatedAt: new Date().toISOString(),
        };
    }
    const row = draftRows[0];
    return {
        liveConfig: live.config,
        draftConfig: parseJsonb(row.config),
        revision: Number(row.revision || 1),
        releaseId,
        baseReleaseId: String(row.base_release_id || releaseId),
        updatedBy: String(row.updated_by || ""),
        updatedAt: String(row.updated_at || ""),
    };
}

function towerAdminCatalogPayload(nk: nkruntime.Nakama, preloaded?: ReturnType<typeof towerLoadValidationCatalogs>): Record<string, any> {
    const catalogs = preloaded || towerLoadValidationCatalogs(nk);
    let towerSweep: Record<string, any> = {};
    try { towerSweep = towerSweepConfig(nk); } catch (_) { /* optional */ }
    const heroes = Object.values(catalogs.heroesById).map((h: any) => ({
        id: String(h.id),
        display_name: String(h.display_name || h.id),
        element: String(h.element || ""),
        formula_version: Number(h.formula_version || 1),
        starting_skills: towerArr(h.starting_skills).map((s: any) => typeof s === "string" ? s : String(s && (s.skill_id || s.id) || "")),
        skill_pool: towerArr(h.skill_pool).map((s: any) => typeof s === "string" ? s : String(s && (s.skill_id || s.id) || "")),
        attributes: towerObj(h.attributes),
        level_up_stats: towerObj(h.level_up_stats),
        domain_kit: catalogs.domainKitsByHero[String(h.id)]
            ? {
                domain_id: catalogs.domainKitsByHero[String(h.id)].domain_id,
                display_name: catalogs.domainKitsByHero[String(h.id)].display_name,
                element: catalogs.domainKitsByHero[String(h.id)].element,
            }
            : null,
    }));
    const items = Object.values(catalogs.itemsById).map((it: any) => ({
        id: String(it.id),
        display_name: String(it.display_name || it.id),
        icon_id: String(it.icon_id || it.id),
        rarity: String(it.rarity || "common"),
        type: String(it.type || ""),
    }));
    const skills = Object.values(catalogs.skillsById).map((sk: any) => ({
        id: String(sk.id),
        display_name: String(sk.display_name || sk.id),
        element: String(sk.element || ""),
        skill_type: String(sk.skill_type || ""),
        activation: String(sk.activation || ""),
        max_level: towerArr(sk.levels).length,
    }));
    return {
        heroes,
        items,
        skills,
        than_luan_max_level: catalogs.thanLuanMax,
        hero_domain_max_level: catalogs.domainBundle ? Number(catalogs.domainBundle.config.max_level || 30) : 30,
        max_hero_level: catalogs.maxHeroLevel,
        max_user_level: catalogs.maxUserLevel,
        tower_sweep: towerSweep,
    };
}

function towerBuildPreviewForFloor(
    nk: nkruntime.Nakama,
    config: Record<string, any>,
    floorNumber: number,
    playerInput: Record<string, any>,
    catalogs: ReturnType<typeof towerLoadValidationCatalogs>,
    cpCatalog: { progression?: Record<string, any> }
): Record<string, any> | null {
    const floorDef = towerResolveFloor(config, floorNumber);
    if (!floorDef) return null;
    const demonHero = catalogs.heroesById[String(floorDef.hero_id || "")];
    if (!demonHero) return null;
    const userLevel = Math.max(1, Math.min(catalogs.maxUserLevel, Math.floor(Number(playerInput.user_level || 50))));
    const playerHeroLevel = Math.max(1, Math.min(catalogs.maxHeroLevel, Math.floor(Number(playerInput.hero_level || 50))));
    const playerHeroId = String(playerInput.hero_id || "hero_1");
    const playerTlLevel = Math.max(0, Math.min(catalogs.thanLuanMax, Math.floor(Number(playerInput.than_luan_level || 0))));
    const domainMax = catalogs.domainBundle ? Number(catalogs.domainBundle.config.max_level || 30) : 30;
    const playerDomainLevel = Math.max(0, Math.min(domainMax, Math.floor(Number(playerInput.player_domain_level || 0))));
    const affinities = towerObj(playerInput.element_affinities);

    const syntheticProfile: Record<string, any> = {
        level: userLevel,
        than_luan: { level: playerTlLevel },
        element_affinities: affinities,
        hero_domains: {
            heroes: {
                [playerHeroId]: { level: playerDomainLevel, fail_count: 0, attempts: 0 },
            },
        },
    };

    const heroLvlResolved = towerResolveHeroLevel(nk, floorDef, playerHeroLevel, catalogs.maxHeroLevel);
    const tlResolved = towerResolveThanLuan(nk, floorDef, syntheticProfile);
    const domainResolved = towerResolveDomain(
        nk,
        floorDef,
        String(demonHero.id),
        playerHeroId,
        playerHeroLevel,
        syntheticProfile,
        affinities,
        catalogs.domainBundle
    );
    const attrs = towerBuildDemonAttributes(
        nk,
        floorDef,
        demonHero,
        heroLvlResolved.resolved_level,
        tlResolved,
        domainResolved,
        cpCatalog,
        catalogs.maxHeroLevel
    );
    const firstRewards = towerResolveRewards(nk, floorDef.first_rewards || [], syntheticProfile, floorNumber, config.reward_rules, catalogs.itemsById);
    const repeatRewards = towerResolveRewards(nk, floorDef.repeat_rewards || [], syntheticProfile, floorNumber, config.reward_rules, catalogs.itemsById);
    const dmgMul = Number(config.combat_rules && config.combat_rules.damage_multiplier !== undefined ? config.combat_rules.damage_multiplier : 0.5);

    return {
        floor: floorNumber,
        demon_hero_id: String(demonHero.id),
        demon_hero_name: String(demonHero.display_name || demonHero.id),
        demon_element: String(demonHero.element || ""),
        resolved_levels: {
            hero_level: heroLvlResolved,
            than_luan: { mode: tlResolved.mode, requested_level: tlResolved.requested_level, resolved_level: tlResolved.resolved_level },
            domain: {
                mode: domainResolved.mode,
                requested_level: domainResolved.requested_level,
                resolved_level: domainResolved.resolved_level,
                domain_id: String(domainResolved.snapshot.domain_id || ""),
                display_name: String(domainResolved.snapshot.display_name || ""),
                tier: Number(domainResolved.snapshot.tier || 0),
                radius_px: Number(domainResolved.snapshot.radius_px || 0),
                domain_amp_pct: Number(domainResolved.snapshot.domain_amp_pct || 0),
                effective_domain_amp_pct: Number(domainResolved.snapshot.effective_domain_amp_pct || 0),
            },
        },
        attributes_breakdown: attrs,
        than_luan_stats: tlResolved.stats,
        domain_self_stats: domainResolved.self_stats,
        rewards: { first_rewards: firstRewards, repeat_rewards: repeatRewards },
        damage_preview: {
            damage_multiplier: dmgMul,
            damage_multiplier_pct: towerRound4(dmgMul * 100),
            sample_incoming_1000: towerRound4(1000 * dmgMul),
        },
    };
}

function towerCachedNk(nk: nkruntime.Nakama, logger?: nkruntime.Logger): nkruntime.Nakama {
    return typeof c277WithStaticCatalog === "function" ? c277WithStaticCatalog(nk, logger) : nk;
}

function rpcAdminGetTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    const cnk = towerCachedNk(nk, logger);
    try {
        const state = towerEnsureDraftRow(cnk);
        const catalogs = towerLoadValidationCatalogs(cnk);
        const validation = towerValidateConfig(cnk, state.draftConfig, { liveConfig: state.liveConfig, catalogs });
        const diff = towerDiffConfigs(state.liveConfig, state.draftConfig);
        return JSON.stringify({
            success: true,
            data: {
                config: state.liveConfig,
                draft: state.draftConfig,
                revision: state.revision,
                release_id: state.releaseId,
                base_release_id: state.baseReleaseId,
                updated_by: state.updatedBy,
                updated_at: state.updatedAt,
                has_unpublished_changes: diff.has_changes,
                diff_from_live: diff,
                validation,
                catalogs: towerAdminCatalogPayload(cnk, catalogs),
            },
        });
    } catch (error) {
        throw { message: "Không tải được cấu hình Tâm Ma Tháp: " + String(error), code: 13 };
    }
}

function rpcAdminValidateTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ." }); }
    const cnk = towerCachedNk(nk, logger);
    const live = towerReadLiveConfig(cnk);
    const result = towerValidateConfig(cnk, req.config, { liveConfig: live.config, checkFloorReduction: true });
    return JSON.stringify({ success: true, valid: result.valid, errors: result.errors, warnings: result.warnings });
}

function rpcAdminSaveTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    if (payload && payload.length > 1000000) return JSON.stringify({ success: false, code: 400, message: "Payload quá lớn." });
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ." }); }
    const expectedRevision = Number(req.expected_revision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return JSON.stringify({ success: false, code: 400, message: "expected_revision không hợp lệ." });
    }
    if (!req.config || typeof req.config !== "object" || Array.isArray(req.config)) {
        return JSON.stringify({ success: false, code: 400, message: "Thiếu dữ liệu cấu hình draft." });
    }
    const state = towerEnsureDraftRow(nk);
    const issues = towerValidateConfig(nk, req.config, { liveConfig: state.liveConfig, checkFloorReduction: true });
    // Hard-block invalid damage_multiplier even on draft save per Section 3 contract
    const dmgErr = issues.errors.find((e) => e.path === "combat_rules.damage_multiplier");
    if (dmgErr) {
        return JSON.stringify({ success: false, code: 422, message: dmgErr.message, issues });
    }
    const rows = nk.sqlQuery(
        `UPDATE admin_trial_tower_draft
         SET config = $1::jsonb, revision = revision + 1, updated_by = $2, updated_at = NOW()
         WHERE id = 'default' AND revision = $3
         RETURNING config, revision, base_release_id, updated_by, updated_at::text AS updated_at`,
        [JSON.stringify(req.config), ctx.userId || "admin", expectedRevision]
    );
    if (!rows.length) {
        return JSON.stringify({ success: false, code: 409, message: "Bản nháp đã bị thay đổi bởi phiên khác. Hãy tải lại trước khi lưu." });
    }
    const saved = rows[0];
    const savedDraft = parseJsonb(saved.config);
    const diff = towerDiffConfigs(state.liveConfig, savedDraft);
    logger.info(JSON.stringify({ event: "trial_tower.admin.draft_saved", actor: ctx.userId || "admin", revision: Number(saved.revision) }));
    return JSON.stringify({
        success: true,
        draft: savedDraft,
        revision: Number(saved.revision),
        updated_by: String(saved.updated_by || ""),
        updated_at: String(saved.updated_at || ""),
        has_unpublished_changes: diff.has_changes,
        diff_from_live: diff,
        issues,
    });
}

function rpcAdminPreviewTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ." }); }
    const floorNumber = Number(req.floor);
    if (!Number.isInteger(floorNumber) || floorNumber < 1) {
        return JSON.stringify({ success: false, code: 400, message: "Số tầng mô phỏng không hợp lệ." });
    }
    const cnk = towerCachedNk(nk, logger);
    const state = towerEnsureDraftRow(cnk);
    const cfg = req.config && typeof req.config === "object" && !Array.isArray(req.config) ? req.config : state.draftConfig;
    const catalogs = towerLoadValidationCatalogs(cnk);
    const cpCatalog = typeof readCombatPowerCatalog === "function" ? readCombatPowerCatalog(cnk) : { progression: {} };
    const playerInput = towerObj(req.player_input);
    try {
        const current = towerBuildPreviewForFloor(cnk, cfg, floorNumber, playerInput, catalogs, cpCatalog);
        if (!current) return JSON.stringify({ success: false, code: 404, message: `Không tìm thấy tầng ${floorNumber} hoặc hero không hợp lệ.` });
        const prev = floorNumber > 1 ? towerBuildPreviewForFloor(cnk, cfg, floorNumber - 1, playerInput, catalogs, cpCatalog) : null;
        const next = Array.isArray(cfg.floors) && floorNumber < cfg.floors.length
            ? towerBuildPreviewForFloor(cnk, cfg, floorNumber + 1, playerInput, catalogs, cpCatalog)
            : null;
        return JSON.stringify({
            success: true,
            preview: Object.assign({}, current, {
                adjacent: {
                    prev: prev ? { floor: prev.floor, demon_hero_id: prev.demon_hero_id, demon_hero_name: prev.demon_hero_name, final_attributes: prev.attributes_breakdown.final_attributes } : null,
                    next: next ? { floor: next.floor, demon_hero_id: next.demon_hero_id, demon_hero_name: next.demon_hero_name, final_attributes: next.attributes_breakdown.final_attributes } : null,
                },
            }),
        });
    } catch (error) {
        return JSON.stringify({ success: false, code: 422, message: "Không thể mô phỏng tầng: " + String(error) });
    }
}

function rpcAdminPublishTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ." }); }
    const expectedRevision = Number(req.expected_revision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return JSON.stringify({ success: false, code: 400, message: "expected_revision không hợp lệ." });
    }
    const reason = String(req.reason || "").trim().slice(0, 500);
    if (!reason) {
        return JSON.stringify({ success: false, code: 400, message: "Vui lòng nhập lý do xuất bản." });
    }
    const state = towerEnsureDraftRow(nk);
    if (state.revision !== expectedRevision) {
        return JSON.stringify({ success: false, code: 409, message: "Bản nháp đã thay đổi. Hãy tải lại trước khi xuất bản." });
    }
    const validation = towerValidateConfig(nk, state.draftConfig, { liveConfig: state.liveConfig, checkFloorReduction: true });
    if (!validation.valid) {
        return JSON.stringify({ success: false, code: 422, message: "Bản nháp còn lỗi cấu hình, không thể xuất bản.", validation });
    }
    const diff = towerDiffConfigs(state.liveConfig, state.draftConfig);
    const newReleaseId = "tt_rel_" + nk.uuidv4().slice(0, 12);
    const actor = ctx.userId || "admin";
    const rows = nk.sqlQuery(
        `WITH checked AS (
            SELECT config, revision FROM admin_trial_tower_draft WHERE id = 'default' AND revision = $1 FOR UPDATE
        ), live_up AS (
            INSERT INTO game_content_configs (id, payload, active, updated_at)
            SELECT 'trial_tower', config, TRUE, NOW() FROM checked
            ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, active = TRUE, updated_at = NOW()
            RETURNING payload
        ), rel_ins AS (
            INSERT INTO admin_trial_tower_releases (release_id, revision, config, diff_summary, reason, published_by, is_rollback)
            SELECT $2, revision + 1, config, $3::jsonb, $4, $5, FALSE FROM checked
            RETURNING release_id, revision, published_at::text AS published_at
        ), draft_up AS (
            UPDATE admin_trial_tower_draft
            SET revision = revision + 1, base_release_id = $2, updated_by = $5, updated_at = NOW()
            WHERE id = 'default' AND EXISTS (SELECT 1 FROM checked)
            RETURNING revision
        )
        SELECT rel_ins.release_id, draft_up.revision, rel_ins.published_at FROM rel_ins, draft_up`,
        [expectedRevision, newReleaseId, JSON.stringify(diff), reason, actor]
    );
    if (!rows.length) {
        return JSON.stringify({ success: false, code: 409, message: "Bản nháp đã thay đổi đồng thời. Hãy tải lại." });
    }
    if (typeof c277InvalidateCatalogCache === "function") c277InvalidateCatalogCache();
    let contentReleaseId = "";
    if (typeof publishContentRelease === "function") {
        try { contentReleaseId = publishContentRelease(nk).release_id; } catch (_) { /* non-fatal if log_economy inactive */ }
    }
    logger.info(JSON.stringify({ event: "trial_tower.admin.published", actor, release_id: newReleaseId, content_release_id: contentReleaseId, revision: Number(rows[0].revision), reason }));
    return JSON.stringify({
        success: true,
        release_id: String(rows[0].release_id),
        content_release_id: contentReleaseId,
        revision: Number(rows[0].revision),
        published_at: String(rows[0].published_at),
        diff,
        config: state.draftConfig,
        draft: state.draftConfig,
    });
}

function rpcAdminTrialTowerHistory(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    createTrialTowerAdminTables(nk);
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_) { /* empty ok */ }
    const limit = Math.max(1, Math.min(50, Math.floor(Number(req.limit || 20))));
    const cursorSeq = req.cursor ? Number(req.cursor) : 0;
    const rows = cursorSeq > 0
        ? nk.sqlQuery(
            `SELECT release_id, seq::text AS seq, revision, diff_summary, reason, published_by,
                    published_at::text AS published_at, source_release_id, is_rollback,
                    jsonb_array_length(COALESCE(config->'floors', '[]'::jsonb)) AS floor_count,
                    COALESCE((config->'combat_rules'->>'damage_multiplier')::double precision, 0.5) AS damage_multiplier
             FROM admin_trial_tower_releases
             WHERE seq < $1
             ORDER BY seq DESC LIMIT $2`,
            [cursorSeq, limit + 1]
        )
        : nk.sqlQuery(
            `SELECT release_id, seq::text AS seq, revision, diff_summary, reason, published_by,
                    published_at::text AS published_at, source_release_id, is_rollback,
                    jsonb_array_length(COALESCE(config->'floors', '[]'::jsonb)) AS floor_count,
                    COALESCE((config->'combat_rules'->>'damage_multiplier')::double precision, 0.5) AS damage_multiplier
             FROM admin_trial_tower_releases
             ORDER BY seq DESC LIMIT $1`,
            [limit + 1]
        );
    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore && slice.length ? String(slice[slice.length - 1].seq) : null;
    const entries = slice.map((r: any) => ({
        release_id: String(r.release_id),
        seq: String(r.seq),
        revision: Number(r.revision || 1),
        diff_summary: parseJsonb(r.diff_summary) || {},
        reason: String(r.reason || ""),
        published_by: String(r.published_by || ""),
        published_at: String(r.published_at || ""),
        source_release_id: r.source_release_id ? String(r.source_release_id) : null,
        is_rollback: Boolean(r.is_rollback),
        floor_count: Number(r.floor_count || 0),
        damage_multiplier: Number(r.damage_multiplier || 0.5),
    }));
    return JSON.stringify({ success: true, entries, next_cursor: nextCursor });
}

function rpcAdminRollbackTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ." }); }
    const targetReleaseId = String(req.release_id || "").trim();
    const expectedRevision = Number(req.expected_revision);
    const reason = String(req.reason || "").trim().slice(0, 500);
    if (!targetReleaseId || !Number.isInteger(expectedRevision) || expectedRevision < 1 || !reason) {
        return JSON.stringify({ success: false, code: 400, message: "Cần release_id, expected_revision và lý do khôi phục." });
    }
    const state = towerEnsureDraftRow(nk);
    if (state.revision !== expectedRevision) {
        return JSON.stringify({ success: false, code: 409, message: "Bản nháp đã thay đổi. Hãy tải lại trước khi khôi phục." });
    }
    const targetRows = nk.sqlQuery("SELECT config FROM admin_trial_tower_releases WHERE release_id = $1 LIMIT 1", [targetReleaseId]);
    if (!targetRows.length) {
        return JSON.stringify({ success: false, code: 404, message: `Không tìm thấy phiên bản '${targetReleaseId}'.` });
    }
    const targetConfig = parseJsonb(targetRows[0].config);
    const validation = towerValidateConfig(nk, targetConfig, { liveConfig: state.liveConfig, checkFloorReduction: true });
    if (!validation.valid) {
        return JSON.stringify({ success: false, code: 422, message: "Phiên bản khôi phục không còn tương thích với catalog hiện tại.", validation });
    }
    const diff = towerDiffConfigs(state.liveConfig, targetConfig);
    const newReleaseId = "tt_rb_" + nk.uuidv4().slice(0, 12);
    const actor = ctx.userId || "admin";
    const rows = nk.sqlQuery(
        `WITH checked AS (
            SELECT revision FROM admin_trial_tower_draft WHERE id = 'default' AND revision = $1 FOR UPDATE
        ), live_up AS (
            INSERT INTO game_content_configs (id, payload, active, updated_at)
            SELECT 'trial_tower', $2::jsonb, TRUE, NOW() FROM checked
            ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, active = TRUE, updated_at = NOW()
            RETURNING payload
        ), rel_ins AS (
            INSERT INTO admin_trial_tower_releases (release_id, revision, config, diff_summary, reason, published_by, source_release_id, is_rollback)
            SELECT $3, revision + 1, $2::jsonb, $4::jsonb, $5, $6, $7, TRUE FROM checked
            RETURNING release_id, revision, published_at::text AS published_at
        ), draft_up AS (
            UPDATE admin_trial_tower_draft
            SET config = $2::jsonb, revision = revision + 1, base_release_id = $3, updated_by = $6, updated_at = NOW()
            WHERE id = 'default' AND EXISTS (SELECT 1 FROM checked)
            RETURNING revision
        )
        SELECT rel_ins.release_id, draft_up.revision, rel_ins.published_at FROM rel_ins, draft_up`,
        [expectedRevision, JSON.stringify(targetConfig), newReleaseId, JSON.stringify(diff), reason, actor, targetReleaseId]
    );
    if (!rows.length) {
        return JSON.stringify({ success: false, code: 409, message: "Bản nháp đã thay đổi đồng thời. Hãy tải lại." });
    }
    if (typeof c277InvalidateCatalogCache === "function") c277InvalidateCatalogCache();
    let contentReleaseId = "";
    if (typeof publishContentRelease === "function") {
        try { contentReleaseId = publishContentRelease(nk).release_id; } catch (_) { /* non-fatal */ }
    }
    logger.info(JSON.stringify({ event: "trial_tower.admin.rollback", actor, release_id: newReleaseId, source_release_id: targetReleaseId, reason }));
    return JSON.stringify({
        success: true,
        release_id: String(rows[0].release_id),
        source_release_id: targetReleaseId,
        content_release_id: contentReleaseId,
        revision: Number(rows[0].revision),
        published_at: String(rows[0].published_at),
        diff,
        config: targetConfig,
        draft: targetConfig,
    });
}
