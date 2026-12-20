const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),c=vm.createContext({}),modules=['spirit_root_rpc','resource_rpc','event_service_rpc','feature_unlocks','config_rpc'];
for(const n of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',n+'.js'),'utf8'),c);
const get=n=>vm.runInContext(n,c),clone=x=>JSON.parse(JSON.stringify(x)),checks=[];
let state,receipts=new Map(),writes=0,commits=0,rolls=0,catalogReads=0,fail=false,legacyWinner=null,rate=10000,random=.5,charmMultiplier=1.5;
const now=Date.parse('2026-11-17T12:00:00+07:00'),start=now-3600000;c.Date=class extends Date{static now(){return now;}};
const math=Object.create(Math);math.random=()=>{rolls++;return random;};c.Math=math;
const ctx={userId:'00000000-0000-0000-0000-000000096801',env:{LOG_ECONOMY_ENABLED:'true',LOG_EVENT_PROGRESS_ENABLED:'true'}};
const roots=()=>['metal','__proto__'].map(id=>({id,active:true,max_level:3,levels:Array.from({length:3},(_,i)=>({level:i+1,gold_cost:'10',success_rate_bps:rate,materials:[{item_id:'crystal',quantity:'1'}],attributes:[]}))}));
c.srCurrentRoots=()=>{catalogReads++;return clone(roots());};c.parseJsonb=x=>x;c.characterContext=()=>null;
c.readContentConfig=()=>({events:[{event_id:'element_event',version:1,starts_at:new Date(start).toISOString(),ends_at:new Date(now+3600000).toISOString(),
 quests:[{quest_id:'root',type:'element_upgrade',target:10,filters:{elements:['metal']},rewards:{normal:[{type:'resource',id:'gold',amount:1}]}}]}]});
c.readVipProgress=()=>({level:0});c.monetizationMode=()=> 'develop';
c.getActiveRemoteConfig=()=>({version:2,config:{system:{min_app_version:'0.0.0',latest_app_version:'0.0.0'}}});c.getRemoteConfigValue=()=> '0.0.0';c.sweepResourceRuntime=n=>n;
c.mailCombatPrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});c.featurePrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});c.mailPush=()=>assert.fail('No push');
c.eventRecord=()=>assert.fail('Atomic element source must skip legacy eventRecord');
const reset=()=>{state=new Map([
 ['player_profiles/main',{collection:'player_profiles',key:'main',version:'p1',value:{resources:{gold:100,gems:5},stamina:10,level:20,exp:0,elements:{metal:0,wood:2}}}],
 ['player_inventory/items',{collection:'player_inventory',key:'items',version:'i1',value:{items:[{item_id:'crystal',quantity:3},{item_id:'element_enlightenment_charm',quantity:2}]}}]]);receipts.clear();rate=10000;charmMultiplier=1.5;};reset();
const nk={storageRead(refs){return refs.map(r=>state.get(r.collection+'/'+r.key)).filter(Boolean).map(clone);},
 storageWrite(batch){writes++;for(const r of batch)state.set(r.collection+'/'+r.key,{...clone(r),version:'legacy'});return batch;},
 sqlQuery(sql,args){
  if(sql.includes('profile_command_result')){
   assert.equal(args[2],'upgrade_element');const p=receipts.get(args[3]);
   if(p&&JSON.stringify(p.command)!==JSON.stringify(JSON.parse(args[4])))throw Error('OPERATION_CONFLICT');return [{result:p?clone(p.result):null}];
  }
  if(sql.includes('FROM game_items'))return [{attributes:{upgrade_context:'element',success_rate_multiplier:charmMultiplier}}];
  if(sql.includes('commit_profile_event_operation')||sql.includes('commit_profile_operation')){
   if(legacyWinner){state.set('player_item_requests/element:'+args[3],{collection:'player_item_requests',key:'element:'+args[3],value:{element:'metal',use_charm:false,result:legacyWinner}});legacyWinner=null;throw Error('ELEMENT_LEGACY_RECEIPT');}
   if(fail)throw Error('private fixture SQL error');
   commits++;assert.equal(args[2],'upgrade_element');const command=JSON.parse(args[4]),profile=JSON.parse(args[6]),result=JSON.parse(args[7]),extras=JSON.parse(args[8]);
   assert.deepEqual(Object.keys(command).sort(),['element','use_charm']);
   const prior=state.get('player_profiles/main');assert.equal(args[5],prior.version);assert.equal(profile.resources.gold,prior.value.resources.gold-10);
   assert.equal(result.previous_level,Object.prototype.hasOwnProperty.call(prior.value.elements,command.element)?prior.value.elements[command.element]:0);assert.equal(result.new_level,result.previous_level+(result.success?1:0));
   assert.equal(extras.length,1);assert.equal(extras[0].collection,'player_inventory');assert.equal(result.charm_consumed,command.use_charm);
   if(sql.includes('commit_profile_event_operation')){
    const plans=JSON.parse(args[9]);assert.equal(plans.length,command.element==='metal'?1:0);
    if(plans.length)assert.equal(plans[0].changes[0].amount,result.success?1:0);
   }
   state.set('player_profiles/main',{...prior,version:'committed_p'+commits,value:profile});
   state.set('player_inventory/items',{collection:'player_inventory',key:'items',version:'i'+commits,value:extras[0].value});
   receipts.set(args[3],{command,result});return [{result}];
  }
  assert.fail(sql);
 }};
const request={app_version:'1.0.57',element:'metal',use_charm:false,request_id:'root1'},rpc=get('upgradeElement');
const run=(r=request,context=ctx)=>JSON.parse(rpc(context,{},nk,typeof r==='string'?r:JSON.stringify(r)));
const first=run();assert(first.success);assert.equal(first.new_level,1);assert.equal(writes,0);
checks.push('actual_element_planner_commits_gold_material_root_result_and_progress_without_native_writes');
const before={rolls,catalogReads,commits};assert.deepEqual(run(),first);assert.deepEqual({rolls,catalogReads,commits},before);
assert.equal(run({...request,use_charm:true}).code,'OPERATION_CONFLICT');
checks.push('committed_receipt_precedes_catalog_rng_and_changed_charm_intent_conflicts');
const guarded=get('featureGuardedRpc')('upgrade_element',()=>assert.fail('No replay planning'));
assert.deepEqual(JSON.parse(guarded(ctx,{},nk,JSON.stringify(request))),{...first,config_version:2});
checks.push('public_feature_wrapper_replays_receipt_through_version_middleware');
reset();rate=0;random=0;const failed=run({...request,request_id:'failed',use_charm:true});
assert.equal(failed.success,false);assert(failed.attempted&&failed.consumed);assert.equal(failed.new_level,0);assert.equal(failed.profile.resources.gold,90);
assert.equal(failed.inventory.items.find(i=>i.item_id==='element_enlightenment_charm').quantity,1);
const failedRolls=rolls;assert.deepEqual(run({...request,request_id:'failed',use_charm:true}),failed);assert.equal(rolls,failedRolls);
checks.push('zero_probability_consumed_failure_is_one_receipt_debit_charm_and_zero_progress_observation');
reset();fail=true;const bad=run();assert.equal(bad.code,'ECONOMY_UNAVAILABLE');assert(!JSON.stringify(bad).includes('private'));assert.equal(state.get('player_profiles/main').value.resources.gold,100);assert.equal(writes,0);fail=false;
checks.push('adapter_failure_redacted_and_never_falls_back_to_storage');
reset();state.set('player_item_requests/element:root1',{collection:'player_item_requests',key:'element:root1',value:{element:'metal',use_charm:false,result:first}});
c.srCurrentRoots=()=>assert.fail('Legacy receipt precedes current catalog');
assert.deepEqual(run(),{...first,duplicate:true});assert.equal(run({...request,use_charm:true}).code,'OPERATION_CONFLICT');
state.get('player_item_requests/element:root1').value.result={};assert.equal(run().code,'ELEMENT_RECEIPT_INVALID');
c.srCurrentRoots=()=>{catalogReads++;return clone(roots());};
checks.push('legacy_private_receipt_replays_without_second_operation_and_conflicting_or_malformed_intent_denies');
reset();legacyWinner=first;assert.deepEqual(run(),{...first,duplicate:true});assert.equal(writes,0);
checks.push('legacy_winner_after_begin_replays_after_sql_guard_instead_of_second_charge');
reset();for(const invalid of [{...request,element:'all'},{...request,element:'bad/id'},{...request,use_charm:'true'},{...request,request_id:''},'[]','{'])assert(!run(invalid).success);
assert.equal(run(request,{...ctx,env:{LOG_EVENT_PROGRESS_ENABLED:'true'}}).code,'EVENT_PROGRESS_INVALID');
checks.push('strict_c273_intent_and_flag_dependency_fail_before_mutation');
reset();assert(run({...request,request_id:'x'.repeat(128)}).success);
checks.push('gated_request_uses_full_128_character_operation_identity_without_legacy_storage_key_limit');
reset();charmMultiplier='NaN';const beforeBadRate=rolls;
assert.equal(run({...request,use_charm:true}).code,'ELEMENT_CONFIG_INVALID');assert.equal(rolls,beforeBadRate);assert.equal(state.get('player_profiles/main').value.resources.gold,100);
checks.push('nonfinite_charm_catalog_rate_blocks_before_rng_and_persistence');
reset();assert(run({...request,element:'__proto__'}).success);assert.equal(vm.runInContext('Object.prototype.metal',c),undefined);
assert.equal(state.get('player_profiles/main').value.elements['__proto__'],1);
checks.push('legal_reserved_root_id_is_an_own_data_property');
reset();c.eventRecord=()=>{};const legacy=run(request,{userId:ctx.userId,env:{}});assert(legacy.success);assert.equal(writes,1);
checks.push('unflagged_legacy_storage_and_receipt_path_remains_available');
const report={status:'PASS',scope:'actual C273 upgrade planner/adapter and receipt admission; catalog/SQL/Storage unit fixtures',checks,
 artifact_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'tests/test_logging_element.cjs'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
const out=process.argv.indexOf('--output');if(out>=0)fs.writeFileSync(path.resolve(process.argv[out+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS atomic element adapter: '+checks.length+' groups');
