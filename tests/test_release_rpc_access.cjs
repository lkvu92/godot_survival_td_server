const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const code = fs.readFileSync(path.join(__dirname, '../nakama/data/build/index.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(code, context);
const admin = {userId:'owner', env:{CONFIG_ADMIN_USER_ID:'owner'}};
const user = {...admin, userId:'player'};
const none = {env:admin.env};
const probes = ['admin_test_access','admin_exp_test_access'];
for (const id of probes) {
  const probe = vm.runInContext(id === probes[0] ? 'adminTestAccess' : 'adminExpTestAccess', context);
  for (const actor of [admin, user, none]) {
    assert.equal(JSON.parse(probe(actor)).allowed, actor === admin);
  }
}
let count = 0;
for (const [,id,fn] of code.matchAll(/registerRpc\(["'](admin_\w+|mail_admin_\w+|gift_code_admin)["'],\s*(\w+)\)/g)) {
  if (probes.includes(id)) continue;
  for (const actor of [user, none]) {
    assert.throws(() => context[fn](actor, {}, {}, '{}'), e => e.code === 7 || e.code === 16, id);
  }
  assert.equal(context.withRpcDiagnostics(id, () => '{}')(admin), '{}');
  count++;
}
assert.ok(count > 120);
console.log('PASS denied unprivileged calls to', count, 'administrative RPCs and checked both probes');
const services = ['account_identity_bridge','google_play_delivery','google_play_financial_sync',
  'admob_ssv_confirm','google_play_rtdn_confirm','operator_gift_codes','operator_config_release'];
const maintenance = ['seed_game_data','sync_all_leaderboards','mail_tick','sweep_tick','weekly_leaderboard_tick'];
for (const id of [...services,...maintenance,'publish_config_release']) {
  const fn = code.match(new RegExp('registerRpc\\("' + id + '",\\s*(\\w+)'))[1];
  for (const actor of services.includes(id) ? [user,admin] : [user]) {
    assert.throws(() => context[fn](actor, {}, {}, '{}'), e => e.code === 7, id);
  }
  if (id !== 'publish_config_release') assert.equal(context.withRpcDiagnostics(id, () => '{}')(none), '{}');
}
console.log('PASS service, maintenance and release authorization');
