const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const out = path.resolve(__dirname, '../../tmp/c287-local-plan');
const { report, bundle, before, metadata, snapshot } = JSON.parse(fs.readFileSync(path.join(out, 'plan.json'), 'utf8'));
const args = process.argv.slice(2);
const apply = args.includes('--apply');
if (apply) assert(args.includes('--expected-revision=' + report.revision), 'Specify the validated draft revision');
const docker = input => execFileSync('docker', ['exec', '-i', container, 'sh', '-c',
    'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
{ input, encoding: 'utf8', maxBuffer: 80 * 1024 * 1024 });
const target = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
assert(target.State.Running);
assert(target.NetworkSettings.Ports['5432/tcp'].some(port => port.HostIp === '127.0.0.1' && port.HostPort === '15433'));
const json = value => literal(JSON.stringify(value)) + '::jsonb';
const insert = (table, columns, rows) => `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, ${json(rows)});`;
const byOrder = row => ({ ...row, sort_order: row.order });
const actor = 'operator:local-c287-ma-uyen';
const tables = { catalog: 'enemy_catalog', visual_set: 'enemy_visual_sets', visual_asset: 'enemy_visual_assets',
    skill: 'enemy_skill_catalog', stage_entry: 'enemy_stage_entries' };
const changes = Object.entries(bundle.draft).flatMap(([kind, entries]) => Object.entries(entries).map(([id, data]) =>
    ({ table: tables[kind], id, data, active: true, expected_revision: '0', operation: 'save' })));
const ids = bundle.stages.map(stage => stage.id);
const existing = {
    framework: "SELECT (value->'enemy_framework') - 'catalog_version' AS data FROM game_config WHERE key='progression'",
    enemies: 'SELECT id, catalog_projection FROM game_enemies ORDER BY id',
    waves: "SELECT stage_id,wave_index,entries FROM game_stage_waves WHERE stage_id NOT LIKE 'stage_8_%' ORDER BY stage_id,wave_index",
};
const scopedSnapshot = structuredClone(snapshot);
// Existing live enemies/waves are protected against incidental publication of unrelated draft edits.
const prefix = `BEGIN;
SET LOCAL lock_timeout='8s';
LOCK TABLE game_arcs,game_stages,game_stage_levels,game_stage_waves,game_enemies,game_config IN SHARE ROW EXCLUSIVE MODE;
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $$ BEGIN
IF (SELECT revision FROM enemy_catalog_state WHERE id=1) <> ${Number(report.revision)}
OR (SELECT active_release FROM enemy_catalog_state WHERE id=1) <> ${Number(report.active_release)}
OR EXISTS (SELECT 1 FROM game_arcs WHERE id='arc_ma_uyen')
THEN RAISE EXCEPTION 'C287 stale revision or Arc 8 is installed'; END IF;
END $$;`;
const sql = [prefix,
    ...Object.entries(existing).map(([key, query]) => `CREATE TEMP TABLE c287_before_${key} ON COMMIT DROP AS ${query};`),
    insert('game_arcs', 'id,display_name,description,level_min,level_max,element,sort_order,enabled_if,stage_ids,boss_skill_ids,enemy_visual_scale_multiplier', bundle.arcs.map(byOrder)),
    insert('game_stages', 'id,arc_id,level,display_name,description,sort_order,exp_weight,is_boss,background,stage_rules', bundle.stages.map(byOrder)),
    insert('game_stage_levels', 'id,stage_id,level_id,display_name,description,sort_order,recommended_power,exp_multiplier,stamina_cost,gold_reward,enemy_modifiers,loot_table,boss_loot_table,unlock_condition,stage_rules,ui', bundle.stage_levels.map(byOrder)),
    insert('game_stage_waves', 'stage_id,wave_index,wave_id,display_name,entries', bundle.stages.flatMap(stage =>
        stage.waves.map(({ id, ...wave }) => ({ ...wave, stage_id: stage.id, wave_index: wave.wave_index - 1 })))),
    `SELECT enemy_catalog_batch(${json(changes)},${Number(report.revision)},${literal(actor)});`,
    `UPDATE enemy_catalog_state SET metadata=${json(metadata)} WHERE id=1;`,
    `SELECT enemy_catalog_publish(${json(scopedSnapshot)},(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'C287 Ma Uyen Arc 8');`,
    `DO $$ BEGIN
    IF (SELECT count(*) FROM game_stages WHERE arc_id='arc_ma_uyen') <> 10
       OR (SELECT count(*) FROM game_stage_levels WHERE stage_id IN (SELECT id FROM game_stages WHERE arc_id='arc_ma_uyen')) <> 30
       OR (SELECT count(*) FROM game_stage_waves WHERE stage_id IN (SELECT id FROM game_stages WHERE arc_id='arc_ma_uyen') AND jsonb_array_length(entries)>0) <> 200
       OR (SELECT count(*) FROM enemy_skill_catalog WHERE id LIKE 'arc8_%' AND active) <> 27
    THEN RAISE EXCEPTION 'C287 readback mismatch'; END IF;
    IF EXISTS (SELECT * FROM c287_before_waves EXCEPT ${existing.waves.replace(' ORDER BY stage_id,wave_index', '')})
    THEN RAISE EXCEPTION 'C287 publication would change unrelated waves'; END IF;
    IF EXISTS (SELECT * FROM c287_before_enemies EXCEPT SELECT id,catalog_projection FROM game_enemies)
    THEN RAISE EXCEPTION 'C287 publication would change unrelated enemy presentation'; END IF;
    IF (SELECT data FROM c287_before_framework) IS DISTINCT FROM (
       SELECT ((value->'enemy_framework') - 'catalog_version')
           || jsonb_build_object(
             'species',(value->'enemy_framework'->'species') - ARRAY[${Object.keys(bundle.draft.catalog).map(literal).join(',')}],
             'skill_atlas',(value->'enemy_framework'->'skill_atlas') - ARRAY[${Object.keys(bundle.draft.skill).map(literal).join(',')}],
             'enemy_skill_bindings',(value->'enemy_framework'->'enemy_skill_bindings') - ARRAY[${Object.keys(bundle.draft.visual_set).map(literal).join(',')}]
           ) FROM game_config WHERE key='progression')
    THEN RAISE EXCEPTION 'C287 publication would change unrelated skill or species data'; END IF;
    END $$;`,
    apply ? 'COMMIT;' : 'ROLLBACK;',
].join('\n');
assert(ids.every(id => /^stage_8_\d\d$/.test(id)) && before.revision === report.revision);
const log = docker(sql);
fs.writeFileSync(path.join(out, apply ? 'apply.log' : 'rehearsal.log'), log, 'utf8');
console.log(log.trim());
console.log(apply ? 'Ma Uyen committed to local develop.' : 'Transaction rehearsed and rolled back.');
