'use strict';
// Explicit local C292 publication, exact readback and compensating rollback.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const {runtime,literal}=require('./enemy_catalog_db.cjs');
const {readLocalDraft}=require('./plan_arc1_modes_local.cjs');
const {planDraft}=require('./plan_arc5_modes_local.cjs');
const {publicationSql,inverseChanges}=require('./rehearse_arc1_modes_local.cjs');
const {build}=require('./arc5_mode_skills.cjs');
const workspace=path.resolve(__dirname,'../..');
const keys=['catalog','visual_set','visual_asset','skill','stage_entry'];
const doc=x=>literal(JSON.stringify(x))+'::jsonb';
const clone=x=>structuredClone(x);
const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function execute(sql){
    return cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
        'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        {input:'\\set VERBOSITY terse\n'+sql,encoding:'utf8',maxBuffer:120*1024*1024,stdio:['pipe','pipe','pipe']});
}
function expectedInstalled(plan,release){
    const expected=clone(plan.before);
    for(const change of plan.changes){
        const kind=change.table==='enemy_stage_entries'?'stage_entry':'skill';
        const row={id:change.id,data:clone(change.data),active:change.active,revision:String(BigInt(change.expected_revision)+1n)};
        const index=expected[kind].findIndex(old=>old.id===change.id);
        if(index<0)expected[kind].push(row);else expected[kind][index]=row;
    }
    for(const key of keys)expected[key].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    expected.revision=String(BigInt(plan.before.revision)+BigInt(plan.changes.length)+1n);
    expected.active_release=release;
    delete expected.metadata.runtime_version;
    return expected;
}
function verifyInstalled(plan,after){
    assert(BigInt(after.active_release)>BigInt(plan.before.active_release),'Expected a new local release');
    const comparable=clone(after);
    for(const key of keys)comparable[key].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    assert.deepEqual(comparable,expectedInstalled(plan,after.active_release),'Exact catalog/readback: only reviewed changes may differ');
}
function assertSnapshotSql(snapshot){
    const waves=snapshot.waves.map(w=>({stage_id:w.stage_id,wave_index:w.wave_index,entries:w.entries}));
    return `DO $verify$ BEGIN
 IF (SELECT (value->'enemy_framework')-'catalog_version' FROM game_config WHERE key='progression') IS DISTINCT FROM (${doc(snapshot.framework)}-'catalog_version') THEN RAISE EXCEPTION 'C292 runtime framework differs'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(${doc(waves)}) AS e(stage_id text,wave_index int,entries jsonb) LEFT JOIN game_stage_waves w USING(stage_id,wave_index) WHERE w.entries IS DISTINCT FROM e.entries) THEN RAISE EXCEPTION 'C292 runtime wave differs'; END IF;
END $verify$;`;
}
function rollbackSql(backup,current){
    verifyInstalled(backup.plan,current);
    return `BEGIN;
SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='60s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $cas$ BEGIN
 IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1)<>${literal(current.revision)} OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1)<>${literal(current.active_release)} THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
END $cas$;
${assertSnapshotSql(backup.plan.snapshot)}
CREATE TEMP TABLE c292_rollback_enemies ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_enemies t;
CREATE TEMP TABLE c292_rollback_stages ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_stages t;
CREATE TEMP TABLE c292_rollback_progression ON COMMIT DROP AS SELECT value-'enemy_framework' AS value FROM game_config WHERE key='progression';
SELECT enemy_catalog_batch(${doc(inverseChanges(backup.plan))},${literal(current.revision)}::bigint,'operator:local-c292-rollback');
SELECT enemy_catalog_publish(NULL,(SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:local-c292-rollback','C292 restore pre-install draft and runtime',${literal(backup.plan.before.active_release)}::bigint);
${assertSnapshotSql(backup.baseline)}
DO $protected$ BEGIN
 IF EXISTS((SELECT row FROM c292_rollback_enemies EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_enemies t) UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_enemies t EXCEPT SELECT row FROM c292_rollback_enemies)) THEN RAISE EXCEPTION 'C292 rollback changed enemies'; END IF;
 IF EXISTS((SELECT row FROM c292_rollback_stages EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stages t) UNION ALL (SELECT to_jsonb(t)-'updated_at' FROM game_stages t EXCEPT SELECT row FROM c292_rollback_stages)) THEN RAISE EXCEPTION 'C292 rollback changed stages'; END IF;
 IF (SELECT value FROM c292_rollback_progression) IS DISTINCT FROM (SELECT value-'enemy_framework' FROM game_config WHERE key='progression') THEN RAISE EXCEPTION 'C292 rollback changed other progression'; END IF;
END $protected$;
COMMIT;`;
}
function verifyRuntime(snapshot){execute(assertSnapshotSql(snapshot));}
function values(draft){
    const result={metadata:clone(draft.metadata)};delete result.metadata.runtime_version;
    for(const key of keys)result[key]=draft[key].map(({id,data,active})=>({id,data,active})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    return result;
}
function main(){
    const args={};
    for(const argument of process.argv.slice(2)){
        const match=/^--(apply|rollback|verify|backup|expected-revision|expected-sha256)(?:=(.*))?$/.exec(argument);
        assert(match&&!Object.hasOwn(args,match[1]),'Unknown/duplicate argument');args[match[1]]=match[2]??true;
    }
    const actions=['apply','rollback','verify'].filter(key=>args[key]);assert(actions.length<=1,'Choose one action');
    const ctx=runtime(),current=readLocalDraft(); // Also verifies the explicit loopback develop target.
    if(args.rollback||args.verify){
        assert(typeof args.backup==='string','--backup=<backup.json> required');
        const backupPath=path.resolve(args.backup),backup=json(backupPath);
        assert.equal(backup.version,1);verifyInstalled(backup.plan,current);
        if(args.verify){verifyRuntime(backup.plan.snapshot);console.log(JSON.stringify({status:'VERIFIED_LOCAL',revision:current.revision,release:current.active_release,backup:backupPath}));return;}
        assert.equal(String(args['expected-revision']),current.revision,'Explicit current revision required');
        const sql=rollbackSql(backup,current);fs.writeFileSync(path.join(path.dirname(backupPath),'rollback.sql'),sql);
        const output=execute(sql);fs.writeFileSync(path.join(path.dirname(backupPath),'rollback-postgres.log'),output);
        const restored=readLocalDraft();assert.deepEqual(values(restored),values(backup.plan.before),'Rollback restored exact draft values');verifyRuntime(backup.baseline);
        backup.status='ROLLED_BACK_VERIFIED';backup.rollback={status:'ROLLED_BACK_LOCAL',revision:restored.revision,release:restored.active_release};fs.writeFileSync(backupPath,JSON.stringify(backup));console.log(JSON.stringify(backup.rollback));return;
    }
    const plan=planDraft(current,ctx,build());
    if(!args.apply){console.log(JSON.stringify(plan.report));return;}
    assert(plan.changes.length>0,'Already installed; no publication needed');
    assert.equal(String(args['expected-revision']),current.revision,'Explicit reviewed revision required');
    assert.equal(args['expected-sha256'],plan.report.change_sha256,'Explicit reviewed plan SHA256 required');
    // Production-sized art is still pending; draft preview requires an explicit flag.
    const art=json(path.join(workspace,'output/skill-vfx/arc5/manifest.json'));
    assert(art.status==='ACCEPTED'||args['allow-draft-vfx']===true,'Draft VFX requires --allow-draft-vfx for local preview only');
    const rehearsal=json(path.join(workspace,'tmp/c292-local-release-rehearsal/report.json'));
    assert.equal(rehearsal.status,'RELEASE_REHEARSAL_PASS_ROLLED_BACK');assert.equal(rehearsal.revision,current.revision);
    assert.equal(rehearsal.change_sha256,plan.report.change_sha256);assert(rehearsal.draft_inverse_verified&&rehearsal.published_release_rollback);
    const tests=json(path.join(workspace,'tmp/c292-runtime-results.json'));assert.equal(tests.status,'PASS');
    for(const name of ['core','effects','admission','natural','vfx_atlas'])assert(tests.cases.some(row=>row.name===name&&row.status==='PASS'),'Missing local preview evidence: '+name);
    const baselineProjection=ctx.ecProject(current);
    assert.equal(baselineProjection.errors.length,0,'Current local catalog must compile');
    const baseline=baselineProjection.snapshot;
    const next=clone(current);
    for(const change of plan.changes){
        const kind=change.table==='enemy_stage_entries'?'stage_entry':'skill';
        const index=next[kind].findIndex(row=>row.id===change.id);
        const row={id:change.id,data:clone(change.data),active:change.active,revision:change.expected_revision};
        if(index<0)next[kind].push(row);else next[kind][index]=row;
    }
    const candidate=ctx.ecProject(next);
    assert.equal(candidate.errors.length,0,'C292 candidate runtime snapshot must compile: '+candidate.errors.slice(0,3).join('; '));
    plan.snapshot=candidate.snapshot;
    const destination=path.join(workspace,'tmp/c292-local-install',String(Date.now()));fs.mkdirSync(destination,{recursive:true});
    const backupPath=path.join(destination,'backup.json');
    const backup={version:1,status:'PREPARED',plan,baseline};fs.writeFileSync(backupPath,JSON.stringify(backup));
    console.log('PREPARED_BACKUP '+backupPath);
    fs.writeFileSync(path.join(destination,'inverse-changes.json'),JSON.stringify(inverseChanges(plan)));
    const sql=publicationSql(plan,baseline);fs.writeFileSync(path.join(destination,'publication.sql'),sql);
    const output=execute(sql);fs.writeFileSync(path.join(destination,'postgres.log'),output);
    backup.status='COMMITTED_READBACK_PENDING';fs.writeFileSync(backupPath,JSON.stringify(backup));
    const after=readLocalDraft();verifyInstalled(plan,after);verifyRuntime(plan.snapshot);
    assert.equal(planDraft(after,ctx,build()).changes.length,0,'Installed catalog must be an idempotent no-op');
    backup.status='COMMITTED_VERIFIED';backup.after=after;fs.writeFileSync(backupPath,JSON.stringify(backup));
    fs.writeFileSync(path.join(destination,'rollback.sql'),rollbackSql(backup,after));
    const report={status:'APPLIED_LOCAL',revision_before:current.revision,revision:after.revision,release:after.active_release,
        entries:plan.report.entries,skills:plan.report.new_skills,change_sha256:plan.report.change_sha256,backup:backupPath,
        normal_preserved:true,other_arcs_preserved:true,production_published:false};
    fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
if(require.main===module){try{main();}catch(error){console.error(String(error.stderr||error.message).split('\n')[0].slice(0,500));process.exitCode=1;}}
module.exports={expectedInstalled,verifyInstalled,rollbackSql};
