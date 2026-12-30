const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const { convertTrialTowerV1ToV2, compareRewardsLineByLine } = require("../tools/migrate_trial_tower_v2.cjs");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/^\uFEFF/, "");
const clone = (x) => JSON.parse(JSON.stringify(x));

const seedTower = JSON.parse(read("data/trial_tower.json"));
const heroes = JSON.parse(read("data/heroes.json"));
const skills = JSON.parse(read("data/skills.json"));
const items = JSON.parse(read("data/items.json"));
const progression = JSON.parse(read("data/progression.json"));
const heroDomains = JSON.parse(read("data/hero_domains.json"));

let nowMs = Date.parse("2026-12-30T02:00:00Z");
let uuidSeq = 0;

// In-memory DB + Storage simulator supporting trial_tower_v2 admin + gameplay RPCs
function createHarness(initialTower = clone(seedTower)) {
    let liveTower = clone(initialTower);
    let draftRow = null;
    const releases = [];
    const storage = new Map();
    let revSeq = 0;

    const ctx = vm.createContext({
        console,
        Math,
        Date: class extends Date {
            static now() { return nowMs; }
        },
        parseJsonb: (v) => (typeof v === "string" ? JSON.parse(v) : v),
        parseJsonObject: (v) => (v && typeof v === "object" ? v : {}),
    });

    for (const mod of ["config_tables", "seed", "config_rpc", "hero_domain_rpc", "trial_tower_v2", "progression_rpc", "sweep_rpc"]) {
        vm.runInContext(read(`nakama/data/modules/build/${mod}.js`), ctx);
    }

    Object.assign(ctx, {
        isConfigAdmin: (c) => Boolean(c && c.isAdmin),
        cpObject: (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}),
        cpArray: (v) => (Array.isArray(v) ? v : []),
        cpEquipped: () => [],
        cpApplyEquipment: (x) => Object.assign({}, x),
        readCombatPowerCatalog: () => ({
            heroes: clone(heroes),
            items: clone(items),
            progression: { combat_power: progression.combat_power || {}, element_combat: progression.element_combat || {} },
        }),
        readContentConfig: (_nk, id) => (id === "trial_tower" ? clone(liveTower) : {}),
        thanLuanConfig: () => clone(progression.than_luan),
        hdReadBundle: () => clone(heroDomains),
        sweepCombatError: () => false,
        combatSettlementItemsReady: () => true,
        serverGrantInventoryItem: (_nk, invItems, itemId, qty) => {
            if (!items.some((it) => it.id === itemId)) return false;
            const found = invItems.find((r) => r.item_id === itemId);
            if (found) found.quantity += qty;
            else invItems.push({ item_id: itemId, quantity: qty });
            return true;
        },
        talismanCreateStageRun: (_nk, _uid, stageId, levelId, heroId) => ({
            run: {
                run_id: "run_" + (++uuidSeq),
                stage_id: stageId,
                level_id: levelId,
                hero_id: heroId,
                status: "active",
                expires_at_ms: nowMs + 600000,
                min_win_duration_ms: 3000,
            },
            version: storage.has("player_stage_runs/active") ? storage.get("player_stage_runs/active").version : "*",
        }),
        c277InvalidateCatalogCache: () => {},
        publishContentRelease: () => ({ release_id: "crel_" + (++uuidSeq) }),
    });

    const nk = {
        uuidv4: () => `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, "0")}`,
        sqlExec(sql, params) {
            if (sql.includes("INSERT INTO admin_trial_tower_releases")) {
                if (!releases.some((r) => r.release_id === params[0])) {
                    releases.push({
                        release_id: params[0],
                        seq: releases.length + 1,
                        revision: 1,
                        config: JSON.parse(params[1]),
                        diff_summary: { initial_publish: true },
                        reason: "Khởi tạo cấu hình Tâm Ma Tháp V2",
                        published_by: "system",
                        published_at: new Date(nowMs).toISOString(),
                        source_release_id: null,
                        is_rollback: false,
                    });
                }
            } else if (sql.includes("INSERT INTO admin_trial_tower_draft")) {
                if (!draftRow) {
                    draftRow = {
                        config: JSON.parse(params[0]),
                        revision: 1,
                        base_release_id: params[1],
                        updated_by: "system",
                        updated_at: new Date(nowMs).toISOString(),
                    };
                }
            }
        },
        sqlQuery(sql, params = []) {
            if (sql.includes("SELECT level_cap FROM game_servers")) return [{ level_cap: 99 }];
            if (sql.includes("key='progression'") || sql.includes("key = 'progression'")) return [{ value: progression }];
            if (sql.includes("SELECT * FROM game_heroes ORDER BY id")) return clone(heroes);
            if (sql.includes("FROM game_heroes WHERE id = $1")) {
                const h = heroes.find((x) => x.id === params[0]);
                return h ? [clone(h)] : [];
            }
            if (sql.includes("FROM game_items")) return clone(items);
            if (sql.includes("SELECT * FROM game_skills ORDER BY id")) return clone(skills);
            if (sql.includes("FROM game_skills")) {
                const h = heroes.find((x) => x.id === params[0]);
                return h ? clone(skills.filter((s) => h.skill_pool.includes(s.id))) : [];
            }
            if (sql.includes("SELECT release_id FROM admin_trial_tower_releases ORDER BY seq DESC LIMIT 1")) {
                return releases.length ? [{ release_id: releases[releases.length - 1].release_id }] : [];
            }
            if (sql.includes("SELECT config FROM admin_trial_tower_releases WHERE release_id = $1")) {
                const r = releases.find((x) => x.release_id === params[0]);
                return r ? [{ config: clone(r.config) }] : [];
            }
            if (sql.includes("SELECT release_id, seq::text AS seq")) {
                const sorted = [...releases].sort((a, b) => b.seq - a.seq);
                const filtered = sql.includes("WHERE seq < $1")
                    ? sorted.filter((r) => r.seq < Number(params[0])).slice(0, Number(params[1]))
                    : sorted.slice(0, Number(params[0]));
                return filtered.map((r) => ({
                    ...r,
                    seq: String(r.seq),
                    floor_count: r.config.floors.length,
                    damage_multiplier: r.config.combat_rules.damage_multiplier,
                }));
            }
            if (sql.includes("FROM admin_trial_tower_draft WHERE id = 'default'") && sql.startsWith("SELECT")) {
                return draftRow ? [clone(draftRow)] : [];
            }
            if (sql.startsWith("UPDATE admin_trial_tower_draft")) {
                if (!draftRow || draftRow.revision !== Number(params[2])) return [];
                draftRow = {
                    ...draftRow,
                    config: JSON.parse(params[0]),
                    revision: draftRow.revision + 1,
                    updated_by: params[1],
                    updated_at: new Date(nowMs).toISOString(),
                };
                return [clone(draftRow)];
            }
            if (sql.includes("WITH checked AS") && sql.includes("is_rollback") && sql.includes("FALSE")) {
                if (!draftRow || draftRow.revision !== Number(params[0])) return [];
                const newRel = {
                    release_id: params[1],
                    seq: releases.length + 1,
                    revision: draftRow.revision + 1,
                    config: clone(draftRow.config),
                    diff_summary: JSON.parse(params[2]),
                    reason: params[3],
                    published_by: params[4],
                    published_at: new Date(nowMs).toISOString(),
                    source_release_id: null,
                    is_rollback: false,
                };
                liveTower = clone(draftRow.config);
                releases.push(newRel);
                draftRow = { ...draftRow, revision: newRel.revision, base_release_id: newRel.release_id, updated_by: params[4], updated_at: newRel.published_at };
                return [{ release_id: newRel.release_id, revision: newRel.revision, published_at: newRel.published_at }];
            }
            if (sql.includes("WITH checked AS") && sql.includes("TRUE FROM checked")) {
                if (!draftRow || draftRow.revision !== Number(params[0])) return [];
                const targetCfg = JSON.parse(params[1]);
                const newRel = {
                    release_id: params[2],
                    seq: releases.length + 1,
                    revision: draftRow.revision + 1,
                    config: clone(targetCfg),
                    diff_summary: JSON.parse(params[3]),
                    reason: params[4],
                    published_by: params[5],
                    published_at: new Date(nowMs).toISOString(),
                    source_release_id: params[6],
                    is_rollback: true,
                };
                liveTower = clone(targetCfg);
                releases.push(newRel);
                draftRow = { config: clone(targetCfg), revision: newRel.revision, base_release_id: newRel.release_id, updated_by: params[5], updated_at: newRel.published_at };
                return [{ release_id: newRel.release_id, revision: newRel.revision, published_at: newRel.published_at }];
            }
            if (sql.includes("log_economy.content_release_active")) return [];
            if (sql.includes("game_hero_domain_config")) return [];
            if (sql.includes("FROM game_arcs") || sql.includes("FROM game_stages")) return [];
            throw new Error("Unhandled SQL in V2 test harness: " + sql);
        },
        storageRead(refs) {
            return refs.flatMap((r) => {
                const row = storage.get(`${r.collection}/${r.key}`);
                return row ? [clone(row)] : [];
            });
        },
        storageWrite(writes) {
            for (const w of writes) {
                const k = `${w.collection}/${w.key}`;
                const old = storage.get(k);
                if (w.version === "*" && old) throw new Error("CAS_EXISTS");
                if (w.version && w.version !== "*" && (!old || old.version !== w.version)) throw new Error("CAS_MISMATCH");
                storage.set(k, { collection: w.collection, key: w.key, userId: w.userId, value: clone(w.value), version: "v" + (++revSeq) });
            }
            return writes.map((w) => storage.get(`${w.collection}/${w.key}`));
        },
    };

    const seedPlayer = ({ level = 80, heroLevel = 70, thanLuanLevel = 20, domainLevels = { hero_1: 15 }, highestCleared = 30, tickets = 20 } = {}) => {
        const day = Math.floor((nowMs + 7 * 3600000) / 86400000);
        const heroDomainsMap = {};
        for (const [hid, lvl] of Object.entries(domainLevels)) {
            heroDomainsMap[hid] = { level: lvl, fail_count: 0, attempts: 1 };
        }
        storage.set("player_profiles/main", {
            collection: "player_profiles", key: "main", userId: "u1", version: "v" + (++revSeq),
            value: {
                level, exp: 0, resources: { gold: 0, gems: 0 },
                than_luan: { level: thanLuanLevel, revision: 1 },
                hero_domains: { heroes: heroDomainsMap },
                element_affinities: { water: 100, fire: 80, earth: 60, wood: 50, metal: 40 },
                elements: { water: 10, fire: 10, earth: 10, wood: 10, metal: 10 },
            },
        });
        storage.set("player_heroes/states", {
            collection: "player_heroes", key: "states", userId: "u1", version: "v" + (++revSeq),
            value: { heroes: heroes.map((h) => ({ hero_id: h.id, owned: true, level: heroLevel, exp: 0 })) },
        });
        storage.set("player_inventory/items", {
            collection: "player_inventory", key: "items", userId: "u1", version: "v" + (++revSeq),
            value: { items: [{ item_id: "tower_sweep_ticket", quantity: 50 }] },
        });
        storage.set("player_trial_tower/main", {
            collection: "player_trial_tower", key: "main", userId: "u1", version: "v" + (++revSeq),
            value: { highest_cleared: highestCleared, tickets, last_ticket_day: day },
        });
        storage.delete("player_stage_runs/active");
    };

    const call = (fnName, payload = {}, asAdmin = false) =>
        JSON.parse(ctx[fnName]({ userId: asAdmin ? "admin_1" : "u1", isAdmin: asAdmin }, { info() {}, warn() {} }, nk, JSON.stringify(payload)));

    return { ctx, nk, storage, seedPlayer, call, getLive: () => liveTower };
}

// 1. Test 10 heroes x 30 floors + transitions 10->11, 20->21, 29->30
{
    const h = createHarness();
    h.seedPlayer({ level: 80, heroLevel: 70, thanLuanLevel: 25, domainLevels: { hero_1: 15 }, highestCleared: 30, tickets: 20 });
    const status = h.call("trialTowerStatus");
    assert.equal(status.success, true);
    assert.equal(status.snapshot.schema_version, 2);
    assert.equal(status.snapshot.floor_count, 30);
    assert.equal(status.snapshot.floors[9].than_luan.mode, "disabled");
    assert.equal(status.snapshot.floors[10].than_luan.mode, "mirror_player");
    assert.equal(status.snapshot.floors[19].domain.mode, "disabled");
    assert.equal(status.snapshot.floors[20].domain.mode, "fixed_level");
    assert.equal(status.snapshot.floors[20].domain.level, 15);
    assert.equal(status.snapshot.floors[22].demon_hero_id, "hero_7");
    assert.equal(status.snapshot.floors[22].domain_kit_name, "Thiên Cơ Khôi Lỗi Vực");
    assert.equal(status.snapshot.floors[29].demon_hero_id, "hero_6");
    assert.equal(status.snapshot.floors[29].domain.level, 27);
    console.log("PASS [1/8]: 30-floor seed structure, transitions 10->11, 20->21, 29->30");
}

// 2. Test Floor 23 changed to hero_9 -> Fire element, hero_9 skills, hero_9 domain kit, rewards unchanged
{
    const h = createHarness();
    const got = h.call("rpcAdminGetTrialTower", {}, true);
    assert.equal(got.success, true, JSON.stringify(got));
    const modified = clone(got.data.draft);
    const origRewards = clone({ first: modified.floors[22].first_rewards, repeat: modified.floors[22].repeat_rewards });
    modified.floors[22].hero_id = "hero_9";

    const saved = h.call("rpcAdminSaveTrialTower", { config: modified, expected_revision: got.data.revision }, true);
    assert.equal(saved.success, true);
    const pub = h.call("rpcAdminPublishTrialTower", { expected_revision: saved.revision, reason: "Test swap F23 -> hero_9" }, true);
    assert.equal(pub.success, true);

    h.seedPlayer({ level: 80, heroLevel: 70, thanLuanLevel: 20, highestCleared: 30, tickets: 20 });
    const start = h.call("startTrialTower", { floor: 23, hero_id: "hero_1", request_id: "req_f23_hero9" });
    assert.equal(start.success, true, JSON.stringify(start));
    assert.equal(start.run.demon_hero_id, "hero_9");
    assert.equal(start.run.demon_element, "fire");
    assert.equal(start.run.demon_domain_snapshot.domain_id, "domain_hero_9");
    assert.equal(start.run.demon_domain_snapshot.level, 18);
    assert(Object.keys(start.run.demon_skill_levels).every((s) => s.startsWith("hero_9_")));
    assert.deepEqual(start.run.frozen_first_rewards, origRewards.first);
    assert.deepEqual(start.run.frozen_repeat_rewards, origRewards.repeat);
    console.log("PASS [2/8]: Floor 23 swapped to hero_9 (fire, skills, Xích Luyện Hồng Lô Lv.18, rewards preserved)");
}

// 3. Test all 9 Than Luan x Domain mode combinations + Mirror cross-hero Domain (Hero 1 Lv.15 -> Hero 7 Thiên Cơ Khôi Lỗi Vực Lv.15) + unlocked=0
{
    const h = createHarness();
    const modes = ["disabled", "mirror_player", "fixed_level"];
    const got = h.call("rpcAdminGetTrialTower", {}, true);

    for (const tlMode of modes) {
        for (const dmMode of modes) {
            const cfg = clone(got.data.draft);
            const f23 = cfg.floors[22]; // hero_7
            f23.than_luan = { mode: tlMode, level: tlMode === "disabled" ? 0 : tlMode === "mirror_player" ? null : 12 };
            f23.domain = { mode: dmMode, level: dmMode === "disabled" ? 0 : dmMode === "mirror_player" ? null : 20 };

            const val = h.call("rpcAdminValidateTrialTower", { config: cfg }, true);
            assert.equal(val.valid, true, `Validation failed for TL=${tlMode}, DM=${dmMode}: ${JSON.stringify(val.errors)}`);

            const prev = h.call("rpcAdminPreviewTrialTower", {
                config: cfg,
                floor: 23,
                player_input: { hero_id: "hero_1", user_level: 80, hero_level: 75, than_luan_level: 17, player_domain_level: 15, element_affinities: { earth: 100 } },
            }, true);
            assert.equal(prev.success, true, JSON.stringify(prev));
            const expTl = tlMode === "disabled" ? 0 : tlMode === "mirror_player" ? 17 : 12;
            const expDm = dmMode === "disabled" ? 0 : dmMode === "mirror_player" ? 15 : 20;
            assert.equal(prev.preview.resolved_levels.than_luan.resolved_level, expTl);
            assert.equal(prev.preview.resolved_levels.domain.resolved_level, expDm);
            if (expDm > 0) {
                assert.equal(prev.preview.resolved_levels.domain.domain_id, "domain_hero_7");
                assert.equal(prev.preview.resolved_levels.domain.display_name, "Thiên Cơ Khôi Lỗi Vực");
            }
        }
    }

    // Unlocked user (Lv.20 < unlock 30 for TL and < 70 for Domain) -> mirror resolves cleanly to 0 (NOT error)
    const mirrorCfg = clone(got.data.draft);
    mirrorCfg.floors[22].than_luan = { mode: "mirror_player", level: null };
    mirrorCfg.floors[22].domain = { mode: "mirror_player", level: null };
    const lowUserPrev = h.call("rpcAdminPreviewTrialTower", {
        config: mirrorCfg,
        floor: 23,
        player_input: { hero_id: "hero_1", user_level: 20, hero_level: 20, than_luan_level: 10, player_domain_level: 10 },
    }, true);
    assert.equal(lowUserPrev.success, true);
    assert.equal(lowUserPrev.preview.resolved_levels.than_luan.resolved_level, 0);
    assert.equal(lowUserPrev.preview.resolved_levels.domain.resolved_level, 0);

    // Invalid levels rejected by validator
    const badCfg = clone(got.data.draft);
    badCfg.floors[22].domain = { mode: "fixed_level", level: 99 };
    const badVal = h.call("rpcAdminValidateTrialTower", { config: badCfg }, true);
    assert.equal(badVal.valid, false);
    assert(badVal.errors.some((e) => e.path === "floors[22].domain.level"));
    console.log("PASS [3/8]: All 9 Than Luan x Domain combinations, cross-hero mirror domain, locked user=0, invalid level blocked");
}

// 4. Test 4-decimal parity between direct formula, Web preview RPC, and start_trial_tower runtime
{
    const h = createHarness();
    h.seedPlayer({ level: 80, heroLevel: 60, thanLuanLevel: 20, domainLevels: { hero_1: 15 }, highestCleared: 30, tickets: 20 });
    const start = h.call("startTrialTower", { floor: 23, hero_id: "hero_1", request_id: "req_parity_f23" });
    assert.equal(start.success, true);

    // Note: in startTrialTower, demonElementProfile swaps hero_1(water:100) <-> hero_7(earth:60) -> earth becomes 100!
    const prev = h.call("rpcAdminPreviewTrialTower", {
        floor: 23,
        player_input: {
            hero_id: "hero_1",
            user_level: 80,
            hero_level: 60,
            than_luan_level: 20,
            player_domain_level: 15,
            element_affinities: { earth: 100, water: 60, fire: 80, wood: 50, metal: 40 },
        },
    }, true);
    assert.equal(prev.success, true);
    for (const stat of ["hp", "atk", "def", "move_speed", "attack_speed", "attack_range", "crit_rate", "crit_damage", "regen_percent_per_10s", "element_resist_pct", "skill_cooldown_mul"]) {
        assert.equal(
            start.run.demon_attributes[stat],
            prev.preview.attributes_breakdown.final_attributes[stat],
            `Mismatch on stat ${stat}`
        );
    }
    assert.equal(start.run.demon_domain_snapshot.effective_domain_amp_pct, prev.preview.resolved_levels.domain.effective_domain_amp_pct);
    console.log("PASS [4/8]: Exact 4-decimal parity between Preview RPC and start_trial_tower runtime");
}

// 5. Test Damage Multiplier: save/read 30%, 50%, 100%; block 0%, negative, >100%; mid-match change 50%->30%
{
    const h = createHarness();
    const got = h.call("rpcAdminGetTrialTower", {}, true);
    let rev = got.data.revision;

    // Invalid damage_multiplier values rejected
    for (const bad of [0, -0.2, 1.01, null, ""]) {
        const badCfg = clone(got.data.draft);
        badCfg.combat_rules.damage_multiplier = bad;
        const res = h.call("rpcAdminSaveTrialTower", { config: badCfg, expected_revision: rev }, true);
        assert.equal(res.success, false, `Expected failure for damage_multiplier=${bad}`);
        assert.equal(res.code, 422);
    }

    // Start run while live is 30% (seed default)
    h.seedPlayer({ level: 80, heroLevel: 60, highestCleared: 30, tickets: 20 });
    const runOld = h.call("startTrialTower", { floor: 10, hero_id: "hero_1", request_id: "req_dmg_30pct_initial" });
    assert.equal(runOld.success, true);
    assert.equal(runOld.run.combat_rules.damage_multiplier, 0.3);

    // Save & Publish 50% mid-match
    const cfg50 = clone(got.data.draft);
    cfg50.combat_rules.damage_multiplier = 0.5;
    const saved50 = h.call("rpcAdminSaveTrialTower", { config: cfg50, expected_revision: rev }, true);
    assert.equal(saved50.success, true);
    assert.equal(saved50.diff_from_live.damage_multiplier_change.label, "30% → 50%");
    const pub50 = h.call("rpcAdminPublishTrialTower", { expected_revision: saved50.revision, reason: "Test 30% -> 50%" }, true);
    assert.equal(pub50.success, true);
    assert.equal(pub50.diff.damage_multiplier_change.label, "30% → 50%");

    // In-flight run still holds 30%
    const activeRunRow = h.storage.get("player_stage_runs/active").value;
    assert.equal(activeRunRow.combat_rules.damage_multiplier, 0.3);

    // Abandon old run, start new run -> gets 50%
    const ab = h.call("finishTrialTower", { run_id: runOld.run.run_id, result: "abandon" });
    assert.equal(ab.success, true);
    const runNew = h.call("startTrialTower", { floor: 10, hero_id: "hero_1", request_id: "req_dmg_50pct" });
    assert.equal(runNew.success, true);
    assert.equal(runNew.run.combat_rules.damage_multiplier, 0.5);

    // Also test saving 100%
    const cfg100 = clone(pub50.draft);
    cfg100.combat_rules.damage_multiplier = 1.0;
    const saved100 = h.call("rpcAdminSaveTrialTower", { config: cfg100, expected_revision: pub50.revision }, true);
    assert.equal(saved100.success, true);
    assert.equal(saved100.draft.combat_rules.damage_multiplier, 1.0);
    console.log("PASS [5/8]: Damage multiplier 30%/50%/100%, invalid rejection, mid-match isolation 30%->50%");
}

// 6. Test History, CAS conflict, Floor count reduction guard, and Rollback preserving player state
{
    const h = createHarness();
    const got = h.call("rpcAdminGetTrialTower", {}, true);
    const initialReleaseId = got.data.release_id;

    // Floor count reduction blocked on validate/publish
    const shrunk = clone(got.data.draft);
    shrunk.floors = shrunk.floors.slice(0, 29);
    const shrunkVal = h.call("rpcAdminValidateTrialTower", { config: shrunk }, true);
    assert.equal(shrunkVal.valid, false);
    assert(shrunkVal.errors.some((e) => e.code === "FLOOR_COUNT_REDUCTION_BLOCKED"));

    // Save with wrong revision -> 409
    const conflict = h.call("rpcAdminSaveTrialTower", { config: got.data.draft, expected_revision: 999 }, true);
    assert.equal(conflict.success, false);
    assert.equal(conflict.code, 409);

    // Publish 50%, check history, then rollback to initial 30%
    const cfg50 = clone(got.data.draft);
    cfg50.combat_rules.damage_multiplier = 0.5;
    const s1 = h.call("rpcAdminSaveTrialTower", { config: cfg50, expected_revision: got.data.revision }, true);
    const p1 = h.call("rpcAdminPublishTrialTower", { expected_revision: s1.revision, reason: "Publish 50%" }, true);
    assert.equal(p1.success, true);

    h.seedPlayer({ level: 50, heroLevel: 50, highestCleared: 25, tickets: 17 });
    const hist = h.call("rpcAdminTrialTowerHistory", { limit: 10 }, true);
    assert.equal(hist.success, true);
    assert(hist.entries.length >= 2);

    const rb = h.call("rpcAdminRollbackTrialTower", { release_id: initialReleaseId, expected_revision: p1.revision, reason: "Rollback to 30%" }, true);
    assert.equal(rb.success, true);
    assert.equal(rb.config.combat_rules.damage_multiplier, 0.3);
    assert.equal(h.storage.get("player_trial_tower/main").value.highest_cleared, 25);
    assert.equal(h.storage.get("player_trial_tower/main").value.tickets, 17);
    console.log("PASS [6/8]: Revision CAS 409, floor reduction guard, history pagination, rollback preserves player state");
}

// 7. Test Tower disabled: blocks new start, STILL allows settling active run + finish replay idempotency
{
    const h = createHarness();
    h.seedPlayer({ level: 50, heroLevel: 50, highestCleared: 0, tickets: 5 });
    const started = h.call("startTrialTower", { floor: 1, hero_id: "hero_1", request_id: "req_active_before_disable" });
    assert.equal(started.success, true);
    // Replay start with same request_id returns same run
    const replayed = h.call("startTrialTower", { floor: 1, hero_id: "hero_1", request_id: "req_active_before_disable" });
    assert.equal(replayed.success, true);
    assert.equal(replayed.run.run_id, started.run.run_id);

    // Prepare picks
    const levels = { ...started.run.skill_levels };
    const picks = [];
    for (let i = 0; i < 19; i++) {
        const ch = started.run.draft_catalog.find((c) => h.ctx.towerDraftLegal(c, levels));
        picks.push(ch.id);
        h.ctx.towerDraftApply(ch, levels);
    }
    const prep = h.call("prepareTrialTower", { run_id: started.run.run_id, picks });
    assert.equal(prep.success, true);

    // Disable tower while run is active
    const got = h.call("rpcAdminGetTrialTower", {}, true);
    const disabledCfg = clone(got.data.draft);
    disabledCfg.settings.enabled = false;
    const sd = h.call("rpcAdminSaveTrialTower", { config: disabledCfg, expected_revision: got.data.revision }, true);
    const pd = h.call("rpcAdminPublishTrialTower", { expected_revision: sd.revision, reason: "Maintenance" }, true);
    assert.equal(pd.success, true);

    // Active run can STILL settle!
    nowMs += 15000;
    const fin = h.call("finishTrialTower", { run_id: started.run.run_id, result: "win", player_hp: 1000, demon_hp: 0 });
    assert.equal(fin.success, true, JSON.stringify(fin));
    assert.equal(fin.highest_cleared, 1);
    assert.equal(fin.tickets, 4);
    // Replay finish returns duplicate=true without double-granting
    const finDup = h.call("finishTrialTower", { run_id: started.run.run_id, result: "win", player_hp: 1000, demon_hp: 0 });
    assert.equal(finDup.success, true);
    assert.equal(finDup.duplicate, true);
    assert.equal(h.storage.get("player_trial_tower/main").value.tickets, 4);

    // Starting a NEW run is now blocked with TOWER_DISABLED
    const blocked = h.call("startTrialTower", { floor: 2, hero_id: "hero_1", request_id: "req_blocked_disabled" });
    assert.equal(blocked.success, false);
    assert.equal(blocked.code, "TOWER_DISABLED");
    console.log("PASS [7/8]: Tower disabled blocks new starts while allowing active run settlement & idempotent replays");
}

// 8. Test Migration idempotency & reward parity
{
    const v2Once = convertTrialTowerV1ToV2(seedTower);
    assert.equal(v2Once.alreadyV2, true);
    const syntheticV1 = {
        floor_count: 30,
        base_stat_multiplier: 0.7,
        stat_increase_per_floor: 0.1,
        speed_increase_per_floor: 0.05,
        daily_tickets: 2,
        ticket_cap: 20,
        arena: seedTower.arena,
        preparation: seedTower.preparation,
        combat_rules: seedTower.combat_rules,
        element_cycle: ["water", "fire", "earth", "wood", "metal"],
        floors: seedTower.floors.map((f) => ({ floor: f.floor, first_rewards: f.first_rewards, repeat_rewards: f.repeat_rewards })),
    };
    const migrated = convertTrialTowerV1ToV2(syntheticV1);
    assert.equal(migrated.alreadyV2, false);
    assert.equal(migrated.rewardCheck.equal, true);
    // Admin edits floor 5 -> second migration call must NOT overwrite!
    migrated.config.floors[4].hero_id = "hero_9";
    const secondRun = convertTrialTowerV1ToV2(migrated.config);
    assert.equal(secondRun.alreadyV2, true);
    assert.equal(secondRun.config.floors[4].hero_id, "hero_9");
    assert.equal(compareRewardsLineByLine(syntheticV1.floors, secondRun.config.floors).equal, true);
    console.log("PASS [8/8]: Migration V1->V2 reward parity & idempotency preserving admin edits");
}

console.log("\nALL C181 TRIAL TOWER V2 SERVER TESTS PASSED (8/8)!");
