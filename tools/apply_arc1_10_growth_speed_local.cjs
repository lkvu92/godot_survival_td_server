// Guarded local Develop catalog update: HP growth +30%, ATK/DEF growth +15%, boss speed +15% for Arc 1-10.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const actor = 'operator:c239-arc1-10-growth-and-boss-speed';
const marker = 'c239_arc1_10_growth_boss_speed_20261208';
const apply = process.argv.includes('--apply');
const expected = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const docker = sql => cp.execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024 });
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const ctx = runtime();
const nk = { run: docker, sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); } };
const draft = ctx.ecRead(nk);
assert(!draft.metadata[marker], 'Growth increase already applied');
const before = ctx.ecProject(draft);
assert.deepEqual(Array.from(before.errors), []);
const next = JSON.parse(JSON.stringify(draft));
const authored = new Map();
const sources = [
  JSON.parse(fs.readFileSync(path.join(__dirname, '../data/progression.json'), 'utf8')).enemy_framework.species,
  JSON.parse(fs.readFileSync(path.join(__dirname, '../data/c287_ma_uyen_authoring.json'), 'utf8')).species,
  JSON.parse(fs.readFileSync(path.join(__dirname, '../data/c301_thien_ma_authoring.json'), 'utf8')).species,
];
for (const source of sources) for (const [id, species] of Object.entries(source)) {
  assert(!authored.has(id), `Duplicate species ${id}`);
  authored.set(id, species);
}
assert.equal(authored.size, 69);
const changes = [];
for (const row of next.catalog) {
  if (!row.active || !authored.has(row.id)) continue;
  const target = authored.get(row.id);
  for (const [stat, factor] of [['hp', 1.30], ['atk', 1.15], ['def', 1.15]]) {
    const oldValue = row.data.growth_per_level?.[stat];
    assert(Number.isFinite(oldValue) && oldValue >= 0, `${row.id}.${stat}: invalid live growth`);
    assert(Math.abs(Number((oldValue * factor).toFixed(6)) - target.growth_per_level[stat]) < 0.000001, `${row.id}.${stat}: authored/live drift`);
    row.data.growth_per_level[stat] = target.growth_per_level[stat];
  }
  if (row.data.kind === 'boss' || row.data.role === 'boss') {
    const oldSpeed = row.data.base_attributes?.move_speed;
    assert(Number.isFinite(oldSpeed) && oldSpeed > 0, `${row.id}: invalid live boss speed`);
    assert(Math.abs(Number((oldSpeed * 1.15).toFixed(6)) - target.base_attributes.move_speed) < 0.000001, `${row.id}: authored/live boss speed drift`);
    row.data.base_attributes.move_speed = target.base_attributes.move_speed;
  }
  changes.push({ table: 'enemy_catalog', id: row.id, data: row.data, active: row.active, expected_revision: row.revision, operation: 'save' });
}
assert.equal(changes.length, authored.size, 'Missing or inactive Arc 1-10 species in Develop catalog');
const projection = ctx.ecProject(next);
assert.deepEqual(Array.from(projection.errors), []);
const report = { revision_before: draft.revision, active_release_before: draft.active_release, species: changes.length, validation_errors: projection.errors.length, dry_run: !apply };
if (!apply) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
assert.equal(expected, String(draft.revision), 'Expected revision must match reviewed draft');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-arc1-10-growth-speed-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify({ draft, snapshot: before.snapshot }, null, 2));
next.metadata[marker] = { factors: { hp: 1.30, atk: 1.15, def: 1.15, boss_move_speed: 1.15 }, species: changes.length, from_revision: draft.revision, timestamp: new Date().toISOString() };
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${Number(expected)}::bigint, ${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projection.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'Arc 1-10 HP/ATK/DEF growth +30%/+15%/+15% and boss move speed +15%');
COMMIT;`;
docker(sql);
const after = ctx.ecRead(nk);
const afterProjection = ctx.ecProject(after);
assert(after.metadata[marker], 'Missing idempotency marker');
assert.equal(ctx.ecCanonical(afterProjection.snapshot), ctx.ecCanonical(projection.snapshot), 'Published snapshot differs from validated projection');
console.log(JSON.stringify({ ...report, dry_run: false, revision_after: after.revision, active_release_after: after.active_release, backup, readback: 'PASS' }, null, 2));
