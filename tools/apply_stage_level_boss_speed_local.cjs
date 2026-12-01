// Guarded, idempotent local DB operator script to rebalance campaign stage/wave/boss
// levels (per-arc 2 stages per +1 level, no late-wave +1 spike) and halve boss move_speed (-50%).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const MARKER_KEY = 'c281_stage_level_boss_speed_rebalance';
const ACTOR = 'operator:c281-stage-level-boss-speed';
const RELEASE_NOTE = 'Reduce stage/wave/boss levels to 2-stage steps and halve boss move_speed (-50%)';
const ELEMENTS = ['metal', 'water', 'wood', 'fire', 'earth'];

function parseArgs(argv) {
  return Object.fromEntries(
    argv.slice(2).map((arg) => {
      const idx = arg.indexOf('=');
      return idx < 0 ? [arg.replace(/^--/, ''), true] : [arg.slice(2, idx), arg.slice(idx + 1)];
    }),
  );
}

function openDockerDb(container, user, dbName) {
  if (!/^[a-zA-Z0-9_-]+$/.test(container) || !/^[a-zA-Z0-9_-]+$/.test(user) || !/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error('Invalid local Docker PostgreSQL target');
  }
  const run = (sql) =>
    cp.execFileSync('docker', ['exec', '-i', container, 'psql', '-U', user, '-d', dbName, '-XAtq', '-v', 'ON_ERROR_STOP=1'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 80 * 1024 * 1024,
    });
  const bind = (sql, args) => sql.replace(/\$(\d+)/g, (token, i) => (Number(i) <= args.length ? literal(args[Number(i) - 1]) : token));
  return {
    run,
    sqlExec(sql, args = []) {
      run(bind(sql, args));
    },
    sqlQuery(sql, args = []) {
      const q = bind(sql, args);
      return JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::JSON) FROM (${q}) t;`).trim());
    },
  };
}

function loadMigrationParity() {
  const dataDir = path.resolve(__dirname, '../data');
  const stageLevels = new Map();
  const entryLevels = new Map();
  for (let arcNum = 1; arcNum <= 7; arcNum++) {
    const doc = JSON.parse(fs.readFileSync(path.join(dataDir, `c239_arc${arcNum}_migration.json`), 'utf8'));
    for (const stage of doc.stages || []) {
      stageLevels.set(stage.id, Number(stage.level));
      for (const [wi, wave] of (stage.waves || []).entries()) {
        for (const [ei, entry] of (wave.entries || []).entries()) {
          entryLevels.set(`${stage.id}:${wi}:${ei}`, {
            level: Number(entry.level),
            epic: Number(entry.difficulty_overrides.epic.level),
            legend: Number(entry.difficulty_overrides.legend.level),
          });
        }
      }
    }
  }
  return { stageLevels, entryLevels };
}

function halfSpeed(obj, key = 'move_speed') {
  if (!obj || typeof obj !== 'object' || !Object.hasOwn(obj, key)) return;
  assert.equal(typeof obj[key], 'number');
  assert(Number.isFinite(obj[key]) && obj[key] > 0);
  obj[key] = Number((obj[key] * 0.5).toFixed(6));
}

function main() {
  const args = parseArgs(process.argv);
  const container = String(args.container || 'ttl-data-dev-postgres-1');
  const user = String(args.user || 'nakama');
  const database = String(args.database || 'nakama');
  const apply = args.apply === true;
  const expectedRevision = args['expected-revision'] !== undefined ? String(args['expected-revision']) : undefined;

  const nk = openDockerDb(container, user, database);
  const ctx = runtime();
  const draft = ctx.ecRead(nk);

  if (draft.metadata && draft.metadata[MARKER_KEY]) {
    throw new Error(`${MARKER_KEY} already applied; refusing to halve boss speed twice`);
  }

  const previous = ctx.ecProject(draft);
  if (previous.errors.length) {
    throw new Error(`Current draft invalid:\n${previous.errors.join('\n')}`);
  }

  const { stageLevels, entryLevels } = loadMigrationParity();
  const next = JSON.parse(JSON.stringify(draft));
  const changes = [];

  // 1. Update boss move_speed (-50%) in enemy_catalog
  let bossCatalogCount = 0;
  for (const row of next.catalog) {
    const isBoss = row.data && (row.data.kind === 'boss' || row.data.balance_profile === 'element_boss' || row.data.role === 'boss');
    if (!isBoss) continue;
    halfSpeed(row.data.base_attributes);
    if (row.data.growth_per_level && typeof row.data.growth_per_level.move_speed === 'number' && row.data.growth_per_level.move_speed > 0) {
      halfSpeed(row.data.growth_per_level);
    }
    if (row.data.balance_profile === 'element_boss') {
      for (const el of ELEMENTS) {
        assert(row.data.element_baselines && row.data.element_baselines[el], `${row.id}: missing ${el} baseline`);
        halfSpeed(row.data.element_baselines[el]);
      }
    }
    bossCatalogCount++;
    changes.push({
      table: 'enemy_catalog',
      id: row.id,
      data: row.data,
      active: row.active,
      expected_revision: row.revision,
      operation: 'save',
    });
  }

  // 2. Update metadata framework boss_element_baselines & legacy_enemies boss move_speed
  let sharedElementCount = 0;
  const shared = next.metadata && next.metadata.framework && next.metadata.framework.boss_element_baselines;
  if (shared) {
    for (const el of ELEMENTS) {
      assert(shared[el], `Missing shared boss baseline ${el}`);
      halfSpeed(shared[el]);
      sharedElementCount++;
    }
  }
  let legacyBossCount = 0;
  for (const [id, enemy] of Object.entries((next.metadata && next.metadata.legacy_enemies) || {})) {
    if (enemy && enemy.is_boss && id !== 'dummy_boss') {
      assert(enemy.attributes, `Legacy boss ${id} missing attributes`);
      halfSpeed(enemy.attributes);
      legacyBossCount++;
    }
  }

  // 3. Update enemy_stage_entries levels to parity with updated c239_arc1..7_migration.json
  let stageEntryMatched = 0;
  let stageEntryUpdated = 0;
  for (const row of next.stage_entry) {
    if (!row.active || !row.data) continue;
    const key = `${row.data.stage_id}:${row.data.wave_index}:${row.data.entry_index}`;
    const target = entryLevels.get(key);
    if (!target) continue;
    stageEntryMatched++;
    const changed =
      row.data.level !== target.level ||
      row.data.difficulty_overrides?.epic?.level !== target.epic ||
      row.data.difficulty_overrides?.legend?.level !== target.legend;
    if (changed) {
      row.data.level = target.level;
      row.data.difficulty_overrides.epic.level = target.epic;
      row.data.difficulty_overrides.legend.level = target.legend;
      stageEntryUpdated++;
      changes.push({
        table: 'enemy_stage_entries',
        id: row.id,
        data: row.data,
        active: row.active,
        expected_revision: row.revision,
        operation: 'save',
      });
    }
  }
  assert.equal(stageEntryMatched, entryLevels.size, `Expected all ${entryLevels.size} migration entries, matched ${stageEntryMatched}`);

  const projection = ctx.ecProject(next);
  if (projection.errors.length) {
    throw new Error(`Projected catalog invalid:\n${projection.errors.join('\n')}`);
  }

  next.metadata[MARKER_KEY] = {
    boss_move_speed_factor: 0.5,
    stage_levels_updated: stageLevels.size,
    stage_entries_updated: stageEntryUpdated,
    applied_from_revision: draft.revision,
  };

  const report = {
    revision_before: draft.revision,
    active_release_before: draft.active_release,
    boss_catalog_updated: bossCatalogCount,
    shared_element_baselines_updated: sharedElementCount,
    legacy_bosses_updated: legacyBossCount,
    stage_entries_matched: stageEntryMatched,
    stage_entries_updated: stageEntryUpdated,
    total_batch_changes: changes.length,
    validation_errors: projection.errors.length,
    dry_run: !apply,
  };

  if (!apply) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  assert.equal(expectedRevision, draft.revision, `Expected revision ${expectedRevision} != live revision ${draft.revision}`);

  const backupDir = path.resolve(__dirname, '../temp/enemy-catalog');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `before-c281-stage-level-boss-speed-${Date.now()}.json`);
  fs.writeFileSync(backupPath, JSON.stringify({ draft, previous_snapshot: previous.snapshot }, null, 2));

  const sql = `
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${literal(expectedRevision)}::bigint, ${literal(ACTOR)}) AS batch_res;
UPDATE enemy_catalog_state SET metadata = ${literal(JSON.stringify(next.metadata))}::jsonb WHERE id = 1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projection.snapshot))}::jsonb, (SELECT revision FROM enemy_catalog_state WHERE id = 1), ${literal(ACTOR)}, ${literal(RELEASE_NOTE)}) AS pub_res;
COMMIT;
`;
  nk.run(sql);

  const after = ctx.ecRead(nk);
  const afterProj = ctx.ecProject(after);
  assert.equal(afterProj.errors.length, 0);
  assert(after.metadata && after.metadata[MARKER_KEY], 'Missing idempotency marker after apply');

  console.log(
    JSON.stringify(
      {
        ...report,
        dry_run: false,
        revision_after: after.revision,
        active_release_after: after.active_release,
        backup: backupPath,
        readback: 'PASS',
      },
      null,
      2,
    ),
  );
}

main();
