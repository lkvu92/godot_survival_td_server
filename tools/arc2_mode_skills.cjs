'use strict';
// C289 review bundle only. Explicit design data is not a published catalog.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const source=()=>read(path.join(root,'data/c239_arc2_migration.json'));
const design=()=>read(path.join(root,'../output/arc1-7-skill-modes/effects.json')).skills.filter(s=>s.arc===2);
const clone=structuredClone;
const timing=(r)=>({windup:r.windup_s,recovery:r.recovery_s,cooldown:r.cooldown_s,initial_delay:r.species_id.includes('golem')||r.species_id.includes('medium')?6:4});
function authorSkill(r){
 const coefficient={frost_strike:.70,death_burst:.45,dash:.80,mist:0,charge_shot:1,split_bolt:.25,crystal_shell:.50,spikes:.35,core_check:.55,ice_rings:.65,ghost_check:.80,false_mark:.80}[r.recipe];
 assert(coefficient!==undefined,r.id);
 const element=coefficient===0?'neutral':'water';
 const geometry={frost_strike:{shape:'sector',radius:70,angle_degrees:90},death_burst:{shape:'disk',radius:60},dash:{shape:'capsule',length:210,width:42,speed:420},mist:{shape:'disk',radius:65},charge_shot:{shape:'projectile',radius:10,range:420,speed:280,lifetime:1.5},split_bolt:{shape:'projectile_fan',radius:8,range:180,speed:240,lifetime:.75,angles_degrees:[-30,0,30]},crystal_shell:{shape:'self_then_disk',radius:75},spikes:{shape:'projectile_radial',radius:8,range:180,speed:240,lifetime:.75,angles_degrees:[0,90,180,270]},core_check:{shape:'disk',radius:65,range:500},ice_rings:{shape:'sequence',steps:[{shape:'annulus',inner_radius:90,radius:170,warning:1.8},{shape:'disk',radius:75,warning:1.2}]},ghost_check:{shape:'disk',radius:110,range:500},false_mark:{shape:'decoy_pair',radius:100,separation:160}}[r.recipe];
 const trigger={frost_strike:{event:'basic_hit',count:3},death_burst:{event:'death_commit',once:true},dash:{event:'chase',seconds:3,min_range:100,max_range:300},mist:{event:'parent_completed',parent:'dash'},charge_shot:{event:'target_in_range',range:420},split_bolt:{event:'parent_endpoint',parent:'charge_shot'},crystal_shell:{event:'target_in_range',range:180},spikes:{event:'parent_completed',parent:'crystal_shell'},core_check:{event:'replace_boss_cast',parent:'ice_trinity'},ice_rings:{event:'hp_threshold',threshold:.4,once:true},ghost_check:{event:'replace_boss_cast',parent:'ice_linglong'},false_mark:{event:'hp_threshold',threshold:.4,once:true}}[r.recipe];
 const params={schema_version:2,arc_id:'arc_frozen_realm',behaviour:r.recipe,timing:timing(r),trigger,geometry,damage:{element,coefficient,allow_crit:false,inherit_basic_effects:false},target:{lock:'cast_start',retarget:false,max_pending_seconds:5},limits:{max_instances:1,consume_on_cancel:true},interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},visual:{package:'ice',binding:`VFX-2-${r.species_id}-${r.mode}`,raw_snapshot:false},arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,evade_speed_min:196,evade_padding:8}};
 if(r.recipe==='mist')Object.assign(params,{duration:2,status:{id:'slow',percent:.20,duration:.5}});
 if(r.recipe==='frost_strike')params.status={id:'slow',percent:.20,duration:1.5,requires_hp_damage:true};
 if(r.recipe==='crystal_shell')Object.assign(params,{buff:{defense_increase:.25,duration:2},status:{id:'slow',percent:.15,duration:1,requires_hp_damage:true}});
 if(r.recipe==='core_check')params.sequence={sample_at:[0,.35,.70],release_at:[1.8,2.15,2.50],skip_last_on_damage_fraction:.06};
 if(r.recipe==='ghost_check'||r.recipe==='charge_shot')params.interrupt_damage_fraction=r.recipe==='ghost_check'?.05:.08;
 if(r.recipe==='ice_rings'||r.recipe==='false_mark')params.sequence={transition:1.8,step_recovery:1};
 return {id:r.id,display_name:r.skill_name,kind:'native',executor:'enemy_trait',element,levels:[{level:1,payload:{id:`arc_mode_${r.mode}`,display_name:r.skill_name,element,params}}]};
}
function authorSkills(records){return Object.fromEntries(records.map(r=>[r.id,authorSkill(r)]));}
const variantId=(id,element)=>element==='water'?id:`${id}_${element}`;
const add=(skill_id)=>({skill_id,level:1,slot:'generic_skills'});
function authorVariants(records){
 const skills=authorSkills(records);
 const extras=[['a2_snow_skeleton','earth'],['a2_horn_cactus','wood']];
 for(const [species,element] of extras)for(const row of records.filter(r=>r.species_id===species)){
  if(skills[row.id].element==='neutral')continue;
  const skill=clone(skills[row.id]);skill.id=variantId(row.id,element);
  skill.element=element;skill.levels[0].payload.element=element;
  skill.levels[0].payload.params.damage.element=element;
  skill.levels[0].payload.params.visual.binding+=`-${element}`;
  skills[skill.id]=skill;
 }
 return skills;
}
function buildMigration(input,records){
 assert.equal(input.arc_id,'arc_frozen_realm');assert.equal(input.stages.length,10);
 assert.equal(records.length,12);const seen=new Set(),bySpecies={};
 for(const row of records){
  assert(row.species_id in input.species && ['epic','legend'].includes(row.mode));
  assert(!seen.has(row.id));seen.add(row.id);
  (bySpecies[row.species_id]??={})[row.mode]=row;
 }
 assert.equal(Object.keys(bySpecies).length,6);
 for(const pair of Object.values(bySpecies))assert.deepEqual(Object.keys(pair).sort(),['epic','legend']);
 const result=clone(input),authorVariantsCache=authorVariants(records);let entries=0;
 for(const stage of result.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  entries++;const pair=bySpecies[entry.species_id];assert(pair);
  for(const mode of ['epic','legend']){
   const override=entry.difficulty_overrides[mode];assert(override);
   const refsFor=element=>[add(authorVariantsCache[pair.epic.id].element==='neutral'?pair.epic.id:variantId(pair.epic.id,element)),...(mode==='legend'?[add(authorVariantsCache[pair.legend.id].element==='neutral'?pair.legend.id:variantId(pair.legend.id,element))]:[])];
   if(override.loadout_template_id){
    const base=result.loadout_templates[override.loadout_template_id];assert(base);
    const template=clone(base);
    for(const [element,list] of Object.entries(template)){
     assert(Array.isArray(list));
     const used=entry.elements??entry.random_elements?.pool;
     template[element]=[...list.filter(ref=>!seen.has(ref.skill_id)&&!String(ref.skill_id).startsWith(pair.epic.id+'_')&&!String(ref.skill_id).startsWith(pair.legend.id+'_')),...(used.includes(element)?refsFor(element):[])];
    }
    const hash=crypto.createHash('sha256').update(JSON.stringify(template)).digest('hex').slice(0,16);
    const id=`c289_${entry.species_id}_${mode}_${hash}`;
    if(result.loadout_templates[id])assert.deepEqual(result.loadout_templates[id],template);
    result.loadout_templates[id]=template;override.loadout_template_id=id;
   }else{
    assert(Array.isArray(override.skills));
    const elements=entry.elements??entry.random_elements?.pool;assert.deepEqual(elements,['water'],'Inline multi-element entry requires an explicit per-element loadout');
    override.skills=[...override.skills.filter(ref=>!seen.has(ref.skill_id)),...refsFor('water')];
   }
  }
 }
 return {migration:result,skills:authorVariantsCache,summary:{status:'REVIEW_ONLY_NOT_PUBLISHED',arc_id:input.arc_id,stages:result.stages.length,waves:result.stages.reduce((n,s)=>n+s.waves.length,0),entries,skills:seen.size}};
}
function buildUnretimed(){return buildMigration(source(),design());}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module)console.log(JSON.stringify(build().summary));
module.exports={build,buildMigration,authorSkills};
