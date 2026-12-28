const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];

const deriveOffer=get('deriveMatchChoiceOffer');
const evalChoices=get('evaluateMatchProgressionChoices');
const combatRules=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8')).combat_leveling;

// 1. Deterministic offer generation per seed, offer_seq, reroll_count & sorted pool without RNG.
vm.runInContext('Math.random=function(){throw Error("Unexpected RNG")}', context);
const poolA=['skill_a','skill_b','skill_c','skill_d','skill_e'];
const offer1=deriveOffer('seed-xyz', 1, 0, poolA, 3);
const offer1Reversed=deriveOffer('seed-xyz', 1, 0, poolA.slice().reverse(), 3);
assert.deepEqual(clone(offer1), clone(offer1Reversed));
assert.equal(offer1.length, 3);
assert.equal(new Set(offer1).size, 3);
const offerReroll=deriveOffer('seed-xyz', 1, 1, poolA, 3);
assert.equal(offerReroll.length, 3);
assert.notEqual(JSON.stringify(offer1), JSON.stringify(offerReroll));
checks.push('deterministic_offer_derivation_per_seed_seq_reroll');

// 2. Valid multi-choice run using frozen combat_leveling curve (25 + 35 = 60 EXP -> level 3 -> 2 earned choices).
const skillPool={
 skill_a: {max_level: 3, initial_level: 0, min_wave: 1},
 skill_b: {max_level: 2, initial_level: 0, min_wave: 1},
 skill_c: {max_level: 2, initial_level: 0, min_wave: 1},
 skill_d: {max_level: 2, initial_level: 0, min_wave: 1},
 skill_late: {max_level: 2, initial_level: 0, min_wave: 4},
};
const step1Offer = deriveOffer('run-seed-1', 1, 0, ['skill_a','skill_b','skill_c','skill_d'], 3);
const step2Offer = deriveOffer('run-seed-1', 2, 1, ['skill_a','skill_b','skill_c','skill_d','skill_late'], 3);
const validChoices = [
 {offer_seq: 1, wave_index: 2, skill_id: step1Offer[0], reroll_count: 0},
 {offer_seq: 2, wave_index: 4, skill_id: step2Offer[0], reroll_count: 1},
];
const validInput = {
 seed: 'run-seed-1', combat_leveling: combatRules, total_wave_exp: 60, wave_count: 5,
 skill_pool: skillPool, offer_size: 3, max_ad_rerolls: 1, choices: validChoices,
};
const before = JSON.stringify(validInput);
const validResult = evalChoices(validInput);
assert.equal(validResult.verdict, 'accepted');
assert.deepEqual(clone(validResult.reason_codes), []);
assert.equal(validResult.earned_choices, 2);
assert.equal(validResult.used_choices, 2);
assert.equal(JSON.stringify(validInput), before);
checks.push('valid_progression_choices_with_frozen_combat_leveling_and_reroll');

// 3. Budget and reroll limit enforcement.
const overBudget = evalChoices({...validInput, total_wave_exp: 25}); // only 1 earned choice
assert.equal(overBudget.verdict, 'flagged');
assert(overBudget.reason_codes.includes('PROGRESSION_BUDGET_EXCEEDED'));

const overReroll = evalChoices({...validInput, max_ad_rerolls: 0});
assert.equal(overReroll.verdict, 'flagged');
assert(overReroll.reason_codes.includes('PROGRESSION_REROLL_EXCEEDED'));
checks.push('progression_budget_and_reroll_limits');

// 4. Wave milestone, max-level & catalog lock detection (SKILL_LOCKED) and wave order enforcement.
const earlyLocked = evalChoices({
 ...validInput,
 choices: [
  {offer_seq: 1, wave_index: 2, skill_id: 'skill_late', reroll_count: 0},
  {offer_seq: 2, wave_index: 4, skill_id: step2Offer[0], reroll_count: 1},
 ],
});
assert.equal(earlyLocked.verdict, 'flagged');
assert(earlyLocked.reason_codes.includes('SKILL_LOCKED'));

const outOfPool = evalChoices({
 ...validInput,
 choices: [{offer_seq: 1, wave_index: 2, skill_id: 'catalog_other_hero_skill', reroll_count: 0}],
});
assert.equal(outOfPool.verdict, 'flagged');
assert(outOfPool.reason_codes.includes('SKILL_LOCKED'));

const maxLevelLocked = evalChoices({
 ...validInput,
 skill_pool: {...skillPool, skill_b: {max_level: 2, initial_level: 2, min_wave: 1}},
 choices: [{offer_seq: 1, wave_index: 2, skill_id: 'skill_b', reroll_count: 0}],
});
assert.equal(maxLevelLocked.verdict, 'flagged');
assert(maxLevelLocked.reason_codes.includes('SKILL_LOCKED'));

const backwardsWave = evalChoices({
 ...validInput,
 choices: [
  {offer_seq: 1, wave_index: 4, skill_id: step1Offer[0], reroll_count: 0},
  {offer_seq: 2, wave_index: 3, skill_id: step2Offer[0], reroll_count: 1},
 ],
});
assert.equal(backwardsWave.verdict, 'flagged');
assert(backwardsWave.reason_codes.includes('PROGRESSION_WAVE_ORDER_INVALID'));
checks.push('skill_locked_and_wave_order_validation');

// 5. Skill exists in pool & unlocked at wave, but NOT in derived offer for (seed, offer_seq, reroll_count) -> PROGRESSION_OFFER_INVALID.
const nonOffered = ['skill_a','skill_b','skill_c','skill_d'].find(id => !step1Offer.includes(id));
assert(nonOffered);
const wrongOffer = evalChoices({
 ...validInput,
 choices: [{offer_seq: 1, wave_index: 2, skill_id: nonOffered, reroll_count: 0}],
});
assert.deepEqual(clone(wrongOffer.reason_codes), ['PROGRESSION_OFFER_INVALID']);
assert.throws(() => evalChoices({...validInput, wave_count: 0}), /MATCH_PROGRESSION_CHOICE_INPUT_INVALID/);
checks.push('rejects_skill_not_in_seed_derived_offer_without_per_hit_rpc');

const report = {
 status: 'PASS',
 scope: 'batch end-of-match progression offer/seed/budget/milestone validation (G2.10); zero per-hit/frame RPCs',
 checks,
 artifact_sha256: Object.fromEntries(
  ['nakama/data/modules/build/resource_rpc.js', 'nakama/data/modules/resource_rpc.ts',
   'data/progression.json', 'tests/fixtures/C277_MATCH_TIMING_AND_VERDICT.md',
   'tests/test_logging_match_progression_choices.cjs']
   .map(name => [name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])
 ),
};
const output = process.argv.indexOf('--output');
if (output >= 0) fs.writeFileSync(path.resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + '\n');
console.log('PASS match progression choices: ' + checks.length + ' groups');
