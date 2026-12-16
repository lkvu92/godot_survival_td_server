const assert = require('node:assert/strict');
const vm = require('node:vm');
const { runtime } = require('../tools/enemy_catalog_db.cjs');

const ctx = runtime();
const getGameConfigTables = vm.runInContext('getGameConfigTables', ctx);
const copy = (x) => JSON.parse(JSON.stringify(x));

// 1. Test loadConfigStages(nk, true) defers v2 waves and keeps non-v2 waves
{
    const stages = [
        { id: 'stage_0_1', sort_order: 1, stage_rules: {} },
        { id: 'stage_1_01', sort_order: 2, stage_rules: { enemy_framework_version: 2 } },
        { id: 'stage_2_01', sort_order: 3, stage_rules: { enemy_framework_version: 2 } },
    ];
    const allWaves = [
        { stage_id: 'stage_0_1', wave_index: 1, wave_id: 'w0', display_name: 'Arc 0', entries: JSON.stringify([{ enemy_id: 'slime', count: 1 }]) },
        { stage_id: 'stage_1_01', wave_index: 1, wave_id: 'w1', display_name: 'Wave 1', entries: JSON.stringify([{ species_id: 'sp1', count: 5 }]) },
        { stage_id: 'stage_1_01', wave_index: 2, wave_id: 'w2', display_name: 'Wave 2', entries: JSON.stringify([{ species_id: 'sp1', count: 6 }]) },
        { stage_id: 'stage_2_01', wave_index: 1, wave_id: 'w1', display_name: 'Wave 1', entries: JSON.stringify([{ species_id: 'sp2', count: 3 }]) },
    ];
    let queries = 0;
    const nk = {
        sqlQuery(sql, args) {
            queries++;
            if (sql.includes('FROM game_stages')) return copy(stages);
            if (sql.includes('COUNT(*)::INT AS wave_count')) {
                return [
                    { stage_id: 'stage_0_1', wave_count: 1 },
                    { stage_id: 'stage_1_01', wave_count: 2 },
                    { stage_id: 'stage_2_01', wave_count: 1 },
                ];
            }
            if (sql.includes('jsonb_array_elements_text')) {
                const ids = JSON.parse(args[0]);
                assert.deepEqual(ids, ['stage_0_1'], 'Only non-v2 stage IDs should fetch wave entries');
                return copy(allWaves.filter((w) => ids.includes(w.stage_id)));
            }
            throw new Error('Unexpected SQL: ' + sql);
        },
    };
    const deferred = ctx.loadConfigStages(nk, true);
    assert.equal(queries, 3, 'Deferred load uses 3 bounded queries regardless of v2 stage count');
    assert.equal(deferred[0].waves.length, 1);
    assert.equal(deferred[0].waves_deferred, undefined);
    assert.equal(deferred[0].wave_count, 1);
    assert.deepEqual(copy(deferred[1].waves), []);
    assert.equal(deferred[1].waves_deferred, true);
    assert.equal(deferred[1].wave_count, 2);
    assert.deepEqual(copy(deferred[2].waves), []);
    assert.equal(deferred[2].waves_deferred, true);
    assert.equal(deferred[2].wave_count, 1);
}

// 2. Test buildStoreConfigs batches rewards in a single query (no N+1)
{
    const products = Array.from({ length: 12 }, (_, i) => ({
        product_id: `pack_${i}`,
        pack_id: `pack_${i}`,
        tab_id: i === 0 ? 'first_topup' : 'gems',
        active: true,
        fulfillment_type: 'instant',
        ui: JSON.stringify({ title: `Pack ${i}` }),
    }));
    const rewards = products.map((p) => ({
        product_id: p.product_id,
        reward_type: 'currency',
        reward_id: 'gems',
        quantity: 100,
        metadata: '{}',
    }));
    let queries = 0;
    const nk = {
        sqlQuery(sql) {
            queries++;
            if (sql.includes('FROM game_store_products')) return copy(products);
            if (sql.includes('FROM game_store_platform_products')) return [];
            if (sql.includes('FROM game_store_product_rewards')) {
                assert(!sql.includes('WHERE product_id = $1'), 'Must not execute per-product N+1 reward query');
                return copy(rewards);
            }
            throw new Error('Unexpected SQL: ' + sql);
        },
    };
    const store = ctx.buildStoreConfigs(nk);
    assert.equal(queries, 3, 'buildStoreConfigs must execute exactly 3 queries for 12 products');
    assert.equal(store.first_topup.grant_lines.length, 1);
    assert.equal(store.packs.packs_by_tab.gems.length, 11);
    assert.equal(store.packs.packs_by_tab.gems[0].rewards.length, 1);
}

// 3. Test C277 serialized catalog cache separation (full vs deferred_v2) and durable env guard
{
    ctx.sweepConfig = () => ({ ticket_probabilities: [0.5, 0.3, 0.2] });
    ctx.stageCompletionLoot = () => [];
    ctx.srOverlayProgression = (_nk, p) => p;
    ctx.tlOverlayProgression = (_nk, p) => p;
    ctx.mrdOverlayProgression = (_nk, p) => p;
    ctx.thienDaoLevelingOverlay = (_nk, p) => p;
    ctx.persistentLevelingValue = (p) => p || {};
    ctx.rewardedAdsConfig = () => ({ schema_version: 2, placements: {} });
    let sqlCalls = 0;
    const cat = { serializedAllCatalog: {} };
    const nk = {
        __c277Catalog: cat,
        sqlQuery(sql) {
            sqlCalls++;
            if (sql.includes('FROM game_stages')) {
                return [{ id: 'stage_1_01', sort_order: 1, stage_rules: { enemy_framework_version: 2 } }];
            }
            if (sql.includes('COUNT(*)::INT AS wave_count')) {
                return [{ stage_id: 'stage_1_01', wave_count: 20 }];
            }
            if (sql.includes('FROM game_stage_waves')) {
                return [{ stage_id: 'stage_1_01', wave_index: 1, wave_id: 'w1', display_name: 'W1', entries: '[]' }];
            }
            if (sql.includes('FROM remote_config_releases')) {
                return [{ config_version: 1, snapshot: JSON.stringify({ system: { rewarded_ads: { schema_version: 2, placements: {} }, stage_sweep: { version: 1, enabled: true, round_duration_ms: 1000, max_rounds: 5, ticket_cost: 1, stamina_cost: 1, grades: [{ above: 0.9, multiplier: 1, grade: 'S' }, { above: 0.7, multiplier: 0.9, grade: 'A' }, { above: 0.5, multiplier: 0.8, grade: 'B' }, { above: 0.3, multiplier: 0.7, grade: 'C' }, { above: 0, multiplier: 0.5, grade: 'D' }], ticket_probabilities: [0.5, 0.3, 0.2] } } }) }];
            }
            if (sql.includes("FROM game_config WHERE key = 'progression'")) {
                return [{ value: '{}' }];
            }
            return [];
        },
    };
    const durableCtx = { userId: 'u1', env: { LOG_CAMPAIGN_DURABLE_ENABLED: 'true' } };
    const nonDurableCtx = { userId: 'u1', env: { LOG_CAMPAIGN_DURABLE_ENABLED: 'false' } };

    // Deferred request on durable server
    const r1 = JSON.parse(getGameConfigTables(durableCtx, {}, nk, JSON.stringify({ table: 'all', defer_stage_waves: true })));
    assert.equal(r1.stage_waves_deferred, true);
    assert.equal(r1.stages[0].waves_deferred, true);
    assert.equal(r1.stages[0].wave_count, 20);
    assert.deepEqual(r1.stages[0].waves, []);
    const afterFirst = sqlCalls;
    assert(afterFirst > 0);

    // Second deferred call hits serialized cache with 0 SQL calls
    const r2 = JSON.parse(getGameConfigTables(durableCtx, {}, nk, JSON.stringify({ table: 'all', defer_stage_waves: true })));
    assert.equal(sqlCalls, afterFirst, 'Cached deferred_v2 catalog must not hit SQL again');
    assert.deepEqual(r2, r1);

    // Non-durable server ignores defer_stage_waves and serves full waves (uses separate cache key 'full')
    const r3 = JSON.parse(getGameConfigTables(nonDurableCtx, {}, nk, JSON.stringify({ table: 'all', defer_stage_waves: true })));
    assert.equal(r3.stage_waves_deferred, undefined);
    assert.equal(r3.stages[0].waves_deferred, undefined);
    assert.equal(r3.stages[0].waves.length, 1);
    const afterFull = sqlCalls;
    assert(afterFull > afterFirst);

    // Repeat full request hits 'full' cache key with 0 SQL calls
    const r4 = JSON.parse(getGameConfigTables(nonDurableCtx, {}, nk, JSON.stringify({ table: 'all' })));
    assert.equal(sqlCalls, afterFull, 'Cached full catalog must not hit SQL again');
    assert.deepEqual(r4, r3);
}

console.log('PASS C252 v1.2.0: deferred v2 stage waves, single-query store rewards, durable guard & stamp-keyed serialized catalog cache');
