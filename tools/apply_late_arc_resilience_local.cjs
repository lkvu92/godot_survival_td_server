'use strict';
// C306: local develop only; target-derived CAS update, backup and readback.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {context}=require('./plan_thien_ma_local.cjs'),{literal}=require('./enemy_catalog_db.cjs');
const {targets,scale}=require('./late_arc_resilience.cjs');
const container='ttl-data-dev-postgres-1',marker='c306_late_arc_resilience_1';
const out=path.resolve(__dirname,'../../tmp/c306-resilience');fs.mkdirSync(out,{recursive:true});
const inspect=JSON.parse(cp.execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert(inspect.State.Running&&inspect.NetworkSettings.Ports['5432/tcp'].some(p=>p.HostIp==='127.0.0.1'&&p.HostPort==='15433'),'Only loopback develop DB permitted');
const run=sql=>cp.execFileSync('docker',['exec','-i',container,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input:sql,encoding:'utf8',maxBuffer:180*1024*1024});
const nk={sqlQuery(sql,args=[]){return JSON.parse(run("SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM ("+sql.replace(/\$(\d+)/g,(_,i)=>literal(args[Number(i)-1]))+") t;").trim());}};
const ctx=context(),before=ctx.ecRead(nk);
if(before.metadata[marker]){console.log(JSON.stringify({already_applied:true,revision:before.revision,release:before.active_release}));process.exit(0);}
const next=JSON.parse(JSON.stringify(before)),changes=[],stats=[];
for(const t of targets()){
 const row=next.catalog.find(r=>r.active&&r.id===t.id);assert(row,'Missing species '+t.id);
 const old=structuredClone(row.data);row.data=scale(row.data,t.arc);
 changes.push({table:'enemy_catalog',id:t.id,data:row.data,active:true,expected_revision:String(row.revision),operation:'save'});
 stats.push({id:t.id,arc:t.arc,before:old.growth_per_level,after:row.data.growth_per_level});
}
for(const id of new Set(targets().map(t=>t.skill))){
 const t=targets().find(t=>t.skill===id),row=next.skill.find(r=>r.active&&r.id===id);assert(row,'Missing equipped skill '+id);
 for(const level of row.data.levels){
  const arc=id.startsWith('thien_ma_')?(level.level>=4?10:9):8;
  level.payload.params.resilience=targets().find(x=>x.skill===id&&x.arc===arc).behavior;
 }
 changes.push({table:'enemy_skill_catalog',id,data:row.data,active:true,expected_revision:String(row.revision),operation:'save'});
}
next.metadata[marker]={from_revision:before.revision,stats,applied_at:new Date().toISOString()};
const projected=ctx.ecProject(next);assert.deepEqual(Array.from(projected.errors),[]);
const oldProjection=ctx.ecProject(before);assert.deepEqual(Array.from(oldProjection.errors),[]);
// No entry, reward, presentation or unrelated skill/species changes.
assert(JSON.stringify(next.stage_entry)===JSON.stringify(before.stage_entry),"Stage entries changed unexpectedly");
const report={dry_run:!process.argv.includes('--apply'),revision:before.revision,release:before.active_release,changes:changes.length,stats};
fs.writeFileSync(path.join(out,'plan.json'),JSON.stringify({report,changes},null,2)+'\n');
const progression=nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'")[0].value;
const stages=nk.sqlQuery("SELECT * FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order IN (8,9,10)) ORDER BY arc_id,sort_order");
for(const [name,snapshot] of [['fixture',projected.snapshot],['fixture-before',oldProjection.snapshot]]){
 const fixture={progression:{...progression,enemy_framework:snapshot.framework},enemies:snapshot.enemies,stages:stages.map(stage=>({...stage,order:stage.sort_order,waves:snapshot.waves.filter(w=>w.stage_id===stage.id).sort((a,b)=>a.wave_index-b.wave_index)}))};
 fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(fixture)+'\n');
}
if(!process.argv.includes('--apply')){console.log(JSON.stringify(report,null,2));process.exit(0);}
const expected=(process.argv.find(x=>x.startsWith('--expected-revision='))||'').split('=')[1];
assert.equal(expected,String(before.revision),'Require reviewed revision');
const backup=path.join(out,'before-'+Date.now()+'.json');
fs.writeFileSync(backup,JSON.stringify({draft:before,snapshot:oldProjection.snapshot},null,2));
run(`BEGIN; SET LOCAL lock_timeout='10s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $$ BEGIN IF (SELECT revision FROM enemy_catalog_state WHERE id=1)<>${Number(expected)} OR (SELECT active_release FROM enemy_catalog_state WHERE id=1)<>${Number(before.active_release)} THEN RAISE EXCEPTION 'C306 stale target'; END IF; END $$;
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb,${Number(expected)}::bigint,'operator:c306');
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:c306','C306 Arc8-10 survival and growth'); COMMIT;`);
const after=ctx.ecRead(nk),readback=ctx.ecProject(after);
assert(after.metadata[marker]);assert.equal(ctx.ecCanonical(readback.snapshot),ctx.ecCanonical(projected.snapshot),'Readback mismatch');
fs.writeFileSync(path.join(out,'applied.json'),JSON.stringify({...report,dry_run:false,revision_after:after.revision,release_after:after.active_release,backup,readback:'PASS'},null,2));
console.log(JSON.stringify({applied:true,changes:changes.length,revision:after.revision,release:after.active_release,backup,readback:'PASS'}));
