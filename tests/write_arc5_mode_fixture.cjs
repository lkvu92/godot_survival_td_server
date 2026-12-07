'use strict';
// C292 isolated fixture assembled from server authoring, never client fallback.
const fs=require('node:fs'),path=require('node:path');
const {build}=require('../tools/arc5_mode_skills.cjs');
const root=path.resolve(__dirname,'..');
const read=name=>JSON.parse(fs.readFileSync(path.join(root,'data',name+'.json'),'utf8').replace(/^\uFEFF/,''));
const bundle=build(),progression=read('progression'),framework=progression.enemy_framework;
Object.assign(framework.species,bundle.migration.species);
Object.assign(framework.skill_atlas,bundle.skills);
Object.assign(framework.loadout_templates,bundle.migration.loadout_templates);
const baseline=structuredClone(bundle.migration.stages),stages=structuredClone(baseline);
let count=0;
for(const stage of stages)for(const wave of stage.waves)for(const entry of wave.entries){
 const pair=bundle.pairs[entry.species_id];
 for(const mode of ['epic','legend']){
  const override=entry.difficulty_overrides[mode];
  const branches=structuredClone(override.loadout_template_id?framework.loadout_templates[override.loadout_template_id]:override.skills_by_element||{earth:override.skills});
  for(const element of Object.keys(branches))branches[element].push(...[pair.epic,...(mode==='legend'?[pair.legend]:[])].map(skill_id=>({skill_id,level:1,slot:'generic_skills'})));
  delete override.loadout_template_id;delete override.skills;override.skills_by_element=branches;
 }
 count++;
}
if(count!==947)throw Error('Incomplete Arc5 fixture');
const destination=path.resolve(root,'../tmp/c292-fixture.json');
fs.mkdirSync(path.dirname(destination),{recursive:true});
fs.writeFileSync(destination,JSON.stringify({progression,stages,baseline_stages:baseline,enemies:read('enemies')}));
console.log('C292 fixture entries='+count+' '+destination);
