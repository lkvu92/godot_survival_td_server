/* Explicit local-only CAS transaction. Default rehearses and ROLLBACKs. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{literal}=require('./enemy_catalog_db.cjs');
const container='ttl-data-dev-postgres-1',out=path.resolve(__dirname,'../../tmp/c296-local-plan');
const {report,bundle,before,metadata,snapshot}=JSON.parse(fs.readFileSync(path.join(out,'plan.json'),'utf8'));
const apply=process.argv.includes('--apply');
if(apply)assert(process.argv.includes('--expected-revision='+report.revision),'Require reviewed target revision');
const target=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert(target.State.Running&&target.NetworkSettings.Ports['5432/tcp'].some(p=>p.HostIp==='127.0.0.1'&&p.HostPort==='15433'),'Only loopback develop DB is permitted');
const run=input=>execFileSync('docker',['exec','-i',container,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input,encoding:'utf8',maxBuffer:100*1024*1024});
const json=x=>literal(JSON.stringify(x))+'::jsonb';
const insert=(table,columns,rows)=>`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table},${json(rows)});`;
const tableNames={catalog:'enemy_catalog',visual_set:'enemy_visual_sets',visual_asset:'enemy_visual_assets',skill:'enemy_skill_catalog',stage_entry:'enemy_stage_entries'};
const changes=Object.entries(bundle.draft).flatMap(([kind,rows])=>Object.entries(rows).map(([id,data])=>({table:tableNames[kind],id,data,active:true,expected_revision:'0',operation:'save'})));
const arcIds=bundle.arcs.map(x=>literal(x.id)).join(','),stageIds=bundle.stages.map(x=>literal(x.id)).join(',');
assert(bundle.arcs.length===2&&bundle.stages.length===20&&bundle.stage_levels.length===60);
assert(bundle.stages.every(s=>/^stage_(9|10)_\d\d$/.test(s.id)));
const queries={framework:"SELECT (value->'enemy_framework')-'catalog_version' data FROM game_config WHERE key='progression'",enemies:'SELECT id,catalog_projection FROM game_enemies',waves:`SELECT stage_id,wave_index,entries FROM game_stage_waves WHERE stage_id NOT IN (${stageIds})`};
const byOrder=x=>({...x,sort_order:x.order});
const sql=[`BEGIN; SET LOCAL lock_timeout='8s';
LOCK TABLE game_arcs,game_stages,game_stage_levels,game_stage_waves,game_enemies,game_config IN SHARE ROW EXCLUSIVE MODE;
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $$ BEGIN IF (SELECT revision FROM enemy_catalog_state WHERE id=1)<>${Number(report.revision)}
OR (SELECT active_release FROM enemy_catalog_state WHERE id=1)<>${Number(report.active_release)}
OR EXISTS(SELECT 1 FROM game_arcs WHERE id IN (${arcIds})) THEN RAISE EXCEPTION 'C301 stale target/already installed'; END IF; END $$;`,
...Object.entries(queries).map(([key,query])=>`CREATE TEMP TABLE c296_before_${key} ON COMMIT DROP AS ${query};`),
insert('game_arcs','id,display_name,description,level_min,level_max,element,sort_order,enabled_if,stage_ids,boss_skill_ids,enemy_visual_scale_multiplier',bundle.arcs.map(byOrder)),
insert('game_stages','id,arc_id,level,display_name,description,sort_order,exp_weight,is_boss,background,stage_rules',bundle.stages.map(byOrder)),
insert('game_stage_levels','id,stage_id,level_id,display_name,description,sort_order,recommended_power,exp_multiplier,stamina_cost,gold_reward,enemy_modifiers,loot_table,boss_loot_table,unlock_condition,stage_rules,ui',bundle.stage_levels.map(byOrder)),
insert('game_stage_waves','stage_id,wave_index,wave_id,display_name,entries',bundle.stages.flatMap(s=>s.waves.map(({id,...w})=>({...w,stage_id:s.id,wave_index:w.wave_index-1})))),
`SELECT enemy_catalog_batch(${json(changes)},${Number(report.revision)},'operator:local-c296');`,
`UPDATE enemy_catalog_state SET metadata=${json(metadata)} WHERE id=1;`,
`SELECT enemy_catalog_publish(${json(snapshot)},(SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:local-c296','C301 Thien Ma Arc9/10');`,
`DO $$ BEGIN
IF (SELECT count(*) FROM game_stages WHERE arc_id IN (${arcIds}))<>20
OR (SELECT count(*) FROM game_stage_levels WHERE stage_id IN (${stageIds}))<>60
OR (SELECT count(*) FROM game_stage_waves WHERE stage_id IN (${stageIds}) AND jsonb_array_length(entries)>0)<>400
OR (SELECT count(*) FROM enemy_skill_catalog WHERE id LIKE 'thien_ma_%' AND active)<>30 THEN RAISE EXCEPTION 'C301 readback mismatch'; END IF;
IF EXISTS(SELECT * FROM c296_before_waves EXCEPT ${queries.waves}) OR EXISTS(SELECT * FROM c296_before_enemies EXCEPT ${queries.enemies}) THEN RAISE EXCEPTION 'C301 changes unrelated live actors/waves'; END IF;
IF (SELECT data FROM c296_before_framework) IS DISTINCT FROM (SELECT ((value->'enemy_framework')-'catalog_version')||jsonb_build_object(
'species',(value->'enemy_framework'->'species')-ARRAY[${Object.keys(bundle.draft.catalog).map(literal).join(',')}],
'skill_atlas',(value->'enemy_framework'->'skill_atlas')-ARRAY[${Object.keys(bundle.draft.skill).map(literal).join(',')}],
'enemy_skill_bindings',(value->'enemy_framework'->'enemy_skill_bindings')-ARRAY[${Object.keys(bundle.draft.visual_set).map(literal).join(',')}]) FROM game_config WHERE key='progression') THEN RAISE EXCEPTION 'C301 changes unrelated framework'; END IF;
END $$;`,apply?'COMMIT;':'ROLLBACK;'].join('\n');
fs.writeFileSync(path.join(out,apply?'apply.sql':'rehearsal.sql'),sql);
const log=run(sql);fs.writeFileSync(path.join(out,apply?'apply.log':'rehearsal.log'),log);
console.log(JSON.stringify({applied:apply,revision:report.revision,arcs:2,stages:20,modes:60,waves:400,preserved_unrelated:true}));
