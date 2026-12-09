/* Local read-only projection. Does not alter DB, config, release, or players. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),{stripTypeScriptTypes}=require('node:module');
const {build}=require('./thien_ma_bundle.cjs');
const container='ttl-data-dev-postgres-1';
function local(){return {sqlQuery(query){const sql=`SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${query}) t;`;return JSON.parse(execFileSync('docker',['exec','-i',container,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input:sql,encoding:'utf8',maxBuffer:100*1024*1024}));}};}
function context(){const ctx=vm.createContext({JSON,Math,Number,String,Array,Set,Date,isFinite});for(const name of ['server_admin','config_tables','seed','config_rpc','enemy_catalog_rpc'])vm.runInContext(stripTypeScriptTypes(fs.readFileSync(path.resolve(__dirname,'../nakama/data/modules',name+'.ts'),'utf8'),{mode:'transform'}),ctx,{filename:name+'.ts'});return ctx;}
function project(before,bundle,ctx){
 const next=structuredClone(before);
    // C306 is shared across chapter bundles; never overwrite an existing definition.
    const sharedId='boss_elemental_resistance',shared=bundle.draft.skill[sharedId];
    const existing=before.skill.find(row=>row.id===sharedId);
    if(shared&&existing){
        assert(existing.active&&ctx.ecCanonical(existing.data)===ctx.ecCanonical(shared),'Shared boss resistance differs; explicit migration required');
        delete bundle.draft.skill[sharedId];
    }

 for(const [kind,rows]of Object.entries(bundle.draft))for(const [id,data]of Object.entries(rows)){assert(!next[kind].some(x=>x.id===id),'Already installed: '+id);next[kind].push({id,data,active:true,revision:'0'});}
 Object.assign(next.metadata.asset_sources,bundle.asset_sources);
 for(const stage of bundle.stages){assert(!next.metadata.stages.some(x=>x.id===stage.id));next.metadata.stages.push({id:stage.id,arc_id:stage.arc_id,stage_rules:stage.stage_rules});for(const wave of stage.waves)next.metadata.waves.push({stage_id:stage.id,wave_index:wave.wave_index-1,wave_id:wave.wave_id,display_name:wave.display_name,entries:[]});}
 const projected=ctx.ecProject(next);assert.equal(projected.errors.length,0,projected.errors.slice(0,20).join('\n'));
 return {next,projected};
}
function main(){
 const nk=local(),ctx=context(),before=ctx.ecRead(nk),bundle=build();
 assert.equal(nk.sqlQuery("SELECT count(*)::int n FROM game_arcs WHERE id IN ('arc_thien_ma_xam_lan','arc_thien_ma_do_bo')")[0].n,0,'Already installed');
 const {next,projected}=project(before,bundle,ctx);
 const out=path.resolve(__dirname,'../../tmp/c296-local-plan');fs.mkdirSync(out,{recursive:true});
 const report={revision:before.revision,active_release:before.active_release,arcs:2,stages:20,waves:400,skills:Object.keys(bundle.draft.skill).length,species:12,stage_levels:60,entries:Object.keys(bundle.draft.stage_entry).length};
 fs.writeFileSync(path.join(out,'plan.json'),JSON.stringify({report,bundle,before,metadata:next.metadata,snapshot:projected.snapshot}));
 const progression=nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'")[0].value;
 progression.enemy_framework=projected.snapshot.framework;
 const authored=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/c301_thien_ma_authoring.json'),'utf8'));
 fs.writeFileSync(path.join(out,'fixture.json'),JSON.stringify({progression,enemies:projected.snapshot.enemies,arcs:bundle.arcs,stages:authored.stages,waves:projected.snapshot.waves,stage_levels:bundle.stage_levels}));
 console.log(JSON.stringify(report));
}
if(require.main===module)main();
module.exports={project,context,local};
