'use strict';
// C306: local-only explicit boss loadouts; no growth or player mutations.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {context}=require('./plan_thien_ma_local.cjs'),{literal}=require('./enemy_catalog_db.cjs');
const authored=require('../data/c306_boss_resistance.json');
const marker='c306_boss_resistance_1',container='ttl-data-dev-postgres-1',out=path.resolve(__dirname,'../../tmp/c306-boss-resistance');
fs.mkdirSync(out,{recursive:true});
const target=JSON.parse(cp.execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert(target.State.Running&&target.NetworkSettings.Ports['5432/tcp'].some(p=>p.HostIp==='127.0.0.1'&&p.HostPort==='15433'),'Only loopback develop is permitted');
const run=sql=>cp.execFileSync('docker',['exec','-i',container,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input:sql,encoding:'utf8',maxBuffer:180*1024*1024});
const nk={sqlQuery(sql,args=[]){return JSON.parse(run("SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM ("+sql.replace(/\$(\d+)/g,(_,i)=>literal(args[Number(i)-1]))+") t;").trim());}};
const ctx=context(),before=ctx.ecRead(nk);
if(before.metadata[marker]){console.log(JSON.stringify({already_applied:true,revision:before.revision,release:before.active_release}));process.exit(0);}
const next=JSON.parse(JSON.stringify(before)),changes=[],id=authored.skill.id;
assert(!next.skill.some(r=>r.id===id),'Unexpected existing resistance skill; review its definition first');
next.skill.push({id,data:structuredClone(authored.skill),revision:'0',active:true});
changes.push({table:'enemy_skill_catalog',id,data:authored.skill,active:true,expected_revision:'0',operation:'save'});
const equipped=[],seen=new Set();
for(const row of next.stage_entry){
 if(!row.active||!row.data.boss)continue;
 const scope=authored.targets.find(t=>t.species_ids.includes(row.data.enemy_id));if(!scope)continue;
 assert(/^stage_(8|9|10)_/.test(row.data.stage_id),'Unexpected noncampaign usage');
 assert(Number(row.data.stage_id.split('_')[1])===scope.arc,'Arc/species mismatch');
 const ref={skill_id:id,level:scope.level,slot:'generic_skills'};
 for(const loadout of [row.data,...Object.values(row.data.difficulty_overrides||{})]){
  assert(Array.isArray(loadout.skills),'Explicit boss loadout required');
  assert(!loadout.skills.some(r=>r.skill_id===id),'Unexpected existing equipment');
  loadout.skills.push(ref);
 }
 seen.add(row.data.enemy_id);equipped.push({entry:row.id,species:row.data.enemy_id,level:scope.level,bonus_pct:authored.skill.levels[scope.level-1].payload.params.element_resist_bonus_pct});
 changes.push({table:'enemy_stage_entries',id:row.id,data:row.data,active:true,expected_revision:String(row.revision),operation:'save'});
}
assert.equal(seen.size,6,'All six bosses must be equipped');
assert(JSON.stringify(next.catalog)===JSON.stringify(before.catalog),'Species changed');
next.metadata[marker]={from_revision:before.revision,equipped,applied_at:new Date().toISOString()};
const projected=ctx.ecProject(next);assert.equal(projected.errors.length,0,Array.from(projected.errors).slice(0,10).join('\n'));
const original=ctx.ecProject(before);assert.equal(original.errors.length,0);
const progression=nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'")[0].value;
const stages=nk.sqlQuery("SELECT * FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order IN (8,9,10)) ORDER BY arc_id,sort_order");
const fixture={progression:{...progression,enemy_framework:projected.snapshot.framework},enemies:projected.snapshot.enemies,stages:stages.map(s=>({...s,order:s.sort_order,waves:projected.snapshot.waves.filter(w=>w.stage_id===s.id).sort((a,b)=>a.wave_index-b.wave_index)}))};
fs.writeFileSync(path.join(out,'fixture.json'),JSON.stringify(fixture));
fs.writeFileSync(path.join(out,'fixture-thien-ma.json'),JSON.stringify({...fixture,stages:fixture.stages.filter(s=>/^stage_(9|10)_/.test(s.id))}));
const report={revision:before.revision,release:before.active_release,changes:changes.length,equipped};
fs.writeFileSync(path.join(out,'plan.json'),JSON.stringify(report,null,2));
if(!process.argv.includes('--apply')){console.log(JSON.stringify({dry_run:true,...report},null,2));process.exit(0);}
const expected=(process.argv.find(a=>a.startsWith('--expected-revision='))||'').split('=')[1];assert.equal(expected,String(before.revision),'Reviewed revision required');
const backup=path.join(out,'before-'+Date.now()+'.json');fs.writeFileSync(backup,JSON.stringify({draft:before,snapshot:original.snapshot}));
run(`BEGIN; SET LOCAL lock_timeout='10s'; SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $$ BEGIN IF (SELECT revision FROM enemy_catalog_state WHERE id=1)<>${Number(expected)} OR (SELECT active_release FROM enemy_catalog_state WHERE id=1)<>${Number(before.active_release)} THEN RAISE EXCEPTION 'C306 stale resistance target'; END IF; END $$;
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb,${Number(expected)},'operator:c306-resistance');
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:c306-resistance','C306 boss resistance 25/30/40'); COMMIT;`);
const after=ctx.ecRead(nk),readback=ctx.ecProject(after);
assert(after.metadata[marker]);assert(ctx.ecCanonical(readback.snapshot)===ctx.ecCanonical(projected.snapshot),'Readback mismatch');
const result={applied:true,...report,revision_after:after.revision,release_after:after.active_release,backup,readback:'PASS'};
fs.writeFileSync(path.join(out,'applied.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
