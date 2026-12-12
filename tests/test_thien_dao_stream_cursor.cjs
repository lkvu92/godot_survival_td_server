const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/server_context.js'), 'utf8');
const context = vm.createContext({ parseJsonb: (value) => value });
vm.runInContext(code, context);
const dispatch = vm.runInContext('thienDaoStreamDispatch', context);
const state = vm.runInContext('thienDaoWorkerInit(null,null,null,null).state', context);
const scopes = Array.from({ length: 250 }, (_, index) => ({
  server_id: `s${String(index).padStart(3, '0')}`, generation: 1, season_id: 'season_1',
  has_pending: false, hp_version: '1', event_type: 'hp_changed', payload: { hp: '900' },
}));
let recent = [];
let sweepQueries = 0;
const sends = [];
const nk = {
  sqlQuery(query, params) {
    if (query.includes('WHERE d.has_pending OR d.last_sent_at')) return recent;
    if (query.includes('ORDER BY d.server_id,d.generation,d.season_id LIMIT 100')) {
      sweepQueries++;
      const after = params[0];
      return scopes.filter((row) => after === null || row.server_id > after).slice(0, 100);
    }
    throw Error(`Unexpected SQL: ${query}`);
  },
  streamCount: () => 1,
  streamSend: (_stream, payload) => sends.push(JSON.parse(payload)),
};
const logger = { warn: (message) => { throw Error(message); } };

dispatch(nk, logger, state);
assert.equal(sweepQueries, 1);
assert.equal(sends.length, 0, 'bootstrap sweep must baseline historical scopes without replaying');
assert.equal(state.bootstrapped, false);
dispatch(nk, logger, state);
assert.equal(sweepQueries, 1, 'ordinary tick must not scan all scopes');
for (let step = 0; step < 2; step++) {
  state.nextReconcileAt = 0;
  dispatch(nk, logger, state);
}
assert.equal(sweepQueries, 3);
assert.equal(sends.length, 0, 'initial 250-scope sweep must not replay historical HP');
assert.equal(state.reconcileCursor, null);
assert.equal(state.bootstrapped, true);

// Another node ACKed a new HP event: local node must still deliver it.
scopes[200].hp_version = '2';
recent = [scopes[200]];
dispatch(nk, logger, state);
assert.equal(sends.length, 1);
assert.equal(sends.at(-1).server_id, 's200');
assert.equal(sends.at(-1).hp_version, '2');
dispatch(nk, logger, state);
assert.equal(sends.length, 1, 'per-node cursor must fence duplicate packets');

// A paused worker missed the recent window; the bounded sweep catches up.
recent = [];
scopes[5].hp_version = '2';
state.nextReconcileAt = 0;
dispatch(nk, logger, state);
assert.equal(sends.length, 2);
assert.equal(sends.at(-1).server_id, 's005');
assert.equal(sends.at(-1).hp_version, '2');

// Cross-node stale WebSocket eviction when login_generation changes on another node.
const evict = vm.runInContext('evictStaleThienDaoStreamSessions', context);
const uidStale = '11111111-1111-4111-8111-111111111111';
const uidFresh = '22222222-2222-4222-8222-222222222222';
const left = [];
const disconnected = [];
const evictNk = {
  streamUserList: () => [
    { userId: uidStale, sessionId: 'sess-stale', status: 'gen-1' },
    { userId: uidFresh, sessionId: 'sess-fresh', status: 'gen-2' },
    { userId: uidFresh, sessionId: 'sess-empty', status: '' },
  ],
  sqlQuery(query, params) {
    assert(query.includes('FROM player_login_sessions WHERE user_id = ANY'));
    assert.equal(JSON.stringify(params[0]), JSON.stringify([uidStale, uidFresh]));
    return [
      { user_id: uidStale, generation: 'gen-2' },
      { user_id: uidFresh, generation: 'gen-2' },
    ];
  },
  streamUserLeave: (userId, sessionId, stream) => left.push({ userId, sessionId, label: stream.label }),
  sessionDisconnect: (sessionId) => disconnected.push(sessionId),
};
evict(evictNk, logger, { mode: 123, label: 'c308:s001:g1:season_1' });
assert.deepEqual(left, [{ userId: uidStale, sessionId: 'sess-stale', label: 'c308:s001:g1:season_1' }]);
assert.deepEqual(disconnected, ['sess-stale']);
console.log('PASS C308 stream cursor: bootstrap baseline, 100-scope keyset sweep, cross-node ACK, pause recovery and stale WS eviction');
