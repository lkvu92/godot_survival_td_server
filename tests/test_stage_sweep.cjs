// C144 acceptance exercises compiled production functions with atomic versioned Storage.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const clone=x=>JSON.parse(JSON.stringify(x));let now=1800000000000,db,revision=0,crash='',race=null,sequence=0;
const notifications=[];
class Clock extends Date{static now(){return now;}}
const c=vm.createContext({Date:Clock});
for(const file of ['server_admin','progression_rpc','resource_rpc', 'inventory_rpc', 'character_repository','sweep_rpc'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build',file+'.js'),'utf8'),c);
const fn=n=>vm.runInContext(n,c),config=clone(fn('SWEEP_DEFAULTS'));
c.parseJsonObject=v=>typeof v==='string'?JSON.parse(v):v||{};c.parseJsonb=c.parseJsonObject;
c.getActiveRemoteConfig=()=>({config:{system:{stamina_max:30,stamina_storage_max:200,stamina_purchase_amount:15,stamina_regen_interval_sec:300,stamina_regen_amount:1,stamina_ad_reward:15,stamina_purchase_prices:[30,40,50,60,70]}}});
c.getRemoteConfigValue=(_nk,section,key)=>key==='stage_sweep'?clone(config):key==='tower_sweep'?clone(fn('TOWER_SWEEP_DEFAULTS')):c.getActiveRemoteConfig().config[section][key];
vm.runInContext(`progressionMigrate=()=>{};cultivationEnsureProfile=()=>{};cultivationEnsurePreview=()=>{};progressionReconcileLevelUnlocks=()=>{};progressionReconcileCampaignUnlocks=()=>{};progressionArcModeAllowed=()=>true;progressionMaxStageBaseExp=()=>100;progressionHeroAttributes=()=>({});progressionNextHeroExp=()=>100000;progressionNextUserExp=()=>100000;progressionApplyUser=(_nk,p,exp)=>{p.exp=(p.exp||0)+exp;return {};};eventRecord=()=>{};`,c);
c.serverGrantInventoryItem=(_nk,items,id,quantity)=>{const item=items.find(r=>r.item_id===id);if(item)item.quantity+=quantity;else items.push({item_id:id,quantity});return true;};
const id=r=>r.collection+':'+r.key;
function row(collection,key,value){db[collection+':'+key]={collection,key,userId:'u',value:clone(value),version:String(++revision)};}
const nk={
 uuidv4:()=>`session-${++sequence}`,
 storageRead(reads){return reads.flatMap(r=>db[id(r)]?[clone(db[id(r)])]:[]);},
 storageWrite(writes){
  if(race){const hook=race;race=null;hook();}
  if(crash==='before'){crash='';throw Error('worker crash before commit');}
  // Validate all before mutating any; same transaction semantics as Nakama Storage.
  for(const w of writes){const old=db[id(w)];if(w.version==='*'?!!old:!old||old.version!==w.version)throw Error('Storage write rejected - version check failed.');}
  for(const w of writes)row(w.collection,w.key,w.value);
  if(crash==='after'){crash='';throw Error('worker crash after commit');}
  return writes.map(w=>({collection:w.collection,key:w.key,userId:'u',version:db[id(w)].version}));
 },
 notificationSend(_user,_subject,content){notifications.push({...clone(content),committedVersion:profile().sweep.state_version});throw Error('disconnected socket');},
 sqlQuery(sql,args){
    if(sql.includes('FROM public.player_action_processes'))return [];
  if(sql.includes('FROM game_config') && sql.includes("'progression'"))return[{value:clone(require('../data/progression.json'))}];
  if(sql==='SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order')return[{id:'arc_1',level_min:1,sort_order:1}];
  if(sql.includes('FROM game_stages'))return[{id:'stage_1_1',exp_weight:1,is_boss:false,arc_id:'arc_1'}];
  if(sql.includes('FROM game_stage_levels'))return[{stamina_cost:1,exp_multiplier:1,gold_reward:10,loot_table:[{item_id:'material',base_quantity:10,min_qty:1,max_qty:20,drop_rate:1}],boss_loot_table:[]}];
  if(sql.includes('SELECT stackable'))return[{stackable:true,max_stack:999999}];
  return[];
 }
};
c.talismanCreateStageRun=()=>({run:{run_id:'combat',status:'active',expires_at_ms:now+60000},version:db['player_stage_runs:active'].version});
const ctx={userId:'u',env:{}},logger={warn(){}};
const rpc=(name,body={})=>JSON.parse(fn(name)(ctx,logger,nk,JSON.stringify(body)));
const profile=()=>db['player_profiles:main'].value,items=()=>db['player_inventory:items'].value.items;
function reset(){db={};crash='';race=null;row('player_profiles','main',{level:10,exp:0,stamina:10,resources:{gold:0},stage_grades:{'stage_1_1:normal':'S'},unlocked_stages:[{stage_id:'stage_1_1',unlocked_levels:['normal','epic','legend']}]});row('player_inventory','items',{items:[{item_id:'campaign_sweep_ticket',quantity:10}]});row('player_heroes','states',{heroes:[{hero_id:'hero',owned:true,level:1,exp:0}]});row('player_stage_runs','active',{status:'settled'});}
const request=(rounds=2)=>({stage_id:'stage_1_1',level_id:'normal',hero_id:'hero',rounds,request_id:'request_'+(++sequence)});
const start=(rounds=2)=>{const result=rpc('startSweep',request(rounds));assert(result.success,JSON.stringify(result));return result.session;};
const process=()=>fn('sweepProcess')(nk,'u',logger,now,4);
for(const [hp,grade]of [[1,'S'],[.900001,'S'],[.9,'A'],[.800001,'A'],[.8,'B'],[.700001,'B'],[.7,'C'],[.600001,'C'],[.6,'D'],[0,'D']])assert.equal(fn('sweepGrade')(nk,hp),grade);
assert.equal(fn('sweepGrade')(nk,1,false),'');assert.throws(()=>fn('sweepGrade')(nk,1.01));assert.throws(()=>fn('sweepGrade')(nk,NaN));
reset();fn('sweepSetBest')(profile(),'stage_1_1','normal','A');assert.equal(profile().stage_grades['stage_1_1:normal'],'S');
fn('sweepSetBest')(profile(),'stage_1_1','normal','D');assert.equal(profile().stage_grades['stage_1_1:normal'],'S');
profile().completed_stage_levels=[{stage_id:'stage_2_04',level_id:'normal'}];
assert.equal(fn('sweepReconcileStageGrades')(profile()),true);
assert.equal(profile().stage_grades['stage_2_04:normal'],'S');
fn('sweepSetBest')(profile(),'stage_2_04','normal','D');
assert.equal(profile().stage_grades['stage_2_04:normal'],'S');
assert.equal(fn('sweepQuantity')(nk,{base_quantity:10},'A'),9);assert.equal(fn('sweepQuantity')(nk,{base_quantity:1},'D'),1);assert.equal(fn('sweepQuantity')(nk,{base_quantity:0},'D'),0);
vm.runInContext('progressionCompleteStage=()=>{};',c);
row('player_stage_runs','active',{run_id:'current_A',status:'active',stage_id:'stage_1_1',difficulty_id:'normal',expires_at_ms:now+60000});
const currentA=rpc('awardStageProgression',{stage_id:'stage_1_1',difficulty_id:'normal',run_id:'current_A',hero_id:'hero',won:true,base_exp:100,objective_hp_ratio:.9});
assert(currentA.success,JSON.stringify(currentA));assert.equal(profile().stage_grades['stage_1_1:normal'],'S');assert.equal(items().find(r=>r.item_id==='material').quantity,9,'actual ordinary settlement grants current A');assert.equal(profile().resources.gold,9);
reset();
for(const level_id of ['epic','legend'])assert.equal(rpc('previewSweep',{...request(),level_id}).code,'STAGE_S_REQUIRED');
assert.deepEqual(rpc('getSweepOptions').options.map(r=>r.level_id),['normal']);
// Only due rounds debit. Receipt, inventory, EXP, lock and resources commit together.
reset();const initial=start();assert.equal(profile().stamina,10);assert.equal(items()[0].quantity,10);assert.equal(rpc('getSweepOptions').available_tickets,8);assert.equal(rpc('getSweepOptions').available_stamina,8);
now+=89999;process();assert.equal(profile().sweep.completed_rounds,0);now++;
crash='before';assert.throws(process,/before commit/);assert.equal(profile().exp,0);assert.equal(profile().sweep.receipts.length,0);process();assert.equal(profile().exp,100);assert.equal(profile().stamina,9);assert.equal(profile().sweep.receipts.length,1);assert.equal(profile().resources.gold,10);assert.equal(items().find(r=>r.item_id==='material').quantity,10);
now+=90000;crash='after';assert.throws(process,/after commit/);const committed=clone(db);process();assert.deepEqual(db,committed,'retry after commit must not pay twice');assert.equal(profile().sweep.receipts.length,2);assert.equal(profile().sweep.status,'completed');assert.equal(profile().activity,undefined);
const recovered=rpc('getSweepStatus');assert(recovered.success);assert.equal(recovered.session.receipts.length,2);assert.equal(recovered.profile.exp,200);assert.equal(recovered.heroes[0].exp,200);assert.equal(recovered.inventory.items.find(r=>r.item_id==='campaign_sweep_ticket').quantity,8);
// The shared production wrapper protects inventory-only mutations and stamina.
reset();start(10);const guarded=fn('sweepResourceRuntime')(nk,'u');
let inventory=guarded.storageRead([{collection:'player_inventory',key:'items',userId:'u'}])[0];inventory.value.items[0].quantity=9;
assert.throws(()=>guarded.storageWrite([{...inventory,value:inventory.value}]),/TICKETS_RESERVED/);
let p=guarded.storageRead([{collection:'player_profiles',key:'main',userId:'u'}])[0];p.value.stamina=9;
assert.throws(()=>guarded.storageWrite([{...p,value:p.value}]),/STAMINA_RESERVED/);assert.equal(profile().stamina,10);assert.equal(items()[0].quantity,10);
profile().sweep.status='blocked';const blockedId=profile().sweep.session_id;assert.equal(rpc('startStage',{combat_items_protocol:1,stage_id:'stage_1_1',level_id:'normal'}).code,'SWEEP_ACTIVE');
assert(rpc('cancelSweep',{session_id:blockedId}).success);assert.equal(profile().sweep.status,'cancelled');assert.equal(profile().activity,undefined);assert.equal(profile().stamina,10);
// Cancellation cutoff is server time, inclusive at exactly the completion deadline.
for(const [elapsed,rounds]of [[89999,0],[90000,1],[90001,1],[180000,2]]){reset();const session=start(3);now+=elapsed;const result=rpc('cancelSweep',{session_id:session.session_id});assert(result.success);assert.equal(result.session.completed_rounds,rounds);assert.equal(result.session.status,'cancelled');assert.equal(profile().stamina,10-rounds);assert.equal(profile().activity,undefined);const old=clone(db);rpc('cancelSweep',{session_id:session.session_id});assert.deepEqual(db,old);}
// Start idempotency and both interleavings of simultaneous combat / sweep starts.
reset();let req=request();assert(rpc('startSweep',req).success);const once=clone(db);assert(rpc('startSweep',req).success);assert.deepEqual(db,once);assert.equal(rpc('startStage',{combat_items_protocol:1,stage_id:'stage_1_1',level_id:'normal'}).code,'SWEEP_ACTIVE');
for(const stage_id of ['stage_1_1','stage_boss_fixture','stage_ruins_fixture','stage_tower_fixture','stage_0_admin_test'])for(const level_id of ['normal','epic','legend'])assert.equal(rpc('startStage',{combat_items_protocol:1,stage_id,level_id}).code,'SWEEP_ACTIVE',stage_id+':'+level_id);
assert.equal(rpc('tribulationAction',{combat_items_protocol:1,action:'start',hp_ratio:1}).code,'SWEEP_ACTIVE');
reset();let combatResult;race=()=>{combatResult=rpc('startStage',{combat_items_protocol:1,stage_id:'stage_1_1',level_id:'normal'});};assert.equal(rpc('startSweep',request()).success,false);assert(combatResult.success);assert.equal(profile().sweep,undefined);
reset();let sweepResult;race=()=>{sweepResult=rpc('startSweep',request());};assert.throws(()=>rpc('startStage',{combat_items_protocol:1,stage_id:'stage_1_1',level_id:'normal'}),/version check failed/);assert(sweepResult.success);assert.equal(db['player_stage_runs:active'].value.status,'settled');
// Worker catch-up is bounded even after a long outage.
reset();start(10);now+=900000;process();assert.equal(profile().sweep.completed_rounds,4);assert.equal(profile().sweep.status,'running');process();assert.equal(profile().sweep.completed_rounds,8);process();assert.equal(profile().sweep.completed_rounds,10);assert.equal(profile().activity,undefined);
// Replay spending at its original deadline before applying offline regeneration.
reset();profile().stamina=30;profile().last_stamina_update=Math.floor(now/1000);start(10);now+=3600000;process();process();process();assert.equal(profile().stamina,30,'offline recovery must regenerate after historical debits');
// Reward categories roll independently; stone elements are exclusive options.
vm.runInContext('Math.random = () => 0.1',c);
const stoneRows=[{item_id:'stone_fire_low',group:'rune',drop_rate:.75,weight:.75,quantity:2},{item_id:'stone_water_low',group:'rune',drop_rate:.25,weight:.25,quantity:1}];
const stoneAndCrystal=fn('sweepRoll')([...stoneRows,{item_id:'talisman_heavenly_crystal',drop_rate:.3,quantity:1}]);
assert.equal(stoneAndCrystal.length,2);
assert.equal(stoneAndCrystal.filter(r=>r.group==='rune').length,1);
const fragmentRows=[{item_id:'fragment_a',group:'fragment',group_drop_rate:.3,weight:1,min_qty:1,quantity:3,quantity_outcomes:[{quantity:1,probability:.7},{quantity:2,probability:.2},{quantity:3,probability:.1}]},{item_id:'fragment_b',group:'fragment',group_drop_rate:.3,weight:1,min_qty:1,quantity:3,quantity_outcomes:[{quantity:1,probability:.7},{quantity:2,probability:.2},{quantity:3,probability:.1}]}];
const combined=fn('sweepRoll')([...stoneRows,{item_id:'talisman_heavenly_crystal',drop_rate:.3,quantity:1},...fragmentRows]);
assert.equal(combined.length,3,'One stone element, crystal and one fragment type can drop together');
assert.equal(combined.filter(r=>r.group==='rune').length,1);
assert.equal(combined.filter(r=>r.group==='fragment').length,1);
vm.runInContext('rolls=[.31];Math.random=()=>rolls.shift()',c);
assert.equal(fn('sweepRoll')(fragmentRows).length,0);
for(const [quantityRoll,expected] of [[.1,1],[.75,2],[.95,3]]){
 vm.runInContext(`rolls=[.1,${quantityRoll},.8];Math.random=()=>rolls.shift()`,c);
 const loot=fn('sweepRoll')(fragmentRows);assert.equal(loot.length,1);assert.equal(loot[0].item_id,'fragment_b');assert.equal(loot[0].quantity,expected);
}
// Old frozen snapshots keep their previous 70% chance and uniform quantity.
vm.runInContext('Math.random = () => 0.69',c);
assert.equal(fn('sweepRoll')([{item_id:'fragment',group:'fragment',group_drop_rate:.7,weight:1,min_qty:1,quantity:3}])[0].quantity,3);
console.log('PASS C144 runtime: strict HP boundaries, best S/current A quantity, exact mode, resource reservations, both start races, pre/post-commit crashes, missed socket recovery, inclusive cancel cutoff, final/cancel unlock and bounded catch-up');
// Completion preview and actual rolls must share boss/fragment selection.
const previewNk={sqlQuery(sql){throw Error('Unexpected preview query '+sql);}};
const finalBoss={id:'stage_2_10',arc_id:'arc_2',is_boss:true},rewardLevel=require('../data/stage_levels.json').find(row=>row.stage_id==='stage_2_10'&&row.level_id==='legend');
const preview=fn('stageCompletionLoot')(previewNk,finalBoss,rewardLevel),fragments=preview.filter(r=>r.group==='fragment');
assert.equal(fragments.length,3);assert(Math.abs(fragments.reduce((sum,r)=>sum+r.drop_rate,0)-.3)<1e-9);
assert(fragments.every(r=>r.min_qty===1&&r.quantity===3&&r.quantity_outcomes[0].probability===.7));
const stonePreview=preview.filter(r=>String(r.item_id||'').startsWith('rune_'));
assert.equal(stonePreview.length,5);
assert(Math.abs(stonePreview.reduce((sum,r)=>sum+r.drop_rate,0)-1)<1e-9);
assert.equal(stonePreview.find(r=>r.item_id==='rune_fire_high').drop_rate,.75);
const arc6Level=require('../data/stage_levels.json').find(row=>row.stage_id==='stage_6_10'&&row.level_id==='legend');
const arc6Preview=fn('stageCompletionLoot')(previewNk,{id:'stage_6_10',arc_id:'arc_ngu_to_quy_khu',is_boss:true},arc6Level);
assert(arc6Preview.filter(r=>String(r.item_id||'').startsWith('rune_')).every(r=>Math.abs(r.drop_rate-.2)<1e-9));
assert.equal(preview.find(r=>r.item_id==='campaign_sweep_ticket').quantity_outcomes.length,3);
for(const level_id of ['normal','epic'])assert(!fn('stageCompletionLoot')(previewNk,finalBoss,{...rewardLevel,level_id,boss_loot_table:[]}).some(r=>r.group==='fragment'));
assert.equal(fn('stageCompletionLoot')(previewNk,{...finalBoss,arc_id:'arc_0'},rewardLevel).length,0);
const campaignStages = require('../data/stages.json');
const campaignLevels = require('../data/stage_levels.json');
const fragmentStages = campaignLevels.filter(level => {
    const stage = campaignStages.find(row => row.id === level.stage_id);
    return stage && fn('stageCompletionLoot')(previewNk, stage, level).some(row => row.group === 'fragment');
});
assert.deepEqual(
    fragmentStages.map(level => level.stage_id + '/' + level.level_id).sort(),
    [1,2,3,4,5,6,7,9,10].flatMap(order => ['05','10'].map(suffix =>
        'stage_' + order + '_' + suffix + '/legend')).sort()
);
for(const [roll,expected]of [[0,0],[.249999,0],[.25,1],[.849999,1],[.85,2],[.999999,2]])assert.equal(fn('stageTicketQuantity')(previewNk,roll),expected);
console.log('PASS completion loot: authored fragment preview probabilities, difficulty exclusions, exact ticket boundaries');

// Instant completion: one atomic debit + all remaining rewards, including due rounds free.
reset();let instant=start(3);profile().resources.gems=20;now+=90000;
assert.equal(rpc('getSweepStatus').instant_finish.cost_gems,10);
let finished=rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:10});
assert(finished.success,JSON.stringify(finished));assert.equal(profile().resources.gems,10);
assert.equal(finished.session.completed_rounds,3);assert.equal(profile().stamina,7);
assert.equal(finished.session.receipts.length,3);assert.equal(profile().activity,undefined);
let saved=clone(db);assert(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:10}).success);assert.deepEqual(db,saved);
reset();instant=start(3);profile().resources.gems=14;saved=clone(db);
assert.equal(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:15}).code,'INSUFFICIENT_GEMS');assert.deepEqual(db,saved);
profile().resources.gems=20;saved=clone(db);
assert.equal(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:10}).code,'PRICE_CHANGED');assert.deepEqual(db,saved);
crash='before';assert(!rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:15}).success);assert.deepEqual(db,saved);
crash='after';assert(!rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:15}).success);assert.equal(profile().resources.gems,5);
saved=clone(db);assert(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:15}).success);assert.deepEqual(db,saved);
reset();instant=start(3);profile().resources.gems=20;
race=()=>{process();};
now+=90000;
const noticeCount=notifications.length;
finished=rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:10});
assert(finished.success,JSON.stringify(finished));
assert.equal(profile().resources.gems,10);
assert.deepEqual(profile().sweep.receipts.map(r=>r.round_index),[1,2,3]);
assert.deepEqual(notifications.slice(noticeCount).map(n=>n.state_version),[2,4]);

reset();
profile().resources.gems=20;
instant=start(3);
race=()=>row('player_profiles','main',{...profile(),resources:{...profile().resources,gems:5}});
const beforeInsufficient=notifications.length;
assert.equal(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:15}).code,'INSUFFICIENT_GEMS');
assert.equal(profile().resources.gems,5,'Only the competing transaction changed the balance');
assert.equal(profile().sweep.receipts.length,0);
assert.equal(notifications.length,beforeInsufficient);


reset();
profile().stamina=100;
profile().resources.gems=500;
items()[0].quantity=100;
instant=start(100);
let writesAttempted=0;
const interfere=()=>{
    writesAttempted++;
    row('player_profiles','main',profile());
    if(writesAttempted<2)race=interfere;
};
race=interfere;
saved=clone(db);
const beforeConflict=notifications.length;
assert.match(rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:500}).code,/version check failed/);
assert.equal(writesAttempted,2);
assert.equal(notifications.length,beforeConflict);
assert.deepEqual(Object.values(db).map(r=>r.value),Object.values(saved).map(r=>r.value));
finished=rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:500});
assert(finished.success,JSON.stringify(finished));
assert.equal(profile().resources.gems,0);
assert.equal(profile().sweep.state_version,101);
assert.equal(new Set(profile().sweep.receipts.map(r=>r.receipt_id)).size,100);
assert.equal(notifications.length,beforeConflict+1);
assert.equal(notifications.at(-1).state_version,101);
assert.equal(notifications.at(-1).committedVersion,101);

reset();
profile().stamina=30;
profile().last_stamina_update=1;
start(2);
now+=90000;
process();
assert.equal(profile().stamina,29);
assert.equal(profile().last_stamina_update,Math.floor(now/1000));
console.log('PASS instant finish: bounded CAS retry, 100-round receipts, no notification before commit, stamina debit clock');

vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/player_rpc.js'),'utf8'),c);
vm.runInContext(`
    canonicalHeroStates=(_nk,source)=>source.heroes;
    progressionReconcileArcModes=()=>false;
`,c);
c.buildMonetizationResponse=()=>({vip:{}});
c.monetizationMode=()=>'mock';
const queries=nk.sqlQuery;
nk.sqlQuery=(sql,args)=>sql.includes('EXTRACT(EPOCH FROM NOW())')?[{now:Math.floor(now/1000)}]:queries(sql,args);
reset();
Object.assign(profile(),{display_name:'Sweep fixture',name_changes_used:0,avatar_url:'hero_1',unlocked_arcs:['arc_0'],stamina:100});
profile().unlocked_stages.unshift({stage_id:'stage_0_1',unlocked_levels:['normal','epic','legend']});
profile().resources.gems=500;
items()[0].quantity=100;
db['player_heroes:states'].value.heroes[0].next_level_exp=100000;
row('player_identity','name',{display_name:profile().display_name,name_changes_used:0});
row('player_settings','prefs',{ready:true});
instant=start(100);
const beforeInterleave=db['player_profiles:main'].version;
let loads=0;
race=()=>{
    for(let index=0;index<8;index++){
        now+=1000;
        assert.equal(rpc('loadPlayerProfile').profile.stamina,100);
        loads++;
    }
    assert.equal(db['player_profiles:main'].version,beforeInterleave);
};
finished=rpc('finishSweep',{session_id:instant.session_id,max_cost_gems:500});
assert(finished.success,JSON.stringify(finished));
assert.equal(loads,8);
assert.equal(profile().sweep.receipts.length,100);
assert.equal(profile().resources.gems,0);
nk.sqlQuery=queries;
console.log('PASS one 100-round commit with eight real profile loads interleaved before CAS');

// Difficulty-scaled sweep stamina cost (normal=1, epic=2, legend=3) & Huyền Thưởng stamina_spent tracking.
const baseSql=nk.sqlQuery;
const recordedEvents=[];
c.eventRecord=(_nk,_userId,type,amount,context)=>{recordedEvents.push({type,amount,context});};
nk.sqlQuery=(sql,args)=>{
 if(sql.includes('FROM game_stage_levels')){
  const levelId=Array.isArray(args)?args[1]:'normal';
  const cost=levelId==='legend'?3:(levelId==='epic'?2:1);
  return[{stamina_cost:cost,exp_multiplier:1,gold_reward:10,loot_table:[{item_id:'material',base_quantity:10,min_qty:1,max_qty:20,drop_rate:1}],boss_loot_table:[]}];
 }
 return baseSql(sql,args);
};
reset();
profile().stage_grades={'stage_1_1:normal':'S','stage_1_1:epic':'S','stage_1_1:legend':'S'};
profile().stamina=10;
const epicPreview=rpc('previewSweep',{stage_id:'stage_1_1',level_id:'epic',hero_id:'hero'});
assert(epicPreview.success,JSON.stringify(epicPreview));
assert.equal(epicPreview.preview.stamina_cost,2);
assert.equal(epicPreview.preview.max_rounds,5,'10 stamina / 2 per epic round = 5 max rounds');
const legendPreview=rpc('previewSweep',{stage_id:'stage_1_1',level_id:'legend',hero_id:'hero'});
assert(legendPreview.success,JSON.stringify(legendPreview));
assert.equal(legendPreview.preview.stamina_cost,3);
assert.equal(legendPreview.preview.max_rounds,3,'10 stamina / 3 per legend round = 3 max rounds');

recordedEvents.length=0;
const epicSession=rpc('startSweep',{stage_id:'stage_1_1',level_id:'epic',hero_id:'hero',rounds:3,request_id:'epic_req_'+(++sequence)});
assert(epicSession.success,JSON.stringify(epicSession));
assert.equal(epicSession.session.reserved_stamina,6,'epic 3 rounds reserves 6 stamina');
now+=90000;process();
assert.equal(profile().stamina,8,'1 epic sweep round deducts 2 stamina');
assert.equal(profile().sweep.reserved_stamina,4);
assert.deepEqual(recordedEvents.map(e=>({type:e.type,amount:e.amount})),[{type:'stamina_spent',amount:2},{type:'item_earned',amount:10}]);
profile().resources.gems=20;
const epicFinish=rpc('finishSweep',{session_id:epicSession.session.session_id,max_cost_gems:10});
assert(epicFinish.success,JSON.stringify(epicFinish));
assert.equal(profile().stamina,4,'3 epic rounds total deduct 6 stamina');
assert.equal(recordedEvents.filter(e=>e.type==='stamina_spent').reduce((sum,e)=>sum+e.amount,0),6,'Huyền Thưởng stamina_spent totals 6 for 3 epic rounds');

reset();
profile().stage_grades={'stage_1_1:normal':'S','stage_1_1:epic':'S','stage_1_1:legend':'S'};
profile().stamina=10;profile().resources.gems=30;
recordedEvents.length=0;
const legendSession=rpc('startSweep',{stage_id:'stage_1_1',level_id:'legend',hero_id:'hero',rounds:3,request_id:'legend_req_'+(++sequence)});
assert(legendSession.success,JSON.stringify(legendSession));
assert.equal(legendSession.session.reserved_stamina,9,'legend 3 rounds reserves 9 stamina');
const legendFinish=rpc('finishSweep',{session_id:legendSession.session.session_id,max_cost_gems:15});
assert(legendFinish.success,JSON.stringify(legendFinish));
assert.equal(profile().stamina,1,'3 legend rounds total deduct 9 stamina');
assert.deepEqual(recordedEvents.filter(e=>e.type==='stamina_spent').map(e=>({type:e.type,amount:e.amount})),[{type:'stamina_spent',amount:9}]);

// Atomic economy + eventProgress path (LOG_ECONOMY_ENABLED=true & LOG_EVENT_PROGRESS_ENABLED=true)
reset();
profile().stage_grades={'stage_1_1:legend':'S'};
profile().stamina=10;profile().resources.gems=30;
const committedEventTriggers=[];
let economyCommits=0;
c.economyProfileBegin=(_ctx,_nk,_source,_payload,_command)=>({scope:'legacy',requestId:'r',source:'sweep_transition',command:{},prior:null});
c.economyProfileCommit=(_ctx,_nk,op,_v,nextProfile,_resp,_extras)=>{
 economyCommits++;
 if(op.eventProgress)committedEventTriggers.push(...op.eventProgress);
 row('player_profiles','main',nextProfile);
 return JSON.stringify({success:true});
};
const logCtx={userId:'u',env:{LOG_ECONOMY_ENABLED:'true',LOG_EVENT_PROGRESS_ENABLED:'true'}};
const startLog=JSON.parse(fn('startSweep')(logCtx,logger,nk,JSON.stringify({stage_id:'stage_1_1',level_id:'legend',hero_id:'hero',rounds:2,request_id:'log_legend_'+(++sequence)})));
assert(startLog.success,JSON.stringify(startLog));
assert.equal(committedEventTriggers.length,0,'startSweep must not emit stamina_spent before rounds complete');
economyCommits=0;
now+=180000;
fn('sweepProcess')(nk,'u',logger,now,10,null,logCtx);
assert.equal(economyCommits,1,'Multiple due sweep rounds must batch into a single economyProfileCommit transaction');
assert.deepEqual(committedEventTriggers,[
 {type:'stamina_spent',amount:6,context:{stage_id:'stage_1_1',difficulty_id:'legend'}},
 {type:'item_earned',amount:20,context:{item_id:'material'}},
]);
nk.sqlQuery=baseSql;
console.log('PASS difficulty sweep stamina & Huyền Thưởng stamina_spent tracking: normal=1, epic=2, legend=3, atomic eventProgress');

// Catalog projection must not re-read/re-decode published rules for every loot line.
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/config_rpc.js'),'utf8'),c);
let ruleReads=0;
c.getRemoteConfigValue=(_nk,section,key,fallback)=>{if(key==='stage_sweep'){ruleReads++;return clone(config);}if(key==='tower_sweep')return clone(fn('TOWER_SWEEP_DEFAULTS'));return fallback;};
const projectionNk=Object.create(nk),projectionQueries=[];
projectionNk.sqlQuery=(sql,args)=>{
 projectionQueries.push(JSON.stringify([sql,args]));
 if(sql.includes('SELECT * FROM game_stage_levels'))return Array.from({length:150},(_,i)=>({id:'preview_'+i,stage_id:'stage_1_1',level_id:'normal',gold_reward:10,loot_table:[{item_id:'material',base_quantity:10,drop_rate:1}],boss_loot_table:[]}));
 return nk.sqlQuery(sql,args);
};
const projected=fn('stageLevelsWithCompletionLoot')(projectionNk);
assert.equal(projected.length,150);assert.equal(ruleReads,1,'Read sweep rules once per projection');
assert.equal(projectionQueries.length,new Set(projectionQueries).size,'Repeated SQL in projection');
assert(projected.every(r=>r.completion_loot.find(x=>x.item_id==='material').quantity===10));
assert(projected.every(r=>r.completion_loot[0].item_id==='campaign_sweep_ticket'));
console.log('PASS catalog loading regression: 150 stage levels, single rules decode, no repeated SQL, unchanged reward quantities');
