// Summarize checkpointed full-run measurements without changing gameplay data.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const fixture = path.resolve(process.argv[2] || path.join(root, 'temp', 'campaign-recommendation-fixture'));
const checkpoints = path.resolve(process.argv[3] || path.join(root, '..', '.tmp', 'campaign-v2-binary-20261206'));
const report = path.resolve(process.argv[4] || path.join(root, 'docs', 'reports', 'CAMPAIGN_V2_POWER_REMEASUREMENT.json'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const manifest = read(path.join(fixture, 'manifest.json'));
const arcs = read(path.join(fixture, 'arcs.json')).filter(arc => arc.order >= 1 && arc.order <= 8);
const stageLevels = read(path.join(fixture, 'stage_levels.json'));
const rows = [], groups = [];
for (const arc of arcs) {
  const file = path.join(checkpoints, `${String(arc.order).padStart(2, '0')}_${arc.id}.json`);
  if (!fs.existsSync(file)) { groups.push({arc_order: arc.order, arc_id: arc.id, status: 'NOT_STARTED', rows: 0}); continue; }
  const state = read(file);
  assert.equal(state.arc_id, arc.id);
  assert.equal(state.rows.length <= 30, true);
  let passed = 0, unsolved = 0;
  for (const row of state.rows) {
    const old = stageLevels.find(item => item.stage_id === row.stage_id && item.level_id === row.level_id);
    assert(old, `${row.stage_id}/${row.level_id} missing from fixture`);
    if (row.status === 'PASS') passed++;
    if (row.status === 'UNSOLVED') unsolved++;
    rows.push({arc_order: arc.order, arc_id: arc.id, stage_id: row.stage_id, level_id: row.level_id,
      status: row.status, old_recommended_power: old.recommended_power,
      measured_power: row.recommended_power, measured_hero_level: row.recommended_hero_level,
      ratio_to_old: row.recommended_power && old.recommended_power ? Number((row.recommended_power / old.recommended_power).toFixed(3)) : null,
      hero_id: row.reference_hero?.hero_id, target_wave: row.checkpoint_wave,
      clear_rate_lower_bound: row.reference_hero?.clear_rate_lower_bound,
      last_evaluation: row.status === 'IN_PROGRESS' ? row.reference_hero?.last_evaluation : undefined});
  }
  groups.push({arc_order: arc.order, arc_id: arc.id, status: state.status, rows: state.rows.length, passed, unsolved, checkpoint: file});
}
const complete = groups.length === 8 && groups.every(group => group.rows === 30 && group.status !== 'IN_PROGRESS');
const output = {version: 1, status: complete ? 'COMPLETE' : 'IN_PROGRESS', fixture_manifest: manifest,
  model: 'godot_framework_v2_full_run_mortal_v1', policy: 'native_elements_kite_ordinary_offers_no_gear_no_affinity',
  groups, rows};
if (complete) {
  fs.mkdirSync(path.dirname(report), {recursive: true});
  fs.writeFileSync(report, JSON.stringify(output, null, 2) + '\n');
}
console.log(JSON.stringify({status: output.status, rows: rows.length, passed: rows.filter(row => row.status === 'PASS').length,
  unsolved: rows.filter(row => row.status === 'UNSOLVED').length, groups, report: complete ? report : null}));
