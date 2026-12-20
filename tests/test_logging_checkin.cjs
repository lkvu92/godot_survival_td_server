const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','daily_checkin_rpc','feature_unlocks','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=x=>JSON.parse(JSON.stringify(x)),checks=[];
const now=Date.parse('2026-11-17T12:00:00+07:00'),start=Date.parse('2026-11-17T00:00:00+07:00');
context.Date=class extends Date{static now(){return now;}};
let config={campaign_id:'fixture',start_mode:'fixed',starts_at:new Date(start).toISOString(),duration_days:30,
 days:[{day:1,grants:[{type:'resource',id:'gold',amount:7},{type:'stamina',amount:3},{type:'item',id:'crystal',amount:2}]}]};
context.checkinConfig=()=>clone(config);context.checkinAccountCreatedAtMs=()=>start;context.checkinServerOpenedAtMs=()=>start;
context.characterContext=()=>null;context.parseJsonb=x=>x;
context.getActiveRemoteConfig=()=>({version:2,config:{system:{min_app_version:'0.0.0',latest_app_version:'0.0.0'}}});context.getRemoteConfigValue=()=> '0.0.0';context.sweepResourceRuntime=n=>n;
context.readVipProgress=()=>({level:0});context.monetizationMode=()=> 'develop';
context.vipBenefitsConfig=()=>({reward_bonus_per_level:0});context.vipScaleRewardGrants=(_nk,g)=>clone(g);
context.staminaClamp=(_nk,n)=>Math.min(n,200);
context.mailCombatPrepareWriteBatch=(_nk,_id,writes)=>({writes,reports:[]});
context.featurePrepareWriteBatch=(_nk,_id,writes)=>({writes,reports:[]});context.mailPush=()=>assert.fail('push');
const owner='00000000-0000-0000-0000-000000009641',ctx={userId:owner,env:{LOG_ECONOMY_ENABLED:'true'}};
const rpc=get('dailyCheckinClaim'),receipts=new Map();let commits=0,writes=0,failCommit=false;
let stored=new Map();
const reset=()=>{stored=new Map([
 ['player_profiles/main',{collection:'player_profiles',key:'main',version:'p1',value:{resources:{gold:100,gems:100},stamina:10}}],
 ['player_inventory/items',{collection:'player_inventory',key:'items',version:'i1',value:{items:[]}}]]);};reset();
const nk={sqlQuery(sql,args){
 if(sql.includes('profile_command_result')){
  assert.equal(args[0],owner);assert.equal(args[1],'legacy');assert.equal(args[2],'checkin_claim');
  const prior=receipts.get(args[3]);if(prior&&JSON.stringify(prior.command)!==JSON.stringify(JSON.parse(args[4])))throw Error('OPERATION_CONFLICT');
  return [{result:prior?clone(prior.result):null}];
 }
 if(sql.includes('commit_checkin_operation')){
  commits++;if(failCommit)throw Error('private SQL fixture failure');
  const command=JSON.parse(args[3]),response=JSON.parse(args[6]),extras=JSON.parse(args[7]),marker=JSON.parse(args[8]),window=JSON.parse(args[9]);
  assert.equal(args[4],'p1');assert.equal(marker.collection,'player_daily_checkin');assert.equal(marker.key,'campaign_fixture');
  assert.equal(marker.expected_version,'*');assert.equal(extras.length,1);assert.equal(extras[0].collection,'player_inventory');
  assert.equal(window.starts_at_ms,start);assert.equal(window.legacy_migration,false);
  assert.deepEqual(marker.value.claimed_days,[1]);assert.equal(response.profile.resources.gold,107);assert.equal(response.profile.stamina,13);
  stored.set('player_profiles/main',{collection:'player_profiles',key:'main',version:'p2',value:JSON.parse(args[5])});
  stored.set('player_inventory/items',{collection:'player_inventory',key:'items',version:'i2',value:extras[0].value});
  stored.set('player_daily_checkin/campaign_fixture',{collection:marker.collection,key:marker.key,version:'c1',value:marker.value});
  receipts.set(args[2],{command,result:response});return [{result:response}];
 }
 if(sql.includes('FROM game_items'))return [{id:'crystal'}];
 assert.fail(sql);
 },storageRead(refs){return refs.map(r=>stored.get(r.collection+'/'+r.key)).filter(Boolean).map(clone);},
 storageWrite(batch){writes++;for(const w of batch)stored.set(w.collection+'/'+w.key,{...clone(w),version:'legacy-'+writes});return batch.map(w=>({collection:w.collection,key:w.key,version:'legacy-'+writes}));}};
const request={app_version:'1.0.57',campaign_id:'fixture',day:1,request_id:'claim_1'};
const run=(body=request,c=ctx)=>JSON.parse(rpc(c,{},nk,JSON.stringify(body)));
const first=run();assert(first.success);assert.equal(commits,1);assert.equal(writes,0);
assert.deepEqual(first.inventory,[{item_id:'crystal',quantity:2,acquired_at:first.inventory[0].acquired_at}]);
checks.push('gated_real_claim_planner_dispatches_marker_inventory_profile_receipt_to_one_sql_call_without_storage_write');
context.checkinConfig=()=>assert.fail('Receipt must precede current config');context.readVipProgress=()=>assert.fail('No VIP replan');
vm.runInContext('Math.random=function(){throw Error("No retry RNG")}',context);
assert.deepEqual(run(),first);assert.equal(commits,1);
assert.equal(run({...request,day:2}).code,'OPERATION_CONFLICT');
checks.push('same_intent_replays_before_config_vip_rng_and_changed_intent_conflicts');
context.featureConfig=()=>{throw Error('Unavailable current feature policy');};
const guarded=get('featureGuardedRpc')('daily_checkin_claim',()=>assert.fail('No business replan on receipt'));
assert.deepEqual(JSON.parse(guarded(ctx,{},nk,JSON.stringify(request))),{...first,config_version:2});
assert.equal(JSON.parse(guarded(ctx,{},nk,JSON.stringify({...request,request_id:'new_policy_request'}))).code,'FEATURE_CONFIG_INVALID');
checks.push('committed_receipt_survives_feature_policy_change_with_version_middleware_but_new_claim_requires_admission');
context.checkinConfig=()=>clone(config);context.readVipProgress=()=>({level:0});
assert(!run({...request,request_id:'alias'}).success);assert.equal(commits,1);assert.equal(writes,0);
checks.push('different_id_for_claimed_day_cannot_plan_second_grant');
receipts.clear();reset();let won=false;
context.checkinConfig=()=>{if(!won){won=true;receipts.set('race',{command:{campaign_id:'fixture',day:1},result:first});}return {};};
assert.deepEqual(run({...request,request_id:'race'}),first);assert.equal(commits,1);
checks.push('winner_between_begin_and_business_failure_replays_receipt_after_campaign_change');
context.checkinConfig=()=>clone(config);receipts.clear();reset();failCommit=true;
const failed=run({...request,request_id:'fault'});assert.equal(failed.code,'ECONOMY_UNAVAILABLE');assert(!JSON.stringify(failed).includes('private SQL'));
assert.equal(stored.get('player_profiles/main').value.resources.gold,100);assert.equal(writes,0);failCommit=false;
checks.push('commit_failure_is_redacted_and_never_falls_back_to_storage');
for(const invalid of [{...request,request_id:''},{...request,campaign_id:''},{...request,campaign_id:'bad/alias'},
 {...request,day:1.5},{...request,day:true},{...request,day:0}])assert(!run(invalid).success);
checks.push('gated_commands_require_stable_request_campaign_and_integer_day');
reset();receipts.clear();const legacy=run({campaign_id:'fixture',day:1},{userId:owner,env:{}});
assert(legacy.success);assert.equal(writes,1);
checks.push('unflagged_legacy_storage_path_and_grant_values_preserved');
const report={status:'PASS',scope:'actual check-in planner/adapter dispatch; config/VIP/storage/SQL are unit fixtures, SQL/native suites cover persistence',checks,
 artifact_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'nakama/data/modules/daily_checkin_rpc.ts',
 'nakama/data/modules/resource_rpc.ts','tests/test_logging_checkin.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')]))};
const out=process.argv.indexOf('--output');if(out>=0)fs.writeFileSync(path.resolve(process.argv[out+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS atomic check-in adapter: '+checks.length+' groups');
