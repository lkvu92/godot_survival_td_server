const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const context = vm.createContext({ Buffer, console });
for (const name of ['leaderboard_rewards_admin', 'weekly_leaderboard']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', name + '.js'), 'utf8'), context);
}

const boardIds = vm.runInContext('LBR_BOARD_IDS', context);
const defaultTiersByBoard = vm.runInContext('LBR_DEFAULT_TIERS_BY_BOARD', context);
const normalizeTiers = vm.runInContext('lbrNormalizeAndValidateTiers', context);
const validWeekly = vm.runInContext('validWeeklyLeaderboardConfig', context);
const legacyRef = JSON.parse(fs.readFileSync(path.join(root, 'data/leaderboard_rewards.json'), 'utf8'));

assert.deepEqual(
    Array.from(boardIds),
    ['cultivation_realm', 'campaign_stage', 'enlightenment', 'combat_power', 'best_wave', 'most_kills', 'total_wins']
);

// Default tiers in leaderboard_rewards_admin must match the approved reference JSON.
for (const board of ['cultivation_realm', 'enlightenment', 'combat_power']) {
    assert.deepEqual(defaultTiersByBoard[board], legacyRef.boards[board].tiers);
}

// Config tables must no longer store system.leaderboard_rewards.
const configTablesTs = fs.readFileSync(path.join(root, 'nakama/data/modules/config_tables.ts'), 'utf8');
assert(!configTablesTs.includes('leaderboard_rewards:'), 'config_tables.ts must not embed system.leaderboard_rewards');
assert(configTablesTs.includes('seedDefaultLeaderboardRewards'), 'config_tables.ts must invoke seedDefaultLeaderboardRewards');

// Flexible tier validation & rejection of overlap / gaps-with-overlap / bad rewards.
assert(normalizeTiers([{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 100 }] }]).tiers.length === 1);
assert(normalizeTiers([
    { from: 11, to: 50, rewards: [{ type: 'resource', id: 'gold', amount: 1000 }] },
    { from: 1, to: 10, rewards: [{ type: 'item', id: 'talisman_enhance_charm', amount: 2 }] },
]).tiers[0].from === 1, 'Tiers are sorted ascending by rank');

for (const badTiers of [
    [],
    [{ from: 0, to: 1, rewards: [{ type: 'resource', id: 'gems', amount: 10 }] }],
    [{ from: 5, to: 3, rewards: [{ type: 'resource', id: 'gems', amount: 10 }] }],
    [
        { from: 1, to: 10, rewards: [{ type: 'resource', id: 'gems', amount: 10 }] },
        { from: 10, to: 20, rewards: [{ type: 'resource', id: 'gems', amount: 5 }] },
    ],
    [{ from: 1, to: 1, rewards: [{ type: 'resource', id: 'exp', amount: 10 }] }],
    [{ from: 1, to: 1, rewards: [{ type: 'random_item', pool: [], amount: 1 }] }],
    [{ from: 1, to: 1, rewards: [{ type: 'random_item', pool: ['a', 'a'], amount: 1 }] }],
    [{ from: 1, to: 1, rewards: [{ type: 'item', id: 'BAD-ID!', amount: 1 }] }],
]) {
    const res = normalizeTiers(badTiers);
    assert(res.error && !res.tiers, 'Expected tier validation error for: ' + JSON.stringify(badTiers));
}

assert(validWeekly({
    schema_version: 2,
    enabled: true,
    claim_days: 30,
    boards: {
        best_wave: { enabled: true, claim_days: 14, tiers: [{ from: 1, to: 3, rewards: [{ type: 'resource', id: 'gems', amount: 50 }] }] },
    },
}));

// Publishing system config succeeds without system.leaderboard_rewards and bootstrap strips legacy field.
for (const name of ['feature_unlocks', 'config_rpc', 'monetization_rpc', 'sweep_rpc', 'resource_rpc']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', name + '.js'), 'utf8'), context);
}

let published = 0;
let lastInsertedSnapshot = null;
const draft = {
    min_app_version: '1.0.0',
    latest_app_version: '1.0.0',
    ads_enabled: false,
    payment_enabled: false,
    rewarded_ads: JSON.parse(fs.readFileSync(path.join(root, 'data/rewarded_ads.json'), 'utf8')),
    stamina_max: 30,
    stamina_storage_max: 200,
    stamina_ad_reward: 15,
    stamina_purchase_amount: 15,
    stamina_purchase_prices: [30, 40, 50, 60, 70],
};
Object.assign(draft, require('./fixtures/stamina_policy.cjs')().snapshot.system);
draft.tower_sweep = JSON.parse(vm.runInContext('JSON.stringify(TOWER_SWEEP_DEFAULTS)', context));
draft.stage_sweep = JSON.parse(vm.runInContext('JSON.stringify(SWEEP_DEFAULTS)', context));
draft.feature_unlocks = JSON.parse(vm.runInContext('JSON.stringify(FEATURE_DEFAULTS)', context));
draft.realm_milestones = JSON.parse(vm.runInContext('JSON.stringify(REALM_MILESTONE_DEFAULTS)', context));

const nk = {
    sqlQuery(query) {
        if (query.includes('SELECT module, key')) {
            return Object.entries(draft).map(([key, value]) => ({
                module: 'system',
                key,
                value_type: typeof value === 'boolean' ? 'bool' : typeof value === 'string' ? 'string' : 'json',
                value: typeof value === 'string' ? value : JSON.stringify(value),
            }));
        }
        if (query.includes('FROM remote_config_releases')) {
            return [{
                config_version: 1,
                min_app_version: '1.0.0',
                latest_app_version: '1.0.0',
                store_url: '',
                server_time: 1700000000,
                snapshot: { system: { ...draft, leaderboard_rewards: legacyRef } },
            }];
        }
        throw Error(query);
    },
    sqlExec(query, args) {
        if (query.includes('INSERT INTO remote_config_releases')) {
            published++;
            lastInsertedSnapshot = JSON.parse(args[1]);
        }
    },
};

const publish = vm.runInContext('publishConfigRelease', context);
const bootstrap = vm.runInContext('getConfigBootstrap', context);
const admin = { userId: 'admin', env: { CONFIG_ADMIN_USER_ID: 'admin' } };

assert.equal(JSON.parse(publish(admin, {}, nk, '{}')).status, 'ok');
assert.equal(published, 1);
assert.equal(lastInsertedSnapshot.system.leaderboard_rewards, undefined);

const bootResp = JSON.parse(bootstrap(admin, {}, nk, JSON.stringify({ platform: 'android', app_version: '1.0.0' })));
assert.equal(bootResp.status, 'ok');
assert.equal(bootResp.config.system.leaderboard_rewards, undefined, 'get_config_bootstrap must strip legacy leaderboard_rewards');

console.log('PASS weekly config: 7 boards, flexible non-overlapping tiers, decoupled config publish and bootstrap strip');
