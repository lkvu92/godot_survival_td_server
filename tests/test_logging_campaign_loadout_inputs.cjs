const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value));
const build=get('economyCampaignLoadoutInputs'),checks=[],owner='00000000-0000-0000-0000-000000006501';
const fixture=()=>require('./fixtures/c277_campaign_loadout.cjs').fixture(build);
let f=fixture(),block=f.run(),saved=JSON.stringify(block);
assert.equal(f.state.queries.length,1);assert.equal(block.hero_inputs.skills[1].id,'skill_shared');
assert.deepEqual(clone(block.hero_inputs.skills[1]),clone(block.equipment_inputs.skills[0]));
assert.equal(block.source_versions.player_heroes,'h-v1');assert.equal(block.source_versions.player_inventory,'i-v1');
assert(!saved.includes('PRIVATE'));
assert.equal(block.version,3);assert.equal(block.combat_rules.element_combat.root_levels.metal['1'],5);
assert.equal(block.law_inputs.active,null);assert.equal(block.law_inputs.state,null);
checks.push('one_sql_statement_captures_config_hero_equipment_and_exact_union_of_shared_skills');
f.state.catalog.skills[1].levels[0].stats.damage_pct=999;f.state.catalog.heroes[0].attributes.atk=999;
assert.equal(JSON.stringify(block),saved);assert.equal(f.state.queries.length,1);
checks.push('compilers_only_consume_captured_rows_without_live_read_fallback');
f=fixture();f.state.binary=true;assert.deepEqual(clone(f.run()),clone(block));
checks.push('native_jsonb_binary_catalog_roundtrip');
f=fixture();f.state.text=true;f.state.limit=false;
assert.deepEqual(clone(f.run()),clone(block));
checks.push('postgres_bounded_text_catalog_preserves_loadout');
f=fixture();f.inventory.value.items=[];f.state.catalog.items=[];const empty=f.run();
assert.equal(empty.equipment_inputs.equipped.length,0);assert.equal(empty.equipment_inputs.skills.length,0);assert.equal(f.state.queries.length,1);
checks.push('empty_equipment_loadout_has_no_item_and_still_uses_single_catalog_statement');
for(const mutate of [x=>x.state.catalog.heroes=[],x=>x.state.catalog.config=[],x=>x.state.catalog.items=[],
 x=>x.state.catalog.skills.pop(),x=>x.state.catalog.heroes.push(clone(x.state.catalog.heroes[0])),
 x=>x.state.catalog.skills=Array(66).fill(x.state.catalog.skills[0]),x=>x.state.catalog.extra='PRIVATE',
 x=>x.state.catalog.heroes[0].attributes.private='x'.repeat(262145)]){
 f=fixture();mutate(f);assert.throws(()=>f.run());
}
checks.push('missing_oversized_duplicate_and_unexpected_catalog_sources_reject');
for(const mutate of [x=>x.inventory.userId='other',x=>x.inventory.version='*',
 x=>x.inventory.value.items.push(clone(x.inventory.value.items[0]))]){
 f=fixture();mutate(f);assert.throws(()=>f.run());assert.equal(f.state.queries.length,0);
}
checks.push('invalid_inventory_owner_version_and_ambiguous_instance_reject_before_database_read');
for(const mutate of [x=>x.state.catalog.roots=[],x=>x.state.catalog.roots[0].levels.pop(),
 x=>x.state.catalog.roots=Array(33).fill(x.state.catalog.roots[0]),x=>x.state.catalog.templates=Array(101).fill({}),
 x=>x.state.catalog.roots[0].levels=Array(101).fill(x.state.catalog.roots[0].levels[0]),
 x=>x.state.catalog.config[0].value.combat_speed.reference_spd=99]){
 f=fixture();mutate(f);assert.throws(()=>f.run());assert.equal(f.state.queries.length,1);
}
checks.push('missing_malformed_and_overflow_root_template_or_combat_sources_reject');
f=fixture();
const manual=f.state.catalog.roots[0];manual.max_level=1;manual.levels=manual.levels.slice(0,1);
manual.use_template=true;manual.material_prefix='metal';manual.amplification_multiplier=2;
f.state.catalog.templates=[{level:1,gold_cost:'10',success_rate_bps:10000,base_amplification_pct:7,materials:[]}];
const templated=f.run();assert.equal(templated.combat_rules.element_combat.root_levels.metal['1'],14);assert.equal(f.state.queries.length,1);
f.state.catalog.templates[0].base_amplification_pct=99;
assert.equal(templated.combat_rules.element_combat.root_levels.metal['1'],14);
checks.push('real_dynamic_root_template_overlay_uses_captured_master_multiplier_and_template_without_live_reads');
for(const levels of [{metal:31},{unknown:1}]){
 f=fixture();f.profile.value.elements=levels;assert.throws(()=>f.run(),/MATCH_LOADOUT_CATALOG_INVALID/);
}
f=fixture();f.profile.value.elements={metal:30,water:0};assert.equal(f.run().hero_inputs.root_levels.metal,30);
checks.push('explicit_player_root_levels_must_exist_in_same_captured_catalog');
f=fixture();f.state.limit=true;assert.throws(()=>f.run(),/MATCH_LOADOUT_CATALOG_LIMIT/);assert.equal(f.state.queries.length,1);
checks.push('sql_wire_limit_flag_rejects_null_catalog_before_decode');
f=fixture();f.state.catalog.law_config[0].unlock_level=1;f.profile.value.than_luan={level:1,revision:2};
const active=f.run();assert.equal(active.law_inputs.active.stats.persistent_damage_reduction,.003);
assert.equal(active.law_inputs.active.stats.crit_rate,.025);assert.equal(active.law_inputs.active.stats.crit_damage,.125);
assert.equal(active.law_inputs.state.revision,2);assert(!JSON.stringify(active.law_inputs).includes('gold_cost'));
f.state.catalog.law_levels[0].persistent_damage_reduction=.5;f.profile.value.than_luan.revision=3;
assert.equal(active.law_inputs.active.stats.persistent_damage_reduction,.003);assert.equal(active.law_inputs.state.revision,2);
assert.deepEqual(clone(get('economyCampaignReadLawInputs')(Array.from(Buffer.from(JSON.stringify(active.law_inputs))))),clone(active.law_inputs));
checks.push('relational_law_inputs_preserve_active_stats_revision_and_detached_jsonb_reader');
for(const mutate of [x=>{x.state.catalog.law_config=[]},x=>{x.state.catalog.law_levels=[]},
 x=>{x.state.catalog.law_config[0].unlock_level=1},
 x=>{x.state.catalog.law_config[0].unlock_level=1;x.profile.value.than_luan={level:0,revision:0}},
 x=>{x.profile.value.than_luan={level:2,revision:0}},x=>{x.profile.value.than_luan={level:1,revision:-1}},
 x=>{x.state.catalog.law_levels[0].persistent_damage_reduction=1}]){
 f=fixture();mutate(f);assert.throws(()=>f.run());
}
checks.push('missing_relational_law_catalog_unreconciled_unlocked_state_and_invalid_reductions_reject');
for(const mutate of [x=>{x.active.stats.persistent_damage_reduction=NaN},x=>{x.active.aura_id='other'},
 x=>{x.active.extra=1},x=>{x.profile_version='*'},x=>{x.state.level=0}]){
 const bad=clone(active.law_inputs);mutate(bad);assert.throws(()=>get('economyCampaignReadLawInputs')(bad));
}
let calls=0;
const commit=get('economyMatchStartCommit'),request={scope:'legacy',requestId:'fixture',command:{hero_id:'hero_fixture'}};
const startNk={sqlQuery(sql,params){calls++;assert.deepEqual(JSON.parse(params[4]).law_inputs,clone(active.law_inputs));return [{result:{success:true,match_session_id:owner}}];}};
const snap={source_versions:{player_heroes:'h-v1',player_inventory:'i-v1'},law_inputs:active.law_inputs};
assert(JSON.parse(commit({userId:owner},startNk,request,snap,'fixture',3600,'p-v1',{level:3},{},'*',{})).success);
assert.throws(()=>commit({userId:owner},startNk,request,snap,'fixture',3600,'different',{level:3},{},'*',{}),/MATCH_SNAPSHOT_INVALID/);
assert.throws(()=>commit({userId:owner},startNk,request,snap,'fixture',3600,'p-v1',{level:4},{},'*',{}),/MATCH_SNAPSHOT_INVALID/);
assert.equal(calls,1);
checks.push('law_stored_schema_and_start_profile_version_level_binding');
const report={status:'PASS',scope:'single-statement loadout capture and read-only compiler facade; no full campaign cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
 'tests/test_logging_campaign_loadout_inputs.cjs','data/spirit_roots.json','data/progression.json'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['full wave/reward/progression assembly','production handler/client routing','load/mobile/shadow acceptance']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign loadout inputs: '+checks.length+' groups');
