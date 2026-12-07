'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {build}=require('../tools/arc3_mode_skills.cjs');
const bundle=build(),saved=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/c290_arc3_mode_skills.json'),'utf8'));
assert.deepEqual(saved.skills,bundle.skills,'Versioned C290 authoring must match reviewed design');
const context=vm.createContext({});
vm.runInContext(fs.readFileSync(path.resolve(__dirname,'../nakama/data/modules/build/seed.js'),'utf8'),context);
const valid=vm.runInContext('validArc3ModeSkillParams',context);
const admitted=vm.runInContext('validNativeSkillPayload',context);
for(const skill of Object.values(bundle.skills)){
 const payload=skill.levels[0].payload;
 assert(valid(payload),'Authoring rejected: '+skill.id);
 assert.equal(admitted(skill,payload),true,'C290 publication gate must admit reviewed payload');
 const unsafe=structuredClone(payload);unsafe.params.visual.raw_snapshot=true;
 assert.equal(valid(unsafe),false,'Raw snapshot cannot enter C290');
}
console.log('PASS C290 bundle: 12 payloads admitted, raw snapshot rejected');
