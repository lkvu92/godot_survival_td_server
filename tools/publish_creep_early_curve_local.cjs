// Publish only the C239 v1.8.3 early creep curve to the managed Develop catalog.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const actor = 'operator:c239-early-creep-curve';
const apply = process.argv.includes('--apply');
const expected = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const docker = sql => cp.execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], {
  input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024,
});
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const nk = { sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); } };
const ctx = runtime();
const before = ctx.ecRead(nk);
const target = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/progression.json'), 'utf8')).enemy_framework.creep_early_level_scale;
assert.deepEqual(target, { factor: 0.85, full_through_level: 30, restore_at_level: 40 });
assert.equal(before.metadata.framework.creep_early_level_scale, undefined, 'Curve already exists; inspect before publishing again');
const baseline = ctx.ecProject(before);
assert.deepEqual(Array.from(baseline.errors), [], 'Current catalog projection is invalid');
const next = structuredClone(before);
next.metadata.framework.creep_early_level_scale = target;
const projected = ctx.ecProject(next);
assert.deepEqual(Array.from(projected.errors), [], 'Target catalog projection is invalid');
const withoutCurve = structuredClone(projected.snapshot);
delete withoutCurve.framework.creep_early_level_scale;
assert.equal(JSON.stringify(withoutCurve), JSON.stringify(baseline.snapshot), 'Publication changes more than the creep curve');
const report = {
  dry_run: !apply, revision_before: before.revision, release_before: before.active_release,
  curve: target, projected_counts: projected.counts, validation_errors: projected.errors.length,
};
if (!apply) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
assert.equal(expected, String(before.revision), 'Reviewed revision changed');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-early-creep-curve-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify({ draft: before, snapshot: baseline.snapshot }, null, 2));
const note = 'C239 v1.8.3: creep HP/ATK/DEF x0.85 through level 30, smooth return by level 40';
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
DO $guard$ BEGIN
 IF (SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE) <> ${Number(expected)} THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
 IF (SELECT metadata->'framework' ? 'creep_early_level_scale' FROM enemy_catalog_state WHERE id=1) THEN RAISE EXCEPTION 'CURVE_ALREADY_PRESENT'; END IF;
END $guard$;
UPDATE enemy_catalog_state SET metadata=jsonb_set(metadata,'{framework,creep_early_level_scale}',${literal(JSON.stringify(target))}::jsonb,TRUE) WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,${Number(expected)}::bigint,${literal(actor)},${literal(note)});
COMMIT;`;
const result = docker(sql);
const after = ctx.ecRead(nk);
assert.deepEqual(after.metadata.framework.creep_early_level_scale, target, 'Curve missing in catalog metadata');
const afterProjected = ctx.ecProject(after);
assert.deepEqual(Array.from(afterProjected.errors), [], 'Published catalog failed readback validation');
assert.equal(ctx.ecCanonical(afterProjected.snapshot), ctx.ecCanonical(projected.snapshot), 'Published draft projection differs');
const live = nk.sqlQuery("SELECT value->'enemy_framework'->'creep_early_level_scale' AS curve FROM game_config WHERE key='progression'")[0];
assert.deepEqual(live.curve, target, 'Runtime progression is missing the curve');
console.log(JSON.stringify({ ...report, dry_run: false, revision_after: after.revision,
  release_after: after.active_release, backup, readback: 'PASS', database_result: result.trim() }, null, 2));
