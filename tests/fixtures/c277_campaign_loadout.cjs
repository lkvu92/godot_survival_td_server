const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../..'),clone=value=>JSON.parse(JSON.stringify(value));
const owner='00000000-0000-0000-0000-000000006501';
function fixture(build){
 const hero={id:'hero_fixture',element:'water',auto_basic_attack:true,basic_attack_range:100,
  attributes:{hp:100,atk:10,def:2,move_speed:100,attack_speed:100,attack_range:100},level_up_stats:{atk:1.1},
  starting_skills:['skill_shared'],skill_pool:['skill_shared']};
 const skills=['hero_basic_attack','skill_shared'].map(id=>({id,element:id==='hero_basic_attack'?'neutral':'metal',
  skill_class:'active',activation:'auto',skill_type:'projectile',hero_level_unlock:1,criteria_unlock:{},cast_config:{},
  levels:[{level:1,stats:{damage_pct:100},description_rows:['PRIVATE']}]}));
 const attributes={element:'metal',skill_id:'skill_shared',max_level:30,max_durability:100,max_battle_uses:3,
  durability_cost_per_cast:1,durability_cost_per_battle:3,base_stats:{atk:20},stat_growth:{atk:1.6}};
 const config={persistent_leveling:{max_user_level:3,max_hero_level:3,user_exp_required:[10,20,0],hero_exp_required:[10,20,0]},
  talisman_system:{max_equipped_talismans:1,durability_tiers:null,default_durability_loss_win:3,default_durability_loss_loss:6}};
 const seed=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8').replace(/^\uFEFF/,''));
 config.combat_speed=seed.combat_speed;config.element_combat=seed.element_combat;
 const roots=JSON.parse(fs.readFileSync(path.join(root,'data/spirit_roots.json'),'utf8').replace(/^\uFEFF/,''));
 const law_config=[{unlock_level:35,max_level:1,charm_item_id:'than_luan_boost_charm',charm_multiplier:1.5}];
 const law_levels=[{level:1,aura_id:'tl_1',gold_cost:'0',success_rate:100,materials:[],
  persistent_damage_reduction:.003,dot_damage_reduction:.006,control_duration_reduction:.008,crit_rate:.025,crit_damage:.125}];
 const state={catalog:{heroes:[hero],items:[{id:'talisman_1',attributes}],skills,config:[{value:config}],roots,templates:[],law_config,law_levels},queries:[],binary:false,limit:false};
 const object=(collection,key,version,value)=>({userId:owner,collection,key,version,value});
 const profile=object('player_profiles','main','p-v1',{level:3,main_element:'water',element_affinities:{water:5}});
 const heroes=object('player_heroes','states','h-v1',{heroes:[{hero_id:hero.id,owned:true,level:1}]});
 const inventory=object('player_inventory','items','i-v1',{items:[{item_id:'talisman_1',instance_id:'instance',quantity:1,is_equipped:true,
  level:1,durability:100,current_stats:{atk:20}}]});
 const nk={sqlQuery(sql,params){state.queries.push([sql,params]);assert(sql.startsWith('WITH hero AS MATERIALIZED'));
  assert(/crit_rate, crit_damage FROM game_than_luan_levels ORDER BY level ASC LIMIT 101/.test(sql));
  assert(sql.includes('LIMIT 66')&&sql.includes("key='progression' LIMIT 2"));assert.deepEqual(clone(params),['hero_fixture',state.catalog.items.length?'talisman_1':null]);
  assert(sql.includes('captured AS MATERIALIZED')&&sql.includes('octet_length(catalog_text)>262144'));
  return [{catalog:state.limit?null:state.text?JSON.stringify(state.catalog):state.binary?Array.from(Buffer.from(JSON.stringify(state.catalog))):clone(state.catalog),catalog_limit:state.limit}];},sqlExec(){assert.fail('write')},storageWrite(){assert.fail('write')}};
 return {state,profile,heroes,inventory,nk,run(){return build(nk,owner,'hero_fixture',profile,heroes,inventory)}};
}
module.exports={fixture};
