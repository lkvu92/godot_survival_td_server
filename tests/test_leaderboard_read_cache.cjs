'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const runtime = vm.createContext({characterContext: nk => nk.scope});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/leaderboard_rpc.js'), 'utf8'), runtime);
const read = vm.runInContext('getLeaderboardRecords', runtime);
const makeRow = rank => ({rank, ownerId: 'user-' + rank, username: 'old', score: 200 - rank, metadata: {display_name: 'old'}});
const ranking = Array.from({length: 15}, (_, i) => makeRow(i + 1));
const cache = new Map();
const calls = [];
let profileName = 'Renamed';
const nk = {
    scope: {serverId: 's1', generation: 1},
    localcacheGet: key => cache.get(key)?.value,
    localcachePut: (key, value, ttl) => cache.set(key, {value, ttl}),
    leaderboardRecordsList(board, owners, limit) {
        calls.push({board, owners: Array.from(owners), limit});
        return owners.length ? {ownerRecords: [makeRow(42)]} : {records: ranking};
    },
    storageRead(refs) {
        assert.ok(refs.length <= 15);
        return refs.map(ref => ({userId: ref.userId, value: {display_name: profileName, avatar_url: 'hero_2'}}));
    }
};
const logger = {warn: message => assert.fail(message)};
function query(userId, request) {
    return JSON.parse(read({userId}, logger, nk, JSON.stringify(request)));
}

assert.equal(query('', {}).code, 401);
assert.equal(query('user-1', {board_id: 'arbitrary'}).code, 400);
const first = query('user-12', {board_id: 'combat_power', limit: 3});
assert.equal(first.records.length, 3);
assert.equal(first.my_record.rank, 12);
assert.equal(first.records[0].username, 'Renamed');
assert.equal(first.records[0].avatar_url, 'hero_2');
assert.equal(first.power_version, 2);
assert.deepEqual(calls, [{board: 'combat_power_v2', owners: [], limit: 15}]);

const top = query('user-1', {board_id: 'combat_power_v2', limit: 900});
assert.equal(top.records.length, 15);
assert.equal(top.my_record.rank, 1);
assert.equal(calls.length, 1, 'read limits and aliases share a single top cache entry');
assert.equal(query('user-42', {board_id: 'combat_power'}).my_record.rank, 42);
assert.equal(query('user-42', {board_id: 'combat_power'}).my_record.rank, 42);
assert.deepEqual(calls[1], {board: 'combat_power_v2', owners: ['user-42'], limit: 0});
assert.equal(calls.length, 2, 'repeated reads reuse the owner-only lookup');

const topKey = 'leaderboard:v2:s1:g1:combat_power_v2';
assert.equal(cache.get(topKey).ttl, 30);
assert.equal(cache.get(topKey + ':owner:user-42').ttl, 15);
profileName = 'Renamed again';
assert.equal(query('user-1', {board_id: 'combat_power'}).my_record.username, 'Renamed');
cache.delete(topKey);
assert.equal(query('user-1', {board_id: 'combat_power'}).my_record.username, 'Renamed again');

nk.scope = {serverId: 's2', generation: 1};
query('user-1', {board_id: 'combat_power'});
nk.scope = {serverId: 's1', generation: 2};
query('user-1', {board_id: 'combat_power'});
assert.equal(calls.length, 5, 'server and generation isolate the top cache');
console.log('PASS leaderboard read cache, top cap, identity refresh, personal rank and server scope');
