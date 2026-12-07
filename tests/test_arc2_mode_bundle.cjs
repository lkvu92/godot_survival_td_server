'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {build,buildMigration}=require('../tools/arc2_mode_skills.cjs');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const source=read(path.join(__dirname,'../data/c239_arc2_migration.json'));
const original=structuredClone(source),bundle=build();
assert.deepEqual(source,original);
assert.equal(Object.keys(bundle.skills).length,16);
assert.deepEqual(read(path.join(__dirname,'../data/c289_arc2_mode_skills.json')).skills,bundle.skills,'Versioned server authoring must match generated design exactly');
const context=vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/seed.js'),'utf8'),context);
const admitted=vm.runInContext('validNativeSkillPayload',context);
const validArc2=vm.runInContext('validArc2ModeSkillParams',context);
for(const skill of Object.values(bundle.skills)){
 const payload=skill.levels[0].payload;
 assert.equal(validArc2(payload),true,'C289 validator must recognize authored payload: '+skill.id);
 assert.equal(admitted(skill,payload),true,'C289 authored payload must pass native catalog admission: '+skill.id);
 const rawSnapshot=structuredClone(payload);rawSnapshot.params.visual.raw_snapshot=true;
 assert.equal(validArc2(rawSnapshot),false,'Raw snapshot cannot enter C289: '+skill.id);
 if(payload.params.trigger.parent){const bad=structuredClone(payload);bad.params.trigger.parent='wrong_parent';assert.equal(validArc2(bad),false,'Wrong parent must fail: '+skill.id);}
 if(payload.params.buff){const bad=structuredClone(payload);bad.params.buff.defense_increase=-1;assert.equal(validArc2(bad),false,'Negative DEF must fail: '+skill.id);}
 if(payload.params.status){const bad=structuredClone(payload);bad.params.status.percent=2;assert.equal(validArc2(bad),false,'Excessive slow must fail: '+skill.id);}
}

const designs=read(path.join(__dirname,'../../output/arc1-7-skill-modes/effects.json')).skills.filter(x=>x.arc===2);
for(const row of designs){
 const skill=bundle.skills[row.id],payload=skill.levels[0].payload,p=payload.params;
 assert.equal(skill.kind,'native');assert.equal(skill.executor,'enemy_trait');
 assert.equal(p.schema_version,2);assert.equal(p.arc_id,'arc_frozen_realm');
 assert.equal(payload.id,'arc_mode_'+row.mode);assert.equal(p.behaviour,row.recipe);
 assert.equal(p.timing.windup,row.windup_s);assert.equal(p.timing.recovery,row.recovery_s);assert.equal(p.timing.cooldown,row.cooldown_s);
 assert.equal(p.damage.element,skill.element);assert.equal(skill.element,p.damage.coefficient===0?'neutral':'water');
 assert.equal(p.damage.allow_crit,false);assert.equal(p.visual.raw_snapshot,false);
}

assert.deepEqual(buildMigration(bundle.migration,read(path.join(__dirname,'../../output/arc1-7-skill-modes/effects.json')).skills.filter(x=>x.arc===2)).migration,bundle.migration);
let count=0;
for(let si=0;si<source.stages.length;si++){
 const before=source.stages[si],after=bundle.migration.stages[si];assert.deepEqual({...before,waves:null},{...after,waves:null});
 for(let wi=0;wi<before.waves.length;wi++){
  const old=before.waves[wi],now=after.waves[wi];assert.deepEqual({...old,entries:null},{...now,entries:null});
  for(let ei=0;ei<old.entries.length;ei++){
   const a=old.entries[ei],b=now.entries[ei];count++;
   assert.deepEqual({...a,difficulty_overrides:null},{...b,difficulty_overrides:null});
   for(const mode of ['epic','legend']){
    assert.deepEqual({...a.difficulty_overrides[mode],skills:null,loadout_template_id:null},{...b.difficulty_overrides[mode],skills:null,loadout_template_id:null});
    const refs=b.difficulty_overrides[mode].skills??bundle.migration.loadout_templates[b.difficulty_overrides[mode].loadout_template_id];
    for(const [element,list] of (Array.isArray(refs)?[['water',refs]]:Object.entries(refs))){
     if(!(a.elements??a.random_elements?.pool).includes(element)){assert.equal(list.filter(x=>x.skill_id.startsWith('AM2_')).length,0);continue;}
     const added=list.filter(x=>x.skill_id.startsWith('AM2_'));assert.equal(added.length,mode==='epic'?1:2);
     
     for(const ref of added)assert.equal(bundle.skills[ref.skill_id].element,bundle.skills[ref.skill_id].levels[0].payload.params.damage.coefficient===0?'neutral':element);
    }
   }
  }
 }
}
for(const [id,template] of Object.entries(source.loadout_templates))assert.deepEqual(bundle.migration.loadout_templates[id],template);
console.log('PASS C289 review bundle: '+count+' protected entries, original templates, idempotence, 12 mode references');
