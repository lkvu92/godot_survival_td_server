const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  TARGET_ARCS,
  MIN_INTERVAL_BY_ROLE,
  applySpawnPacing,
  normalizeWavePacing,
} = require('../tools/campaign_spawn_pacing.cjs');

const dataDir = path.resolve(__dirname, '../data');
const read = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, `${name}.json`), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));

const ROLE_ORDER = ['tanker', 'ranger', 'fast', 'boss'];

function stripPacingFields(stages) {
  return stages.map((stage) => ({
    ...stage,
    waves: (stage.waves || []).map((wave) => ({
      ...wave,
      entries: (wave.entries || []).map((entry) => {
        const copy = clone(entry);
        delete copy.interval;
        delete copy.start_delay;
        return copy;
      }),
    })),
  }));
}

// 1. Synthetic unit & invariance checks (including float 0.7 - 0.2 idempotence).
const synthetic = [
  {
    id: 'syn_arc2',
    arc_id: 'arc_flame_frontier',
    waves: [
      {
        id: 'w1',
        entries: [
          { enemy_id: 'lava_brute', spawn_role: 'tanker', count: 5, interval: 0.48, start_delay: 2.82, formation_lead_seconds: 0, boss: false, modifiers: { exp: 25, hp_mul: 1.5 } },
          { enemy_id: 'pyromancer', spawn_role: 'ranger', count: 4, interval: 0.48, start_delay: 2.4, formation_lead_seconds: 2.5, boss: false, modifiers: { exp: 25 } },
          { enemy_id: 'pyromancer', spawn_role: 'ranger', count: 3, interval: 0.48, start_delay: 2.4, formation_lead_seconds: 2.5, boss: false, modifiers: { exp: 25 } },
          { enemy_id: 'magma_hound', spawn_role: 'fast', count: 7, interval: 0.45, start_delay: 0.2, formation_lead_seconds: 1.5, boss: false, modifiers: { exp: 25 } },
          { enemy_id: 'flame_imp', spawn_role: 'fast', count: 13, interval: 0.45, start_delay: 0.7, formation_lead_seconds: 1.5, boss: false, modifiers: { exp: 25 } },
        ],
      },
    ],
  },
  {
    id: 'syn_arc0',
    arc_id: 'arc_0',
    waves: [{ id: 'w1', entries: [{ enemy_id: 'dummy', spawn_role: 'fast', count: 1, interval: 0.1, start_delay: 3 }] }],
  },
  {
    id: 'syn_arc6',
    arc_id: 'arc_ngu_to_quy_khu',
    waves: [{ id: 'w1', entries: [{ enemy_id: 'arc6_flame_imp', spawn_role: 'fast', count: 1, interval: 0.75, start_delay: 3.1 }] }],
  },
  {
    id: 'syn_arc7',
    arc_id: 'arc_van_yeu_co_linh',
    waves: [{ id: 'w1', entries: [{ enemy_id: 'arc7_huyet_man_cuong_su_fire', spawn_role: 'fast', count: 1, interval: 1, start_delay: 2.8 }] }],
  },
];

const syntheticBefore = clone(synthetic);
const synChanged = applySpawnPacing(synthetic);
assert.equal(synChanged, 5);
assert.deepEqual(stripPacingFields(synthetic), stripPacingFields(syntheticBefore), 'only interval and start_delay change');
assert.deepEqual(synthetic[1], syntheticBefore[1], 'arc_0 untouched');
assert.deepEqual(synthetic[2], syntheticBefore[2], 'arc_6 untouched');
assert.deepEqual(synthetic[3], syntheticBefore[3], 'arc_7 untouched');
assert.equal(synthetic[0].waves[0].entries[0].interval, 1.15);
assert.equal(synthetic[0].waves[0].entries[0].start_delay, 0);
assert.equal(synthetic[0].waves[0].entries[1].start_delay, 0);
assert.equal(synthetic[0].waves[0].entries[2].start_delay, 0.6);
assert.equal(synthetic[0].waves[0].entries[3].start_delay, 0);
assert.equal(synthetic[0].waves[0].entries[4].start_delay, 0.5);
const synOnce = clone(synthetic);
assert.equal(applySpawnPacing(synthetic), 0, 'idempotent on second pass including 0.7-0.2 float boundary');
assert.deepEqual(synthetic, synOnce);
const reversedFast = [
  { enemy_id: 'magma_hound', spawn_role: 'fast', count: 7, interval: 0.45, start_delay: 0.42 },
  { enemy_id: 'flame_imp', spawn_role: 'fast', count: 13, interval: 0.45, start_delay: 0 },
];
assert.equal(normalizeWavePacing(reversedFast), 2);
assert.deepEqual(reversedFast.map((e) => e.start_delay), [1.02, 0]);
assert.equal(normalizeWavePacing(reversedFast), 0, 'reversed start_delay order stays 1-pass idempotent');
assert.equal(normalizeWavePacing([]), 0);

// 2. Real server/data/stages.json validation.
const stages = read('stages');
assert.equal(applySpawnPacing(stages), 0, 'stages.json is already normalized');

let arc15Stages = 0;
let arc15Waves = 0;
for (const stage of stages) {
  if (!TARGET_ARCS.has(stage.arc_id)) continue;
  arc15Stages++;
  for (const [wi, wave] of stage.waves.entries()) {
    arc15Waves++;
    const presentRanks = [...new Set(wave.entries.map((e) => ROLE_ORDER.indexOf(e.spawn_role)).filter((r) => r >= 0))].sort((a, b) => a - b);
    assert(presentRanks.length > 0, `${stage.id} wave ${wi + 1} has roles`);
    const firstRole = ROLE_ORDER[presentRanks[0]];
    const firstMinSd = Math.min(...wave.entries.filter((e) => e.spawn_role === firstRole).map((e) => e.start_delay));
    assert.equal(firstMinSd, 0, `${stage.id} wave ${wi + 1} leading role ${firstRole} starts at 0`);

    const byRole = new Map();
    for (const [ei, entry] of wave.entries.entries()) {
      const role = Object.hasOwn(MIN_INTERVAL_BY_ROLE, entry.spawn_role) ? entry.spawn_role : 'fast';
      assert(entry.interval >= MIN_INTERVAL_BY_ROLE[role], `${stage.id} wave ${wi + 1} entry ${ei} interval >= ${MIN_INTERVAL_BY_ROLE[role]}`);
      assert(typeof entry.start_delay === 'number' && entry.start_delay >= 0, `${stage.id} wave ${wi + 1} entry ${ei} valid start_delay`);
      if (!byRole.has(role)) byRole.set(role, []);
      byRole.get(role).push(entry.start_delay);
    }
    for (const [role, sds] of byRole.entries()) {
      assert.equal(Math.min(...sds), 0, `${stage.id} wave ${wi + 1} role ${role} normalized to 0`);
      const sorted = sds.slice().sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        assert(Math.round((sorted[i] - sorted[i - 1]) * 1000) >= 500, `${stage.id} wave ${wi + 1} role ${role} intra-role gap >= 0.5s`);
      }
    }
    const tankers = byRole.get('tanker');
    const followers = [...(byRole.get('ranger') || []), ...(byRole.get('fast') || [])];
    if (tankers && followers.length) {
      assert(Math.min(...tankers) <= Math.min(...followers), `${stage.id} wave ${wi + 1} tanker does not start after follower`);
    }
  }
}
assert.equal(arc15Stages, 50);
assert.equal(arc15Waves, 985);

// 3. Cross-check c239_arc1..5_migration.json matches stages.json 1:1 on interval and start_delay.
const stageMap = new Map(stages.map((s) => [s.id, s]));
for (let arcNum = 1; arcNum <= 5; arcNum++) {
  const migration = read(`c239_arc${arcNum}_migration`);
  assert.equal(migration.stages.length, 10);
  for (const mStage of migration.stages) {
    const src = stageMap.get(mStage.id);
    assert(src, `Missing source stage ${mStage.id}`);
    assert.equal(mStage.waves.length, src.waves.length);
    for (const [wi, mWave] of mStage.waves.entries()) {
      const sWave = src.waves[wi];
      assert.equal(mWave.entries.length, sWave.entries.length);
      for (const [ei, mEntry] of mWave.entries.entries()) {
        const sEntry = sWave.entries[ei];
        assert.equal(mEntry.interval, sEntry.interval, `${mStage.id} W${wi + 1} E${ei} interval parity`);
        assert.equal(mEntry.start_delay, sEntry.start_delay, `${mStage.id} W${wi + 1} E${ei} start_delay parity`);
      }
    }
  }
}

console.log(`PASS C279 campaign_spawn_pacing: ${arc15Stages} stages, ${arc15Waves} waves, 5 C239 migrations verified`);
