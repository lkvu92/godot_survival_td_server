const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ctx = vm.createContext({});
for (const file of ["resource_rpc", "progression_rpc"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../nakama/data/modules/build", file + ".js"), "utf8"), ctx);
}
const profile = {level: 4, unlocked_stages: ["a"], than_luan: {level: 2}, elements: {wood: 2}};
const hero = {hero_id: "hero_1", owned: true, level: 3};
const item = {item_id: "x", level: 2, is_equipped: true, durability: 12};
const inputs = () => ctx.campaignPlayerScoreInputs(profile, [hero], [item]);
const before = inputs();
profile.exp = 80;
profile.resources = {gold: 10};
hero.exp = 9;
item.durability--;
assert.equal(inputs(), before);
for (const [target,key,value] of [
  [profile,"level",5], [profile,"unlocked_stages",["a","b"]], [profile.than_luan,"level",3],
  [hero,"level",4], [item,"is_equipped",false], [profile.elements,"wood",4]
]) {
  const saved = target[key];
  target[key] = value;
  assert.notEqual(inputs(), before);
  target[key] = saved;
}
const calls = [];
ctx.economyMatchSettlementReplay = () => null;
ctx.eventPrepareProgressPlans = () => [];
ctx.economyMatchSettlementCommit = () => { calls.push("commit"); return "paid"; };
ctx.writePlayerLeaderboardRecords = () => calls.push("player");
ctx.writeStageRunLeaderboardRecords = () => calls.push("run");
const prepared = {request:{}, observations:[], extraWrites:[], profile:{value:profile}, leaderboardProfile:profile,
  runLeaderboard:{won:true}, refreshPlayerScores:false};
const commit = () => ctx.economyCampaignCommitSettlement({env:{LOG_EVENT_PROGRESS_ENABLED:"true"}},
  {}, {prepared,response:"{}"}, "accepted");
assert.equal(commit(),"paid");
assert.deepEqual(calls,["commit","run"]);
prepared.refreshPlayerScores = true;
assert.equal(commit(),"paid");
assert.deepEqual(calls.splice(0),["commit","run","commit","player","run"]);
prepared.extraWrites = [
  {collection:"player_heroes",value:{heroes:[hero]}},
  {collection:"player_inventory",value:{items:[item]}}
];
ctx.readCombatPowerCatalog = () => ({version:2});
let meridianReads = 0;
ctx.mrdReadPlayerRows = () => { meridianReads++; return {node_1:{unlocked:true}}; };
ctx.calculatePreparedCombatPower = (_nk,_user,preparedProfile,catalog,heroes,inventory,scoreOnly) => {
  assert.equal(preparedProfile.meridian_progress.node_1.unlocked,true);
  assert.equal(catalog.version,2);
  assert.equal(heroes,prepared.extraWrites[0].value);
  assert.equal(inventory,prepared.extraWrites[1].value);
  assert.equal(scoreOnly,true);
  return {configured:true,score:123,version:2,hero_id:"hero_1"};
};
ctx.writePlayerLeaderboardRecords = (_nk,_user,_profile,_name,_weekly,_delta,power) => {
  assert.equal(power.score,123);
  calls.push("player");
};
assert.equal(commit(),"paid");
assert.deepEqual(calls.splice(0),["commit","player","run"]);
assert.equal(meridianReads,1);
ctx.economyMatchSettlementReplay = () => "original";
assert.equal(commit(),"original");
assert.deepEqual(calls,[]);
console.log("PASS P3.9.6 score changes, run records and receipt replay");
