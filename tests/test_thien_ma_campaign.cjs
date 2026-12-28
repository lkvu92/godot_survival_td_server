const assert=require('node:assert/strict');
const {build,passive,support}=require('../tools/thien_ma_catalog.cjs');
const {context}=require('../tools/plan_thien_ma_local.cjs');
const ctx=context(),a=build();let checks=0;
const check=(v,label)=>{checks++;assert(v,label);};
check(JSON.stringify(a)===JSON.stringify(build()),'deterministic authoring');
check(a.arcs.length===2&&a.stages.length===20&&a.stage_levels.length===60,'all chapters/modes');
check(Object.keys(a.species).length===12&&Object.keys(a.skills).length===31,'independent actors/shared skills');
for(const [id,s]of Object.entries(a.species)){check(!['element','elements','skills'].some(k=>Object.hasOwn(s,k)),'species authority '+id);check(s.visual_definition_id===id,'presentation '+id);}
for(const [id,s]of Object.entries(a.skills)){
 if(id==='boss_elemental_resistance'){check(s.levels.length===3&&s.levels.every(l=>ctx.validNativeSkillPayload(s,l.payload)),'shared boss resistance');continue;}
 check(s.levels.length===6,'six tiers '+id);
 for(const row of s.levels){const p=row.payload.params;
  check(ctx.validNativeSkillPayload(s,row.payload),'admit '+id+':'+row.level);
  check((s.executor==='enemy_trait')===passive.has(p.recipe),'passive role');
  if(p.recipe.endsWith('-B'))check(s.element==='neutral','neutral basic');
  if(/^(DR|EM)-[123]$/.test(p.recipe))check(p.events.length>0&&p.events.every(e=>e.release_at-e.warning_at>=2),'full boss snapshot');
  for(const mutation of [p=>p.tier=7,p=>p.heal_every=0,p=>p.cooldown=NaN,p=>p.phase_thresholds=[1.1],p=>p.grand=!p.grand]){const bad=structuredClone(row.payload);mutation(bad.params);check(!ctx.validNativeSkillPayload(s,bad),'reject invalid '+id);}
 }
}
for(const stage of a.stages){
 check(stage.waves.length===20&&stage.stage_rules.enemy_framework_version===2,'stage framework');
 const arc=stage.arc_id==='arc_thien_ma_xam_lan'?9:10,expected=(arc===9?70:80)+stage.order;
 check(stage.level===expected&&stage.campaign_stage_number===expected&&stage.display_name.trim().length>0,'stage levels/numbers');
 const weights=stage.order<=3?[35,25,25,15]:stage.order<=6?[30,25,25,20]:stage.order<=9?[25,25,30,20]:[20,25,30,25];
 const counts=[0,0,0,0];
 for(const wave of stage.waves){
  const creeps=wave.entries.filter(e=>!e.boss);
  check(new Set(creeps.map(e=>e.species_id)).size===4,'all four species '+stage.id);
  for(const e of creeps){
   const i=['wk','as','mg','gt'].indexOf(e.skills[0].skill_id.split('_')[2]);
   check(i>=0&&e.spawn_role===['fast','fast','ranger','tanker'][i],'formation role '+e.species_id);
   counts[i]+=e.count;
  }
 }
 const total=counts.reduce((sum,n)=>sum+n,0);
 check(total===([5,10].includes(stage.order)?210:220),'creep budget');
 check(counts.every((n,i)=>Math.abs(100*n-total*weights[i])<=50),'stage mix '+stage.id);
 for(const wave of stage.waves)for(const e of wave.entries){
  check(Object.hasOwn(a.species,e.species_id),'species equipped');
  for(const [rank,mode]of ['normal','epic','legend'].entries()){
   const loadout=rank?e.difficulty_overrides[mode]:e;
   check(loadout.level===e.level+[0,3,5][rank],'mode level');
   check(loadout.skills.length===(e.boss?6:5),'one basic plus four mains and explicit boss resistance');
   check(loadout.skills.every(ref=>a.skills[ref.skill_id]&&ref.level===(ref.skill_id==='boss_elemental_resistance'?arc-7:(arc===9?1:4)+rank)),'explicit shared tier');
   check(loadout.skills.every(ref=>a.skills[ref.skill_id].element==='neutral'||e.elements.includes(a.skills[ref.skill_id].element)),'fixed element eligibility');
  }
  if(e.boss){check(e.skills.filter(r=>r.slot==='generic_skills').length===2,'boss self passive and resistance');check(e.skills.filter(r=>r.slot==='boss_skills').length===3,'boss offense');}
 }
}
for(const [key,count]of [['as_2',5],['mg_1',5],['dr_2',7],['dr_3',6],['em_3',11]]){
 check(a.skills['thien_ma_'+key].levels[3].payload.params.events.length===count,'grand instance count '+key);
}
check(support.has('MG-3')&&support.has('GT-2'),'role supports');
for(const row of a.stage_levels){check(!Object.keys(row.enemy_modifiers).length,'no legacy multipliers');check(row.unlock_condition.stage_id&&['normal','epic'].includes(row.unlock_condition.level_id),'server prerequisite');}
console.log('C301_SERVER_PASS '+JSON.stringify({checks,stages:20,modes:60,species:12,skills:31}));
