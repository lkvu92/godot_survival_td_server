const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const heroes=require('../data/heroes.json'), skills=require('../data/skills.json');
const v=require('../data/progression.json').stat_engine_v2;
const profiles=require('../data/c310_stat_engine_v2_profiles.json');
const rt={};vm.runInNewContext(fs.readFileSync(__dirname+'/../nakama/data/build/index.js','utf8'),rt);
let checks=0;
for(const h of heroes){
 const id=h.id;
 assert.equal(h.formula_version,2);
 assert.equal(h.attributes.attack_range,h.basic_attack_range);
 for(const bands of [h.balance_x,...Object.values(h.balance_stats)]){
  assert.equal(rt.cumulativeV2(bands,99,99),98);
  assert(bands.every(r=>r.factor===1));
 }
 assert.deepEqual(profiles.characters[id],v.characters[id]);
 assert.deepEqual(profiles.skill_scaling.hero_reference_curves[id],v.skill_scaling.hero_reference_curves[id]);
 for(const level of [1,20,40,60,80,99]){
  const stats=Object.fromEntries(Object.entries(h.attributes).map(([k,b])=>[k,rt.roundStat4(b+(level-1)*h.level_up_stats[k])]));
  const actual=rt.heroAttributesV2(h,level,99);
  for(const k of Object.keys(stats))assert.equal(rt.roundStat4(actual[k]),stats[k],id+' '+k);
  const ev=rt.evaluateCharacterV2(v,v.characters[id],'hero',level,v.cap_level,{},'');
  assert(ev,id);
  for(const k of ['hp','atk','def','attack_speed','move_speed','attack_range'])assert.equal(rt.roundStat4(ev.attributes[k]),stats[k],id+' '+k);
  for(const skillId of h.skill_pool){
   const skill=skills.find(s=>s.id===skillId);
   const snap=rt.resolveScalingC366(v,{role:'hero',characterId:id,level,skillId,skillConfig:skill.scaling_config});
   assert(snap && snap.mode==='weighted',skillId);
   assert.equal(snap.profession_id,h.profession_id);
   const dmg=rt.computeSkillDamageC366(snap,stats,100);
   assert(dmg && Math.abs(dmg.raw-snap.budget_atk)<0.01,skillId);
   checks++;
  }
 }
}
console.log('PASS hero stats and normalized C366 damage',checks);

