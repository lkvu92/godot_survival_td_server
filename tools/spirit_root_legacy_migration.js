// Operator/test migration only. Excluded from the Nakama runtime build.
function legacyElementUpgradeRequirement(nk, elementName, level) {
    const tiers = level < 10 ? "low" : (level < 20 ? "medium" : "high");
    const tierStart = level < 10 ? 0 : (level < 20 ? 10 : 20);
    const configured = getRemoteConfigValue(nk, "game_play", "element_upgrade_stones", []);
    const costs = Array.isArray(configured) ? configured : [];
    const fallback = 1 << (level - tierStart + 1);
    const stoneCount = Math.max(1, Number(costs[Math.min(level, Math.max(costs.length - 1, 0))] || fallback));
    const stoneId = tiers === "high" ? `rune_${elementName}_high` : `stone_${elementName}_${tiers}`;
    const goldCost = level >= 20 ? 200000 + (level - 20) * 20000 : (level >= 10 ? 50000 + (level - 10) * 10000 : 10000 + level * 4000);
    return { stoneId, stoneCount, goldCost };
}

function legacyElementSuccessRate(level) {
    if (level < 5) return 1.0;
    if (level < 10) return 0.8 - (level - 5) * 0.05;
    if (level < 15) return 0.5 - (level - 10) * 0.02;
    if (level < 20) return 0.4 - (level - 15) * 0.02;
    if (level < 25) return 0.25 - (level - 20) * 0.02;
    return Math.max(0.0, 0.15 - (level - 25) * 0.03);
}

function srSeedMissing(nk) {
    const existing = srRead(nk).map(r => r.id);
    if (existing.length === SPIRIT_ROOT_IDS.length) return;
    const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'", []);
    if (!rows.length) throw new Error("Thiếu cấu hình progression để chuyển dữ liệu linh căn");
    const progression = parseJsonb(rows[0].value);
    const cap = Number(progression.element_upgrade && progression.element_upgrade.max_level);
    if (!Number.isInteger(cap) || cap < 1 || cap > 30) throw new Error("Max level legacy không hợp lệ; cần migration linh căn");
    const names = ["Kim", "Mộc", "Thủy", "Hỏa", "Thổ"];
    for (let index = 0; index < SPIRIT_ROOT_IDS.length; index++) {
        const id = SPIRIT_ROOT_IDS[index];
        if (existing.indexOf(id) >= 0) continue;
        const levels = [];
        for (let level = 1; level <= cap; level++) {
            const requirement = legacyElementUpgradeRequirement(nk, id, level - 1);
            const tier = progression.element_combat.level_amplification_tiers.find((t) => level >= t.level_min && level <= t.level_max);
            if (!tier) throw new Error("Thiếu bảng khuếch đại legacy");
            levels.push({level, gold_cost: String(requirement.goldCost), success_rate_bps: Math.round(legacyElementSuccessRate(level - 1) * 10000),
                materials: [{item_id: requirement.stoneId, quantity: String(requirement.stoneCount)}],
                attributes: [{code: "affinity_amplification_pct", value: tier.base_pct + (level - tier.base_level) * tier.per_level_pct}]});
        }
        const root = {id,display_name: names[index] + " linh căn",description:"",icon_id:id,max_level:cap,active:true,sort_order:index,levels};
        const error = srValidate(root); if (error) throw new Error(error);
        nk.sqlQuery("SELECT spirit_root_save($1::jsonb,'migration',TRUE)", [JSON.stringify(root)]);
    }
}
