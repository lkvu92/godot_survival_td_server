'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
let cachedRows;
const rows=()=>cachedRows??=read(path.join(root,'../output/arc1-7-skill-modes/effects.json')).skills.filter(s=>s.arc===7);
const coefficients={heavy_fist:.95,outer_ring:.6,flank_dash:.8,return_dash:.6,claw_charge:1,claw_marks:.35,charge_shot:1,bone_split:.25,hunt_roar:0,blood_pounce:1,poison_pool:.55,tail_sweep:.75,armored_dash:.8,rhino_ring:.6,tiger_follow:.75,tiger_phase:.7,feather_marks:.25,vermilion_phase:.55};
const native={heavy_fist:['C01',3],flank_dash:['C06',2],claw_charge:['C05',3],charge_shot:['C07',3],poison_pool:['C04',3],armored_dash:['C03',2]};
const parents={outer_ring:['heavy_fist','parent_release'],return_dash:['flank_dash','parent_endpoint'],claw_marks:['claw_charge','parent_release'],bone_split:['charge_shot','parent_endpoint'],rhino_ring:['armored_dash','parent_endpoint'],tiger_follow:['B03','native_completed'],tiger_phase:['B04','native_completed'],feather_marks:['Z02','native_completed']};
const dashes=['flank_dash','return_dash','blood_pounce','armored_dash','tiger_follow'];
function authorSkill(row,element){
 const recipe=row.recipe,w=row.windup_s,timeline=[],geometry={shape:'timeline'};
 const event=(id,g,warning=0,release=w,anchor='self',angle=0,forward=0,normal=0,step=0)=>timeline.push({id,geometry:g,warning,release,anchor,angle_degrees:angle,offset_forward:forward,offset_normal:normal,step});
 const disk=(id,r,release=w,warning=0,anchor='target',step=0)=>event(id,{shape:'disk',radius:r},warning,release,anchor,0,0,0,step);
 const bolt=(id,r,range,speed,angle=0)=>event(id,{shape:'projectile',radius:r,range,speed},0,w,'self',angle);
 const sector=(id,r,angle,release=w,warning=0,offset=0,step=0)=>event(id,{shape:'sector',radius:r,angle_degrees:angle},warning,release,'self',offset,0,0,step);
 let trigger;
 if(native[recipe])trigger={event:'native_count',parent:native[recipe][0],count:native[recipe][1],replaces_next_basic:['heavy_fist','claw_charge','flank_dash','armored_dash'].includes(recipe),...(['flank_dash','armored_dash'].includes(recipe)?{min_range:100,max_range:300}:{max_range:recipe==='heavy_fist'?130:450})};
 else if(parents[recipe])trigger={event:parents[recipe][1],parent:parents[recipe][0],...(recipe==='tiger_phase'?{once:true}:{})};
 else if(recipe==='hunt_roar')trigger={event:'target_in_range',range:300};
 else if(recipe==='blood_pounce')trigger={event:'bloodline',once:true,preactivated_delay:2};
 else if(recipe==='tail_sweep')trigger={event:'target_in_range',range:100};
 else trigger={event:'hp_threshold',threshold:.35,once:true,before_first_death:true};
 switch(recipe){
 case 'heavy_fist':disk('fist',75);break;
 case 'outer_ring':event('ring',{shape:'annulus',inner_radius:90,outer_radius:150},0,w,'target');break;
 case 'flank_dash':case 'return_dash':case 'blood_pounce':case 'armored_dash':case 'tiger_follow':{
  const [length,width,speed]=({return_dash:[200,40,400],blood_pounce:[220,48,400],tiger_follow:[260,50,430]})[recipe]||[210,42,420];
  Object.assign(geometry,{shape:'capsule',length,width,speed});event('dash',{...geometry},recipe==='flank_dash'?.4:0,w);break;
 }
 case 'claw_charge':sector('claw',115,110);break;
 case 'claw_marks':for(let i=-1;i<=1;i++)event('mark_'+i,{shape:'forward_lane',length:95,width:18},0,w,'self',0,115,i*30);break;
 case 'charge_shot':bolt('bolt',10,420,280);break;
 case 'bone_split':for(const angle of [-25,0,25])bolt('split_'+angle,8,200,280,angle);break;
 case 'hunt_roar':event('hunt',{shape:'self',duration:2,no_damage:true});event('exhaustion',{shape:'self',duration:1,no_damage:true},w+2,w+2);break;
 case 'poison_pool':bolt('bolt',12,400,260);for(let i=1;i<=4;i++)event('tick_'+i,{shape:'disk',radius:65,is_dot:true,coefficient:.1,dynamic_pool:true},w+400/260,w+400/260+i*.5,'target');break;
 case 'tail_sweep':sector('tail',100,140,w,0,180);break;
 case 'rhino_ring':event('ring',{shape:'annulus',inner_radius:65,outer_radius:135},0,w,'target');break;
 case 'tiger_phase':
  disk('roar',100,2.8,1.8,'self',0);timeline.at(-1).geometry.coefficient=.4;
  event('dash',{shape:'capsule',length:260,width:50,speed:430,sample_origin:true,sample_target:true,coefficient:.7},3.6,4.7,'self',0,0,0,1);
  sector('claw',130,100,4.7+260/430+1.8,4.7+260/430+.8,0,2);Object.assign(timeline.at(-1).geometry,{sample_origin:true,sample_target:true,coefficient:.7});break;
 case 'feather_marks':for(let i=-1;i<=1;i++)event('feather_'+i,{shape:'disk',radius:45},0,w+(i+1)*.6,'target',0,i*80);break;
 case 'vermilion_phase':{
  sector('sweep',180,240,3,1.8,180,0);
  for(let i=0;i<3;i++){disk('rain_'+i,55,4.9+i*.7,3.8+i*.7,'target',1);Object.assign(timeline.at(-1).geometry,{coefficient:.3,hit_group:'rain'});timeline.at(-1).offset_normal=(i-1)*100;}
  for(let i=1;i<=4;i++)event('domain_'+i,{shape:'annulus',inner_radius:100,outer_radius:190,coefficient:.12,is_dot:true},7.1,8.4+i*.5,'self',0,0,0,2);break;
 }
 default:throw Error(recipe);
 }
 const params={schema_version:7,arc_id:'arc_van_yeu_co_linh',recipe,behaviour:dashes.includes(recipe)?'dash':recipe,encounter:'default',timing:{windup:w,recovery:row.recovery_s,cooldown:row.cooldown_s,initial_delay:recipe==='tail_sweep'?5:row.initial_delay_s},trigger,geometry,timeline,damage:{element,coefficient:coefficients[recipe],allow_crit:false,inherit_basic_effects:false},target:{lock:'cast_start',retarget:false,max_pending_seconds:5},limits:{max_instances:1,consume_on_cancel:true},interrupt:{effective_cc:['stun','holy_stun','freeze','knockback'],root_cancels:false,slow_cancels:false,control_recovery:1},visual:{package:row.vfx_group,binding:row.vfx_id,raw_snapshot:false},arena_limits:{creep_hazard_tokens:8,boss_major_sequences:1,max_boss_markers:6}};
 if(['claw_charge','charge_shot'].includes(recipe))params.charge_interrupt={hp_fraction:.08,shield_damage_counts:false};
 if(['claw_marks','bone_split'].includes(recipe))params.hit_group={max_hits_per_target:1};
 if(recipe.endsWith('_phase'))params.sequence={step_recovery:1,spent_after_admission:true,death_cancels:true};
 if(recipe==='hunt_roar')params.buff={move_multiplier:1.15,attack_multiplier:1.1,exhaustion_multiplier:.85};
 if(recipe==='armored_dash')params.guard={direct_hit_multiplier:.8,angle_degrees:120,miss_defense_penalty:.2,miss_duration:1.5};
 if(recipe==='flank_dash')params.sidestep={distance:80,duration:.4};
 return {id:row.id+(element==='neutral'?'':'_'+element),display_name:row.skill_name,kind:'native',executor:'enemy_trait',element,levels:[{level:1,payload:{id:'arc_mode_'+row.mode,display_name:row.skill_name,element,params}}]};
}
function variantId(base,element){return base+(rows().find(r=>r.id===base).recipe==='hunt_roar'?'':'_'+element);}
function buildUnretimed(){
 const migration=read(path.join(root,'data/c239_arc7_migration.json')),skills={},pairs={};
 for(const row of rows()){(pairs[row.species_id]??={})[row.mode]=row.id;for(const element of row.recipe==='hunt_roar'?['neutral']:['metal','water','wood','fire','earth']){const skill=authorSkill(row,element);skills[skill.id]=skill;}}
 assert.equal(rows().length,18);assert.equal(Object.keys(skills).length,86);
 return {migration,skills,pairs,summary:{arc_id:migration.arc_id,stages:migration.stages.length,waves:200,entries:2546,behaviours:18,species:9,skills:86}};
}
function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if(require.main===module){const b=build();if(process.argv.includes('--write'))fs.writeFileSync(path.join(root,'data/c294_arc7_mode_skills.json'),JSON.stringify({version:1,contract:'C294',skills:b.skills},null,2)+'\n');console.log(JSON.stringify(b.summary));}
module.exports={build,authorSkill,variantId};
