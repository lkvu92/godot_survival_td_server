const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({});
for (const file of ['config_rpc', 'account_link']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build', file + '.js'), 'utf8'), context);
}
context.parseJsonb = value => value;
context.identityRestoreBlocked = () => false;
context.requireCurrentLogin = () => null;
context.identityGameplayGate = () => null;
context.complianceCombatGate = () => null;
context.withActiveAccount = (_nk, _owner, action) => action();
context.withRpcDiagnostics = (_id, handler) => handler;
let admissions = 0, writes = 0;
context.serverAdmissionRpc = (_id, handler) => (...args) => { admissions++; return handler(...args); };
context.featureGuardedRpc = (_id, handler) => handler;
context.sweepResourceRuntime = nk => nk;
let release = {
  config_version: 12, min_app_version: '1.2.0', latest_app_version: '1.3.0',
  store_url: 'https://play.google.com/fallback', server_time: 1,
  snapshot: { system: { min_app_version: '1.2.0', latest_app_version: '1.3.0',
    store_urls: { android: 'https://play.google.com/current', ios: 'https://apps.apple.com/current' } } },
};
const nk = { sqlQuery: () => [release] };
const ctx = { userId: 'player', env: {} };
const call = (name, ...args) => vm.runInContext(name, context)(...args);
const request = (app_version, platform = 'android') => JSON.stringify({ app_version, platform });
for (const id of ['set_player_avatar', 'prepare_combat_items', 'settle_combat_items', 'forfeit_combat_items', 'get_element_upgrade_state', 'start_stage']) {
  const handler = call('accountGuardedRpc', id, () => { writes++; return '{}'; });
  const result = JSON.parse(handler(ctx, {}, nk, request('1.1.0')));
  assert.equal(result.status, 'force_update', id);
  assert.equal(result.code, 426);
  assert.equal(result.store_url, release.snapshot.system.store_urls.android);
}
assert.equal(admissions, 0, 'Outdated app must be rejected before server/feature admission');
assert.equal(writes, 0, 'Outdated app cannot reach legacy gameplay writes');
for (const version of ['', 'invalid', '1.1', '1.1.0']) {
  assert.equal(JSON.parse(call('requireCurrentAppVersion', nk, request(version))).code, 426);
}
assert.equal(call('requireCurrentAppVersion', nk, request('1.2.0')), null);
assert.equal(call('requireCurrentAppVersion', nk, request('1.10.0')), null);
assert.equal(JSON.parse(call('requireCurrentAppVersion', nk, request('1.1.0', 'ios'))).store_url, 'https://apps.apple.com/current');
delete release.snapshot.system.store_urls;
assert.equal(JSON.parse(call('requireCurrentAppVersion', nk, request('1.1.0', 'ios'))).store_url, '');
assert.equal(JSON.parse(call('requireCurrentAppVersion', nk, request('1.1.0'))).store_url, release.store_url);
for (const id of ['get_config_bootstrap', 'session_status', 'admin_config_get', 'publish_config_release', 'admob_ssv_confirm', 'google_play_rtdn_confirm', 'account_password_status']) {
  assert.equal(call('isAppVersionExemptRpc', id), true, id);
}
const before = call('getConfigBootstrap', ctx, {}, nk, request('1.1.0', 'ios'));
assert.equal(JSON.parse(before).status, 'force_update');
// Simulate a release published after bootstrap but before the catalog request.
release.min_app_version = release.snapshot.system.min_app_version = '1.0.0';
assert.equal(JSON.parse(call('getConfigBootstrap', ctx, {}, nk, request('1.1.0', 'ios'))).status, 'soft_update');
release.min_app_version = release.snapshot.system.min_app_version = '1.2.0';
release.config_version++;
const rejected = JSON.parse(call('invokeWithVersionGate', ctx, {}, nk, request('1.1.0'), () => { writes++; return '{}'; }));
assert.equal(rejected.status, 'force_update');
assert.equal(rejected.config_version, 13);
assert.equal(writes, 0);
console.log('PASS force update: legacy RPCs, admission order, malformed versions, URL platforms, exemptions and publication race');
