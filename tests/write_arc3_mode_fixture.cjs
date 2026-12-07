'use strict';
// C290 isolated client fixture. Publication still uses the server catalog.
const fs=require('node:fs'),path=require('node:path');
const {build}=require('../tools/arc3_mode_skills.cjs');
const root=path.resolve(__dirname,'..');
const read=name=>JSON.parse(fs.readFileSync(path.join(root,'data',name+'.json'),'utf8'));
const bundle=build(),progression=read('progression');
Object.assign(progression.enemy_framework.skill_atlas,bundle.skills);
const stages=structuredClone(bundle.migration.stages);
const baseline=structuredClone(stages);
const {planDraft}=require('../tools/plan_arc3_modes_local.cjs');
const {readLocalDraft}=require('../tools/plan_arc1_modes_local.cjs');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
const current=readLocalDraft();
// Isolated C295 fixture: normalize existing target copies, never the database.
for(const row of current.skill)require("../tools/enemy_cast_policy.cjs").skill(row.data);
const plan=planDraft(current,runtime(),bundle);
const rows=plan.changes.some(row=>row.table==='enemy_stage_entries')?plan.changes.filter(row=>row.table==='enemy_stage_entries'):
 current.stage_entry.filter(row=>row.active&&row.data.stage_id.startsWith('stage_3_')).map(row=>({table:'enemy_stage_entries',data:row.data}));
let changed=0;
for(const change of rows){
 const data=change.data;
 const stage=stages.find(row=>row.id===data.stage_id);
 if(!stage)throw Error('Missing stage '+data.stage_id);
 const entry=stage.waves[data.wave_index].entries[data.entry_index];
 if(entry.species_id!==data.enemy_id)throw Error('Species drift '+change.id);
 entry.difficulty_overrides=data.difficulty_overrides;
 changed++;
}
if(changed!==965)throw Error('Incomplete fixture: '+changed);
const destination=path.resolve(root,'../tmp/c290-fixture.json');
fs.mkdirSync(path.dirname(destination),{recursive:true});
fs.writeFileSync(destination,JSON.stringify({progression,stages,baseline_stages:baseline,enemies:read('enemies')},null,2)+'\n');
console.log('C290 test-only fixture: '+destination+' entries='+changed);
