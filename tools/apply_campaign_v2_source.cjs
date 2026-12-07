// Apply reviewed framework-v2 recommendations to seed sources and rename Arc 1.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const workspace = path.dirname(root);
const reportPath = path.join(root, 'docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT.json');
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const calibrated = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json'), 'utf8'));
assert.equal(report.status, 'COMPLETE');
assert.equal(report.rows.length, 240);
assert(report.rows.every(row => row.status === 'PASS' && Number.isSafeInteger(row.measured_power) && row.measured_power > 0));
const oldId = 'arc_2', newId = 'arc_flame_frontier';
const byKey = new Map(report.rows.map(row => [`${row.stage_id}|${row.level_id}`, row]));
assert.equal(byKey.size, 240);
const calibratedByKey = new Map(calibrated.rows.map(row => [`${row.stage_id}|${row.level_id}`, row]));
assert.equal(calibratedByKey.size, 240);
const dataPath = path.join(root, 'data/stage_levels.json');
const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
let changed = 0;
for (const row of data) {
  const measured = byKey.get(`${row.stage_id}|${row.level_id}`);
  if (!measured) continue;
  const recommendation = calibratedByKey.get(`${row.stage_id}|${row.level_id}`);
  assert([Number(measured.old_recommended_power), Number(measured.measured_power), Number(recommendation.recommended_power)].includes(Number(row.recommended_power)), `${row.id}: source changed since measurement`);
  row.recommended_power = recommendation.recommended_power;
  row.stage_rules = row.stage_rules || {};
  delete row.stage_rules.recommendation_status;
  row.stage_rules.recommendation = {
    model: 'godot_framework_v2_full_run_mortal_v1',
    reference_hero_level: measured.measured_hero_level,
    clear_rate_target: 0.8,
    seeds: 5,
    checkpoint_wave: measured.target_wave,
    mode_floor_policy: 'normal_measured_epic_115pct_legend_125pct_v1',
  };
  changed++;
}
assert.equal(changed, 210, 'Seed levels must cover Arc 1–7 exactly');
fs.writeFileSync(dataPath, JSON.stringify(data, null, 2) + '\n');
const activePaths = [
  'server/data/arcs.json', 'server/data/stages.json', 'server/data/c239_arc1_migration.json',
  'server/data/c288_arc1_mode_skills.json', 'server/data/campaign_pressure_profiles.json',
  'server/tools/verify_c239_arc1_local_rpc.cjs', 'server/tools/test_arc1_modes_campaign.cjs',
  'server/tools/apply_spawn_pacing_local.py', 'server/tools/arc1_levelled_catalog.cjs',
  'server/tools/arc1_mode_skills.cjs', 'server/tools/apply_user_wave_pressure.cjs',
  'server/tools/campaign_wave_roles.cjs', 'server/tools/campaign_spawn_formation.cjs',
  'server/tools/c239_role_balance.cjs', 'server/tools/campaign_spawn_pacing.cjs',
  'server/tools/install_c239_arc1_local.cjs',
  'client/src/assets/AtlasRegistry.gd',
  'client/src/managers/WaveManager.gd',
];
let renamed = 0;
for (const relative of activePaths) {
  const file = path.join(workspace, relative);
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replaceAll(`"${oldId}"`, `"${newId}"`).replaceAll(`'${oldId}'`, `'${newId}'`);
  if (after !== before) { fs.writeFileSync(file, after); renamed++; }
}
assert(renamed <= activePaths.length);
const canonical = {...report, version: 2, source_arc1_id: oldId,
  groups: report.groups.map(group => group.arc_order === 1 ? {...group, arc_id: newId} : group),
  rows: report.rows.map(row => row.arc_order === 1 ? {...row, arc_id: newId} : row)};
fs.writeFileSync(path.join(root, 'docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT_CANONICAL.json'), JSON.stringify(canonical, null, 2) + '\n');
const arc8 = Object.fromEntries(report.rows.filter(row => row.arc_order === 8).map(row => [`${row.stage_id}|${row.level_id}`, {
  power: calibratedByKey.get(`${row.stage_id}|${row.level_id}`).recommended_power,
  reference_hero_level: row.measured_hero_level,
  checkpoint_wave: row.target_wave,
}]));
assert.equal(Object.keys(arc8).length, 30);
fs.writeFileSync(path.join(root, 'data/c287_ma_uyen_recommended_power.json'), JSON.stringify(arc8, null, 2) + '\n');
console.log(JSON.stringify({seed_levels_updated: changed, active_files_renamed: renamed, arc8_levels: Object.keys(arc8).length, arc1_id: newId}));
