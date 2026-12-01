const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const clone=value=>JSON.parse(JSON.stringify(value));
let receipt=null,reads=0,commits=0,rolls=0,conflict=false,randomValue=0.99,successRate=50,legacyCalls=0,expectedProgress;
const math=Object.create(Math);math.random=()=>{rolls++;return randomValue;};
const c=vm.createContext({Math:math,parseJsonb:value=>value});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/inventory_rpc.js'),'utf8'),c);
const profile={resources:{gold:100,gems:10}};
const inventory={items:[{item_id:'talisman_1',instance_id:'one',quantity:1,level:1,durability:100,max_durability:100,current_stats:{atk:5}},
 {item_id:'crystal',quantity:2}]};
const nk={
 storageRead(){reads++;return [
  {collection:'player_profiles',key:'main',version:'p1',value:clone(profile)},
  {collection:'player_inventory',key:'items',version:'i1',value:clone(inventory)}];},
 storageWrite(){throw Error('enabled commands must not use native Storage writes');},
 sqlQuery(){return [{attributes:{}}];}
};
c.economyProfileBegin=(_ctx,_nk,source,payload,command)=>{
 assert.equal(source,'talisman_action');
 const req=JSON.parse(payload);
 if(!req.request_id)throw Error('INVALID_PROFILE_COMMAND');
 if(receipt&&JSON.stringify(command)!==receipt.command)throw Error('OPERATION_CONFLICT');
 return {command,prior:receipt?receipt.response:null};
};
c.economyProfileError=error=>JSON.stringify({success:false,code:String(error).replace('Error: ','')});
c.economyProfileCommit=(_ctx,_nk,op,version,newProfile,response,extras)=>{
 if(expectedProgress!==undefined)assert.deepEqual(clone(op.eventProgress),expectedProgress);
 if(conflict)throw Error('PROFILE_VERSION_CONFLICT');
 assert.equal(version,'p1');assert.equal(extras.length,1);
 assert.equal(extras[0].collection,'player_inventory');assert.equal(extras[0].expected_version,'i1');
 assert.equal(newProfile.resources.gold,90);
 assert.equal(extras[0].value.items.find(item=>item.item_id==='crystal').quantity,1);
 commits++;receipt={command:JSON.stringify(op.command),response:JSON.stringify(response)};
 return receipt.response;
};
// Explicit configuration fixtures isolate probabilistic enhancement outcome handling.
c.talismanConfig=()=>({});
c.talismanUpgradeQuote=()=>({gold_cost:10,materials:[{item_id:'crystal',quantity:1,owned:2}],success_rate:successRate,target_level:2});
c.eventRecord=()=>{legacyCalls++;};
const action=vm.runInContext('talismanAction',c);
const ctx={userId:'fixture',env:{LOG_ECONOMY_ENABLED:'true'}};
const command={action:'upgrade',talisman_id:1,request_id:'upgrade-once'};
const run=req=>JSON.parse(action(ctx,{},nk,JSON.stringify(req)));
conflict=true;
assert.equal(run(command).code,'PROFILE_VERSION_CONFLICT');assert.equal(commits,0);
conflict=false;
const failed=run(command);
assert.equal(failed.success,false);assert.equal(failed.attempted,true);assert.equal(failed.consumed,true);
assert.equal(failed.level,1);assert.equal(failed.resources.gold,90);assert.equal(commits,1);
const before={reads,rolls};
assert.deepEqual(run(command),failed);assert.equal(commits,1);
assert.deepEqual({reads,rolls},before,'receipt must precede Storage, catalog and randomness');
assert.equal(run({...command,use_charm:true}).code,'OPERATION_CONFLICT');
assert.equal(run({...command,request_id:undefined}).code,'INVALID_PROFILE_COMMAND');
receipt=null;randomValue=0;successRate=0;
assert.equal(run({...command,request_id:'zero-probability'}).success,false,'0% must fail even when RNG is exactly zero');
receipt=null;randomValue=0.999999999;successRate=100;
assert.equal(run({...command,request_id:'certain-probability'}).success,true,'100% must succeed at the upper RNG boundary');
ctx.env.LOG_EVENT_PROGRESS_ENABLED='true';receipt=null;
expectedProgress=[{type:'talisman_enhance',amount:1,context:{talisman_id:1}}];
const callsBefore=legacyCalls;
assert.equal(run({...command,request_id:'atomic-progress'}).success,true);
assert.equal(legacyCalls,callsBefore,'source-bound progress must not invoke the legacy post-commit writer');
receipt=null;successRate=0;expectedProgress=[{type:'talisman_enhance',amount:0,context:{talisman_id:1}}];
assert.equal(run({...command,request_id:'atomic-failed'}).success,false);
assert.equal(legacyCalls,callsBefore,'failed enhancement does not increment progress');
console.log('PASS C277 talisman: failed enhancement is a committed consumed outcome; exact retry precedes randomness; CAS failure and command conflict fail closed');
