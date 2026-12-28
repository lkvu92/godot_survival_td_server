const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const clone=x=>JSON.parse(JSON.stringify(x));
const pgJsonb=v=>{if(Array.isArray(v))return v.map(pgJsonb);if(v!==null&&typeof v==='object'){const out={};for(const k of Object.keys(v).sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0)))out[k]=pgJsonb(v[k]);return out;}return v;};
let now=1000000,db={},serial=0,conflict=false;
class Clock extends Date {static now(){return now;}}
const c=vm.createContext({Date:Clock,parseJsonb:x=>typeof x==='string'?JSON.parse(x):x});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/inventory_rpc.js'),'utf8'),c);
const [prepare,settle,forfeit,ready]=vm.runInContext('[prepareCombatItems,settleCombatItems,forfeitCombatItems,combatPouchReady]',c);
const defs={heal:{attributes:{enabled:true,use_action:'use_consumable',effect:{context:'combat',kind:'heal',value:.3,cooldown:5,duration:0}},stackable:true,max_stack:999},
 revive:{attributes:{use_action:'use_consumable',effect:{context:'combat',kind:'revive',value:.5,cooldown:0,duration:3}},stackable:true,max_stack:999},
 material:{attributes:{}},outside:{attributes:{use_action:'use_consumable',effect:{context:'inventory',kind:'gold',value:100}}},disabled:{attributes:{enabled:false,use_action:'use_consumable',effect:{context:'combat',kind:'heal',value:.3,cooldown:5}}}};
const nk={storageRead:refs=>refs.map(r=>db[r.collection+':'+r.key]).filter(Boolean).map(clone),
 storageWrite:writes=>{if(conflict)throw Error('CAS conflict');for(const w of writes){const old=db[w.collection+':'+w.key];if(w.version!== (old?old.version:'*'))throw Error('CAS conflict');}for(const w of writes)db[w.collection+':'+w.key]={...clone(w),value:pgJsonb(clone(w.value)),version:String(++serial)};},
 sqlQuery:(_sql,args)=>defs[args[0]]?[clone(defs[args[0]])]:[]};
const warnings=[], logger={warn:(fmt,...args)=>{let i=0;warnings.push(String(fmt).replace(/%s/g,()=>String(args[i++]??'')));}};
const put=(collection,key,value)=>db[collection+':'+key]={collection,key,userId:'u',value:pgJsonb(clone(value)),version:String(++serial)};
const call=(fn,req)=>JSON.parse(fn({userId:'u'},logger,nk,JSON.stringify(req)));
const pouch=()=>db['player_combat_items:active'].value;
const qty=id=>(db['player_inventory:items'].value.items.filter(i=>i.item_id===id).reduce((a,i)=>a+i.quantity,0));
function reset(mode='campaign'){db={};now=1000000;conflict=false;put('player_inventory','items',{items:[{item_id:'heal',quantity:3},{item_id:'heal',quantity:2},{item_id:'revive',quantity:1},{item_id:'material',quantity:8},{item_id:'outside',quantity:2},{item_id:'disabled',quantity:4}]});put('player_stage_runs','active',{run_id:'r',status:'active',expires_at_ms:now+3600000});put('player_profiles','main',{breakthrough:{encounter_id:'r',in_tribulation:true,started_at:now}});const prepared=call(prepare,{run_id:'r',mode});assert(prepared.success,JSON.stringify(prepared));assert.equal(qty('heal'),5);assert.deepEqual(Object.keys(pouch().items).sort(),['heal','revive']);assert.equal(pouch().items.heal.initial,5);assert.equal(qty('material'),8);assert.equal(qty('outside'),2);assert.equal(qty('disabled'),4);}
function report(events=[],current={heal:5,revive:1},close=false,mode='campaign'){return {run_id:'r',mode,events,current,close};}
reset();assert(!ready(nk,'u','r'));assert(call(prepare,{run_id:'r',mode:'campaign'}).success);assert.equal(qty('heal'),5,'prepare replay cannot debit again');
const one=[{seq:1,item_id:'heal',t_ms:0}];
assert(call(settle,report(one,{heal:4,revive:1})).success);assert.equal(qty('heal'),4,'charge once at checkpoint');
now+=5000;const two=one.concat({seq:2,item_id:'heal',t_ms:5000});
assert(call(settle,report(two,{heal:3,revive:1},true)).success);assert.equal(qty('heal'),3);assert(ready(nk,'u','r'));assert(call(settle,report(two,{heal:3,revive:1},true)).duplicate);assert.equal(qty('heal'),3,'final replay cannot refund twice');assert(!call(settle,report(two,{heal:4,revive:1},true)).success);
for(const modify of [r=>r.current.heal=-1,r=>r.current.heal=6,r=>r.current.heal=4,r=>r.current.heal=1.5,r=>r.current.heal='5',r=>delete r.current.revive,r=>r.current.material=8,r=>r.events=[{seq:2,item_id:'heal',t_ms:0}],r=>r.events=[{seq:1,item_id:'outside',t_ms:0}],r=>r.events=[{seq:1,item_id:'heal',t_ms:-1}],r=>{r.events=[{seq:1,item_id:'heal',t_ms:0},{seq:2,item_id:'heal',t_ms:4999}];r.current.heal=3;}]){reset();const r=report();modify(r);assert(!call(settle,r).success);assert.equal(qty('heal'),5);assert.equal(pouch().valid,false);assert(!call(settle,report([], {heal:5,revive:1},true)).success,'invalid result cannot be repaired for rewards');assert(!ready(nk,'u','r'));}
reset();assert(call(settle,report(one,{heal:4,revive:1})).success);const altered=[{seq:1,item_id:'heal',t_ms:1}];assert(!call(settle,report(altered,{heal:4,revive:1})).success);
reset();conflict=true;const before=clone(db);assert(!call(settle,report(one,{heal:4,revive:1},true)).success);assert.deepEqual(db,before,'CAS failure must leave inventory/pouch/run atomic');conflict=false;assert(call(settle,report(one,{heal:4,revive:1},true)).success);
reset('tribulation');const revive=[{seq:1,item_id:'revive',t_ms:0}];assert(call(settle,report(revive,{heal:5,revive:0},true,'tribulation')).success);assert.equal(db['player_profiles:main'].value.breakthrough.item_revives,1);
reset();db['player_stage_runs:active'].value.item_revives=1;assert(!call(settle,report(revive,{heal:5,revive:0})).success,'ad and inventory share revive limit');
reset();db['player_stage_runs:active'].value.status='abandoned';assert(call(settle,report(one,{heal:4,revive:1},true)).success,'restart journal can reconcile an abandoned run');assert.equal(qty('heal'),4);
reset();assert(call(forfeit,{}).success);assert.equal(qty('heal'),5);assert(!ready(nk,'u','r'),'lost journal cannot get rewards or refund');assert(call(forfeit,{}).success);
reset();const wrong=report();wrong.run_id='other';assert(!call(settle,wrong).success);assert(pouch().valid,'wrong run cannot corrupt a different pouch');

// Fresh login marks interrupted tribulation failed before disk-journal replay.
// A ledger-backed pouch must return a terminal code before ledger/refund work,
// allowing exact-run forfeiture and a later encounter without minting items.
for(const invalidate of [
 run=>run.in_tribulation=false,
 run=>run.started_at=now-3600000,
 run=>run.started_at='invalid',
 run=>run.started_at=0,
 run=>run.encounter_id='newer-encounter'
]) {
 reset('tribulation');pouch().ledger_backed=true;
 invalidate(db['player_profiles:main'].value.breakthrough);
 const before=clone(db);
 const terminal=call(settle,report(one,{heal:4,revive:1},true,'tribulation'));
 assert.equal(terminal.success,false);assert.equal(terminal.code,'ITEM_RUN_INVALID');
 assert.deepEqual(db,before,'terminal recovery cannot mutate profile/pouch/inventory or refund escrow');
 assert.equal(qty('heal'),5);
 assert(!call(forfeit,{run_id:'other'}).success,'stale recovery cannot close a different pouch');
 assert.deepEqual(db,before);
 assert(call(forfeit,{run_id:'r'}).success);
 assert(pouch().closed && !pouch().valid);
 assert.equal(qty('heal'),5,'terminal forfeiture grants no refunds');
 Object.assign(db['player_profiles:main'].value.breakthrough,{encounter_id:'next',in_tribulation:true,started_at:now});
 assert(call(prepare,{run_id:'next',mode:'tribulation'}).success,'closed old pouch does not block new encounter');
 assert.equal(pouch().run_id,'next');assert.equal(qty('heal'),5);
}
reset('tribulation');
assert(call(settle,report(one,{heal:4,revive:1},true,'tribulation')).success);
db['player_profiles:main'].value.breakthrough.in_tribulation=false;
assert(call(settle,report(one,{heal:4,revive:1},true,'tribulation')).duplicate,'closed valid receipt remains replayable after encounter ends');
assert.equal(qty('heal'),4,'closed receipt replay refunds only once');
console.log('PASS C283 terminal tribulation pouch recovery: inactive/expired/invalid/changed encounters, zero refunds, exact-run forfeiture, new start and closed receipt replay');

for(const invalidate of [
 run=>run.status='abandoned',run=>run.status='settled',
 run=>run.expires_at_ms=now,run=>run.expires_at_ms=now-1,
 run=>run.expires_at_ms='invalid',run=>run.expires_at_ms=String(now+3600000),run=>delete run.expires_at_ms,
 run=>run.run_id='newer-run',()=>delete db['player_stage_runs:active']
]) {
 reset();pouch().ledger_backed=true;
 invalidate(db['player_stage_runs:active'].value);
 const before=clone(db);
 const terminal=call(settle,report(one,{heal:4,revive:1},true));
 assert.equal(terminal.code,'ITEM_RUN_INVALID');assert.equal(terminal.success,false);
 assert.deepEqual(db,before,'ended ledger campaign cannot mutate or refund');
 assert(!call(forfeit,{run_id:'newer-run'}).success);
 assert.deepEqual(db,before,'wrong identity cannot close old pouch');
 assert(call(forfeit,{run_id:'r'}).success);
 assert(pouch().closed&&!pouch().valid);assert.equal(qty('heal'),5);
 const closedSnapshot=clone(db);
 assert(call(forfeit,{run_id:'superseded-run'}).success);
 assert.deepEqual(db,closedSnapshot,'obsolete journal cleanup cannot alter inventory or closed pouch');
 put('player_stage_runs','active',{run_id:'next',status:'active',expires_at_ms:now+3600000});
 assert(call(prepare,{run_id:'next',mode:'campaign'}).success);
 assert.equal(pouch().run_id,'next');
 assert(!call(forfeit,{run_id:'r'}).success,'old journal cannot forfeit new pouch');
 assert.equal(pouch().closed,false);
}
console.log('PASS C283 legacy campaign ledger terminal guard: abandoned/settled/expired/missing/replaced, no refund, exact-run forfeiture and next prepare');

reset();
const godotOne=[{item_id:'heal',seq:1,t_ms:0}];
assert(call(settle,{run_id:'r',mode:'campaign',close:false,current:{heal:4,revive:1},events:godotOne}).success,'checkpoint with Godot key order must succeed');
assert.equal(JSON.stringify(pouch().events[0]),'{"seq":1,"t_ms":0,"item_id":"heal"}','Postgres JSONB reorders event keys by length then alpha');
now+=5000;
const godotTwo=[{item_id:'heal',seq:1,t_ms:0},{item_id:'heal',seq:2,t_ms:5000}];
assert(call(settle,{run_id:'r',mode:'campaign',close:true,current:{heal:3,revive:1},events:godotTwo}).success,'checkpoint with JSONB-reordered keys must close cleanly');
assert.equal(qty('heal'),3);

const reorderedRetry=call(settle,{run_id:'r',mode:'campaign',close:true,current:{revive:1,heal:3},events:[{t_ms:0,seq:1,item_id:'heal'},{t_ms:5000,item_id:'heal',seq:2}]});
assert(reorderedRetry.success && reorderedRetry.duplicate,'canonical final_report retry with reordered keys must succeed as duplicate');
assert.equal(qty('heal'),3);
pouch().final_report=JSON.stringify({current:{heal:3,revive:1},events:godotTwo});
assert(call(settle,{run_id:'r',mode:'campaign',close:true,current:{revive:1,heal:3},events:godotTwo}).duplicate,'legacy non-canonical final_report string remains compatible');
const conflictRetry=call(settle,{run_id:'r',mode:'campaign',close:true,current:{heal:4,revive:1},events:godotTwo});
assert(!conflictRetry.success && conflictRetry.code==='ITEM_FINAL_CONFLICT');

reset();
assert(call(settle,report(one,{heal:4,revive:1},false)).success);
// Recreate the v1 persisted escrow after its first acknowledged event.
db['player_combat_items:active'].value.version=1;
db['player_inventory:items'].value.items=db['player_inventory:items'].value.items.filter(i=>!['heal','revive'].includes(i.item_id));
const savedHealDef=defs.heal;
delete defs.heal;
warnings.length=0;
const refundFail=call(settle,report(one,{heal:4,revive:1},true));
defs.heal=savedHealDef;
assert.equal(refundFail.success,false);
assert.equal(refundFail.code,'POUCH_REFUND_FAILED');
assert.equal(pouch().valid,true,'server refund failure must not invalidate pouch');
assert.equal(pouch().closed,false,'server refund failure must keep pouch open for retry');
assert.deepEqual(warnings, [], 'handler must leave failure logging to the redacted RPC guard');
assert(call(settle,report(one,{heal:4,revive:1},true)).success,'retry after transient refund failure must succeed');
assert.equal(qty('heal'),4);

reset();
now+=10000;
assert(call(settle,report([{item_id:'heal',seq:1,t_ms:32000}],{heal:4,revive:1},true)).success,'3x + 2s jitter within 3.05x + 15000ms slack must succeed');
assert.equal(qty('heal'),4);

reset();
now+=10000;
warnings.length=0;
const timeCheat=call(settle,report([{item_id:'heal',seq:1,t_ms:60000}],{heal:4,revive:1},true));
assert.equal(timeCheat.success,false);
assert.equal(timeCheat.code,'ITEM_TIME_INVALID');
assert.equal(pouch().valid,false,'accelerated cheat journal must invalidate pouch');
assert.deepEqual(warnings, [], 'handler must leave failure logging to the redacted RPC guard');

reset();
now+=5000;
warnings.length=0;
const cdFail=call(settle,report([{seq:1,item_id:'heal',t_ms:0},{seq:2,item_id:'heal',t_ms:4999}],{heal:3,revive:1},true));
assert.equal(cdFail.success,false);
assert.equal(cdFail.code,'ITEM_COOLDOWN');
assert.deepEqual(warnings, [], 'handler must leave failure logging to the redacted RPC guard');

console.log('PASS combat pouch: filtered canonical IDs, multi-stack snapshot, instant-use journal, exact balances, negatives/types/keys/sequence/cooldowns/prefix/revive, CAS, restart, forfeit, replay, JSONB key order, non-invalidating refund failure, 3x drift slack, redacted failure boundary');

vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/progression_rpc.js'),'utf8'),c);
const award=vm.runInContext('awardStageProgression',c);
reset();put('player_heroes','states',{heroes:[]});Object.assign(db['player_stage_runs:active'].value,{combat_items_protocol:1,stage_id:'stage',difficulty_id:'normal'});
const rejected=call(award,{run_id:'r',stage_id:'stage',difficulty_id:'normal',hero_id:'hero',won:false,killed_enemies:0,base_exp:0});
assert.equal(rejected.code,'ITEM_RESULT_REJECTED','progression must reject before any reward work while pouch is unsealed');
assert.equal(qty('heal'),5);
console.log('PASS progression gate: unverified item balance cannot reach reward settlement');

// Lost response, concurrent grants, crash after checkpoint, repeated abandon.
reset();
assert.equal(pouch().version,2);
const checkpoint=report(one,{heal:4,revive:1});
assert(call(settle,checkpoint).success);
const acknowledged=clone(db);
assert(call(settle,checkpoint).success);
assert.deepEqual(db,acknowledged);
db['player_inventory:items'].value.items.push({item_id:'heal',quantity:20});
assert(call(forfeit,{run_id:'r'}).success);
assert(call(forfeit,{run_id:'r'}).success);
assert.equal(qty('heal'),24);
assert(!ready(nk,'u','r'));
reset();
db['player_inventory:items'].value.items=[];
assert.equal(call(settle,checkpoint).code,'ITEM_INVENTORY_CHANGED');
assert(!ready(nk,'u','r'));
reset();
db['player_combat_items:active'].value.version=1;
db['player_inventory:items'].value.items=[];
assert(call(forfeit,{run_id:'r'}).success);
assert(call(forfeit,{run_id:'r'}).success);
assert.equal(qty('heal'),5);
assert.equal(qty('revive'),1);
console.log('PASS v2 replay, concurrent grants, depleted stock, crash and v1 recovery');
