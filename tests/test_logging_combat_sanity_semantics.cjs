const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];

const decode=get('decodeMatchWaveCounters');
const validate=get('validateMatchWaveCounters');
const observe=get('observeCampaignWaveCounters');
const evaluate=get('evaluateCombatSanitySemantics');

function encodeWaveCounters(rows, skillSlots) {
 const stride = 9 + skillSlots;
 const buf = Buffer.alloc(rows.length * stride * 4);
 rows.forEach((row, rIdx) => {
  const base = rIdx * stride;
  const fixed = [
   row.kills || 0,
   row.spawns || 0,
   row.dmg_total || 0,
   row.dmg_max_hit || 0,
   row.gold_gain || 0,
   row.hp_lost || 0,
   row.leaks || 0,
   row.start_ms || 0,
   row.end_ms || 0,
  ];
  fixed.forEach((v, cIdx) => buf.writeUInt32LE(v, (base + cIdx) * 4));
  const casts = row.casts || [];
  for (let s = 0; s < skillSlots; s++) {
   buf.writeUInt32LE(casts[s] || 0, (base + 9 + s) * 4);
  }
 });
 return {version: 1, wave_count: rows.length, skill_slots: skillSlots, rows_b64: buf.toString('base64')};
}

// 1. Decode all 9 fixed fields + skill casts and preserve validateMatchWaveCounters / observeCampaignWaveCounters compatibility.
const sampleRows = [
 {kills: 3, spawns: 4, dmg_total: 320, dmg_max_hit: 150, gold_gain: 30, hp_lost: 0, leaks: 0, start_ms: 100, end_ms: 5100, casts: [2, 1]},
 {kills: 5, spawns: 4, dmg_total: 480, dmg_max_hit: 180, gold_gain: 50, hp_lost: 15, leaks: 1, start_ms: 5200, end_ms: 10200, casts: [3, 1]},
];
const env1 = encodeWaveCounters(sampleRows, 2);
const decoded1 = decode(env1);
assert.equal(decoded1.version, 1);
assert.equal(decoded1.waves.length, 2);
assert.deepEqual(clone(decoded1.waves[0]), sampleRows[0]);
assert.deepEqual(clone(decoded1.waves[1]), sampleRows[1]);
assert.deepEqual(clone(decoded1.totals), {
 waves: 2, skills: 2, kills: 8, spawns: 8, dmg_total: 800, dmg_max_hit: 180,
 gold_gain: 80, hp_lost: 15, leaks: 1, active_wave_ms: 10000, total_game_ms: 10100, casts: [5, 2]
});
assert.deepEqual(clone(validate(env1)), {waves: 2, skills: 2, kills: 8});
assert.deepEqual(clone(observe({wave_inputs:{document:{waves:[{},{}]}}}, {won:true, killed_enemies:8}, validate(env1))), {version:1, verdict:'accepted', reason_codes:[]});
assert.deepEqual(clone(observe({wave_inputs:{document:{waves:[{},{}]}}}, {won:true, killed_enemies:7}, validate(env1))), {version:1, verdict:'flagged', reason_codes:['KILL_TOTAL_MISMATCH']});
checks.push('decode_match_wave_counters_preserves_legacy_validator_and_observer_parity');

// 2. Overkill/clamp & DMG_MAX_HIT (+1 rounding tolerance allowed, +2 flagged).
const maxHitBase = {
 mode: 'campaign',
 wave_counters: encodeWaveCounters([{kills: 2, spawns: 2, dmg_total: 201, dmg_max_hit: 100, start_ms: 0, end_ms: 4000}], 0),
 max_enemy_hp: 100,
};
assert.deepEqual(clone(evaluate(maxHitBase)), {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
assert.deepEqual(clone(evaluate({...maxHitBase, wave_counters: encodeWaveCounters([{kills: 2, spawns: 2, dmg_total: 201, dmg_max_hit: 101, start_ms: 0, end_ms: 4000}], 0)})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
assert.deepEqual(clone(evaluate({...maxHitBase, wave_counters: encodeWaveCounters([{kills: 2, spawns: 2, dmg_total: 202, dmg_max_hit: 102, start_ms: 0, end_ms: 4000}], 0)})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['DMG_MAX_HIT']});
checks.push('overkill_clamp_and_dmg_max_hit_rounding_boundary');

// 3. Backlog enemies killed in later wave & cumulative kill check vs KILLS_EXCEED_SPAWN.
const backlogCounters = encodeWaveCounters([
 {kills: 1, spawns: 4, dmg_total: 100, dmg_max_hit: 100, start_ms: 0, end_ms: 3000},
 {kills: 7, spawns: 4, dmg_total: 700, dmg_max_hit: 100, start_ms: 3100, end_ms: 7000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: backlogCounters, wave_scheduled_spawns: [4, 4], total_scheduled_spawns: 8})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
const midOverflowCounters = encodeWaveCounters([
 {kills: 5, spawns: 4, dmg_total: 500, dmg_max_hit: 100, start_ms: 0, end_ms: 3000},
 {kills: 2, spawns: 4, dmg_total: 200, dmg_max_hit: 100, start_ms: 3100, end_ms: 7000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: midOverflowCounters, wave_scheduled_spawns: [4, 4], total_scheduled_spawns: 8})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['KILLS_EXCEED_SPAWN']});
checks.push('cross_wave_backlog_kills_allowed_when_cumulative_invariant_holds');

// 4. Summon budget grants extra kill room and flags excess above summon_budget.
const summonCounters = encodeWaveCounters([
 {kills: 6, spawns: 4, dmg_total: 600, dmg_max_hit: 100, start_ms: 0, end_ms: 4000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: summonCounters, wave_scheduled_spawns: [4], total_scheduled_spawns: 4, summon_budget: 2})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: summonCounters, wave_scheduled_spawns: [4], total_scheduled_spawns: 4, summon_budget: 1})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['KILLS_EXCEED_SPAWN']});
checks.push('summon_budget_bounds_extra_kills');

// 5. AoE/re-hit & boss healing budget within max_enemy_hp_total + enemy_heal_budget + kills.
const healCounters = encodeWaveCounters([
 {kills: 2, spawns: 2, dmg_total: 552, dmg_max_hit: 150, start_ms: 0, end_ms: 5000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: healCounters, max_enemy_hp_total: 400, enemy_heal_budget: 150})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: healCounters, max_enemy_hp_total: 400, enemy_heal_budget: 149})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['DMG_TOTAL']});
checks.push('aoe_dot_and_enemy_heal_budget_bound_dmg_total');

// 6. Cumulative DMG_TOO_LOW check and bypass when has_hp_bypass_execute=true.
const lowDmgCounters = encodeWaveCounters([
 {kills: 5, spawns: 5, dmg_total: 994, dmg_max_hit: 200, start_ms: 0, end_ms: 5000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: lowDmgCounters, killed_enemy_hp_min_total: 1000})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['DMG_TOO_LOW']});
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: lowDmgCounters, killed_enemy_hp_min_total: 1000, has_hp_bypass_execute: true})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
const roundedOkCounters = encodeWaveCounters([
 {kills: 5, spawns: 5, dmg_total: 995, dmg_max_hit: 200, start_ms: 0, end_ms: 5000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: roundedOkCounters, killed_enemy_hp_min_total: 1000})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
checks.push('cumulative_dmg_too_low_and_hp_bypass_execute_toggle');

// 7. Player heal / shield / dodge keeps hp_lost=0 valid and accepted.
const zeroHpLossCounters = encodeWaveCounters([
 {kills: 4, spawns: 4, dmg_total: 400, dmg_max_hit: 100, hp_lost: 0, start_ms: 0, end_ms: 5000},
], 0);
assert.deepEqual(clone(evaluate({mode: 'campaign', wave_counters: zeroHpLossCounters, max_enemy_hp: 100, max_enemy_hp_total: 400, killed_enemy_hp_min_total: 400})),
 {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
checks.push('player_heal_and_shield_zero_hp_loss_never_rejected');

// 8. CDR floor 0.35, charge_bonus, and SKILL_CD_VIOLATION detection.
// 10.5s match, base CD 10s, cdr_floor 0.35 -> effective_cd = 3.5s -> floor(10.5/3.5)+1 = 4 casts allowed; +2 charge_bonus -> 6 casts allowed.
const cdOkCounters = encodeWaveCounters([
 {kills: 2, spawns: 2, dmg_total: 200, dmg_max_hit: 100, start_ms: 0, end_ms: 10500, casts: [4, 6]},
], 2);
assert.deepEqual(clone(evaluate({
 mode: 'campaign', wave_counters: cdOkCounters, skill_min_cooldowns_sec: [10, 10], skill_charge_bonuses: [0, 2],
})), {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
const cdViolationCounters = encodeWaveCounters([
 {kills: 2, spawns: 2, dmg_total: 200, dmg_max_hit: 100, start_ms: 0, end_ms: 10500, casts: [5, 6]},
], 2);
assert.deepEqual(clone(evaluate({
 mode: 'campaign', wave_counters: cdViolationCounters, skill_min_cooldowns_sec: [10, 10], skill_charge_bonuses: [0, 2],
})), {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['SKILL_CD_VIOLATION']});
// Stackable CDR override (0.1 floor from Player.get_skill_cooldown_multiplier) permits 11 casts in 10.5s for base 10s (effective 1.0s).
const cdStackedCounters = encodeWaveCounters([
 {kills: 2, spawns: 2, dmg_total: 200, dmg_max_hit: 100, start_ms: 0, end_ms: 10500, casts: [11, 1]},
], 2);
assert.deepEqual(clone(evaluate({
 mode: 'campaign', wave_counters: cdStackedCounters, cdr_floor: 0.1, skill_min_cooldowns_sec: [10, 10],
})), {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
checks.push('cooldown_reduction_floor_charge_bonus_and_skill_cd_violation');

// 9. Mode differentiation: trial_tower & tribulation return not_applicable for campaign wave envelope.
for (const mode of ['trial_tower', 'tribulation']) {
 assert.deepEqual(clone(evaluate({mode, wave_counters: cdViolationCounters, max_enemy_hp: 10})),
  {version: 1, mode, verdict: 'not_applicable', reason_codes: []});
}
assert.deepEqual(clone(evaluate({mode: 'campaign', won: true, expected_wave_count: 3, wave_counters: env1})),
 {version: 1, mode: 'campaign', verdict: 'flagged', reason_codes: ['WAVE_COUNT_MISMATCH']});
checks.push('mode_differentiation_and_wave_count_mismatch');

// 10. Deterministic without RNG and does not mutate caller inputs.
const inputSnapshot = {
 mode: 'campaign',
 wave_counters: env1,
 won: true,
 expected_wave_count: 2,
 wave_scheduled_spawns: [4, 4],
 total_scheduled_spawns: 8,
 max_enemy_hp: 180,
 max_enemy_hp_total: 800,
 killed_enemy_hp_min_total: 800,
 skill_min_cooldowns_sec: [5, 5],
 skill_charge_bonuses: [0, 0],
};
const beforeJson = JSON.stringify(inputSnapshot);
vm.runInContext('Math.random=function(){throw Error("Unexpected RNG")}', context);
const verdict1 = evaluate(inputSnapshot);
assert.deepEqual(clone(verdict1), {version: 1, mode: 'campaign', verdict: 'accepted', reason_codes: []});
assert.equal(JSON.stringify(inputSnapshot), beforeJson);
assert.throws(() => evaluate(null), /MATCH_SANITY_INPUT_INVALID/);
assert.throws(() => evaluate({...inputSnapshot, cdr_floor: 0}), /MATCH_SANITY_INPUT_INVALID/);
checks.push('deterministic_no_rng_and_immutable_inputs');

const report = {
 status: 'PASS',
 scope: 'pure combat sanity semantics (G2.08); server-owned thresholds and public mode routing tested separately',
 checks,
 artifact_sha256: Object.fromEntries(
  ['nakama/data/modules/build/resource_rpc.js', 'nakama/data/modules/resource_rpc.ts',
   'docs/C277_COMBAT_SANITY_SEMANTICS.md', 'tests/test_logging_combat_sanity_semantics.cjs']
   .map(name => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])
 ),
 not_covered: ['wall/game time & time_scale (G2.09)', 'in-run card offer/seed validation (G2.10)', 'public shadow traffic calibration (G2.13)'],
};
const output = process.argv.indexOf('--output');
if (output >= 0) fs.writeFileSync(path.resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + '\n');
console.log('PASS combat sanity semantics: ' + checks.length + ' groups');
