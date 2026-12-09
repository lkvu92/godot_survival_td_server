// Regression suite for DB-backed persistent_leveling (user/hero EXP & caps), strict stamina config validation, and legacy sync tool guard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const { fromLegacy } = require('../tools/persistent_leveling_legacy.cjs');
const canonicalProgression = JSON.parse(fs.readFileSync(path.join(root, 'data/progression.json'), 'utf8'));

const ctx = {
  console,
  Math,
  Date,
  parseJsonb: v => (typeof v === 'string' ? JSON.parse(v) : v)
};
vm.createContext(ctx);
for (const mod of ['feature_unlocks', 'sweep_rpc', 'config_tables', 'config_rpc', 'resource_rpc', 'progression_rpc', 'seed']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', mod + '.js'), 'utf8'), ctx);
}

let bootstrapSnapshot = null;
ctx.seedBootstrapDefaults({
  sqlExec(query, params) {
    if (query.includes('INSERT INTO remote_config_releases')) {
      bootstrapSnapshot = JSON.parse(params[0]);
    }
  }
});
assert(bootstrapSnapshot && bootstrapSnapshot.system && bootstrapSnapshot.game_play, 'Failed to extract bootstrap snapshot');

// 1. Verify the historical level 79 conversion remains stable after raising the Season 1 cap.
const legacyProgression = {
  ...canonicalProgression,
  persistent_leveling: {
    max_user_level: 79,
    max_hero_level: 79,
    hero_base_next_level_exp: 1000,
    growth_multiplier: 1.25,
    user_to_hero_exp_ratio: 5,
    hero_level_capped_by_user_level: true
  }
};
const converted = fromLegacy(legacyProgression, bootstrapSnapshot);
const legacyExpected = {
  ...canonicalProgression.persistent_leveling,
  max_user_level: 79,
  max_hero_level: 79,
  user_exp_required: [...canonicalProgression.persistent_leveling.user_exp_required.slice(0, 78), 0],
  hero_exp_required: [...canonicalProgression.persistent_leveling.hero_exp_required.slice(0, 78), 0]
};
assert.deepEqual(converted, legacyExpected, 'Converted legacy EXP table must retain its historical level 79 values');
assert.equal(converted.user_exp_required.length, 79);
assert.equal(converted.hero_exp_required.length, 79);
assert.equal(converted.user_exp_required[0], 5000);
assert.equal(converted.hero_exp_required[0], 1000);
assert.equal(converted.user_exp_required[78], 0);
assert.equal(converted.hero_exp_required[78], 0);

// 2. Verify compiled server runtime modules enforce DB config and reject missing/invalid values
let activeProgression = structuredClone(canonicalProgression);
let activeRelease = structuredClone(bootstrapSnapshot);

ctx.nk = {
  sqlQuery(query) {
    if (query.includes("FROM game_config WHERE key = 'progression'") || query.includes("FROM game_config WHERE key='progression'")) {
      return activeProgression ? [{ value: activeProgression }] : [];
    }
    if (query.includes('FROM remote_config_releases')) {
      return activeRelease ? [{ config_version: 1, snapshot: activeRelease }] : [];
    }
    return [];
  }
};

assert.equal(vm.runInContext('progressionMaxUserLevel(nk)', ctx), 99);
assert.equal(vm.runInContext('progressionMaxHeroLevel(nk)', ctx), 99);
assert.equal(vm.runInContext('progressionNextUserExp(nk, 1)', ctx), 5000);
assert.equal(vm.runInContext('progressionNextHeroExp(nk, 1)', ctx), 1000);
assert.equal(vm.runInContext('progressionNextUserExp(nk, 99)', ctx), 0);
assert.equal(vm.runInContext('progressionNextHeroExp(nk, 99)', ctx), 0);
assert.equal(vm.runInContext('staminaMax(nk)', ctx), 30);
assert.equal(vm.runInContext('staminaStorageMax(nk)', ctx), 200);

// 2b. Verify max-level EXP accumulates instead of zeroing and bursts after clearing the gate
ctx.__profileAtCap = { level: 99, exp: 10000, next_level_exp: 0, stamina: 30, element_sources: { growth_levels: 99 } };
vm.runInContext('progressionApplyUser(nk, __profileAtCap, 50000)', ctx);
assert.equal(ctx.__profileAtCap.level, 99);
assert.equal(ctx.__profileAtCap.next_level_exp, 0);
assert.equal(ctx.__profileAtCap.exp, 60000, 'Max-level EXP must accumulate instead of resetting to zero');
activeProgression = structuredClone(canonicalProgression);
activeProgression.persistent_leveling.max_user_level = 109;
activeProgression.persistent_leveling.user_exp_required = [
  ...canonicalProgression.persistent_leveling.user_exp_required.slice(0, 98),
  10000, 12000, 14000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 0
];
// Before breaking Lv.99 in the extended test configuration: the gate holds EXP.
vm.runInContext('progressionApplyUser(nk, __profileAtCap, 0)', ctx);
assert.equal(ctx.__profileAtCap.level, 99, 'Breakthrough gate 99 must not be bypassed before tribulation');
assert.equal(ctx.__profileAtCap.exp, 60000, 'Dimensional EXP must not be wiped before passing Lv.99 tribulation');
// Simulate entering level 100 with remaining 50,000 EXP, then resolving later levels.
ctx.__profileAtCap.level = 100;
ctx.__profileAtCap.exp = 50000;
vm.runInContext('progressionApplyUser(nk, __profileAtCap, 0)', ctx);
assert.equal(ctx.__profileAtCap.level, 103, 'Post-breakthrough progressionApplyUser must burst accumulated EXP across levels');
assert.equal(ctx.__profileAtCap.exp, 4000);
activeProgression = structuredClone(canonicalProgression);

// Missing progression config must throw CONFIG_UNAVAILABLE
activeProgression = null;
assert.throws(() => vm.runInContext('progressionMaxUserLevel(nk)', ctx), /CONFIG_UNAVAILABLE/);

// Corrupted persistent_leveling must throw CONFIG_INVALID
activeProgression = {
  ...canonicalProgression,
  persistent_leveling: { max_user_level: 79, max_hero_level: 79, user_exp_required: [5000], hero_exp_required: [1000] }
};
assert.throws(() => vm.runInContext('progressionNextUserExp(nk, 1)', ctx), /CONFIG_INVALID/);
assert.ok(
  vm.runInContext(
    'validateSeedRequest({table:"config",config_key:"progression",config_value:nk.sqlQuery("SELECT value FROM game_config WHERE key=\'progression\'")[0].value})',
    ctx
  ).includes('CONFIG_INVALID')
);

// Missing stamina config must throw CONFIG_INVALID / CONFIG_UNAVAILABLE
activeProgression = structuredClone(canonicalProgression);
activeRelease = { system: {}, game_play: {} };
assert.throws(() => vm.runInContext('staminaMax(nk)', ctx), /CONFIG_INVALID/);
assert.throws(() => vm.runInContext("getRemoteConfigValue(nk, 'system', 'stamina_max')", ctx), /CONFIG_UNAVAILABLE/);

console.log('PASS server persistent_leveling & stamina DB authority tests');
