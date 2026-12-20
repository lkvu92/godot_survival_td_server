const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {ARC_ID, factorForStage, applyArc2LevelSpread} = require('../tools/arc2_level_spread_balance.cjs');
const root = path.join(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', `${name}.json`), 'utf8'));
const arcs = read('arcs'), stages = read('stages'), levels = read('stage_levels');
const arc = arcs.find(row => row.id === ARC_ID);
const before = JSON.stringify([stages, levels]);
assert.equal(applyArc2LevelSpread(arcs, stages, levels), 0);
assert.equal(JSON.stringify([stages, levels]), before, 'V2 stages and recommendations remain intact');
const legacy = arc.stage_ids.map(id => ({id, stage_rules:{}, waves:[{entries:[
  {enemy_id:'snow_skeleton', modifiers:{hp_mul:1,atk_mul:1,def_mul:1}}
]}]}));
const legacyLevels = arc.stage_ids.map(stage_id => ({stage_id}));
assert.equal(applyArc2LevelSpread(arcs, legacy, legacyLevels), 10);
assert.equal(applyArc2LevelSpread(arcs, legacy, legacyLevels), 0);
for (const [index, id] of arc.stage_ids.entries()) {
  const stage = legacy.find(row => row.id === id);
  assert.equal(stage.stage_rules.arc2_level_spread_balance_version, 2);
  assert.equal(stage.stage_rules.arc2_stat_correction, factorForStage(index));
  assert.equal(stage.stage_rules.target_normal_hero_level, 10 + index);
  for (const wave of stage.waves) for (const entry of wave.entries) {
    for (const key of ['hp_mul','atk_mul','def_mul']) assert.equal(entry.modifiers[key],factorForStage(index), `${id} ${key}`);
  }
  for (const row of legacyLevels.filter(level => level.stage_id === id)) assert.equal(row.stage_rules.recommendation_status, 'STALE_ARC2_LEVEL_SPREAD_V1');
}
console.log('PASS C218 Arc2 Lv10..19 curve and idempotent 0.45..0.85 correction');
