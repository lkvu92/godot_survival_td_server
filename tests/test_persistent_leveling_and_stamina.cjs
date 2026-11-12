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

// 1. Verify legacy conversion matches canonical progression.json 100%
const legacyProgression = {
  ...canonicalProgression,
  persistent_leveling: {
    max_user_level: 70,
    max_hero_level: 70,
    hero_base_next_level_exp: 1000,
    growth_multiplier: 1.25,
    user_to_hero_exp_ratio: 5,
    hero_level_capped_by_user_level: true
  }
};
const converted = fromLegacy(legacyProgression, bootstrapSnapshot);
assert.deepEqual(converted, canonicalProgression.persistent_leveling, 'Converted legacy EXP table must match canonical progression.json');
assert.equal(converted.user_exp_required.length, 70);
assert.equal(converted.hero_exp_required.length, 70);
assert.equal(converted.user_exp_required[0], 5000);
assert.equal(converted.hero_exp_required[0], 1000);
assert.equal(converted.user_exp_required[69], 0);
assert.equal(converted.hero_exp_required[69], 0);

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

assert.equal(vm.runInContext('progressionMaxUserLevel(nk)', ctx), 70);
assert.equal(vm.runInContext('progressionMaxHeroLevel(nk)', ctx), 70);
assert.equal(vm.runInContext('progressionNextUserExp(nk, 1)', ctx), 5000);
assert.equal(vm.runInContext('progressionNextHeroExp(nk, 1)', ctx), 1000);
assert.equal(vm.runInContext('progressionNextUserExp(nk, 70)', ctx), 0);
assert.equal(vm.runInContext('progressionNextHeroExp(nk, 70)', ctx), 0);
assert.equal(vm.runInContext('staminaMax(nk)', ctx), 30);
assert.equal(vm.runInContext('staminaStorageMax(nk)', ctx), 200);

// Missing progression config must throw CONFIG_UNAVAILABLE
activeProgression = null;
assert.throws(() => vm.runInContext('progressionMaxUserLevel(nk)', ctx), /CONFIG_UNAVAILABLE/);

// Corrupted persistent_leveling must throw CONFIG_INVALID
activeProgression = {
  ...canonicalProgression,
  persistent_leveling: { max_user_level: 70, max_hero_level: 70, user_exp_required: [5000], hero_exp_required: [1000] }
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
