// Self-contained unit/integration test for leaderboard_rewards_admin RPCs, active_date < now() rule, and migration.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert/strict');

const root = path.join(__dirname, '..');
const context = vm.createContext({ Buffer, console });
for (const name of ['leaderboard_rewards_admin', 'weekly_leaderboard']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', name + '.js'), 'utf8'), context);
}

const fn = (name) => vm.runInContext(name, context);

const NOW_MS = Date.parse('2026-11-20T05:00:00.000Z');
let uuidSeq = 1;
const state = {
    rows: [],
    audits: [],
    servers: [
        { server_id: 's001', display_name: 'Thiên Đạo S1', status: 'open', generation: 1, created_at: '2026-10-01T00:00:00Z' },
        { server_id: 's002', display_name: 'Huyền Môn S2', status: 'maintenance', generation: 1, created_at: '2026-11-01T00:00:00Z' },
    ],
    items: ['element_enlightenment_charm', 'talisman_enhance_charm', 'talisman_fragment_1', 'talisman_fragment_2'],
    legacyReleaseCfg: null,
    legacySettingsDeleted: false,
};

function computeScopedActiveId(serverId, boardId) {
    const eligible = state.rows
        .filter((r) => r.server_id === serverId && r.board_id === boardId && r.enabled && Date.parse(r.active_date) < NOW_MS)
        .sort((a, b) => (Date.parse(b.active_date) - Date.parse(a.active_date)) || (Date.parse(b.updated_at) - Date.parse(a.updated_at)) || b.id.localeCompare(a.id));
    return eligible.length ? eligible[0].id : null;
}

function resolveFor(serverId) {
    const boards = fn('LBR_BOARD_IDS');
    const out = [];
    for (const boardId of boards) {
        const candidates = state.rows
            .filter((r) => r.enabled && Date.parse(r.active_date) < NOW_MS && (r.server_id === serverId || r.server_id === '__global__'))
            .filter((r) => r.board_id === boardId)
            .sort((a, b) => {
                const aPri = a.server_id === serverId ? 0 : 1;
                const bPri = b.server_id === serverId ? 0 : 1;
                if (aPri !== bPri) return aPri - bPri;
                const ad = Date.parse(b.active_date) - Date.parse(a.active_date);
                if (ad !== 0) return ad;
                const ud = Date.parse(b.updated_at) - Date.parse(a.updated_at);
                if (ud !== 0) return ud;
                return b.id.localeCompare(a.id);
            });
        if (candidates.length) {
            const c = candidates[0];
            out.push({
                list_id: c.id,
                server_id: c.server_id,
                board_id: c.board_id,
                name: c.name,
                active_date: c.active_date,
                active_date_ms: Date.parse(c.active_date),
                claim_days: c.claim_days,
                tiers: c.tiers,
                revision: c.revision,
            });
        }
    }
    return out;
}

const nk = {
    uuidv4() {
        return '10000000-0000-4000-8000-' + String(uuidSeq++).padStart(12, '0');
    },
    sqlExec(query, args = []) {
        if (query.includes('CREATE TABLE') || query.includes('CREATE INDEX') || query.includes('ALTER TABLE')) return;
        if (query.includes('DELETE FROM remote_config_settings')) {
            state.legacySettingsDeleted = true;
            return;
        }
        if (query.includes('INSERT INTO leaderboard_reward_audit')) {
            if (query.includes("WHERE NOT EXISTS (SELECT 1 FROM leaderboard_reward_audit WHERE action = 'seed_defaults')")) {
                if (!state.audits.some((a) => a.action === 'seed_defaults')) {
                    state.audits.push({ action: 'seed_defaults', list_id: null, server_id: '__global__', board_id: '__all__' });
                }
                return;
            }
            const hasList = !query.includes('VALUES (NULL');
            state.audits.push({
                list_id: hasList ? args[0] : null,
                server_id: hasList ? args[1] : args[0],
                board_id: hasList ? args[2] : args[1],
                actor: hasList ? args[3] : 'system',
                action: query.includes("'create'") ? 'create' : query.includes("'update'") ? 'update' : query.includes("'delete'") ? 'delete' : query.includes("'clone'") ? 'clone' : 'legacy_migration',
                details: JSON.parse(hasList ? args[4] : args[1]),
            });
            return;
        }
        if (query.includes('INSERT INTO leaderboard_reward_lists')) {
            if (query.includes('SELECT $1::UUID')) {
                if (state.rows.some((r) => r.server_id === '__global__' && r.board_id === args[1])
                    || (query.includes('leaderboard_reward_audit WHERE action') && state.audits.some((a) => a.action === 'seed_defaults' || a.action === 'legacy_migration'))) return;
                state.rows.push({
                    id: args[0],
                    server_id: '__global__',
                    board_id: args[1],
                    name: args[2],
                    description: args[3],
                    active_date: '2025-01-01T00:00:00.000Z',
                    enabled: true,
                    claim_days: 30,
                    tiers: JSON.parse(args[4]),
                    revision: '1',
                    created_by: 'system',
                    updated_by: 'system',
                    created_at: new Date(NOW_MS).toISOString(),
                    updated_at: new Date(NOW_MS).toISOString(),
                });
                return;
            }
            const isMigration = query.includes("'migration'");
            const isClone = args.length === 10 && !isMigration && query.includes('revision');
            const row = {
                id: args[0],
                server_id: args[1],
                board_id: args[2],
                name: args[3],
                description: args[4],
                active_date: isMigration ? '2025-01-01T00:00:00.000Z' : args[5],
                enabled: isMigration ? args[5] : args[6],
                claim_days: isMigration ? args[6] : args[7],
                tiers: JSON.parse(isMigration ? args[7] : args[8]),
                revision: '1',
                created_by: isMigration ? 'migration' : args[9],
                updated_by: isMigration ? 'migration' : args[9],
                created_at: new Date(NOW_MS).toISOString(),
                updated_at: new Date(NOW_MS + (isClone ? 1 : 0)).toISOString(),
            };
            state.rows.push(row);
            return;
        }
        throw new Error('Unhandled sqlExec: ' + query);
    },
    sqlQuery(query, args = []) {
        if (query.includes("to_regclass('game_servers')")) return [{ reg: 'game_servers' }];
        if (query.includes('SELECT server_id, status FROM game_servers')) {
            return state.servers.filter((s) => s.server_id === args[0]);
        }
        if (query.includes('FROM game_servers')) {
            return state.servers.filter((s) => !['deleted', 'failed'].includes(s.status));
        }
        if (query.includes("FROM leaderboard_reward_audit WHERE action = 'legacy_migration'")) {
            return state.audits.filter((a) => a.action === 'legacy_migration');
        }
        if (query.includes('SELECT COUNT(*)::INT AS c FROM leaderboard_reward_lists')) {
            return [{ c: state.rows.length }];
        }
        if (query.includes('FROM remote_config_releases')) {
            return state.legacyReleaseCfg ? [{ cfg: state.legacyReleaseCfg }] : [];
        }
        if (query.includes('FROM remote_config_settings')) return [];
        if (query.includes('FROM game_items')) {
            const req = JSON.parse(args[0]);
            return req.filter((id) => state.items.includes(id)).map((id) => ({ id }));
        }
        if (query.includes('AS server_time_ms') && query.startsWith('SELECT (FLOOR')) {
            return [{ server_time_ms: String(NOW_MS) }];
        }
        if (query.includes('WITH ranked AS')) {
            const serverId = args[0];
            if (query.includes('active_date_ms')) return resolveFor(serverId);
            return resolveFor(serverId).map((r) => ({ ...r, id: r.list_id }));
        }
        if (query.includes('WHERE server_id = $1') && query.includes('ORDER BY active_date DESC') && !query.includes('LIMIT 1')) {
            const serverId = args[0];
            return state.rows
                .filter((r) => r.server_id === serverId)
                .sort((a, b) => (Date.parse(b.active_date) - Date.parse(a.active_date)) || (Date.parse(b.updated_at) - Date.parse(a.updated_at)) || b.id.localeCompare(a.id))
                .map((r) => ({
                    ...r,
                    is_eligible: r.enabled && Date.parse(r.active_date) < NOW_MS,
                    is_scheduled: Date.parse(r.active_date) >= NOW_MS,
                }));
        }
        if (query.includes('SELECT id::TEXT AS active_id')) {
            const id = computeScopedActiveId(args[0], args[1]);
            return id ? [{ active_id: id }] : [];
        }
        if (query.includes('WHERE id = $1::UUID') && query.includes('is_scheduled')) {
            const r = state.rows.find((x) => x.id === args[0]);
            return r ? [{ ...r, is_scheduled: Date.parse(r.active_date) >= NOW_MS, server_time_ms: String(NOW_MS) }] : [];
        }
        if (query.includes('SELECT server_id, board_id, revision::TEXT AS revision FROM leaderboard_reward_lists')) {
            const r = state.rows.find((x) => x.id === args[0]);
            return r ? [r] : [];
        }
        if (query.includes('SELECT id::TEXT AS id, server_id, board_id, name, revision::TEXT AS revision FROM leaderboard_reward_lists')) {
            const r = state.rows.find((x) => x.id === args[0]);
            return r ? [r] : [];
        }
        if (query.includes('SELECT id::TEXT AS id, server_id, board_id, name, description')) {
            const r = state.rows.find((x) => x.id === args[0]);
            return r ? [r] : [];
        }
        if (query.includes('UPDATE leaderboard_reward_lists')) {
            const r = state.rows.find((x) => x.id === args[0] && x.revision === args[1]);
            if (!r) return [];
            r.server_id = args[2];
            r.board_id = args[3];
            r.name = args[4];
            r.description = args[5];
            r.active_date = args[6];
            r.enabled = args[7];
            r.claim_days = args[8];
            r.tiers = JSON.parse(args[9]);
            r.revision = String(Number(r.revision) + 1);
            r.updated_by = args[10];
            r.updated_at = new Date(NOW_MS + 1000).toISOString();
            return [{ id: r.id, revision: r.revision }];
        }
        if (query.includes('DELETE FROM leaderboard_reward_lists')) {
            const idx = state.rows.findIndex((x) => x.id === args[0] && x.revision === args[1]);
            if (idx < 0) return [];
            const [removed] = state.rows.splice(idx, 1);
            return [removed];
        }
        throw new Error('Unhandled sqlQuery: ' + query);
    },
};

const adminCtx = { userId: 'admin-1', env: { CONFIG_ADMIN_USER_ID: 'admin-1' } };
const userCtx = { userId: 'player-1', env: { CONFIG_ADMIN_USER_ID: 'admin-1' } };
const callRpc = (name, ctx, body = {}) => JSON.parse(fn(name)(ctx, {}, nk, JSON.stringify(body)));

// 1. Auth gates
for (const name of [
    'rpcAdminLeaderboardRewardList',
    'rpcAdminLeaderboardRewardGet',
    'rpcAdminLeaderboardRewardSave',
    'rpcAdminLeaderboardRewardDelete',
    'rpcAdminLeaderboardRewardClone',
]) {
    assert.throws(() => fn(name)({}, {}, nk, '{}'), (err) => err.code === 16);
    assert.throws(() => fn(name)(userCtx, {}, nk, '{}'), (err) => err.code === 7);
}

// 2. Legacy migration (once, idempotent, cleans remote_config_settings)
state.legacyReleaseCfg = {
    schema_version: 1,
    enabled: true,
    claim_days: 30,
    boards: {
        cultivation_realm: {
            enabled: true,
            tiers: [{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 300 }] }],
        },
    },
};
fn('createLeaderboardRewardTables')(nk);
assert.equal(state.rows.length, 1);
assert.equal(state.legacySettingsDeleted, true);
assert.equal(state.audits.some((a) => a.action === 'legacy_migration'), true);

// 3. Create multiple reward lists on __global__ and test active_date < now() rule
const oldGlobal = callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    server_id: '__global__',
    board_id: 'best_wave',
    name: 'Mùa 1 cũ',
    active_date: '2026-10-01T00:00:00Z',
    enabled: true,
    claim_days: 14,
    tiers: [{ from: 1, to: 5, rewards: [{ type: 'resource', id: 'gems', amount: 50 }] }],
});
assert.equal(oldGlobal.success, true);

const latestGlobal = callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    server_id: '__global__',
    board_id: 'best_wave',
    name: 'Mùa 2 đang chạy',
    active_date: '2026-11-19T00:00:00Z',
    enabled: true,
    claim_days: 21,
    tiers: [{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 250 }] }],
});
assert.equal(latestGlobal.success, true);

const futureGlobal = callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    server_id: '__global__',
    board_id: 'best_wave',
    name: 'Mùa 3 hẹn giờ tương lai',
    active_date: '2026-11-25T00:00:00Z',
    enabled: true,
    claim_days: 30,
    tiers: [{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 999 }] }],
});
assert.equal(futureGlobal.success, true);

const equalNowGlobal = callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    server_id: '__global__',
    board_id: 'best_wave',
    name: 'Bằng đúng now() chưa kích hoạt',
    active_date: '2026-11-20T05:00:00Z',
    enabled: true,
    claim_days: 30,
    tiers: [{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 888 }] }],
});
assert.equal(equalNowGlobal.success, true);

// List and verify status flags
const listGlobal = callRpc('rpcAdminLeaderboardRewardList', adminCtx, { server_id: '__global__', board_id: 'best_wave' });
assert.equal(listGlobal.success, true);
assert.equal(listGlobal.data.boards.length, 7);
const byName = Object.fromEntries(listGlobal.data.lists.map((l) => [l.name, l]));
assert.equal(byName['Mùa 2 đang chạy'].status, 'active');
assert.equal(byName['Mùa 1 cũ'].status, 'superseded');
assert.equal(byName['Mùa 3 hẹn giờ tương lai'].status, 'scheduled');
assert.equal(byName['Bằng đúng now() chưa kích hoạt'].status, 'scheduled', 'active_date === now() must not be active (< now strict)');

// Resolution for s001 inherits __global__ Mùa 2
let resolvedS1 = fn('resolveLeaderboardRewardsConfig')(nk, 's001');
assert.equal(resolvedS1.config.boards.best_wave.source_list_name, 'Mùa 2 đang chạy');
assert.equal(resolvedS1.config.boards.best_wave.claim_days, 21);

// 4. Clone to s001 and verify server override beats __global__
const clonedS1 = callRpc('rpcAdminLeaderboardRewardClone', adminCtx, {
    source_id: latestGlobal.data.item.id,
    target_server_id: 's001',
    name: 'Giải riêng S1',
    active_date: '2026-11-18T00:00:00Z',
    enabled: true,
});
assert.equal(clonedS1.success, true);
assert.equal(clonedS1.data.item.revision, '1');

const listS1 = callRpc('rpcAdminLeaderboardRewardList', adminCtx, { server_id: 's001' });
const s1WaveBoard = listS1.data.boards.find((b) => b.board_id === 'best_wave');
const s1RealmBoard = listS1.data.boards.find((b) => b.board_id === 'cultivation_realm');
assert.equal(s1WaveBoard.is_inheriting_global, false);
assert.equal(s1WaveBoard.active_list_name, 'Giải riêng S1');
assert.equal(s1RealmBoard.is_inheriting_global, true);

resolvedS1 = fn('resolveLeaderboardRewardsConfig')(nk, 's001');
assert.equal(resolvedS1.config.boards.best_wave.source_list_name, 'Giải riêng S1');
assert.equal(resolvedS1.config.boards.cultivation_realm.source_server_id, '__global__');

// 5. Validation & CAS errors
assert.equal(callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    server_id: '__global__',
    board_id: 'best_wave',
    name: 'Bad item',
    active_date: '2026-11-19T00:00:00Z',
    enabled: true,
    claim_days: 30,
    tiers: [{ from: 1, to: 1, rewards: [{ type: 'item', id: 'nonexistent_item', amount: 1 }] }],
}).code, 422);

assert.equal(callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    id: clonedS1.data.item.id,
    expected_revision: '99',
    server_id: 's001',
    board_id: 'best_wave',
    name: 'CAS fail',
    active_date: '2026-11-18T00:00:00Z',
    enabled: true,
    claim_days: 30,
    tiers: clonedS1.data.item.tiers,
}).code, 409);

// Valid update bumps revision
const updatedS1 = callRpc('rpcAdminLeaderboardRewardSave', adminCtx, {
    id: clonedS1.data.item.id,
    expected_revision: '1',
    server_id: 's001',
    board_id: 'best_wave',
    name: 'Giải riêng S1 (Đã sửa)',
    active_date: '2026-11-18T00:00:00Z',
    enabled: true,
    claim_days: 15,
    tiers: [{ from: 1, to: 10, rewards: [{ type: 'random_item', pool: ['talisman_fragment_1', 'talisman_fragment_2'], amount: 5 }] }],
});
assert.equal(updatedS1.success, true);
assert.equal(updatedS1.data.item.revision, '2');

// Delete with wrong revision -> 409; correct revision -> success; migration does NOT re-create deleted rows
assert.equal(callRpc('rpcAdminLeaderboardRewardDelete', adminCtx, { id: updatedS1.data.item.id, expected_revision: '1' }).code, 409);
assert.equal(callRpc('rpcAdminLeaderboardRewardDelete', adminCtx, { id: updatedS1.data.item.id, expected_revision: '2' }).success, true);
assert.equal(callRpc('rpcAdminLeaderboardRewardGet', adminCtx, { id: updatedS1.data.item.id }).code, 404);

// Deleting all rows and rerunning createLeaderboardRewardTables must not resurrect legacy rows
state.rows = [];
fn('createLeaderboardRewardTables')(nk);
assert.equal(state.rows.length, 0, 'Idempotent migration marker must prevent resurrecting deleted lists');

// Fresh empty DB seeding must insert all 3 default boards and be idempotent on second call.
state.rows = [];
state.audits = [];
fn('seedDefaultLeaderboardRewards')(nk);
assert.equal(state.rows.length, 3, 'seedDefaultLeaderboardRewards must insert all 3 default boards');
assert.deepEqual(
    state.rows.map((r) => r.board_id).sort(),
    ['combat_power', 'cultivation_realm', 'enlightenment']
);
fn('seedDefaultLeaderboardRewards')(nk);
assert.equal(state.rows.length, 3, 'seedDefaultLeaderboardRewards must be idempotent');

console.log('PASS leaderboard_rewards_admin: auth, 7 boards, active_date < now() max rule, __global__ fallback, clone, CAS 409, item check & idempotent migration/seed');
