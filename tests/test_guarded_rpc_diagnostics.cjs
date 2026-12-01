const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let now = 120000;
const records = [];
const logger = Object.fromEntries(['warn', 'error'].map(level => [
  level, (...fields) => records.push({level, fields}),
]));
const context = vm.createContext({
  Date: {now: () => now},
  serverAdmissionRpc: (_route, handler) => handler,
  identityRestoreBlocked: () => false,
  requireCurrentLogin: () => null,
  identityGameplayGate: () => null,
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/account_link.js'), 'utf8'), context);
const guard = vm.runInContext('accountGuardedRpc', context);
const nk = {uuidv4: () => 'd352b73a-dd4e-4be8-9ef0-0acffd430ccb'};
const failure = JSON.stringify({success: false, code: 400, reason: 'private response'});
const invoke = handler => handler({}, logger, nk, 'private request');

const invalid = guard('fixture_validation', () => failure);
for (let i = 0; i < 12; i++) assert.equal(invoke(invalid), failure);
assert.equal(records.length, 3);
assert.deepEqual(records[0], {
  level: 'warn', fields: ['rpc_failure route=%s code=%d correlation=%s', 'fixture_validation', 400, nk.uuidv4()],
});
now += 60000;
invoke(invalid);
assert.equal(records.length, 4);
const exception = Error('private exception');
assert.throws(() => invoke(guard('fixture_throw', () => {throw exception;})), error => error === exception);
const unavailable = '{"status":"error","code":503,"message":"private response"}';
assert.equal(invoke(guard('fixture_unavailable', () => unavailable)), unavailable);
assert.deepEqual(records.slice(-2).map(({level, fields}) => [level, fields[2]]), [['error', 500], ['error', 503]]);
assert.equal(invoke(guard('fixture_success', () => '{"success":true,"private":"private response"}')),
  '{"success":true,"private":"private response"}');
assert.equal(records.length, 6);
const mailbox = '{"success":false,"code":"MAIL_UNAVAILABLE","message":"private mailbox error"}';
assert.equal(invoke(guard('fixture_mail', () => mailbox)), mailbox);
assert.equal(records.at(-1).level, 'error');
assert.equal(records.at(-1).fields[2], 503);
const legacy = '{"error":"private legacy error","code":409}';
assert.equal(invoke(guard('fixture_legacy', () => legacy)), legacy);
assert.equal(records.at(-1).fields[2], 409);
assert.ok(!JSON.stringify(records).includes('private'));

const runtime = fs.readFileSync(path.join(__dirname, '../nakama/data/build/index.js'), 'utf8');
const registered = [...runtime.matchAll(/initializer\.registerRpc\(["']([a-z0-9_]+)["'],\s*(\w+)\);/g)];
assert.equal(registered.length, (runtime.match(/initializer\.registerRpc\(/g) || []).length);
assert.ok(registered.length > 200);
const handlers = new Map([...runtime.matchAll(/^function (\w+)\([^\n]*\) \{\n([\s\S]*?)^}/gm)]
  .map(([, handler, body]) => [handler, body]));
for (const [, route, handler] of registered) {
  assert.match(handlers.get(handler) || '', /\b(?:withRpcDiagnostics|accountGuardedRpc)\(/, route);
}
console.log('PASS guarded RPC redaction, sampling, correlation and response preservation');
