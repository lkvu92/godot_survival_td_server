const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
let scope = {accountId:'00000000-0000-0000-0000-000000000280',serverId:'s001',generation:4};
let calls = [];
const context = vm.createContext({characterContext:()=>scope, parseJsonb:x=>x});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/resource_rpc.js'),'utf8'),context);
const rpc = vm.runInContext('spendResource',context);
const userId = '00000000-0000-0000-0000-000000000280';
const ctx = {userId,env:{LOG_ECONOMY_ENABLED:'true'}};
const nk = {sqlQuery(query,args) {calls.push({query,args});return [{result:{success:true,remaining:90}}];},
 storageRead(){throw Error('No fallback permitted when economy flag is enabled');}};
const logger = {warn(){}};
const admit = vm.runInContext('economyAdmittedRpc', context);
const onboardCtx = {...ctx, env:{...ctx.env, LOG_SCOPE_ADMISSION_ENABLED:'true'}};
const onboardNk = {...nk, sqlQuery(query) {
 assert.match(query, /scope_admission_state/);
 return [{state:'onboard'}];
}};
const configHandler = (_ctx, _logger, _nk, payload) => payload;
for (const id of ['get_config_bootstrap', 'get_game_config']) {
 assert.equal(admit(id, configHandler)(onboardCtx, logger, {
  sqlQuery() { throw Error('Configuration reads must not query economy admission'); },
 }, '{"status":"ok"}'), '{"status":"ok"}');
}
assert.equal(JSON.parse(admit('purchase_stamina', configHandler)(onboardCtx, logger, onboardNk, '{}')).code,
 'ECONOMY_SCOPE_NOT_IMPORTED');
const request = {request_id:'request-1',resource_id:'gold',amount:10,user_id:'forged',scope:'forged'};
assert.deepEqual(JSON.parse(rpc(ctx,logger,nk,JSON.stringify(request))),{success:true,remaining:90});
assert.equal(calls.length,1);
assert.equal(calls[0].args[0],userId);
assert.equal(calls[0].args[1],'s001:g4');
for(const invalid of [{...request,request_id:''},{...request,amount:0.5},{...request,resource_id:'other'}]) {
 assert.equal(JSON.parse(rpc(ctx,logger,nk,JSON.stringify(invalid))).code,'INVALID_RESOURCE_COMMAND');
}
assert.equal(calls.length,1);
scope = null;
rpc(ctx,logger,nk,JSON.stringify(request));
assert.equal(calls.at(-1).args[1],'legacy');
assert.equal(JSON.parse(rpc({...ctx,env:{...ctx.env,MULTI_SERVER_ENABLED:'true'}},logger,nk,JSON.stringify(request))).code,'ECONOMY_SCOPE_REQUIRED');
for(const error of ['ECONOMY_PROJECTION_DRIFT','OPERATION_CONFLICT','ECONOMY_SCOPE_NOT_IMPORTED','private database error']) {
 const failed = JSON.parse(rpc(ctx,logger,{...nk,sqlQuery(){throw Error(error);}},JSON.stringify(request)));
 assert.equal(failed.success,false);
 assert.equal(failed.code,error === 'private database error' ? 'ECONOMY_UNAVAILABLE' : error);
 assert(!JSON.stringify(failed).includes('private database'));
}
console.log('PASS C277 resource RPC: admitted scope, bounded commands, exact receipt, fail closed without Storage fallback');
const stamina = vm.runInContext('purchaseStamina',context);
const priorNk = {...nk,sqlQuery(){return [{result:{success:true,stamina:65,gems:3}}];}};
assert.deepEqual(JSON.parse(stamina(ctx,logger,priorNk,'{"request_id":"stamina-old"}')),{success:true,stamina:65,gems:3});
assert.equal(JSON.parse(stamina(ctx,logger,priorNk,'{}')).code,'INVALID_PROFILE_COMMAND');
assert.equal(JSON.parse(stamina(ctx,logger,{...priorNk,sqlQuery(){return [{result:[]}];}},'{"request_id":"stamina-old"}')).code,'ECONOMY_UNAVAILABLE');
console.log('PASS C277 stamina RPC: replay precedes config/limits and malformed receipts fail closed');
{
 const prices = [22,30,40,50,75];
 const cfg = {...require('./fixtures/stamina_policy.cjs')().snapshot.system,stamina_purchase_prices:prices};
 let profile = {resources:{gems:217},stamina:110};
 const mock = {__c277Catalog:{staminaCfg:cfg},
   storageRead:()=>[{value:structuredClone(profile),version:'1'}],
   storageWrite:([write])=>{profile=write.value;}};
 const buy = ()=>JSON.parse(stamina({userId,env:{}},logger,mock,'{}'));
 context.Date = class extends Date {static now(){return Date.parse('2026-12-19T16:59:59Z');}};
 for(const [index,price] of prices.entries()){
   const result=buy();
   assert.equal(result.purchase_day,'2026-12-19');
   assert.equal(result.gem_cost,price);
   assert.equal(result.purchases_today,index+1);
   assert.equal(result.stamina_added,15);
 }
 assert.equal(profile.resources.gems,0);
 profile.resources.gems=44;
 assert.equal(buy().success,false);
 context.Date.now=()=>Date.parse('2026-12-19T17:00:00Z');
 profile.stamina=186;
 assert.equal(buy().success,false);
 assert.equal(profile.resources.gems,44);
 assert.equal(profile.stamina_purchases_today,5);
 profile.stamina=185;
 const reset=buy();
 assert.equal(reset.purchase_day,'2026-12-20');
 assert.equal(reset.purchases_today,1);
 assert.equal(reset.gems,22);
 assert.equal(reset.stamina,200);
 delete context.Date;
 const materials=require('../data/progression.json').talisman_system.store.materials;
 assert(!materials.some(item=>item.item_id==='energy_elixir'));
 console.log('PASS stamina shop, prices, daily limit, UTC+7 reset and full grant');
}
const hero = vm.runInContext('purchaseHero',context);
const heroReceiptNk = {...nk,sqlQuery(query){
 assert(query.includes('profile_command_result'),'hero retry must not query catalog before receipt');
 return [{result:{success:true,hero_id:'hero_2',remaining:70}}];
}};
assert.deepEqual(JSON.parse(hero(ctx,logger,heroReceiptNk,'{"request_id":"hero-old","hero_id":"hero_2","currency_id":"gold"}')),
 {success:true,hero_id:'hero_2',remaining:70});
console.log('PASS C277 hero RPC: replay precedes catalog/owned checks');
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/inventory_rpc.js'),'utf8'),context);
context.SWEEP_TICKET = 'sweep-ticket';
const remove = vm.runInContext('updateInventory',context);
let receiptReads = 0;
const committedRemoval = {success:true,inventory:[]};
const racingRemovalRuntime = {
 sqlQuery(sql) {
  if (sql.includes('profile_command_result')) {
   receiptReads++;
   return [{result:receiptReads===1 ? null : committedRemoval}];
  }
  if (sql.includes(' AS hash')) return [{hash:'a'.repeat(64)}];
  if (sql.includes('FROM game_items')) return [{id:'fixture-item'}];
  throw Error('Unexpected SQL');
 },
 storageRead() {
  return [{collection:'player_inventory',value:{items:[]},version:'committed'}];
 },
 storageWrite(){throw Error('Replay must not mutate Storage');}
};
assert.deepEqual(JSON.parse(remove(ctx,logger,racingRemovalRuntime,JSON.stringify({
 action:'remove',item_id:'fixture-item',quantity:1,request_id:'inventory-replay',
}))),committedRemoval);
assert.equal(receiptReads,2);
console.log('PASS C277 inventory removal: concurrent receipt visible after inventory debit');
let unguardedSql=false;
const commit = vm.runInContext('economyProfileCommit',context);
assert.throws(()=>commit(ctx,{sqlQuery(){unguardedSql=true;}},
 {scope:'legacy',requestId:'guarded',source:'fixture',command:{}},'v1',{}, {success:true}),/ECONOMY_UNAVAILABLE/);
assert.equal(unguardedSql,false,'missing feature planner must block SQL mutation');
context.mailCombatPrepareWriteBatch=(_nk,_user,writes)=>({writes,reports:[]});
context.mailPush=()=>assert.fail('No push for replay');
context.featurePrepareWriteBatch=()=>{throw Error('FEATURE_PROFILE_CONFLICT')};
let receiptCalls=0;
const racingNk={sqlQuery(query,args){receiptCalls++;assert(query.includes('profile_command_result'));
 assert.equal(args[1],'legacy');assert.equal(args[2],'mail_claim');assert.equal(args[3],'race');
 assert.deepEqual(JSON.parse(args[4]),{mail_id:'mail-fixture'});return [{result:{success:true,receipt:'winner'}}];}};
const racingRequest={scope:'legacy',requestId:'race',source:'mail_claim',command:{mail_id:'mail-fixture'}};
assert.deepEqual(JSON.parse(commit(ctx,racingNk,racingRequest,'old',{}, {success:true})),{success:true,receipt:'winner'});
assert.equal(receiptCalls,1);
// Negative control: remove only the new replay branch from this exact compiled
// function. The same interleaving then throws instead of returning the receipt.
const fixedSource=commit.toString(),branchStart=fixedSource.indexOf('if (String(error).indexOf("FEATURE_PROFILE_CONFLICT") >= 0) {');
const branchEnd=fixedSource.indexOf('throw error;',branchStart);
assert(branchStart>=0&&branchEnd>branchStart);
const beforeFix=vm.runInContext('('+fixedSource.slice(0,branchStart)+fixedSource.slice(branchEnd)+')',context);
assert.throws(()=>beforeFix(ctx,racingNk,racingRequest,'old',{}, {success:true}),/FEATURE_PROFILE_CONFLICT/);
assert.throws(()=>commit(ctx,{sqlQuery(){return [{result:null}]}},racingRequest,'old',{},{}),/FEATURE_PROFILE_CONFLICT/);
assert.equal(JSON.parse(vm.runInContext('economyProfileError',context)(Error('FEATURE_PROFILE_CONFLICT'))).code,'PROFILE_VERSION_CONFLICT');
assert.throws(()=>commit(ctx,{sqlQuery(){throw Error('OPERATION_CONFLICT')}},racingRequest,'old',{},{}),/OPERATION_CONFLICT/);
scope={accountId:userId,serverId:'other',generation:1};
assert.throws(()=>commit(ctx,racingNk,racingRequest,'old',{},{}));
console.log('PASS C277 planner conflict: committed same-scope receipt replay, unrelated conflict and changed command remain rejected');
