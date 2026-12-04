const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const roadmap={version:1,arcs:[{id:'arc_0',level_min:0,sort_order:0},{id:'arc_fixture',level_min:1,sort_order:1},{id:'arc_next',level_min:2,sort_order:2}],
 stages:[{id:'tutorial',arc_id:'arc_0',sort_order:1},{id:'stage_fixture',arc_id:'arc_fixture',sort_order:1},{id:'stage_last',arc_id:'arc_fixture',sort_order:2},{id:'stage_next',arc_id:'arc_next',sort_order:1}],levels:[]};
for(const stage of roadmap.stages)for(const [i,level] of (stage.id==='tutorial'?['normal']:['normal','epic','legend']).entries())roadmap.levels.push({stage_id:stage.id,level_id:level,sort_order:i});
const nk={sqlQuery(sql,params){if(sql==='SELECT marker')return [{value:params[0]}];assert.fail('No current roadmap queries allowed: '+sql);}};
const scope=get('economyCampaignRoadmapScope')(nk,roadmap),complete=get('progressionCompleteStage');
let profile={level:2,completed_stage_levels:[],unlocked_stages:[{stage_id:'stage_fixture',unlocked_levels:['normal']}],unlocked_arcs:['arc_fixture']};
complete(scope.nk,profile,'stage_fixture','normal');
assert(profile.unlocked_stages.some(s=>s.stage_id==='stage_last'&&s.unlocked_levels.join(',')==='normal'));
assert(!profile.unlocked_arcs.includes('arc_next'));
complete(scope.nk,profile,'stage_last','normal');
assert(profile.unlocked_arcs.includes('arc_next'));assert(profile.unlocked_stages.some(s=>s.stage_id==='stage_next'));
assert(profile.unlocked_stages.find(s=>s.stage_id==='stage_fixture').unlocked_levels.includes('epic'));
assert(!profile.unlocked_stages.find(s=>s.stage_id==='stage_last').unlocked_levels.includes('epic'));
assert(!profile.unlocked_stages.find(s=>s.stage_id==='stage_next').unlocked_levels.includes('epic'));
checks.push('actual_completion_opens_next_stage_then_next_arc_and_only_first_epic_after_all_normal_clears');
complete(scope.nk,profile,'stage_fixture','epic');assert(profile.unlocked_stages.find(s=>s.stage_id==='stage_last').unlocked_levels.includes('epic'));
assert(!profile.unlocked_stages.find(s=>s.stage_id==='stage_fixture').unlocked_levels.includes('legend'));
complete(scope.nk,profile,'stage_last','epic');assert(profile.unlocked_stages.find(s=>s.stage_id==='stage_fixture').unlocked_levels.includes('legend'));
assert(!profile.unlocked_stages.find(s=>s.stage_id==='stage_last').unlocked_levels.includes('legend'));
complete(scope.nk,profile,'stage_fixture','legend');assert(profile.unlocked_stages.find(s=>s.stage_id==='stage_last').unlocked_levels.includes('legend'));
checks.push('actual_arc_mode_algorithm_requires_all_epic_clears_then_prior_legend_stage');
assert.equal(get('progressionCampaignArcAllowed')(scope.nk,{level:1,completed_stage_levels:profile.completed_stage_levels},'arc_next'),false);
assert.equal(get('progressionCampaignArcAllowed')(scope.nk,{level:2,completed_stage_levels:[]},'arc_next'),false);
const saved=JSON.stringify(scope.roadmap);roadmap.arcs[2].level_min=999;roadmap.stages[2].id='changed';
assert.equal(get('progressionCampaignArcAllowed')(scope.nk,profile,'arc_next'),true);assert.equal(JSON.stringify(scope.roadmap),saved);
assert.equal(scope.nk.sqlQuery('SELECT marker',['owner-scope'])[0].value,'owner-scope');
assert.throws(()=>scope.nk.sqlQuery('SELECT id FROM game_stages'),/MATCH_ROADMAP_QUERY_INVALID/);
assert.throws(()=>scope.nk.sqlQuery('SELECT id FROM GAME_STAGES'),/MATCH_ROADMAP_QUERY_INVALID/);
checks.push('scope_is_detached_from_catalog_drift_preserves_nonroadmap_queries_and_blocks_unknown_roadmap_queries');
for(const mutate of [x=>x.arcs.push(clone(x.arcs[0])),x=>x.arcs[1].sort_order=0,x=>x.stages[0].arc_id='missing',
 x=>x.stages[2].sort_order=1,x=>x.levels[0].stage_id='missing',x=>x.levels.push(clone(x.levels[0])),x=>x.stages[0].sort_order=null,
 x=>x.arcs=Array(129).fill(x.arcs[0]),x=>x.extra=1]){
 const bad=JSON.parse(saved);mutate(bad);assert.throws(()=>get('economyCampaignReadRoadmap')(bad));
}
checks.push('bounded_reader_rejects_dangling_references_duplicates_ambiguous_ordering_invalid_fields_and_oversize');
const f=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context),snapshot=f.run(),read=get('economyCampaignReadSnapshot');
assert.equal(snapshot.settlement_inputs.version,2);assert.equal(snapshot.settlement_inputs.roadmap.stages[0].id,'stage_fixture');
const old=clone(snapshot);old.settlement_inputs.version=1;delete old.settlement_inputs.roadmap;assert.equal(read(old).settlement_inputs.roadmap,undefined);
const mixed=clone(snapshot);mixed.settlement_inputs.roadmap.stages[0].arc_id='other';assert.throws(()=>read(mixed));
checks.push('coherent_snapshot_captures_roadmap_policy_v2_and_reads_policy_v1_without_synthetic_catalog');
const full={version:1,arcs:[],stages:[],levels:[]};
for(let a=1;a<=7;a++){
 full.arcs.push({id:'arc_'+a,level_min:a,sort_order:a});
 for(let i=1;i<=10;i++){
  const id='stage_'+a+'_'+i;full.stages.push({id,arc_id:'arc_'+a,sort_order:i});
  for(const [n,mode] of ['normal','epic','legend'].entries())full.levels.push({stage_id:id,level_id:mode,sort_order:n});
 }
}
const policy={version:2,stamina:{stamina_max:100,stamina_storage_max:200},boosts:{exp:null,gold:null},roadmap:full};
assert.equal(get('economyCampaignReadSettlementInputs')(policy).roadmap.levels.length,210);
const tooLarge=clone(policy);tooLarge.boosts={exp:{unexpected:Array(5).fill(1)}};
assert.throws(()=>get('economyCampaignReadSettlementInputs')(tooLarge));
checks.push('full_70_stage_210_mode_roadmap_uses_its_own_bound_and_small_header_remains_bounded');
const report={status:'PASS' ,scope:'real campaign completion/arc mode algorithms with frozen roadmap and coherent compiler; no public routing',checks,
 source_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'nakama/data/modules/progression_rpc.ts','tests/test_logging_campaign_roadmap.cjs','tests/fixtures/c277_campaign_snapshot.cjs','tests/fixtures/c277_campaign_loadout.cjs','data/progression.json'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
fs.writeFileSync(path.join(root,'docs/reports/C277_ROADMAP_TESTS.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length}));
