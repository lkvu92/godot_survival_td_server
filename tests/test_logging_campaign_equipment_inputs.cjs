const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value));
const build=get('economyCampaignEquipmentInputs'),read=get('economyCampaignReadEquipmentInputs'),checks=[];
const owner='00000000-0000-0000-0000-000000006501';
const fixture=require('./fixtures/c277_campaign_equipment.cjs').fixture;
let f=fixture(),block=build(f.nk,owner,f.inventory),saved=JSON.stringify(block);
assert.equal(block.equipped.length,1);assert.equal(block.equipped[0].current_stats.atk,25);assert.equal(block.rules.durability_tiers,null);
assert(!saved.includes('PRIVATE')&&!saved.includes('skill_description')&&!saved.includes('store'));
assert.equal(f.state.queries.length,3);assert.equal(block.version,2);assert.equal(block.skills[0].id,'skill_talisman_1');
checks.push('real_catalog_selected_equipment_and_minimal_rules_without_scoring_tier_inference_or_private_metadata');
f.state.definition.attributes.base_stats.atk=999;f.inventory.value.items[1].current_stats.atk=999;
f.state.progression.talisman_system.default_durability_loss_win=99;f.state.skills[0].levels[0].stats.damage_pct=999;assert.equal(JSON.stringify(block),saved);
assert.deepEqual(clone(read(Array.from(Buffer.from(saved)))),clone(block));
checks.push('detached_snapshot_and_jsonb_binary_roundtrip_survive_catalog_inventory_rule_mutation');
f=fixture();f.state.definition.attributes=Array.from(Buffer.from(JSON.stringify(f.state.definition.attributes)));
f.state.progression.talisman_system=Array.from(Buffer.from(JSON.stringify(f.state.progression.talisman_system)));
assert.deepEqual(clone(build(f.nk,owner,f.inventory)),clone(block));
checks.push('native_sql_jsonb_byte_columns_use_shared_decoder');
f=fixture();f.inventory.value.items.pop();const empty=build(f.nk,owner,f.inventory);
assert.equal(empty.equipped.length,0);assert.equal(f.state.queries.length,1);
checks.push('empty_loadout_does_not_query_item_catalog_or_invent_equipment');
for(const mutate of [x=>x.inventory.userId='other',x=>x.inventory.key='other',x=>x.inventory.version='*',
 x=>x.inventory.value.items.push(clone(x.inventory.value.items[1])),x=>x.inventory.value.items[1].is_equipped='true',
 x=>x.inventory.value.items=Array(2049).fill({})]){
 f=fixture();mutate(f);assert.throws(()=>build(f.nk,owner,f.inventory));assert.equal(f.state.queries.length,0);
}
checks.push('wrong_owner_scope_version_duplicate_instance_ambiguous_flag_and_oversize_scan_reject_before_queries');
for(const mutate of [x=>{const i=clone(x.inventory.value.items[1]);i.instance_id='second';x.inventory.value.items.push(i)},
 x=>x.inventory.value.items[1].quantity=0,x=>x.inventory.value.items[1].quantity=2,x=>delete x.inventory.value.items[1].instance_id,
 x=>x.inventory.value.items[1].level=999,x=>x.inventory.value.items[1].durability=101,
 x=>x.inventory.value.items[1].current_stats={atk:Infinity},x=>x.inventory.value.items[1].skill_id='wrong',
 x=>x.inventory.value.items[1].max_battle_uses=999,x=>x.state.definition.attributes.skill_id='',
 x=>x.state.definition.attributes.element='invalid',x=>x.state.progression.talisman_system.max_equipped_talismans=2,
 x=>x.state.progression.talisman_system.durability_tiers=[{max:50,factor:1}],
 x=>x.state.progression.talisman_system.durability_tiers=[{max:100,factor:2}]]){
 f=fixture();mutate(f);assert.throws(()=>build(f.nk,owner,f.inventory));
}
checks.push('ambiguous_slots_invalid_instance_stats_catalog_overrides_and_durability_rules_reject');
for(const mutate of [x=>x.extra='PRIVATE',x=>x.equipped[0].definition.price=100,
 x=>x.equipped[0].current_stats.atk=NaN,x=>x.inventory_version='*',x=>x.equipped[0].durability=-1]){
 const bad=clone(block);mutate(bad);assert.throws(()=>read(bad));
}
checks.push('stored_block_strict_schema_and_numeric_admission');
f=fixture();f.state.progression.talisman_system.durability_tiers=[{max:0,factor:0},{max:100,factor:1}];
const explicit=build(f.nk,owner,f.inventory);assert.equal(explicit.rules.durability_tiers[0].factor,0);
delete f.inventory.value.items[1].current_stats;delete f.inventory.value.items[1].base_rolled_stats;
const absent=build(f.nk,owner,f.inventory);assert.equal(absent.equipped[0].current_stats,null);assert.equal(absent.equipped[0].base_rolled_stats,null);
checks.push('explicit_tiers_preserve_zero_and_absent_optional_stats_remain_null');
let calls=0;
const commit=get('economyMatchStartCommit'),request={scope:'legacy',requestId:'fixture',command:{hero_id:'hero_1'}};
const commitNk={sqlQuery(sql,params){calls++;assert.equal(JSON.parse(params[4]).equipment_inputs.inventory_version,'inventory-v1');return [{result:{success:true,match_session_id:owner}}];}};
const snapshot={equipment_inputs:block,source_versions:{player_heroes:'heroes-v1',player_inventory:'inventory-v1'}};
assert.equal(JSON.parse(commit({userId:owner},commitNk,request,snapshot,'fixture',3600,'profile-v1',{}, {},'*',{})).success,true);
snapshot.source_versions.player_inventory='changed';
assert.throws(()=>commit({userId:owner},commitNk,request,snapshot,'fixture',3600,'profile-v1',{}, {},'*',{}),/MATCH_SNAPSHOT_INVALID/);
assert.equal(calls,1);
checks.push('start_transport_binds_equipment_source_version_before_sql_commit');
for(const mutate of [x=>x.state.skills=[],x=>x.state.skills.push(clone(x.state.skills[0])),x=>x.state.skills[0].id='other',
 x=>x.state.skills[0].levels[0].level=2,x=>x.state.skills[0].element='invalid']){
 f=fixture();mutate(f);assert.throws(()=>build(f.nk,owner,f.inventory));
}
checks.push('selected_skill_missing_duplicate_wrong_identity_or_schema_rejects');
f=fixture();f.state.skills[0].element='water';const mismatched=build(f.nk,owner,f.inventory);
assert.equal(mismatched.equipped[0].definition.element,'metal');assert.equal(mismatched.skills[0].element,'water');
checks.push('fixed_skill_element_retained_independently_of_equipment_element');
const old=clone(block);old.version=1;delete old.skills;
assert.deepEqual(clone(read(old)),old);
for(const bad of [Object.assign(clone(old),{version:2}),Object.assign(clone(block),{skills:[]})])assert.throws(()=>read(bad));
checks.push('legacy_v1_read_does_not_recompute_skills_and_v2_requires_exact_skill_set');
const projection=get('economyCampaignTalismanProjection'),durability=get('economyCampaignDurabilityPlan');
f=fixture();const frozen=build(f.nk,owner,f.inventory),runTalisman=projection(frozen);
const current=clone(f.inventory.value.items);current[1].durability=7;
const beforeDurability=clone(current);f.state.progression.talisman_system.default_durability_loss_win=99;
f.state.definition.attributes.durability_cost_per_battle=99;
const custom=Number(frozen.equipped[0].definition.durability_cost_per_battle);
const expected=custom>0?custom:frozen.rules.default_durability_loss_win;
assert.equal(durability(frozen,runTalisman,current,true).durability,Math.max(0,7-expected));
assert.deepEqual(current,beforeDurability);
checks.push('frozen_durability_preserves_prior_cast_wear_and_ignores_current_catalog_with_no_input_mutation');
const three=clone(frozen);three.equipped[0].definition.durability_cost_per_battle=3;
assert.equal(durability(three,projection(three),current,true).durability,4);
assert.equal(durability(three,projection(three),current,false).durability,1);
current[1].durability=0;assert.equal(durability(three,projection(three),current,false).durability,0);current[1].durability=7;
checks.push('custom_battle_loss_doubles_on_defeat_and_never_goes_below_zero');
const defaults=clone(three);defaults.equipped[0].definition.durability_cost_per_battle=0;
defaults.rules.default_durability_loss_win=0;defaults.rules.default_durability_loss_loss=2;
assert.equal(durability(defaults,projection(defaults),current,true).durability,7);
assert.equal(durability(defaults,projection(defaults),current,false).durability,5);
checks.push('stored_default_zero_is_preserved_and_loss_default_does_not_use_live_rules');
for(const change of [x=>x.pop(),x=>x.push(clone(x[1])),x=>x[1].instance_id='different',x=>x[1].item_id='talisman_999',
 x=>x[1].is_equipped=false,x=>x[1].quantity=2,x=>x[1].level++,x=>x[1].skill_id='other',
 x=>x[1].max_battle_uses=999,x=>x[1].durability=Infinity,x=>x[1].durability=-1,x=>x[1].durability=1.5,x=>x[1].durability=101]){
 const invalid=clone(current);change(invalid);assert.throws(()=>durability(three,projection(three),invalid,true),/MATCH_EQUIPMENT_STATE_CONFLICT/);
}
assert.throws(()=>durability(three,{...projection(three),durability_cost_per_battle:1},current,true),/MATCH_EQUIPMENT_STATE_CONFLICT/);
assert.throws(()=>durability(three,null,current,true),/MATCH_EQUIPMENT_STATE_CONFLICT/);
checks.push('changed_missing_duplicate_or_malformed_current_equipment_and_tampered_run_projection_reject');
const none=clone(three);none.equipped=[];none.skills=[];
assert.equal(projection(none),null);assert.equal(durability(none,null,[],true).index,-1);
assert.throws(()=>durability(none,null,current,true),/MATCH_EQUIPMENT_STATE_CONFLICT/);
checks.push('empty_initial_loadout_has_no_wear_and_cannot_gain_new_equipment_mid_run');
const legacyCtx=vm.createContext({parseJsonb:value=>value});
vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build/inventory_rpc.js'),'utf8'),legacyCtx);
const ensureLegacy=vm.runInContext('talismanEnsureLegacyAdmission',legacyCtx);
for(const missing of [x=>delete x.instance_id,x=>delete x.durability]){
 f=fixture();missing(f.inventory.value.items[1]);assert.throws(()=>build(f.nk,owner,f.inventory),/MATCH_EQUIPMENT_INPUTS_INVALID/);
}
let legacyWrites=[],legacyInv={version:'inv-1',permissionRead:1,value:{items:[
 {item_id:'talisman_1',quantity:1,level:2,is_equipped:true,current_stats:{hp:690,def:14.9}}]}},legacyActive=false;
const legacyNk={
 storageRead:()=>[
  {collection:'player_inventory',key:'items',userId:owner,version:legacyInv.version,permissionRead:legacyInv.permissionRead,value:clone(legacyInv.value)},
  ...(legacyActive?[{collection:'player_stage_runs',key:'active',userId:owner,version:'r1',value:{status:'active'}}]:[])
 ],
 storageWrite:rows=>{legacyWrites.push(rows[0]);legacyInv.value=clone(rows[0].value);legacyInv.version='inv-2';},
 sqlQuery:()=>[{id:'talisman_1',attributes:{max_durability:100,max_level:30}}]
};
legacyActive=true;assert.equal(ensureLegacy(legacyNk,owner),false);assert.equal(legacyWrites.length,0);
legacyActive=false;assert.equal(ensureLegacy(legacyNk,owner),true);assert.equal(legacyWrites.length,1);
const patched=legacyInv.value.items[0];
assert.equal(patched.instance_id,'legacy:'+owner+':talisman_1');assert.equal(patched.durability,100);
assert.equal(patched.quantity,1);assert.equal(patched.level,2);assert.deepEqual(patched.current_stats,{hp:690,def:14.9});
assert.equal(ensureLegacy(legacyNk,owner),false);
checks.push('legacy_admission_backfills_identity_and_durability_without_altering_stats_and_error_maps_to_equipment');
for(const [name,edit,expected,itemId] of [
 ['legacy_spare_23',items=>{
  Object.assign(items[0],{level:1,durability:85});
  items[1]={item_id:'talisman_23',quantity:1,is_equipped:false};
 },false,'talisman_23'],
 ['distinct_instances',()=>{},false],
 ['spare_first',items=>items.reverse(),false],
 ['missing_durability',items=>delete items[0].durability,true],
 ['duplicate_identity',items=>items[1].instance_id=items[0].instance_id,'reject'],
 ['ambiguous_legacy',items=>delete items[0].instance_id,'reject'],
 ['two_equipped',items=>items[1].is_equipped=true,'reject'],
 ['stacked_equipped',items=>items[0].quantity=2,'reject'],
 ['invalid_durability',items=>items[0].durability=101,'reject']
]){
 const sample=fixture(itemId),equipped=sample.inventory.value.items[1];
 const items=[equipped,{...clone(equipped),instance_id:'spare',is_equipped:false}];
 edit(items);
 legacyWrites=[];
 legacyInv={version:'inv-1',permissionRead:1,value:{items}};
 const before=clone(legacyInv);
 if(expected==='reject'){
  assert.throws(()=>ensureLegacy(legacyNk,owner),/MATCH_EQUIPMENT_INPUTS_INVALID/,name);
 }else{
  assert.equal(ensureLegacy(legacyNk,owner),expected,name);
  assert.equal(ensureLegacy(legacyNk,owner),false,name);
  sample.inventory.value=clone(legacyInv.value);
  const selected=build(sample.nk,owner,sample.inventory).equipped;
  assert.equal(selected.length,1,name);
  assert.equal(selected[0].instance_id,equipped.instance_id,name);
 }
 assert.equal(legacyWrites.length,expected===true?1:0,name);
 if(expected===true)before.value.items[0].durability=100;
 assert.deepStrictEqual(legacyInv.value,before.value,name);
 checks.push('same_talisman_'+name);
}
const report={status:'PASS',scope:'owned equipment raw input compiler; no combat assembly or handler cutover',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),'nakama/data/modules/progression_rpc.ts',
 'tests/test_logging_campaign_equipment_inputs.cjs','tests/fixtures/c277_campaign_equipment.cjs','data/items.json','data/skills.json','data/progression.json'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['complete combat/progression assembly','handler/client routing','production rollout and capacity']};
const position=process.argv.indexOf('--output');if(position>=0)fs.writeFileSync(path.resolve(process.argv[position+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS campaign equipment inputs: '+checks.length+' groups');
