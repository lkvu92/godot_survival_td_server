// Guarded local Develop publication: halve the four Arc 2 creep visual sets.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const ids = new Set(['snow_skeleton', 'frost_wolf', 'snow_mage', 'horn_cactus']);
const marker = 'c259_arc2_creep_half_visual_scale_20261208';
const actor = 'operator:c259-arc2-creep-half-scale';
const expected = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const apply = process.argv.includes('--apply');
const docker = sql => cp.execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'psql', '-U', 'nakama', '-d', 'nakama', '-XAtq', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024 });
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const nk = { run: docker, sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); } };
const ctx = runtime();
const draft = ctx.ecRead(nk);
assert(!draft.metadata[marker], 'Arc 2 creep scale already applied');
const before = ctx.ecProject(draft);
assert.deepEqual(Array.from(before.errors), []);
const next = JSON.parse(JSON.stringify(draft));
const changes = [];
for (const row of next.visual_set) {
  if (!row.active || !ids.has(row.id)) continue;
  assert.equal(row.data.visual_scale, 0.4095, `${row.id}: unexpected current scale`);
  row.data.visual_scale = 0.20475;
  changes.push({ table: 'enemy_visual_sets', id: row.id, data: row.data, active: true, expected_revision: row.revision, operation: 'save' });
}
assert.equal(changes.length, ids.size, 'Missing or inactive Arc 2 visual set');
const projected = ctx.ecProject(next);
assert.deepEqual(Array.from(projected.errors), []);
for (const enemy of projected.snapshot.enemies.filter(row => ids.has(row.id))) assert.equal(enemy.visual_scale, 0.20475);
const report = { revision_before: draft.revision, active_release_before: draft.active_release, visual_sets: changes.length, dry_run: !apply };
if (!apply) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
assert.equal(expected, String(draft.revision), 'Expected revision must match reviewed draft');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-arc2-creep-scale-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify({ draft, snapshot: before.snapshot }, null, 2));
next.metadata[marker] = { factor: 0.5, ids: [...ids], from_revision: draft.revision, timestamp: new Date().toISOString() };
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${literal(expected)}::bigint, ${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'Arc 2 creep visual sets at 50% size');
COMMIT;`;
docker(sql);
const after = ctx.ecRead(nk);
assert(after.metadata[marker], 'Missing idempotency marker');
assert.equal(ctx.ecCanonical(ctx.ecProject(after).snapshot), ctx.ecCanonical(projected.snapshot), 'Published projection differs');
console.log(JSON.stringify({ ...report, dry_run: false, revision_after: after.revision, active_release_after: after.active_release, backup, readback: 'PASS' }, null, 2));
