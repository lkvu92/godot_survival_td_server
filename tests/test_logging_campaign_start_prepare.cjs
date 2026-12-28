const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const owner='00000000-0000-0000-0000-000000006501',run='00000000-0000-0000-0000-000000006502';
const request={request_id:'prepared-start',stage_id:'stage_fixture',level_id:'normal',hero_id:'hero_fixture',combat_items_protocol:1,stage_plan_version:1,enemy_catalog_version:'catalog-v1'};
const prepare=get('economyCampaignPrepareStart'),actual=get('prepareStageStart');
function fixture(){
 const f=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context),source=f.state.source;
 f.base.profile.value.stamina=20;f.base.profile.value.resources={gold:100};
 f.base.profile.value.unlocked_stages=[{stage_id:'stage_fixture',unlocked_levels:['normal']}];
 const objects=[f.base.profile,f.base.heroes,f.base.inventory];
 const state={reads:0,prepares:0,disabled:false,prior:null,stale:false,cost:5,broken:false,active:false};
 context.economyMatchStartBegin=()=>state.disabled?null:{scope:'legacy',requestId:request.request_id,prior:state.prior,
  command:{stage_id:request.stage_id,difficulty_id:request.level_id,hero_id:request.hero_id,combat_items_protocol:1,stage_plan_version:1,enemy_catalog_version:'catalog-v1'}};
 context.prepareStageStart=(...args)=>{state.prepares++;return actual(...args);};
 context.parseJsonObject=v=>v||{};context.sweepCombatError=()=>null;context.sweepConfig=()=>({});
 context.progressionReconcileCampaignUnlocks=()=>{};context.progressionReconcileArcModes=()=>{};context.progressionArcModeAllowed=()=>true;
 context.enemyCatalogVersion=()=>request.enemy_catalog_version;
 context.talismanCreateStageRun=()=>({version:'*',run:{run_id:run,stage_id:request.stage_id,difficulty_id:'normal',status:'active',
  started_at_ms:Date.now(),expires_at_ms:Date.now()+7200000,min_win_duration_ms:3000,enemy_catalog_version:'catalog-v1',max_stage_base_exp:6,
  than_luan_snapshot:{PRIVATE:'old lookup'},talisman:{PRIVATE:'old lookup'}}});
 const document=()=>({id:source.stage[0].id,arc_id:source.stage[0].arc_id,display_name:source.stage[0].display_name,
  stage_rules:source.stage[0].stage_rules,waves:source.waves.map(w=>({id:w.wave_id,display_name:w.display_name,entries:clone(w.entries)}))});
 context.campaignRunPlan=()=>{if(state.broken)throw Error('fixture plan error');return get('campaignResolve')(document(),source.framework[0].value,'normal',get('campaignPlanSeed')(run),'catalog-v1');};
 f.nk.__readStaminaLimits=()=>({stamina_max:30});
 const sql=f.nk.sqlQuery;
 f.nk.storageRead=requests=>{state.reads++;return requests.flatMap(r=>{
  if(state.active&&r.collection==='player_stage_runs')return [{collection:r.collection,key:r.key,userId:owner,version:'run-v1',value:{run_id:run,status:'active',expires_at_ms:Date.now()+60000,stage_id:'stage_fixture',difficulty_id:'normal',start_request_id:request.request_id}}];
  const row=objects.find(o=>o.collection===r.collection&&o.key===r.key);if(!row)return [];
  const result=clone(row);if(state.stale&&r.collection==='player_profiles'&&state.reads>3)result.version='changed';return [result];});};
 f.nk.sqlQuery=(query,params)=>{
  if(query==='SELECT arc_id, stage_rules FROM game_stages WHERE id=$1'){
   assert.deepEqual(clone(params),[request.stage_id]);
   return [{arc_id:source.stage[0].arc_id,stage_rules:clone(source.stage[0].stage_rules)}];
  }
  if(query.startsWith('SELECT stamina_cost'))return [{stamina_cost:state.cost}];
  return sql(query,params);
 };
 f.nk.storageWrite=()=>assert.fail('Preparation must not write');context.eventRecord=()=>assert.fail('Preparation must not emit progress');
 return {f,state,objects,call:()=>prepare({userId:owner},f.nk,JSON.stringify(request))};
}
let f=fixture(),before=clone(f.objects),result=f.call();
assert(result.prepared);assert.equal(f.f.state.releaseReads,1);assert.equal(f.state.prepares,1);assert.equal(f.f.state.calls,1);
assert.deepEqual(clone(f.objects),before);assert.equal(result.prepared.profile.value.stamina,15);
assert.equal(result.prepared.snapshot.stamina_cost,5);assert.equal(result.prepared.run.value.run_id,run);
assert.equal(result.prepared.observations[0].type,'stamina_spent');assert.equal(result.prepared.observations[0].amount,5);
assert.equal(JSON.parse(result.response).talisman.item_id,'talisman_1');assert.equal(JSON.parse(result.response).talisman.skill_id,'skill_shared');
assert.equal(result.prepared.run.value.talisman.max_uses,3);assert.deepEqual(clone(result.prepared.run.value.than_luan_snapshot),{});
assert(!JSON.stringify(result).includes('old lookup'));
checks.push('actual_admission_and_coherent_snapshot_form_read_only_cas_bundle_with_frozen_projections');
{
 const cached=fixture(),original=clone(cached.objects),snapshot=context.economyCampaignSnapshot;
 cached.f.nk.__c277Catalog={};
 const captured=result.prepared.snapshot;
 context.economyCampaignSnapshot=(_nk,userId,heroId,profile,heroes,inventory)=>{
  assert.equal(userId,owner);
  assert.equal(heroId,request.hero_id);
  assert.deepEqual(clone([profile,heroes,inventory]),original);
  return clone(captured);
 };
 const create=context.talismanCreateStageRun;
 context.talismanCreateStageRun=(...args)=>{
  assert.equal(args[5].length,3);
  const state=create(...args);
  state.run.domain_snapshot={level:3};
  return state;
 };
 try {
  const planned=cached.call();
  assert.equal(cached.state.reads,1);
  assert.equal(planned.prepared.profile.value.stamina,15);
  assert.equal(planned.prepared.run.value.domain_snapshot.level,3);
  assert.deepEqual(clone(cached.objects),original);
  cached.objects.push({collection:'player_combat_items',key:'active',userId:owner,version:'v1',value:{closed:false}});
  assert.equal(JSON.parse(cached.call().response).success,false);
  assert.equal(cached.state.reads,2);
  cached.state.prior='{"success":true}';
  assert.equal(cached.call().response,cached.state.prior);
  assert.equal(cached.state.reads,2);
 } finally {
  context.economyCampaignSnapshot=snapshot;
  context.talismanCreateStageRun=create;
 }
 checks.push('request_local_inputs_preserve_original_and_recheck_pouch_on_next_start');
}
f=fixture();
f.f.base.profile.value.stamina=30;
f.f.base.profile.value.last_stamina_update=1;
const debitStartedAt=Math.floor(Date.now()/1000);
result=f.call();
assert.equal(result.prepared.profile.value.stamina,25);
assert(result.prepared.profile.value.last_stamina_update>=debitStartedAt);
assert.equal(f.f.base.profile.value.last_stamina_update,1,'Debit clock is only staged in the prepared profile');
checks.push('spending_from_full_sets_regen_clock_in_the_atomic_start_plan');

f=fixture();f.state.prior='{"success":true,"match_session_id":"stored"}';assert.equal(f.call().response,f.state.prior);
assert.equal(f.state.prepares,0);assert.equal(f.state.reads,0);assert.equal(f.f.state.calls,0);
checks.push('committed_receipt_precedes_all_admission_source_and_snapshot_reads');
f=fixture();f.state.disabled=true;assert.equal(f.call(),null);assert.equal(f.state.reads,0);
checks.push('disabled_feature_does_not_prepare_or_read_sources');
f=fixture();f.state.broken=true;assert.equal(JSON.parse(f.call().response).code,'STAGE_CONFIG_INVALID');assert.equal(f.f.state.calls,0);
f=fixture();f.state.active=true;assert.throws(()=>f.call(),/MATCH_START_LEGACY_CONFLICT/);assert.equal(f.f.state.calls,0);
checks.push('admission_failure_and_legacy_active_replay_do_not_create_durable_plan');
f=fixture();f.state.stale=true;assert.throws(()=>f.call(),/PROFILE_VERSION_CONFLICT/);assert.equal(f.f.state.calls,0);
checks.push('profile_change_between_admission_and_source_capture_rejects_before_snapshot');
f=fixture();f.state.cost=4;assert.throws(()=>f.call(),/MATCH_CAMPAIGN_CONTENT_CHANGED/);
checks.push('cost_drift_between_admission_and_snapshot_cannot_change_charge');
f=fixture();const planner=context.campaignRunPlan;context.campaignRunPlan=(...args)=>{const plan=planner(...args);f.f.state.source.waves[0].entries[0].count=4;return plan;};
assert.throws(()=>f.call(),/MATCH_CAMPAIGN_CONTENT_CHANGED/);
checks.push('wave_content_change_between_admission_and_snapshot_fails_closed');
const report={status:'PASS',scope:'real start preparation and snapshot compiler in Node; no session commit or live cutover',checks,
 source_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'nakama/data/modules/resource_rpc.ts',
 'tests/test_logging_campaign_start_prepare.cjs','tests/fixtures/c277_campaign_snapshot.cjs','tests/fixtures/c277_campaign_loadout.cjs','data/progression.json'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
fs.writeFileSync(path.join(root,'docs/reports/C277_CAMPAIGN_START_PREPARE_TESTS.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({status:report.status,checks:checks.length}));
