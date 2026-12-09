// Read-only Develop fixture for Godot campaign recommendation measurements.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const {runtime, literal} = require('./enemy_catalog_db.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'temp', 'campaign-recommendation-fixture'));
const ordersArg=process.argv.find(x=>x.startsWith('--arc-orders='));
const orders=ordersArg?ordersArg.slice(13).split(',').map(Number):[1,2,3,4,5,6,7,8];
assert(orders.length>0&&new Set(orders).size===orders.length&&orders.every(n=>Number.isInteger(n)&&n>=1&&n<=10),'Invalid arc orders');
const orderSql=orders.join(',');
const docker = sql => cp.execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], {
  input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024
});
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const nk = {sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); }};
const ctx = runtime();
const draft = ctx.ecRead(nk);
const projected = ctx.ecProject(draft);
assert.deepEqual(Array.from(projected.errors), [], 'Published enemy catalog must validate');
const snapshot = projected.snapshot;
const arcs = query(`SELECT * FROM game_arcs WHERE sort_order IN (${orderSql}) ORDER BY sort_order`);
const stages = query(`SELECT * FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order IN (${orderSql})) ORDER BY arc_id, sort_order`);
const levels = query(`SELECT * FROM game_stage_levels WHERE stage_id IN (SELECT id FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order IN (${orderSql}))) ORDER BY stage_id, sort_order`);
assert.equal(arcs.length, orders.length, 'Expected every selected campaign arc');
assert.equal(stages.length, orders.length*10, 'Expected ten stages per arc');
assert.equal(levels.length, stages.length*3, 'Expected three difficulties for every stage');
const wavesByStage = new Map();
for (const wave of snapshot.waves) {
  const rows = wavesByStage.get(wave.stage_id) || [];
  rows.push(wave);
  wavesByStage.set(wave.stage_id, rows);
}
for (const stage of stages) {
  assert.equal(Number(stage.stage_rules?.enemy_framework_version), 2, `${stage.id} must use framework v2`);
  stage.order = stage.sort_order;
  stage.waves = (wavesByStage.get(stage.id) || []).sort((a, b) => a.wave_index - b.wave_index);
  assert(stage.waves.length >= 15 && stage.waves.length <= 20, `${stage.id} has an unexpected wave count`);
}
for (const arc of arcs) arc.order = arc.sort_order;
for (const row of levels) row.order = row.sort_order;
const liveProgression = docker("SELECT value FROM game_config WHERE key='progression';").trim();
assert(liveProgression, 'Missing live progression config');
const progression = JSON.parse(liveProgression);
progression.enemy_framework = snapshot.framework;
const files = {arcs, stages, stage_levels: levels, enemies: snapshot.enemies, progression};
for (const name of ['heroes', 'skills', 'effects', 'cards', 'items']) {
  files[name] = query(`SELECT * FROM game_${name} ORDER BY id`);
  assert(files[name].length > 0, `Missing live ${name}`);
}
for (const name of ['enemy_skills', 'boss_skills', 'campaign_wave_pressure']) {
  files[name] = JSON.parse(fs.readFileSync(path.join(root, 'data', `${name}.json`), 'utf8'));
}
fs.mkdirSync(output, {recursive: true});
for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(output, `${name}.json`), JSON.stringify(data));
const digest = crypto.createHash('sha256').update(JSON.stringify({revision: draft.revision, active_release: draft.active_release, files})).digest('hex');
const manifest = {version: 1, source: 'develop-postgres-published-enemy-catalog', revision: draft.revision, active_release: draft.active_release, arcs: arcs.length, stages: stages.length, difficulties: levels.length, waves: stages.reduce((sum, stage) => sum + stage.waves.length, 0), digest};
fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({output, ...manifest}));
