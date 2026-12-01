const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','enemy_catalog_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const build=get('economyCampaignWaveInputs'),read=get('economyCampaignReadWaveInputs'),run='00000000-0000-0000-0000-000000006501';
function fixture(){
 const framework=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8').replace(/^\uFEFF/,'')).enemy_framework;
 const rules=clone(get('campaignDefaults')());rules.element_rates={metal:100,wood:0,water:0,fire:0,earth:0};rules.campaign_arc_order=1;
 rules.progression={start_wave:1,every:1,level_step:1,max_bonus:2};
 const document={id:'stage_fixture',arc_id:'arc_fixture',display_name:'Fixture',stage_rules:rules,waves:[{id:'wave_1',display_name:'Wave',entries:[
  {id:'entry_1',species_id:'stone_ape',count:3,level:1,exp:2,interval:1,start_delay:0,boss:false,
   skills:[{skill_id:'metal_strike',level:1}],difficulty_overrides:{legend:{level:3,skills:[{skill_id:'metal_burst',level:2}]}}}]}]};
 return {document,framework};
}
let f=fixture(),block=build(f.document,f.framework,'legend',run,'catalog-v1'),saved=JSON.stringify(block);
assert.equal(block.total_count,3);assert.equal(block.total_exp,6);
assert.deepEqual(Object.keys(block.framework.species),['stone_ape']);assert(block.framework.skill_atlas.metal_burst&&block.framework.skill_atlas.metal_strike);
assert(!block.framework.skill_atlas.water_strike);
const resolved=get('campaignResolve')(block.document,block.framework,block.difficulty_id,block.seed,block.content_version);
assert.equal(resolved.stage.waves[0].entries[0].level,4);assert.equal(resolved.stage.waves[0].entries[0].skills[0].level,2);
checks.push('existing_c269_resolver_preserves_difficulty_progression_exp_and_referenced_catalog');
let priorSeed=269;for(const char of run)priorSeed=(Math.imul(priorSeed,31)+char.charCodeAt(0))>>>0;
assert.equal(block.seed,priorSeed);assert.equal(get('campaignPlanSeed')(run),priorSeed);
vm.runInContext('Math.random=function(){throw Error("Unseeded RNG")}',context);
assert.deepEqual(clone(read(block)),clone(block));
checks.push('shared_run_seed_matches_previous_algorithm_and_no_unseeded_rng');
f.document.waves[0].entries[0].count=999;f.framework.species.stone_ape.base_attributes.hp=999;
assert.equal(JSON.stringify(block),saved);assert.deepEqual(clone(read(Array.from(Buffer.from(saved)))),clone(block));
checks.push('detached_document_catalog_and_native_jsonb_byte_roundtrip');
const reorder=x=>Array.isArray(x)?x.map(reorder):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).reverse().map(([k,v])=>[k,reorder(v)])):x;
assert.deepEqual(clone(read(reorder(block))),clone(block));
checks.push('jsonb_key_order_independent_stored_resolution');
for(const change of [x=>x.total_count++,x=>x.total_exp++,x=>x.seed++,x=>x.stage_id='other',x=>x.difficulty_id='other',
 x=>delete x.framework.skill_atlas.metal_burst,x=>x.document.waves[0].entries[0].count=1001,
 x=>x.framework.species.stone_ape.base_attributes.hp=Infinity,x=>x.extra='PRIVATE']){
 const bad=clone(block);change(bad);assert.throws(()=>read(bad),/MATCH_WAVE_INPUTS_/);
}
checks.push('tampered_identity_totals_seed_catalog_and_source_bounds_reject');
f=fixture();const entry=f.document.waves[0].entries[0];delete entry.difficulty_overrides;delete entry.skills;
entry.loadout_template_id='template_fixture';f.framework.loadout_templates.template_fixture={metal:[{skill_id:'metal_strike',level:1}]};
const templated=build(f.document,f.framework,'normal',run,'catalog-v1');
assert.equal(templated.framework.loadout_templates.template_fixture.metal[0].skill_id,'metal_strike');
checks.push('referenced_elemental_loadout_templates_are_frozen');
const defaultRef=block.framework.native_defaults.enemy_skills.haste;
assert(block.framework.skill_atlas[defaultRef.skill_id]);
const missingDefault=clone(block);delete missingDefault.framework.skill_atlas[defaultRef.skill_id];
assert.throws(()=>read(missingDefault),/MATCH_WAVE_INPUTS_INVALID/);
checks.push('native_default_references_have_frozen_definitions_and_dangling_references_reject');
// Canonical C239 stages retain their original scheduler and authored entry shape.
for(const mode of ['normal','epic','legend']){
 const native=fixture();delete native.document.stage_rules.stage_designer_version;
 native.document.stage_rules={enemy_framework_version:2,campaign_arc_order:1};
 const entry=native.document.waves[0].entries[0];delete entry.id;entry.elements=['metal'];
 const frozen=build(native.document,native.framework,mode,run,'catalog-v1');
 const plan=get('economyCampaignResolveWave')(frozen.document,frozen.framework,mode,frozen.seed,frozen.content_version);
 assert.equal(plan.version,2);assert.equal(plan.total_exp,6);assert.deepEqual(clone(plan.stage),native.document);
 assert.equal(plan.stage.waves[0].entries[0].level,1); // compiler applies difficulty exactly once
 assert.deepEqual(clone(read(frozen)),clone(frozen));
 const bad=clone(frozen);bad.document.waves[0].entries[0].difficulty_overrides.legend.level=99999;
 assert.throws(()=>read(bad),/MATCH_WAVE_INPUTS_INVALID/);
}
checks.push('canonical_c239_all_difficulties_freeze_without_designer_pacing_or_double_override');
const liveIndex=process.argv.indexOf('--catalog-fixture');
if(liveIndex>=0){
 const live=JSON.parse(fs.readFileSync(process.argv[liveIndex+1],'utf8'));
 let accepted=0;
 for(const doc of live.stages)for(const mode of ['normal','epic','legend']){
  const frozen=build(doc,live.framework,mode,run,String(live.framework.catalog_version));
  assert.deepEqual(clone(read(frozen)),clone(frozen));accepted++;
 }
 assert.equal(accepted,210);checks.push('actual_local_70_canonical_stages_210_difficulty_snapshots');
}
let calls=0;const commit=get('economyMatchStartCommit'),request={scope:'legacy',requestId:'fixture',command:{stage_id:'stage_fixture',difficulty_id:'legend',enemy_catalog_version:'catalog-v1'}};
const snapshot={run_id:run,max_stage_base_exp:6,wave_inputs:block,source_versions:{player_heroes:'h-v1',player_inventory:'i-v1'}};
const nk={sqlQuery(sql,params){calls++;assert.equal(JSON.parse(params[4]).wave_inputs.total_exp,6);return [{result:{success:true,match_session_id:run}}];}};
assert(JSON.parse(commit({userId:run},nk,request,snapshot,'fixture',3600,'p-v1',{}, {},'*',{})).success);
for(const mutate of [x=>x.run_id='00000000-0000-0000-0000-000000006502',x=>x.max_stage_base_exp=7]){
 const bad=clone(snapshot);mutate(bad);assert.throws(()=>commit({userId:run},nk,request,bad,'fixture',3600,'p-v1',{}, {},'*',{}),/MATCH_SNAPSHOT_INVALID/);
}
assert.throws(()=>commit({userId:run},nk,{...request,command:{...request.command,enemy_catalog_version:'other'}},snapshot,'fixture',3600,'p-v1',{}, {},'*',{}),/MATCH_SNAPSHOT_INVALID/);
assert.equal(calls,1);
checks.push('start_binds_run_route_content_and_base_exp_before_sql');
const report={status:'PASS',scope:'frozen C269 wave inputs; no damage verdict or coherent full-campaign DB capture',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
 'nakama/data/modules/enemy_catalog_rpc.ts','tests/test_logging_campaign_wave_inputs.cjs','data/progression.json'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['same-statement loadout/wave/reward source capture','mode envelope verdicts and in-match progression','production handler/client routing','load/mobile/shadow acceptance']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign wave inputs: '+checks.length+' groups');
