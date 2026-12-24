'use strict';
// C283 composed handler regression. Storage/SQL are test doubles; login,
// campaign start and all pouch operations execute the compiled production code.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const clone=x=>JSON.parse(JSON.stringify(x));
const policy=require('./fixtures/stamina_policy.cjs');
const c=vm.createContext({});
for(const module of ['server_admin','combat_power','progression_rpc','resource_rpc','player_rpc','sweep_rpc','config_rpc','inventory_rpc'])
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build',module+'.js'),'utf8'),c);
const fn=name=>vm.runInContext(name,c);
c.getRemoteConfigValue=(_nk,_section,key,fallback)=>key==='stage_sweep'?clone(fn('SWEEP_DEFAULTS')):fallback;
c.ensurePlayerName=()=>false;c.buildMonetizationResponse=()=>({});c.monetizationMode=()=>'production';
c.characterContext=()=>null;c.parseJsonb=x=>typeof x==='string'?JSON.parse(x):x;
c.eventRecord=()=>{};c.progressionReconcileLevelUnlocks=()=>{};
vm.runInContext('canonicalHeroStates=(_nk,source)=>source.heroes||[]; cultivationEnsurePreview=()=>false;',c);
let db,revision=0,starts=0,ledgerCalls=0,ledgerFailure=false;
const key=r=>r.collection+':'+r.key;
const row=(collection,name,value)=>db[collection+':'+name]={collection,key:name,userId:'u',value:clone(value),version:String(++revision)};
const run=()=>db['player_stage_runs:active'].value;
const profile=()=>db['player_profiles:main'].value;
const pouch=()=>db['player_combat_items:active']?.value;
const quantity=()=>db['player_inventory:items'].value.items.filter(x=>x.item_id==='heal').reduce((n,x)=>n+x.quantity,0);
const logger={warn(){},info(){},error(){},debug(){}};
const nk={
 storageRead(refs){return refs.flatMap(ref=>db[key(ref)]?[clone(db[key(ref)])]:[]);},
 storageWrite(writes){
  for(const w of writes){const expected=db[key(w)]?.version??'*';assert.equal(w.version,expected,'CAS '+key(w));}
  for(const w of writes)row(w.collection,w.key,w.value);
  return writes.map(w=>({collection:w.collection,key:w.key,version:db[key(w)].version}));
 },
 sqlQuery(sql,args=[]){
  if(sql.includes('log_economy.commit_profile_operation')){
   ledgerCalls++;if(ledgerFailure)throw Error('PROFILE_VERSION_CONFLICT');
   const command=JSON.parse(args[3]);
   assert(['campaign','ruins'].includes(command.mode));
   // Preserve the real SQL invariant responsible for the reported deadlock.
   if(command.phase!=='forfeit'&&(run().run_id!==command.run_id||run().status!=='active'||run().expires_at_ms<=Date.now()))throw Error('RUN_MISMATCH');
   const extras=JSON.parse(args[7]);
   const writes=[{collection:'player_profiles',key:'main',version:args[4],value:JSON.parse(args[5])},
    ...extras.map(w=>({collection:w.collection,key:w.key,version:w.expected_version,value:w.value}))];
   nk.storageWrite(writes);return [{result:JSON.parse(args[6])}];
  }
  if(sql.includes('FROM game_items'))return args[0]==='heal'?[{attributes:{enabled:true,use_action:'use_consumable',effect:{context:'combat',kind:'heal',value:.3,cooldown:5,duration:0}}}]:[];
  if(sql.includes('remote_config_releases'))return [policy()];
  if(sql.includes("key='progression'"))return [{value:JSON.parse(fs.readFileSync(path.join(__dirname,'../data/progression.json'),'utf8'))}];
  if(sql.includes('AS now'))return [{now:Math.floor(Date.now()/1000)}];
  if(sql.includes('FROM game_arcs ORDER BY sort_order'))return [{id:'arc_flame_frontier',level_min:1,sort_order:1}];
  if(sql.includes('SELECT arc_id, stage_rules FROM game_stages'))return [{arc_id:'arc_flame_frontier',stage_rules:{}}];
  if(sql.includes('FROM game_stages s JOIN game_stage_levels l'))return [{stage_id:'stage_flame_frontier',arc_id:'arc_flame_frontier',level_id:'normal'}];
  if(sql.includes('FROM game_stages WHERE id'))return [{id:'stage_flame_frontier',arc_id:'arc_flame_frontier',sort_order:1}];
  if(sql.includes('stamina_cost'))return [{stamina_cost:5}];
  return [];
 }
};
c.talismanCreateStageRun=(_nk,_uid,stage,difficulty)=>({run:{run_id:'campaign-'+(++starts),stage_id:stage,difficulty_id:difficulty,status:'active',expires_at_ms:Date.now()+7200000},version:db['player_stage_runs:active']?.version??'*'});
const call=(name,payload={},ledger=false)=>JSON.parse(fn(name)({userId:'u',env:ledger?{LOG_COMBAT_POUCH_LEDGER_ENABLED:'true',LOG_ECONOMY_ENABLED:'true'}:{}},logger,nk,JSON.stringify(payload)));
const start=()=>call('startStage',{combat_items_protocol:1,stage_id:'stage_flame_frontier',level_id:'normal',request_id:'start-'+(starts+1)});
const prepare=id=>call('prepareCombatItems',{run_id:id,mode:'campaign'},true);
const report=(id,close=true)=>({run_id:id,mode:'campaign',close,current:{heal:4},events:[{seq:1,item_id:'heal',t_ms:0}]});
function reset(){
 db={};starts=0;ledgerCalls=0;ledgerFailure=false;
 row('player_profiles','main',{level:9,exp:10000,stamina:30,last_stamina_update:Math.floor(Date.now()/1000),
  talent_tier:'ha_pham',talent_score:25,main_element:'fire',element_affinities:{},affinity_flags:[],resources:{gold:100},
  breakthrough:{in_tribulation:false,encounter_id:'',attempts_left:3,failures:0},unlocked_arcs:['arc_flame_frontier'],unlocked_stages:[{stage_id:'stage_flame_frontier'}]});
 row('player_heroes','states',{heroes:[]});row('player_inventory','items',{items:[{item_id:'heal',quantity:5}]});row('player_settings','prefs',{volume:1});
}
reset();
const first=start();assert.equal(first.success,true,JSON.stringify(first));assert.equal(profile().stamina,25);
assert.equal(prepare(first.run_id).success,true);assert.equal(pouch().ledger_backed,true);assert.equal(quantity(),5);
// App is killed now: no close/finish handler is called, only the journal survives.
const journal=report(first.run_id);
const login=call('loadPlayerProfile',{fresh_login:true});assert(login.profile);assert.equal(run().status,'abandoned');
assert.equal(profile().activity,undefined);assert.equal(profile().stamina,25);assert.equal(pouch().closed,false);
assert.equal(start().code,'POUCH_RECOVERY_REQUIRED');assert.equal(profile().stamina,25,'blocked retry must not charge');
const snapshot=clone(db),callsBefore=ledgerCalls;
const recovered=call('settleCombatItems',journal,true);
assert.equal(recovered.code,'ITEM_RUN_INVALID',JSON.stringify(recovered));assert.deepEqual(db,snapshot,'terminal journal must not write/refund');
assert.equal(ledgerCalls,callsBefore,'inactive run rejected before SQL ledger commit');
assert.equal(call('forfeitCombatItems',{run_id:first.run_id}).success,true);assert.equal(pouch().closed,true);assert.equal(pouch().valid,false);
assert.equal(quantity(),5,'v2 forfeit preserves unused inventory');assert.equal(profile().exp,10000);assert.equal(profile().resources.gold,100);
const next=start();assert.equal(next.success,true,JSON.stringify(next));assert.notEqual(next.run_id,first.run_id);assert.equal(profile().stamina,20);
assert.equal(prepare(next.run_id).success,true);assert.equal(pouch().run_id,next.run_id);assert.equal(pouch().closed,false);
const newSnapshot=clone(db);
assert.equal(call('forfeitCombatItems',{run_id:first.run_id}).success,false);assert.deepEqual(db,newSnapshot,'old journal cannot close the new pouch');
assert.equal(call('settleCombatItems',journal,true).code,'POUCH_IDENTITY_MISMATCH');assert.deepEqual(db,newSnapshot);
// Regression: a live ledger-backed run still settles and duplicate close refunds once.
reset();const active=start();assert(active.success);assert(prepare(active.run_id).success);
const final=report(active.run_id);assert.equal(call('settleCombatItems',final,true).success,true);assert.equal(quantity(),4);
assert.equal(call('settleCombatItems',final,true).duplicate,true);assert.equal(quantity(),4);
// A transient ledger CAS failure leaves the escrow and journal replayable.
reset();const retry=start();assert(retry.success);assert(prepare(retry.run_id).success);
ledgerFailure=true;const pending=clone(db);const failed=call('settleCombatItems',report(retry.run_id),true);assert.equal(failed.success,false);assert.deepEqual(db,pending);
ledgerFailure=false;assert.equal(call('settleCombatItems',report(retry.run_id),true).success,true);assert.equal(quantity(),4);
console.log('PASS C283 composed legacy campaign ledger lifecycle: actual start -> reserve -> abrupt exit -> fresh login -> terminal journal -> exact-run forfeiture -> actual next start/prepare; no refunds/rewards, stale identity protection, live/duplicate settlement and transient retry');

// Ruins uses the same ledger guard, including after login abandonment.
for (const endRun of [r=>r.status='abandoned', r=>r.status='settled',
 r=>r.expires_at_ms=Date.now()-1, r=>r.run_id='newer-run']) {
 reset();
 row('player_stage_runs','active',{run_id:'ruins-1',mode:'ruins',phase:'countdown',status:'active',expires_at_ms:Date.now()+60000});
 assert(call('prepareCombatItems',{run_id:'ruins-1',mode:'ruins'},true).success);
 const journal={...report('ruins-1'),mode:'ruins'};
 endRun(run());
 const before=clone(db), priorCalls=ledgerCalls;
 assert.equal(call('settleCombatItems',journal,true).code,'ITEM_RUN_INVALID');
 assert.deepEqual(db,before);assert.equal(ledgerCalls,priorCalls);
 assert.equal(call('forfeitCombatItems',{run_id:'newer-run'}).success,false);
 assert.equal(call('forfeitCombatItems',{run_id:'ruins-1'}).success,true);
 assert.equal(call('forfeitCombatItems',{run_id:'ruins-1'}).success,true);
 assert.equal(quantity(),5);assert(pouch().closed&&!pouch().valid);
 row('player_stage_runs','active',{run_id:'ruins-2',mode:'ruins',phase:'countdown',status:'active',expires_at_ms:Date.now()+60000});
 assert(call('prepareCombatItems',{run_id:'ruins-2',mode:'ruins'},true).success);
 assert.equal(call('forfeitCombatItems',{run_id:'ruins-1'}).success,false);
 const final={...report('ruins-2'),mode:'ruins'};
 assert(call('settleCombatItems',final,true).success);assert.equal(quantity(),4);
 run().status='settled';
 assert(call('settleCombatItems',final,true).duplicate);assert.equal(quantity(),4);
}
console.log('PASS ruins ledger recovery: ended runs, exact-run forfeit, next run, live settlement and duplicate receipt');
