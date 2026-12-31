const {sourceId} = require('../tools/c239_source_id.cjs');
const visualId = entry => sourceId(entry, require('../data/progression.json').enemy_framework.species, 'campaign');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {getWaveExp, rebalanceWaveExp} = require('../tools/campaign_wave_exp.cjs');
const {ROLES} = require('../tools/campaign_wave_roles.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, '../data', `${name}.json`), 'utf8'));

// C153 test fixture keeps the independent server checkout runnable (C120).
// When the sibling client exists, additionally verify its actual implementation.
const requirements = [25, 35, 50, 70, 95, 125, 160, 205, 255, 315, 385, 465, 560, 670, 800, 950, 1120, 1310, 1520];
const playerPath = path.join(__dirname, '../../client/src/actors/Player.gd');
if (fs.existsSync(playerPath)) {
  const player = fs.readFileSync(playerPath, 'utf8');
  assert(!player.includes('const HERO_EXP_REQUIREMENTS')&&!player.includes('const MAX_HERO_LEVEL'));
  assert(player.includes('CombatLevelingService.gd')&&player.includes('"combat_leveling"'));
}
let expected = requirements.at(-1);
for (let wave = 1; wave < 50; wave++) {
  if (wave <= requirements.length) expected = requirements[wave - 1];
  else expected = Math.round(expected * 1.25);
  assert.equal(getWaveExp(wave), expected, `runtime EXP threshold at level${wave}`);
}
assert.equal(getWaveExp(20), 1900);
for (const invalid of [0, -1, 1.5, 50, NaN, '1']) assert.throws(() => getWaveExp(invalid));

const expTotal = wave => wave.entries.reduce((sum, entry) => sum + entry.count * (entry.exp ?? entry.modifiers.exp), 0);
const identity = entry => {
  const copy = clone(entry);
  delete copy.count;
  if (copy.modifiers) delete copy.modifiers.exp;
  return JSON.stringify(copy);
};
const groupedCounts = wave => {
  const output = {};
  for (const entry of wave.entries) output[identity(entry)] = (output[identity(entry)] || 0) + entry.count;
  return output;
};
const synthetic = Object.keys(ROLES).map(arc_id => ({
  id: `synthetic_${arc_id}`, arc_id, extra: {preserve: ['metadata']},
  waves: Array.from({length: 20}, (_, index) => ({
    id: `wave_${index + 1}`, boss_skill_entry_indexes: [0], extra: {preserve: index},
    entries: [
      {enemy_id: ROLES[arc_id].grunt, count: 4, interval: 1.2, start_delay: 0.3, modifiers: {exp: 1, atk_mul: 2, nested: {preserve: true}}, marker: 'a'},
      {enemy_id: ROLES[arc_id].grunt, count: 3, interval: 0.8, start_delay: 7, modifiers: {exp: 1, hp_mul: 3}, marker: 'b'},
    ],
  })),
}));
// Boss/minion 75/25 allocation and already-exact wave no-op.
synthetic[0].waves[4].entries[0].boss = true;
synthetic[0].waves[4].entries[0].boss_skill_ids = ['preserved-passive'];
synthetic[0].waves[0].entries = [{enemy_id: ROLES.arc_frozen_realm.grunt, count: 5, modifiers: {exp: 5}, retained: true}];
synthetic.push({id: 'admin', arc_id: 'arc_0', waves: [{entries: [{enemy_id: 'dummy', count: 1, modifiers: {exp: 987}}]}]});
const original = clone(synthetic);
assert.equal(rebalanceWaveExp(synthetic), 99);
for (let stageIndex = 0; stageIndex < synthetic.length; stageIndex++) {
  const before = original[stageIndex];
  const after = synthetic[stageIndex];
  if (!ROLES[before.arc_id]) { assert.deepEqual(after, before); continue; }
  assert.deepEqual({...after, waves: []}, {...before, waves: []}, 'stage metadata preserved');
  assert.equal(after.waves.length, before.waves.length);
  for (const [index, wave] of after.waves.entries()) {
    const old = before.waves[index];
    assert.equal(expTotal(wave), getWaveExp(index + 1));
    assert.deepEqual({...wave, entries: []}, {...old, entries: []}, 'wave metadata unchanged');
    assert.deepEqual(groupedCounts(wave), groupedCounts(old), 'exact species counts, timing, unknown metadata and all nonEXP modifiers preserved through splits');
    for (const [entryIndex, entry] of old.entries.entries()) assert.equal(identity(wave.entries[entryIndex]), identity(entry), 'primary entry indexes remain stable');
    for (const entry of wave.entries) {
      assert.ok(Number.isInteger(entry.count) && entry.count > 0);
      assert.ok(Number.isInteger((entry.exp ?? entry.modifiers.exp)) && (entry.exp ?? entry.modifiers.exp) > 0);
    }
    for (const entry of old.entries) {
      const values = wave.entries.filter(part => identity(part) === identity(entry)).map(part => part.modifiers.exp);
      assert.ok(Math.max(...values) - Math.min(...values) <= 1, 'split allocations differ by at most one integer EXP');
    }
  }
}
assert.deepEqual(synthetic[0].waves[0], original[0].waves[0], 'already-correct waves untouched');
const bossWave = synthetic[0].waves[4];
assert.equal(bossWave.entries.filter(entry => entry.boss).reduce((sum, entry) => sum + entry.count * (entry.exp ?? entry.modifiers.exp), 0), Math.round(getWaveExp(5) * 0.75));
const once = clone(synthetic);
assert.equal(rebalanceWaveExp(synthetic), 0);
assert.deepEqual(synthetic, once, 'idempotence');

const stages = read('stages');
const levels = read('stage_levels');
const campaignArcIds = new Set(read('arcs').filter(arc => Number(arc.order) >= 1 && Number(arc.order) <= 7).map(arc => arc.id));
const enemies = new Map(read('enemies').map(enemy => [enemy.id, enemy]));
// C239 compose redistributes awakened roles across a whole stage, including opening waves.
const species = read('progression').enemy_framework.species;
const awakenedRoles = {damage:0,ranger:0,tank:0,medium:0};
let stageCount = 0;
let waveCount = 0;
let combinations = 0;
let legacyStages = 0, legacyWaves = 0;
for (const stage of stages.filter(candidate => campaignArcIds.has(candidate.arc_id))) {
  stageCount++;
  const roles = ROLES[stage.arc_id];
  if (roles) legacyStages++;
  for (const mode of ['normal', 'epic', 'legend']) {
    assert.ok(levels.some(level => level.stage_id === stage.id && level.level_id === mode));
    combinations++;
    let level = 1;
    let carriedExp = 0;
    for (const [index, wave] of stage.waves.entries()) {
      if (mode === 'normal') {
        waveCount++;
        if (roles) legacyWaves++;
      }
      assert.equal(expTotal(wave), getWaveExp(index + 1), `${stage.id}/${mode}/wave${index + 1}`);
      for (const entry of wave.entries) {
        assert.ok(Number.isInteger((entry.exp ?? entry.modifiers.exp)) && (entry.exp ?? entry.modifiers.exp) > 0);
        assert.ok(entry.boss || index >= 3 || visualId(entry) !== roles?.rusher, 'rusher gate preserved');
        const isTank = roles ? visualId(entry) === roles.tanker : enemies.get(visualId(entry))?.arc6_role === 'tank';
        if (!entry.boss && stage.id.startsWith('stage_6_') && entry.species_id?.startsWith('a6_awakened_')) {
          const role = species[entry.species_id].role;
          assert.ok(Object.hasOwn(awakenedRoles, role));
          assert.equal(entry.count, 1);
          if (mode === 'normal') awakenedRoles[role]++;
        } else {
          assert.ok(entry.boss || index >= 6 || !isTank, `tanker gate preserved ${stage.id} ${mode} ${index+1} ${visualId(entry)}`);
        }
        for (let kill = 0; kill < entry.count; kill++) {
          carriedExp += (entry.exp ?? entry.modifiers.exp);
          while (carriedExp >= getWaveExp(level)) { carriedExp -= getWaveExp(level); level++; }
        }
      }
      assert.equal(level, index + 2, 'one level per complete wave');
      assert.equal(carriedExp, 0, 'zero excess EXP');
    }
  }
}
assert.deepEqual(awakenedRoles, {damage:814,ranger:712,tank:382,medium:636});
assert.equal(legacyStages, 50, 'original five arcs retain their 50 stages');
assert.equal(legacyWaves, 985, 'original five arcs retain their 985 waves');
assert.equal(stageCount, 70);
assert.equal(waveCount, 1385);
assert.equal(combinations, 210);
const speciesFixture = [{arc_id:'arc_frozen_realm',waves:[{entries:[
  {species_id:'a2_snow_skeleton',count:3,exp:1,level:10}
]}]}];
assert.equal(rebalanceWaveExp(speciesFixture),1);
const adjusted = speciesFixture[0].waves[0];
assert.equal(expTotal(adjusted),getWaveExp(1));
assert.equal(adjusted.entries.reduce((sum,e)=>sum+e.count,0),3);
assert(adjusted.entries.every(e=>e.species_id==='a2_snow_skeleton' && !e.modifiers && e.level===10));
assert.equal(rebalanceWaveExp(speciesFixture),0);
const actualBefore = clone(stages);
assert.equal(rebalanceWaveExp(stages), 0, 'seed already exact');
assert.deepEqual(stages, actualBefore);
console.log(`PASS C153 exact wave EXP: ${stageCount} stages, ${waveCount} waves, ${combinations} modes; runtime rounding, per-kill simulation, split preservation`);
