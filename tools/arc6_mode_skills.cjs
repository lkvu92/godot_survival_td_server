'use strict';
// C293: author encounter loadouts, never mutate shared species or publish a catalog.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const root=path.resolve(__dirname,'..'),ELEMENTS=['metal','water','wood','fire','earth'];
const coeff={charged_stack:.85,shield_pulse:.55,dash:.8,afterimage:.65,charge_shot:1,impact_ring:.45,lance:.9,lance_sides:.4,vent:.65,outer_ring:.6,root_shot:1,seed:.45,follow_shot:.55,quake:.8,quake_line:.35,spore:.12,death_burst:.45,heal_allies:0,ally_link:0,front_guard:0,shield_counter:.8,piercing_shot:1,fan_follow:.35,stone_shell:0,shell_break:.25,ember:.6,heavy_guard:.85,double_heavy:.6,wraith_check:.3,wraith_phase:.35};
const triggers={
 charged_stack:{event:'basic_hit',count:3,reset_seconds:6,replaces_next_basic:true},shield_pulse:{event:'shield_damage_break'},
 dash:{event:'basic_completed',count:3,min_range:100,max_range:300},afterimage:{event:'armed_parent',threshold:.35,parent:'dash',parent_event:'parent_endpoint',once:true},
 charge_shot:{event:'target_in_range',range:420},impact_ring:{event:'parent_endpoint',parent:'charge_shot'},
 lance:{event:'basic_completed',count:3,replaces_next_basic:true},lance_sides:{event:'parent_release',parent:'lance'},
 vent:{event:'basic_completed',count:3,replaces_next_basic:true},outer_ring:{event:'parent_release',parent:'ember'},
 root_shot:{event:'stationary_target',seconds:1.5,range:400},seed:{event:'parent_endpoint',parent:'root_shot'},
 follow_shot:{event:'parent_release',parent:'charge_shot'},quake:{event:'target_in_range',range:450,replaces_next_basic:true},quake_line:{event:'parent_release',parent:'quake'},
 spore:{event:'target_in_range',range:180},death_burst:{event:'death_commit',once:true},heal_allies:{event:'injured_ally',radius:180,min_missing_fraction:.02},
 ally_link:{event:'hp_threshold',threshold:.35,once:true},front_guard:{event:'target_in_range',range:200},shield_counter:{event:'parent_natural_end',parent:'front_guard'},
 piercing_shot:{event:'basic_completed',count:3,replaces_next_basic:true},fan_follow:{event:'parent_release',parent:'piercing_shot'},
 stone_shell:{event:'target_in_range',range:200},shell_break:{event:'parent_damage_break',parent:'stone_shell'},ember:{event:'basic_completed'},
 heavy_guard:{event:'target_in_range',range:160},double_heavy:{event:'replace_armed_parent',threshold:.35,parent:'heavy_guard',once:true},
 wraith_check:{event:'replace_boss_cast',parent:'wraith_volley'},wraith_phase:{event:'hp_threshold',threshold:.4,once:true}
};
function authorSkill(row,element,encounter='default'){
 const kind=row.recipe,w=row.windup_s,g={},timeline=[];assert(kind in coeff&&kind in triggers,kind);
 const event=(id,geometry,warning=0,release=w,anchor='self',angle=0,forward=0,normal=0,step=0)=>timeline.push({id,geometry,warning,release,anchor,angle_degrees:angle,offset_forward:forward,offset_normal:normal,step});
 const disk=(radius,anchor='target',id=kind)=>event(id,{shape:'disk',radius},0,w,anchor);
 const lane=(id,length,width,angle=0,normal=0,release=w,warning=0,forward=0,sample=false,step=0)=>event(id,{shape:'forward_lane',length,width,...(sample?{sample_target:true}: {})},warning,release,'self',angle,forward,normal,step);
 const bolt=(id,radius,range,speed,angle=0,release=w,warning=0,sample=false,step=0)=>event(id,{shape:'projectile',radius,range,speed,...(sample?{sample_target:true}: {})},warning,release,'self',angle,0,0,step);
 const sector=(radius,angle,release=w,warning=0,id=kind,step=0)=>event(id,{shape:'sector',radius,angle_degrees:angle},warning,release,'self',0,0,0,step);
 const self=(id,duration)=>event(id,{shape:'self',duration,no_damage:true});
 switch(kind){
  case 'charged_stack':sector(75,90);break;
  case 'shield_pulse':event(kind,{shape:'annulus',inner_radius:60,outer_radius:120},0,w,'target');break;
  case 'dash':Object.assign(g,{shape:'capsule',length:210,width:42,speed:420});event(kind,{...g});break;
  case 'afterimage':disk(65);break;
  case 'charge_shot':bolt(kind,10,420,280);break;
  case 'impact_ring':event(kind,{shape:'annulus',inner_radius:60,outer_radius:125},0,w,'target');break;
  case 'lance':lane(kind,190,36);break;
  case 'lance_sides':for(const offset of [-50,50])lane('side_'+offset,190,30,0,offset);break;
  case 'vent':sector(110,100);break;
  case 'outer_ring':event(kind,{shape:'annulus',inner_radius:90,outer_radius:150},0,w,'target');break;
  case 'root_shot':bolt(kind,10,400,260);break;
  case 'seed':disk(55);break;
  case 'follow_shot':bolt(kind,10,420,300);break;
  case 'quake':Object.assign(g,{shape:'disk',radius:75,range:450});disk(75);break;
  case 'quake_line':for(let i=0;i<2;i++)lane('segment_'+i,180,40,0,0,1+i*.7,i*.7,i*180);break;
  case 'spore':event('activate',{shape:'disk',radius:80,duration:2,no_damage:true});for(let i=0;i<4;i++)event('tick_'+i,{shape:'disk',radius:80,is_dot:true},0,w+(i+1)*.5);break;
  case 'death_burst':disk(60,'self');break;
  case 'heal_allies':self(kind,0);break;
  case 'ally_link':self(kind,3);break;
  case 'front_guard':Object.assign(g,{shape:'frontal_guard',duration:3,angle_degrees:120,turn_speed_degrees:60});self(kind,3);break;
  case 'shield_counter':sector(110,100);break;
  case 'piercing_shot':lane(kind,500,28);break;
  case 'fan_follow':for(const angle of [-25,25])bolt('bolt_'+angle,9,300,360,angle);break;
  case 'stone_shell':Object.assign(g,{shape:'self_shell',duration:3,hp_fraction:.06});self('shell',3);break;
  case 'shell_break':for(const angle of [0,120,240])event('stone_'+angle,{shape:'disk',radius:40},0,w,'self',angle,85);break;
  case 'ember':disk(48);break;
  case 'heavy_guard':self('guard',1.5);sector(100,90,w+1.5,w+.7,'heavy_hit');break;
  case 'double_heavy':sector(100,90,w,0,'first',0);lane('second',160,36,0,0,w+1,w,0,true,1);break;
  case 'wraith_check':for(let i=0;i<(encounter==='mid'?3:4);i++)bolt('check_'+i,12,500,340,0,w+i*.35,w+i*.35-.8,true,i);break;
  case 'wraith_phase':
   event('binding',{shape:'disk',radius:100,duration:1.5,no_damage:true},0,w,'target',0,0,0,0);
   for(const angle of (encounter==='mid'?[-25,25]:[-25,0,25]))bolt('phase_'+angle,12,500,340,angle,w+2.4,w+1.5,false,1);break;
 }
 if(!g.shape)g.shape='timeline';
 const trigger=structuredClone(triggers[kind]);
 if(kind==='charge_shot'&&row.species_id==='a1_pyromancer'){trigger.event='shield_activated';trigger.range=420;}
 if(kind==='outer_ring'&&row.species_id==='a4_steam_automaton')Object.assign(trigger,{event:'armed_parent',threshold:.35,parent:'vent',parent_event:'parent_release',once:true});
 const params={schema_version:6,arc_id:'arc_ngu_to_quy_khu',behaviour:kind,encounter,
  timing:{windup:w,recovery:row.recovery_s,cooldown:row.cooldown_s,initial_delay:kind==='death_burst'?0:row.initial_delay_s},trigger,geometry:g,timeline,
  damage:{element,coefficient:coeff[kind],allow_crit:false,inherit_basic_effects:false},
  target:{lock:'cast_start',retarget:false,max_pending_seconds:5},limits:{max_instances:1,consume_on_cancel:true},
  interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},
  visual:{package:row.vfx_group,binding:row.vfx_id,raw_snapshot:false,quy_khu:true},
  arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,max_boss_markers:20,evade_speed_min:196,evade_padding:8}};
 if(['charge_shot','root_shot','quake'].includes(kind))params.charge_interrupt={hp_fraction:.08,shield_damage_counts:false};
 if(['lance_sides','fan_follow','shell_break','wraith_phase'].includes(kind))params.hit_group={max_hits_per_target:1};
 if(kind==='vent')params.status={id:'slow',percent:.20,duration:1.5};
 if(kind==='heal_allies')params.heal={fraction:.02,max_recipients:3,radius:180,recipient_window:6,recipient_cap_fraction:.02};
 if(kind==='ally_link')params.link={duration:3,range:160,break_range:180,check_interval:.2,normal_multiplier:.8};
 if(kind==='front_guard')params.guard={direct_hit_multiplier:.65,slow_fraction:.25,ignore_dot:true,ignore_reflect:true,ignore_true:true,missing_direction_no_reduction:true};
 if(kind==='stone_shell')params.shield={max_same_group:true,expiry_emits_break:false,root_owner:true};
 if(kind==='shell_break')params.vulnerability={defense_penalty:.2,duration:2,max_same_group:true};
 if(kind==='heavy_guard')params.buff={defense_increase:.2,duration:1.5};
 if(kind==='wraith_check'){params.skip_last_hp_fraction=.06;params.replace_parents=['wraith_volley'];}
 if(kind==='wraith_phase'){params.status={id:'slow',percent:.2,duration:1.5};params.sequence={spent_after_admission:true,step_recovery:1,death_cancels:true};params.replace_parents=['wraith_binding','wraith_volley'];}
 const id=row.id+(encounter==='mid'?'_mid':'')+(element==='neutral'?'':'_'+element);
 return {id,display_name:row.skill_name,kind:'native',executor:'enemy_trait',element,levels:[{level:1,payload:{id:'arc_mode_'+row.mode,display_name:row.skill_name,element,params}}]};
}
function variantId(base,element,presentation=''){return base+(presentation==='arc6_wraith_mid'?'_mid':'')+(coeff[records().find(r=>r.id===base).recipe]===0?'':'_'+element);}
let recordCache;
function records(){return recordCache??=read(path.join(root,'../output/arc1-7-skill-modes/effects.json')).skills.filter(r=>r.arc===6);}
function buildUnretimed(){
 const migration=read(path.join(root,'data/c239_arc6_migration.json')),rows=records(),skills={},pairs={};assert.equal(rows.length,32);
 for(const row of rows){const species = row.species_id === 'a6_primordial_wraith' ? row.species_id : require('./c239_awakened.cjs').awakened(row.species_id);
  (pairs[species]??={})[row.mode]=row.id;
  const elements=coeff[row.recipe]===0?['neutral']:row.species_id==='a6_primordial_wraith'?['earth']:ELEMENTS;
  for(const encounter of row.species_id==='a6_primordial_wraith'?['mid','final']:['default'])for(const element of elements){const skill=authorSkill(row,element,encounter);assert(!skills[skill.id]);skills[skill.id]=skill;}
 }
 const identities=new Set();let entries=0,waves=0;for(const stage of migration.stages)for(const wave of stage.waves){waves++;for(const entry of wave.entries){entries++;identities.add(entry.species_id);assert(pairs[entry.species_id]);}}
 assert.equal(migration.arc_id,'arc_ngu_to_quy_khu');assert.equal(migration.stages.length,10);assert.equal(waves,200);assert.equal(entries,2546);assert.equal(identities.size,16);
 return {migration,skills,pairs,summary:{arc_id:migration.arc_id,stages:10,waves,entries,behaviours:32,species:16,skills:Object.keys(skills).length,status:'CANDIDATE_NOT_ADMITTED'}};
}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module){const b=build();if(process.argv.includes('--write'))fs.writeFileSync(path.join(root,'data/c293_arc6_mode_skills.json'),JSON.stringify({version:1,contract:'C293',skills:b.skills},null,2)+'\n');console.log(JSON.stringify(b.summary));}
module.exports={build,authorSkill,variantId};
