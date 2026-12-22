'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {targets,scale,behavior}=require('../tools/late_arc_resilience.cjs');
const {context}=require('../tools/plan_thien_ma_local.cjs');
const ctx=context(),ts=targets();let checks=0;
function check(v,message){checks++;assert(v,message);}
check(ts.length===19&&new Set(ts.map(t=>t.id)).size===19,'explicit nineteen species');
for(const t of ts){
 const skill={id:'test',executor:'enemy_trait',element:'neutral'},payload={id:'damage_shield',element:'neutral',params:{resilience:t.behavior}};
 check(ctx.validNativeSkillPayload(skill,payload),'admit '+t.id);
 for(const mutate of [p=>p.charges=1.5,p=>p.duration=-1,p=>p.cooldown=Infinity,p=>p.mode='unknown',p=>delete p.shield_fraction,p=>p.break_attack_multiplier=9]){
  const bad=structuredClone(payload);mutate(bad.params.resilience);check(!ctx.validNativeSkillPayload(skill,bad),'reject invalid '+t.id);
 }
 check(!ctx.validNativeSkillPayload({...skill,executor:'enemy_cast'},payload),'passive only');
 check(!ctx.validNativeSkillPayload({...skill,element:'fire'},{...payload,element:'fire'}),'neutral only');
 const before={base_attributes:{hp:100,atk:10,def:5},growth_per_level:{hp:100,atk:2,def:10}},s=scale(before,t.arc);
 check(s.growth_per_level.hp===[130,140,150][t.arc-8],'HP factor');
 check(s.growth_per_level.def===[12,13,14][t.arc-8],'DEF factor');
 check(s.growth_per_level.element_resist_pct===[.096,.104,.112][t.arc-8],'resistance factor');
 check(s.growth_per_level.atk===before.growth_per_level.atk&&s.base_attributes.hp===100,'preserve attack/base');
}
const baseline=JSON.parse(fs.readFileSync(require.resolve('../data/c306_arc8_growth_baseline.json'),'utf8'));
const authored=JSON.parse(fs.readFileSync(require.resolve('../data/c287_ma_uyen_authoring.json'),'utf8'));
// C239 v1.8.0 follows C306. Keep the historical baseline immutable and
// compare the entire species, including the later campaign Balance X bands.
const bands=[0.75,0.85,1.15,1.25,1.4].map((factor,i)=>({
 from_level:20*i+1,to_level:20*(i+1),factor
}));
const arc8=ts.filter(t=>t.arc===8);
assert.deepEqual(arc8.map(t=>t.id).sort(),Object.keys(baseline).sort());
const round4=v=>Number(Math.round(Number(v.toFixed(10))*10000)/10000);
for(const t of arc8){
 const expected=scale(baseline[t.id],8);
 for(const [stat,factor] of [['hp',1.30],['atk',1.15],['def',1.15]]){
  expected.growth_per_level[stat]=Number((expected.growth_per_level[stat]*factor).toFixed(6));
 }
 // Compose subsequent published ATK growth passes (2026-12-19 x1.10 and C310 2026-12-20 creep x1.15 / boss x1.25, 4-decimal rounded).
 const atkAfter20261219=round4(round4(expected.growth_per_level.atk)*1.10);
 expected.growth_per_level.atk=round4(atkAfter20261219*(expected.role==='boss'?1.25:1.15));
 if(expected.role==='boss'){
  expected.base_attributes.move_speed=Number((expected.base_attributes.move_speed*1.15).toFixed(6));
 }
 expected.balance_x=bands;
 assert.deepEqual(authored.species[t.id],expected,'Arc8 growth reproducible '+t.id);
 checks++;
 const levels=authored.skill_designs[t.skill].levels;
 check(levels.length>0 && levels.every(l=>JSON.stringify(l.payload.params.resilience)===JSON.stringify(t.behavior)),'Arc8 explicit passive '+t.id);
}
check(behavior(9,0).recharge_quiet===0&&behavior(10,0).recharge_quiet>0,'released armor reforms');
check(behavior(10,1).charges>behavior(9,1).charges,'released assassin');
console.log('C306_SERVER_PASS '+JSON.stringify({checks}));
