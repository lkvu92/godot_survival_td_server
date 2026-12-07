'use strict';
// C295 authoritative authoring; this never changes the preserved Z04 payload.
const fs=require('node:fs'),path=require('node:path');
const POLICY={version:1,warning_seconds:2,interrupt_recovery:1,lock_at:'cast_start',cancel_consumes_cooldown:true};
const exempt=p=>p?.id==='Z04'&&p.type==='vermilion_domain';
function native(p){
 if(!p||exempt(p))return p;
 const old=p.cast_policy;
 p.cast_policy={...POLICY,active_warning_time:0,silence_interrupts:['beast_bolt','vermilion_volley','vermilion_sweep','vermilion_rain','fire_ball','ice_bolt','wood_bolt','wraith_volley','wraith_binding','wraith_calamity','wraith_ultimate','earth_dragon'].includes(p.type),...(typeof p.duration==='number'?{active_duration:old?.active_duration??p.duration}:{})};
 if(p.cast_policy.active_duration!==undefined)p.duration=p.cast_policy.active_duration+POLICY.warning_seconds;
 p.cast_policy.hp_interrupt_fraction=["ice_trinity","ice_linglong","wood_soul","metal_fist","earth_dragon","vermilion_rain"].includes(p.type)?.08:0;
 p.cast_policy.projectile_hit_radius=p.hit_radius||18;
 p.cast_policy.projectile_lifetime=p.projectile_lifetime||5;
 p.warning_time=POLICY.warning_seconds;
 return p;
}
function mode(p){
 if(!p?.timing)return p;
 p.cast_policy={...POLICY,silence_interrupts:['charge_shot','root_shot','quake','heal_allies','wraith_check','wraith_phase'].includes(p.behaviour)};
 p.timing.windup=Math.max(p.timing.windup,2);
 if(p.recipe==='flank_dash')p.timing.windup=Math.max(p.timing.windup,2.4);
 const visit=o=>{if(!o||typeof o!=='object')return;for(const [k,v]of Object.entries(o)){if(typeof v==='number'&&['warning','warning_duration','charge_duration'].includes(k))o[k]=Math.max(v,2);else if(k!=='cast_policy'&&k!=='timeline')visit(v);}};
 visit(p);
 if(Array.isArray(p.timeline)){
  const groups=[...new Set(p.timeline.map(e=>e.step))].sort((a,b)=>a-b);let shift=0;
  for(const group of groups){const events=p.timeline.filter(e=>e.step===group);let extension=0;
   for(const e of events)extension=Math.max(extension,2-(e.release-e.warning));
   extension=Math.max(extension,0);
   for(const e of events){e.warning+=shift;e.release+=shift+extension;}
   shift+=extension;
  }
  const first=p.timeline[0];if(p.behaviour==='dash')p.timing.windup=first.release;
 }
 return p;
}
function skill(s){if(s?.kind!=='native')return s;for(const l of s.levels||[]){const p=l.payload;if(p?.id==='arc_mode_epic'||p?.id==='arc_mode_legend')mode(p.params);else if(s.executor==='enemy_cast')native(p);}return s;}
function bundle(b){for(const s of Object.values(b.skills||{}))skill(s);return b;}
function applySeeds(root=path.resolve(__dirname,'..')){
 const changed=[],walk=o=>{if(!o||typeof o!=='object')return;
  if(o.kind==='native'&&o.levels){skill(o);return;}
  if(o.type&&['Z01','Z02','Z03','B01','B02','B03','B04','C01','C02','C03','C04','C05','C06','C07'].includes(o.id)){native(o);return;}
  for(const [key,v]of Object.entries(o)){if(['attack_skill','boss_skills'].includes(key)){
   if(Array.isArray(v))v.forEach(p=>{if(p?.type)native(p);});else if(v?.type)native(v);
  }walk(v);}
 };
 for(const file of fs.readdirSync(path.join(root,'data')).filter(n=>/\.json$/.test(n))){
  if(!['progression.json','creep_boss_skill_atlas.json','enemies.json','boss_skills.json'].includes(file)&&!/^c29[0-4]_arc[1-7]_mode_skills\.json$/.test(file)&&!/^c28[89]_arc[12]_mode_skills\.json$/.test(file))continue;
  const target=path.join(root,'data',file),data=JSON.parse(fs.readFileSync(target,'utf8').replace(/^\uFEFF/,'')),before=JSON.stringify(data);
  if(file==='boss_skills.json'&&Array.isArray(data))for(const p of data)if(p?.type&&p.type!=='control_resistance_over_time')native(p);
  walk(data);
  if(before!==JSON.stringify(data)){fs.writeFileSync(target,JSON.stringify(data,null,2)+'\n');changed.push(file);}
 }
 return changed;
}
if(require.main===module){if(!process.argv.includes('--write'))throw Error('Use --write for versioned seed authoring only');console.log(JSON.stringify({seed_files:applySeeds(),database_changed:false}));}
module.exports={POLICY,exempt,native,mode,skill,bundle,applySeeds};
