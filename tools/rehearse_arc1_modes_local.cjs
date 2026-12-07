'use strict';
// CLI is rehearsal-only. The dedicated installer may request guarded commit SQL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {readLocalDraft,planDraft} = require('./plan_arc1_modes_local.cjs');
const {runtime,literal} = require('./enemy_catalog_db.cjs');
const authoring = require('../data/c288_arc1_mode_skills.json');

function inverseChanges(plan) {
    return plan.changes.slice().reverse().map(change=>{
        const kind={enemy_stage_entries:'stage_entry',enemy_skill_catalog:'skill'}[change.table];
        assert(kind,'Unsupported C288 rollback table');
        const previous=plan.before[kind].find(row=>row.id===change.id);
        return {table:change.table,id:change.id,data:previous?.data??null,active:previous?.active??false,
            expected_revision:String(BigInt(change.expected_revision)+1n),operation:previous?'save':'delete'};
    });
}

function rehearsalSql(plan, baseline, commit = false) {
    assert.equal(typeof commit,'boolean');
    assert(plan.changes.length>0,'Nothing to rehearse');
    assert(/^\d+$/.test(plan.before.revision));
    assert(/^\d+$/.test(plan.before.active_release),'A published rollback release is required');
    const doc=x=>literal(JSON.stringify(x))+'::jsonb';
    const stageIds=doc(plan.report.stages);
    const expectedWaves=doc(plan.snapshot.waves.map(w=>({stage_id:w.stage_id,wave_index:w.wave_index,entries:w.entries})));
    const oldWaves=doc(baseline.waves.map(w=>({stage_id:w.stage_id,wave_index:w.wave_index,entries:w.entries})));
    const actor=literal(commit?'operator:local-c288':'test:c288-rehearsal');
    return `BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='60s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
CREATE TEMP TABLE c288_enemies ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_enemies t;
CREATE TEMP TABLE c288_stages ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_stages t;
CREATE TEMP TABLE c288_waves ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_stage_waves t;
CREATE TEMP TABLE c288_progression ON COMMIT DROP AS SELECT value FROM game_config WHERE key='progression';
CREATE TEMP TABLE c288_draft_values ON COMMIT DROP AS
 SELECT 'skill'::text AS kind,id,data,active FROM enemy_skill_catalog
 UNION ALL SELECT 'stage_entry',id,data,active FROM enemy_stage_entries;
CREATE TEMP TABLE c288_expected ON COMMIT DROP AS SELECT * FROM jsonb_to_recordset(${expectedWaves}) AS t(stage_id text,wave_index int,entries jsonb);
DO $guard$ BEGIN
 IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1)<>${literal(plan.before.revision)}
 OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1)<>${literal(plan.before.active_release)} THEN RAISE EXCEPTION 'C288 target changed'; END IF;
 IF (SELECT (value->'enemy_framework')-'catalog_version' FROM c288_progression)
 IS DISTINCT FROM (${doc(baseline.framework)}-'catalog_version') THEN RAISE EXCEPTION 'C288 baseline framework differs from runtime'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(${oldWaves}) AS e(stage_id text,wave_index int,entries jsonb)
 LEFT JOIN game_stage_waves w USING(stage_id,wave_index) WHERE w.entries IS DISTINCT FROM e.entries)
 THEN RAISE EXCEPTION 'C288 baseline waves differ from runtime'; END IF;
END $guard$;
-- Prove stale CAS fails without leaking even the first write in a batch.
DO $cas$ BEGIN
 BEGIN
  PERFORM enemy_catalog_batch(${doc(plan.changes)},${literal(plan.before.revision)}::bigint-1,'test:c288-stale');
  RAISE EXCEPTION 'C288 stale CAS unexpectedly accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'EC_CONFLICT' THEN RAISE; END IF; END;
END $cas$;
SELECT enemy_catalog_batch(${doc(plan.changes)},${literal(plan.before.revision)}::bigint,${actor});
SELECT enemy_catalog_publish(${doc(plan.snapshot)},(SELECT revision FROM enemy_catalog_state WHERE id=1),${actor},${literal(commit?'C288 Arc 1 Epic and Legend behaviour additions':'C288 rollback-only publication rehearsal')});
DO $guard$ BEGIN
 IF EXISTS((SELECT row FROM c288_enemies EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_enemies t)
 UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_enemies t EXCEPT SELECT row FROM c288_enemies))
 THEN RAISE EXCEPTION 'C288 changed enemy definitions'; END IF;
 IF EXISTS((SELECT row FROM c288_stages EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stages t)
 UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_stages t EXCEPT SELECT row FROM c288_stages))
 THEN RAISE EXCEPTION 'C288 changed stage definitions'; END IF;
 IF EXISTS((SELECT row FROM c288_waves WHERE NOT ${stageIds} ? (row->>'stage_id')
 EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t WHERE NOT ${stageIds} ? t.stage_id)
 UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t WHERE NOT ${stageIds} ? t.stage_id
 EXCEPT SELECT row FROM c288_waves WHERE NOT ${stageIds} ? (row->>'stage_id')))
 THEN RAISE EXCEPTION 'C288 changed unrelated waves'; END IF;
 IF EXISTS(SELECT 1 FROM c288_waves b FULL JOIN game_stage_waves w
 ON b.row->>'stage_id'=w.stage_id AND (b.row->>'wave_index')::int=w.wave_index
 WHERE ${stageIds} ? COALESCE(w.stage_id,b.row->>'stage_id')
 AND (b.row-'entries') IS DISTINCT FROM (to_jsonb(w)-'updated_at'-'entries'))
 THEN RAISE EXCEPTION 'C288 changed target wave metadata'; END IF;
 IF EXISTS(SELECT 1 FROM c288_expected e FULL JOIN game_stage_waves w USING(stage_id,wave_index)
 WHERE e.stage_id IS NOT NULL AND w.entries IS DISTINCT FROM e.entries)
 THEN RAISE EXCEPTION 'C288 publication readback differs'; END IF;
 IF (SELECT value-'enemy_framework' FROM game_config WHERE key='progression')
 IS DISTINCT FROM (SELECT value-'enemy_framework' FROM c288_progression)
 THEN RAISE EXCEPTION 'C288 changed other progression config'; END IF;
 IF (SELECT (value->'enemy_framework')-'catalog_version' FROM game_config WHERE key='progression')
 IS DISTINCT FROM (${doc(plan.snapshot.framework)}-'catalog_version')
 THEN RAISE EXCEPTION 'C288 framework readback differs'; END IF;
END $guard$;
${commit?'COMMIT;':`-- Exercise the actual published-release rollback, then discard the entire test.
SELECT enemy_catalog_batch(${doc(inverseChanges(plan))},(SELECT revision FROM enemy_catalog_state WHERE id=1),'test:c288-draft-rollback');
CREATE TEMP TABLE c288_restored_values ON COMMIT DROP AS
 SELECT 'skill'::text AS kind,id,data,active FROM enemy_skill_catalog
 UNION ALL SELECT 'stage_entry',id,data,active FROM enemy_stage_entries;
SELECT enemy_catalog_publish(NULL,(SELECT revision FROM enemy_catalog_state WHERE id=1),'test:c288-rehearsal','C288 rollback rehearsal',${literal(plan.before.active_release)}::bigint);
DO $guard$ BEGIN
 IF EXISTS((SELECT * FROM c288_draft_values EXCEPT SELECT * FROM c288_restored_values)
 UNION ALL (SELECT * FROM c288_restored_values EXCEPT SELECT * FROM c288_draft_values))
 THEN RAISE EXCEPTION 'C288 rollback did not restore draft values'; END IF;
 IF EXISTS((SELECT row FROM c288_waves EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t)
 UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t EXCEPT SELECT row FROM c288_waves))
 THEN RAISE EXCEPTION 'C288 rollback did not restore waves'; END IF;
 IF (SELECT (value->'enemy_framework')-'catalog_version' FROM game_config WHERE key='progression')
 IS DISTINCT FROM (SELECT (value->'enemy_framework')-'catalog_version' FROM c288_progression)
 THEN RAISE EXCEPTION 'C288 rollback did not restore framework'; END IF;
 IF EXISTS((SELECT row FROM c288_enemies EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_enemies t)
 UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_enemies t EXCEPT SELECT row FROM c288_enemies))
 THEN RAISE EXCEPTION 'C288 rollback did not restore enemies'; END IF;
END $guard$;
ROLLBACK;`}`;
}

if(require.main===module) {
    assert.equal(process.argv.length,2,'Rehearsal only; no apply mode');
    const ctx=runtime(),before=readLocalDraft(),plan=planDraft(before,authoring,ctx);
    const sql=rehearsalSql(plan,ctx.ecProject(before).snapshot);
    const destination=path.resolve(__dirname,'../../tmp/c288-local-rehearsal');
    fs.mkdirSync(destination,{recursive:true});
    fs.writeFileSync(path.join(destination,'before.json'),JSON.stringify(before));
    fs.writeFileSync(path.join(destination,'rehearsal.sql'),sql);
    const output=cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
        'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        {input:'\\set VERBOSITY terse\n'+sql,encoding:'utf8',maxBuffer:120*1024*1024,stdio:['pipe','pipe','pipe']});
    fs.writeFileSync(path.join(destination,'postgres.log'),output);
    assert.deepEqual(readLocalDraft(),before,'Rollback must leave all catalog rows/state unchanged');
    const report={...plan.report,status:'REHEARSAL_PASS_ROLLED_BACK',
        stale_cas_rejected:true,publication_readback:true,release_rollback:true,draft_rollback:true,catalog_unchanged:true,
        note:'No commit. PostgreSQL sequences may advance on rolled-back release inserts.'};
    fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
}
module.exports={rehearsalSql,inverseChanges,publicationSql:(plan,baseline)=>rehearsalSql(plan,baseline,true)};
