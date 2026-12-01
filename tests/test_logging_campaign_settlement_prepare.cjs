const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build/resource_rpc.js'),'utf8'),context);
const get=n=>vm.runInContext(n,context),clone=x=>JSON.parse(JSON.stringify(x)),prepare=get('economyCampaignPrepareSettlement');
const checks=[],owner='00000000-0000-0000-0000-000000000281',run='00000000-0000-0000-0000-000000000282',match='00000000-0000-0000-0000-000000000283';
let calls=0,request,plan;
context.economyHeroObject=get('economyMatchObject');
function reset(){calls=0;request={matchId:match,scope:'legacy',prior:null,report:{run_id:run,stage_id:'stage',difficulty_id:'normal'},
 snapshot:{snapshot_version:3,reward_rules:{version:2},settlement_inputs:{version:2}}};
 plan={response:JSON.stringify({success:true}),observations:[{type:'stage_clear',amount:1,context:{},ref_id:run}],leaderboardProfile:{level:2},writes:Object.entries({player_profiles:'main',player_heroes:'states',player_inventory:'items',player_stage_runs:'active'}).map(([collection,key])=>({collection,key,userId:owner,version:'v1',value:collection==='player_stage_runs'?{run_id:run,match_session_id:match,stage_id:'stage',difficulty_id:'normal',status:'settled'}:{level:2}}))};}
context.economyMatchSettlementBegin=()=>request;
context.economyMatchSettlementReplay=()=>context.economyMatchSettlementBegin()?.prior||null;
context.prepareStageSettlement=()=>{calls++;return plan;};
const nk={storageWrite(){assert.fail('no Storage commit');},sqlExec(){assert.fail('no SQL mutation');}};
reset();request=null;assert.equal(prepare({userId:owner},nk,'{}'),null);assert.equal(calls,0);
reset();request.prior='{"success":true,"receipt":"committed"}';request.snapshot={};
assert.equal(prepare({userId:owner},nk,'{}').response,request.prior);assert.equal(calls,0);
checks.push('disabled_and_committed_receipt_skip_new_policy_and_business_planner');
for(const change of [x=>x.snapshot.snapshot_version=2,x=>x.snapshot.reward_rules.version=1,x=>x.snapshot.settlement_inputs.version=1]){
 reset();change(request);assert.throws(()=>prepare({userId:owner},nk,'{}'),/MATCH_SNAPSHOT_VERSION_CONFLICT/);assert.equal(calls,0);
}
checks.push('new_preparation_requires_complete_modern_snapshot_policy');
reset();plan.response='{"success":false,"code":"ITEM_RESULT_REJECTED"}';plan.writes=[];
assert.deepEqual(clone(prepare({userId:owner},nk,'{}')),{response:plan.response});
checks.push('business_admission_failure_has_no_commit_bundle');
reset();let lookups=0;plan.response='{"success":false}';
context.economyMatchSettlementBegin=()=>{lookups++;return lookups===1?request:{...request,prior:'{"success":true,"winner":true}'};};
assert.equal(JSON.parse(prepare({userId:owner},nk,'{}').response).winner,true);assert.equal(calls,1);assert.equal(lookups,2);
context.economyMatchSettlementBegin=()=>request;
checks.push('concurrent_committed_winner_between_begin_and_business_read_replays_without_replanning');
for(const change of [x=>x.writes.pop(),x=>x.writes.push(clone(x.writes[0])),x=>x.writes[0].userId='other',
 x=>x.writes[0].key='other',x=>x.writes[0].version='*',x=>x.writes[0].version='',x=>x.writes[0].collection='other',
 x=>x.writes[3].value.run_id='other',x=>x.writes[3].value.match_session_id='other',x=>x.writes[3].value.status='active']){
 reset();change(plan);assert.throws(()=>prepare({userId:owner},nk,'{}'),/INVALID_SETTLEMENT_BUNDLE/);
}
checks.push('partial_duplicate_foreign_owner_wildcard_and_mixed_route_bundles_reject_before_commit');
reset();const result=prepare({userId:owner},nk,'{}');assert.equal(calls,1);
assert.equal(result.prepared.extraWrites.length,3);assert.equal(result.prepared.profile.collection,'player_profiles');
assert(result.prepared.extraWrites.every(x=>x.expected_version==='v1'&&!('userId' in x)&&!('key' in x)));
assert.equal(JSON.parse(result.response).match_session_id,match);assert.equal(JSON.parse(result.response).run_id,run);
assert.strictEqual(result.prepared.observations,plan.observations);assert.strictEqual(result.prepared.leaderboardProfile,plan.leaderboardProfile);
checks.push('valid_plan_converts_exact_cas_writes_and_retains_deferred_observations_without_committing');
const commit=get('economyCampaignCommitSettlement');let eventReads=0,commits=0,captured;
context.eventPrepareProgressPlans=(_ctx,_nk,p,triggers)=>{eventReads++;captured={profile:p,triggers};return [{key:'planned'}];};
let capturedShadow,capturedSettlement;
context.economyMatchSettlementCommit=(_ctx,_nk,_request,_decision,_version,_profile,_response,_writes,eventPlans,shadow)=>{
  commits++;assert.deepEqual(clone(eventPlans),[{key:'planned'}]);capturedShadow=shadow;
  capturedSettlement=clone({decision:_decision,version:_version,profile:_profile,response:_response,writes:_writes,eventPlans});
  return '{"success":true}';
};
context.eventRecord=()=>assert.fail('No legacy callback');
const enabled={userId:owner,env:{LOG_EVENT_PROGRESS_ENABLED:'true'}};
assert.equal(commit(enabled,nk,{response:'receipt'},'accepted'),'receipt');assert.equal(eventReads,0);
request.prior='receipt';assert.equal(commit({userId:owner},nk,result,'accepted'),'receipt');assert.equal(eventReads,0);
request.prior=null;assert.throws(()=>commit({userId:owner},nk,result,'accepted'),/EVENT_PROGRESS_INVALID/);assert.equal(commits,0);
assert.equal(JSON.parse(commit(enabled,nk,result,'accepted')).success,true);assert.equal(eventReads,1);assert.equal(commits,1);
assert.equal(capturedShadow,undefined);
assert.strictEqual(captured.profile,result.prepared.profile.value);assert.deepEqual(clone(captured.triggers),[{type:'stage_clear',amount:1,context:{}}]);
checks.push('atomic_commit_receipt_first_then_requires_flag_builds_trusted_observations_and_uses_event_sql_without_legacy_callback');
assert.throws(()=>commit(enabled,nk,result,'rejected'),/REJECTED_REWARD/);
let attempts=0;context.economyMatchSettlementBegin=()=>({...request,prior:++attempts===1?null:'winner-receipt'});
context.eventPrepareProgressPlans=()=>{throw Error('EVENT_CONFIG_CHANGED');};
assert.equal(commit(enabled,nk,result,'accepted'),'winner-receipt');assert.equal(commits,1);
context.economyMatchSettlementBegin=()=>request;
assert.throws(()=>commit(enabled,nk,result,'accepted'),/EVENT_CONFIG_CHANGED/);assert.equal(commits,1);
checks.push('event_config_failure_rechecks_concurrent_receipt_and_otherwise_blocks_new_mutation');
request.waveObservation={version:1,verdict:'flagged',reason_codes:['KILL_TOTAL_MISMATCH']};
context.eventPrepareProgressPlans=()=>[{key:'planned'}];
const shadowEnabled={...enabled,env:{...enabled.env,LOG_CAMPAIGN_WAVE_SHADOW_ENABLED:'true'}};
assert.equal(JSON.parse(commit(shadowEnabled,nk,result,'accepted')).success,true);
assert.strictEqual(capturedShadow,request.waveObservation);
checks.push('shadow_is_opt_in_and_is_forwarded_separately_from_event_plans');
const shadowSettlement=capturedSettlement;
for(const env of [enabled.env,{...shadowEnabled.env,LOG_CAMPAIGN_WAVE_SHADOW_ENABLED:'false'}]){
  assert.equal(JSON.parse(commit({...enabled,env},nk,result,'accepted')).success,true);
  assert.equal(capturedShadow,undefined);
  assert.deepEqual(capturedSettlement,shadowSettlement);
}
assert.equal(shadowSettlement.decision,'accepted');
checks.push('disabling_observation_preserves_flagged_run_reward_and_authoritative_decision');
const sources=['nakama/data/modules/resource_rpc.ts','nakama/data/modules/build/resource_rpc.js','tests/test_logging_campaign_settlement_prepare.cjs'];
fs.writeFileSync(path.join(root,'docs/reports/C277_SETTLEMENT_PREPARE_TESTS.json'),JSON.stringify({status:'PASS',scope:'composition/admission boundaries; actual planner covered separately',checks,
 source_sha256:Object.fromEntries(sources.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex')]))},null,2)+'\n');
console.log('PASS C277 settlement preparation: '+checks.length+' groups');
