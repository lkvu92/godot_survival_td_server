const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value));
const build=get('economyCampaignCombatRules'),read=get('economyCampaignReadCombatRules'),checks=[];
const seed=name=>JSON.parse(fs.readFileSync(path.join(root,'data',name),'utf8').replace(/^\uFEFF/,''));
function fixture(){
 const progression=seed('progression.json'),roots=seed('spirit_roots.json');let queries=0;
 const nk={sqlQuery(sql){queries++;assert(sql.includes('FROM game_spirit_roots'));return roots;},sqlExec(){assert.fail('write')},storageWrite(){assert.fail('write')}};
 const prepared=get('srOverlayProgression')(nk,progression);
 assert.equal(queries,1);return {prepared,roots};
}
let f=fixture(),block=build(f.prepared),saved=JSON.stringify(block);
assert.equal(block.element_combat.root_levels.metal['1'],5);
assert.equal(block.element_combat.matchup_modifier_pct.metal.water,30);
assert(!saved.includes('defense_divisor')&&!saved.includes('level_amplification_tiers')&&!saved.includes('combat_power')&&!saved.includes('gold_cost'));
checks.push('real_spirit_root_overlay_and_seed_matrix_speed_project_only_used_combat_rules');
f.prepared.element_combat.root_levels.metal['1']=999;f.prepared.element_combat.matchup_modifier_pct.metal.water=99;
f.prepared.combat_speed.reference_spd=999;assert.equal(JSON.stringify(block),saved);
assert.deepEqual(clone(read(Array.from(Buffer.from(saved)))),clone(block));
checks.push('detached_rules_and_jsonb_byte_readback_ignore_later_config_changes');
assert.throws(()=>build(seed('progression.json')));
checks.push('raw_seed_without_server_root_overlay_rejected_instead_of_tier_fallback');
for(const mutate of [x=>x.combat_speed.reference_spd=99,x=>x.combat_speed.skill_flight_enabled=true,
 x=>x.combat_speed.hero_unit='attacks_per_second',x=>delete x.element_combat.root_levels.water,
 x=>delete x.element_combat.root_levels.metal['2'],x=>x.element_combat.root_levels.metal['0']=1,
 x=>x.element_combat.root_levels.metal['1']=Infinity,x=>delete x.element_combat.matchup_modifier_pct.water.fire,
 x=>x.element_combat.matchup_modifier_pct.water.fire=NaN,x=>x.element_combat.supported_elements[0]='water',
 x=>x.element_combat.talisman_resistance_cap_pct=101]){
 f=fixture();mutate(f.prepared);assert.throws(()=>build(f.prepared));
}
checks.push('missing_noncontiguous_nonfinite_root_matrix_and_invalid_units_reject');
for(const mutate of [x=>x.kernel='other',x=>x.extra=1,x=>x.element_combat.defense_divisor=1000,
 x=>x.combat_speed.description='PRIVATE',x=>x.element_combat.root_levels.metal['01']=5]){
 const bad=clone(block);mutate(bad);assert.throws(()=>read(bad));
}
checks.push('stored_schema_and_kernel_identity_are_strict');
const reordered=value=>Array.isArray(value)?value.map(reordered):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reordered(v)])):value;
assert.deepEqual(clone(read(reordered(block))),clone(block));
checks.push('jsonb_object_key_order_does_not_change_rule_admission');
let calls=0;const owner='00000000-0000-0000-0000-000000006501';
const nk={sqlQuery(sql,params){calls++;assert.deepEqual(JSON.parse(params[4]).combat_rules,clone(block));return [{result:{success:true,match_session_id:owner}}];}};
const start=get('economyMatchStartCommit'),request={scope:'legacy',requestId:'fixture',command:{hero_id:'hero_1'}};
const snapshot={combat_rules:block,source_versions:{player_heroes:'h-v1',player_inventory:'i-v1'}};
assert(JSON.parse(start({userId:owner},nk,request,snapshot,'fixture',3600,'p-v1',{}, {},'*',{})).success);
snapshot.combat_rules=clone(block);snapshot.combat_rules.combat_speed.reference_spd=99;
assert.throws(()=>start({userId:owner},nk,request,snapshot,'fixture',3600,'p-v1',{}, {},'*',{}));assert.equal(calls,1);
checks.push('start_validates_combat_block_before_sql_and_preserves_valid_block');
const report={status:'PASS',scope:'pure combat rule input snapshot using real spirit-root overlay; no damage verdict or cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
 'tests/test_logging_campaign_combat_rules.cjs','data/progression.json','data/spirit_roots.json'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['coherent content revision and full snapshot assembly','mode envelopes and validated in-match progression','production handler/client routing','mobile/load/shadow acceptance']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign combat rules: '+checks.length+' groups');
