'use strict';
const assert=require('node:assert/strict'),{context}=require('../tools/plan_thien_ma_local.cjs');
const authored=require('../data/c306_boss_resistance.json'),{build}=require('../tools/thien_ma_catalog.cjs');
const ctx=context(),skill=authored.skill;let checks=0;
function check(v,label){checks++;assert(v,label);}
check(skill.levels.map(l=>l.payload.params.element_resist_bonus_pct).join(',')==='25,30,40','exact requested bonuses');
for(const row of skill.levels){
 check(ctx.validNativeSkillPayload(skill,row.payload),'admit '+row.level);
 for(const value of [-1,NaN,Infinity,76,'25',null]){const bad=structuredClone(row.payload);bad.params.element_resist_bonus_pct=value;check(!ctx.validNativeSkillPayload(skill,bad),'reject invalid bonus');}
 check(!ctx.validNativeSkillPayload({...skill,executor:'enemy_cast'},row.payload),'passive only');
 check(!ctx.validNativeSkillPayload({...skill,element:'fire'},{...row.payload,element:'fire'}),'neutral definition');
}
const a=build();
for(const stage of a.stages)for(const wave of stage.waves)for(const entry of wave.entries){
 for(const loadout of [entry,...Object.values(entry.difficulty_overrides)]){
  const refs=loadout.skills.filter(r=>r.skill_id===skill.id);
  check(refs.length===(entry.boss?1:0),'boss-only equipment');
  if(entry.boss)check(refs[0].level===Number(stage.id.split('_')[1])-7&&refs[0].slot==='generic_skills','arc-specific tier');
 }
}
const arc8=require('../tools/ma_uyen_catalog.cjs').build();
check(arc8.draft.skill[skill.id].levels.length===3,'Arc8 includes shared definition');
for(const e of Object.values(arc8.draft.stage_entry))if(e.boss)check(e.skills.some(r=>r.skill_id===skill.id&&r.level===1),'Arc8 boss tier');
console.log('C306_BOSS_RESISTANCE_PASS '+JSON.stringify({checks,boss_species:6,bonus_pct:[25,30,40]}));
