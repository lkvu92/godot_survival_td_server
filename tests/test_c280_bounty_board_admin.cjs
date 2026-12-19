// C280: Self-contained unit & integration test for Huyền Thưởng Bảng relational DB, projection sync, and 6 admin RPCs.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert/strict');

const root = path.join(__dirname, '..');
const seedEventsPayload = JSON.parse(fs.readFileSync(path.join(root, 'data/events.json'), 'utf8'));

const context = vm.createContext({
    Buffer,
    console,
    isConfigAdmin: (ctx) => Boolean(ctx && ctx.userId === 'admin-1'),
    parseJsonb: (val) => (typeof val === 'string' ? JSON.parse(val) : val),
    readContentConfig: (nk, id) => {
        const rows = nk.sqlQuery("SELECT payload FROM game_content_configs WHERE id = $1 AND active = TRUE", [id]);
        return rows.length ? rows[0].payload : {};
    },
    getActiveRemoteConfig: (nk) => ({
        version: nk.__state.releaseVersion,
        config: {
            system: {
                rewarded_ads: nk.__state.publishedRewardedAds,
            },
        },
    }),
    validRewardedAdsConfig: (cfg) => {
        return Boolean(
            cfg &&
            cfg.schema_version === 2 &&
            cfg.placements &&
            cfg.placements.daily_mission_talisman_fragment_ad &&
            cfg.daily_mission &&
            cfg.daily_mission.completion_count <= cfg.placements.daily_mission_talisman_fragment_ad.daily_limit
        );
    },
    publishValidatedConfig: (actor, nk) => {
        nk.__state.releaseVersion += 1;
        nk.__state.publishedRewardedAds = JSON.parse(nk.__state.draftRewardedAdsJson);
        return JSON.stringify({ status: 'ok', config_version: nk.__state.releaseVersion });
    },
    readVipProgress: () => ({ level: 2 }),
    monetizationMode: () => 'production',
    vipScaleRewardGrants: (_nk, grants, vipLevel) => {
        return (grants || []).map((g) => ({
            ...g,
            amount: Math.floor(Number(g.amount || 0) * (1 + Number(vipLevel || 0) * 0.10)),
        }));
    },
});

vm.runInContext(
    fs.readFileSync(path.join(root, 'nakama/data/modules/build/event_service_rpc.js'), 'utf8'),
    context
);

const fn = (name) => vm.runInContext(name, context);

const NOW_MS = Date.parse('2026-01-06T05:00:00.000Z'); // Inside weekly_demon_hunt & monthly_ascension_trial

function createMockNakama() {
    let auditSeq = 1;
    let questSeq = 1;
    const state = {
        contentConfigs: {
            events: JSON.parse(JSON.stringify(seedEventsPayload)),
        },
        campaigns: seedEventsPayload.events.map((c, index) => ({
            event_id: c.event_id, server_id: '__global__', version: c.version,
            active: c.active !== false, sort_order: index + 1, title: c.title,
            subtitle: c.subtitle || '', banner_title: c.banner_title || c.title,
            description: c.description || '', route_id: c.route_id || '',
            required_level: c.requirements?.level || 1, required_vip: c.requirements?.vip || 0,
            timezone: 'Asia/Ho_Chi_Minh', starts_at: c.starts_at, ends_at: c.ends_at,
            recurrence_interval: c.recurrence?.interval || 'none', revision: '1',
            created_by: 'migration', updated_by: 'migration',
            created_at: new Date(NOW_MS).toISOString(), updated_at: new Date(NOW_MS).toISOString(),
        })),
        quests: seedEventsPayload.events.flatMap((c) => (c.quests || []).map((q, index) => ({
            id: index + 1, event_id: c.event_id, quest_id: q.quest_id, sort_order: index + 1,
            name: q.name, quest_type: q.type, target: q.target,
            icon_type: q.icon_type || 'pack', icon_key: q.icon_key || 'gem_pouch',
            filters: q.filters || {}, normal_rewards: q.rewards?.normal || [],
            vip_required_level: q.rewards?.vip?.required_vip || 1,
            vip_rewards: q.rewards?.vip?.grants || [],
        }))),
        audits: [{ id: '0', event_id: '__all__', actor: 'system', action: 'legacy_migration',
            reason: 'Migration 364', details: {}, created_at: new Date(NOW_MS).toISOString() }],
        items: [
            { id: 'element_enlightenment_charm', display_name: 'Ngộ Đạo Phù', rarity: 'rare', category: 'consumable', icon_id: 'charm_1', attributes: {} },
            { id: 'talisman_enhance_charm', display_name: 'Luyện Bảo Phù', rarity: 'epic', category: 'consumable', icon_id: 'charm_2', attributes: {} },
            { id: 'talisman_fragment_1', display_name: 'Mảnh Thanh Vân Kiếm', rarity: 'common', category: 'talisman_fragment', icon_id: 'frag_1', attributes: { quality: 'low' } },
            { id: 'talisman_fragment_16', display_name: 'Mảnh Huyền Băng Ấn', rarity: 'rare', category: 'talisman_fragment', icon_id: 'frag_16', attributes: { quality: 'medium' } },
            { id: 'stone_fire_low', display_name: 'Hỏa Tinh Thạch (Hạ)', rarity: 'common', category: 'rune', icon_id: 'stone_fire', attributes: {} },
        ],
        stages: [
            { id: 'stage_flame_frontier', display_name: 'Hỏa Viêm Biên Giới', arc_id: 'arc_2', level: 1, sort_order: 1 },
            { id: 'stage_1_02', display_name: 'Băng Tuyết Sơn', arc_id: 'arc_1', level: 11, sort_order: 2 },
        ],
        talismans: [
            { id: 1, display_name: 'Thanh Vân Kiếm', element: 'metal', tier: 'low' },
            { id: 2, display_name: 'Huyền Băng Ấn', element: 'water', tier: 'medium' },
        ],
        releaseVersion: 7,
        draftRewardedAdsJson: JSON.stringify({
            schema_version: 2,
            placements: {
                daily_mission_talisman_fragment_ad: { type: 'daily_fragment', enabled: true, amount: 1, daily_limit: 3 },
            },
            daily_mission: { completion_count: 3, fragment_quality: 'low' },
        }),
        publishedRewardedAds: {
            schema_version: 2,
            placements: {
                daily_mission_talisman_fragment_ad: { type: 'daily_fragment', enabled: true, amount: 1, daily_limit: 3 },
            },
            daily_mission: { completion_count: 3, fragment_quality: 'low' },
        },
        storage: {},
    };

    const toVnIso = (isoStr) => {
        const ms = Date.parse(isoStr);
        const shifted = new Date(ms + 7 * 3600 * 1000);
        return shifted.toISOString().slice(0, 19) + '+07:00';
    };

    const nk = {
        __state: state,
        sqlExec(query, args = []) {
            assert.doesNotMatch(query, /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|FUNCTION)\b/i,
                'RPC must not run schema DDL');
            if (query.includes('INSERT INTO admin_event_campaign_audit')) {
                const isMigration = query.includes("'legacy_migration'");
                const isDailyAd = query.includes("'daily_ad_save'");
                const isToggle = query.includes("'toggle'");
                const isDelete = query.includes("'delete'");
                state.audits.push({
                    id: String(auditSeq++),
                    event_id: isMigration ? '__all__' : isDailyAd ? 'daily_mission_talisman_fragment_ad' : args[0],
                    actor: isMigration ? 'system' : isDailyAd ? args[0] : args[1],
                    action: isMigration
                        ? 'legacy_migration'
                        : isDailyAd
                          ? 'daily_ad_save'
                          : isToggle
                            ? 'toggle'
                            : isDelete
                              ? 'delete'
                              : args[2],
                    reason: isMigration
                        ? 'Auto-migrated'
                        : isDailyAd
                          ? args[1]
                          : isToggle || isDelete
                            ? args[2]
                            : args[3],
                    details: JSON.parse(
                        isMigration ? args[0] : isDailyAd ? args[2] : isToggle || isDelete ? args[3] : args[4]
                    ),
                    created_at: new Date(NOW_MS).toISOString(),
                });
                return;
            }
            if (query.includes('INSERT INTO game_event_campaigns')) {
                const eventId = args[0];
                if (state.campaigns.some((c) => c.event_id === eventId)) return;
                const isMigration = query.includes("'migration'");
                state.campaigns.push({
                    event_id: eventId,
                    server_id: '__global__',
                    version: Number(args[1]),
                    active: Boolean(args[2]),
                    sort_order: Number(args[3]),
                    title: String(args[4]),
                    subtitle: String(args[5]),
                    banner_title: String(args[6]),
                    description: String(args[7]),
                    route_id: String(args[8]),
                    required_level: Number(args[9]),
                    required_vip: Number(args[10]),
                    timezone: 'Asia/Ho_Chi_Minh',
                    starts_at: String(args[11]),
                    ends_at: String(args[12]),
                    recurrence_interval: String(args[13]),
                    revision: '1',
                    created_by: isMigration ? 'migration' : String(args[14]),
                    updated_by: isMigration ? 'migration' : String(args[14]),
                    created_at: new Date(NOW_MS).toISOString(),
                    updated_at: new Date(NOW_MS).toISOString(),
                });
                return;
            }
            if (query.includes('DELETE FROM game_event_quests WHERE event_id = $1')) {
                state.quests = state.quests.filter((q) => q.event_id !== args[0]);
                return;
            }
            if (query.includes('INSERT INTO game_event_quests')) {
                const eventId = args[0];
                const questId = args[1];
                if (state.quests.some((q) => q.event_id === eventId && q.quest_id === questId)) return;
                state.quests.push({
                    id: questSeq++,
                    event_id: eventId,
                    quest_id: questId,
                    sort_order: Number(args[2]),
                    name: String(args[3]),
                    quest_type: String(args[4]),
                    target: Number(args[5]),
                    icon_type: String(args[6]),
                    icon_key: String(args[7]),
                    filters: JSON.parse(args[8]),
                    normal_rewards: JSON.parse(args[9]),
                    vip_required_level: Number(args[10]),
                    vip_rewards: JSON.parse(args[11]),
                });
                return;
            }
            if (query.includes('INSERT INTO game_content_configs')) {
                state.contentConfigs.events = JSON.parse(args[0]);
                return;
            }
            if (query.includes('INSERT INTO remote_config_settings')) {
                state.draftRewardedAdsJson = args[0];
                return;
            }
            throw new Error('Unhandled sqlExec: ' + query);
        },
        sqlQuery(query, args = []) {
            if (query.includes("to_regclass('game_event_campaigns')")) {
                return [{ reg: 'game_event_campaigns' }];
            }
            if (query.includes("FROM admin_event_campaign_audit WHERE action = 'legacy_migration'")) {
                return state.audits.filter((a) => a.action === 'legacy_migration');
            }
            if (query.includes('SELECT COUNT(*)::INT AS c FROM game_event_campaigns')) {
                return [{ c: state.campaigns.length }];
            }
            if (query.includes("FROM game_content_configs WHERE id = 'events'") || query.includes('FROM game_content_configs WHERE id = $1')) {
                return state.contentConfigs.events ? [{ payload: state.contentConfigs.events }] : [];
            }
            if (query.includes('FROM game_event_campaigns') && query.includes('starts_at_iso')) {
                const includeInactive = !query.includes('WHERE active = TRUE');
                return state.campaigns
                    .filter((c) => includeInactive || c.active)
                    .slice()
                    .sort((a, b) => (a.sort_order - b.sort_order) || a.event_id.localeCompare(b.event_id))
                    .map((c) => ({
                        ...c,
                        starts_at_iso: toVnIso(c.starts_at),
                        ends_at_iso: toVnIso(c.ends_at),
                        created_at_iso: c.created_at,
                        updated_at_iso: c.updated_at,
                    }));
            }
            if (query.includes('FROM game_event_quests')) {
                return state.quests
                    .slice()
                    .sort((a, b) => a.event_id.localeCompare(b.event_id) || (a.sort_order - b.sort_order) || (a.id - b.id));
            }
            if (query.includes('SELECT (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))')) {
                return [{ server_time_ms: String(NOW_MS) }];
            }
            if (query.includes("FROM remote_config_settings WHERE module = 'system' AND key = 'rewarded_ads'")) {
                return [{ value: state.draftRewardedAdsJson }];
            }
            if (query.includes('SELECT id, display_name, arc_id, level FROM game_stages')) {
                return state.stages;
            }
            if (query.includes('SELECT id, display_name, element, tier FROM game_talismans')) {
                return state.talismans;
            }
            if (query.includes('SELECT id, display_name, rarity, category, icon_id FROM game_items')) {
                return state.items;
            }
            if (query.includes('FROM admin_event_campaign_audit') && query.includes('LIMIT 15')) {
                const eid = args[0];
                return state.audits
                    .filter((a) => a.event_id === eid || a.event_id === '__all__')
                    .slice()
                    .reverse()
                    .slice(0, 15);
            }
            if (query.includes('SELECT event_id, version, revision::TEXT AS revision FROM game_event_campaigns WHERE event_id = $1')) {
                return state.campaigns.filter((c) => c.event_id === args[0]);
            }
            if (query.includes('SELECT id FROM game_items WHERE id IN')) {
                const wanted = JSON.parse(args[0]);
                return state.items.filter((it) => wanted.includes(it.id)).map((it) => ({ id: it.id }));
            }
            if (query.includes('SELECT id FROM game_stages WHERE id IN')) {
                const wanted = JSON.parse(args[0]);
                return state.stages.filter((st) => wanted.includes(st.id)).map((st) => ({ id: st.id }));
            }
            if (query.includes('SELECT id FROM game_talismans WHERE id = ANY')) {
                const wanted = args[0].replace(/[{}]/g, '').split(',').map(Number);
                return state.talismans.filter((t) => wanted.includes(t.id)).map((t) => ({ id: t.id }));
            }
            if (query.includes('UPDATE game_event_campaigns') && query.includes('SET version = $3')) {
                const idx = state.campaigns.findIndex((c) => c.event_id === args[0] && String(c.revision) === String(args[1]));
                if (idx < 0) return [];
                const nextRev = String(Number(state.campaigns[idx].revision) + 1);
                state.campaigns[idx] = {
                    ...state.campaigns[idx],
                    version: Number(args[2]),
                    active: Boolean(args[3]),
                    sort_order: Number(args[4]),
                    title: String(args[5]),
                    subtitle: String(args[6]),
                    banner_title: String(args[7]),
                    description: String(args[8]),
                    route_id: String(args[9]),
                    required_level: Number(args[10]),
                    required_vip: Number(args[11]),
                    starts_at: String(args[12]),
                    ends_at: String(args[13]),
                    recurrence_interval: String(args[14]),
                    revision: nextRev,
                    updated_by: String(args[15]),
                    updated_at: new Date(NOW_MS).toISOString(),
                };
                return [{ event_id: args[0], revision: nextRev }];
            }
            if (query.includes('UPDATE game_event_campaigns') && query.includes('SET active = $3')) {
                const idx = state.campaigns.findIndex((c) => c.event_id === args[0] && String(c.revision) === String(args[1]));
                if (idx < 0) return [];
                const nextRev = String(Number(state.campaigns[idx].revision) + 1);
                state.campaigns[idx] = {
                    ...state.campaigns[idx],
                    active: Boolean(args[2]),
                    revision: nextRev,
                    updated_by: String(args[3]),
                };
                return [state.campaigns[idx]];
            }
            if (query.includes('DELETE FROM game_event_campaigns')) {
                const idx = state.campaigns.findIndex((c) => c.event_id === args[0] && String(c.revision) === String(args[1]));
                if (idx < 0) return [];
                const [removed] = state.campaigns.splice(idx, 1);
                state.quests = state.quests.filter((q) => q.event_id !== removed.event_id);
                return [removed];
            }
            if (query.includes('SELECT 1 FROM game_event_campaigns WHERE event_id = $1')) {
                return state.campaigns.filter((c) => c.event_id === args[0]);
            }
            if (query.includes("FROM game_items WHERE category = 'talisman_fragment' AND attributes->>'quality' = $1")) {
                const q = args[0];
                const count = state.items.filter((i) => i.category === 'talisman_fragment' && i.attributes.quality === q).length;
                return [{ c: count }];
            }
            throw new Error('Unhandled sqlQuery: ' + query);
        },
        storageRead(reqs) {
            return reqs
                .map((r) => state.storage[`${r.collection}:${r.key}:${r.userId}`])
                .filter(Boolean);
        },
        storageWrite(writes) {
            for (const w of writes) {
                state.storage[`${w.collection}:${w.key}:${w.userId}`] = {
                    collection: w.collection,
                    key: w.key,
                    userId: w.userId,
                    value: w.value,
                    version: 'v2',
                };
            }
            return writes;
        },
    };

    return nk;
}

const nk = createMockNakama();
const adminCtx = { userId: 'admin-1' };
const logger = { info() {}, warn() {}, error() {} };

const expectedSeedCount = seedEventsPayload.events.length;
const expectedQuestCount = seedEventsPayload.events.reduce((acc, c) => acc + (c.quests ? c.quests.length : 0), 0);

// 1. Test list against schema and rows prepared by migration 364
const listRes1 = JSON.parse(fn('rpcAdminEventCampaignList')(adminCtx, logger, nk, '{}'));
assert.equal(listRes1.success, true);
assert.equal(listRes1.data.campaigns.length, expectedSeedCount, 'Should read migrated campaigns');
assert.equal(listRes1.data.stats.total, expectedSeedCount);
assert.equal(listRes1.data.stats.total_quests, expectedQuestCount);
assert.equal(listRes1.data.daily_ad_mission.completion_count, 3);
assert.equal(listRes1.data.reference_options.stages.length, 2);
assert.equal(listRes1.data.reference_options.talismans.length, 2);

// 2. Test admin_event_campaign_get
const getRes = JSON.parse(fn('rpcAdminEventCampaignGet')(adminCtx, logger, nk, JSON.stringify({ event_id: 'weekly_adventurer_v1' })));
assert.equal(getRes.success, true);
assert.equal(getRes.data.item.event_id, 'weekly_adventurer_v1');
assert.equal(getRes.data.item.quests.length, 3);
assert.ok(getRes.data.item.upcoming_occurrences.length >= 2, 'Weekly event should compute upcoming occurrences');

// 3. Test admin_event_campaign_save (Create new campaign with specific_stage_clear & random_item)
const createPayload = {
    is_create: true,
    reason: 'Tạo sự kiện Tết Tiên Giới',
    campaign: {
        event_id: 'tet_tien_gioi_2026',
        version: 1,
        active: true,
        sort_order: 4,
        title: 'Tết Tiên Giới 2026',
        subtitle: 'Sự kiện đặc biệt',
        banner_title: 'Đón Xuân Tiên Giới',
        description: 'Vượt ải chỉ định nhận túi mảnh Pháp Bảo',
        route_id: 'arc_select',
        required_level: 5,
        required_vip: 0,
        starts_at: '2026-01-01T00:00:00+07:00',
        ends_at: '2026-01-20T23:59:59+07:00',
        recurrence_interval: 'none',
        quests: [
            {
                quest_id: 'clear_flame_frontier',
                name: 'Vượt Hỏa Viêm Biên Giới',
                type: 'specific_stage_clear',
                target: 2,
                icon_type: 'ui',
                icon_key: 'play',
                filters: { stage_ids: ['stage_flame_frontier'] },
                normal_rewards: [
                    { type: 'resource', id: 'gems', amount: 50 },
                    { type: 'random_item', pool: ['talisman_fragment_1', 'talisman_fragment_16'], amount: 2 },
                ],
                vip_required_level: 2,
                vip_rewards: [
                    { type: 'resource', id: 'gems', amount: 120 },
                    { type: 'item', id: 'talisman_enhance_charm', amount: 1 },
                ],
            },
        ],
    },
};

const createRes = JSON.parse(fn('rpcAdminEventCampaignSave')(adminCtx, logger, nk, JSON.stringify(createPayload)));
assert.equal(createRes.success, true, createRes.message);
assert.equal(createRes.data.item.event_id, 'tet_tien_gioi_2026');
assert.equal(createRes.data.item.revision, '1');
assert.equal(nk.__state.contentConfigs.events.events.length, expectedSeedCount + 1, 'Dual-projection into game_content_configs must include new campaign');

// 4. Test validation: reject non-existent item_id & recurrence overlap
const badItemPayload = JSON.parse(JSON.stringify(createPayload));
badItemPayload.is_create = false;
badItemPayload.expected_revision = '1';
badItemPayload.campaign.quests[0].normal_rewards = [{ type: 'item', id: 'non_existent_item_xyz', amount: 1 }];
const badItemRes = JSON.parse(fn('rpcAdminEventCampaignSave')(adminCtx, logger, nk, JSON.stringify(badItemPayload)));
assert.equal(badItemRes.success, false);
assert.equal(badItemRes.code, 422);

const overlapPayload = JSON.parse(JSON.stringify(createPayload));
overlapPayload.is_create = false;
overlapPayload.expected_revision = '1';
overlapPayload.campaign.recurrence_interval = 'week'; // duration is 20 days >= 7 days
const overlapRes = JSON.parse(fn('rpcAdminEventCampaignSave')(adminCtx, logger, nk, JSON.stringify(overlapPayload)));
assert.equal(overlapRes.success, false);
assert.equal(overlapRes.code, 422);

// 5. Test update with bump_version = true and CAS conflict check
const updatePayload = JSON.parse(JSON.stringify(createPayload));
updatePayload.is_create = false;
updatePayload.expected_revision = '1';
updatePayload.bump_version = true;
updatePayload.campaign.title = 'Tết Tiên Giới 2026 (Mở Rộng)';
const updateRes = JSON.parse(fn('rpcAdminEventCampaignSave')(adminCtx, logger, nk, JSON.stringify(updatePayload)));
assert.equal(updateRes.success, true);
assert.equal(updateRes.data.item.version, 2, 'bump_version must increment version to 2');
assert.equal(updateRes.data.item.revision, '2');

const staleRes = JSON.parse(fn('rpcAdminEventCampaignSave')(adminCtx, logger, nk, JSON.stringify(updatePayload)));
assert.equal(staleRes.success, false);
assert.equal(staleRes.code, 409, 'Stale expected_revision must return 409 conflict');

// 6. Test admin_event_campaign_toggle & admin_event_campaign_delete
const toggleRes = JSON.parse(
    fn('rpcAdminEventCampaignToggle')(
        adminCtx,
        logger,
        nk,
        JSON.stringify({ event_id: 'tet_tien_gioi_2026', expected_revision: '2', active: false, reason: 'Tạm đóng bảo trì' })
    )
);
assert.equal(toggleRes.success, true);
assert.equal(toggleRes.data.item.active, false);
assert.equal(toggleRes.data.item.revision, '3');

const delRes = JSON.parse(
    fn('rpcAdminEventCampaignDelete')(
        adminCtx,
        logger,
        nk,
        JSON.stringify({ event_id: 'tet_tien_gioi_2026', expected_revision: '3', reason: 'Xóa sự kiện test' })
    )
);
assert.equal(delRes.success, true);
assert.equal(delRes.data.deleted_event_id, 'tet_tien_gioi_2026');
assert.equal(nk.__state.contentConfigs.events.events.length, expectedSeedCount, 'Projection must reflect deletion');

// 7. Test admin_event_daily_ad_save
const dailyAdRes = JSON.parse(
    fn('rpcAdminEventDailyAdSave')(
        adminCtx,
        logger,
        nk,
        JSON.stringify({
            enabled: true,
            amount: 2,
            daily_limit: 4,
            completion_count: 4,
            fragment_quality: 'medium',
            publish_now: true,
            reason: 'Nâng thưởng quảng cáo ngày lên Trung Phẩm',
        })
    )
);
assert.equal(dailyAdRes.success, true, dailyAdRes.message);
assert.equal(dailyAdRes.data.daily_ad_mission.amount, 2);
assert.equal(dailyAdRes.data.daily_ad_mission.completion_count, 4);
assert.equal(dailyAdRes.data.daily_ad_mission.fragment_quality, 'medium');
assert.equal(dailyAdRes.data.daily_ad_mission.active_config_version, 8);

const dailyProgress = new Map();
const dailyRuntime = {
    sqlQuery: () => [{stage_id: 'stage_2_02', level_id: 'epic'}],
    storageRead: refs => refs.map(ref => dailyProgress.get(ref.key)).filter(Boolean),
    storageWrite: writes => writes.forEach(write => {
        const old = dailyProgress.get(write.key);
        assert.equal(write.version, old?.version ?? '*');
        dailyProgress.set(write.key, {...write, version: String(dailyProgress.size + 1)});
    }),
};
const dailyProfile = {completed_stage_levels: [{stage_id: 'stage_2_02', level_id: 'epic'}]};
const sunday = Date.parse('2026-12-13T23:59:59+07:00');
assert.equal(context.dailyStageBountyWrite(dailyRuntime, 'user', {}, sunday, 'stage_2_02', 'epic', 1), null);
assert.equal(context.dailyStageBountyWrite(dailyRuntime, 'user', dailyProfile, sunday, 'stage_2_02', 'normal', 1), null);
const firstClear = context.dailyStageBountyWrite(dailyRuntime, 'user', dailyProfile, sunday, 'stage_2_02', 'epic', 1);
assert.equal(firstClear.value.progress.assigned_stage_three, 1);
dailyRuntime.storageWrite([firstClear]);
const batch = context.dailyStageBountyWrite(dailyRuntime, 'user', dailyProfile, sunday, 'stage_2_02', 'epic', 4);
assert.equal(batch.value.progress.assigned_stage_three, 3);
dailyRuntime.storageWrite([batch]);
assert.equal(context.dailyStageBountyWrite(dailyRuntime, 'user', dailyProfile, sunday, 'stage_2_02', 'epic', 1), null);
const nextDay = context.dailyStageBountyWrite(dailyRuntime, 'user', dailyProfile, sunday + 1000, 'stage_2_02', 'epic', 1);
assert.notEqual(nextDay.key, firstClear.key);
assert.equal(nextDay.value.progress.assigned_stage_three, 1);

console.log('PASS C280 Huyền Thưởng Bảng relational DB, projection sync, and 6 admin RPCs');
