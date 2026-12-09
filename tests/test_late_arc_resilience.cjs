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
for(const t of ts.filter(t=>t.arc===8)){check(JSON.stringify(scale(baseline[t.id],8))===JSON.stringify(authored.species[t.id]),'Arc8 growth reproducible');check(authored.skill_designs[t.skill].levels.every(l=>JSON.stringify(l.payload.params.resilience)===JSON.stringify(t.behavior)),'Arc8 explicit passive '+t.id);}
check(behavior(9,0).recharge_quiet===0&&behavior(10,0).recharge_quiet>0,'released armor reforms');
check(behavior(10,1).charges>behavior(9,1).charges,'released assassin');
console.log('C306_SERVER_PASS '+JSON.stringify({checks}));
