// C135 / C143: Stage run leaderboards are server-authoritative and multi-server scoped.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const sandbox = vm.createContext({
  parseJsonb: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  invokeWithVersionGate: (_ctx, _logger, _nk, _payload, fn) => fn(_ctx, _logger, _nk, _payload),
  isConfigAdmin: () => false,
});

for (const name of [
  'character_repository',
  'combat_power',
  'config_rpc',
  'spirit_root_rpc',
  'enemy_catalog_rpc',
  'sweep_rpc',
  'resource_rpc',
  'progression_rpc',
  'leaderboard_rpc',
]) {
  vm.runInContext(
    fs.readFileSync(path.join(root, 'nakama/data/modules/build', `${name}.js`), 'utf8'),
    sandbox
  );
}

const fn = (name) => vm.runInContext(name, sandbox);
const clone = (value) => JSON.parse(JSON.stringify(value));

const owner = '00000000-0000-0000-0000-000000000291';
const scope = { accountId: owner, serverId: 's0000', generation: 1 };
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };

// Stub weekly recorder and identity helpers cleanly to observe exact weekly sync inputs.
const weeklyCalls = [];
sandbox.recordWeeklyLeaderboardScores = (_nk, userId, name, scores) => {
  weeklyCalls.push({ userId, name, scores: clone(scores) });
};
sandbox.progressionMaxUserLevel = () => 70;
sandbox.progressionMaxHeroLevel = () => 70;

const createdBoards = new Map();
const boardRecords = new Map();

function ensureBoardMap(boardId) {
  if (!boardRecords.has(boardId)) boardRecords.set(boardId, new Map());
  return boardRecords.get(boardId);
}

const baseNk = {
  storageRead() {
    return [];
  },
  storageWrite() {
    return [];
  },
  storageDelete() {},
  sqlQuery() {
    return [];
  },
  accountGetId(userId) {
    return { user: { userId, username: 'fallback_user', displayName: 'Fallback User' } };
  },
  leaderboardCreate(id, authoritative, sortOrder, operator, resetSchedule, metadata) {
    if (!createdBoards.has(id)) {
      createdBoards.set(id, { id, authoritative, sortOrder, operator, resetSchedule, metadata });
    }
  },
  leaderboardRecordWrite(id, userId, username, score, subscore, metadata) {
    const def = createdBoards.get(id);
    if (!def) throw new Error('Leaderboard not found.');
    const records = ensureBoardMap(id);
    const prev = records.get(userId);
    let nextScore = Number(score);
    if (prev) {
      if (def.operator === 'incr') nextScore = Number(prev.score) + Number(score);
      else if (def.operator === 'best') nextScore = Math.max(Number(prev.score), Number(score));
    }
    const row = {
      leaderboardId: id,
      ownerId: userId,
      username,
      score: nextScore,
      subscore: Number(subscore || 0),
      metadata: clone(metadata || {}),
      rank: 1,
    };
    records.set(userId, row);
    return clone(row);
  },
  leaderboardRecordsList(id, ownerIds, _limit, _cursor, _expiry) {
    if (!createdBoards.has(id)) {
      throw new Error('Leaderboard not found.');
    }
    const records = ensureBoardMap(id);
    const list = Array.from(records.values())
      .sort((a, b) => b.score - a.score)
      .map((row, idx) => ({ ...clone(row), rank: idx + 1 }));
    const ownerSet = new Set(Array.isArray(ownerIds) ? ownerIds : []);
    return {
      records: list,
      ownerRecords: list.filter((r) => ownerSet.has(r.ownerId)),
      nextCursor: '',
      prevCursor: '',
    };
  },
};

const scopedNk = fn('characterRuntime')(baseNk, scope);

// 1. Querying uninitialized valid boards returns empty cleanly; unknown boards reject 400.
const uninitializedWins = JSON.parse(
  fn('getLeaderboardRecords')({ userId: owner }, noopLogger, scopedNk, JSON.stringify({ board_id: 'total_wins', limit: 20 }))
);
assert.equal(uninitializedWins.success, true);
assert.equal(uninitializedWins.board_id, 'total_wins');
assert.deepEqual(Array.from(uninitializedWins.records), []);
assert.equal(uninitializedWins.my_record, null);

const unknownBoard = JSON.parse(
  fn('getLeaderboardRecords')({ userId: owner }, noopLogger, scopedNk, JSON.stringify({ board_id: 'invalid_board' }))
);
assert.equal(unknownBoard.success, false);
assert.equal(unknownBoard.code, 400);

// 2. Training stages (arc_0 / stage_0_1) never write run leaderboards.
const profile = { display_name: 'Lâm Phong', level: 15, vip: 2, avatar_url: 'hero_3' };
const trainingResult = fn('writeStageRunLeaderboardRecords')(
  scopedNk,
  owner,
  profile,
  { wave_reached: 20, killed_enemies: 300, won: true, stage_id: 'stage_0_1', difficulty_id: 'normal', hero_id: 'hero_3', is_training: true },
  profile.display_name
);
assert.equal(trainingResult, null);
assert.equal(createdBoards.size, 0);
assert.equal(weeklyCalls.length, 0);

// 3. Loss run (won = false): writes s0000:g1:best_wave & s0000:g1:most_kills, never total_wins.
fn('writeStageRunLeaderboardRecords')(
  scopedNk,
  owner,
  profile,
  { wave_reached: 12, killed_enemies: 145, won: false, stage_id: 'stage_2_03', difficulty_id: 'normal', hero_id: 'hero_3', is_training: false },
  profile.display_name
);
assert(createdBoards.has('s0000:g1:best_wave'));
assert(createdBoards.has('s0000:g1:most_kills'));
assert(!createdBoards.has('s0000:g1:total_wins'));
assert.deepEqual(createdBoards.get('s0000:g1:best_wave').authoritative, true);
assert.deepEqual(createdBoards.get('s0000:g1:best_wave').operator, 'best');
assert.deepEqual(createdBoards.get('s0000:g1:most_kills').authoritative, true);
assert.deepEqual(createdBoards.get('s0000:g1:most_kills').operator, 'best');
assert.deepEqual(weeklyCalls.at(-1).scores, { best_wave: 12, most_kills: 145 });

// 4. First win (won = true): creates s0000:g1:total_wins (authoritative=true, operator=incr), increments twice cleanly.
fn('writeStageRunLeaderboardRecords')(
  scopedNk,
  owner,
  profile,
  { wave_reached: 20, killed_enemies: 260, won: true, stage_id: 'stage_2_03', difficulty_id: 'epic', hero_id: 'hero_3', is_training: false },
  profile.display_name
);
assert.equal(createdBoards.get('s0000:g1:total_wins').authoritative, true);
assert.equal(createdBoards.get('s0000:g1:total_wins').operator, 'incr');
assert.equal(ensureBoardMap('s0000:g1:total_wins').get(owner).score, 1);
assert.deepEqual(weeklyCalls.at(-1).scores, { best_wave: 20, most_kills: 260, total_wins: 1 });

// Second win on easier stage (smaller wave/kills) keeps best wave/kills and increments total_wins to 2.
fn('writeStageRunLeaderboardRecords')(
  scopedNk,
  owner,
  profile,
  { wave_reached: 15, killed_enemies: 120, won: true, stage_id: 'stage_2_01', difficulty_id: 'normal', hero_id: 'hero_3', is_training: false },
  profile.display_name
);
assert.equal(ensureBoardMap('s0000:g1:best_wave').get(owner).score, 20);
assert.equal(ensureBoardMap('s0000:g1:most_kills').get(owner).score, 260);
assert.equal(ensureBoardMap('s0000:g1:total_wins').get(owner).score, 2);
assert.deepEqual(weeklyCalls.at(-1).scores, { best_wave: 20, most_kills: 260, total_wins: 2 });

const listedWins = JSON.parse(
  fn('getLeaderboardRecords')({ userId: owner }, noopLogger, scopedNk, JSON.stringify({ board_id: 'total_wins', limit: 20 }))
);
assert.equal(listedWins.success, true);
assert.equal(listedWins.records.length, 1);
assert.equal(listedWins.records[0].score, 2);
assert.equal(listedWins.my_record.score, 2);

// 5. prepareStageSettlement validates wave_reached (0..1000, defaults to 0) without writing leaderboards.
const fixture = require('./fixtures/c277_campaign_snapshot.cjs').fixture(sandbox);
fixture.base.profile.value.level = 1;
const snapshot = fixture.run();
for (const name of ['cultivationEnsureProfile', 'cultivationEnsurePreview', 'progressionReconcileLevelUnlocks']) {
  sandbox[name] = () => {};
}
sandbox.progressionCompleteStage = () => {};
sandbox.staminaMax = () => 100;
sandbox.staminaClamp = (_nk, x) => x;
sandbox.serverGrantInventoryItem = (_nk, items, itemId, quantity) => {
  items.push({ item_id: itemId, quantity });
  return true;
};
sandbox.eventRecord = () => assert.fail('no event writes during prepare');
sandbox.writePlayerLeaderboardRecords = () => assert.fail('no profile leaderboard write during prepare');
sandbox.writeStageRunLeaderboardRecords = () => assert.fail('no run leaderboard write during prepare');

const settleRows = [
  clone(fixture.base.profile),
  clone(fixture.base.heroes),
  clone(fixture.base.inventory),
  {
    collection: 'player_stage_runs',
    key: 'active',
    userId: fixture.base.profile.userId,
    version: 'r-v1',
    value: {
      run_id: snapshot.run_id,
      stage_id: 'stage_fixture',
      difficulty_id: 'normal',
      status: 'active',
      started_at_ms: Date.now() - 10000,
      expires_at_ms: Date.now() + 60000,
      min_win_duration_ms: 3000,
      talisman: fn('economyCampaignTalismanProjection')(snapshot.equipment_inputs),
    },
  },
];
Object.assign(settleRows[0].value, { progression_version: 2, exp: 0, stamina: 20, resources: { gold: 100 }, completed_stage_levels: [] });
settleRows[1].value.heroes[0].exp = 0;

const settleNk = {
  __readPersistentLeveling: () => assert.fail('unexpected leveling read'),
  storageRead: (refs) => refs.flatMap((r) => settleRows.filter((o) => o.collection === r.collection && o.key === r.key).map(clone)),
  storageWrite: () => assert.fail('no write during prepare'),
  sqlExec: () => assert.fail('no sqlExec during prepare'),
  sqlQuery: () => assert.fail('no sqlQuery during prepare'),
};

const baseReq = {
  run_id: snapshot.run_id,
  stage_id: 'stage_fixture',
  difficulty_id: 'normal',
  hero_id: 'hero_fixture',
  won: true,
  base_exp: 2,
  killed_enemies: 88,
  objective_hp_ratio: 1,
};

const planDefault = fn('prepareStageSettlement')(
  { userId: fixture.base.profile.userId },
  settleNk,
  JSON.stringify(baseReq),
  snapshot.reward_rules,
  snapshot.equipment_inputs,
  snapshot.hero_inputs
);
assert.equal(JSON.parse(planDefault.response).success, true);
assert.equal(planDefault.runLeaderboard.wave_reached, 0);
assert.equal(planDefault.runLeaderboard.killed_enemies, 88);
assert.equal(planDefault.runLeaderboard.won, true);

const planWithWave = fn('prepareStageSettlement')(
  { userId: fixture.base.profile.userId },
  settleNk,
  JSON.stringify({ ...baseReq, wave_reached: 20 }),
  snapshot.reward_rules,
  snapshot.equipment_inputs,
  snapshot.hero_inputs
);
assert.equal(JSON.parse(planWithWave.response).success, true);
assert.equal(planWithWave.runLeaderboard.wave_reached, 20);
assert.equal(planWithWave.runLeaderboard.is_training, false);

for (const badWave of [-1, 1.5, 1001, 'bad', null]) {
  const badPlan = fn('prepareStageSettlement')(
    { userId: fixture.base.profile.userId },
    settleNk,
    JSON.stringify({ ...baseReq, wave_reached: badWave }),
    snapshot.reward_rules,
    snapshot.equipment_inputs,
    snapshot.hero_inputs
  );
  assert.equal(JSON.parse(badPlan.response).success, false, `Should reject invalid wave_reached=${badWave}`);
  assert.equal(badPlan.writes.length, 0);
  assert.equal(badPlan.runLeaderboard, undefined);
}

console.log('PASS C135/C143 stage run leaderboards: server-scoped boards, authoritative write, weekly sync, training exclusion, safe uninitialized reads & wave_reached validation');
