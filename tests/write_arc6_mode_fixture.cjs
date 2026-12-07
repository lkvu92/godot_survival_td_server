'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {build,variantId}=require('../tools/arc6_mode_skills.cjs');
const root=path.resolve(__dirname,'..'),read=name=>JSON.parse(fs.readFileSync(path.join(root,'data',name+'.json'),'utf8').replace(/^\uFEFF/,''));
function fixture(){
 const b=build(),progression=read('progression'),f=progression.enemy_framework;
 Object.assign(f.species,b.migration.species);Object.assign(f.skill_atlas,b.skills);Object.assign(f.loadout_templates,b.migration.loadout_templates);
 for(const [species,variants] of Object.entries(b.migration.presentation_variants))f.species[species].presentation_variants=[...new Set([...(f.species[species].presentation_variants||[]),...variants])];
 const baseline=structuredClone(b.migration.stages),stages=structuredClone(baseline);let count=0;
 for(const stage of stages)for(const wave of stage.waves)for(const entry of wave.entries){
  const pool=entry.elements??entry.random_elements.pool,pair=b.pairs[entry.species_id];assert(pair);
  for(const mode of ['epic','legend']){
   const override=entry.difficulty_overrides[mode],base=override.loadout_template_id?f.loadout_templates[override.loadout_template_id]:override.skills_by_element||{[pool[0]]:override.skills};
   const branches=structuredClone(base);
   for(const element of pool){assert(Array.isArray(branches[element]));branches[element].push(...[pair.epic,...(mode==='legend'?[pair.legend]:[])].map(id=>({skill_id:variantId(id,element,entry.presentation_id),level:1,slot:'generic_skills'})));}
   delete override.loadout_template_id;delete override.skills;override.skills_by_element=branches;
  }count++;
 }
 assert.equal(count,2546);
 return {progression,stages,baseline_stages:baseline,enemies:read('enemies')};
}
if(require.main===module){
 const data=fixture(),destination=path.resolve(root,'../tmp/c293-fixture.json');
 fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(data));
 if(process.argv.includes('--campaign')){
  const folder=path.resolve(root,'../tmp/c293-campaign-fixture');fs.mkdirSync(folder,{recursive:true});
  for(const file of fs.readdirSync(path.join(root,'data')))if(file.endsWith('.json'))fs.copyFileSync(path.join(root,'data',file),path.join(folder,file));
  for(const key of ['stages','progression','enemies'])fs.writeFileSync(path.join(folder,key+'.json'),JSON.stringify(data[key]));
 }
 console.log('C293 fixture '+destination);
}
module.exports={fixture};
