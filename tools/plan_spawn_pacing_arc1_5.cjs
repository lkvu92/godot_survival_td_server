// C279: Plan a validated, idempotent wave interval + start_delay normalization across Arc 1-5 enemy_stage_entries.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { runtime } = require('./enemy_catalog_db.cjs');
const { normalizeWavePacing } = require('./campaign_spawn_pacing.cjs');

const MARKER_KEY = 'c279_arc1_5_spawn_pacing';

function loadArc15MigrationParityMap() {
  const dataDir = path.resolve(__dirname, '../data');
  const map = new Map();
  for (let arcNum = 1; arcNum <= 5; arcNum++) {
    const doc = JSON.parse(fs.readFileSync(path.join(dataDir, `c239_arc${arcNum}_migration.json`), 'utf8'));
    for (const stage of doc.stages || []) {
      for (const [wi, wave] of (stage.waves || []).entries()) {
        for (const [ei, entry] of (wave.entries || []).entries()) {
          map.set(`${stage.id}:${wi}:${ei}`, {
            interval: entry.interval,
            start_delay: entry.start_delay,
          });
        }
      }
    }
  }
  return map;
}

function planSpawnPacingArc15(input) {
  const { draft, target_stage_ids } = input;
  assert(draft && typeof draft === 'object', 'Missing draft');
  assert(Array.isArray(target_stage_ids) && target_stage_ids.length === 50, `Expected 50 Arc 1-5 stage IDs, got ${target_stage_ids && target_stage_ids.length}`);
  if (draft.metadata && draft.metadata[MARKER_KEY]) {
    throw new Error(`${MARKER_KEY} already applied; refusing to re-apply`);
  }

  const ctx = runtime();
  const previous = ctx.ecProject(draft);
  if (previous.errors.length) {
    throw new Error(`Current draft invalid:\n${previous.errors.join('\n')}`);
  }

  const targetSet = new Set(target_stage_ids);
  const next = JSON.parse(JSON.stringify(draft));
  const waveGroups = new Map();
  let arc15EntryCount = 0;

  for (const row of next.stage_entry) {
    if (!row.active || !row.data || !targetSet.has(row.data.stage_id)) continue;
    arc15EntryCount++;
    const key = `${row.data.stage_id}:${row.data.wave_index}`;
    if (!waveGroups.has(key)) waveGroups.set(key, []);
    waveGroups.get(key).push(row);
  }
  assert.equal(waveGroups.size, 985, `Expected 985 Arc 1-5 waves, got ${waveGroups.size}`);

  for (const rows of waveGroups.values()) {
    rows.sort((a, b) => Number(a.data.entry_index) - Number(b.data.entry_index));
    normalizeWavePacing(rows.map((r) => r.data));
  }

  const parityMap = loadArc15MigrationParityMap();
  assert.equal(arc15EntryCount, parityMap.size, `Entry count mismatch: DB=${arc15EntryCount}, migrations=${parityMap.size}`);

  const beforeById = new Map(draft.stage_entry.map((r) => [r.id, r]));
  const changes = [];
  const samples = [];

  for (const row of next.stage_entry) {
    const old = beforeById.get(row.id);
    if (row.active && row.data && targetSet.has(row.data.stage_id)) {
      const key = `${row.data.stage_id}:${row.data.wave_index}:${row.data.entry_index}`;
      const expected = parityMap.get(key);
      assert(expected, `Missing migration parity entry for ${key}`);
      assert.equal(row.data.interval, expected.interval, `${key} interval mismatch vs migration`);
      assert.equal(row.data.start_delay, expected.start_delay, `${key} start_delay mismatch vs migration`);
    }
    if (row.data.interval !== old.data.interval || row.data.start_delay !== old.data.start_delay) {
      if (samples.length < 6) {
        samples.push({
          id: row.id,
          role: row.data.spawn_role,
          before: { interval: old.data.interval, start_delay: old.data.start_delay },
          after: { interval: row.data.interval, start_delay: row.data.start_delay },
        });
      }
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

  const projection = ctx.ecProject(next);
  if (projection.errors.length) {
    throw new Error(`Projected snapshot invalid:\n${projection.errors.join('\n')}`);
  }

  // Strictly prove only interval and start_delay changed on target Arc 1-5 stage entries.
  const restored = JSON.parse(JSON.stringify(next));
  for (const row of restored.stage_entry) {
    const orig = beforeById.get(row.id);
    row.data.interval = orig.data.interval;
    if (Object.hasOwn(orig.data, 'start_delay')) {
      row.data.start_delay = orig.data.start_delay;
    } else {
      delete row.data.start_delay;
    }
  }
  assert.equal(ctx.ecCanonical(restored), ctx.ecCanonical(draft), 'Unexpected change outside interval/start_delay');

  next.metadata[MARKER_KEY] = {
    applied_from_revision: String(draft.revision),
    target_stages: targetSet.size,
    target_waves: waveGroups.size,
    total_arc15_entries: arc15EntryCount,
    changed_entries: changes.length,
  };

  return {
    changes,
    metadata: next.metadata,
    snapshot: projection.snapshot,
    previous_snapshot: previous.snapshot,
    report: {
      revision: String(draft.revision),
      active_release: draft.active_release ? String(draft.active_release) : null,
      target_stages: targetSet.size,
      target_waves: waveGroups.size,
      total_arc15_entries: arc15EntryCount,
      changed_entries: changes.length,
      validation_errors: projection.errors.length,
      samples,
    },
  };
}

if (require.main === module) {
  const inputPath = process.argv[2];
  const raw = fs.readFileSync(inputPath ? inputPath : 0, 'utf8');
  const parsed = JSON.parse(raw);
  const result = planSpawnPacingArc15(parsed);
  process.stdout.write(JSON.stringify(result));
}

module.exports = { planSpawnPacingArc15, MARKER_KEY, loadArc15MigrationParityMap };
