'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {test}=require('node:test');
const {build}=require('../tools/arc6_mode_skills.cjs');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
test('C293 138 fixed-element payloads cover every Arc6 entry',()=>{
 const {skills,migration,pairs,summary}=build();
 assert.equal(summary.entries,2546);assert.equal(summary.waves,200);assert.equal(summary.skills,138);
 const ctx=runtime();
 for(const skill of Object.values(skills)){
  const payload=skill.levels[0].payload;
  assert.equal(ctx.validNativeSkillPayload(skill,payload),true,skill.id);
  assert.equal(payload.params.schema_version,6);
  assert.equal(payload.element,payload.params.damage.element);
  if(payload.params.trigger.event==='basic_hit'){
   const bad=structuredClone(payload);delete bad.params.trigger.reset_seconds;
   assert.equal(ctx.validNativeSkillPayload(skill,bad),false,'missing reset window');
  }
  for(const control of ['heal','link','guard','buff','sequence'])if(payload.params[control]){
   const bad=structuredClone(payload);delete bad.params[control];
   assert.equal(ctx.validNativeSkillPayload(skill,bad),false,'missing '+control);
  }
  for(const change of [p=>{p.params.timeline[0].geometry={};},p=>{p.params.damage.element='invalid';},p=>{p.params.geometry.radius=NaN;},p=>{p.params.target.retarget=true;},p=>{p.id=p.id==='arc_mode_epic'?'arc_mode_legend':'arc_mode_epic';}]){
   const bad=structuredClone(payload);change(bad);assert.equal(ctx.validNativeSkillPayload(skill,bad),false,skill.id);
  }
 }
 for(const stage of migration.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  assert(pairs[entry.species_id]?.epic&&pairs[entry.species_id]?.legend);
  assert(!JSON.stringify(entry).includes('AM6_'),'candidate authoring must not mutate migration');
 }
 assert.deepEqual(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/c293_arc6_mode_skills.json'),'utf8')).skills,skills);
});
test('C293 target plan preserves protected content and is idempotent',{
 skip:fs.existsSync(path.resolve(__dirname,'../../tmp/c293-local-plan/plan.json'))?false:'Optional local target audit; run plan_arc6_modes_local.cjs to enable'
},()=>{
 const file=path.resolve(__dirname,'../../tmp/c293-local-plan/plan.json');
 assert(fs.existsSync(file),'run read-only planner before target comparison');
 const {before}=JSON.parse(fs.readFileSync(file,'utf8'));
 const {planDraft}=require('../tools/plan_arc6_modes_local.cjs');
 const ctx=runtime(),plan=planDraft(before,ctx,build()),target=structuredClone(before);
 assert.equal(plan.changes.length,2684);assert.equal(plan.report.entries,2546);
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

