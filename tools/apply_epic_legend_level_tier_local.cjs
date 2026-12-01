// Guarded, idempotent local DB operator script to sync Epic (+5) and Legend (+10)
// enemy levels in enemy_stage_entries to match c239_arc1..7_migration.json and publish.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const MARKER_KEY = 'c282_epic_legend_level_tier_rebalance';
const ACTOR = 'operator:c282-epic-legend-level-tier';
const RELEASE_NOTE = 'Scale Epic (+5) and Legend (+10) campaign enemy levels across Arc 1..7';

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

function loadMigrationEntryLevels() {
  const dataDir = path.resolve(__dirname, '../data');
  const entryLevels = new Map();
  for (let arcNum = 1; arcNum <= 7; arcNum++) {
    const doc = JSON.parse(fs.readFileSync(path.join(dataDir, `c239_arc${arcNum}_migration.json`), 'utf8'));
    for (const stage of doc.stages || []) {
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
  return entryLevels;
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

  const previous = ctx.ecProject(draft);
  if (previous.errors.length) {
    throw new Error(`Current draft invalid:\n${previous.errors.join('\n')}`);
  }

  const entryLevels = loadMigrationEntryLevels();
  const next = JSON.parse(JSON.stringify(draft));
  const changes = [];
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

  next.metadata = next.metadata || {};
  next.metadata[MARKER_KEY] = {
    stage_entries_updated: stageEntryUpdated,
    applied_from_revision: draft.revision,
  };

  const report = {
    revision_before: draft.revision,
    active_release_before: draft.active_release,
    stage_entries_matched: stageEntryMatched,
    stage_entries_updated: stageEntryUpdated,
    validation_errors: projection.errors.length,
    dry_run: !apply,
  };

  if (!apply) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  assert.equal(expectedRevision, draft.revision, `Expected revision ${expectedRevision} != live revision ${draft.revision}`);
  if (stageEntryUpdated === 0) {
    console.log(JSON.stringify({ ...report, dry_run: false, note: 'Already up to date' }, null, 2));
    return;
  }

  const backupDir = path.resolve(__dirname, '../temp/enemy-catalog');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `before-c282-epic-legend-tier-${Date.now()}.json`);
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
