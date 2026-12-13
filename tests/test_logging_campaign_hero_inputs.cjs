const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','seed','combat_power'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value));
const build=get('economyCampaignHeroInputs'),read=get('economyCampaignReadHeroInputs'),checks=[];
const owner='00000000-0000-0000-0000-000000006501';
function fixture(){
 const caps={max_user_level:5,max_hero_level:5,user_exp_required:[10,20,30,40,0],hero_exp_required:[10,20,30,40,0]};
 const state={caps,hero:{id:'hero_fixture',element:'water',auto_basic_attack:true,basic_attack_range:100,
  attributes:{hp:100,atk:10,def:2,move_speed:100,attack_speed:100,attack_range:100},level_up_stats:{hp:1.05,atk:1.1},
  starting_skills:['skill_a'],skill_pool:['skill_a','skill_b']},skills:[],queries:[]};
 for(const [id,element] of [['skill_b','fire'],['hero_basic_attack','neutral'],['skill_a','water']])state.skills.push({id,element,
  skill_class:'active',activation:'auto',skill_type:'projectile',hero_level_unlock:id==='skill_b'?4:1,criteria_unlock:{wave:1},cast_config:{count:1},
  levels:[{level:1,stats:{damage_pct:100,explosion_loop:false,wave_radius_progress:[1,2]},effects:[{kind:'slow',duration:1}],description_rows:['PRIVATE_SKILL_TEXT']}]});
 const profile={userId:owner,collection:'player_profiles',key:'main',version:'profile-v1',
  value:{level:3,main_element:'water',element_affinities:{water:5},elements:{water:2},email:'PRIVATE_PROFILE',resources:{gold:999999}}};
 const heroes={userId:owner,collection:'player_heroes',key:'states',version:'heroes-v1',
  value:{heroes:[{hero_id:'hero_fixture',owned:true,level:2,current_attribute:{atk:999999999},private_notes:'PRIVATE_STATE'}]}};
 const nk={sqlQuery(sql,params){state.queries.push([sql,params]);assert(sql.startsWith('SELECT'));
  if(sql.includes('FROM game_config'))return [{value:{persistent_leveling:state.caps}}];
  if(sql.includes('FROM game_heroes')){assert(sql.endsWith('LIMIT 2'));assert.deepEqual(clone(params),['hero_fixture']);return [state.hero];}
  if(sql.includes('FROM game_skills')){assert(sql.includes('LIMIT 65'));assert.deepEqual(JSON.parse(params[0]),['hero_basic_attack','skill_a','skill_b']);return state.skills.slice();}
  assert.fail('Unexpected query');},sqlExec(){assert.fail('Write');},storageWrite(){assert.fail('Write');}};
 return {state,profile,heroes,nk};
}
let f=fixture(),block=build(f.nk,owner,'hero_fixture',f.profile,f.heroes),saved=JSON.stringify(block);
assert.equal(block.hero_level,2);assert.equal(block.user_level,3);assert.equal(block.definition.attributes.atk,10);
assert.deepEqual(clone(block.skills.map(skill=>skill.id)),['hero_basic_attack','skill_a','skill_b']);
assert.equal(block.skills.find(skill=>skill.id==='skill_b').hero_level_unlock,4);
assert(!saved.includes('PRIVATE_')&&!saved.includes('999999'));
checks.push('explicit_owned_state_and_catalog_inputs_exclude_profile_metadata_cached_stats_and_descriptions');
assert.equal(f.state.queries.length,3);
checks.push('selected_hero_and_exact_bounded_pool_query_include_neutral_basic_without_full_catalog_fetch');
f.profile.value.level=4;f.heroes.value.heroes[0].level=3;f.state.hero.attributes.atk=99;f.state.skills[0].levels[0].stats.damage_pct=999;
f.state.caps.hero_exp_required[0]=999;
assert.equal(JSON.stringify(block),saved);
checks.push('profile_state_catalog_skill_and_leveling_mutation_cannot_change_detached_snapshot');
const reordered=value=>Array.isArray(value)?value.map(reordered):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reordered(v)])):value;
assert.deepEqual(clone(read(reordered(block))),clone(block));
assert.deepEqual(clone(read(Array.from(Buffer.from(saved)))),clone(block));
checks.push('jsonb_key_order_and_driver_bytes_roundtrip_without_recomputing_inputs');
f=fixture();const binary=value=>Array.from(Buffer.from(JSON.stringify(value)));
for(const key of ['attributes','level_up_stats','starting_skills','skill_pool'])f.state.hero[key]=binary(f.state.hero[key]);
for(const row of f.state.skills)for(const key of ['levels','cast_config','criteria_unlock'])row[key]=binary(row[key]);
assert.deepEqual(clone(build(f.nk,owner,'hero_fixture',f.profile,f.heroes)),clone(block));
checks.push('sql_jsonb_columns_use_shared_binary_decoder');
for(const change of [x=>{x.heroes.value.heroes[0].owned=false},x=>{x.heroes.value.heroes=[]},x=>{x.heroes.value.heroes.push(clone(x.heroes.value.heroes[0]))}]){
 f=fixture();change(f);assert.throws(()=>build(f.nk,owner,'hero_fixture',f.profile,f.heroes),/MATCH_HERO_NOT_OWNED/);
 assert.equal(f.state.queries.length,0);
}
checks.push('missing_false_or_duplicate_ownership_has_no_free_hero_fallback_or_catalog_reads');
for(const change of [x=>{x.profile.userId='other'},x=>{x.heroes.key='other:states'},x=>{x.profile.version='*'},
 x=>{x.heroes.value.heroes[0].level=4},x=>{delete x.heroes.value.heroes[0].level},x=>{x.profile.value.level=6}]){
 f=fixture();change(f);assert.throws(()=>build(f.nk,owner,'hero_fixture',f.profile,f.heroes));
}
checks.push('owner_scope_source_and_hero_account_level_admission_fail_closed');
for(const change of [x=>{x.state.hero.starting_skills=['not-in-pool']},x=>{x.state.skills.pop()},
 x=>{x.state.skills.find(s=>s.id==='hero_basic_attack').element='water'},x=>{x.state.skills[0].levels[0].level=2},
 x=>{x.state.hero.attributes.hp=0},x=>{x.state.hero.attributes.atk=NaN}]){
 f=fixture();change(f);assert.throws(()=>build(f.nk,owner,'hero_fixture',f.profile,f.heroes));
}
checks.push('missing_pool_definitions_non_neutral_basic_and_malformed_levels_or_stats_reject');
for(const change of [x=>{x.email='PRIVATE'},x=>{x.definition.extra=1},x=>{x.skills[0].levels[0].description_rows=['PRIVATE']},
 x=>{x.skills[0].element='invalid'},x=>{x.hero_level=100},x=>{x.leveling.user_exp_required[4]=1}]){
 const bad=clone(block);change(bad);assert.throws(()=>read(bad));
}
checks.push('stored_schema_unknown_fields_elements_and_progression_tamper_reject');
for(const bad of [Object.fromEntries(Array.from({length:129},(_,i)=>['k'+i,1])),{x:'x'.repeat(2049)},
 {x:Array(1025).fill(1)},JSON.parse('{"__proto__":{"x":1}}'),{x:Infinity}])assert.throws(()=>get('economyHeroBoundedCopy')(bad));
let deep={};for(let i=0;i<12;i++)deep={x:deep};assert.throws(()=>get('economyHeroBoundedCopy')(deep));
assert.throws(()=>get('economyHeroDecode')(new Uint8Array(262145)));
checks.push('node_depth_string_array_field_and_source_byte_budgets_limit_input');
f=fixture();delete f.profile.value.elements;delete f.profile.value.main_element;
const absent=build(f.nk,owner,'hero_fixture',f.profile,f.heroes);assert.equal(absent.root_levels,null);assert.equal(absent.main_element,null);
checks.push('optional_absent_root_metadata_is_explicit_null_without_invented_player_stats');
const report={status:'PASS',scope:'owned hero and skill input compiler; no combat verdict or handler cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
  'tests/test_logging_campaign_hero_inputs.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['equipment/combat-rule assembly','catalog revision consistency and native planner integration','handler/client routing and validated in-match skill progression','SQL wire bound before driver decode','production capacity/rollout']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign hero inputs: '+checks.length+' groups');

{
 const {state, profile, heroes, nk} = fixture();
 state.hero.balance_x = [{from_level:1,to_level:2,factor:0.9},{from_level:3,to_level:4,factor:1.1}];
 const snapshot = build(nk,owner,'hero_fixture',profile,heroes);
 assert.deepEqual(clone(snapshot.definition.balance_x),state.hero.balance_x);
 const progression = {persistent_leveling:{max_hero_level:5}};
 const heroStats = get('cpHeroAttributes');
 for (const [level,factor] of [[1,0.9],[2,0.9],[3,1.1],[5,1]]) {
  assert.equal(heroStats(state.hero,level,progression).hp,100+level*factor*1.05);
 }
 state.hero.balance_x[1].from_level = 2;
 assert.throws(() => build(nk,owner,'hero_fixture',profile,heroes), /MATCH_HERO_INPUTS_INVALID/);
}
