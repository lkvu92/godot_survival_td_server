const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const root=path.resolve(__dirname,'../..'),clone=value=>JSON.parse(JSON.stringify(value)),owner='00000000-0000-0000-0000-000000006501';
function fixture(context){
 const get=name=>vm.runInContext(name,context),build=get('economyCampaignSnapshot');
 const base=require('./c277_campaign_loadout.cjs').fixture(null),rules=clone(get('campaignDefaults')());
 rules.element_rates={metal:100,wood:0,water:0,fire:0,earth:0};rules.campaign_arc_order=1;
 const framework=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8')).enemy_framework;framework.catalog_version='catalog-v1';
 const source={grant_items:[{id:'campaign_sweep_ticket',stackable:true,max_stack:999},{id:'tower_sweep_ticket',stackable:true,max_stack:999}],roadmap:[{value:{version:1,arcs:[{id:'arc_fixture',level_min:1,sort_order:1}],stages:[{id:'stage_fixture',arc_id:'arc_fixture',sort_order:1}],levels:[{stage_id:'stage_fixture',level_id:'normal',sort_order:1}]}}],loadout:[{catalog:base.state.catalog,catalog_limit:false}],stage:[{id:'stage_fixture',arc_id:'arc_fixture',display_name:'Fixture',
  stage_rules:rules,exp_weight:2,is_boss:false}],difficulty:[{exp_multiplier:1.5,gold_reward:100,loot_table:[],boss_loot_table:[],stamina_cost:5}],
  waves:[{wave_id:'wave_1',wave_index:1,display_name:'Wave',entries:[{id:'entry_1',species_id:'stone_ape',count:3,level:1,exp:2,interval:1,start_delay:0,boss:false,skills:[{skill_id:'metal_strike',level:1}]}]}],
  framework:[{value:framework,combat_leveling:JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8')).combat_leveling}],catalog_state:[{version:'catalog-v1'}],release:[{config_version:1,rules:{stamina:{stamina_max:100,stamina_storage_max:200},stage_sweep:clone(get('SWEEP_DEFAULTS')),tower_sweep:clone(get('TOWER_SWEEP_DEFAULTS'))}}],arcs:[{id:'arc_fixture',element:'metal'}],talismans:[]};
 const state={source,calls:0,releaseReads:0,limit:false,binary:false};
 const nk={sqlQuery(sql,params){
  // This fixture exercises the legacy snapshot path with no active V4 release.
  if(sql==='SELECT release_id FROM log_economy.content_release_active WHERE id=1' && params.length===0){
   state.releaseReads++;
   return [];
  }
  state.calls++;assert.equal(state.calls,1);assert(sql.startsWith('WITH loadout AS MATERIALIZED (WITH hero AS MATERIALIZED'));
  assert(sql.includes('octet_length(value::TEXT)>2097152'));assert.deepEqual(clone(params),['hero_fixture','talisman_1','stage_fixture','normal']);
  return [{source:state.limit?null:state.binary?Array.from(Buffer.from(JSON.stringify(source))):clone(source),source_limit:state.limit}];},sqlExec(){assert.fail('write')},storageWrite(){assert.fail('write')}};
 return {base,state,nk,run(){return build(nk,owner,'hero_fixture',base.profile,base.heroes,base.inventory,'stage_fixture','normal',owner,'catalog-v1')}};
}
module.exports={fixture};
