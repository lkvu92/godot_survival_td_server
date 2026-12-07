'use strict';
// C293 rollback-only publication rehearsal with the reviewed schema-6 gate.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),cp=require('node:child_process');
const {readLocalDraft}=require('./plan_arc1_modes_local.cjs');
const {planDraft}=require('./plan_arc6_modes_local.cjs');
const {runtime}=require('./enemy_catalog_db.cjs');
const {build}=require('./arc6_mode_skills.cjs');
const {rehearsalSql}=require('./rehearse_arc1_modes_local.cjs');
const workspace=path.resolve(__dirname,'../..'),modules=path.join(__dirname,'../nakama/data/modules/build');
function testProjectionRuntime(){
    const context=vm.createContext({JSON,Math,Number,String,Array,Set,Date,isFinite});
    for(const name of ['server_admin','config_tables','seed','config_rpc','enemy_catalog_rpc']){
        let code=fs.readFileSync(path.join(modules,name+'.js'),'utf8');
        if(name==='seed')assert(code.includes('const ARC6_MODE_RUNTIME_READY = true;'),'Compiled C293 gate must be open');
        vm.runInContext(code,context,{filename:name+'.js'});
    }
    return context;
}
function main(){
    assert.equal(process.argv.length,2,'Rollback-only rehearsal accepts no apply mode');
    const before=readLocalDraft(),closed=runtime(),plan=planDraft(before,closed,build());
    assert.equal(plan.changes.length,2684);
    const next=structuredClone(before);
    for(const change of plan.changes){
        const kind=change.table==='enemy_stage_entries'?'stage_entry':'skill';
        const index=next[kind].findIndex(row=>row.id===change.id);
        const row={id:change.id,data:change.data,active:change.active,revision:change.expected_revision};
        if(index<0)next[kind].push(row);else next[kind][index]=row;
    }
    const openProjection=closed.ecProject(next);
    assert.equal(openProjection.errors.length,0,'Reviewed admission must accept C293');
    const candidate=testProjectionRuntime().ecProject(next);
    assert.equal(candidate.errors.length,0,candidate.errors.slice(0,10).join('\n'));
    plan.snapshot=candidate.snapshot;
    const baseline=closed.ecProject(before).snapshot;
    const sql=rehearsalSql(plan,baseline,false),folder=path.join(workspace,'tmp/c293-local-release-rehearsal');
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'rehearsal.sql'),sql);
    const output=cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
        'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        {input:'\\set VERBOSITY terse\n'+sql,encoding:'utf8',maxBuffer:120*1024*1024,stdio:['pipe','pipe','pipe']});
    fs.writeFileSync(path.join(folder,'postgres.log'),output);
    assert.deepEqual(readLocalDraft(),before,'Publication rehearsal must roll back every draft and release change');
    const report={status:'RELEASE_REHEARSAL_PASS_ROLLED_BACK',revision:before.revision,active_release:before.active_release,
        change_sha256:plan.report.change_sha256,changes:plan.changes.length,stale_cas_rejected:true,
        projected_snapshot_valid_with_test_gate:true,compiled_gate_open:true,publication_readback:true,
        published_release_rollback:true,draft_inverse_verified:true,outer_transaction_rolled_back:true,
        production_published:false};
    fs.writeFileSync(path.join(folder,'report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
}
if(require.main===module)main();
module.exports={testProjectionRuntime};
