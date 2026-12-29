const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const server = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(server, "data/ruins.json"), "utf8"));
const arc = config.arcs[0];
let now = arc.anchor_ms;
let activeConfig = config;
let attemptsUsed = 2;
const warnings = [];
const scope = {
  Date: class extends Date { static now() { return now; } },
  readContentConfig: () => activeConfig,
  featureConfig: () => ({}),
  featureAccess: (profile) => ({success: profile.level >= 5}),
  cpArray: (value) => Array.isArray(value) ? value : [],
  sweepCount: (items, id) => items.filter(item => item.item_id === id).reduce((n, item) => n + item.quantity, 0),
  ruinsAdClaimsUsed: () => 1,
};
const script = fs.readFileSync(path.join(server, "nakama/data/modules/build/progression_rpc.js"), "utf8");
vm.runInNewContext(fs.readFileSync(path.join(server, "nakama/data/modules/build/seed.js"), "utf8"), scope);
vm.runInNewContext(script, scope);
vm.runInNewContext(fs.readFileSync(path.join(server, "nakama/data/modules/build/event_service_rpc.js"), "utf8"), scope);
vm.runInNewContext(fs.readFileSync(path.join(server, "nakama/data/modules/build/sweep_rpc.js"), "utf8"), scope);

const weights = {skill:70,buff:20,effect:10};
const skillCard = {id:"skill",skill_id:"skill"};
const buffCard = {id:"buff",effect:{type:"stat_percent"}};
const effects = ["rare","common"].map(id => ({id,support_family:"wound",effect:{type:"tactical_stat"}}));
for (const [roll, expected] of [[0.69,"skill"],[0.70,"buff"],[0.89,"buff"],[0.90,"rare"]]) {
  const offer = scope.rollWeightedCardOffer([skillCard,buffCard,...effects],weights,() => roll);
  assert.equal(offer[0].id, expected === "rare" ? "common" : expected);
  assert.equal(offer.filter(card => card.support_family === "wound").length, 1);
}
assert.equal(scope.rollWeightedCardOffer([buffCard],weights,() => 0.1)[0].id,"buff");

const request = (level, userId = "player") => JSON.parse(scope.ruinsStatus(
  {userId}, {warn: (entry) => warnings.push(JSON.parse(entry))},
  {sqlQuery: () => [{used:attemptsUsed}], storageRead: () => [
    {collection: "player_profiles", value: {level}},
    {collection: "player_inventory", value: {items: [{item_id: "ruins_sweep_ticket", quantity: 2}]}},
  ]}, "{}",
));

assert.equal(request(5, "").code, "AUTH_REQUIRED");
assert.equal(request(4).success, false);
assert.equal(request(5).week_start_ms, arc.anchor_ms);
assert.equal(request(5).tickets, 2);
assert.equal(request(5).attempts_remaining, 8);
assert.equal(request(5).ads_weekly_limit, 4);
assert.equal(request(5).ads_remaining, 3);
assert.equal(request(5).arcs[0].stages[0].grades[2].stone_max, 10);
assert.equal(request(5).arcs[0].is_open, true);
assert.equal(request(5).arcs[0].stages[0].gameplay_mode, "default");
const withMode = (gameplay_mode) => ({
  arcs: [{...arc, stages: [{...arc.stages[0], gameplay_mode}]}],
});
activeConfig = withMode(undefined);
assert.equal(request(5).arcs[0].stages[0].gameplay_mode, "default");
activeConfig = withMode("pk");
assert.equal(request(5).arcs[0].stages[0].gameplay_mode, "pk");
for (const invalid of [null, "arena"]) {
  assert.equal(scope.ruinsConfigArcs(withMode(invalid), now), null);
}
activeConfig = config;
activeConfig = {arcs: [
  {...arc, id:"upcoming_late", anchor_ms:now + 2000},
  {...arc, id:"ends_late", duration_ms:1000},
  {...arc, id:"disabled", enabled:false},
  {...arc, id:"upcoming_soon", anchor_ms:now + 1000},
  {...arc, id:"expired", cadence:"once", anchor_ms:now - 1000, duration_ms:1000},
  {...arc, id:"ends_soon", duration_ms:500},
]};
assert.deepEqual(request(5).arcs.map(entry => entry.id),
  ["ends_soon","ends_late","upcoming_soon","upcoming_late","expired"]);
activeConfig = config;
now += arc.duration_ms;
assert.equal(request(5).arcs[0].is_open, false);
assert.equal(request(5).arcs[0].next_open_at_ms, arc.anchor_ms + 604800000);
now = arc.anchor_ms - 1;
assert.equal(request(5).arcs[0].next_open_at_ms, arc.anchor_ms);
activeConfig = {arcs: [{...arc, cadence: "once"}]};
now = arc.anchor_ms + arc.duration_ms;
assert.equal(request(5).arcs[0].next_open_at_ms, null);
activeConfig = {arcs: [arc, arc]};
assert.equal(request(5).code, "RUINS_CONFIG_INVALID");
activeConfig = config;
now = arc.anchor_ms;
attemptsUsed = 11;
assert.equal(request(5).code, "RUINS_WEEKLY_INVALID");
assert.deepEqual(warnings, [
  {event: "ruins.status.config_invalid", config_id: "ruins"},
  {event: "ruins.status.weekly_invalid", week_start_ms: arc.anchor_ms},
]);
console.log("PASS Di tích schedule boundaries, access and structured log");

scope.sweepCombatError = () => null;
scope.sweepConfig = () => ({grades:[
  {grade:"S",above:0.9,multiplier:1},{grade:"A",above:0.8,multiplier:0.9},
  {grade:"B",above:0.7,multiplier:0.8},{grade:"C",above:0.6,multiplier:0.7},{grade:"D",above:-1,multiplier:0.6},
]});
scope.ruinsHeroDraft = () => ({catalog:[{id:"sample"}],levels:{sample:1}});
scope.ruinsCombatSnapshot = () => ({attributes:{hp:100,atk:10},boss_attributes:{hp:500,atk:30,def:20}});
scope.talismanCreateStageRun = () => ({run: {run_id:"12345678-0000-0000-0000-000000000000", status:"active",
  min_win_duration_ms:3000, expires_at_ms:now+120000}});
scope.talismanItemQuantity = scope.sweepCount;
scope.talismanRemoveItems = (items, id, count) => {
  const entry = items.find(item => item.item_id === id && item.quantity >= count);
  if (!entry) return false;
  entry.quantity -= count;
  return true;
};

const objects = new Map();
const row = (collection, key, value) => objects.set(collection+"/"+key, {collection, key, value, version:"1"});
row("player_profiles","main",{level:30});
row("player_inventory","items",{items:[{item_id:"ruins_sweep_ticket",quantity:2}]});
row("player_heroes","states",{heroes:[{hero_id:"hero_1",owned:true}]});
const commits = [];
let conflict = false, storageCommits = 0;
const runtime = {
  sqlQuery: () => [{used:attemptsUsed}],
  storageRead: refs => refs.map(ref => objects.get(ref.collection+"/"+ref.key)).filter(Boolean).map(value => structuredClone(value)),
  storageWrite: writes => {
    if (conflict) throw new Error("conflict");
    for (const write of writes) {
      const current = objects.get(write.collection+"/"+write.key);
      assert.equal(current?.version || "*",write.version);
    }
    const debit = writes.find(write => write.value.ruins_usage)?.value.ruins_usage.quantity || 0;
    if (attemptsUsed + debit > 10) throw new Error("RUINS_WEEKLY_LIMIT");
    for (const write of writes) row(write.collection,write.key,structuredClone(write.value));
    storageCommits++;
    attemptsUsed += debit;
  },
};
const start = (requestId, grade = "low") => JSON.parse(scope.startRuins(
  {userId:"player"}, {warn:()=>{},info:line=>commits.push(JSON.parse(line))}, runtime,
  JSON.stringify({arc_id:"bach_trach",stage_id:"bach_trach",grade_id:grade,hero_id:"hero_1",request_id:requestId})
));
const balance = () => objects.get("player_inventory/items").value.items[0].quantity;
attemptsUsed = 0;
conflict = true;
assert.equal(start("request_1").code,"RUINS_RETRY");
assert.equal(balance(),2);
assert.equal(commits.length,0);
conflict = false;
const admitted = start("request_1");
assert.equal(admitted.success,true);
assert.equal(admitted.run.combat_level,20);
assert.equal(admitted.run.gameplay_mode,"default");
assert.equal(admitted.run.phase,"preparing");
assert.equal(admitted.run.boss_level,20);
assert.equal(admitted.run.boss_cast_interval_ms,3100);
assert.equal(admitted.run.wave_count,1);
assert.equal(admitted.run.waves[0].kind,"boss");
assert.equal(admitted.run.boss_skills.thien_mon_kim_trao,1);
assert.equal(admitted.run.reward_snapshot.gold,1000);
assert.equal(admitted.attempts_remaining,10);
assert.equal(admitted.tickets,2);
assert.equal(admitted.run.charge_entry_on_win,true);
assert.equal(attemptsUsed,0);
assert.equal(start("request_1","high").code,"REQUEST_CONFLICT");
assert.deepEqual(start("request_1"),admitted);
assert.equal(start("request_2").code,"COMBAT_ACTIVE");
assert.equal(balance(),2);
assert.equal(commits.length,1);
assert.equal(commits[0].event,"ruins.admission.committed");
assert.equal(commits[0].run_id,admitted.run.run_id);
assert.equal(commits[0].gameplay_mode,"default");
objects.delete("player_stage_runs/active");
row("player_profiles","main",{level:30});
attemptsUsed = 10;
assert.equal(start("request_3").code,"RUINS_WEEKLY_LIMIT");
now += arc.duration_ms;
assert.equal(start("request_4").code,"RUINS_CLOSED");
assert.equal(balance(),2);
console.log("PASS Di tích admission CAS, weekly quota, receipt replay and committed log");

now = arc.anchor_ms;
row("player_stage_runs","active",structuredClone(admitted.run));
const draftLogs = [];
const view = () => JSON.parse(scope.getRuinsRun({userId:"player"},{},runtime,"{}")).run;
const pick = (index, card) => JSON.parse(scope.pickRuinsCard({userId:"player"},
  {info:line=>draftLogs.push(JSON.parse(line))},runtime,
  JSON.stringify({run_id:admitted.run.run_id,pick_index:index,card_id:card})));
activeConfig = withMode("pk");
assert.equal(view().gameplay_mode,"default");
activeConfig = config;
assert.deepEqual(view().draft_offer,["sample"]);
assert.equal(pick(1,"sample").code,"PICK_OUT_OF_ORDER");
assert.equal(pick(0,"outside_offer").code,"PICK_NOT_OFFERED");
conflict = true;
assert.equal(pick(0,"sample").code,"RUINS_RETRY");
assert.equal(view().player_picks.length,0);
conflict = false;
assert.equal(pick(0,"sample").success,true);
assert.equal(pick(0,"sample").success,true);
assert.equal(pick(0,"another_card").code,"PICK_CONFLICT");
assert.equal(draftLogs.length,1);
assert.deepEqual(view().player_picks,["sample"]);
for (let i = 1; i < 19; i++) assert.equal(pick(i,"sample").success,true);
assert.equal(view().phase,"countdown");
assert.equal(view().combat_started_at_ms,now+5000);
assert.deepEqual(view().draft_offer,[]);
assert.equal(draftLogs.length,19);
assert.equal(draftLogs[18].completed,true);
assert.equal(balance(),2);
console.log("PASS Di tích draft reconnect, per-choice CAS, log replay and countdown");

attemptsUsed = 0;
scope.cpObject = value => value || {};
scope.serverGrantInventoryItem = (_nk, items, item_id, quantity) => {
  const current = items.find(item => item.item_id === item_id);
  if (current) current.quantity += quantity;
  else items.push({item_id,quantity});
  return true;
};
scope.progressionApplyUser = (_nk, profile, exp) => { profile.exp = (profile.exp || 0) + exp; };
scope.progressionReconcileLevelUnlocks = () => {};
scope.progressionNextHeroExp = () => 1000;
scope.progressionMaxHeroLevel = () => 79;
scope.progressionHeroAttributes = () => ({hp:100});
const settlementLogs = [];
const finish = (result, player_hp_ratio, boss_hp_ratio) => JSON.parse(scope.finishRuins({userId:"player"},
  {info:line=>settlementLogs.push(JSON.parse(line))},runtime,
  JSON.stringify({run_id:admitted.run.run_id,result,player_hp_ratio,boss_hp_ratio})));
assert.equal(finish("win",0.9,0).code,"NOT_STARTED");
now += 5000;
assert.equal(finish("win",0.9,0).code,"TOO_EARLY");
scope.combatPouchCanonicalJson = JSON.stringify;
scope.COMBAT_POUCH_KINDS = ["shield"];
const checkpoint = (revision, state) => JSON.parse(scope.checkpointRuins({userId:"player"},
  {info:()=>{}},runtime,JSON.stringify({run_id:admitted.run.run_id,revision,state})));
const battleState = {
  elapsed:1, hero_hp:0.9, boss_hp:0.8, hero_position:[200,300], boss_position:[600,300],
  next_cast_at:3, cast_index:1, cast:null, skill_manager:{cooldowns:{sample:1}}
};
for (const early of [108,83,73,1]) {
  now -= early;
  assert.deepEqual(checkpoint(0,battleState),{success:false,code:"NOT_STARTED",retry_after_ms:early});
  assert(!view().checkpoint);
  now += early;
}
assert.equal(checkpoint(0,battleState).checkpoint.revision,1);
assert.equal(checkpoint(0,battleState).checkpoint.revision,1);
assert.equal(checkpoint(0,{...battleState,boss_hp:0.7}).code,"CHECKPOINT_CONFLICT");
assert.equal(checkpoint(1,{...battleState,boss_hp:0.9}).code,"INVALID_CHECKPOINT");
assert.equal(view().checkpoint.state.hero_hp,0.9);
const shieldState = {...battleState,item_effects:{shield:{item_id:"barrier",value:0.3,duration:10,remaining:7}},item_shield_ratio:0.2};
assert.equal(checkpoint(1,shieldState).code,"INVALID_CHECKPOINT");
row("player_combat_items","active",{run_id:admitted.run.run_id,mode:"ruins",valid:true,closed:false,
  items:{barrier:{effect:{kind:"shield",value:0.3,duration:10}}},events:[{item_id:"barrier"}]});
assert.equal(checkpoint(1,{...shieldState,item_shield_ratio:0.4}).code,"INVALID_CHECKPOINT");
assert.equal(checkpoint(1,shieldState).checkpoint.revision,2);
assert.equal(view().checkpoint.state.item_effects.shield.remaining,7);
now += 3000;
activeConfig = {arcs:[{...arc, duration_ms:6000}]};
assert.equal(request(5).arcs[0].is_open,false);
assert.equal(finish("win",0.9,0.01).code,"INVALID_RESULT");
conflict = true;
assert.equal(finish("win",0.9,0).code,"RUINS_RETRY");
assert.equal(settlementLogs.length,0);
assert.equal(balance(),2);
assert.equal(attemptsUsed,0);
conflict = false;
for (const outcome of ["loss","abandon"]) {
  const baseline=structuredClone(objects),count=storageCommits;
  const live=finish(outcome,0,0.5);
  assert.equal(live.success,true);
  assert.equal(live.result,outcome);
  assert.equal(live.rewards,null);
  assert.deepEqual(live.profile,objects.get("player_profiles/main").value);
  assert.deepEqual(live.inventory,baseline.get("player_inventory/items").value);
  assert.equal(balance(),2);
  assert.equal(attemptsUsed,0);
  const {profile,inventory,...receipt}=live;
  assert.deepEqual(finish(outcome,0,0.5),receipt);
  assert.equal(storageCommits,count+1);
  assert.equal(settlementLogs.length,1);
  objects.clear();
  for(const [key,value] of baseline) objects.set(key,value);
  settlementLogs.length=0;
}
console.log("PASS ruins loss and abandon: live snapshots, no debit, one commit and receipt-only replay");
const result = finish("win",0.9,0);
assert.equal(result.grade,"A");
assert.equal(result.best_grade,"A");
assert.deepEqual(result.rewards,{exp:450,gold:900,aperture_stone:1});
const {profile:liveProfile,inventory:liveInventory,...receiptResult} = result;
assert.deepEqual(liveProfile,objects.get("player_profiles/main").value);
assert.deepEqual(liveInventory,objects.get("player_inventory/items").value);
assert.deepEqual(finish("win",0.9,0),receiptResult);
const weeklyBounty = vm.runInNewContext("RUINS_WEEKLY_BOUNTY", scope);
const bounty = scope.eventOccurrence(weeklyBounty, now);
const bountyKey = "player_event_progress/weekly_ruins_clear_v1_" + bounty.occurrence_id;
assert.equal(objects.get(bountyKey).value.progress.ruins_clear_twice,1);
assert.equal(scope.eventOccurrence(weeklyBounty,bounty.ends_at_ms).starts_at_ms,bounty.ends_at_ms);
activeConfig = config;
assert.equal(finish("abandon").code,"RESULT_CONFLICT");
assert.equal(settlementLogs.length,1);
assert.equal(settlementLogs[0].event,"ruins.settlement.committed");
assert.equal(attemptsUsed,1);
assert.equal(balance(),1);
assert.equal(objects.get("player_profiles/main").value.resources.gold,900);
assert.equal(objects.get("player_heroes/states").value.heroes[0].exp,450);
assert.equal(view(),null);
console.log("PASS Di tích settlement rank, frozen rewards, atomic receipt and result log");

runtime.uuidv4 = () => "12345678-0000-0000-0000-000000000000";
const sweepLogs = [];
const sweep = (request_id, quantity, grade_id="low") => JSON.parse(scope.sweepRuins({userId:"player"},
  {warn:()=>{},info:line=>sweepLogs.push(JSON.parse(line))},runtime,
  JSON.stringify({arc_id:"bach_trach",stage_id:"bach_trach",grade_id,hero_id:"hero_1",request_id,quantity})));
assert.equal(sweep("sweep_request",1).code,"STAGE_S_REQUIRED");
objects.get("player_profiles/main").value.ruins_grades["bach_trach:bach_trach:low"] = "S";
assert.equal(sweep("sweep_request",1,"medium").code,"STAGE_S_REQUIRED");
attemptsUsed = 1;
assert.equal(sweep("sweep_request",2).code,"NO_RUINS_TICKET");
attemptsUsed = 9;
assert.equal(sweep("sweep_request",2).code,"RUINS_WEEKLY_LIMIT");
const swept = sweep("sweep_request",1);
assert.equal(swept.success,true);
assert.equal(swept.attempts_remaining,0);
assert.deepEqual(swept.rewards,{exp:500,gold:1000,aperture_stone:1});
assert.deepEqual(sweep("sweep_request",1),swept);
assert.equal(objects.get(bountyKey).value.progress.ruins_clear_twice,2);
assert.equal(sweep("sweep_request",2).code,"REQUEST_CONFLICT");
assert.equal(sweepLogs.length,1);
assert.equal(sweepLogs[0].event,"ruins.sweep.committed");
assert.equal(balance(),0);
console.log("PASS Di tích sweep grade isolation, shared quota, rewards, receipt and log");

scope.isConfigAdmin = ctx => ctx.userId === "operator";
scope.parseJsonb = value => typeof value === "string" ? JSON.parse(value) : value;
const adminLogs = [];
let adminRevision = "a".repeat(32);
let published = structuredClone(config);
const admin = {
  uuidv4: runtime.uuidv4,
  sqlQuery(sql,args) {
    if (sql.includes("SELECT 1 FROM game_items")) return [{valid:1}];
    if (sql.startsWith("SELECT payload")) return [{payload:published,revision:adminRevision}];
    if (sql.includes("admin_ruins_config_audit")) {
      if (args[0] !== adminRevision) return [];
      published = JSON.parse(args[1]);
      adminRevision = "b".repeat(32);
      return [{payload:published,revision:adminRevision}];
    }
    throw Error("unexpected SQL");
  },
};
const publish = (document, expected_revision = adminRevision) => JSON.parse(scope.rpcAdminRuinsPublish(
  {userId:"operator"},{info:entry=>adminLogs.push(JSON.parse(entry))},admin,
  JSON.stringify({config:document,expected_revision}),
));
assert.throws(() => scope.rpcAdminRuinsGet({userId:"player"},{},admin,"{}"));
const bad = structuredClone(config);
bad.arcs[0].stages[0].grades[1].exp = 1;
assert.equal(publish(bad).code,422);
const invalidWaves = structuredClone(config);
invalidWaves.arcs[0].stages[0].waves.push({id:"duplicate_boss",kind:"boss",entries:[]});
assert.equal(publish(invalidWaves).code,422);
const invalidCadence = structuredClone(config);
invalidCadence.arcs[0].stages[0].grades[0].cast_interval_ms = 2499;
assert.equal(publish(invalidCadence).code,422);
const draft = structuredClone(config);
draft.arcs[0].enabled = false;
draft.arcs[0].stages[0].grades[0].cast_interval_ms = 4200;
const document = publish(draft);
assert.equal(document.success,true);
assert.equal(document.data.config.arcs[0].stages[0].grades[0].cast_interval_ms,4200);
assert.equal(document.data.windows[0].enabled,false);
assert.equal(document.data.windows[0].next_open_at_ms,null);
assert.equal(publish(config,"a".repeat(32)).code,409);
assert.deepEqual(adminLogs.map(entry=>entry.event),["ruins.admin.published"]);
console.log("PASS Di tích dashboard authorization, validation, revision and audit event");
