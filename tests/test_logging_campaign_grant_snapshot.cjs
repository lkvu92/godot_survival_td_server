const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),clone=x=>JSON.parse(JSON.stringify(x));
for(const name of ['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc','inventory_rpc'])
 vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),checks=[],fixture=()=>require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);
const setup=()=>{const f=fixture();f.state.source.difficulty[0].loot_table=[{item_id:'stack',quantity:5,drop_rate:1},{item_id:'unique',quantity:2,drop_rate:1},{item_id:'talisman_fragment_1',quantity:3,drop_rate:1}];
 f.state.source.grant_items.push({id:'stack',stackable:true,max_stack:3},{id:'unique',stackable:false,max_stack:1});return f;};
let f=setup(),snapshot=f.run();assert.equal(f.state.calls,1);assert.equal(snapshot.reward_rules.version,2);
const inputs=snapshot.reward_rules.grant_inputs;
assert.equal(inputs.items.find(x=>x.id==='stack').max_stack,3);assert.equal(inputs.items.find(x=>x.id==='unique').stackable,false);
assert.equal(inputs.items.find(x=>x.id==='talisman_fragment_1').max_stack,999999);
const saved=clone(snapshot);f.state.source.grant_items[2].max_stack=999;assert.deepEqual(clone(snapshot),saved);
checks.push('coherent_single_source_compiles_bound_effective_item_and_builtin_fragment_definitions');
f=setup();f.state.source.grant_items[2].max_stack=0;f.state.source.grant_items[2].stackable=null;
const normalized=f.run().reward_rules.grant_inputs.items.find(x=>x.id==='stack');assert.equal(normalized.max_stack,999);assert.equal(normalized.stackable,true);
for(const mutate of [f=>f.state.source.grant_items.splice(2,1),f=>f.state.source.grant_items.push(clone(f.state.source.grant_items[2])),
 f=>f.state.source.grant_items[2].max_stack='invalid',f=>f.state.source.grant_items[2].stackable='true',f=>delete f.state.source.grant_items]){
 f=setup();mutate(f);assert.throws(()=>f.run());
}
checks.push('helper_defaults_preserved_and_missing_duplicate_invalid_captured_rows_fail_admission');
const read=get('economyCampaignReadSnapshot');assert.deepEqual(clone(read(snapshot)),saved);
for(const mutate of [x=>delete x.reward_rules.grant_inputs,x=>x.reward_rules.grant_inputs=JSON.stringify(x.reward_rules.grant_inputs),x=>x.reward_rules.grant_inputs.items.pop(),
 x=>x.reward_rules.grant_inputs.items.push({id:'extra',stackable:true,max_stack:1}),x=>x.reward_rules.version=3]){
 const bad=clone(snapshot);mutate(bad);assert.throws(()=>read(bad),/MATCH_SNAPSHOT_INVALID/);
}
const legacy=clone(snapshot);legacy.reward_rules.version=1;delete legacy.reward_rules.grant_inputs;
assert.equal(read(legacy).reward_rules.grant_inputs,undefined);
checks.push('full_reader_binds_reward_v2_grants_and_preserves_legacy_v1_without_synthesis');
const grant=get('serverGrantInventoryItem'),scope=get('economyCampaignGrantScope')({sqlQuery(){assert.fail('live item catalog forbidden');}},inputs,snapshot.reward_rules),items=[];
assert(grant(scope.nk,items,'stack',5));assert.deepEqual(items.map(x=>x.quantity),[3,2]);
checks.push('stored_definitions_drive_real_grant_algorithm_without_live_catalog_after_config_drift');
const sources=['nakama/data/modules/progression_rpc.ts','nakama/data/modules/build/progression_rpc.js','tests/test_logging_campaign_grant_snapshot.cjs','tests/fixtures/c277_campaign_snapshot.cjs'];
fs.writeFileSync(path.join(root,'docs/reports/C277_GRANT_SNAPSHOT_TESTS.json'),JSON.stringify({status:'PASS',checks,
 scope:'coherent snapshot and full reader plus real item helper; native business settlement separate',source_sha256:Object.fromEntries(sources.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex')]))},null,2)+'\n');
console.log('PASS C277 grant snapshot: '+checks.length+' groups');
