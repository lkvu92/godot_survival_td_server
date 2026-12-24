const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const bundlePath = path.join(__dirname, '../nakama/data/build/index.js');
const ctx = vm.createContext({
  console,
  Date,
  Math,
  JSON,
  Object,
  Array,
  Number,
  String,
  Boolean,
  Error,
  RegExp,
});
vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), ctx, { filename: bundlePath });

const evaluate = (...args) => JSON.parse(JSON.stringify(vm.runInContext('evaluateStageGradeCriteria', ctx)(...args)));
const gradesConfig = vm.runInContext('SWEEP_DEFAULTS.grades', ctx);

// 1. Win, HP > 90%, reviveUsed = false, non-boss -> S
const sNoRevive = evaluate(gradesConfig, 0.95, false, 120000, false, true);
assert.strictEqual(sNoRevive.grade, 'S');
assert.deepStrictEqual(sNoRevive.criteria.hp, { grade: 'S', passed: true, ratio: 0.95 });
assert.deepStrictEqual(sNoRevive.criteria.revive, { grade: 'S', passed: true, used: false });
assert.strictEqual(sNoRevive.criteria.items, undefined);
assert.strictEqual(sNoRevive.criteria.time.applicable, false);

// 2. Win, HP > 90%, reviveUsed = true, non-boss -> capped at A
const aRevive = evaluate(gradesConfig, 0.95, true, 120000, false, true);
assert.strictEqual(aRevive.grade, 'A');
assert.deepStrictEqual(aRevive.criteria.hp, { grade: 'S', passed: true, ratio: 0.95 });
assert.deepStrictEqual(aRevive.criteria.revive, { grade: 'A', passed: false, used: true });
assert.strictEqual(aRevive.criteria.items, undefined);

// 3. Win, HP = 0.75 (B), reviveUsed = true, non-boss -> B (not capped up)
const bHpWithRevive = evaluate(gradesConfig, 0.75, true, 120000, false, true);
assert.strictEqual(bHpWithRevive.grade, 'B');
assert.deepStrictEqual(bHpWithRevive.criteria.hp, { grade: 'B', passed: false, ratio: 0.75 });
assert.deepStrictEqual(bHpWithRevive.criteria.revive, { grade: 'A', passed: false, used: true });

// 4. Win, HP > 90%, reviveUsed = true, boss stage (< 3m) -> A
const aBossRevive = evaluate(gradesConfig, 0.95, true, 179000, true, true);
assert.strictEqual(aBossRevive.grade, 'A');
assert.deepStrictEqual(aBossRevive.criteria.revive, { grade: 'A', passed: false, used: true });
assert.deepStrictEqual(aBossRevive.criteria.time, {
  applicable: true,
  grade: 'S',
  passed: true,
  duration_ms: 179000,
  max_s_ms: 180000,
});

// 5. Win, HP > 90%, reviveUsed = false, boss stage (4m30s -> B) -> B
const bBossTime = evaluate(gradesConfig, 0.95, false, 270000, true, true);
assert.strictEqual(bBossTime.grade, 'B');
assert.deepStrictEqual(bBossTime.criteria.revive, { grade: 'S', passed: true, used: false });
assert.deepStrictEqual(bBossTime.criteria.time, {
  applicable: true,
  grade: 'B',
  passed: false,
  duration_ms: 270000,
  max_s_ms: 180000,
});

// 6. Loss -> empty grade, null criteria
const loss = evaluate(gradesConfig, 0.5, true, 120000, true, false);
assert.strictEqual(loss.grade, '');
assert.strictEqual(loss.criteria, null);

console.log('PASS test_stage_grade_criteria: all 6 cases verified');
