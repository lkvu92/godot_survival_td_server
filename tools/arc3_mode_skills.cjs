'use strict';
// C290 candidate authoring. It is not admitted by the native catalog until the client is ready.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const source=()=>read(path.resolve(__dirname,'../data/c239_arc3_migration.json'));
const design=()=>read(path.resolve(__dirname,'../../output/arc1-7-skill-modes/effects.json')).skills.filter(row=>row.arc===3);
const geometry={
 root_shot:{shape:'projectile',radius:10,range:400,speed:260,lifetime:400/260},
 seed:{shape:'disk',radius:55,delay:1},
 spore:{shape:'tick_disk',radius:80,duration:2,tick_interval:.5,ticks:4},
 death_burst:{shape:'disk',radius:60},
 web:{shape:'status_disk',radius:60,duration:3},
 dash:{shape:'capsule',length:210,width:42,speed:420},
 heal_allies:{shape:'ally_radius',radius:180,max_recipients:3},
 self_root_heal:{shape:'self_channel',duration:3,ticks:[1,2,3]},
 root_nodes:{shape:'aux_nodes',offsets:[-100,100],node_lifetime:2.4,node_hp_fraction:.03,pool_radius:65,pool_duration:2,pool_release_offsets:[0,.4,.8],pool_tick_interval:.5,pool_ticks:4},
 root_phase:{shape:'lane_sequence',length:240,width:50,y_offsets:[-90,90,0],release_offsets:[0,.8,1.6],warning_each:1},
 three_heads:{shape:'sector_sequence',radius:220,angle_degrees:60,offsets_degrees:[-60,60,0],release_offsets:[0,.8,1.6],warning_each:1.2},
 hydra_heal:{shape:'self_channel',duration:3}
};
const damage={root_shot:1,seed:.45,spore:.12,death_burst:.45,web:0,dash:.8,heal_allies:0,self_root_heal:0,root_nodes:.12,root_phase:.55,three_heads:.35,hydra_heal:0};
const trigger={
 root_shot:{event:'stationary_target',seconds:1.5,range:400},
 seed:{event:'parent_endpoint',parent:'root_shot'},
 spore:{event:'target_in_range',range:180},
 death_burst:{event:'death_commit',once:true},
 web:{event:'basic_completed'},
 dash:{event:'parent_completed',parent:'web',min_range:100,max_range:300},
 heal_allies:{event:'injured_ally',radius:180,min_missing_fraction:.02},
 self_root_heal:{event:'hp_threshold',threshold:.35,once:true},
 root_nodes:{event:'replace_boss_cast',parent:'wood_swamp'},
 root_phase:{event:'hp_threshold',threshold:.40,once:true},
 three_heads:{event:'replace_boss_cast',parent:'wood_swamp'},
 hydra_heal:{event:'hp_threshold',threshold:.35,once:true}
};
function authorSkill(row){
 const kind=row.recipe;assert(geometry[kind]&&trigger[kind]&&damage[kind]!==undefined,row.id);
 const element=damage[kind]===0?'neutral':'wood';
 const initial_delay=['a3_ancient_treant','a3_poison_hydra'].includes(row.species_id)?6:4;
 const params={schema_version:3,arc_id:'arc_verdant_realm',behaviour:kind,
  timing:{windup:row.windup_s,recovery:row.recovery_s,cooldown:row.cooldown_s,initial_delay},
  trigger:structuredClone(trigger[kind]),geometry:structuredClone(geometry[kind]),
  damage:{element,coefficient:damage[kind],allow_crit:false,inherit_basic_effects:false},
  target:{lock:'cast_start',retarget:false,max_pending_seconds:5},
  limits:{max_instances:1,consume_on_cancel:true},
  interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},
  visual:{package:'wood',binding:`VFX-3-${row.species_id}-${row.mode}`,raw_snapshot:false},
  arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,max_boss_markers:20,evade_speed_min:196,evade_padding:8}};
 if(kind==='root_shot')params.interrupt.damage_fraction=.08;
 if(kind==='seed')params.sequence={delay:1,only_after_parent_endpoint:true};
 if(kind==='spore'||kind==='root_nodes')params.hit_group={max_damage_fraction_of_attack:.48,per_target_per_cast:true};
 if(kind==='web')params.status={id:'slow',percent:.20,duration:.5,area_duration:3};
 if(kind==='heal_allies')params.heal={fraction:.02,max_recipients:3,recipient_window:6,recipient_cap_fraction:.02,exclude_caster:true,exclude_auxiliary:true};
 if(kind==='self_root_heal')params.heal={fraction_per_tick:.01,ticks:[1,2,3],break_damage_fraction:.05};
 if(kind==='root_nodes')params.auxiliary={count:2,hp_fraction:.03,defense:0,reward:false,buffable:false,element:null};
 if(kind==='root_phase')params.sequence={spent_after_admission:true,step_recovery:1,death_cancels:true};
 if(kind==='hydra_heal')params.heal={success_fraction:.04,break_damage_fraction:.05,break_defense_penalty:.15,penalty_duration:2};
 return {id:row.id,display_name:row.skill_name,kind:'native',executor:'enemy_trait',element,
  levels:[{level:1,payload:{id:`arc_mode_${row.mode}`,display_name:row.skill_name,element,params}}]};
}
function buildUnretimed(){
 const migration=source(),rows=design();assert.equal(migration.arc_id,'arc_verdant_realm');
 assert.equal(migration.stages.length,10);assert.equal(rows.length,12);
 const skills=Object.fromEntries(rows.map(row=>[row.id,authorSkill(row)]));
 assert.equal(Object.keys(skills).length,12);
 const pairs={};for(const row of rows)(pairs[row.species_id]??={})[row.mode]=row.id;
 assert.equal(Object.keys(pairs).length,6);for(const pair of Object.values(pairs))assert(pair.epic&&pair.legend);
 let entries=0;for(const stage of migration.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  entries++;assert.deepEqual(entry.elements??entry.random_elements?.pool,['wood']);assert(pairs[entry.species_id]);
 }
 assert.equal(entries,965);
 return {migration,skills,pairs,summary:{arc_id:migration.arc_id,stages:10,waves:200,entries,skills:12,status:'CANDIDATE_NOT_ADMITTED'}};
}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module)console.log(JSON.stringify(build().summary));
module.exports={build,authorSkill};
