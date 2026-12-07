'use strict';
// C295 read-only migration of existing skills. Never adds loadouts or writes SQL.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readLocalDraft}=require('./plan_arc1_modes_local.cjs');
const {runtime}=require('./enemy_catalog_db.cjs');
const policy=require('./enemy_cast_policy.cjs');
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);
function planDraft(before,context){
 const baseline=context.ecProject(before);
 assert.deepEqual(Array.from(baseline.errors),[],'baseline admission');
 const target=structuredClone(before),changes=[];
 let preservedZ04=0,native=0,modes=0;
 for(const row of target.skill){
  if(!row.active||row.data.kind!=='native')continue;
  if(row.data.levels.some(l=>policy.exempt(l.payload))){preservedZ04++;continue;}
  const old=structuredClone(row.data);policy.skill(row.data);
  if(canonical(old)===canonical(row.data))continue;
  for(const l of row.data.levels)assert(context.validNativeSkillPayload(row.data,l.payload),row.id);
  changes.push({table:'enemy_skill_catalog',id:row.id,data:structuredClone(row.data),active:row.active,expected_revision:row.revision,operation:'save'});
  if(row.data.executor==='enemy_cast')native++;else modes++;
 }
 for(const key of ['catalog','visual_set','visual_asset','stage_entry','metadata'])assert.deepEqual(target[key],before[key],'protected '+key);
 const projection=context.ecProject(target);assert.deepEqual(Array.from(projection.errors),[],'candidate admission');
 const stages=before.stage_routes.map(s=>s.id).sort();
 return {before,changes,snapshot:projection.snapshot,report:{status:'READ_ONLY_C295_PLAN',revision:before.revision,active_release:before.active_release,stages,
  changed_skills:changes.length,native,modes,preserved_Z04:preservedZ04,loadouts_preserved:true,stats_and_spawns_preserved:true,
  runtime_deploy_required:true,publication_ready:false,database_changed:false,
  change_sha256:crypto.createHash('sha256').update(canonical(changes)).digest('hex')}};
}
if(require.main===module){
 assert.equal(process.argv.length,2,'Read-only tool accepts no apply arguments');
 const plan=planDraft(readLocalDraft(),runtime()),out=path.resolve(__dirname,'../../tmp/c295-local-plan');
 fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'plan.json'),JSON.stringify(plan));
 fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(plan.report,null,2)+'\n');console.log(JSON.stringify(plan.report));
}
module.exports={planDraft};
