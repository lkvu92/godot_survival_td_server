'use strict';
// C289 loopback develop rehearsal: draft CAS, inverse rows and outer rollback.
// The schema-2 runtime gate remains closed, so no release is published here.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const {readLocalDraft}=require('./plan_arc1_modes_local.cjs');
const {planDraft}=require('./plan_arc2_modes_local.cjs');
const {runtime,literal}=require('./enemy_catalog_db.cjs');
const {build}=require('./arc2_mode_skills.cjs');
const doc=value=>literal(JSON.stringify(value))+'::jsonb';
function inverseChanges(plan){
    return plan.changes.slice().reverse().map(change=>{
        const kind=change.table==='enemy_stage_entries'?'stage_entry':'skill';
        const previous=plan.before[kind].find(row=>row.id===change.id);
        return {table:change.table,id:change.id,data:previous?.data??null,active:previous?.active??false,
            expected_revision:String(BigInt(change.expected_revision)+1n),operation:previous?'save':'delete'};
    });
}
function rehearsalSql(plan){
    const old=doc(plan.before.revision),changes=doc(plan.changes),inverse=doc(inverseChanges(plan));
    return `BEGIN;
SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='120s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
CREATE TEMP TABLE c289_before ON COMMIT DROP AS
 SELECT 'skill'::text AS kind,id,data,active FROM enemy_skill_catalog
 UNION ALL SELECT 'stage_entry',id,data,active FROM enemy_stage_entries;
DO $cas$ BEGIN
 IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1)<>${literal(plan.before.revision)}
 OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1)<>${literal(plan.before.active_release)}
 THEN RAISE EXCEPTION 'C289_TARGET_CHANGED'; END IF;
 BEGIN
  PERFORM enemy_catalog_batch(${changes},${literal(String(BigInt(plan.before.revision)-1n))}::bigint,'test:c289-stale');
  RAISE EXCEPTION 'C289_STALE_CAS_ACCEPTED';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'EC_CONFLICT' THEN RAISE; END IF; END;
END $cas$;
SELECT enemy_catalog_batch(${changes},${literal(plan.before.revision)}::bigint,'test:c289-draft');
DO $verify$ BEGIN
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(${changes}) AS c WHERE
  (c->>'table'='enemy_skill_catalog' AND (SELECT data FROM enemy_skill_catalog WHERE id=c->>'id') IS DISTINCT FROM c->'data') OR
  (c->>'table'='enemy_stage_entries' AND (SELECT data FROM enemy_stage_entries WHERE id=c->>'id') IS DISTINCT FROM c->'data'))
 THEN RAISE EXCEPTION 'C289_ROW_READBACK'; END IF;
 IF (SELECT active_release::text FROM enemy_catalog_state WHERE id=1)<>${literal(plan.before.active_release)}
 THEN RAISE EXCEPTION 'C289_RELEASE_CHANGED'; END IF;
END $verify$;
SELECT enemy_catalog_batch(${inverse},(SELECT revision FROM enemy_catalog_state WHERE id=1),'test:c289-inverse');
CREATE TEMP TABLE c289_after_inverse ON COMMIT DROP AS
 SELECT 'skill'::text AS kind,id,data,active FROM enemy_skill_catalog
 UNION ALL SELECT 'stage_entry',id,data,active FROM enemy_stage_entries;
DO $verify$ BEGIN
 IF EXISTS((SELECT * FROM c289_before EXCEPT SELECT * FROM c289_after_inverse)
 UNION ALL (SELECT * FROM c289_after_inverse EXCEPT SELECT * FROM c289_before))
 THEN RAISE EXCEPTION 'C289_INVERSE_DIFF'; END IF;
END $verify$;
ROLLBACK;`;
}
function main(){
    assert.equal(process.argv.length,2,'Rehearsal only; no apply mode');
    const before=readLocalDraft(),plan=planDraft(before,runtime(),build());
    assert.equal(plan.changes.length,951,'Expected complete Arc 2 draft plan');
    const sql=rehearsalSql(plan),folder=path.resolve(__dirname,'../../tmp/c289-local-rehearsal');
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'rehearsal.sql'),sql);
    const output=cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
        'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        {input:'\\set VERBOSITY terse\n'+sql,encoding:'utf8',maxBuffer:120*1024*1024,stdio:['pipe','pipe','pipe']});
    fs.writeFileSync(path.join(folder,'postgres.log'),output);
    assert.deepEqual(readLocalDraft(),before,'Rollback must leave draft and release unchanged');
    const report={status:'DRAFT_REHEARSAL_PASS_ROLLED_BACK',revision:before.revision,active_release:before.active_release,
        change_sha256:plan.report.change_sha256,changes:plan.changes.length,stale_cas_rejected:true,
        draft_readback:true,inverse_rows_verified:true,outer_transaction_rolled_back:true,release_unchanged:true,
        publication_rehearsed:false};
    fs.writeFileSync(path.join(folder,'report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
}
if(require.main===module)main();
module.exports={inverseChanges,rehearsalSql};
