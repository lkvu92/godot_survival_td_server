// C239 1.7.3: Plan a validated, idempotent 20% move_speed reduction across all current enemies.
'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');
const { runtime } = require('./enemy_catalog_db.cjs');

const FACTOR = 0.8;
const ELEMENTS = ['metal', 'water', 'wood', 'fire', 'earth'];
const MARKER_KEY = 'c239_enemy_move_speed_reduction_20pct';

function roundStat(value) {
  return Number((value * FACTOR).toFixed(6));
}

function scaleMoveSpeed(obj, minValue, context) {
  if (!obj || !Object.hasOwn(obj, 'move_speed')) return false;
  const current = obj.move_speed;
  assert.equal(typeof current, 'number', `${context}: move_speed must be a number`);
  assert(Number.isFinite(current) && current >= minValue, `${context}: invalid move_speed ${current}`);
  const scaled = roundStat(current);
  assert(Number.isFinite(scaled) && scaled >= minValue, `${context}: scaled move_speed ${scaled} below ${minValue}`);
  obj.move_speed = scaled;
  return true;
}

function planMoveSpeedReduction(draft) {
  const ctx = runtime();
  if (draft.metadata && draft.metadata[MARKER_KEY]) {
    throw new Error(`${MARKER_KEY} already applied; refusing to multiply twice`);
  }

  const previous = ctx.ecProject(draft);
  if (previous.errors.length) {
    throw new Error(`Current draft invalid:\n${previous.errors.join('\n')}`);
  }

  const next = JSON.parse(JSON.stringify(draft));
  const changes = [];
  let bossElementSpecies = 0;
  let sharedBossElements = 0;
  let legacyEnemies = 0;
  const samples = [];

  for (const row of next.catalog) {
    const data = row.data;
    assert(data && data.base_attributes && data.growth_per_level, `${row.id}: missing attributes`);
    const beforeBase = data.base_attributes.move_speed;
    assert(scaleMoveSpeed(data.base_attributes, 0.001, `${row.id}.base_attributes`), `${row.id}: missing base move_speed`);
    scaleMoveSpeed(data.growth_per_level, 0, `${row.id}.growth_per_level`);

    if (data.balance_profile === 'element_boss') {
      bossElementSpecies++;
      for (const element of ELEMENTS) {
        const baseline = data.element_baselines && data.element_baselines[element];
        assert(baseline, `${row.id}: missing ${element} baseline`);
        assert(scaleMoveSpeed(baseline, 0.001, `${row.id}.element_baselines.${element}`), `${row.id}.${element}: missing move_speed`);
      }
    }

    if (samples.length < 6) {
      samples.push({ id: row.id, kind: data.kind, before: beforeBase, after: data.base_attributes.move_speed });
    }
    changes.push({
      table: 'enemy_catalog',
      id: row.id,
      data,
      active: row.active,
      expected_revision: row.revision,
      operation: 'save',
    });
  }

  const sharedBaselines = next.metadata && next.metadata.framework && next.metadata.framework.boss_element_baselines;
  if (sharedBaselines) {
    for (const element of ELEMENTS) {
      assert(sharedBaselines[element], `Shared boss_element_baselines missing ${element}`);
      assert(scaleMoveSpeed(sharedBaselines[element], 0.001, `boss_element_baselines.${element}`), `Shared ${element}: missing move_speed`);
      sharedBossElements++;
    }
  }

  const legacyMap = (next.metadata && next.metadata.legacy_enemies) || {};
  for (const [id, enemy] of Object.entries(legacyMap)) {
    assert(enemy && enemy.attributes, `Legacy enemy ${id} missing attributes`);
    assert(scaleMoveSpeed(enemy.attributes, 0.001, `legacy_enemies.${id}`), `Legacy enemy ${id} missing move_speed`);
    legacyEnemies++;
  }

  const projection = ctx.ecProject(next);
  if (projection.errors.length) {
    throw new Error(`Projected snapshot invalid:\n${projection.errors.join('\n')}`);
  }

  // Strictly prove only the intended move_speed fields changed before writing metadata marker.
  const restored = JSON.parse(JSON.stringify(next));
  for (const row of restored.catalog) {
    const original = draft.catalog.find((item) => item.id === row.id);
    row.data.base_attributes.move_speed = original.data.base_attributes.move_speed;
    if (Object.hasOwn(original.data.growth_per_level, 'move_speed')) {
      row.data.growth_per_level.move_speed = original.data.growth_per_level.move_speed;
    }
    if (row.data.balance_profile === 'element_boss') {
      for (const element of ELEMENTS) {
        row.data.element_baselines[element].move_speed = original.data.element_baselines[element].move_speed;
      }
    }
  }
  if (restored.metadata.framework && restored.metadata.framework.boss_element_baselines) {
    for (const element of ELEMENTS) {
      restored.metadata.framework.boss_element_baselines[element].move_speed =
        draft.metadata.framework.boss_element_baselines[element].move_speed;
    }
  }
  for (const [id, enemy] of Object.entries(restored.metadata.legacy_enemies || {})) {
    enemy.attributes.move_speed = draft.metadata.legacy_enemies[id].attributes.move_speed;
  }
  assert.equal(ctx.ecCanonical(restored), ctx.ecCanonical(draft), 'Unexpected change outside enemy move_speed fields');

  next.metadata[MARKER_KEY] = {
    factor: FACTOR,
    applied_from_revision: String(draft.revision),
    catalog_species: next.catalog.length,
    boss_element_species: bossElementSpecies,
    legacy_enemies: legacyEnemies,
    shared_boss_elements: sharedBossElements,
  };

  return {
    changes,
    metadata: next.metadata,
    snapshot: projection.snapshot,
    previous_snapshot: previous.snapshot,
    report: {
      revision: String(draft.revision),
      active_release: draft.active_release ? String(draft.active_release) : null,
      factor: FACTOR,
      catalog_species: next.catalog.length,
      boss_element_species: bossElementSpecies,
      shared_boss_elements: sharedBossElements,
      legacy_enemies: legacyEnemies,
      validation_errors: projection.errors.length,
      samples,
    },
  };
}

if (require.main === module) {
  const inputPath = process.argv[2];
  const raw = fs.readFileSync(inputPath ? inputPath : 0, 'utf8');
  const draft = JSON.parse(raw);
  const result = planMoveSpeedReduction(draft);
  process.stdout.write(JSON.stringify(result));
}

module.exports = { planMoveSpeedReduction, FACTOR, ELEMENTS, MARKER_KEY, roundStat };
