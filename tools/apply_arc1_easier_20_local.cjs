// Guarded local Develop catalog update: HP/ATK/DEF -20% (x0.8, roundStat4) for Arc 1 (a1_*) species only.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const actor = 'operator:arc1-easier-20';
const marker = 'arc1_easier_20_20261226';
const FACTOR = 0.8;
const TARGET_SPECIES = new Set([
  'a1_flame_imp',
  'a1_infernal_dragon',
  'a1_lava_brute',
  'a1_magma_golem',
  'a1_magma_hound',
  'a1_pyromancer',
]);
const STATS = ['hp', 'atk', 'def'];
const roundStat4 = v => Math.round(Number(v) * 10000) / 10000;

const apply = process.argv.includes('--apply');
const expected = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const docker = sql => cp.execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: sql, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024 });
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());

const ctx = runtime();
const nk = { run: docker, sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1]))); } };
const draft = ctx.ecRead(nk);
assert(!draft.metadata[marker], 'Arc 1 -20% adjustment already applied');

const before = ctx.ecProject(draft);
assert.deepEqual(Array.from(before.errors), []);

const next = JSON.parse(JSON.stringify(draft));
const changes = [];
const summary = [];

for (const row of next.catalog) {
  if (!row.active || !TARGET_SPECIES.has(row.id)) continue;
  const entrySummary = { id: row.id, role: row.data.role, kind: row.data.kind, base: {}, growth: {}, element_baselines_scaled: 0 };
  for (const stat of STATS) {
    const oldBase = Number(row.data.base_attributes?.[stat]);
    assert(Number.isFinite(oldBase) && oldBase >= 0, `${row.id}.base_attributes.${stat}: invalid value`);
    const newBase = roundStat4(oldBase * FACTOR);
    row.data.base_attributes[stat] = newBase;
    entrySummary.base[stat] = [oldBase, newBase];

    const oldGrowth = Number(row.data.growth_per_level?.[stat]);
    assert(Number.isFinite(oldGrowth) && oldGrowth >= 0, `${row.id}.growth_per_level.${stat}: invalid value`);
    const newGrowth = roundStat4(oldGrowth * FACTOR);
    row.data.growth_per_level[stat] = newGrowth;
    entrySummary.growth[stat] = [oldGrowth, newGrowth];
  }
  if (row.data.element_baselines && typeof row.data.element_baselines === 'object') {
    for (const elem of Object.keys(row.data.element_baselines)) {
      const bl = row.data.element_baselines[elem];
      if (!bl || typeof bl !== 'object') continue;
      for (const stat of STATS) {
        const oldVal = Number(bl[stat]);
        assert(Number.isFinite(oldVal) && oldVal >= 0, `${row.id}.element_baselines.${elem}.${stat}: invalid value`);
        bl[stat] = roundStat4(oldVal * FACTOR);
      }
      entrySummary.element_baselines_scaled += 1;
    }
  }
  summary.push(entrySummary);
  changes.push({ table: 'enemy_catalog', id: row.id, data: row.data, active: row.active, expected_revision: row.revision, operation: 'save' });
}

assert.equal(changes.length, TARGET_SPECIES.size, `Expected ${TARGET_SPECIES.size} Arc 1 species, got ${changes.length}`);

const projection = ctx.ecProject(next);
assert.deepEqual(Array.from(projection.errors), []);

const report = {
  revision_before: draft.revision,
  active_release_before: draft.active_release,
  species_count: changes.length,
  factor: FACTOR,
  validation_errors: projection.errors.length,
  dry_run: !apply,
  summary,
};

if (!apply) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

assert.equal(expected, String(draft.revision), 'Expected revision must match reviewed draft');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-arc1-easier-20-${Date.now()}.json`);
fs.writeFileSync(backup, JSON.stringify({ draft, snapshot: before.snapshot }, null, 2));

next.metadata[marker] = {
  factor: FACTOR,
  stats: STATS,
  species: Array.from(TARGET_SPECIES).sort(),
  from_revision: draft.revision,
  timestamp: new Date().toISOString(),
};

const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${Number(expected)}::bigint, ${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projection.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'Arc 1 (a1_*) HP/ATK/DEF -20% (isolated from other arcs and Arc 6)');
COMMIT;`;

docker(sql);

const after = ctx.ecRead(nk);
const afterProjection = ctx.ecProject(after);
assert(after.metadata[marker], 'Missing idempotency marker');
assert.equal(ctx.ecCanonical(afterProjection.snapshot), ctx.ecCanonical(projection.snapshot), 'Published snapshot differs from validated projection');

console.log(JSON.stringify({
  ...report,
  dry_run: false,
  revision_after: after.revision,
  active_release_after: after.active_release,
  backup,
  readback: 'PASS',
}, null, 2));
