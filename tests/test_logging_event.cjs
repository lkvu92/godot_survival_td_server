const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','event_service_rpc','feature_unlocks','config_rpc'];
for(const n of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',n+'.js'),'utf8'),context);
const get=n=>vm.runInContext(n,context),clone=x=>JSON.parse(JSON.stringify(x)),checks=[];
const now=Date.parse('2026-11-17T12:00:00+07:00'),start=now-3600000;
context.Date=class extends Date{static now(){return now;}};
const quest={quest_id:'level',type:'user_level_reached',target:2,rewards:{normal:[{type:'resource',id:'gold',amount:7},{type:'stamina',amount:3},{type:'item',id:'crystal',amount:2}],vip:{required_vip:1,grants:[{type:'resource',id:'gold',amount:14}]}}};
let config,stored,receipts=new Map(),commits=0,writes=0,failCommit=false,vip=0;
const reset=()=>{
 config={events:[{event_id:'fixture_event',version:1,starts_at:new Date(start).toISOString(),ends_at:new Date(now+3600000).toISOString(),quests:[{...quest,rewards:{normal:[{type:'resource',id:'gold',amount:99}]}}]},
 {event_id:'fixture_event',version:2,starts_at:new Date(start).toISOString(),ends_at:new Date(now+3600000).toISOString(),quests:[clone(quest)]}]};
 stored=new Map([['player_profiles/main',{collection:'player_profiles',key:'main',version:'p1',value:{resources:{gold:100,gems:100},stamina:10,level:2}}],
 ['player_inventory/items',{collection:'player_inventory',key:'items',version:'i1',value:{items:[]}}]]);
 vip=0;receipts.clear();
};reset();
context.readContentConfig=()=>clone(config);context.characterContext=()=>null;context.parseJsonb=x=>x;
context.getActiveRemoteConfig=()=>({version:2,config:{system:{min_app_version:'0.0.0',latest_app_version:'0.0.0'}}});context.getRemoteConfigValue=()=> '0.0.0';context.sweepResourceRuntime=n=>n;
context.readVipProgress=()=>({level:vip});context.monetizationMode=()=> 'develop';
context.vipScaleRewardGrants=(_nk,g)=>clone(g);context.staminaClamp=(_nk,n)=>Math.min(n,200);
context.mailCombatPrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});context.featurePrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});
context.mailPush=()=>assert.fail('Unexpected push');
const owner='00000000-0000-0000-0000-000000096601',ctx={userId:owner,env:{LOG_ECONOMY_ENABLED:'true'}};
const nk={sqlQuery(sql,args){
 if(sql.includes('profile_command_result')){
  assert.equal(args[0],owner);assert.equal(args[1],'legacy');assert.equal(args[2],'event_claim');
  const p=receipts.get(args[3]);if(p&&JSON.stringify(p.command)!==JSON.stringify(JSON.parse(args[4])))throw Error('OPERATION_CONFLICT');
  return [{result:p?clone(p.result):null}];
 }
 if(sql.includes('commit_event_operation')){
  commits++;if(failCommit)throw Error('private fixture failure with SQL details');
  const command=JSON.parse(args[3]),response=JSON.parse(args[6]),extras=JSON.parse(args[7]),marker=JSON.parse(args[8]),window=JSON.parse(args[9]);
  assert.equal(args[4],'p1');assert.equal(command.version,2);assert.equal(marker.collection,'player_event_progress');
  assert.equal(marker.key,'fixture_event_v2_'+start);assert.equal(extras.length,1);assert.equal(extras[0].collection,'player_inventory');
  assert.equal(window.starts_at_ms,start);assert.equal(window.ends_at_ms,now+3600000);
  assert.equal(response.event_version,2);assert.equal(response.profile.resources.gold,vip?114:107);assert.equal(response.profile.stamina,vip?10:13);
  const before=stored.get(marker.collection+'/'+marker.key);
  if(before){assert.deepEqual(marker.value.progress,before.value.progress);assert.deepEqual(marker.value.processed_receipts,before.value.processed_receipts);}
  stored.set('player_profiles/main',{collection:'player_profiles',key:'main',version:'p2',value:JSON.parse(args[5])});
  stored.set('player_inventory/items',{collection:'player_inventory',key:'items',version:'i2',value:extras[0].value});
  stored.set(marker.collection+'/'+marker.key,{collection:marker.collection,key:marker.key,version:'e2',value:marker.value});
  receipts.set(args[2],{command,result:response});return [{result:response}];
 }
 if(sql.includes('FROM game_items'))return [{id:'crystal'}];
 assert.fail(sql);
 },storageRead(refs){return refs.map(r=>stored.get(r.collection+'/'+r.key)).filter(Boolean).map(clone);},
 storageWrite(batch){writes++;for(const w of batch)stored.set(w.collection+'/'+w.key,{...clone(w),version:'legacy'});return batch.map(w=>({collection:w.collection,key:w.key,version:'legacy'}));}};
const request={app_version:'1.0.57',event_id:'fixture_event',version:2,occurrence_id:String(start),quest_id:'level',track:'normal',request_id:'claim1'};
const run=(body=request,c=ctx)=>JSON.parse(get('eventClaim')(c,{},nk,typeof body==='string'?body:JSON.stringify(body)));
const first=run();assert(first.success);assert.equal(first.profile.resources.gold,107);assert.equal(commits,1);assert.equal(writes,0);
checks.push('version_exact_campaign_reward_planner_dispatches_atomic_profile_inventory_marker_without_storage_write');
context.readContentConfig=()=>assert.fail('No replay config');context.readVipProgress=()=>assert.fail('No replay VIP');
vm.runInContext('Math.random=function(){throw Error("No replay RNG")}',context);
assert.deepEqual(run(),first);assert.equal(run({...request,version:1}).code,'OPERATION_CONFLICT');
const guarded=get('featureGuardedRpc')('event_claim',()=>assert.fail('No replay business handler'));
assert.deepEqual(JSON.parse(guarded(ctx,{},nk,JSON.stringify(request))),{...first,config_version:2});
checks.push('receipt_precedes_campaign_vip_rng_and_versioned_intent_conflicts_with_guarded_replay');
context.readContentConfig=()=>clone(config);context.readVipProgress=()=>({level:vip});
assert(!run({...request,request_id:'alias'}).success);assert.equal(commits,1);
checks.push('new_id_for_claimed_quest_cannot_plan_another_grant');
reset();let won=false;context.readContentConfig=()=>{if(!won){won=true;receipts.set('race',{command:{event_id:request.event_id,version:2,occurrence_id:String(start),quest_id:'level',track:'normal'},result:first});}return {events:[]};};
assert.deepEqual(run({...request,request_id:'race'}),first);context.readContentConfig=()=>clone(config);
checks.push('winner_between_begin_and_business_failure_replays_original_result');
reset();failCommit=true;const failed=run();assert.equal(failed.code,'ECONOMY_UNAVAILABLE');assert(!JSON.stringify(failed).includes('private'));
assert.equal(stored.get('player_profiles/main').value.resources.gold,100);assert.equal(writes,0);failCommit=false;
checks.push('late_commit_error_redacted_without_storage_fallback_or_local_grant');
reset();const raw={event_id:'fixture_event',version:2,occurrence_id:String(start),progress:{unrelated:9},claimed:{other:{normal:true}},processed_receipts:Array.from({length:201},(_,i)=>'r'+i)};
stored.set('player_event_progress/fixture_event_v2_'+start,{collection:'player_event_progress',key:'fixture_event_v2_'+start,version:'e1',value:raw});
assert(run().success);assert.equal(stored.get('player_event_progress/fixture_event_v2_'+start).value.processed_receipts.length,201);
checks.push('raw_marker_progress_claims_and_receipts_preserved_without_legacy_200_entry_normalization');
reset();vip=1;const preferred=run();assert(preferred.success);assert.equal(preferred.track,'vip');
reset();
const priorCommits=commits,priorWrites=writes,denied=run({...request,track:'vip'});
assert.strictEqual(denied.success,false);
assert.equal(denied.code,'VIP_REQUIRED');
assert.equal(commits,priorCommits);
assert.equal(writes,priorWrites);
assert.equal(receipts.size,0);
assert.equal(stored.get('player_profiles/main').value.resources.gold,100);
vip=1;
const accepted=run({...request,track:'vip'});
assert(accepted.success && accepted.track==='vip');
vip=0;
assert.deepEqual(run({...request,track:'vip'}),accepted);
assert.equal(commits,priorCommits+1);
checks.push('server_selects_vip_for_normal_request_and_denies_ineligible_vip_without_grant');
reset();for(const invalid of [{...request,request_id:''},{...request,event_id:'bad/id'},{...request,quest_id:''},
 {...request,version:0},{...request,version:true},{...request,version:'2'},{...request,occurrence_id:'01'},{...request,track:'other'},'[]','{'])assert(!run(invalid).success);
checks.push('strict_request_identity_types_track_and_json_reject_before_mutation');
reset();config.events[1].quests[0].quest_id='__proto__';
assert(run({...request,quest_id:'__proto__'}).success);
assert.equal(vm.runInContext('Object.prototype.normal',context),undefined);
assert.deepEqual(stored.get('player_event_progress/fixture_event_v2_'+start).value.claimed['__proto__'],{normal:true});
checks.push('literal_reserved_quest_key_does_not_mutate_object_prototype_or_disappear_from_marker');
reset();const legacy=run(request,{userId:owner,env:{}});assert(legacy.success);assert.equal(legacy.event_version,2);assert.equal(writes,1);
checks.push('unflagged_legacy_batch_preserves_reward_and_accepts_explicit_version');
const report={status:'PASS',scope:'actual event claim planner/dispatcher and guarded receipt; SQL/config/storage unit fixtures',checks,
 artifact_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'tests/test_logging_event.cjs'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
const out=process.argv.indexOf('--output');if(out>=0)fs.writeFileSync(path.resolve(process.argv[out+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS atomic event adapter: '+checks.length+' groups');
