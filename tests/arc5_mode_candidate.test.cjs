'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {test}=require('node:test');
const {build}=require('../tools/arc5_mode_skills.cjs');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
test('C292 twelve fixed-element payloads cover every Arc5 entry',()=>{
 const {skills,migration,pairs,summary}=build();
 assert.equal(summary.entries,947);assert.equal(summary.waves,200);assert.equal(summary.skills,12);
 const ctx=runtime();
 for(const skill of Object.values(skills)){
  const payload=skill.levels[0].payload;
  assert.equal(ctx.validNativeSkillPayload(skill,payload),true,skill.id);
  assert.equal(payload.params.schema_version,5);
  assert.equal(payload.element,payload.params.behaviour==='stone_shell'?'neutral':'earth');
  for(const change of [p=>{p.params.geometry={};},p=>{p.params.damage.element='fire';},p=>{p.params.geometry.radius=NaN;},p=>{p.params.target.retarget=true;},p=>{p.id=p.id==='arc_mode_epic'?'arc_mode_legend':'arc_mode_epic';}]){
   const bad=structuredClone(payload);change(bad);assert.equal(ctx.validNativeSkillPayload(skill,bad),false,skill.id);
  }
 }
 for(const stage of migration.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  assert(pairs[entry.species_id]?.epic&&pairs[entry.species_id]?.legend);
  assert(!JSON.stringify(entry).includes('AM5_'),'candidate authoring must not mutate migration');
 }
 assert.deepEqual(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/c292_arc5_mode_skills.json'),'utf8')).skills,skills);
});
test('C292 target plan preserves protected content and is idempotent',{
 skip:fs.existsSync(path.resolve(__dirname,'../../tmp/c292-local-plan/plan.json'))?false:'Optional local target audit; run plan_arc5_modes_local.cjs to enable'
},()=>{
 const file=path.resolve(__dirname,'../../tmp/c292-local-plan/plan.json');
 assert(fs.existsSync(file),'run read-only planner before target comparison');
 const {before}=JSON.parse(fs.readFileSync(file,'utf8'));
 const {planDraft}=require('../tools/plan_arc5_modes_local.cjs');
 const ctx=runtime(),plan=planDraft(before,ctx,build()),target=structuredClone(before);
 assert.equal(plan.changes.length,959);assert.equal(plan.report.entries,947);
 for(const change of plan.changes){
  const kind=change.table==='enemy_stage_entries'?'stage_entry':'skill';
  const index=target[kind].findIndex(r=>r.id===change.id);
  const row={id:change.id,data:change.data,active:change.active,revision:change.expected_revision};
  if(index<0)target[kind].push(row);else target[kind][index]=row;
 }
 const projection=ctx.ecProject(target);
 assert.deepEqual(Array.from(projection.errors),[]);
 assert.equal(planDraft(target,ctx,build()).changes.length,0);
 for(const key of ['catalog','visual_set','visual_asset','metadata'])assert.deepEqual(target[key],before[key]);
});
