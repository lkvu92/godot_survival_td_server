const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const modules = path.join(__dirname, '..', 'nakama', 'data', 'modules', 'build');
const context = vm.createContext({});
for (const file of ['leaderboard_rpc.js', 'weekly_leaderboard.js'])
    vm.runInContext(fs.readFileSync(path.join(modules, file), 'utf8'), context);

const owners = Array.from({length:15}, (_, i) => `user-${i + 1}`);
const live = new Set();
const writes = [];
const scope = {accountId:'scheduler', serverId:'s0000', generation:1};
const logger = {warn(){}};
const nk = {
    sqlQuery(query, args) {
        if (query.includes('FROM game_servers')) return [{server_id:'s0000', generation:1}];
        assert(query.includes("c.status='ready'"));
        assert.equal(args[0], 's0000');
        assert.equal(args[1], 1);
        assert.equal(args[2], 's0000:g1:combat_power_v2');
        return owners.filter(id => !live.has(id)).slice(0, 100).map(user_id => ({user_id}));
    }
};
context.readCombatPowerCatalog = () => ({configured:true});
context.readPlayerCombatPower = (_runtime, userId) => ({configured:true, score:Number(userId.slice(5)) * 10, version:2, hero_id:'hero_1'});
context.resolveLeaderboardPlayerIdentity = (_runtime, userId) => ({name:userId, avatarUrl:'hero_1', vip:0, level:1, realmTitle:'Test'});
context.characterRuntime = (_base, identity) => ({
    storageRead() { return [{value:{display_name:identity.accountId}}]; },
    leaderboardRecordWrite(board, userId, name, score, subscore, metadata) {
        assert.equal(board, 'combat_power_v2');
        assert.equal(userId, identity.accountId);
        assert.equal(name, userId);
        assert.equal(subscore, 0);
        assert.equal(metadata.power_version, 2);
        live.add(userId);
        writes.push({userId, score, scope:identity.serverId + ':g' + identity.generation});
    }
});
context.withServerRequest = (_nk, _scope, run) => run();
context.tickServerWeekly = () => ({period_id:123});

const run = () => JSON.parse(vm.runInContext('weeklyLeaderboardTickRpc', context)(
    {env:{MULTI_SERVER_ENABLED:'true'}}, logger, nk, '{}'));
assert.equal(run().servers[0].combat_power_refresh.refreshed, 15);
assert.equal(writes.length, 15);
assert(writes.every(row => row.scope === 's0000:g1'));
assert.equal(run().servers[0].combat_power_refresh.refreshed, 0, 'Repeat tick does not rewrite live scores');
live.clear(); // Nakama weekly reset expires all current scores.
assert.equal(run().servers[0].combat_power_refresh.refreshed, 15);
assert.equal(writes.length, 30);
console.log('PASS combat power weekly refresh: 15 scoped offline characters, idempotent tick, Monday reset');
