const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/server_context.js'), 'utf8');
const context = vm.createContext({ parseJsonb: (value) => value });
vm.runInContext(code, context);
const verify = vm.runInContext('verifyThienDaoFinishReport', context);
const initial = vm.runInContext('thienDaoRngInitial', context);
const next = vm.runInContext('thienDaoRngNext', context);
const fightId = '00000000-0c30-8000-0000-000000000000';
const seed = parseInt(fightId.replace(/-/g, '').slice(0, 13), 16);
assert.equal(seed, 0xc308);
assert.equal(initial(seed), seed);
assert.equal(next(initial(seed, 0x9e3779b9)), 1163161121);
const snapshot = {
  hero_definition: { skill_pool: [] },
  arena_build: { attributes: { atk: 100, hp: 1000 } },
  boss_attributes: { hp: 1000, def: 0 },
  boss_combat: {
    arena: { world_size: [1080, 1920] }, arena_duration_seconds: 180, skill_level: 1,
    skills: [{ slot: 's0', levels: [{ cooldown_ms: 1500 }] }],
  },
};
const report = {
  schema_version: 3, boss_rng_version: 'xorshift32_v1', boss_rng_seed: seed,
  result: 'timeout', claimed_damage: 0, elapsed_ms: 1000, boss_hp_end: 1000, player_hp_end: 1000, events: [],
  hero_hp_trace: [{ t_ms: 0, hp: 1000, max_hp: 1000 }], boss_hit_trace: [],
  hero_dodge_rng_draw_count: 0, hero_dodge_rng_state: String(initial(seed, 0xc2b2ae35)),
  boss_dodge_rng_draw_count: 0, boss_dodge_rng_state: String(initial(seed, 0x27d4eb2f)),
  hero_dodge_trace: [], boss_dodge_trace: [],
  damage_attempt_trace: [],
  input_trace: [{ kind: 'position', t_ms: 0, x: 500, y: 800 }],
  boss_cast_trace: [{ t_ms: 500, slot: 's0', x: 700, y: 800,
    target_x: 500, target_y: 800, rng_draw_count: 5, rng_state: '703727525' }],
};
const fight = { fight_id: fightId, snapshot };
assert.deepEqual(Array.from(verify(fight, report).reasonCodes), ['ZERO_DAMAGE']);
const heroDodgeState = next(initial(seed, 0xc2b2ae35));
const heroDodgeEntry = { t_ms: 400, rate: 0.6, dodged: heroDodgeState / 4294967296 < 0.6,
  rng_draw_count: 1, rng_state: String(heroDodgeState) };
const heroDodgeReport = { ...report, hero_dodge_rng_draw_count: 1,
  hero_dodge_rng_state: String(heroDodgeState),
  hero_dodge_trace: [{ ...heroDodgeEntry, attempt_index: 1 }],
  damage_attempt_trace: [{ t_ms: 400, defender: 'hero', attacker: 'boss', attempt_index: 1,
    raw_damage: 10, damage_type: 'normal', crit_damage_bonus: 0, defense_ignore_pct: 0,
    attack_element: 'neutral', is_dot: false, pre_hp: 1000, post_hp: 1000,
    outcome: heroDodgeEntry.dodged ? 'dodge' : 'resolved', critical: false }] };
assert.deepEqual(Array.from(verify(fight, heroDodgeReport).reasonCodes), ['ZERO_DAMAGE']);
assert.deepEqual(Array.from(verify(fight, { ...heroDodgeReport,
  hero_dodge_trace: [{ ...heroDodgeReport.hero_dodge_trace[0], dodged: !heroDodgeEntry.dodged }],
}).reasonCodes), ['INVALID_DODGE_RNG_TRACE']);
assert.deepEqual(Array.from(verify(fight, { ...report, boss_dodge_rng_state: '1',
}).reasonCodes), ['INVALID_DODGE_RNG_TRACE']);
assert.deepEqual(Array.from(verify(fight, { ...report,
  boss_cast_trace: [{ ...report.boss_cast_trace[0], rng_state: '703727526' }],
}).reasonCodes), ['INVALID_BOSS_RNG_STATE']);
assert.deepEqual(Array.from(verify(fight, { ...report,
  boss_cast_trace: [{ ...report.boss_cast_trace[0], rng_draw_count: 6 }],
}).reasonCodes), ['INVALID_BOSS_RNG_STATE']);
assert.deepEqual(Array.from(verify(fight, { ...report,
  boss_cast_trace: [{ ...report.boss_cast_trace[0], rng_draw_count: 10001 }],
}).reasonCodes), ['INVALID_BOSS_CAST_TRACE']);
const hitReport = { ...report, claimed_damage: 42, boss_hp_end: 958,
  damage_attempt_trace: [{ t_ms: 500, defender: 'boss', attacker: 'hero', attempt_index: 1,
    raw_damage: 75, damage_type: 'basic', crit_damage_bonus: 0, defense_ignore_pct: 0,
    attack_element: 'neutral', is_dot: false, pre_hp: 1000, post_hp: 958,
    outcome: 'resolved', critical: false }],
  input_trace: [...report.input_trace, { kind: 'basic', t_ms: 500, basic_index: 1,
    x: 500, y: 800, target_x: 700, target_y: 800 }],
  events: [{ t_ms: 500, actor: 'hero', target: 'boss', action_id: 'basic',
    basic_index: 1, cast_index: 0, damage: 42, pre_local_hp: 1000, post_local_hp: 958,
    critical: false, crit_rng_draw_count: 1, crit_rng_state: '1163161121' }],
};
assert.deepEqual(Array.from(verify(fight, hitReport).reasonCodes), ['REPLAY_PENDING']);
assert.deepEqual(Array.from(verify(fight, { ...hitReport,
  damage_attempt_trace: [{ ...hitReport.damage_attempt_trace[0], raw_damage: 76 }],
}).reasonCodes), ['INVALID_BASIC_RAW_DAMAGE']);
assert.deepEqual(Array.from(verify(fight, { ...hitReport, damage_attempt_trace: [],
}).reasonCodes), ['INVALID_BASIC_ATTACK_TRACE']);
const bossCritState = next(initial(seed, 0x85ebca6b));
const bossHitReport = { ...report, player_hp_end: 900,
  damage_attempt_trace: [{ t_ms: 600, defender: 'hero', attacker: 'boss', attempt_index: 1,
    raw_damage: 100, damage_type: 'normal', crit_damage_bonus: 0, defense_ignore_pct: 0,
    attack_element: 'neutral', is_dot: false, pre_hp: 1000, post_hp: 900,
    outcome: 'resolved', critical: false }],
  hero_hp_trace: [...report.hero_hp_trace, { t_ms: 600, hp: 900, max_hp: 1000 }],
  boss_hit_trace: [{ t_ms: 600, damage_kind: 'normal', pre_local_hp: 1000,
    post_local_hp: 900, critical: false, crit_rng_draw_count: 1,
    crit_rng_state: String(bossCritState) }] };
assert.deepEqual(Array.from(verify(fight, bossHitReport).reasonCodes), ['ZERO_DAMAGE']);
assert.deepEqual(Array.from(verify(fight, { ...bossHitReport,
  hero_hp_trace: [{ t_ms: 0, hp: 999, max_hp: 999 }, bossHitReport.hero_hp_trace[1]],
}).reasonCodes), ['INVALID_HERO_HP_TRACE']);
assert.deepEqual(Array.from(verify(fight, { ...bossHitReport,
  boss_hit_trace: [{ ...bossHitReport.boss_hit_trace[0], crit_rng_state: String(bossCritState + 1) }],
}).reasonCodes), ['INVALID_BOSS_CRIT_TRACE']);
assert.deepEqual(Array.from(verify(fight, { ...bossHitReport,
  hero_hp_trace: report.hero_hp_trace,
}).reasonCodes), ['INVALID_HERO_HP_TRACE']);
assert.deepEqual(Array.from(verify(fight, { ...hitReport,
  events: [{ ...hitReport.events[0], crit_rng_state: '1163161122' }],
}).reasonCodes), ['INVALID_HERO_CRIT_TRACE']);
console.log('PASS C308 boss RNG: Godot/Node five-draw vector, state and draw-count forgery rejected');
