const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../..'),clone=value=>JSON.parse(JSON.stringify(value)),owner='00000000-0000-0000-0000-000000006501';
function fixture(itemId){
 const catalog=JSON.parse(fs.readFileSync(path.join(root,'data/items.json'),'utf8').replace(/^\uFEFF/,''));
 const progression=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8').replace(/^\uFEFF/,''));
 const definition=clone(catalog.find(item=>item.category==='talisman'&&(!itemId||item.id===itemId)));
 const skillCatalog=JSON.parse(fs.readFileSync(path.join(root,'data/skills.json'),'utf8').replace(/^\uFEFF/,''));
 const skill=clone(skillCatalog.find(row=>row.id===definition.attributes.skill_id));
 skill.hero_level_unlock=skill.hero_level_unlock===undefined?1:skill.hero_level_unlock;
 skill.criteria_unlock=skill.createria_unlock||skill.criteria_unlock||{};skill.cast_config=skill.cast_config||{};
 const skillId=skill.id,state={definition,progression,skills:[skill],queries:[]};
 const inventory={userId:owner,collection:'player_inventory',key:'items',version:'inventory-v1',value:{private:'PRIVATE',items:[
  {item_id:'potion',quantity:5},
  {instance_id:'instance-one',item_id:definition.id,quantity:1,is_equipped:true,level:2,durability:20,
   current_stats:{atk:25,speed_pct:5},base_rolled_stats:{atk:20},private:'PRIVATE',display_name:'PRIVATE'}]}};
 const nk={sqlQuery(sql,params){state.queries.push([sql,params]);assert(sql.startsWith('SELECT'));
  if(sql.includes('game_skills')){assert(sql.endsWith('LIMIT 65'));assert.deepEqual(JSON.parse(params[0]),[skillId]);return state.skills;}
  assert(sql.endsWith('LIMIT 2'));
  if(sql.includes('game_config')){assert(sql.includes("value->'talisman_system'"));return [{value:state.progression.talisman_system}];}
  assert(sql.includes("category='talisman'"));assert.deepEqual(clone(params),[definition.id]);return [state.definition];
 },storageWrite(){assert.fail('write')},sqlExec(){assert.fail('write')}};
 return {state,inventory,nk};
}
module.exports={fixture};
