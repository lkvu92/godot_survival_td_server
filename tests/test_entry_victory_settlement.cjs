const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const now = Date.UTC(2026, 11, 14, 0);
const runId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const heroId = "hero_1";
const userId = "player";
const ticket = "ruins_sweep_ticket";
const scope = {
    Date: class extends Date { static now() { return now; } },
    cpArray: value => Array.isArray(value) ? value : [],
    cpObject: value => value || {},
    readContentConfig: () => ({floors:[{first_rewards:[], repeat_rewards:[]}]}),
    ruinsWeeklyBountyWrite: () => null,
};
for (const name of ["trial_tower_v2", "inventory_rpc", "progression_rpc"]) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../nakama/data/modules/build", name + ".js"), "utf8"), scope);
}
Object.assign(scope, {
    progressionApplyUser: () => {},
    progressionReconcileLevelUnlocks: () => {},
    progressionNextHeroExp: () => 100,
    progressionMaxHeroLevel: () => 30,
    progressionHeroAttributes: () => ({}),
});
scope.towerRewardEntries = () => [];
scope.ruinsAward = (_nk, profile) => {
    profile.resources.gold += 10;
    return {gold:10, aperture_stone:0};
};
scope.combatSettlementItemsReady = () => true;
const logger = {info() {}};

function fixture(mode, chargeEntry, tickets, used = 0) {
    const storage = new Map();
    const put = (collection, key, value) => storage.set(collection + "/" + key, {collection, key, version:"v1", value});
    const run = {
        run_id:runId, status:"active", phase:"countdown", combat_started_at_ms:now - 10000,
        expires_at_ms:now + 10000, min_win_duration_ms:3000, hero_id:heroId,
    };
    if (chargeEntry) run.charge_entry_on_win = true;
    if (mode === "ruins") Object.assign(run, {
        mode, arc_id:"arc", stage_key:"stage", grade_id:"low", reward_snapshot:{grades:[{grade:"S", above:0}]},
    });
    else Object.assign(run, {stage_id:"stage_trial_tower", floor:1});
    put("player_stage_runs", "active", run);
    put("player_profiles", "main", {level:10, resources:{gold:0}, activity:{activity_id:runId}});
    put("player_inventory", "items", {items:tickets ? [{item_id:ticket, quantity:tickets}] : []});
    put("player_heroes", "states", {heroes:[{hero_id:heroId, owned:true, level:1}]});
    put("player_trial_tower", "main", {tickets, highest_cleared:0, last_ticket_day:Math.floor((now+7*3600000)/86400000)});
    const nk = {
        storageRead: refs => refs.flatMap(({collection, key}) => {
            const row = storage.get(collection + "/" + key);
            return row ? [structuredClone(row)] : [];
        }),
        storageWrite: writes => writes.forEach(({collection, key, value}) => put(collection, key, structuredClone(value))),
        sqlQuery: () => [{used}],
    };
    return {
        balance: () => mode === "ruins"
            ? storage.get("player_inventory/items").value.items[0]?.quantity || 0
            : storage.get("player_trial_tower/main").value.tickets,
        receipt: () => storage.get("player_item_requests/ruins_finish:" + runId)?.value,
        result: () => storage.get("player_stage_runs/active").value.result,
        finish(result) {
            const hp = result === "win" ? 1 : 0;
            const payload = mode === "ruins" ? {player_hp_ratio:hp, boss_hp_ratio:0} : {player_hp:hp, demon_hp:0};
            const rpc = mode === "ruins" ? scope.finishRuins : scope.finishTrialTower;
            return JSON.parse(rpc({userId}, logger, nk, JSON.stringify({run_id:runId, result, ...payload})));
        },
    };
}

for (const mode of ["ruins", "tower"]) {
    for (const result of ["win", "loss", "abandon"]) {
        const run = fixture(mode, true, 2);
        assert.equal(run.finish(result).success, true, mode + " " + result);
        assert.equal(run.finish(result).success, true);
        assert.equal(run.balance(), result === "win" ? 1 : 2);
        assert.equal(run.finish(result === "win" ? "loss" : "win").code, "RESULT_CONFLICT");
        if (mode === "ruins") assert.equal(run.receipt().ruins_usage?.quantity, result === "win" ? 1 : undefined);
    }
    const legacy = fixture(mode, false, 0);
    assert.equal(legacy.finish("win").success, true);
    assert.equal(legacy.balance(), 0);
    assert.equal(legacy.receipt()?.ruins_usage, undefined);
    const empty = fixture(mode, true, 0);
    assert.equal(empty.finish("win").code, mode === "ruins" ? "NO_RUINS_TICKET" : "NO_TOWER_ENTRIES");
    assert.equal(empty.result(), undefined);
}
const capped = fixture("ruins", true, 1, 10);
assert.equal(capped.finish("win").code, "RUINS_WEEKLY_LIMIT");
assert.equal(capped.balance(), 1);
assert.equal(capped.result(), undefined);
console.log("PASS manual entry settlement: wins, losses, abandon, replay, legacy, insufficient tickets and weekly cap");
