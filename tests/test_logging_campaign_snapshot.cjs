const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const build=get('economyCampaignSnapshot'),owner='00000000-0000-0000-0000-000000006501';
const fixture=()=>require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);
context.getRemoteConfigValue=()=>assert.fail('No live remote config lookup permitted');
let f=fixture(),snapshot=f.run(),saved=JSON.stringify(snapshot);
assert.equal(f.state.calls,1);assert.equal(snapshot.wave_inputs.total_exp,6);assert.equal(snapshot.reward_rules.max_base_exp,6);
assert.equal(snapshot.reward_rules.exp_multiplier,3);assert.equal(snapshot.stamina_cost,5);assert.equal(snapshot.min_win_duration_ms,3000);
assert.equal(snapshot.hero_inputs.hero_id,'hero_fixture');assert.equal(snapshot.rule_version,'campaign-v3:1:catalog-v1');
assert.equal(snapshot.combat_leveling.max_level,50);assert.equal(snapshot.hero_inputs.leveling.max_hero_level,3);
checks.push('one_statement_compiles_loadout_wave_reward_and_admitted_release_with_no_live_config_fallback');
f.state.source.release[0].rules.stage_sweep.grades[0].multiplier=.5;f.state.source.waves[0].entries[0].count=99;
f.state.source.loadout[0].catalog.heroes[0].attributes.atk=999;assert.equal(JSON.stringify(snapshot),saved);
checks.push('compiled_snapshot_detaches_from_all_source_families');
f=fixture();f.state.binary=true;assert.deepEqual(clone(f.run()),clone(snapshot));
checks.push('native_binary_jsonb_aggregate_roundtrip');
for(const mutate of [x=>x.state.limit=true,x=>x.state.source.loadout[0].catalog_limit=true,
 x=>x.state.source.waves=[],x=>x.state.source.waves=Array(101).fill(x.state.source.waves[0]),
 x=>x.state.source.catalog_state[0].version='changed',x=>x.state.source.framework[0].value.catalog_version='changed',
 x=>x.state.source.release=[],x=>delete x.state.source.release[0].rules.stage_sweep,
 x=>x.state.source.difficulty[0].stamina_cost=-1,x=>x.state.source.extra='PRIVATE']){
 f=fixture();mutate(f);assert.throws(()=>f.run());
}
checks.push('wire_and_inner_limits_missing_sources_changed_content_release_and_cost_reject');
f=fixture();f.state.source.release[0].rules.stage_sweep.grades[0].multiplier=.9;
const changed=f.run();assert.equal(changed.reward_rules.grades[0].multiplier,.9);
checks.push('reward_compiler_uses_explicit_captured_release_rules');
const read=get('economyCampaignReadSnapshot');
assert.deepEqual(clone(read(Array.from(Buffer.from(saved)))),clone(snapshot));
const reorder=x=>Array.isArray(x)?x.map(reorder):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).reverse().map(([k,v])=>[k,reorder(v)])):x;
assert.deepEqual(clone(read(reorder(snapshot))),clone(snapshot));
checks.push('stored_complete_snapshot_binary_and_key_order_roundtrip_without_current_config');
assert.equal(snapshot.snapshot_version,3);assert.equal(snapshot.settlement_inputs.stamina.stamina_max,100);
for(const mutate of [x=>delete x.settlement_inputs,x=>x.settlement_inputs.stamina.stamina_max=201,x=>x.settlement_inputs.boosts.exp={multiplier:6,expires_at_ms:10},x=>x.settlement_inputs.extra=1]){const bad=clone(snapshot);mutate(bad);assert.throws(()=>read(bad),/MATCH_SNAPSHOT_INVALID/);}
checks.push('v3_requires_bounded_stamina_boost_block_and_legacy_v1_v2_do_not_synthesize_it');
const legacy=clone(snapshot);legacy.snapshot_version=1;legacy.rule_version='campaign-v1:1:catalog-v1';delete legacy.combat_leveling;delete legacy.settlement_inputs;
assert.equal(read(legacy).combat_leveling,undefined);
const v2=clone(snapshot);v2.snapshot_version=2;v2.rule_version='campaign-v2:1:catalog-v1';delete v2.settlement_inputs;assert.equal(read(v2).settlement_inputs,undefined);
const missing=clone(snapshot);delete missing.combat_leveling;assert.throws(()=>read(missing));
const invalid=clone(snapshot);invalid.combat_leveling.exp_required[0]=0;assert.throws(()=>read(invalid));
checks.push('v2_requires_combat_rules_and_v1_read_does_not_invent_them');
const curve=get('combatLevelingValue')(snapshot.combat_leveling),old=[25,35,50,70,95,125,160,205,255,315,385,465,560,670,800,950,1120,1310,1520];
let expected=old.at(-1);
for(let level=1;level<50;level++){
 expected=level<=old.length?old[level-1]:Math.floor(expected*1.25+.5);
 assert.equal(curve.exp_required[level-1],expected,'preserved combat threshold '+level);
}
for(const bad of [null,{version:1,max_level:2,exp_required:[0,0]},{version:1,max_level:2,exp_required:[1,1]},
 {version:1,max_level:2,exp_required:[1.5,0]},{version:1,max_level:2,exp_required:[true,0]},
 {version:1,max_level:2,exp_required:[1,0],extra:1}])assert.throws(()=>get('combatLevelingValue')(bad));
curve.exp_required[0]=999;assert.equal(snapshot.combat_leveling.exp_required[0],25);
checks.push('combat_curve_preserves_all_49_historical_thresholds_rejects_bad_rules_and_is_detached');
for(const mutate of [x=>delete x.reward_rules,x=>x.source_versions.player_heroes='other',x=>x.law_inputs.profile_version='other',
 x=>x.law_inputs.user_level=2,x=>x.equipment_inputs.version=1,x=>x.wave_inputs.run_id='00000000-0000-0000-0000-000000006502',
 x=>x.reward_rules.max_base_exp=7,x=>x.reward_rules.arc_id='other',x=>x.min_win_duration_ms=4,
 x=>x.config_version=2,x=>x.rule_version='other',x=>x.extra=1]){
 const bad=clone(snapshot);mutate(bad);assert.throws(()=>read(bad),/MATCH_SNAPSHOT_INVALID/);
}
checks.push('partial_and_cross_mixed_blocks_versions_route_exp_time_and_release_reject');
context.characterContext=()=>null;
const ctx={userId:owner,env:{LOG_MATCH_SESSIONS_ENABLED:'true',LOG_ECONOMY_ENABLED:'true'}};
const reportInput={run_id:owner,stage_id:'stage_fixture',difficulty_id:'normal',hero_id:'hero_fixture',won:true,base_exp:6,killed_enemies:3,objective_hp_ratio:1};
const corrupted=clone(snapshot);corrupted.reward_rules.max_base_exp=7;
let queries=[];
const nk={sqlQuery(sql,params){
  queries.push(sql);
  assert(sql.includes('profile_settlement_result(match_id'));
  assert(sql.includes('FROM log_economy.match_session'));
  assert.equal(JSON.parse(params[3]).run_id,owner);
  return [{match_id:owner,snapshot:corrupted,rule_version:snapshot.rule_version,
    receipt:JSON.stringify({success:true,match_session_id:owner})}];
}};
const begin=get('economyMatchSettlementBegin');
assert(JSON.parse(begin(ctx,nk,JSON.stringify(reportInput)).prior).success);assert.equal(queries.length,1);
const pending=(value,version,receipt)=>({sqlQuery(){return [{match_id:owner,snapshot:value,rule_version:version,receipt}];}});
assert.throws(()=>begin(ctx,pending(corrupted,snapshot.rule_version,'null'),JSON.stringify(reportInput)),/MATCH_SNAPSHOT_INVALID/);
assert.throws(()=>begin(ctx,pending(snapshot,'wrong','null'),JSON.stringify(reportInput)),/MATCH_SNAPSHOT_INVALID/);
assert.throws(()=>begin(ctx,pending(snapshot,snapshot.rule_version,undefined),JSON.stringify(reportInput)),/MATCH_RECEIPT_INVALID/);
checks.push('settlement_receipt_precedes_full_admission_but_unsettled_corruption_and_rule_mismatch_reject');
let commits=0;const start=get('economyMatchStartCommit'),command={scope:'legacy',requestId:'fixture',command:{hero_id:'hero_fixture',stage_id:'stage_fixture',difficulty_id:'normal',enemy_catalog_version:'catalog-v1'}};
const startNk={sqlQuery(){commits++;return [{result:{success:true,match_session_id:owner}}];}};
assert(JSON.parse(start(ctx,startNk,command,snapshot,snapshot.rule_version,3600,'p-v1',{level:3},{},'*',{})).success);
assert.throws(()=>start(ctx,startNk,command,snapshot,'wrong',3600,'p-v1',{level:3},{},'*',{}),/MATCH_SNAPSHOT_INVALID/);
assert.equal(commits,1);
checks.push('start_rule_identity_admission_precedes_sql');
{
 const calls=[];
 const sql={sqlQuery(statement,params){calls.push([statement,clone(params)]);return [{result:{success:true,match_session_id:owner}}];}};
 const response={success:true,wave_pack_ref:'a'.repeat(64),label:'Thử nghiệm'};
 const commit=(receipt,version='p-v1')=>start(ctx,sql,command,snapshot,snapshot.rule_version,3600,version,
  {level:3},receipt,'*',{run_id:snapshot.run_id},[],true);
 commit(response);
 commit(JSON.stringify(response));
 assert.deepStrictEqual(calls[0],calls[1]);
 assert(calls[0][0].includes('start_profile_session_events_ref'));
 assert.deepStrictEqual(JSON.parse(calls[1][1][9]),response);
 assert.throws(()=>commit(JSON.stringify(response),'stale-version'),/MATCH_SNAPSHOT_INVALID/);
 assert.throws(()=>commit('{'),/JSON|Unexpected/);
 assert.equal(calls.length,2);
 checks.push('trusted_start_preserves_sql_parameters_and_rejects_stale_profile');
}
const jsonbSize=get('economyCampaignJsonbSize');
const utf8Size=get('economyCampaignUtf8Size');
for(const length of [1023,1024,1025,524275,524276,524277]){
 const text='x'.repeat(length);
 assert.equal(utf8Size(text),length);
 assert.equal(jsonbSize({value:text}),length+13);
}
for(const text of ['Việt Nam 🎯'.repeat(512),'\x00a\x7f\u0080\u07ff\u0800'.repeat(512),'😀'+'a'.repeat(8192)+'中']){
 assert.equal(utf8Size(text),Buffer.byteLength(text));
 assert.equal(jsonbSize(text),Buffer.byteLength(JSON.stringify(text)));
}
for(const text of ['\ud800'+'a'.repeat(2048)+'\udc00','a'.repeat(2048)+'\ud800','\udc00'+'a'.repeat(2048)])
 assert.throws(()=>utf8Size(text),/MATCH_REWARD_RULES_INVALID/);
for(const n of [0,-0,1e-6,-1e-6,1e20,-1e20,999999999999999900000])
 assert.equal(jsonbSize(n),JSON.stringify(n).length);
for(const n of [NaN,Infinity,-Infinity])assert.throws(()=>jsonbSize({n}),/MATCH_CAMPAIGN_SOURCE_INVALID/);
for(const [value,expected] of [[{},2],[[],2],[{a:1,b:[2,3]},21],['Tiếng Việt',Buffer.byteLength(JSON.stringify('Tiếng Việt'))],
 [1e21,22],[1e-7,9],[-1.23e-7,12],[1e100,101],[5e-324,326]])assert.equal(jsonbSize(value),expected);
assert.equal(jsonbSize({value:'x'.repeat(262131)}),262144);
assert.equal(jsonbSize({value:'x'.repeat(262132)}),262145);
checks.push('jsonb_storage_budget_counts_utf8_separators_exponents_and_exact_boundary');
f=fixture();
const entry=clone(f.state.source.waves[0].entries[0]);
// C287 raised the transient snapshot cap to 512 KiB before packing. The old
// 100-wave/20-entry fixture is only 412,093 jsonb bytes and is now valid.
// Keep 100 valid waves and 9,000 enemies, but exceed the current byte cap.
f.state.source.waves=Array.from({length:100},(_,wave)=>({wave_id:'wave_'+wave,wave_index:wave+1,display_name:'Wave',
 entries:Array.from({length:30},(_,index)=>({...clone(entry),id:'entry_'+wave+'_'+index}))}));
assert.throws(()=>f.run(),/MATCH_CAMPAIGN_SOURCE_LIMIT/);
checks.push('valid_large_wave_source_rejects_before_returning_unstorable_snapshot');
const resume=get('economyMatchProgressionResume'),resumeResult={success:true,match_id:owner,revision:1,
 state:{version:1,level:2,exp:0,earned_choices:1},snapshot,rule_version:snapshot.rule_version,expires_at_ms:4102444800000};
let readCalls=0;
const resumeNk={sqlQuery(sql,params){readCalls++;assert(sql.includes('read_match_progression($1::uuid,$2::uuid,$3)'));
 assert.deepEqual(clone(params),[owner,owner,'legacy']);return [{result:Array.from(Buffer.from(JSON.stringify(resumeResult)))}];},
 storageRead(){assert.fail('No live Storage read')},storageWrite(){assert.fail('No Storage mutation')},sqlExec(){assert.fail('No write')}};
assert.deepEqual(JSON.parse(resume(ctx,resumeNk,owner)),clone(resumeResult));
assert.equal(readCalls,1);
checks.push('owned_resume_uses_one_parameterized_read_and_admits_native_frozen_snapshot_without_current_config');
const initialResume={...resumeResult,revision:0,state:{version:1,level:1,exp:0,earned_choices:0}};
assert.equal(JSON.parse(resume(ctx,{sqlQuery(){return [{result:initialResume}]}},owner)).revision,0);
for(const mutate of [r=>r.match_id='00000000-0000-0000-0000-000000006502',r=>r.revision=4097,
 r=>r.expires_at_ms=true,r=>r.rule_version='wrong',r=>r.snapshot.combat_leveling.exp_required[0]=0,
 r=>r.state.exp=snapshot.combat_leveling.exp_required[1],r=>r.revision=0,r=>r.extra=1]){
 const bad=clone(resumeResult);mutate(bad);
 assert.throws(()=>resume(ctx,{sqlQuery(){return [{result:bad}]}},owner));
}
assert.throws(()=>resume(ctx,{sqlQuery(){return [{result:'x'.repeat(270337)}]}},owner));
const receiptLimit=589824, oversizeResume=clone(resumeResult);
const doc=oversizeResume.snapshot.wave_inputs.document;
doc.display_name='';
const padding=receiptLimit-Buffer.byteLength(JSON.stringify(oversizeResume),'utf8');
doc.display_name='漢'.repeat(Math.floor(padding/3))+'x'.repeat(padding%3);
assert.equal(get('economyCampaignJsonSize')(oversizeResume),receiptLimit);
assert.throws(()=>resume(ctx,{sqlQuery(){return [{result:oversizeResume}]}},owner),/MATCH_SNAPSHOT_INVALID/);
doc.display_name+='x';
assert.equal(get('economyCampaignJsonSize')(oversizeResume),receiptLimit+1);
assert.throws(()=>resume(ctx,{sqlQuery(){return [{result:oversizeResume}]}},owner),/MATCH_RECEIPT_INVALID/);
assert.throws(()=>resume(ctx,{sqlQuery(){return [{result:JSON.stringify(oversizeResume)}]}},owner),/MATCH_RECEIPT_INVALID/);
assert.throws(()=>resume({...ctx,env:{}},resumeNk,owner),/MATCH_FEATURE_UNAVAILABLE/);
assert.equal(readCalls,1);
checks.push('resume_rejects_corrupt_identity_curve_state_revision_transport_and_disabled_flags');
const report={status:'PASS',scope:'single-statement campaign snapshot compiler and private stored resume admission; no handler or envelope cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
 'tests/test_logging_campaign_snapshot.cjs','tests/fixtures/c277_campaign_loadout.cjs','data/progression.json'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['actual campaign handler/client routing','complete in-match progression and mode envelope verdict','production load/mobile/shadow/retention acceptance']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS coherent campaign snapshot: '+checks.length+' groups');
