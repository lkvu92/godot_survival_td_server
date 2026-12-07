'use strict';
// C292 authoritative candidate authoring; no database writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const geometry={
 gravity_orb:{shape:'projectile',radius:12,speed:240,range:400,pool_radius:70,pool_duration:2},
 collapse:{shape:'disk',radius:45},quake:{shape:'disk',radius:75,range:450},
 quake_line:{shape:'lane_sequence',length:180,width:40,release_offsets:[1,1.7],warning_duration:1},
 dash:{shape:'capsule',length:210,width:42,speed:420},sand_pop:{shape:'disk',radius:60},
 stone_shell:{shape:'self_shell',duration:3,hp_fraction:.06},
 shell_break:{shape:'disk_group',radius:40,offset:85,angles_degrees:[0,120,240]},
 fault_lines:{shape:'lane_group',length:320,width:48,range:500,angles_degrees:[-35,35]},
 earth_phase:{shape:'disk_annulus_sequence',radius:85,inner_radius:100,outer_radius:180,step_delay:1.3},
 earth_nodes:{shape:'node_lanes',length:360,width:45,node_offset:110,node_hp_fraction:.03,angles_degrees:[-35,0,35]},
 dragon_phase:{shape:'lane_sequence',length:420,width:50,angles_degrees:[-40,40,0],release_offsets:[0,1,2],warning_duration:1.2}
};
const coefficient={gravity_orb:.65,collapse:.5,quake:.8,quake_line:.35,dash:.8,sand_pop:.5,stone_shell:0,shell_break:.25,fault_lines:.65,earth_phase:.7,earth_nodes:.7,dragon_phase:.65};
const trigger={
 gravity_orb:{event:'basic_completed',count:3,replaces_next_basic:true},collapse:{event:'parent_pool_last_second',parent:'gravity_orb'},
 quake:{event:'target_in_range',range:450,replaces_next_basic:true},quake_line:{event:'parent_release',parent:'quake'},
 dash:{event:'target_in_range',min_range:100,max_range:300},sand_pop:{event:'parent_endpoint',parent:'dash'},
 stone_shell:{event:'target_in_range',range:200},shell_break:{event:'parent_damage_break',parent:'stone_shell'},
 fault_lines:{event:'replace_boss_cast',parent:'earth_stones'},earth_phase:{event:'hp_threshold',threshold:.4,once:true,replaces_next_boss_cast:true},
 earth_nodes:{event:'replace_boss_cast',parent:'earth_dragon'},dragon_phase:{event:'hp_threshold',threshold:.35,once:true,replaces_next_boss_cycle:true}
};
function authorSkill(row){
 const kind=row.recipe;assert(geometry[kind]&&trigger[kind]);const element=kind==='stone_shell'?'neutral':'earth';
 const params={schema_version:5,arc_id:'arc_titan_realm',behaviour:kind,
 timing:{windup:row.windup_s,recovery:row.recovery_s,cooldown:row.cooldown_s,initial_delay:row.initial_delay_s},
 trigger:structuredClone(trigger[kind]),geometry:structuredClone(geometry[kind]),
 damage:{element,coefficient:coefficient[kind],allow_crit:false,inherit_basic_effects:false},
 target:{lock:'cast_start',retarget:false,max_pending_seconds:5},limits:{max_instances:1,consume_on_cancel:true},
 interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},
 visual:{package:'earth',binding:row.vfx_id,raw_snapshot:false},
 arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,max_boss_markers:20,evade_speed_min:196,evade_padding:8}};
 if(kind==='gravity_orb')params.status={id:'slow',percent:.2,duration:2};
 if(kind==='quake')params.charge_interrupt={hp_fraction:.08,shield_damage_counts:false};
 if(kind==='dash')params.trail={width:32,warning_duration:.7,duration:2,slow_fraction:.15,max_instances:1,damage:0};
 if(['fault_lines','shell_break','earth_nodes'].includes(kind))params.hit_group={max_hits_per_target:1};
 if(['earth_phase','dragon_phase'].includes(kind))params.sequence={spent_after_admission:true,step_recovery:1,death_cancels:true};
 if(kind==='shell_break')params.vulnerability={defense_penalty:.2,duration:2,max_same_group:true};
 if(kind==='stone_shell')params.shield={max_same_group:true,expiry_emits_break:false,root_owner:true};
 return {id:row.id,display_name:row.skill_name,kind:'native',executor:'enemy_trait',element,levels:[{level:1,payload:{id:`arc_mode_${row.mode}`,display_name:row.skill_name,element,params}}]};
}
function buildUnretimed(){
 const migration=read(path.resolve(__dirname,'../data/c239_arc5_migration.json'));
 const rows=read(path.resolve(__dirname,'../../output/arc1-7-skill-modes/effects.json')).skills.filter(row=>row.arc===5);
 assert.equal(migration.arc_id,'arc_titan_realm');assert.equal(rows.length,12);assert.equal(migration.stages.length,10);
 const skills=Object.fromEntries(rows.map(row=>[row.id,authorSkill(row)])),pairs={};
 for(const row of rows)(pairs[row.species_id]??={})[row.mode]=row.id;
 assert.equal(Object.keys(pairs).length,6);for(const pair of Object.values(pairs))assert(pair.epic&&pair.legend);
 let entries=0,waves=0;for(const stage of migration.stages)for(const wave of stage.waves){waves++;for(const entry of wave.entries){entries++;assert.deepEqual(entry.elements??entry.random_elements?.pool,['earth']);assert(pairs[entry.species_id]);}}
 assert.equal(entries,947);assert.equal(waves,200);
 return {migration,skills,pairs,summary:{arc_id:migration.arc_id,stages:10,waves,entries,skills:12,status:'CANDIDATE_NOT_ADMITTED'}};
}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module){const bundle=build();if(process.argv.includes('--write'))fs.writeFileSync(path.resolve(__dirname,'../data/c292_arc5_mode_skills.json'),JSON.stringify({version:1,contract:'C292',skills:bundle.skills},null,2)+'\n');console.log(JSON.stringify(bundle.summary));}
module.exports={build,authorSkill};
