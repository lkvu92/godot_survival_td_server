const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/progression_rpc.js'), 'utf8');
let scope = { serverId: 's001', generation: 2 };
const context = vm.createContext({ characterContext: () => scope });
vm.runInContext(code, context);
const scale = vm.runInContext('progressionServerExp', context);
let reads = 0;
const nk = { sqlQuery: (_sql, args) => {
  reads++;
  assert.equal(args[0], 's001');
  assert.equal(args[1], 2);
  return [{ exp_multiplier_bps: 15000 }];
} };
assert.equal(scale(nk, 1), 1);
assert.equal(scale(nk, 5), 7);
assert.equal(scale(nk, 100), 150);
assert.equal(reads, 1, 'One rate read per character request');
assert.equal(scale(nk, 100, 12000), 120, 'A fight keeps its admission-time rate');
assert.equal(reads, 1);
scope = null;
assert.equal(scale({}, 100), 100);
assert.throws(() => scale({}, -1), /SERVER_EXP_INPUT_INVALID/);
console.log('PASS C308 EXP: exact integer scaling, request-local rate, unscoped legacy');
