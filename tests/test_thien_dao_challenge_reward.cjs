const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'nakama/data/modules/build/server_context.js'), 'utf8');
const start = source.indexOf('function thienDaoGrantChallengeReward(');
const end = source.indexOf('function thienDaoRecoverChallengeRewards(', start);
assert(start >= 0 && end > start, 'compiled reward helper missing');
const rules = require('../data/thien_dao.json');
const records = new Map();
const profile = {collection:'player_profiles',version:'v1',value:{level:99,exp:0}};
const inventory = {collection:'player_inventory',version:'v1',value:{items:[]}};
let commits = 0;
const context = {
  Math, JSON, Number, String, Error, Array, parseInt,
  economyProfileBegin(_ctx,_nk,_source,_payload,command) {
    const prior=records.get(command.fight_id);
    return {prior:prior?JSON.stringify(prior):null,command};
  },
  economyProfileCommit(_ctx,_nk,operation,_version,_profile,response) {
    commits++;
    records.set(operation.command.fight_id,response);
    return JSON.stringify(response);
  },
  serverGrantInventoryItem(_nk,items,id,quantity) { items.push({item_id:id,quantity});return true; },
  progressionApplyUser(_nk,value,exp) { value.exp+=exp; },
  progressionReconcileLevelUnlocks() {},
};
vm.createContext(context);
vm.runInContext(source.slice(start,end),context);
const nk={
  sqlQuery() {return [{hash:'0123456789abcdef'.repeat(4)}];},
  storageRead() {return [profile,inventory];},
};
const ctx={userId:'test'};
const snapshot={rules};
const winId='00000000-0000-0000-0000-000000000001';
const lossId='00000000-0000-0000-0000-000000000002';
const win=context.thienDaoGrantChallengeReward(ctx,nk,winId,'win',snapshot);
assert.equal(win.exp,56961983);
assert.deepEqual(Array.from(win.items, x=>x.quantity),[100,200,200,200]);
assert(rules.challenge_rewards.talisman_fragment_pool.includes(win.items[0].item_id));
assert(rules.challenge_rewards.element_stone_pool.includes(win.items[1].item_id));
assert.equal(context.thienDaoGrantChallengeReward(ctx,nk,winId,'win',snapshot).exp,win.exp);
assert.equal(commits,1,'replay must not grant again');
const loss=context.thienDaoGrantChallengeReward(ctx,nk,lossId,'loss',snapshot);
assert.equal(loss.exp,854430);
assert(loss.items[0].quantity>=1&&loss.items[0].quantity<=5);
assert.deepEqual(Array.from(loss.items.slice(1),x=>x.quantity),[50,50,50]);
assert.equal(profile.value.exp,win.exp+loss.exp);
assert.equal(commits,2);
console.log('PASS C308 challenge rewards: exact EXP, one random fragment/element group, direct grant, replay idempotence');
