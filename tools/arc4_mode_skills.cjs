'use strict';
// C291 candidate authoring. Admission stays closed until runtime and VFX pass.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const source=()=>read(path.resolve(__dirname,'../data/c239_arc4_migration.json'));
const design=()=>read(path.resolve(__dirname,'../../output/arc1-7-skill-modes/effects.json')).skills.filter(row=>row.arc===4);
const geometry={
 vent:{shape:'sector',radius:110,angle_degrees:100},
 overpressure:{shape:'disk',radius:100},
 piercing_shot:{shape:'lane',length:500,width:28},
 fan_follow:{shape:'projectile_fan',count:2,radius:9,range:300,speed:360,angles_degrees:[-25,25],lifetime:300/360},
 dash:{shape:'capsule',length:210,width:42,speed:420},
 anchor_burst:{shape:'disk',radius:65},
 front_guard:{shape:'frontal_guard',angle_degrees:120,duration:3,turn_speed_degrees:60},
 shield_counter:{shape:'sector',radius:110,angle_degrees:100},
 cannon:{shape:'lane',length:600,width:48},
 cannon_phase:{shape:'disk_sequence',radius:75,range:550,mark_offsets:[0,.8,1.6],release_offsets:[1.8,2.6,3.4]},
 open_core:{shape:'self_vulnerability',duration:2.5,still_seconds:1},
 mecha_phase:{shape:'lane_sector_sequence',line_length:500,line_width:40,sector_radius:160,sector_angle_degrees:100,warning_each:[1.4,1.2],step_rest:.7}
};
const coefficient={vent:.65,overpressure:.85,piercing_shot:1,fan_follow:.35,dash:.8,anchor_burst:.55,front_guard:0,shield_counter:.8,cannon:1.1,cannon_phase:.6,open_core:0,mecha_phase:1};
const trigger={
 vent:{event:'basic_completed',count:3,replaces_next_basic:true},
 overpressure:{event:'hp_threshold',threshold:.35,once:true},
 piercing_shot:{event:'basic_completed',count:3,replaces_next_basic:true},
 fan_follow:{event:'parent_release',parent:'piercing_shot',max_per_parent:1},
 dash:{event:'target_in_range',min_range:100,max_range:300},
 anchor_burst:{event:'parent_endpoint',parent:'dash'},
 front_guard:{event:'target_in_range',range:200},
 shield_counter:{event:'parent_natural_end',parent:'front_guard'},
 cannon:{event:'replace_boss_cast',parent:'metal_shatter'},
 cannon_phase:{event:'hp_threshold',threshold:.40,once:true,replaces_next_boss_cast:true},
 open_core:{event:'active_boss_cast_completed',count:2},
 mecha_phase:{event:'hp_threshold',threshold:.40,once:true,replaces_next_boss_cycle:true}
};
function authorSkill(row){
 const kind=row.recipe;assert(geometry[kind]&&trigger[kind]&&coefficient[kind]!==undefined,row.id);
 const element=coefficient[kind]===0?'neutral':'metal';
 const params={schema_version:4,arc_id:'arc_iron_bastion',behaviour:kind,
  timing:{windup:row.windup_s,recovery:row.recovery_s,cooldown:kind==='open_core'?12:row.cooldown_s,initial_delay:row.initial_delay_s},
  trigger:structuredClone(trigger[kind]),geometry:structuredClone(geometry[kind]),
  damage:{element,coefficient:coefficient[kind],allow_crit:false,inherit_basic_effects:false},
  target:{lock:'cast_start',retarget:false,max_pending_seconds:5},
  limits:{max_instances:1,consume_on_cancel:true},
  interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},
  visual:{package:'metal',binding:row.vfx_id,raw_snapshot:false},
  arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,max_boss_markers:20,evade_speed_min:196,evade_padding:8}};
 if(kind==='vent')params.status={id:'slow',percent:.20,duration:1.5};
 if(kind==='overpressure')params.recovery_lock={movement:true,attack:true,duration:1.5};
 if(kind==='fan_follow')params.hit_group={max_hits_per_target:1,parent_ttl:.84};
 if(kind==='front_guard')params.guard={direct_hit_multiplier:.65,slow_fraction:.25,ignore_dot:true,ignore_reflect:true,ignore_true:true,missing_direction_no_reduction:true};
 if(kind==='shield_counter')params.sequence={natural_expiry_only:true};
 if(kind==='cannon_phase'||kind==='mecha_phase')params.sequence={spent_after_admission:true,step_recovery:1,death_cancels:true};
 if(kind==='open_core'||kind==='mecha_phase')params.vulnerability={defense_penalty:.20,duration:2.5,max_same_group:true};
 if(kind==='open_core')params.shield={remove_new_generic_mitigation_only:true,preserve_normal_shield:true};
 if(kind==='mecha_phase')params.damage.step_coefficients=[1,.9];
 return {id:row.id,display_name:row.skill_name,kind:'native',executor:'enemy_trait',element,
  levels:[{level:1,payload:{id:`arc_mode_${row.mode}`,display_name:row.skill_name,element,params}}]};
}
function buildUnretimed(){
 const migration=source(),rows=design();assert.equal(migration.arc_id,'arc_iron_bastion');
 assert.equal(migration.stages.length,10);assert.equal(rows.length,12);
 const skills=Object.fromEntries(rows.map(row=>[row.id,authorSkill(row)]));assert.equal(Object.keys(skills).length,12);
 const pairs={};for(const row of rows)(pairs[row.species_id]??={})[row.mode]=row.id;
 assert.equal(Object.keys(pairs).length,6);for(const pair of Object.values(pairs))assert(pair.epic&&pair.legend);
 let entries=0;for(const stage of migration.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  entries++;assert.deepEqual(entry.elements??entry.random_elements?.pool,['metal']);assert(pairs[entry.species_id]);
 }
 assert.equal(entries,936);
 return {migration,skills,pairs,summary:{arc_id:migration.arc_id,stages:10,waves:200,entries,skills:12,status:'CANDIDATE_NOT_ADMITTED'}};
}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module)console.log(JSON.stringify(build().summary));
module.exports={build,authorSkill};
