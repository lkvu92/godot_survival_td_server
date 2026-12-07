// Guarded local Develop update for C287 1.1.1. Never scales an Arc 8 species twice.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const actor = 'operator:c287-ma-uyen-growth-scale';
const marker = 'c287_growth_scale_1_1_1';
const apply = process.argv.includes('--apply');
const expected = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const run = sql => cp.execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024 });
const query = sql => JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const ctx = runtime();
const nk = { run, sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); } };
const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/c287_ma_uyen_authoring.json'), 'utf8'));
const draft = ctx.ecRead(nk);
assert(!draft.metadata[marker], 'C287 1.1.1 already applied');
const before = ctx.ecProject(draft);
assert.deepEqual(Array.from(before.errors), []);
const next = JSON.parse(JSON.stringify(draft));
const changes = [];
const ids = Object.keys(source.species);
assert.equal(ids.length, 7);
for (const id of ids) {
  const row = next.catalog.find(item => item.id === id && item.active);
  assert(row, `Missing active Arc 8 species ${id}`);
  for (const [stat, factor] of [['hp', 1.20], ['atk', 1.10], ['def', 1.10]]) {
    const oldValue = row.data.growth_per_level?.[stat];
    assert(Number.isFinite(oldValue) && oldValue >= 0, `${id}.${stat}: invalid current growth`);
    const target = Number((oldValue * factor).toFixed(6));
    assert.equal(target, source.species[id].growth_per_level[stat], `${id}.${stat}: authoring/catalog drift`);
    row.data.growth_per_level[stat] = target;
  }
  changes.push({ table: 'enemy_catalog', id, data: row.data, active: true, expected_revision: row.revision, operation: 'save' });
}
const visual = next.visual_set.find(item => item.id === 'ma_linh_ha' && item.active);
assert(visual, 'Missing active Ma Linh Hạ visual set');
assert.equal(Number(visual.data.visual_scale), 0.26, 'Ma Linh Hạ scale changed since planning');
visual.data.visual_scale = 0.221;
changes.push({ table: 'enemy_visual_sets', id: visual.id, data: visual.data, active: true, expected_revision: visual.revision, operation: 'save' });
const projected = ctx.ecProject(next);
assert.deepEqual(Array.from(projected.errors), []);
const report = { revision_before: draft.revision, active_release_before: draft.active_release, species: ids.length, visual_sets: 1, validation_errors: projected.errors.length, dry_run: !apply };
if (!apply) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
assert.equal(expected, String(draft.revision), 'Expected revision must match reviewed draft');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-c287-growth-scale-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify({ draft, snapshot: before.snapshot }, null, 2));
next.metadata[marker] = { hp_growth_factor: 1.2, atk_def_growth_factor: 1.1, ma_linh_ha_scale_factor: 0.85, from_revision: draft.revision, timestamp: new Date().toISOString() };
run(`BEGIN;
SET LOCAL lock_timeout='10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb,${Number(expected)}::bigint,${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'C287 1.1.1 Arc 8 growth and Ma Linh Ha scale');
COMMIT;`);
const after = ctx.ecRead(nk);
const afterProjected = ctx.ecProject(after);
assert(after.metadata[marker]);
assert.equal(ctx.ecCanonical(afterProjected.snapshot), ctx.ecCanonical(projected.snapshot), 'Published snapshot differs from planned projection');
console.log(JSON.stringify({ ...report, dry_run: false, revision_after: after.revision, active_release_after: after.active_release, backup, readback: 'PASS' }, null, 2));
