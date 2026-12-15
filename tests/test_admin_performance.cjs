const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ctx = vm.createContext({});
ctx.parseJsonb = value => typeof value === 'string' ? JSON.parse(value) : value;
for (const module of ['server_admin', 'resource_rpc', 'progression_rpc']) vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', module + '.js'), 'utf8'), ctx);
ctx.sweepCombatError = () => null;
ctx.talismanCreateStageRun = (_nk, _user, stage, level) => ({ run: { run_id: 'perf-run', stage_id: stage, difficulty_id: level, status: 'active' }, version: '*' });
const start = vm.runInContext('startStage', ctx), settle = vm.runInContext('awardStageProgression', ctx);
const env = { CONFIG_ADMIN_USER_ID: 'admin' }, writes = [];
const profile = { level: 30, stamina: 77 };
const nk = {
  storageRead(reads) { return reads[0].collection === 'player_profiles' ? [{ value: structuredClone(profile), version: 'v1' }] : []; },
  storageWrite(batch) { writes.push(...batch); },
  sqlQuery(sql, args) {
    if (sql.includes('stage_rules')) return [{ arc_id: 'arc_0', stage_rules: { admin_only: true, benchmark_version: 1 } }];
    throw new Error('Unexpected SQL: ' + sql);
  }
};
const request = level => JSON.stringify({ stage_id: 'stage_0_admin_performance', level_id: level, combat_items_protocol: 1 });
assert.equal(JSON.parse(start({ userId: 'ordinary-user', env }, {}, nk, request('normal'))).code, 'FORBIDDEN');
assert.equal(writes.length, 0);
assert.equal(JSON.parse(start({ userId: 'admin' }, {}, nk, request('normal'))).code, 'FORBIDDEN');
assert.equal(writes.length, 0);
assert.equal(JSON.parse(start({ userId: 'admin', env }, {}, nk, request('epic'))).code, 'INVALID_STAGE_LEVEL');
assert.equal(writes.length, 0);
const result = JSON.parse(start({ userId: 'admin', env }, {}, nk, request('normal')));
assert.equal(result.success, true); assert.equal(result.stamina_cost, 0); assert.equal(result.stamina_remaining, 77);
assert.equal(writes.length, 2); assert(writes.every(w => ['player_profiles', 'player_stage_runs'].includes(w.collection)));
assert.equal(JSON.parse(settle({ userId: 'admin', env }, {}, nk, JSON.stringify({ stage_id: 'stage_0_admin_performance' }))).code, 'SANDBOX_NO_SETTLEMENT');
const stage = require('../data/stages.json').find(s => s.id === 'stage_0_admin_performance');
assert.equal(stage.arc_id, 'arc_0'); assert.deepEqual(stage.waves[0].entries, []);
const level = require('../data/stage_levels.json').find(s => s.stage_id === stage.id);
assert.equal(level.stamina_cost, 0); assert.equal(level.exp_multiplier, 0); assert.equal(level.gold_reward, 0);
assert.deepEqual(level.loot_table, []); assert.deepEqual(level.boss_loot_table, []);
assert(require('../data/arcs.json').find(a => a.id === 'arc_0').stage_ids.includes(stage.id));
console.log('PASS C272: ordinary users denied without writes, admin-only no-cost normal run, sandbox settlement rejected, Arc 0 catalog');
