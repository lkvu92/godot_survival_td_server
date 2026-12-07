// Shared production grading/loot compiler with explicit SQL/config fixtures.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({});
const modules=['sweep_rpc','resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value));
const checks=[];
vm.runInContext('Math.random=function(){throw Error("Unexpected RNG during snapshot compilation")}',context);
function fixture(){
 const state={stage:{exp_weight:'2.00',is_boss:true,arc_id:'arc_fixture'},
  level:{exp_multiplier:'1.5',gold_reward:100,loot_table:[],boss_loot_table:[{item_id:'rune_fixture',base_quantity:3,min_qty:1,max_qty:3,drop_rate:1,weight:2,group:'rune',notes:'PRIVATE_FIXTURE'},{item_id:'talisman_fragment_5',base_quantity:3,min_qty:1,group_drop_rate:.3,weight:1,group:'fragment',quantity_outcomes:[{quantity:1,probability:.7},{quantity:2,probability:.2},{quantity:3,probability:.1}]}]},
  config:clone(get('SWEEP_DEFAULTS')),tower:clone(get('TOWER_SWEEP_DEFAULTS')),queries:[]};
 context.getRemoteConfigValue=(_nk,_module,key)=>key==='stage_sweep'?state.config:key==='tower_sweep'?state.tower:assert.fail('Unexpected config');
 const nk={sqlQuery(sql,params){
  state.queries.push([sql,params]);
  assert(/^SELECT /.test(sql));
  if(sql.includes('FROM game_stages'))return [state.stage];
  if(sql.includes('FROM game_stage_levels'))return [state.level];
  assert.fail('Unexpected query');
 },sqlExec(){assert.fail('Compiler wrote SQL');},storageWrite(){assert.fail('Compiler wrote Storage');}};
 return {state,nk,run:{max_stage_base_exp:10000,min_win_duration_ms:5000}};
}
const build=get('economyCampaignRewardSnapshot'),read=get('economyCampaignReadRewardRules');
const grade=get('economyCampaignGrade'),ticket=get('economyCampaignTicketQuantity');
let f=fixture(),rules=build(f.nk,'stage_1_10','legend',f.run),saved=JSON.stringify(rules);
assert.equal(rules.exp_multiplier,3);
assert.equal(rules.loot_by_grade.S.find(row=>row.resource_id==='gold').quantity,100);
assert.equal(rules.loot_by_grade.A.find(row=>row.resource_id==='gold').quantity,90);
assert.equal(rules.loot_by_grade.D.find(row=>row.resource_id==='gold').quantity,60);
assert.equal(rules.loot_by_grade.S.filter(row=>row.group==='fragment').length,1);
assert.equal(rules.loot_by_grade.S.find(row=>row.group==='fragment').min_qty,1);
assert.equal(rules.loot_by_grade.S.find(row=>row.group==='fragment').group_drop_rate,.3);
assert.equal(rules.loot_by_grade.S.find(row=>row.group==='fragment').quantity_outcomes[2].probability,.1);
assert(!saved.includes('PRIVATE_FIXTURE'));
checks.push('all_five_grades_share_production_quantity_fragment_gold_rules_without_rng_or_writes');
const stages=require('../data/stages.json'),levels=require('../data/stage_levels.json');
const byStage=new Map(stages.map(stage=>[stage.id,stage]));
let compiled=0;
for(const level of levels){
 const stage=byStage.get(level.stage_id);
 if(!stage||stage.arc_id==='arc_0')continue;
 const current=fixture();current.state.stage=stage;current.state.level=level;
 const actual=build(current.nk,stage.id,level.level_id,current.run);
 assert.equal(actual.loot_by_grade.S.filter(row=>row.group==='rune').length>0,true,stage.id+':'+level.level_id);
 assert(actual.loot_by_grade.S.filter(row=>row.group==='rune').every(row=>row.min_qty===undefined));
 compiled++;
}
assert(compiled>=100);
checks.push('real_campaign_stage_catalog_compiles_without_raw_nonfragment_quantity_bounds');
assert.equal(f.state.queries.filter(([sql])=>sql.includes('FROM game_arcs')||sql.includes('FROM game_talismans')).length,0);
checks.push('authored_fragment_pool_compiles_without_extra_catalog_queries');
for(const binary of [value=>Array.from(Buffer.from(JSON.stringify(value))),value=>new Uint8Array(Buffer.from(JSON.stringify(value)))]){
 const bytes=fixture();bytes.state.level.loot_table=binary([]);bytes.state.level.boss_loot_table=binary(bytes.state.level.boss_loot_table);
 assert.deepEqual(clone(build(bytes.nk,'stage_1_10','legend',bytes.run)),clone(rules));
}
checks.push('nakama_jsonb_byte_arrays_and_typed_views_use_shared_decoder');
f.state.config.grades.forEach(row=>row.multiplier*=.5);f.state.level.gold_reward=200;f.run.max_stage_base_exp=90000;
f.state.level.boss_loot_table[0].base_quantity=999;
assert.equal(JSON.stringify(rules),saved);
assert.equal(rules.max_base_exp,10000);
assert.equal(rules.loot_by_grade.A.find(row=>row.resource_id==='gold').quantity,90);
checks.push('snapshot_detached_from_later_config_catalog_and_run_mutation');
assert.equal(grade(rules,.9,true),'A');assert.equal(grade(rules,.90001,true),'S');assert.equal(grade(rules,0,true),'D');
assert.equal(grade(rules,NaN,false),'');assert.throws(()=>grade(rules,NaN,true));
assert.equal(ticket(rules,0),0);assert.equal(ticket(rules,.25),1);assert.equal(ticket(rules,.85),2);
for(const roll of [-1,1,NaN,Infinity,'0.5'])assert.throws(()=>ticket(rules,roll));
checks.push('pure_grade_and_ticket_boundaries_match_strict_shared_rules_without_current_config');
function reorder(value){if(Array.isArray(value))return value.map(reorder);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reorder(v)]));return value;}
assert.deepEqual(clone(read(reorder(rules))),clone(rules));
const restored=read(clone(rules));restored.grades[0].above=.99;assert.equal(rules.grades[0].above,.9);
checks.push('jsonb_key_reordering_roundtrips_and_reader_returns_detached_data');
for(const mutate of [r=>{r.version=2},r=>{r.extra='secret'},r=>{r.ticket_probabilities=[1,1,1]},
 r=>{r.grades[1].above=.99},r=>{r.grades[0].notes='secret'},r=>{r.loot_by_grade.S[0].notes='secret'},
 r=>{r.loot_by_grade.S[0].quantity=-1},r=>{r.is_training=true},r=>{r.exp_multiplier=NaN}]){
 const bad=clone(rules);mutate(bad);assert.throws(()=>read(bad));
}
checks.push('invalid_snapshot_schema_probabilities_grades_assets_and_unknown_fields_fail_closed');
f=fixture();f.state.stage.exp_weight='0';assert.equal(build(f.nk,'stage_1_10','normal',f.run).exp_multiplier,0);
f=fixture();f.state.stage.arc_id='arc_0';f.state.stage.is_boss=false;
assert.equal(build(f.nk,'stage_0_1','normal',f.run).is_training,true);
assert(!f.state.queries.some(([sql])=>sql.includes('game_talismans')));
checks.push('configured_zero_exp_and_training_identity_preserved');
for(const mutate of [s=>{s.stage.exp_weight=null},s=>{s.level.exp_multiplier='invalid'},s=>{s.level.loot_table=Array(257).fill({})},
 s=>{s.level.boss_loot_table[1].min_qty=4},s=>{s.level.boss_loot_table[1].quantity_outcomes[1].probability=.3},s=>{s.level.boss_loot_table[1].item_id=''}]){
 f=fixture();mutate(f.state);assert.throws(()=>build(f.nk,'stage_1_10','legend',f.run));
}
checks.push('missing_invalid_or_oversized_sql_rule_sources_and_catalog_fail_before_any_grant');
const large=clone(rules);large.stage_id='x'.repeat(131073);assert.throws(()=>read(large),/MATCH_REWARD_RULES_LIMIT/);
for(const value of [{text:'Thiên 💥'},['ệ','😃','plain'],{text:'\u0000\n'}])
 assert.equal(get('economyCampaignJsonSize')(value),Buffer.byteLength(JSON.stringify(value),'utf8'));
checks.push('serialized_utf8_budget_counts_vietnamese_surrogates_and_escaped_controls');
const old=get('sweepRewardTable');context.sweepRewardTable=nk=>nk.sqlQuery('DELETE FROM fixture',[]);
f=fixture();assert.throws(()=>build(f.nk,'stage_1_10','legend',f.run),/MATCH_REWARD_QUERY_INVALID/);context.sweepRewardTable=old;
checks.push('unexpected_shared_helper_query_cannot_bypass_read_only_catalog_admission');
const report={status:'PASS',scope:'production reward/grading compiler with explicit SQL/config fixtures; no mode cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
  'tests/test_logging_campaign_reward_snapshot.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['complete combat hero/item/progression snapshot','campaign handler routing and native planner integration','client protocol/shadow telemetry','SQL wire bound for out-of-contract large JSON','production load/provider/rollout']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign reward snapshot: '+checks.length+' groups');
