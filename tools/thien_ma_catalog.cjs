/* C301 + C315: deterministic authoring; PK tactical Boss kits for DR-* & EM-*. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),workspace=path.dirname(root);
const resilience=require('./late_arc_resilience.cjs');

// WK, AS, MG, GT. Track cumulative deficits so small waves retain all four
// species while each stage follows its target mix, including boss escorts.
function creepFormation(stage, wave, size, used) {
 const weights=stage<=3?[35,25,25,15]:stage<=6?[30,25,25,20]:stage<=9?[25,25,30,20]:[20,25,30,25];
 const total=used.reduce((a,b)=>a+b,0)+size;
 const order=[3,2,(stage+wave)%2,1-(stage+wave)%2];
 for(const index of order) used[index]++;
 while(order.length<size){
  const deficit=i=>weights[i]*total-used[i]*100;
  const index=order.slice(0,4).reduce((a,b)=>deficit(b)>deficit(a)?b:a);
  order.push(index);
  used[index]++;
 }
 return order;
}
const actors=[['WK','phe_linh_ma_khuyen','Phệ Linh Ma Khuyển','fast','wood',2200,175,28,70,3,.5,145,85],['AS','liet_khong_ma_anh','Liệt Không Ma Ảnh','fast','metal',1800,190,22,60,3.5,.4,155,90],['MG','luyen_gioi_ma_su','Luyện Giới Ma Sư','ranger','water',2600,200,30,90,3.3,.6,105,280],['GT','tran_gioi_thi_ma','Trấn Giới Thi Ma','tanker','earth',8000,230,80,280,4,2,82,90],['DR','thien_khong_ma_long','Thiên Không Ma Long','boss','fire',45000,500,65,7000,7,1.5,110,360],['EM','phe_gioi_ma_hoang','Phệ Giới Ma Hoàng','boss','metal',60000,600,80,9000,8,1.8,90,380]];
const balanceX = [
 {from_level:1,to_level:20,factor:0.75},
 {from_level:21,to_level:40,factor:0.85},
 {from_level:41,to_level:60,factor:1.15},
 {from_level:61,to_level:80,factor:1.25},
 {from_level:81,to_level:100,factor:1.4},
];
const passive=new Set(['WK-3','WK-4','AS-4','MG-4','GT-3','GT-4','DR-4','EM-4']);
const support=new Set(['MG-3','GT-2']);
const bossDisplayNames={
 'DR-B':'Hư Không Liệt Trảo',
 'DR-1':'Phá Không Long Tức Trận',
 'DR-2':'Thiên Ngoại Vẫn Tinh Ngục',
 'DR-3':'Liệt Không Long Quyển Sát',
 'DR-4':'Nghịch Lân Hư Không',
 'EM-B':'Ma Hoàng Phệ Hồn Chưởng',
 'EM-1':'Di Tinh Hoán Ảnh Luân',
 'EM-2':'Luyện Hóa Vị Diện',
 'EM-3':'Thiên Ma Liệt Giới Trảm',
 'EM-4':'Phệ Giới Ma Hạch',
};
const coefficient={'WK-B':1,'WK-1':1.9,'WK-2':.45,'AS-B':1,'AS-1':.85,'AS-2':.8,'AS-3':1.2,'MG-B':1,'MG-1':.7,'MG-2':.5,'GT-B':1.15,'GT-1':1.4,'DR-B':.88,'DR-1':.95,'DR-2':1.55,'DR-3':.92,'EM-B':1.05,'EM-1':1.35,'EM-2':.72,'EM-3':1.32};
const cooldowns={'WK-1':10,'WK-2':12,'AS-1':12,'AS-2':11,'AS-3':15,'MG-1':14,'MG-2':18,'MG-3':20,'GT-1':15,'GT-2':22,'DR-1':11.5,'DR-2':13.5,'DR-3':16.0,'EM-1':11.5,'EM-2':15.0,'EM-3':16.5};
const sid=key=>'thien_ma_'+key.toLowerCase().replace('-','_');
function params(key,tier){
 const grand=tier>=4,rank=(tier-1)%3,isBoss=['DR','EM'].includes(key.slice(0,2)),release=key.endsWith('-B')?.26:2;
 const basicCd=key==='DR-B'?1.45:key==='EM-B'?1.50:1.65;
 const p={schema_version:9,recipe:key,tier,grand,passive:passive.has(key),support:support.has(key),warning_seconds:release,cooldown:key.endsWith('-B')?basicCd:passive.has(key)?0:12+rank,initial_delay:key.endsWith('-B')?.45:isBoss?2.2:4,range:key.endsWith('-B')?85:310,coefficient:(coefficient[key]||0)*(1+.12*rank),duration:grand?4.5:3,events:[],heal_fraction:grand?.025:.02,heal_cap_fraction:.08,heal_every:grand?3:4,heal_icd:2,mark_seconds:grand?6:4,mark_move_multiplier:grand?1.2:1.12,dodge_window:grand?.6:.4,dodge_reduction:.5,defense_multiplier:grand?1.3:1.2,control_multiplier:grand?.45:.65,buff_multiplier:grand?1.22:1.15,shield_fraction:isBoss?(grand?.22:.18):(grand?.18:.12),phase_thresholds:key==='EM-4'?[.7,.35]:key==='DR-4'?[.65,.35]:[grand?.6:.5],phase_atk_multiplier:grand?1.28:1.18,phase_cooldown_multiplier:grand?.76:.84};
 if(!key.endsWith('-B')&&!passive.has(key))p.cooldown=Number((cooldowns[key]*(1-.04*rank)).toFixed(4));
 Object.assign(p,{recovery_seconds:isBoss?.32:.6,stagger_window:isBoss?1.1:2.5,arena_limits:{creep_tokens:6,boss_sequences:1}});
 const event=(shape,radius,time=release,extra={})=>p.events.push({id:'e'+p.events.length,shape,radius,warning_at:0,release_at:release,hit_at:time,hit_end:time,coefficient:p.coefficient,...extra});
 const disk=(r,time=release,extra={})=>event('disk',r,time,extra),annulus=(inner,outer,time=release,extra={})=>event('annulus',outer,time,{inner_radius:inner,...extra}),sector=(r,angle,time=release,extra={})=>event('sector',r,time,{half_angle_deg:angle,...extra});
 const lane=(width,length,time=release,extra={})=>event('lane',width,time,{length,hit_end:time+.55,...extra});
 switch(key){
 case 'WK-B': case 'AS-B':case 'GT-B':sector(90,45);break;
 case 'WK-1':p.range=260;p.motion='dash';p.travel_seconds=.36;p.travel_distance=grand?260:220;disk(grand?65:50,release+.36);break;
 case 'WK-2':p.range=240;p.duration=grand?1.5:.9;for(let i=0;i<(grand?5:3);i++)sector(grand?250:210,30,release+i*.3,{status:'slow',status_seconds:grand?1.5:1,slow_percent:grand?.35:.25});break;
 case 'AS-1':for(let i=0;i<(grand?4:2);i++)sector(140,55,release+i*.12);break;
 case 'AS-2':p.range=340;for(const angle of grand?[-30,-15,0,15,30]:[-20,0,20])lane(16,340,release,{angle_deg:angle,visual_layer:'A02'});break;
 case 'AS-3':p.range=310;p.motion='teleport';for(let i=0;i<(grand?2:1);i++)for(let j=0;j<2;j++)disk(65,release+.36+i*.9+j*.12,{lateral_offset:i*85,motion_step:i,visual_layer:'A01'});break;
 case 'MG-B':p.range=300;lane(18,300,release,{visual_layer:'M01'});break;
 case 'MG-1':p.range=340;for(let i=0;i<(grand?5:3);i++)disk(55,release+.45+i*.18,{lateral_offset:(i-(grand?2:1))*75,status:'root',status_seconds:grand?1.2:.8,visual_layer:'M01'});break;
 case 'MG-2':p.range=310;p.field_radius=grand?145:110;for(let i=0;i<(grand?5:3);i++)disk(p.field_radius,release+i*(grand?.9:1),{visual_layer:'M03'});break;
 case 'MG-3':p.ally_count=grand?3:1;p.range=300;break;
 case 'GT-1':for(let i=0;i<(grand?3:1);i++)disk(grand?165:125,release+i*.25,{anchor_origin:true,hit_end:release+i*.25+.36,wave_front:true,status:'stun',status_seconds:grand?1.5:1,visual_layer:'G01'});break;
 case 'GT-2':p.ally_count=grand?2:0;p.range=300;break;

 // === C315 PK REDESIGN: THIÊN KHÔNG MA LONG ===
 case 'DR-B':
  p.range=360;
  for(const angle of grand?[-14,0,14]:[-8,8])lane(22,360,release,{angle_deg:angle,visual_layer:'D01'});
  break;
 case 'DR-1':
  // Phá Không Long Tức Trận: Beat 1 flanking pinch breath (slow) -> Beat 2 central void dragon breath + D10 cross-rift detonation
  p.range=480;p.duration=grand?1.35:1.05;
  for(const angle of grand?[-38,-20,20,38]:[-24,24])lane(grand?28:24,grand?450:410,release,{hit_end:release+.22,angle_deg:angle,coefficient:p.coefficient*.72,status:'slow',status_seconds:1.4,slow_percent:.32,visual_layer:'D02'});
  for(let i=0;i<(grand?3:2);i++)lane(grand?46:38,480,release+.40+i*.26,{hit_end:release+.40+i*.26,coefficient:p.coefficient*1.12,visual_layer:'D02'});
  disk(grand?125:105,release+.66,{forward_offset:-40,coefficient:p.coefficient*1.25,visual_layer:'D10'});
  break;
 case 'DR-2':
  // Thiên Ngoại Vẫn Tinh Ngục: Surrounding star meteor cage -> Ma Long spatial dive (teleport + D09) into cage center!
  p.range=500;p.motion='teleport';
  {
   const count=grand?6:4,ringR=grand?138:118;
   for(let i=0;i<count;i++){
    const ang=(TAU_RAD(i,count));
    disk(grand?74:64,release+.36+i*.14,{release_at:release+i*.14,forward_offset:Number((Math.cos(ang)*ringR).toFixed(2)),lateral_offset:Number((Math.sin(ang)*ringR).toFixed(2)),coefficient:p.coefficient*.92,visual_layer:'D03'});
   }
   const diveAt=Number((release+.36+count*.14+.22).toFixed(3));
   disk(grand?122:102,diveAt,{release_at:Number((diveAt-.26).toFixed(3)),motion_step:0,coefficient:p.coefficient*1.55,status:'stun',status_seconds:grand?1.1:.85,visual_layer:'D09'});
  }
  break;
 case 'DR-3':
  // Liệt Không Long Quyển Sát: Stage 1 X-cross void tornadoes -> Stage 2 outer Safe-Eye storm annulus + void_pull -> Stage 3 eye detonation!
  p.range=520;p.duration=grand?2.0:1.65;
  for(const [idx,lat] of (grand?[-115,-38,38,115]:[-75,0,75]).entries())lane(grand?36:32,460,release+idx*.10,{hit_end:release+1.35,lateral_offset:lat,angle_deg:(idx%2===0?14:-14),visual_layer:'D04'});
  annulus(105,grand?265:230,release+.24,{pull_px:72,coefficient:p.coefficient*1.05,status:'slow',status_seconds:1.6,slow_percent:.38,visual_layer:'E11'});
  disk(grand?165:140,release+1.52,{release_at:release+1.22,coefficient:p.coefficient*1.65,status:'stun',status_seconds:1.1,visual_layer:'D10'});
  break;

 // === C315 PK REDESIGN: PHỆ GIỚI MA HOÀNG ===
 case 'EM-B':
  p.range=380;
  for(const angle of grand?[-15,0,15]:[0])lane(26,380,release,{angle_deg:angle,visual_layer:'E01'});
  break;
 case 'EM-1':
  // Di Tinh Hoán Ảnh Luân: Fan of soul wheels -> Lateral void teleport ambush + returning reverse wheels + arrival crescent cleave!
  p.range=470;p.motion='teleport';
  for(const angle of grand?[-32,-16,0,16,32]:[-22,0,22]){
   lane(26,410,release,{hit_end:release+.45,angle_deg:angle,visual_layer:'E02'});
   lane(26,410,release+.62,{hit_end:release+1.12,angle_deg:angle,reverse:true,coefficient:p.coefficient*.88,visual_layer:'E02'});
  }
  disk(grand?118:98,release+.58,{release_at:release+.32,forward_offset:-65,lateral_offset:grand?125:105,motion_step:0,coefficient:p.coefficient*1.15,status:'slow',status_seconds:1.4,slow_percent:.35,visual_layer:'A01'});
  break;
 case 'EM-2':
  // Luyện Hóa Vị Diện · Thôn Thiên Vực: Wide Domain Inversion Puzzle (Outer Annulus + Pull forces close duel -> Core Compression -> Inner Core World Rupture!)
  p.range=460;p.field_radius=grand?275:235;p.duration=grand?3.0:2.4;
  disk(grand?168:142,release+.30,{coefficient:p.coefficient*.75,pull_px:64,visual_layer:'E04'});
  for(let i=0;i<(grand?3:2);i++){
   annulus(grand?108:96,p.field_radius,Number((release+.48+i*.68).toFixed(3)),{pull_px:58,coefficient:p.coefficient*1.08,status:i===0?'root':'slow',status_seconds:1.1,slow_percent:.38,visual_layer:'E11'});
  }
  disk(grand?188:158,Number((release+p.duration+.35).toFixed(3)),{coefficient:p.coefficient*2.15,final_burst:true,status:'stun',status_seconds:1.1,visual_layer:'S04'});
  break;
 case 'EM-3':
  // Thiên Ma Liệt Giới Trảm: Beat 1 X-cross reality rifts -> Beat 2 rotated fan/grid rifts + outer seal -> Beat 3 central Dimensional Collapse!
  p.range=500;p.duration=grand?1.8:1.45;
  for(const angle of [-36,-12,12,36])lane(30,450,release+.18,{hit_end:release+.56,angle_deg:angle,visual_layer:'E06'});
  for(const angle of (grand?[-48,-24,0,24,48]:[-24,0,24]))lane(30,460,release+.66,{hit_end:release+1.04,angle_deg:angle,coefficient:p.coefficient*1.08,visual_layer:'E06'});
  if(grand)annulus(125,260,release+.76,{pull_px:55,coefficient:p.coefficient*.95,visual_layer:'E11'});
  disk(grand?182:152,release+1.26,{release_at:release+.96,coefficient:p.coefficient*1.65,status:'stun',status_seconds:1.2,visual_layer:'D10'});
  break;
 }
 if(['DR','EM'].includes(key.slice(0,2))&&key.endsWith('-B'))p.range=key==='DR-B'?360:380;
 const index=['WK-4','AS-4','MG-4','GT-3','DR-4','EM-4'].indexOf(key);
 if(key==='EM-4') Object.assign(p,{break_vulnerability_bonus:.3,break_vulnerability_seconds:4.5,break_stagger_seconds:1.3,break_hp_fraction:.04,break_hp_floor:.06,expire_heal_fraction:0,expire_nova_radius:235,expire_nova_atk_multiplier:1.2,expire_pushback_px:grand?220:180,expire_next_skill_bonus:.3,expire_next_skill_seconds:5});
 else if(index>=0)p.resilience=resilience.behavior(grand?10:9,index);
 p.finish_seconds=Number(Math.max(release+.25,...p.events.map(e=>e.hit_end+.15)).toFixed(4));
 return p;
}
function TAU_RAD(i,count){return (Math.PI*2*i)/count + Math.PI/count;}
function build(){
 const concept=JSON.parse(fs.readFileSync(path.join(workspace,'output/skill-vfx/thien-ma-arc9-10/production-v1/manifest.json'),'utf8'));
 const result={version:1,contract:'C301',status:'technical_integration_balance_pending',arcs:[],species:{},skills:{},stages:[],stage_levels:[]};
 for(const recipe of concept.recipes){const key=recipe.id,a=actors.find(a=>a[0]===key.slice(0,2)),id=sid(key),trait=passive.has(key);
  const displayName=bossDisplayNames[key]||recipe.name.split(' — ')[0];
  result.skills[id]={id,display_name:displayName,kind:'native',executor:trait?'enemy_trait':'enemy_cast',element:key.endsWith('-B')||trait||support.has(key)?'neutral':a[4],levels:Array.from({length:6},(_,i)=>({level:i+1,payload:{id,type:trait?undefined:'thien_ma',display_name:displayName,element:key.endsWith('-B')||trait||support.has(key)?'neutral':a[4],params:params(key,i+1)}}))};
 }
 result.skills.boss_elemental_resistance=structuredClone(require('../data/c306_boss_resistance.json').skill);
 const stageNames=['Ma Môn Sơ Hiện','Hư Nha Tiền Phong','Liệt Không Phục Kích','Ma Văn Thẩm Thấu','Thiên Không Ma Long','Trấn Giới Tiên Phong','Hư Không Giao Chiến','Ma Trận Vây Hãm','Vị Diện Chấn Động','Phệ Giới Ma Hoàng'];
 const economies=JSON.parse(fs.readFileSync(path.join(root,'data/stage_levels.json'),'utf8'));
 const {getWaveExp}=require('./campaign_wave_exp.cjs');
 for(const arc of [9,10]){
  const arcId=arc===9?'arc_thien_ma_xam_lan':'arc_thien_ma_do_bo',start=arc===9?71:81;
  result.arcs.push({id:arcId,display_name:arc===9?'Thiên Ma Giá Lâm · Sơ Xâm':'Thiên Ma Giá Lâm · Đổ Bộ',description:arc===9?'Thiên ngoại ma đầu xé khe vị diện, quân tiên phong xâm lấn tiên giới.':'Đại quân vị diện chính thức đổ bộ, pháp tắc thiên địa rung chuyển.',level_min:start,level_max:start+9,order:arc,enabled_if:{type:'always'},element:'',enemy_visual_scale_multiplier:1,boss_skill_ids:[],stage_ids:Array.from({length:10},(_,i)=>`stage_${arc}_${String(i+1).padStart(2,'0')}`)});
  for(const [code,slug,name,role,element,hp,atk,def,ghp,gatk,gdef,speed,range] of actors){const id=`arc${arc}_${slug}`,f=arc===10?1.15:1;
   result.species[id]={display_name:name+(arc===10?' · Chinh Giới':' · Tiên Phong'),visual_definition_id:id,role,base_attributes:{hp:hp*f,atk:atk*f,def:def*f,move_speed:speed*(role==='boss'?1.15:1),attack_speed:.66,attack_range:range,projectile_speed:340,crit_rate:0,crit_damage:1.5,regen_percent_per_10s:0},balance_x:balanceX,growth_per_level:{hp:ghp*f*1.30,atk:gatk*f*1.15,def:gdef*f*1.15,move_speed:0,attack_speed:0,attack_range:0},reward:{exp:1,gold:100}};
   result.species[id]=resilience.scale(result.species[id],arc);
  }
  for(let i=1;i<=10;i++){const id=`stage_${arc}_${String(i).padStart(2,'0')}`,level=start+i-1,bossStage=[5,10].includes(i),number=(arc===9?70:80)+i;
   const stage={id,arc_id:arcId,level,order:i,campaign_stage_number:number,display_name:stageNames[i-1],description:arc===9?'Thiên Ma Sơ Xâm':'Thiên Ma Đổ Bộ',is_boss:bossStage,exp_weight:1,background:'res://assets/bg/arc9_thien_ma_xam_lan.png',stage_rules:{enemy_framework_version:2,campaign_arc_order:arc,required_user_level:level},waves:[]};
   const used=[0,0,0,0];
   for(let w=1;w<=20;w++){const boss=bossStage&&w===20,entries=[],total=boss?7:Math.min(16,6+Math.floor(w/2)),budget=getWaveExp(w);
    const formation=creepFormation(i,w,total-Number(boss),used);
    if(boss) formation.unshift(i===5?4:5);
    for(let n=0;n<total;n++){const a=actors[formation[n]],species_id=`arc${arc}_${a[1]}`,keys=['B',1,2,3,4].map(k=>`${a[0]}-${k}`);
     const loadout=(rank)=>keys.map(key=>({skill_id:sid(key),level:(arc===9?1:4)+rank,slot:passive.has(key)?'generic_skills':key.endsWith('-B')?'attack_skill':'boss_skills'}));
     const elements=[a[4]],second=['metal','water','wood','fire','earth'][(w+n+i)%5];if((w+n)%4===0&&!elements.includes(second))elements.push(second);
     const bossExp=Math.round(budget*.75),guardBudget=budget-bossExp;
     const exp=boss?(n===0?bossExp:Math.floor(guardBudget/(total-1))+(n-1<guardBudget%(total-1)?1:0)):Math.floor(budget/total)+(n<budget%total?1:0);
     entries.push({species_id,level,elements,count:1,interval:1,start_delay:boss?(n===0?1:4+(n-1)*1.1):n*(w<=4?1.4:.9),boss:boss&&n===0,spawn_role:boss&&n===0?'boss':a[3],formation_lead_seconds:a[3]==='tanker'?0:a[3]==='ranger'?2.5:1.5,exp,skills:loadout(0),difficulty_overrides:{epic:{level:level+3,skills:loadout(1)},legend:{level:level+5,skills:loadout(2)}}});
    }
    for(const entry of entries)if(entry.boss)for(const loadout of [entry,...Object.values(entry.difficulty_overrides)])loadout.skills.push({skill_id:'boss_elemental_resistance',level:arc-7,slot:'generic_skills'});
    stage.waves.push({id:`wave_${String(w).padStart(2,'0')}`,wave_id:w,display_name:`Đợt ${w}`,wave_index:w,is_boss_wave:boss,entries});
   }
   result.stages.push(stage);
   for(const [rank,mode]of ['normal','epic','legend'].entries()){const template=economies.find(x=>x.stage_id===`stage_7_${String(i).padStart(2,'0')}`&&x.level_id===mode);assert(template,'Missing economy template');const row=structuredClone(template);Object.assign(row,{id:`${id}_${mode}`,stage_id:id,description:stage.description,enemy_modifiers:{},recommended_power:Math.round(Number(row.recommended_power||1)*(arc===9?1.5:1.9)),unlock_condition:{stage_id:rank?id:i>1?`stage_${arc}_${String(i-1).padStart(2,'0')}`:arc===9?'stage_8_10':'stage_9_10',level_id:rank?['normal','epic'][rank-1]:'normal'},stage_rules:{recommendation:{model:'thien_ma_authored_pending_mortal_benchmark',requires_balance_reaudit:true}}});result.stage_levels.push(row);}
  }
 }
 return result;
}
if(require.main===module){const data=build();if(process.argv.includes('--write'))fs.writeFileSync(path.join(root,'data/c301_thien_ma_authoring.json'),JSON.stringify(data,null,2)+'\n');console.log(JSON.stringify({arcs:data.arcs.length,species:Object.keys(data.species).length,skills:Object.keys(data.skills).length,stages:data.stages.length,modes:data.stage_levels.length,waves:data.stages.reduce((s,x)=>s+x.waves.length,0)}));}
module.exports={build,params,actors,sid,passive,support};
