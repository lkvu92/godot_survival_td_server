'use strict';
const assert=require('node:assert/strict');
const {readLocalDraft}=require('../tools/plan_arc1_modes_local.cjs');
const {planDraft}=require('../tools/plan_arc2_modes_local.cjs');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
const {build}=require('../tools/arc2_mode_skills.cjs');
const before=readLocalDraft(),projected=runtime().ecProject(before),bundle=build();
const context={ecProject:()=>projected};
const first=planDraft(before,context,bundle);
assert([0,951].includes(first.changes.length),'Plan must be complete or already installed');
const installed=structuredClone(before);
for(const change of first.changes){
    const key=change.table==='enemy_stage_entries'?'stage_entry':'skill';
    const index=installed[key].findIndex(row=>row.id===change.id);
    const row={id:change.id,data:change.data,active:change.active,revision:String(BigInt(change.expected_revision)+1n)};
    if(index<0)installed[key].push(row);else installed[key][index]=row;
}
assert.equal(planDraft(installed,context,bundle).changes.length,0,'Second planning pass must be a no-op');
const changed=structuredClone(installed);
changed.stage_entry.find(row=>row.data.stage_id==='stage_1_02').data.difficulty_overrides.epic.skills_by_element.water.pop();
assert.throws(()=>planDraft(changed,context,bundle),'Partial mode installation must fail closed');
const altered=structuredClone(before);
altered.stage_entry.find(row=>row.data.stage_id==='stage_1_02').data.exp++;
assert.throws(()=>planDraft(altered,context,bundle),'Protected reward mutation must fail closed');
console.log('PASS C289 target plan: '+first.changes.length+' changes, no-op repeat, partial/protected rejection');
