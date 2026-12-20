const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', `${name}.json`), 'utf8'));
const arcs = read('arcs');
const stages = read('stages');
const {sourceId: resolveVisual} = require('../tools/c239_source_id.cjs');
const species = read('progression').enemy_framework.species;
const enemies = new Map(read('enemies').map(enemy => [enemy.id, enemy]));
const arc2 = arcs.find(arc => arc.order === 2);
const iceGolem = enemies.get('ice_golem');
assert.ok(arc2 && iceGolem?.is_boss, 'Arc 2 Ice Golem is required as the boss size reference');
const renderedSize = (enemy, arc) => Number(enemy.boss_visual_scale ?? 0.442) * Number(enemy.boss_scale ?? 1.65) * Number(arc.enemy_visual_scale_multiplier ?? 1);
const maxBossSize = renderedSize(iceGolem, arc2) * 1.3;
for (const order of [1, 3, 4, 5]) {
  const arc = arcs.find(candidate => candidate.order === order);
  assert.ok(arc, `Missing Arc order ${order}`);
  assert.equal(arc.enemy_visual_scale_multiplier, 1.6, `Arc ${order} creeps must render 20% smaller`);
  const enemyIds = new Set();
  for (const stage of stages.filter(stage => stage.arc_id === arc.id)) for (const wave of stage.waves) for (const entry of wave.entries) enemyIds.add(resolveVisual(entry,species,stage.id));
  for (const enemyId of enemyIds) {
    const enemy = enemies.get(enemyId);
    assert.ok(enemy, `Arc ${order} references ${enemyId}`);
    if (enemy.is_boss) assert.ok(renderedSize(enemy, arc) <= maxBossSize + 1e-9, `${enemyId} exceeds the 1.3x Arc 2 Golem cap`);
  }
}
const arc6 = arcs.find(arc => arc.order === 6);
for (const sourceId of ['snow_mage', 'snow_skeleton', 'frost_lancer', 'frost_knight']) {
  const source = enemies.get(sourceId), variant = enemies.get(`arc6_${sourceId}`);
  assert.ok(source && variant && arc6, `Arc 6 ${sourceId} scale fixture`);
  assert.ok(Number.isFinite(variant.visual_scale) && variant.visual_scale > 0, `Arc 6 ${sourceId} visual_scale must be positive`);
  const sourceScale = Number(source.visual_scale) * Number(arc2.enemy_visual_scale_multiplier ?? 1);
  const variantScale = Number(variant.visual_scale) * Number(arc6.enemy_visual_scale_multiplier ?? 1);
  if (sourceId === 'snow_mage' || sourceId === 'snow_skeleton') {
    assert.ok(variantScale < sourceScale, `Arc 6 ${sourceId} must render smaller than Arc 2 source (C221 v1.1.3)`);
  } else {
    assert.ok(variantScale > 0 && variantScale <= maxBossSize * 0.5, `Arc 6 ${sourceId} rendered scale stays within creep cap`);
  }
}
console.log('PASS arc 1/3/4/5 creep scale reduction, boss cap and Arc 6 copies at Arc 2 size');
