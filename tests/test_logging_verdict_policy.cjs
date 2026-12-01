const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];

const classify=get('classifyMatchSanityVerdict');
const sanitize=get('sanitizeMatchVerdictClientResponse');
const buildReceipt=get('buildMatchVerdictReceipt');
const hardList=get('COMBAT_SANITY_HARD_VIOLATIONS');
const softList=get('COMBAT_SANITY_SOFT_FLAGS');

vm.runInContext('Math.random=function(){throw Error("Unexpected RNG")}', context);

// 1. Hard vs soft classification & fail-closed unknown codes; hard violations never downgrade to flagged.
assert(hardList.includes('HASH_CHAIN_BROKEN') && hardList.includes('TIME_TOO_SHORT'));
assert(softList.includes('TIME_MISMATCH') && softList.includes('GOLD_SPIKE'));
const acc = classify([]);
assert.equal(acc.decision, 'accepted');
assert.equal(acc.allow_reward, true);

const softOnly = classify(['GOLD_SPIKE', 'TIME_MISMATCH', 'GOLD_SPIKE']);
assert.equal(softOnly.decision, 'flagged');
assert.equal(softOnly.allow_reward, true);
assert.equal(softOnly.manual_review, true);
assert.deepEqual(clone(softOnly.reason_codes), ['GOLD_SPIKE', 'TIME_MISMATCH']);

const hardMixed = classify(['GOLD_SPIKE', 'DMG_MAX_HIT'], {daily_rejected_count: 99, daily_flag_threshold: 3});
assert.equal(hardMixed.decision, 'rejected');
assert.equal(hardMixed.allow_reward, false);
assert.equal(hardMixed.manual_review, false);

const unknownFailClosed = classify(['UNKNOWN_CUSTOM_REASON']);
assert.equal(unknownFailClosed.decision, 'rejected');
assert.equal(unknownFailClosed.allow_reward, false);
checks.push('hard_vs_soft_classification_and_no_hard_downgrade');

// 2. Daily rejected count promotes empty-reason soft-flagged only when no hard violation exists; shadow isolates observation from enforcement.
const thresholdFlag = classify([], {daily_rejected_count: 3, daily_flag_threshold: 3});
assert.equal(thresholdFlag.decision, 'flagged');
assert.equal(thresholdFlag.allow_reward, true);

const shadowHard = classify(['HASH_CHAIN_BROKEN'], {enforcement_mode: 'shadow'});
assert.equal(shadowHard.decision, 'accepted');
assert.equal(shadowHard.enforcement_decision, 'accepted');
assert.equal(shadowHard.observed_verdict, 'rejected_candidate');
assert.equal(shadowHard.allow_reward, true);
checks.push('daily_threshold_and_shadow_observation_separation');

// 3. Client response redaction hides reason codes and internal thresholds across rejected/flagged/accepted.
const rejClient = sanitize('rejected', {success: true, gold: 100});
assert.equal(rejClient.success, false);
assert.equal(rejClient.code, 'MATCH_SETTLEMENT_REJECTED');
assert(!JSON.stringify(rejClient).includes('HASH_CHAIN_BROKEN'));
assert(!JSON.stringify(rejClient).includes('reason_codes'));
assert(!JSON.stringify(rejClient).includes('threshold'));

const dirtyPayload = {
 success: true, match_session_id: 'm1', gold: 180,
 reason_codes: ['GOLD_SPIKE'], reason_detail: {limit: 100}, thresholds: {gold: 100},
 observed_verdict: 'flagged', enforcement_decision: 'accepted', hard_violations: [], soft_flags: ['GOLD_SPIKE'],
 shadow: true, manual_review: true,
};
const cleanFlagged = sanitize('flagged', dirtyPayload);
assert.equal(cleanFlagged.success, true);
assert.equal(cleanFlagged.gold, 180);
for (const secretKey of ['reason_codes', 'reason_detail', 'thresholds', 'observed_verdict', 'enforcement_decision', 'hard_violations', 'soft_flags', 'shadow', 'manual_review']) {
 assert.equal(Object.prototype.hasOwnProperty.call(cleanFlagged, secretKey), false);
}
checks.push('client_response_never_leaks_reason_codes_or_thresholds');

// 4. Verdict receipts stored for accepted, flagged, and rejected; rejected forbids non-empty asset deltas.
const hash64 = 'a'.repeat(64);
const rAcc = buildReceipt({match_id: 'm1', rule_version: 'campaign-v3:1:catalog-v1', report_hash: hash64, decision: 'accepted', reason_codes: [], asset_deltas: [{asset: 'gold', delta: 100}], settled_at_ms: 1000});
assert.equal(rAcc.reward_granted, true);
assert.equal(rAcc.asset_deltas.length, 1);

const rFlag = buildReceipt({match_id: 'm2', rule_version: 'campaign-v3:1:catalog-v1', report_hash: hash64, decision: 'flagged', reason_codes: ['GOLD_SPIKE'], asset_deltas: [{asset: 'gold', delta: 100}], settled_at_ms: 2000});
assert.equal(rFlag.reward_granted, true);
assert.deepEqual(clone(rFlag.reason_codes), ['GOLD_SPIKE']);

const rRej = buildReceipt({match_id: 'm3', rule_version: 'campaign-v3:1:catalog-v1', report_hash: hash64, decision: 'rejected', reason_codes: ['HASH_CHAIN_BROKEN'], asset_deltas: [], settled_at_ms: 3000});
assert.equal(rRej.reward_granted, false);
assert.deepEqual(clone(rRej.asset_deltas), []);

assert.throws(() => buildReceipt({match_id: 'm3', rule_version: 'campaign-v3:1:catalog-v1', report_hash: hash64, decision: 'rejected', reason_codes: ['HASH_CHAIN_BROKEN'], asset_deltas: [{asset: 'gold', delta: 1}]}), /REJECTED_REWARD/);
checks.push('verdict_receipts_for_all_three_states_and_rejected_reward_guard');

const report = {
 status: 'PASS',
 scope: 'verdict policy classification, client error/threshold redaction and receipt construction (G2.11)',
 checks,
 artifact_sha256: Object.fromEntries(
  ['nakama/data/modules/build/resource_rpc.js', 'nakama/data/modules/resource_rpc.ts',
   'docs/C277_MATCH_TIMING_AND_VERDICT.md', 'tests/test_logging_verdict_policy.cjs']
   .map(name => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])
 ),
};
const output = process.argv.indexOf('--output');
if (output >= 0) fs.writeFileSync(path.resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + '\n');
console.log('PASS verdict policy: ' + checks.length + ' groups');
