'use strict';
// C295 local transaction rehearsal. There is deliberately no commit mode.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {readLocalDraft}=require('./plan_arc1_modes_local.cjs');
const {planDraft}=require('./plan_enemy_cast_policy_local.cjs');
const {runtime}=require('./enemy_catalog_db.cjs');
const {rehearsalSql}=require('./rehearse_arc1_modes_local.cjs');
assert.equal(process.argv.length,2,'Rollback-only rehearsal accepts no apply arguments');
const before=readLocalDraft(),ctx=runtime(),plan=planDraft(before,ctx);
assert(plan.changes.length>0,'No pending C295 migration');
const sql=rehearsalSql(plan,ctx.ecProject(before).snapshot,false);
const out=path.resolve(__dirname,'../../tmp/c295-local-rehearsal');fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'rehearsal.sql'),sql);
const output=cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
 {input:'\\set VERBOSITY terse\n'+sql,encoding:'utf8',maxBuffer:120*1024*1024,stdio:['pipe','pipe','pipe']});
fs.writeFileSync(path.join(out,'postgres.log'),output);
assert.deepEqual(readLocalDraft(),before,'Rehearsal must leave catalog and active release unchanged');
const report={...plan.report,status:'C295_REHEARSAL_PASS_ROLLED_BACK',stale_cas_rejected:true,publication_readback:true,
 inverse_verified:true,outer_transaction_rolled_back:true,production_published:false,
 note:'Local rollback-only rehearsal; PostgreSQL sequences can advance without committed releases.'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
