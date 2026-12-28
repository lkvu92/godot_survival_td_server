const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];

const sha256=get('sanitySha256Hex');
const decode=get('decodeMatchWaveCounters');
const hashChain=get('computeWaveHashChain');
const evalTiming=get('evaluateMatchTimingAndContinuity');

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

// 1. Pure ES2017 SHA-256 parity with Node crypto (ASCII, empty, multibyte Vietnamese UTF-8, surrogate emoji).
for (const sample of ['', 'abc', 'c277-wave-chain-v1:match-123', 'Thông Thiên Lộ — Đạo hữu! 🔥']) {
 const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
 assert.equal(sha256(sample), expected);
}
checks.push('pure_sha256_matches_node_crypto_utf8');

// 2. TIME_TOO_SHORT checks both total_game_ms and scaled wall_time_ms on win.
const rows20s = [
 {kills: 3, spawns: 3, dmg_total: 300, dmg_max_hit: 100, gold_gain: 50, start_ms: 0, end_ms: 10000, casts: [1]},
 {kills: 3, spawns: 3, dmg_total: 300, dmg_max_hit: 100, gold_gain: 50, start_ms: 10000, end_ms: 20000, casts: [2]},
];
const env20s = encodeWaveCounters(rows20s, 1);
assert.deepEqual(clone(evalTiming({
 match_id: 'm1', wave_counters: env20s, won: true, wall_time_ms: 12000, min_win_duration_ms: 20000, max_time_scale: 2.0,
})), {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});

assert.deepEqual(clone(evalTiming({
 match_id: 'm1', wave_counters: env20s, won: true, wall_time_ms: 12000, min_win_duration_ms: 20001, max_time_scale: 2.0,
})), {version: 1, verdict: 'flagged', reason_codes: ['TIME_TOO_SHORT'], server_reward_uses_client_gold: false});

assert.deepEqual(clone(evalTiming({
 match_id: 'm1', wave_counters: env20s, won: true, wall_time_ms: 5000, min_win_duration_ms: 20000, max_time_scale: 2.0, clock_skew_ms: 5000,
})), {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});

assert.deepEqual(clone(evalTiming({
 match_id: 'm1', wave_counters: env20s, won: true, wall_time_ms: 4999, min_win_duration_ms: 20000, max_time_scale: 2.0, clock_skew_ms: 5000,
})), {version: 1, verdict: 'flagged', reason_codes: ['TIME_MISMATCH', 'TIME_TOO_SHORT'], server_reward_uses_client_gold: false});
checks.push('time_too_short_checks_game_time_and_scaled_wall_time');

// 3. TIME_MISMATCH respects 2x default vs 3x VIP speed and long pause/resume windows.
// Pause of 600s leaves wall_time=610s >> game_time=20s -> valid.
assert.deepEqual(clone(evalTiming({
 match_id: 'm2', wave_counters: env20s, won: true, wall_time_ms: 610000, pause_ms: 600000, min_win_duration_ms: 20000, max_time_scale: 2.0,
})), {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});

// Active wall=5000ms + clock_skew=1000ms -> 6000ms. At 2x max game_ms=12000 (20000 flagged); at 3x (allow_speed_3x) max=18000 (20000 flagged, 18000 accepted).
const env18s = encodeWaveCounters([
 {kills: 2, spawns: 2, dmg_total: 200, dmg_max_hit: 100, gold_gain: 20, start_ms: 0, end_ms: 18000, casts: [1]},
], 1);
assert.deepEqual(clone(evalTiming({
 match_id: 'm3', wave_counters: env18s, won: true, wall_time_ms: 5000, clock_skew_ms: 1000,
})), {version: 1, verdict: 'flagged', reason_codes: ['TIME_MISMATCH'], server_reward_uses_client_gold: false});
assert.deepEqual(clone(evalTiming({
 match_id: 'm3', wave_counters: env18s, won: true, wall_time_ms: 5000, clock_skew_ms: 1000, allow_speed_3x: true,
})), {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});
checks.push('time_mismatch_handles_pause_resume_and_vip_3x_time_scale');

// 4. Wave hash chain & checkpoint verification detects any tampering.
const chain = hashChain('m4', decode(env20s));
assert.equal(chain.hashes.length, 2);
assert.equal(chain.final_hash, chain.hashes[1]);
assert.deepEqual(clone(evalTiming({
 match_id: 'm4', wave_counters: env20s, won: true, wall_time_ms: 15000,
 wave_hashes: chain.hashes, final_hash: chain.final_hash,
 checkpoint_wave_index: 0, checkpoint_hash: chain.hashes[0],
})), {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});

const tamperedHash = chain.hashes[1].slice(0, -1) + (chain.hashes[1].endsWith('0') ? '1' : '0');
assert.deepEqual(clone(evalTiming({
 match_id: 'm4', wave_counters: env20s, won: true, wall_time_ms: 15000,
 wave_hashes: [chain.hashes[0], tamperedHash], final_hash: chain.final_hash,
})), {version: 1, verdict: 'flagged', reason_codes: ['HASH_CHAIN_BROKEN'], server_reward_uses_client_gold: false});

assert.deepEqual(clone(evalTiming({
 match_id: 'm4', wave_counters: env20s, won: true, wall_time_ms: 15000,
 checkpoint_wave_index: 0, checkpoint_hash: chain.hashes[1],
})), {version: 1, verdict: 'flagged', reason_codes: ['HASH_CHAIN_BROKEN'], server_reward_uses_client_gold: false});
checks.push('wave_hash_chain_and_checkpoint_detect_tampering');

// 5. GOLD_SPIKE check and server_reward_uses_client_gold invariant + deterministic no-RNG & input validation.
const goldInput = {
 match_id: 'm5', wave_counters: env20s, won: true, wall_time_ms: 15000,
 max_stage_bounty: 99, max_gold_multiplier: 1.0,
};
const before = JSON.stringify(goldInput);
vm.runInContext('Math.random=function(){throw Error("Unexpected RNG")}', context);
const goldVerdict = evalTiming(goldInput);
assert.deepEqual(clone(goldVerdict), {version: 1, verdict: 'flagged', reason_codes: ['GOLD_SPIKE'], server_reward_uses_client_gold: false});
assert.equal(goldVerdict.server_reward_uses_client_gold, false);
assert.equal(JSON.stringify(goldInput), before);
assert.deepEqual(clone(evalTiming({...goldInput, max_stage_bounty: 100})),
 {version: 1, verdict: 'accepted', reason_codes: [], server_reward_uses_client_gold: false});
assert.throws(() => evalTiming({match_id: '', wave_counters: env20s, wall_time_ms: 1000}), /MATCH_TIMING_INPUT_INVALID/);
assert.throws(() => evalTiming({match_id: 'm5', wave_counters: env20s, wall_time_ms: -1}), /MATCH_TIMING_INPUT_INVALID/);
checks.push('gold_spike_server_reward_flag_deterministic_and_input_validation');

const report = {
 status: 'PASS',
 scope: 'pure timing, pause/resume, time_scale, hash-chain continuity and server gold invariance (G2.09)',
 checks,
 artifact_sha256: Object.fromEntries(
  ['nakama/data/modules/build/resource_rpc.js', 'nakama/data/modules/resource_rpc.ts',
   'tests/fixtures/C277_MATCH_TIMING_AND_VERDICT.md', 'tests/test_logging_match_timing_continuity.cjs']
   .map(name => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])
 ),
};
const output = process.argv.indexOf('--output');
if (output >= 0) fs.writeFileSync(path.resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + '\n');
console.log('PASS match timing continuity: ' + checks.length + ' groups');
