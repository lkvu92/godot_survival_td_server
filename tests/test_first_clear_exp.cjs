const fs = require('fs'), vm = require('vm'), assert = require('assert');
const clone = value => JSON.parse(JSON.stringify(value));
const progression = JSON.parse(fs.readFileSync(require('path').join(__dirname, '../data/progression.json'), 'utf8'));
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '../nakama/data/modules/build/resource_rpc.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '../nakama/data/modules/build/progression_rpc.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '../nakama/data/modules/build/sweep_rpc.js'), 'utf8'), context);
// Isolate settlement from unrelated cultivation, unlock and event systems.
vm.runInContext(`
progressionMigrate = () => {};
cultivationEnsureProfile = () => {};
cultivationEnsurePreview = () => {};
progressionReconcileLevelUnlocks = () => {};
progressionMaxStageBaseExp = () => 1000;
progressionCompleteStage = (_nk, p, stage_id, level_id) => {
  p.completed_stage_levels = p.completed_stage_levels || [];
  if (!p.completed_stage_levels.some(e => e.stage_id === stage_id && e.level_id === level_id))
    p.completed_stage_levels.push({stage_id, level_id});
};
eventRecord = () => {};
`, context);
const award = vm.runInContext('awardStageProgression', context);
let db, version = 0, conflict = false, stageId = 'stage_1_1', arcId = 'arc_1', goldReward = 0;
function row(collection, key, value) {
  db[collection] = {collection, key, value: clone(value), version: String(++version)};
}
const nk = {
  storageRead(reads) { return reads.map(r => db[r.collection]).filter(Boolean).map(clone); },
  storageWrite(writes) {
    if (conflict) throw Error('version conflict');
    for (const w of writes) assert.equal(w.version, db[w.collection].version);
    for (const w of writes) row(w.collection, w.key, w.value);
  },
  sqlQuery(sql) {
    if (sql.includes("key='progression'")) return [{value:clone(progression)}];
    if (sql.includes('exp_weight')) return [{exp_weight: 1.1, is_boss: false, arc_id: arcId}];
    if (sql.includes('exp_multiplier')) return [{exp_multiplier: 1.25, gold_reward: goldReward, loot_table: [], boss_loot_table: []}];
    return [];
  }
};
context.parseJsonb = x => x;
context.getRemoteConfigValue = (_nk, _key, field, fallback) => field==='stage_sweep'?clone(vm.runInContext('SWEEP_DEFAULTS',context)):fallback;
context.serverGrantInventoryItem=(_nk,items,item_id,quantity)=>{items.push({item_id,quantity});return true;};
function run(id, difficulty = 'normal') {
  row('player_stage_runs', 'active', {run_id: id, status: 'active', stage_id: stageId, difficulty_id: difficulty, expires_at_ms: Date.now() + 60000});
}
function reset(completed = []) {
  db = {}; conflict = false;
  row('player_profiles', 'main', {level: 1, exp: 0, completed_stage_levels: completed});
  row('player_heroes', 'states', {heroes: [{hero_id: 'hero', owned: true, level: 1, exp: 0}]});
  row('player_inventory', 'items', {items: []});
  run('one');
}
function settle(id, won = true, difficulty = 'normal', base_exp = 101) {
  return JSON.parse(award({userId: 'u'}, {}, nk, JSON.stringify({stage_id: stageId, difficulty_id: difficulty, hero_id: 'hero', run_id: id, won, base_exp,objective_hp_ratio:1})));
}
reset();
let result = settle('one');
assert(result.success && result.first_clear);
assert.equal(result.first_clear_bonus_exp, 139);
assert.equal(result.exp_awarded, 278);
assert.equal(result.profile.exp, 278);
assert.equal(result.hero.exp, 278);
assert.equal(result.profile.next_level_exp, 5000);
assert.equal(db.player_profiles.value.completed_stage_levels.length, 1);
assert.equal(settle('one').success, false);
run('two'); result = settle('two');
assert(!result.first_clear); assert.equal(result.exp_awarded, 139); assert.equal(result.first_clear_bonus_exp, 0);
run('epic', 'epic'); result = settle('epic', true, 'epic');
assert(result.first_clear); assert.equal(result.exp_awarded, 278);
reset(); result = settle('one', false);
assert(!result.first_clear); assert.equal(result.exp_awarded, 139);
assert.equal(db.player_profiles.value.completed_stage_levels.length, 0);
run('after-loss'); assert(settle('after-loss').first_clear);
reset(); db.player_profiles.value.gameplay_boosts={exp:{multiplier:1.5,expires_at_ms:Date.now()+60000}};
result = settle('one');
assert.equal(result.exp_awarded, 417);
assert.equal(result.first_clear_bonus_exp, 209);
assert.equal(result.profile.exp, 417);
reset(); goldReward = 101; db.player_profiles.value.gameplay_boosts={gold:{multiplier:1.25,expires_at_ms:Date.now()+60000}};
result = settle('one');
assert.equal(result.loot.find(reward => reward.resource_id === 'gold').quantity, 126);
goldReward = 0;
reset([{stage_id: 'stage_1_1', level_id: 'normal'}]);
assert(!settle('one').first_clear);
reset(); conflict = true;
assert.throws(() => settle('one'), /version conflict/);
assert.equal(db.player_profiles.value.exp, 0);
assert.equal(db.player_profiles.value.completed_stage_levels.length, 0);
conflict = false; assert(settle('one').first_clear);
reset(); result = settle('one', true, 'normal', 0);
assert(result.first_clear); assert.equal(result.exp_awarded, 0);
for (const training of [{stage: 'stage_0_1', arc: 'arc_0'}, {stage: 'stage_0_1', arc: 'arc_1'}, {stage: 'arena_fixture', arc: 'arc_0'}]) {
  stageId = training.stage; arcId = training.arc;
  for (const won of [true, false]) {
    reset();
    db.player_profiles.value.exp = 123;
    db.player_heroes.value.heroes[0].exp = 45;
    for (const id of ['one', 'repeat']) {
      if (id !== 'one') run(id);
      result = settle(id, won, 'normal', 999);
      assert(result.success);
      assert.equal(result.exp_awarded, 0);
      assert.equal(result.first_clear_bonus_exp, 0);
      assert.equal(result.profile.exp, 123);
      assert.equal(result.hero.exp, 45);
      assert.equal(db.player_profiles.value.exp, 123);
      assert.equal(db.player_heroes.value.heroes[0].exp, 45);
      assert.equal(db.player_stage_runs.value.status, 'settled');
      assert.equal(settle(id, won).success, false);
    }
  }
}
console.log('PASS first-clear EXP: normal first/repeat/difficulty/loss/replay/conflict, active EXP boost; training victory/defeat/repeat grant zero User/Hero EXP');

// C186: rewards cannot bank unlimited EXP at the account-level cap.
reset();
db.player_heroes.value.heroes[0].exp=999999;
result=settle('one');
assert(result.success);
assert.equal(result.hero.level,result.profile.level);
assert.equal(result.hero.exp,result.hero.next_level_exp);
assert.equal(db.player_heroes.value.heroes[0].exp,result.hero.next_level_exp);
// Legitimate progression below the user cap still spends EXP across levels.
reset();db.player_profiles.value.level=15;
db.player_heroes.value.heroes[0].exp=5000;
result=settle('one');assert(result.success);assert(result.hero.level>1);
assert(result.hero.exp<=result.hero.next_level_exp);
console.log('PASS C186 campaign EXP: legacy overflow capped; normal hero level progression preserved');

reset();db.player_profiles.value.level=99;
db.player_heroes.value.heroes[0].level=98;
db.player_heroes.value.heroes[0].exp=999999999;
result=settle('one');assert(result.success);
assert.equal(result.profile.level,99);assert.equal(result.hero.level,99);
assert.equal(result.hero.exp,0);assert.equal(result.hero.next_level_exp,0);
console.log('PASS C302 persistent hero reaches 99 under account cap; max hero EXP is zero');

// Exercise the real business planner before handing its CAS bundle to an adapter.
const prepare=vm.runInContext('prepareStageSettlement',context);
let observed=[],leaderboardCalls=0;
context.eventRecord=(_nk,_owner,type,amount,details,ref)=>{
 assert.equal(db.player_stage_runs.value.status,'settled','observe only committed results');
 observed.push({type,amount,details:clone(details),ref});
};
context.writePlayerLeaderboardRecords=(_nk,_owner,profile)=>{
 assert.equal(db.player_stage_runs.value.status,'settled','leaderboard only after commit');
 assert.equal(profile.exp,db.player_profiles.value.exp);leaderboardCalls++;
};
stageId='stage_1_1';arcId='arc_1';goldReward=101;
vm.runInContext('Math.random=()=>0.5',context);
reset();const beforePlan=clone(db);
const payload=JSON.stringify({stage_id:stageId,difficulty_id:'normal',hero_id:'hero',run_id:'one',won:true,base_exp:101,killed_enemies:2,objective_hp_ratio:1});
const planned=prepare({userId:'u'},nk,payload),plannedResponse=JSON.parse(planned.response);
assert(plannedResponse.success);assert.equal(planned.writes.length,4);
assert.deepEqual(clone(db),beforePlan);assert.equal(observed.length,0);assert.equal(leaderboardCalls,0);
assert.deepEqual(Array.from(planned.observations.slice(0,4),o=>o.type),['stage_clear','specific_stage_clear','enemy_kill','user_level_reached']);
assert.equal(planned.observations[2].amount,2);assert.equal(planned.observations[2].ref_id,'one');
assert(planned.observations.some(o=>o.type==='item_earned'&&o.context.item_id==='campaign_sweep_ticket'));
assert.equal(planned.writes.find(w=>w.collection==='player_profiles').value.exp,plannedResponse.exp_awarded);
assert.equal(planned.writes.find(w=>w.collection==='player_stage_runs').value.status,'settled');
assert.equal(planned.leaderboardProfile.exp,plannedResponse.profile.exp);
const invalid=prepare({userId:'u'},nk,payload.replace('"objective_hp_ratio":1','"objective_hp_ratio":2'));
assert.equal(JSON.parse(invalid.response).code,'INVALID_OBJECTIVE_HP');
assert.equal(invalid.writes.length,0);assert.equal(invalid.observations.length,0);assert.equal(invalid.leaderboardProfile,undefined);
conflict=true;assert.throws(()=>award({userId:'u'},{},nk,payload),/version conflict/);
assert.deepEqual(clone(db),beforePlan);assert.equal(observed.length,0);assert.equal(leaderboardCalls,0);
conflict=false;const committed=JSON.parse(award({userId:'u'},{},nk,payload));
assert.equal(committed.exp_awarded,plannedResponse.exp_awarded);
assert.deepEqual(observed.map(o=>o.type),Array.from(planned.observations,o=>o.type));
assert.equal(leaderboardCalls,1);
const terminal=prepare({userId:'u'},nk,payload);
assert.equal(JSON.parse(terminal.response).success,false);assert.equal(terminal.writes.length,0);
assert.equal(terminal.observations.length,0);assert.equal(terminal.leaderboardProfile,undefined);
const eventCount=observed.length;award({userId:'u'},{},nk,payload);
assert.equal(observed.length,eventCount);assert.equal(leaderboardCalls,1);
console.log('PASS C277 settlement preparation: real planner has no writes/events/leaderboard, ordered observations, failed CAS emits nothing, terminal replay no effects');

// Frozen reward admission does not consult mutable grading/loot/ticket catalogs.
reset();observed=[];leaderboardCalls=0;
const frozenRules={version:1,stage_id:stageId,difficulty_id:'normal',arc_id:arcId,is_boss:false,is_training:false,
 exp_multiplier:2,max_base_exp:101,min_win_duration_ms:0,grades:clone(vm.runInContext('SWEEP_DEFAULTS',context).grades),
 loot_by_grade:Object.fromEntries(['S','A','B','C','D'].map(g=>[g,[{resource_id:'gold',quantity:7,drop_rate:1}]])),
 ticket_probabilities:[1,0,0],tower_ticket_rate:0};
const originalSql=nk.sqlQuery;
nk.sqlQuery=(sql,...args)=>{
 if(sql.includes('exp_weight')||sql.includes('exp_multiplier'))assert.fail('Frozen rewards must not read current stage/difficulty');
 return originalSql(sql,...args);
};
const originalRemote=context.getRemoteConfigValue;
context.getRemoteConfigValue=()=>assert.fail('Frozen rewards must not read current grade/ticket policy');
const frozenPlan=prepare({userId:'u'},nk,payload,frozenRules),frozenResponse=JSON.parse(frozenPlan.response);
assert(frozenResponse.success);assert.equal(frozenResponse.exp_awarded,404);
assert.equal(frozenResponse.resources.gold,7);assert.equal(frozenResponse.loot.length,1);
assert.equal(frozenPlan.writes.length,4);assert.equal(db.player_stage_runs.value.status,'active');
assert.equal(observed.length,0);assert.equal(leaderboardCalls,0);
const zero=clone(frozenRules);zero.exp_multiplier=0;
assert.equal(JSON.parse(prepare({userId:'u'},nk,payload,zero).response).exp_awarded,0);
const capped=clone(frozenRules);capped.max_base_exp=100;
assert.equal(JSON.parse(prepare({userId:'u'},nk,payload,capped).response).success,false);
assert.throws(()=>prepare({userId:'u'},nk,payload,{...frozenRules,stage_id:'other'}),/MATCH_REPORT_CONFLICT/);
assert.throws(()=>prepare({userId:'u'},nk,payload,{...frozenRules,ticket_probabilities:[1,1,1]}));
nk.sqlQuery=originalSql;context.getRemoteConfigValue=originalRemote;
console.log('PASS C277 frozen settlement reward plan: snapshot grade/EXP/cap/loot/tickets, zero multiplier, no current reward policy reads or side effects, route/config rejection');

// The real settlement planner applies frozen wear to current CAS inventory.
reset();observed=[];leaderboardCalls=0;
const eqFixture=require('./fixtures/c277_campaign_equipment.cjs').fixture();
const eqBuild=vm.runInContext('economyCampaignEquipmentInputs',context),eqProjection=vm.runInContext('economyCampaignTalismanProjection',context);
const frozenEquipment=eqBuild(eqFixture.nk,eqFixture.inventory.userId,eqFixture.inventory);
frozenEquipment.equipped[0].definition.durability_cost_per_battle=3;
db.player_inventory.value.items=clone(eqFixture.inventory.value.items);
db.player_inventory.value.items[1].durability=7;
db.player_stage_runs.value.talisman=eqProjection(frozenEquipment);
context.talismanConfig=()=>assert.fail('Frozen durability must not read current config');
const beforeWear=clone(db),wearPlan=prepare({userId:'u'},nk,payload,frozenRules,frozenEquipment);
assert.equal(JSON.parse(wearPlan.response).talisman_durability,4);
assert.equal(wearPlan.writes.find(w=>w.collection==='player_inventory').value.items[1].durability,4);
assert.deepEqual(clone(db),beforeWear);assert.equal(observed.length,0);assert.equal(leaderboardCalls,0);
const defeat=prepare({userId:'u'},nk,payload.replace('"won":true','"won":false'),frozenRules,frozenEquipment);
assert.equal(JSON.parse(defeat.response).talisman_durability,1);
const freeWear=clone(frozenEquipment);freeWear.equipped[0].definition.durability_cost_per_battle=0;
freeWear.rules.default_durability_loss_win=0;db.player_stage_runs.value.talisman=eqProjection(freeWear);
assert.equal(JSON.parse(prepare({userId:'u'},nk,payload,frozenRules,freeWear).response).talisman_durability,7);
db.player_inventory.value.items[1].instance_id='changed';
assert.throws(()=>prepare({userId:'u'},nk,payload,frozenRules,freeWear),/MATCH_EQUIPMENT_STATE_CONFLICT/);
assert.equal(observed.length,0);assert.equal(leaderboardCalls,0);
assert.throws(()=>prepare({userId:'u'},nk,payload,undefined,freeWear),/MATCH_SNAPSHOT_INVALID/);
console.log('PASS C277 frozen settlement wear: actual planner uses snapshot cost/current cast wear, win/loss/zero, no current config or durable effects, changed instance rejected');
