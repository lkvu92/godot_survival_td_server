const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const clone=x=>JSON.parse(JSON.stringify(x));
let now=1000000,db={},serial=0,conflict=false;
class Clock extends Date {static now(){return now;}}
const c=vm.createContext({Date:Clock,parseJsonb:x=>typeof x==='string'?JSON.parse(x):x});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/inventory_rpc.js'),'utf8'),c);
const [prepare,settle,forfeit,ready]=vm.runInContext('[prepareCombatItems,settleCombatItems,forfeitCombatItems,combatPouchReady]',c);
const defs={heal:{attributes:{enabled:true,use_action:'use_consumable',effect:{context:'combat',kind:'heal',value:.3,cooldown:5,duration:0}},stackable:true,max_stack:999},
 revive:{attributes:{use_action:'use_consumable',effect:{context:'combat',kind:'revive',value:.5,cooldown:0,duration:3}},stackable:true,max_stack:999},
 material:{attributes:{}},outside:{attributes:{use_action:'use_consumable',effect:{context:'inventory',kind:'gold',value:100}}},disabled:{attributes:{enabled:false,use_action:'use_consumable',effect:{context:'combat',kind:'heal',value:.3,cooldown:5}}}};
const nk={storageRead:refs=>refs.map(r=>db[r.collection+':'+r.key]).filter(Boolean).map(clone),
 storageWrite:writes=>{if(conflict)throw Error('CAS conflict');for(const w of writes){const old=db[w.collection+':'+w.key];if(w.version!== (old?old.version:'*'))throw Error('CAS conflict');}for(const w of writes)db[w.collection+':'+w.key]={...clone(w),version:String(++serial)};},
 sqlQuery:(_sql,args)=>defs[args[0]]?[clone(defs[args[0]])]:[]};
const put=(collection,key,value)=>db[collection+':'+key]={collection,key,userId:'u',value:clone(value),version:String(++serial)};
const call=(fn,req)=>JSON.parse(fn({userId:'u'},{},nk,JSON.stringify(req)));
const pouch=()=>db['player_combat_items:active'].value;
const qty=id=>(db['player_inventory:items'].value.items.filter(i=>i.item_id===id).reduce((a,i)=>a+i.quantity,0));
function reset(mode='campaign'){db={};now=1000000;conflict=false;put('player_inventory','items',{items:[{item_id:'heal',quantity:3},{item_id:'heal',quantity:2},{item_id:'revive',quantity:1},{item_id:'material',quantity:8},{item_id:'outside',quantity:2},{item_id:'disabled',quantity:4}]});put('player_stage_runs','active',{run_id:'r',status:'active',expires_at_ms:now+3600000});put('player_profiles','main',{breakthrough:{encounter_id:'r',in_tribulation:true,started_at:now}});const prepared=call(prepare,{run_id:'r',mode});assert(prepared.success,JSON.stringify(prepared));assert.equal(qty('heal'),0);assert.deepEqual(Object.keys(pouch().items).sort(),['heal','revive']);assert.equal(pouch().items.heal.initial,5);assert.equal(qty('material'),8);assert.equal(qty('outside'),2);assert.equal(qty('disabled'),4);}
function report(events=[],current={heal:5,revive:1},close=false,mode='campaign'){return {run_id:'r',mode,events,current,close};}
reset();assert(!ready(nk,'u','r'));assert(call(prepare,{run_id:'r',mode:'campaign'}).success);assert.equal(qty('heal'),0,'prepare replay cannot debit again');
const one=[{seq:1,item_id:'heal',t_ms:0}];
assert(call(settle,report(one,{heal:4,revive:1})).success);assert.equal(qty('heal'),0,'checkpoint holds escrow');
now+=5000;const two=one.concat({seq:2,item_id:'heal',t_ms:5000});
assert(call(settle,report(two,{heal:3,revive:1},true)).success);assert.equal(qty('heal'),3);assert(ready(nk,'u','r'));assert(call(settle,report(two,{heal:3,revive:1},true)).duplicate);assert.equal(qty('heal'),3,'final replay cannot refund twice');assert(!call(settle,report(two,{heal:4,revive:1},true)).success);
for(const modify of [r=>r.current.heal=-1,r=>r.current.heal=6,r=>r.current.heal=4,r=>r.current.heal=1.5,r=>r.current.heal='5',r=>delete r.current.revive,r=>r.current.material=8,r=>r.events=[{seq:2,item_id:'heal',t_ms:0}],r=>r.events=[{seq:1,item_id:'outside',t_ms:0}],r=>r.events=[{seq:1,item_id:'heal',t_ms:-1}],r=>{r.events=[{seq:1,item_id:'heal',t_ms:0},{seq:2,item_id:'heal',t_ms:4999}];r.current.heal=3;}]){reset();const r=report();modify(r);assert(!call(settle,r).success);assert.equal(qty('heal'),0);assert.equal(pouch().valid,false);assert(!call(settle,report([], {heal:5,revive:1},true)).success,'invalid result cannot be repaired for rewards');assert(!ready(nk,'u','r'));}
reset();assert(call(settle,report(one,{heal:4,revive:1})).success);const altered=[{seq:1,item_id:'heal',t_ms:1}];assert(!call(settle,report(altered,{heal:4,revive:1})).success);
reset();conflict=true;const before=clone(db);assert(!call(settle,report(one,{heal:4,revive:1},true)).success);assert.deepEqual(db,before,'CAS failure must leave inventory/pouch/run atomic');conflict=false;assert(call(settle,report(one,{heal:4,revive:1},true)).success);
reset('tribulation');const revive=[{seq:1,item_id:'revive',t_ms:0}];assert(call(settle,report(revive,{heal:5,revive:0},true,'tribulation')).success);assert.equal(db['player_profiles:main'].value.breakthrough.item_revives,1);
reset();db['player_stage_runs:active'].value.item_revives=1;assert(!call(settle,report(revive,{heal:5,revive:0})).success,'ad and inventory share revive limit');
reset();db['player_stage_runs:active'].value.status='abandoned';assert(call(settle,report(one,{heal:4,revive:1},true)).success,'restart journal can reconcile an abandoned run');assert.equal(qty('heal'),4);
reset();assert(call(forfeit,{}).success);assert.equal(qty('heal'),0);assert(!ready(nk,'u','r'),'lost journal cannot get rewards or refund');assert(call(forfeit,{}).success);
reset();const wrong=report();wrong.run_id='other';assert(!call(settle,wrong).success);assert(pouch().valid,'wrong run cannot corrupt a different pouch');
console.log('PASS combat pouch: filtered canonical IDs, multi-stack reservation, instant-use journal, exact balances, negatives/types/keys/sequence/cooldowns/prefix/revive, CAS, restart, forfeit, replay');

vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/progression_rpc.js'),'utf8'),c);
const award=vm.runInContext('awardStageProgression',c);
reset();put('player_heroes','states',{heroes:[]});Object.assign(db['player_stage_runs:active'].value,{combat_items_protocol:1,stage_id:'stage',difficulty_id:'normal'});
const rejected=call(award,{run_id:'r',stage_id:'stage',difficulty_id:'normal',hero_id:'hero',won:false,killed_enemies:0,base_exp:0});
assert.equal(rejected.code,'ITEM_RESULT_REJECTED','progression must reject before any reward work while pouch is unsealed');
assert.equal(qty('heal'),0);
console.log('PASS progression gate: unverified item balance cannot reach reward settlement');
