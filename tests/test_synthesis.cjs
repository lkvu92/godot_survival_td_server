/**
 * C368: Unit & integration tests for Item Synthesis RPC (`synthesize_item`).
 * Loads the built Nakama runtime (`data/modules/build/synthesis_rpc.js`) in a VM sandbox
 * with deterministic mocks for nk, economy ledger, and telemetry.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SYNTH_JS = fs.readFileSync(path.join(ROOT, "nakama/data/modules/build/synthesis_rpc.js"), "utf8");

function makeHarness(options = {}) {
    const state = {
        profile: { resources: { gold: options.gold !== undefined ? options.gold : 500000 } },
        profileVersion: "v1",
        inventory: { items: JSON.parse(JSON.stringify(options.items || [])) },
        inventoryVersion: "i1",
        receipts: {},
        economyBeginCalls: [],
        economyCommitCalls: [],
        telemetryCalls: [],
        logs: [],
        storageWrites: [],
        rngValues: Array.isArray(options.rngValues) ? options.rngValues.slice() : null,
        rngIndex: 0
    };

    const mathProxy = Object.create(Math);
    mathProxy.random = () => {
        if (state.rngValues && state.rngValues.length > 0) {
            const v = state.rngValues[state.rngIndex % state.rngValues.length];
            state.rngIndex++;
            return v;
        }
        return 0.5;
    };

    const nk = {
        sqlQuery: (sql) => {
            if (sql.includes("game_config")) return [];
            if (sql.includes("game_items")) return [{ stackable: true, max_stack: 999999 }];
            return [];
        },
        storageRead: (requests) => {
            const out = [];
            for (const req of requests) {
                if (req.collection === "player_profiles" && req.key === "main") {
                    out.push({ collection: "player_profiles", key: "main", value: JSON.parse(JSON.stringify(state.profile)), version: state.profileVersion });
                } else if (req.collection === "player_inventory" && req.key === "items") {
                    out.push({ collection: "player_inventory", key: "items", value: JSON.parse(JSON.stringify(state.inventory)), version: state.inventoryVersion });
                } else if (req.collection === "player_item_requests" && state.receipts[req.key]) {
                    out.push({ collection: "player_item_requests", key: req.key, value: JSON.parse(JSON.stringify(state.receipts[req.key])), version: "r1" });
                }
            }
            return out;
        },
        storageWrite: (writes) => {
            state.storageWrites.push(writes);
            for (const w of writes) {
                if (w.collection === "player_profiles") {
                    assert.strictEqual(w.version, state.profileVersion, "profile version lock mismatch");
                    state.profile = JSON.parse(JSON.stringify(w.value));
                    state.profileVersion = state.profileVersion + "_next";
                } else if (w.collection === "player_inventory") {
                    assert.strictEqual(w.version, state.inventoryVersion, "inventory version lock mismatch");
                    state.inventory = JSON.parse(JSON.stringify(w.value));
                    state.inventoryVersion = state.inventoryVersion + "_next";
                } else if (w.collection === "player_item_requests") {
                    state.receipts[w.key] = JSON.parse(JSON.stringify(w.value));
                }
            }
        }
    };

    const sandbox = {
        Math: mathProxy,
        JSON,
        Number,
        Object,
        Array,
        String,
        Date,
        RegExp,
        parseJsonb: (v) => (typeof v === "string" ? JSON.parse(v) : v),
        talismanJsonObject: (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}),
        talismanItemQuantity: (items, id) =>
            items.filter(e => e && e.item_id === id).reduce((s, e) => s + Number(e.quantity || 0), 0),
        talismanRemoveItems: (items, id, qty) => {
            const owned = items.filter(e => e && e.item_id === id).reduce((s, e) => s + Number(e.quantity || 0), 0);
            if (owned < qty) return false;
            let rem = qty;
            for (let i = items.length - 1; i >= 0 && rem > 0; i--) {
                if (items[i].item_id !== id) continue;
                const take = Math.min(items[i].quantity, rem);
                items[i].quantity -= take;
                rem -= take;
                if (items[i].quantity <= 0) items.splice(i, 1);
            }
            return rem === 0;
        },
        serverGrantInventoryItem: (_nk, items, id, qty) => {
            const existing = items.find(e => e && e.item_id === id);
            if (existing) existing.quantity += qty;
            else items.push({ item_id: id, quantity: qty });
            return true;
        },
        economyProfileBegin: (_ctx, _nk, source, _payload, command) => {
            state.economyBeginCalls.push({ source, command });
            const req = JSON.parse(_payload || "{}");
            const prior = state.receipts[req.request_id];
            return { scope: "s1:g1", requestId: req.request_id, source, command, prior: prior ? JSON.stringify(prior.response) : null };
        },
        economyProfileCommit: (_ctx, _nk, op, _ver, profile, response, extras) => {
            state.economyCommitCalls.push({ op, profile, response, extras });
            state.profile = JSON.parse(JSON.stringify(profile));
            if (extras && extras[0]) state.inventory = JSON.parse(JSON.stringify(extras[0].value));
            state.receipts[op.requestId] = { response: Object.assign({}, response, { duplicate: true }) };
            return JSON.stringify(response);
        },
        economyProfileError: (e) => JSON.stringify({ success: false, code: "ECONOMY_ERROR", message: String(e) }),
        recordTelemetryEvent: (_nk, evt) => { state.telemetryCalls.push(evt); }
    };

    const logger = { info: (...args) => state.logs.push(args) };
    const ctx = { userId: "00000000-0000-0000-0000-000000000001", env: options.env || {} };
    vm.createContext(sandbox);
    vm.runInContext(SYNTH_JS + "\n;globalThis.__exports = { DEFAULT_SYNTHESIS_CONFIG, synthesizeItem, synthesisReadConfig, synthesisOverlayProgression };", sandbox);
    return {
        state,
        ctx,
        logger,
        nk,
        ...sandbox.__exports,
        call: (body) => JSON.parse(sandbox.__exports.synthesizeItem(ctx, logger, nk, JSON.stringify(body)))
    };
}

// 1. Validate exact 14 recipes and NO talisman_heavenly_crystal
{
    const h = makeHarness();
    const cfg = h.synthesisReadConfig(h.nk);
    assert.strictEqual(cfg.recipes.length, 14, "Must have exactly 14 synthesis recipes");
    assert.strictEqual(cfg.categories.length, 3, "Must have exactly 3 categories");
    const ids = cfg.recipes.map(r => r.source_item_id);
    assert(!ids.some(id => id.includes("heavenly_crystal")), "Thiên Tinh must be excluded");
    for (const r of cfg.recipes) {
        assert.strictEqual(r.input_qty, 3);
        assert.strictEqual(r.output_qty, 1);
        if (r.tier_step === "low_to_medium") {
            assert.strictEqual(r.success_rate, 0.8);
            assert.strictEqual(r.gold_cost, 2500);
        } else {
            assert.strictEqual(r.tier_step, "medium_to_high");
            assert.strictEqual(r.success_rate, 0.7);
            assert.strictEqual(r.gold_cost, 5000);
        }
    }
    const prog = h.synthesisOverlayProgression(h.nk, {});
    assert(prog.synthesis && prog.synthesis.recipes.length === 14, "progression.synthesis overlay missing");
    console.log("PASS 1: 14 recipes, exact rates/gold, Thiên Tinh excluded, progression overlay OK");
}

// 2. Single synthesis success & fail
{
    const h = makeHarness({
        gold: 10000,
        items: [{ item_id: "stone_earth_low", quantity: 6 }],
        rngValues: [0.2, 0.95] // 1st succeeds (<0.8), 2nd fails (>=0.8)
    });
    const ok = h.call({ recipe_id: "synth_stone_earth_low", count: 1, request_id: "req_single_ok" });
    assert.strictEqual(ok.success, true);
    assert.strictEqual(ok.result.success_count, 1);
    assert.strictEqual(ok.result.fail_count, 0);
    assert.strictEqual(ok.result.gold_spent, 2500);
    assert.strictEqual(ok.profile.resources.gold, 7500);
    assert.strictEqual(ok.inventory.find(e => e.item_id === "stone_earth_low").quantity, 3);
    assert.strictEqual(ok.inventory.find(e => e.item_id === "stone_earth_medium").quantity, 1);
    assert.strictEqual(h.state.telemetryCalls.length, 1);
    assert.strictEqual(h.state.telemetryCalls[0].eventName, "item_synthesis");

    const failRes = h.call({ recipe_id: "synth_stone_earth_low", count: 1, request_id: "req_single_fail" });
    assert.strictEqual(failRes.success, true);
    assert.strictEqual(failRes.result.success_count, 0);
    assert.strictEqual(failRes.result.fail_count, 1);
    assert.strictEqual(failRes.profile.resources.gold, 5000);
    assert.strictEqual(failRes.inventory.find(e => e.item_id === "stone_earth_low"), undefined);
    assert.strictEqual(failRes.inventory.find(e => e.item_id === "stone_earth_medium").quantity, 1);
    console.log("PASS 2: single synthesis success/fail & telemetry OK");
}

// 3. Batch synthesis (10 attempts, medium -> high @ 70% & 5000 gold)
{
    const h = makeHarness({
        gold: 100000,
        items: [{ item_id: "huyen_thiet_trung", quantity: 35 }],
        rngValues: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.69, 0.71, 0.85, 0.99] // 7 ok, 3 fail
    });
    const res = h.call({ recipe_id: "synth_huyen_thiet_trung", count: 10, request_id: "req_batch_10" });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.result.attempts, 10);
    assert.strictEqual(res.result.success_count, 7);
    assert.strictEqual(res.result.fail_count, 3);
    assert.strictEqual(res.result.consumed_qty, 30);
    assert.strictEqual(res.result.granted_qty, 7);
    assert.strictEqual(res.result.gold_spent, 50000);
    assert.strictEqual(res.profile.resources.gold, 50000);
    assert.strictEqual(res.inventory.find(e => e.item_id === "huyen_thiet_trung").quantity, 5);
    assert.strictEqual(res.inventory.find(e => e.item_id === "huyen_thiet_thuong").quantity, 7);
    console.log("PASS 3: batch synthesis 10 attempts (7 ok, 3 fail) exact math OK");
}

// 4. Insufficient materials & Gold & invalid inputs & reverse direction
{
    const h = makeHarness({
        gold: 10000,
        items: [{ item_id: "law_fragment_low", quantity: 2 }]
    });
    for (const qty of [0, 1, 2]) {
        h.state.inventory.items = qty > 0 ? [{ item_id: "law_fragment_low", quantity: qty }] : [];
        const err = h.call({ recipe_id: "synth_law_fragment_low", count: 1, request_id: "req_low_" + qty });
        assert.strictEqual(err.success, false);
        assert.strictEqual(err.code, "NOT_ENOUGH_MATERIALS");
    }
    h.state.inventory.items = [{ item_id: "law_fragment_low", quantity: 12 }];
    const overBatch = h.call({ recipe_id: "synth_law_fragment_low", count: 5, request_id: "req_over" });
    assert.strictEqual(overBatch.code, "NOT_ENOUGH_MATERIALS");

    h.state.profile.resources.gold = 2499;
    const noGold = h.call({ recipe_id: "synth_law_fragment_low", count: 1, request_id: "req_nogold" });
    assert.strictEqual(noGold.code, "INSUFFICIENT_GOLD");

    for (const badCount of [0, -1, 1.5, 1000]) {
        const bad = h.call({ recipe_id: "synth_law_fragment_low", count: badCount, request_id: "req_bad_" + String(badCount).replace(/[^0-9]/g, "x") });
        assert.strictEqual(bad.code, "INVALID_COUNT");
    }

    const rev = h.call({ source_item_id: "rune_earth_high", count: 1, request_id: "req_rev" });
    assert.strictEqual(rev.code, "RECIPE_NOT_FOUND");
    const crystal = h.call({ source_item_id: "talisman_heavenly_crystal", count: 1, request_id: "req_crystal" });
    assert.strictEqual(crystal.code, "RECIPE_NOT_FOUND");
    console.log("PASS 4: insufficient materials/gold, invalid counts, reverse & Thiên Tinh blocked OK");
}

// 5. Idempotency replay & conflict + Economy ledger hooks (LOG_ECONOMY_ENABLED=true)
{
    const h = makeHarness({
        gold: 50000,
        items: [{ item_id: "stone_water_low", quantity: 9 }],
        rngValues: [0.1],
        env: { LOG_ECONOMY_ENABLED: "true" }
    });
    const first = h.call({ recipe_id: "synth_stone_water_low", count: 1, request_id: "req_idem_1" });
    assert.strictEqual(first.success, true);
    assert.strictEqual(h.state.economyBeginCalls.length, 1);
    assert.strictEqual(h.state.economyCommitCalls.length, 1);
    assert.strictEqual(h.state.economyBeginCalls[0].source, "synthesize_item");
    const replay = h.call({ recipe_id: "synth_stone_water_low", count: 1, request_id: "req_idem_1" });
    assert.strictEqual(replay.success, true);
    assert.strictEqual(replay.duplicate, true);
    assert.strictEqual(h.state.inventory.items.find(e => e.item_id === "stone_water_low").quantity, 6, "Must not double deduct");

    // Non-economy path conflict check
    const h2 = makeHarness({ gold: 50000, items: [{ item_id: "stone_water_low", quantity: 9 }], rngValues: [0.1] });
    const f2 = h2.call({ recipe_id: "synth_stone_water_low", count: 1, request_id: "req_conflict_1" });
    assert.strictEqual(f2.success, true);
    const conflict = h2.call({ recipe_id: "synth_stone_water_low", count: 2, request_id: "req_conflict_1" });
    assert.strictEqual(conflict.success, false);
    assert.strictEqual(conflict.code, "REQUEST_CONFLICT");
    console.log("PASS 5: idempotency replay, conflict detection, and economy ledger hooks OK");
}

console.log("\nALL C368 SYNTHESIS TESTS PASSED (5/5)");
