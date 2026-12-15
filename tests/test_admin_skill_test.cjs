const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const playerRuntime = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/player_rpc.js'), 'utf8');
const mainRuntime = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/main.js'), 'utf8');
const resourceRuntime = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/resource_rpc.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/server_admin.js'),'utf8'),context);
vm.runInContext(playerRuntime, context);
const check = vm.runInContext('adminTestAccess', context);
let writes = 0;
const nk = {
  sqlQuery() { assert.fail('Admin ID check must not query email'); },
  storageWrite() { writes++; throw Error('admin access must be read-only'); }
};
const env={CONFIG_ADMIN_USER_ID:' admin-user-id, SECOND-ADMIN '};
function allowed(userId,body={},config=env){
  return JSON.parse(check({userId,env:config},{},nk,JSON.stringify(body))).allowed;
}
assert.equal(allowed('admin-user-id'),true);
assert.equal(allowed('second-admin'),true);
assert.equal(allowed('admin-user-id',{},{}),false);
for(const id of ['','other-user-id','admin-user','disabled-admin']){
  assert.equal(allowed(id,{userId:'admin-user-id',CONFIG_ADMIN_USER_ID:id}),false);
}
assert(mainRuntime.includes('accountGuardedRpc("admin_test_access", adminTestAccess)'));
assert.equal(writes, 0);
assert(mainRuntime.includes('registerRpc("admin_test_access", linkedRpc_admin_test_access)'));
assert(resourceRuntime.includes('stageId === "stage_0_admin_test"'));
const arcs = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/arcs.json'), 'utf8'));
const stages = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/stages.json'), 'utf8'));
const levels = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/stage_levels.json'), 'utf8'));
assert(arcs.find(arc => arc.id === 'arc_0').stage_ids.includes('stage_0_admin_test'));
const stage = stages.find(entry => entry.id === 'stage_0_admin_test');
assert(stage && stage.arc_id === 'arc_0' && stage.waves.length === 1);
assert.deepEqual(stage.waves[0].entries, []);
const level = levels.find(entry => entry.stage_id === stage.id);
assert(level && level.gold_reward === 0 && level.exp_multiplier === 0 && level.stamina_cost === 0);
assert.deepEqual(level.loot_table, []);
assert.deepEqual(level.boss_loot_table, []);
console.log('PASS admin test stage: server identity gate, no writes/rewards, normal-run block and Arc 0 catalog');
