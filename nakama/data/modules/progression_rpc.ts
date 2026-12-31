// Permanent progression is server-owned. In-run rules/transitions are defined
// below; durable live in-run routing is still pending.

interface C277StaticCatalog {
    stamp: string;
    rawProgression: Record<string, unknown>;
    overlaidProgression: Record<string, unknown>;
    combatRules: Record<string, unknown>;
    thanLuanCfg: Record<string, unknown>;
    spiritRoots: any[];
    spiritRootTemplates: any[];
    persistentLevelingRules: PersistentLeveling;
    sweepCfg: any;
    towerSweepCfg: any;
    combatLeveling: { version: number; max_level: number; exp_required: number[] };
    release: { config_version: number; min_app_version: string; latest_app_version: string; store_url: string; snapshot: Record<string, unknown>; rules: Record<string, unknown> } | null;
    latestReleaseRows: Record<string, unknown>[];
    enemyCatalogStateRows: Record<string, unknown>[];
    contentVersion: string;
    enemyFramework: Record<string, unknown>;
    heroesById: Record<string, Record<string, unknown>>;
    heroesList: Record<string, unknown>[];
    skillsById: Record<string, Record<string, unknown>>;
    skillsList: Record<string, unknown>[];
    itemsById: Record<string, Record<string, unknown>>;
    talismanItemsList: Record<string, unknown>[];
    talismansList: Record<string, unknown>[];
    thanLuanCfgRows: Record<string, unknown>[];
    thanLuanLevelRows: Record<string, unknown>[];
    arcsList: Record<string, unknown>[];
    arcsById: Record<string, Record<string, unknown>>;
    stagesList: Record<string, unknown>[];
    stagesById: Record<string, Record<string, unknown>>;
    stagesByArcId: Record<string, Record<string, unknown>[]>;
    stageLevelsByPair: Record<string, Record<string, unknown>>;
    stageWavesByStageId: Record<string, Record<string, unknown>[]>;
    arcModeRows: Record<string, unknown>[];
    roadmap: Record<string, unknown>;
    roadmapSha: string;
    activeReleaseId: string;
    hasPackCols: boolean;
    combatPowerCatalog: Record<string, unknown>;
    stageWaveCache: Record<string, Record<string, unknown>>;
    heroStaticCache: Record<string, Record<string, unknown>>;
    validatedStageDocs: Record<string, boolean>;
    contentConfigsById: Record<string, unknown>;
    staminaCfg: Record<string, unknown> | null;
    vipCfg: Record<string, unknown> | null | undefined;
    defaultHeroStates: Record<string, unknown>[];
    meridianBundle?: Record<string, any> | null;
    heroDomainBundle?: Record<string, any> | null;
    talismanDbById?: Record<number, any>;
    validatedSpiritRoots?: any[];
    serializedAllCatalog?: Record<string, string>;
}

const _C277_CATALOG_MAP = new Map<string, C277StaticCatalog>();
let _C277_STAMP_CHECKED_AT = 0;
function c277InvalidateCatalogCache(): void { _C277_STAMP_CHECKED_AT = 0; }
const _C277_ROADMAP_SCOPE_MAP = new Map<string, Record<string, unknown>>();
const _C277_PACK_CACHE_MAP = new Map<string, Record<string, unknown>>();
const _C277_ROADMAP_SHA_CACHE_MAP = new Map<string, Record<string, unknown>>();

function c277IsNativeNakama(nk: nkruntime.Nakama): boolean {
    if (!nk || typeof nk.sqlQuery !== 'function' || (nk as any).__c277NoCache) return false;
    return typeof (nk as any).leaderboardRecordWrite === 'function';
}

// The bundle is consumed as text. Avoid materializing an extra JSONB tree.
// Keep the roadmap digest on canonical JSONB for replay compatibility.
const C277_CATALOG_STAMP_SQL = `WITH stamp_calc AS MATERIALIZED (
  SELECT md5(string_agg(tag, '|')) AS stamp FROM (
    SELECT 'cv:'||(CASE WHEN to_regclass('public.static_catalog_version') IS NOT NULL
                        THEN COALESCE((SELECT config_version::TEXT FROM public.static_catalog_version WHERE id=1), '0')
                        ELSE '0' END) AS tag
    UNION ALL SELECT 'cfg:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) AS tag FROM game_config
    UNION ALL SELECT 'rel:'||COALESCE(max(config_version),0)||':'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM remote_config_releases
    UNION ALL SELECT 'ecs:'||COALESCE(max(revision),0)||':'||COALESCE(max(active_release),0)||':'||COALESCE(sum(xmin::text::bigint),0) FROM enemy_catalog_state
    UNION ALL SELECT 'her:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_heroes
    UNION ALL SELECT 'skl:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_skills
    UNION ALL SELECT 'itm:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_items
    UNION ALL SELECT 'spr:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_spirit_roots
    UNION ALL SELECT 'spl:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_spirit_root_levels
    UNION ALL SELECT 'spt:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_spirit_root_level_templates
    UNION ALL SELECT 'tlc:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_than_luan_config
    UNION ALL SELECT 'tll:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_than_luan_levels
    UNION ALL SELECT 'mrdc:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_meridian_config
    UNION ALL SELECT 'mrdl:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_meridian_constellations
    UNION ALL SELECT 'mrdn:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_meridian_nodes
    UNION ALL SELECT 'hdc:'||(CASE WHEN to_regclass('public.game_hero_domain_config') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_hero_domain_config)
                        ELSE '0' END)
    UNION ALL SELECT 'hdl:'||(CASE WHEN to_regclass('public.game_hero_domain_levels') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_hero_domain_levels)
                        ELSE '0' END)
    UNION ALL SELECT 'hdk:'||(CASE WHEN to_regclass('public.game_hero_domain_kits') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_hero_domain_kits)
                        ELSE '0' END)
    UNION ALL SELECT 'arc:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_arcs
    UNION ALL SELECT 'stg:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_stages
    UNION ALL SELECT 'lvl:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_stage_levels
    UNION ALL SELECT 'wav:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_stage_waves
    UNION ALL SELECT 'tal:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_talismans
    UNION ALL SELECT 'tlt:'||(CASE WHEN to_regclass('public.game_talisman_level_templates') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_talisman_level_templates)
                        ELSE '0' END)
    UNION ALL SELECT 'tlvl:'||(CASE WHEN to_regclass('public.game_talisman_levels') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_talisman_levels)
                        ELSE '0' END)
    UNION ALL SELECT 'enm:'||(CASE WHEN to_regclass('public.game_enemies') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_enemies)
                        ELSE '0' END)
    UNION ALL SELECT 'crd:'||(CASE WHEN to_regclass('public.game_cards') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_cards)
                        ELSE '0' END)
    UNION ALL SELECT 'eff:'||(CASE WHEN to_regclass('public.game_effects') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_effects)
                        ELSE '0' END)
    UNION ALL SELECT 'stp:'||(CASE WHEN to_regclass('public.game_store_products') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_store_products)
                        ELSE '0' END)
    UNION ALL SELECT 'stpp:'||(CASE WHEN to_regclass('public.game_store_platform_products') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_store_platform_products)
                        ELSE '0' END)
    UNION ALL SELECT 'stpr:'||(CASE WHEN to_regclass('public.game_store_product_rewards') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_store_product_rewards)
                        ELSE '0' END)
    UNION ALL SELECT 'evc:'||(CASE WHEN to_regclass('public.game_event_campaigns') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_event_campaigns)
                        ELSE '0' END)
    UNION ALL SELECT 'evq:'||(CASE WHEN to_regclass('public.game_event_quests') IS NOT NULL
                        THEN (SELECT count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_event_quests)
                        ELSE '0' END)
    UNION ALL SELECT 'cnt:'||count(*)||':'||COALESCE(sum(xmin::text::bigint),0) FROM game_content_configs
    UNION ALL SELECT 'cra:'||(CASE WHEN to_regclass('log_economy.content_release_active') IS NOT NULL
                        THEN COALESCE((SELECT release_id FROM log_economy.content_release_active WHERE id=1),'')
                        ELSE '' END)
  ) s
)
SELECT st.stamp,
  CASE WHEN st.stamp = $1 THEN NULL ELSE json_build_object(
    'game_config', COALESCE((SELECT json_agg(c) FROM (SELECT key, value FROM game_config WHERE key='progression') c), '[]'::json),
    'remote_config_releases', COALESCE((SELECT json_agg(r) FROM (SELECT config_version, snapshot, min_app_version, latest_app_version, store_url FROM remote_config_releases ORDER BY config_version DESC LIMIT 1) r), '[]'::json),
    'enemy_catalog_state', COALESCE((SELECT json_agg(e) FROM (SELECT COALESCE(metadata->>'runtime_version', active_release::TEXT) AS version FROM enemy_catalog_state WHERE id=1 LIMIT 2) e), '[]'::json),
    'game_heroes', COALESCE((SELECT json_agg(h) FROM (SELECT id, element, auto_basic_attack, basic_attack_range, price, attributes, level_up_stats, balance_x, formula_version, balance_stats, combat_rates, starting_skills, skill_pool FROM game_heroes ORDER BY id) h), '[]'::json),
    'game_items', COALESCE((SELECT json_agg(i) FROM (SELECT id, category, stackable, max_stack, attributes FROM game_items ORDER BY id) i), '[]'::json),
    'game_spirit_roots', COALESCE((SELECT json_agg(r) FROM (SELECT r.id, r.display_name, r.description, r.icon_id, r.max_level, r.active, r.sort_order, r.material_prefix, r.amplification_multiplier, r.use_template, COALESCE(jsonb_agg(jsonb_build_object('level',l.level,'gold_cost',l.gold_cost::TEXT,'success_rate_bps',l.success_rate_bps,'materials',l.materials,'attributes',l.attributes) ORDER BY l.level) FILTER(WHERE l.level IS NOT NULL), '[]'::jsonb) AS levels FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l ON l.root_id=r.id GROUP BY r.id ORDER BY r.sort_order, r.id) r), '[]'::json),
    'game_spirit_root_level_templates', COALESCE((SELECT json_agg(t) FROM (SELECT level, gold_cost::TEXT AS gold_cost, success_rate_bps, base_amplification_pct, materials FROM game_spirit_root_level_templates ORDER BY level ASC) t), '[]'::json),
    'game_than_luan_config', COALESCE((SELECT json_agg(tc) FROM (SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id='default' LIMIT 2) tc), '[]'::json),
    'game_than_luan_levels', COALESCE((SELECT json_agg(tl) FROM (SELECT level, aura_id, gold_cost::TEXT AS gold_cost, success_rate, materials, persistent_damage_reduction, dot_damage_reduction, control_duration_reduction, crit_rate, crit_damage FROM game_than_luan_levels ORDER BY level ASC) tl), '[]'::json),
    'game_arcs', COALESCE((SELECT json_agg(a) FROM (SELECT id, element, level_min, sort_order FROM game_arcs ORDER BY sort_order, id) a), '[]'::json),
    'game_stages', COALESCE((SELECT json_agg(sg) FROM (SELECT id, arc_id, display_name, stage_rules, exp_weight, is_boss, sort_order FROM game_stages ORDER BY arc_id, sort_order, id) sg), '[]'::json),
    'game_stage_levels', COALESCE((SELECT json_agg(sl) FROM (SELECT stage_id, level_id, sort_order, exp_multiplier, gold_reward, loot_table, boss_loot_table, stamina_cost FROM game_stage_levels ORDER BY stage_id, sort_order, level_id) sl), '[]'::json),
    'game_talismans', COALESCE((SELECT json_agg(gt) FROM (SELECT id, element, tier FROM game_talismans ORDER BY tier, id) gt), '[]'::json),
    'game_content_configs', COALESCE((SELECT json_agg(gc) FROM (SELECT id, active, payload FROM game_content_configs WHERE id='vip' ORDER BY id) gc), '[]'::json),
    'has_pack_cols', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='log_economy' AND table_name='match_session' AND column_name='pack_sha256'),
    'active_release_id', COALESCE((CASE WHEN to_regclass('log_economy.content_release_active') IS NOT NULL THEN (SELECT release_id FROM log_economy.content_release_active WHERE id=1) ELSE NULL END), ''),
    'roadmap_sha', encode(sha256(convert_to(jsonb_build_object('version',1,'arcs',(SELECT COALESCE(jsonb_agg(a),'[]'::jsonb) FROM (SELECT id,level_min,sort_order FROM game_arcs ORDER BY sort_order,id LIMIT 129) a),'stages',(SELECT COALESCE(jsonb_agg(s),'[]'::jsonb) FROM (SELECT id,arc_id,sort_order FROM game_stages ORDER BY arc_id,sort_order,id LIMIT 2049) s),'levels',(SELECT COALESCE(jsonb_agg(l),'[]'::jsonb) FROM (SELECT stage_id,level_id,sort_order FROM game_stage_levels ORDER BY stage_id,sort_order,level_id LIMIT 6145) l))::text,'UTF8')),'hex')
  )::TEXT END AS bundle,
  CASE WHEN st.stamp = $1 THEN NULL ELSE (COALESCE((SELECT json_agg(k) FROM (SELECT id, element, skill_class, activation, skill_type, hero_level_unlock, criteria_unlock, cast_config, levels FROM game_skills ORDER BY id) k), '[]'::json))::text END AS game_skills,
  CASE WHEN st.stamp = $1 THEN NULL ELSE (COALESCE((SELECT json_agg(gc) FROM (SELECT id, active, payload FROM game_content_configs WHERE id<>'vip' AND active ORDER BY id) gc), '[]'::json))::text END AS game_content_configs
FROM stamp_calc st`;

// Keep each group from the same SQL snapshot. Decode once per catalog generation.
function c277DeferredCatalogRows(input:unknown):()=>Record<string,unknown>[] {
    let rows:Record<string,unknown>[]|undefined;
    return () => {
        if (rows) return rows;
        const parsed = typeof input === 'string' ? JSON.parse(input) : input;
        if (!Array.isArray(parsed)) throw Error('C277_CATALOG_GROUP_INVALID');
        rows = parsed;
        input = undefined;
        return parsed;
    };
}

function c277BuildCatalog(nk: nkruntime.Nakama, stamp: string, rawBundle: Record<string, unknown>): C277StaticCatalog {
    const cfgList = (rawBundle.game_config as Record<string, unknown>[]) || [];
    const progRow = cfgList.find(r => r.key === 'progression');
    const rawProgression = Object.assign({}, parseJsonb(progRow ? progRow.value : {}) || {});
    const tlCfgRows = (rawBundle.game_than_luan_config as Record<string, unknown>[]) || [];
    const tlLvlRows = (rawBundle.game_than_luan_levels as Record<string, unknown>[]) || [];
    const srRows = (rawBundle.game_spirit_roots as Record<string, unknown>[]) || [];
    const srTplRows = (rawBundle.game_spirit_root_level_templates as Record<string, unknown>[]) || [];

    const sqlReadShim = {
        sqlQuery: (sql: string, params: unknown[] = []) => {
            const q = sql.replace(/\s+/g, ' ').trim();
            if (q === "SELECT to_regclass('game_than_luan_config') AS cfg_tbl, to_regclass('game_than_luan_levels') AS lvl_tbl")
                return [{ cfg_tbl: tlCfgRows.length ? 'game_than_luan_config' : null, lvl_tbl: tlLvlRows.length ? 'game_than_luan_levels' : null }];
            if (q === "SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id = 'default'")
                return tlCfgRows;
            if (q === TL_LEVELS_SQL)
                return tlLvlRows;
            if (q === 'SELECT level, gold_cost::TEXT, success_rate_bps, base_amplification_pct, materials FROM game_spirit_root_level_templates ORDER BY level ASC')
                return srTplRows;
            if (q.indexOf('FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l') >= 0)
                return params[0] ? srRows.filter(r => r.id === params[0]) : srRows;
            if (q === PERSISTENT_LEVELING_SQL) return [{ value: rawProgression }];
            return nk.sqlQuery(sql, params);
        }
    } as unknown as nkruntime.Nakama;

    const spiritRoots = srCurrentRoots(sqlReadShim);
    const overlaidProgression = srOverlayProgression(sqlReadShim, Object.assign({}, rawProgression));
    const thanLuanCfg = thanLuanConfig(sqlReadShim);
    overlaidProgression.than_luan = thanLuanCfg;
    if (typeof mrdOverlayProgression === 'function') mrdOverlayProgression(nk, overlaidProgression);
    if (typeof hdOverlayProgression === 'function') hdOverlayProgression(nk, overlaidProgression);
    const combatRules = economyCampaignCombatRules(overlaidProgression);
    const persistentLevelingRules = persistentLevelingValue(rawProgression.persistent_leveling);
    const combatLeveling = combatLevelingValue(rawProgression.combat_leveling);

    const releases = (rawBundle.remote_config_releases as Record<string, unknown>[]) || [];
    const relRow = releases[0] || null;
    const relSnap = relRow ? economyHeroObject(relRow.snapshot) : {};
    const relSys = economyHeroObject(relSnap.system || {});
    const release = relRow ? {
        config_version: Number(relRow.config_version),
        min_app_version: String(relRow.min_app_version || ''),
        latest_app_version: String(relRow.latest_app_version || ''),
        store_url: String(relRow.store_url || ''),
        snapshot: relSnap,
        rules: {
            stage_sweep: relSys.stage_sweep,
            tower_sweep: relSys.tower_sweep,
            stamina: { stamina_max: relSys.stamina_max, stamina_storage_max: relSys.stamina_storage_max },
        },
    } : null;
    const sweepCfg = release && release.rules.stage_sweep ? sweepValidateConfig(release.rules.stage_sweep) : sweepConfig(sqlReadShim);
    const towerSweepCfg = release && release.rules.tower_sweep ? towerSweepValidateConfig(release.rules.tower_sweep) : towerSweepConfig(sqlReadShim);

    const ecsRows = (rawBundle.enemy_catalog_state as Record<string, unknown>[]) || [];
    const contentVersion = ecsRows.length ? String(ecsRows[0].version || '0') : '0';

    const heroesList = (rawBundle.game_heroes as Record<string, unknown>[]) || [];
    const heroesById: Record<string, Record<string, unknown>> = {};
    for (const h of heroesList) heroesById[String(h.id)] = h;

    const skillRows = c277DeferredCatalogRows(rawBundle.game_skills ?? []);
    let skillIndex:Record<string, Record<string, unknown>> | undefined;
    const featureRows = c277DeferredCatalogRows(rawBundle.deferred_content ?? []);

    const itemsList = (rawBundle.game_items as Record<string, unknown>[]) || [];
    const itemsById: Record<string, Record<string, unknown>> = {};
    const talismanItemsList: Record<string, unknown>[] = [];
    for (const it of itemsList) {
        itemsById[String(it.id)] = it;
        if (it.category === 'talisman') talismanItemsList.push(it);
    }

    const arcsList = (rawBundle.game_arcs as Record<string, unknown>[]) || [];
    const arcsById: Record<string, Record<string, unknown>> = {};
    for (const a of arcsList) arcsById[String(a.id)] = a;

    const stagesList = (rawBundle.game_stages as Record<string, unknown>[]) || [];
    const stagesById: Record<string, Record<string, unknown>> = {};
    const stagesByArcId: Record<string, Record<string, unknown>[]> = {};
    for (const st of stagesList) {
        stagesById[String(st.id)] = st;
        const aid = String(st.arc_id);
        if (!stagesByArcId[aid]) stagesByArcId[aid] = [];
        stagesByArcId[aid].push(st);
    }
    for (const aid of Object.keys(stagesByArcId)) {
        stagesByArcId[aid].sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || (String(a.id) < String(b.id) ? -1 : 1));
    }

    const stageLevels = (rawBundle.game_stage_levels as Record<string, unknown>[]) || [];
    const levelsByStage = new Map<string, Record<string, unknown>[]>();
    const stageLevelsByPair: Record<string, Record<string, unknown>> = {};
    for (const sl of stageLevels) {
        const id = String(sl.stage_id);
        stageLevelsByPair[id + ':' + String(sl.level_id)] = sl;
        if (!levelsByStage.has(id)) levelsByStage.set(id, []);
        levelsByStage.get(id)!.push(sl);
    }

    const stageWaves = (rawBundle.game_stage_waves as Record<string, unknown>[]) || [];
    const stageWavesByStageId: Record<string, Record<string, unknown>[]> = {};
    for (const sw of stageWaves) {
        const sid = String(sw.stage_id);
        if (!stageWavesByStageId[sid]) stageWavesByStageId[sid] = [];
        stageWavesByStageId[sid].push(sw);
    }

    const roadmap = {
        version: 1,
        arcs: arcsList.map(a => ({ id: a.id, level_min: a.level_min, sort_order: a.sort_order })),
        stages: stagesList.map(s => ({ id: s.id, arc_id: s.arc_id, sort_order: s.sort_order })),
        levels: stageLevels.map(l => ({ stage_id: l.stage_id, level_id: l.level_id, sort_order: l.sort_order })),
    };
    const arcModeRows: Record<string, unknown>[] = [];
    const stagesForJoin = stagesList.slice().sort((a, b) => (String(a.arc_id) < String(b.arc_id) ? -1 : String(a.arc_id) > String(b.arc_id) ? 1 : Number(a.sort_order) - Number(b.sort_order) || (String(a.id) < String(b.id) ? -1 : 1)));
    for (const st of stagesForJoin) {
        const ownedLevels = levelsByStage.get(String(st.id)) || []; // SQL orders levels by stage, sort_order and id.
        for (const l of ownedLevels) arcModeRows.push({ stage_id: st.id, arc_id: st.arc_id, level_id: l.level_id });
    }

    let powerSkills:Record<string, unknown>[] | undefined;
    const combatPowerCatalog = {
        progression: overlaidProgression,
        heroes: heroesList.map(h => ({ id: h.id, element: h.element, auto_basic_attack: h.auto_basic_attack, price: h.price, attributes: h.attributes, level_up_stats: h.level_up_stats, balance_x: h.balance_x, formula_version: h.formula_version, balance_stats: h.balance_stats, combat_rates: h.combat_rates, starting_skills: h.starting_skills })),
        get skills() {
            return powerSkills || (powerSkills = skillRows().map(s => ({
                id: s.id, levels: s.levels, cast_config: s.cast_config, skill_class: s.skill_class
            })));
        },
        items: talismanItemsList,
    };

    const contentConfigRows = (rawBundle.game_content_configs as Record<string, unknown>[]) || [];
    let featuresReady = false;
    const contentConfigsById: Record<string, unknown> = Object.create(null);
    for (const row of contentConfigRows) {
        if (row.active === true || row.active === 't') {
            contentConfigsById[String(row.id)] = parseJsonb(row.payload) || {};
        }
    }
    let staminaCfg: Record<string, unknown> | null = null;
    try {
        if (typeof staminaConfigValue === 'function' && relRow) {
            staminaCfg = staminaConfigValue(relSys);
        }
    } catch (_err) { staminaCfg = null; }

    let vipCfg: Record<string, unknown> | null | undefined = undefined;
    try {
        const fakeNk = {
            sqlQuery: () => contentConfigsById['vip'] !== undefined ? [{ payload: contentConfigsById['vip'] }] : [],
        } as unknown as nkruntime.Nakama;
        if (typeof vipConfig === 'function') vipCfg = vipConfig(fakeNk);
    } catch (_err) { vipCfg = undefined; }

    const lv1NextExp = persistentLevelingRules.hero_exp_required[0];
    let defaults: Record<string, unknown>[] | undefined;
    const makeDefaults = () => heroesList.map(h => {
        const price = economyHeroObject(h.price);
        const freeHero = Number(price.gold || 0) <= 0 && Number(price.gems || 0) <= 0;
        const attrs = Object.assign({}, economyHeroObject(h.attributes));
        const ranges = cpArray(h.balance_x);
        if (ranges.length) applyHeroStatBalance(attrs, cpObject(h.level_up_stats), ranges, 1);
        attrs.luck = Math.min(70, Math.max(0, Number(attrs.luck || 0)));
        return {
            hero_id: String(h.id),
            level: 1,
            exp: 0,
            next_level_exp: lv1NextExp,
            owned: freeHero,
            current_attribute: attrs,
        };
    });

    return {
        stamp,
        rawProgression,
        overlaidProgression,
        combatRules,
        thanLuanCfg,
        spiritRoots,
        spiritRootTemplates: srTplRows,
        persistentLevelingRules,
        sweepCfg,
        towerSweepCfg,
        combatLeveling,
        release,
        latestReleaseRows: relRow ? [{ config_version: relRow.config_version, snapshot: relRow.snapshot }] : [],
        enemyCatalogStateRows: ecsRows.map(e => ({ version: e.version })),
        contentVersion,
        enemyFramework: economyHeroObject(rawProgression.enemy_framework || {}),
        heroesById,
        heroesList,
        get skillsById() {
            if (!skillIndex) {
                const index:Record<string, Record<string, unknown>> = Object.create(null);
                for (const skill of skillRows()) index[String(skill.id)] = skill;
                skillIndex = index;
            }
            return skillIndex;
        },
        get skillsList() { return skillRows(); },
        itemsById,
        talismanItemsList,
        talismansList: (rawBundle.game_talismans as Record<string, unknown>[]) || [],
        thanLuanCfgRows: tlCfgRows,
        thanLuanLevelRows: tlLvlRows,
        arcsList,
        arcsById,
        stagesList,
        stagesById,
        stagesByArcId,
        stageLevelsByPair,
        stageWavesByStageId,
        arcModeRows,
        roadmap,
        roadmapSha: String(rawBundle.roadmap_sha || ''),
        activeReleaseId: String(rawBundle.active_release_id || ''),
        hasPackCols: rawBundle.has_pack_cols === true,
        combatPowerCatalog,
        stageWaveCache: {},
        heroStaticCache: {},
        validatedStageDocs: {},
        get contentConfigsById() {
            if (!featuresReady) {
                for (const row of featureRows()) contentConfigsById[String(row.id)] = parseJsonb(row.payload) || {};
                featuresReady = true;
            }
            return contentConfigsById;
        },
        staminaCfg,
        vipCfg,
        get defaultHeroStates() {
            if (!defaults) defaults = makeDefaults();
            return defaults;
        },
        serializedAllCatalog: {},
    };
}

// InitModule and RPCs run in separate JS VMs. Only publish static SQL text at boot.
// A node-cache entry is a hint, never authority for the current database stamp.
const C277_BOOT_KEY = 'c277:boot:v1:';
function c277BootText(nk:nkruntime.Nakama, key:string):string {
    try {
        const value = nk.localcacheGet?.(C277_BOOT_KEY + key);
        return typeof value === 'string' ? value : '';
    } catch (_) { return ''; }
}
function c277BootCatalog(nk:nkruntime.Nakama, stamp:string):Record<string,string>|null {
    const row:Record<string,string> = {stamp};
    for (const field of ['bundle','game_skills','game_content_configs']) {
        const text = c277BootText(nk, stamp + ':' + field);
        if (!text) return null;
        row[field] = text;
    }
    return row;
}
function c277EnsureCatalog(nk: nkruntime.Nakama, forceCheck = false, ttlMs = 2000, publishBoot = false): C277StaticCatalog | null {
    if (!c277IsNativeNakama(nk)) return null;
    const prev = _C277_CATALOG_MAP.get('current') || null;
    const now = Date.now();
    if (!forceCheck && prev && ttlMs > 0 && (now - _C277_STAMP_CHECKED_AT) < ttlMs) return prev;
    // A failed forced refresh must not make an older catalog eligible for TTL hits.
    _C277_STAMP_CHECKED_AT = 0;
    const hint = !prev && !publishBoot ? c277BootText(nk, 'stamp') : '';
    let rows = nk.sqlQuery(C277_CATALOG_STAMP_SQL, [prev ? prev.stamp : hint]);
    if (!rows || !rows.length) return null;
    if (hint && rows[0].stamp === hint) {
        const shared = c277BootCatalog(nk, hint);
        rows = shared ? [shared] : nk.sqlQuery(C277_CATALOG_STAMP_SQL, ['']);
        if (!rows || !rows.length) return null;
    }
    const stamp = String(rows[0].stamp || '');
    if (prev && prev.stamp === stamp) {
        _C277_STAMP_CHECKED_AT = Date.now();
        return prev;
    }
    const rawBundle = parseJsonb(rows[0].bundle);
    if (!rawBundle || typeof rawBundle !== 'object') return null;
    if (rows[0].game_skills != null) rawBundle.game_skills = rows[0].game_skills;
    if (rows[0].game_content_configs != null) rawBundle.deferred_content = rows[0].game_content_configs;
    const built = c277BuildCatalog(nk, stamp, rawBundle as Record<string, unknown>);
    if (publishBoot && stamp && nk.localcachePut) {
        try {
            for (const field of ['bundle','game_skills','game_content_configs']) {
                const text = rows[0][field];
                if (typeof text !== 'string') throw Error('C277_BOOT_TEXT_INVALID');
                nk.localcachePut(C277_BOOT_KEY + stamp + ':' + field, text, 180);
            }
            nk.localcachePut(C277_BOOT_KEY + 'stamp', stamp, 180);
        } catch (_) { /* The normal SQL path remains available. */ }
    }
    _C277_CATALOG_MAP.set('current', built);
    _C277_STAMP_CHECKED_AT = now;
    return built;
}

function c277StageWaves(cat: C277StaticCatalog, nk: nkruntime.Nakama, stageId: string): Record<string, unknown>[] {
    let waves = cat.stageWavesByStageId[stageId];
    if (!waves) {
        const text = c277BootText(nk, cat.stamp + ':waves:' + stageId);
        if (text) {
            const saved = parseJsonb(text);
            if (Array.isArray(saved) && saved.length && saved.every(r=>r.stage_id===stageId)) {
                cat.stageWavesByStageId[stageId] = saved;
                return saved;
            }
        }
        const rows = nk.sqlQuery('SELECT stage_id, wave_id, display_name, entries::TEXT AS entries, wave_index FROM game_stage_waves WHERE stage_id=$1 ORDER BY wave_index', [stageId]);
        waves = rows.map((r: Record<string, unknown>) => ({ stage_id: r.stage_id, wave_id: r.wave_id, display_name: r.display_name, entries: parseJsonb(r.entries), wave_index: r.wave_index }));
        cat.stageWavesByStageId[stageId] = waves;
    }
    return waves;
}

function c277WithStaticCatalog(nk: nkruntime.Nakama, logger?: nkruntime.Logger, settlementPreflight = false, forceStampCheck = false): nkruntime.Nakama {
    if ((nk as any).__c277Catalog) return nk;
    if (!c277IsNativeNakama(nk)) return nk;
    let cat: C277StaticCatalog | null = null;
    try { cat = c277EnsureCatalog(nk, settlementPreflight || forceStampCheck); } catch (err) {
        if (settlementPreflight) settlementPoolTimeout(err);
        if (logger && typeof logger.warn === 'function') logger.warn('C277_CATALOG_CACHE_BYPASS ' + String(err));
        return nk;
    }
    if (!cat) return nk;
    const catalog = cat;
    const wrapped = Object.create(nk) as nkruntime.Nakama;
    (wrapped as any).__c277Catalog = catalog;
    (wrapped as any).__c277RawNk = nk;
    wrapped.sqlQuery = (sql: string, params: unknown[] = []) => {
        // All catalog lookups below target one of these table families.
        // Pass transactional SQL through without allocating a normalized copy.
        if (sql.indexOf("game_") < 0 && sql.indexOf("remote_config_releases") < 0
            && sql.indexOf("enemy_catalog_state") < 0) return nk.sqlQuery(sql, params);
        const q = sql.replace(/\s+/g, ' ').trim();
        if (q === PERSISTENT_LEVELING_SQL) return [{ value: Object.assign({}, catalog.overlaidProgression) }];
        if (q === "SELECT config_version, snapshot FROM remote_config_releases ORDER BY config_version DESC LIMIT 1") return catalog.latestReleaseRows;
        if (q === "SELECT COALESCE(metadata->>'runtime_version',active_release::TEXT) AS version FROM enemy_catalog_state WHERE id=1"
            || q === "SELECT COALESCE(metadata->>'runtime_version',active_release::TEXT) AS version FROM enemy_catalog_state WHERE id=1 LIMIT 2")
            return catalog.enemyCatalogStateRows;
        if (q === "SELECT stage_rules FROM game_stages WHERE id=$1" || q === "SELECT id,arc_id,display_name,stage_rules FROM game_stages WHERE id=$1"
            || q === "SELECT arc_id, sort_order FROM game_stages WHERE id = $1" || q === "SELECT exp_weight,is_boss,arc_id FROM game_stages WHERE id=$1"
            || q === "SELECT exp_weight,is_boss,arc_id FROM game_stages WHERE id=$1 LIMIT 2") {
            const s = catalog.stagesById[String(params[0])];
            return s ? [s] : [];
        }
        if (q === "SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order") return catalog.stagesByArcId[String(params[0])] || [];
        if (q === "SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1") return (catalog.stagesByArcId[String(params[0])] || []).slice(0, 1);
        if (q === "SELECT id FROM game_stages WHERE arc_id = $1 AND sort_order > $2 ORDER BY sort_order LIMIT 1") {
            const list = catalog.stagesByArcId[String(params[0])] || [];
            const minOrder = Number(params[1]);
            for (const row of list) if (Number(row.sort_order) > minOrder) return [row];
            return [];
        }
        if (q === "SELECT stamina_cost FROM game_stage_levels WHERE stage_id = $1 AND level_id = $2"
            || q === "SELECT exp_multiplier,gold_reward,loot_table,boss_loot_table FROM game_stage_levels WHERE stage_id=$1 AND level_id=$2 LIMIT 2") {
            const l = catalog.stageLevelsByPair[String(params[0]) + ':' + String(params[1])];
            return l ? [l] : [];
        }
        if (q === "SELECT COUNT(*) AS wave_count FROM game_stage_waves WHERE stage_id = $1")
            return [{ wave_count: c277StageWaves(catalog, nk, String(params[0])).length }];
        if (q === "SELECT entries FROM game_stage_waves WHERE stage_id = $1")
            return c277StageWaves(catalog, nk, String(params[0]));
        if (q === "SELECT * FROM game_stage_waves WHERE stage_id=$1 ORDER BY wave_index") return c277StageWaves(catalog, nk, String(params[0]));
        if (q === "SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order" || q === "SELECT id FROM game_arcs WHERE level_min <= $1 ORDER BY sort_order") {
            return q.indexOf('<= $1') >= 0 ? catalog.arcsList.filter(a => Number(a.level_min) <= Number(params[0])) : catalog.arcsList;
        }
        if (q === "SELECT sort_order FROM game_arcs WHERE id = $1" || q === "SELECT element FROM game_arcs WHERE id = $1 LIMIT 2") {
            const a = catalog.arcsById[String(params[0])];
            return a ? [a] : [];
        }
        if (q === "SELECT id FROM game_arcs WHERE sort_order > $1 ORDER BY sort_order LIMIT 1") {
            const minOrder = Number(params[0]);
            for (const a of catalog.arcsList) if (Number(a.sort_order) > minOrder) return [a];
            return [];
        }
        if (q === "SELECT s.id AS stage_id,s.arc_id,l.level_id FROM game_stages s JOIN game_stage_levels l ON l.stage_id=s.id ORDER BY s.arc_id,s.sort_order,l.sort_order")
            return catalog.arcModeRows;
        if (q === "SELECT to_regclass('game_than_luan_config') AS cfg_tbl, to_regclass('game_than_luan_levels') AS lvl_tbl")
            return [{ cfg_tbl: catalog.thanLuanCfgRows.length ? 'game_than_luan_config' : null, lvl_tbl: catalog.thanLuanLevelRows.length ? 'game_than_luan_levels' : null }];
        if (q === "SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id = 'default'")
            return catalog.thanLuanCfgRows;
        if (q === TL_LEVELS_SQL)
            return catalog.thanLuanLevelRows;
        if (q === "SELECT attributes, level_up_stats, balance_x FROM game_heroes WHERE id = $1"
            || q === "SELECT attributes, level_up_stats, balance_x, formula_version, balance_stats, combat_rates FROM game_heroes WHERE id = $1"
            || q === "SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,starting_skills,skill_pool FROM game_heroes WHERE id=$1 LIMIT 2"
            || q === "SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,formula_version,balance_stats,combat_rates,starting_skills,skill_pool FROM game_heroes WHERE id=$1 LIMIT 2") {
            const h = catalog.heroesById[String(params[0])];
            return h ? [h] : [];
        }
        if (q === "SELECT id, price, attributes FROM game_heroes ORDER BY id" || q === "SELECT id FROM game_heroes ORDER BY id") {
            return catalog.heroesList;
        }
        if (q === "SELECT payload FROM game_content_configs WHERE id = $1 AND active = TRUE"
            || q === "SELECT payload FROM game_content_configs WHERE id=$1 AND active=TRUE") {
            const cfg = catalog.contentConfigsById[String(params[0])];
            return cfg !== undefined ? [{ payload: cfg }] : [];
        }
        if (q === "SELECT payload FROM game_content_configs WHERE id='vip' AND active=TRUE") {
            const cfg = catalog.contentConfigsById['vip'];
            return cfg !== undefined ? [{ payload: cfg }] : [];
        }
        if (q === "SELECT id,attributes FROM game_items WHERE id=$1 AND category='talisman' LIMIT 2") {
            const it = catalog.itemsById[String(params[0])];
            return it && it.category === 'talisman' ? [it] : [];
        }
        if (q === "SELECT stackable, max_stack FROM game_items WHERE id = $1" || q === "SELECT id, stackable, max_stack FROM game_items WHERE id = $1") {
            const it = catalog.itemsById[String(params[0])];
            return it ? [it] : [];
        }
        if (q === "SELECT level, gold_cost::TEXT, success_rate_bps, base_amplification_pct, materials FROM game_spirit_root_level_templates ORDER BY level ASC")
            return catalog.spiritRootTemplates;
        if (q.indexOf('FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l') >= 0)
            return params[0] ? catalog.spiritRoots.filter(r => r.id === params[0]) : catalog.spiritRoots;
        return nk.sqlQuery(sql, params);
    };
    return wrapped;
}

function towerBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,source:string,requestId:string,command:any):EconomyProfileCommand|null {
    if(ctx.env?.LOG_ECONOMY_ENABLED!=='true')return null;
    return economyProfileBegin(ctx,nk,source,JSON.stringify({request_id:requestId}),command);
}

function towerWrite(ctx:nkruntime.Context,nk:nkruntime.Nakama,operation:EconomyProfileCommand|null,
    writes:any[],response:any):string {
    if(!operation){
        if(ctx.env?.LOG_ECONOMY_ENABLED==='true')throw Error('ECONOMY_UNAVAILABLE');
        nk.storageWrite(writes);return JSON.stringify(response);
    }
    if(operation.prior!==null)return operation.prior;
    let profile=writes.find(w=>w.collection==='player_profiles'&&w.key==='main');
    if(!profile){
        const row=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
        if(!row)throw Error('PROFILE_INCOMPLETE');
        profile={...row,userId:ctx.userId};
    }
    return economyProfileCommit(ctx,nk,operation,profile.version,profile.value,response,
        writes.filter(w=>w!==profile).map(w=>({collection:w.collection,key:w.key,expected_version:w.version,value:w.value})));
}

const RUINS_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RUINS_WEEK_ORIGIN_MS = Date.UTC(1970, 0, 4, 17); // Monday 00:00 in Vietnam.

function ruinsWeekStart(now: number): number {
    return RUINS_WEEK_ORIGIN_MS + Math.floor((now - RUINS_WEEK_ORIGIN_MS) / RUINS_WEEK_MS) * RUINS_WEEK_MS;
}

function ruinsWeeklyAttempts(nk: nkruntime.Nakama, userId: string, weekStart: number): number {
    const rows = nk.sqlQuery("SELECT public.ruins_weekly_used($1::uuid,$2::bigint) AS used", [userId, weekStart]);
    const used = Number(rows[0]?.used);
    if (!Number.isSafeInteger(used) || used < 0 || used > 10) throw Error("RUINS_WEEKLY_INVALID");
    return used;
}

function ruinsScheduleWindow(anchor: number, duration: number, cadence: string, now: number): any {
    if (now < anchor)
        return {is_open: false, opens_at_ms: null, closes_at_ms: null, next_open_at_ms: anchor};
    const cycle = cadence === "weekly" ? Math.floor((now - anchor) / RUINS_WEEK_MS) : 0;
    const start = anchor + cycle * RUINS_WEEK_MS;
    const end = start + duration;
    const isOpen = now < end;
    return {
        is_open: isOpen,
        opens_at_ms: isOpen ? start : null,
        closes_at_ms: isOpen ? end : null,
        next_open_at_ms: cadence === "weekly" ? start + RUINS_WEEK_MS : null,
    };
}

function ruinsAdWeeklyLimit(config: any): number {
    const limit = config?.ads_weekly_limit ?? 4;
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 10) throw Error("RUINS_AD_LIMIT_INVALID");
    return limit;
}

const BOSS_EXTENDED_BASE_LIMITS: Record<string, [number, number]> = {
    move_speed: [0, 1e6],
    attack_speed: [0, 1e6],
    attack_range: [0, 1e6],
    crit_rate: [0, 1],
    crit_damage: [1, 10],
    regen_percent_per_10s: [0, 1],
    element_resist_pct: [0, 100],
};

const TRIBULATION_EXT_DEFAULTS: Record<string, number> = {
    move_speed: 0,
    attack_speed: 100,
    attack_range: 600,
    crit_rate: 0.05,
    crit_damage: 1.5,
    regen_percent_per_10s: 0,
    element_resist_pct: 0,
};

const RUINS_EXT_DEFAULTS: Record<string, number> = {
    move_speed: 260,
    attack_speed: 100,
    attack_range: 360,
    crit_rate: 0.05,
    crit_damage: 1.5,
    regen_percent_per_10s: 0,
    element_resist_pct: 0,
};

function roundBossStat4(value: number): number {
    return Math.round(value * 10000) / 10000;
}

function bossExtendedStatsValid(base: any, growth: any): boolean {
    for (const key of Object.keys(BOSS_EXTENDED_BASE_LIMITS)) {
        const [min, max] = BOSS_EXTENDED_BASE_LIMITS[key];
        if (base?.[key] !== undefined && (typeof base[key] !== "number" || !Number.isFinite(base[key]) || base[key] < min || base[key] > max)) {
            return false;
        }
        if (growth?.[key] !== undefined && (typeof growth[key] !== "number" || !Number.isFinite(growth[key]) || growth[key] < 0 || growth[key] > 1e12)) {
            return false;
        }
    }
    return true;
}

function clampBossExtendedStat(key: string, value: number): number {
    if (key === "crit_rate") return roundBossStat4(Math.min(1, Math.max(0, value)));
    if (key === "crit_damage") return roundBossStat4(Math.min(10, Math.max(1, value)));
    if (key === "regen_percent_per_10s") return roundBossStat4(Math.min(1, Math.max(0, value)));
    if (key === "element_resist_pct") return roundBossStat4(Math.min(100, Math.max(0, value)));
    return roundBossStat4(Math.max(0, value));
}

function ruinsConfigArcs(config: any, now: number, ranks: any = {}): any[]|null {
    if (!config || !Array.isArray(config.arcs)) return null;
    const ids: string[] = [];
    const arcs: any[] = [];
    for (const arc of config.arcs) {
        if (!arc || typeof arc.id !== "string" || !/^[a-z][a-z0-9_]{0,79}$/.test(arc.id)
            || ids.indexOf(arc.id) >= 0 || typeof arc.display_name !== "string" || !arc.display_name.trim()
            || !Number.isSafeInteger(arc.anchor_ms) || arc.anchor_ms < 0 || arc.anchor_ms > Date.UTC(9999, 0, 1)
            || !Number.isSafeInteger(arc.duration_ms) || arc.duration_ms < 1 || arc.duration_ms > RUINS_WEEK_MS
            || (arc.enabled !== undefined && typeof arc.enabled !== "boolean")
            || (arc.cadence !== "weekly" && arc.cadence !== "once")) return null;
        if (!Array.isArray(arc.stages) || !arc.stages.length) return null;
        const stageIds: string[] = [];
        const stages: any[] = [];
        for (const stage of arc.stages) {
            if (!stage || typeof stage.id !== "string" || !/^[a-z][a-z0-9_]{0,79}$/.test(stage.id)
                || stageIds.indexOf(stage.id) >= 0 || typeof stage.display_name !== "string" || !stage.display_name.trim()
                || typeof stage.boss_id !== "string" || !/^[a-z][a-z0-9_]{0,79}$/.test(stage.boss_id)
                || !Array.isArray(stage.boss_elements) || !stage.boss_elements.length
                || new Set(stage.boss_elements).size !== stage.boss_elements.length
                || stage.boss_elements.some((v: string) => !["metal", "wood", "water", "fire", "earth"].includes(v))
                || !["hp", "atk", "def"].every(key => Number.isFinite(stage.boss_base?.[key])
                    && (key === "def" ? stage.boss_base[key] >= 0 : stage.boss_base[key] > 0)
                    && Number.isFinite(stage.boss_growth?.[key]) && stage.boss_growth[key] >= 0)
                || (stage.formula_version !== undefined && stage.formula_version !== 1 && stage.formula_version !== 2)
                || (stage.balance_x !== undefined && !validStatBalance(stage.balance_x))
                || (stage.balance_stats !== undefined && (!stage.balance_stats || typeof stage.balance_stats !== "object" || Array.isArray(stage.balance_stats)
                    || Object.keys(stage.balance_stats).some(k => !validStatBalance(stage.balance_stats[k]))))
                || (stage.formula_version === 2 && (!Array.isArray(stage.balance_x) || !stage.balance_x.length
                    || cumulativeV2(stage.balance_x, 1, Number(stage.balance_x[stage.balance_x.length - 1]?.to_level)) < 0))
                || !bossExtendedStatsValid(stage.boss_base, stage.boss_growth)
                || !Array.isArray(stage.grades) || stage.grades.length !== 3) return null;
            const combatLevel = stage.combat_level ?? 20;
            const preparationMode = stage.preparation_mode ?? "draft";
            const gameplayMode = stage.gameplay_mode === undefined ? "default" : stage.gameplay_mode;
            if (!Number.isSafeInteger(combatLevel) || combatLevel < 1 || combatLevel > 40
                || !["draft", "direct"].includes(preparationMode)
                || !["default", "pk"].includes(gameplayMode)
                || (stage.arena !== undefined && !ruinsArenaValid(stage.arena))) return null;
            const waves = stage.waves ?? [{id:"guardian",kind:"boss",entries:[]}];
            if (!Array.isArray(waves) || !waves.length || waves.length > 8) return null;
            const waveIds = new Set<string>();
            for (const [waveIndex, wave] of waves.entries()) {
                const final = waveIndex === waves.length - 1;
                if (!wave || typeof wave.id !== "string" || !/^[a-z][a-z0-9_]{0,79}$/.test(wave.id)
                    || waveIds.has(wave.id) || wave.kind !== (final ? "boss" : "creeps")
                    || !Array.isArray(wave.entries) || (final ? wave.entries.length !== 0 : !wave.entries.length)
                    || wave.entries.some((entry: any) => !entry || typeof entry.enemy_id !== "string"
                        || !/^[a-z][a-z0-9_]{0,79}$/.test(entry.enemy_id)
                        || !Number.isSafeInteger(entry.count) || entry.count < 1 || entry.count > 12)
                    || wave.entries.reduce((sum: number, entry: any) => sum + entry.count, 0) > 12)
                    return null;
                waveIds.add(wave.id);
            }
            const grades: any[] = [];
            for (const [index, gradeId] of ["low", "medium", "high"].entries()) {
                const grade = stage.grades.find((value: any) => value && value.id === gradeId);
                const castIntervalMs = grade?.cast_interval_ms ?? 3100;
                const bonus = grade?.bonus_item;
                if (bonus !== undefined && (!bonus || typeof bonus.item_id !== "string"
                    || !/^[a-z][a-z0-9_]{0,79}$/.test(bonus.item_id) || ["aperture_stone", "ruins_sweep_ticket"].includes(bonus.item_id)
                    || !Number.isSafeInteger(bonus.min) || !Number.isSafeInteger(bonus.max) || bonus.min < 1
                    || bonus.max < bonus.min || bonus.max > 1000
                    || !Number.isFinite(bonus.chance) || bonus.chance <= 0 || bonus.chance > 1)) return null;
                if (!grade || grade.stars !== index + 1
                    || !Number.isSafeInteger(castIntervalMs) || castIntervalMs < 2500 || castIntervalMs > 30000
                    || !Number.isSafeInteger(grade.required_user_level) || grade.required_user_level < 1 || grade.required_user_level > 99
                    || !Number.isSafeInteger(grade.stone_min) || !Number.isSafeInteger(grade.stone_max)
                    || grade.stone_min < 1 || grade.stone_max < grade.stone_min
                    || !Number.isSafeInteger(grade.boss_level) || grade.boss_level < 1
                    || !Number.isSafeInteger(grade.exp) || grade.exp <= (grades[index - 1]?.exp || 0)
                    || !Number.isSafeInteger(grade.gold) || grade.gold <= (grades[index - 1]?.gold || 0)
                    || !grade.skills || typeof grade.skills !== "object" || Array.isArray(grade.skills)
                    || !Object.keys(grade.skills).length
                    || Object.keys(grade.skills).some(key => !/^[a-z][a-z0-9_]{0,79}$/.test(key)
                        || !Number.isSafeInteger(grade.skills[key]) || grade.skills[key] < 1)) return null;
                const bestGrade = ranks?.[[arc.id, stage.id, gradeId].join(":")];
                grades.push({id: gradeId, stars: grade.stars, required_user_level: grade.required_user_level,
                    stone_min: grade.stone_min, stone_max: grade.stone_max,
                    exp:grade.exp, gold:grade.gold, boss_level:grade.boss_level, skills:grade.skills, cast_interval_ms:castIntervalMs,
                    ...(bonus ? {bonus_item:bonus} : {}),
                    best_grade: ["S", "A", "B", "C", "D"].includes(bestGrade) ? bestGrade : null});
            }
            if (stage.formula_version === 2) {
                const cap = Number(stage.balance_x[stage.balance_x.length - 1]?.to_level);
                if (grades.some((g: any) => g.boss_level > cap)) return null;
                if (stage.balance_stats) {
                    for (const k of Object.keys(stage.balance_stats)) {
                        const sb = stage.balance_stats[k];
                        if (!Array.isArray(sb) || !sb.length || cumulativeV2(sb, 1, cap) < 0) return null;
                    }
                }
            }
            if (stage.scaling_mode !== undefined && !["weighted","atk_only"].includes(stage.scaling_mode)) return null;
            if ((stage.scaling_mode === "weighted" || stage.profession_id !== undefined) &&
                !["cuong_cong","cuong_thu","duong_sinh","kiem_tu","phap_tu","truong_sinh","ngu_thu_su","hon_su","khoi_loi_su","tran_phap_su","phap_the_song_tu"].includes(stage.profession_id)) return null;
            if (stage.description !== undefined && (typeof stage.description !== "string" || stage.description.length > 2000)) return null;
            stageIds.push(stage.id);
            stages.push({id: stage.id, display_name: stage.display_name, boss_id:stage.boss_id,
                ...(stage.formula_version === 2 ? {formula_version: 2} : {}),
                profession_id:stage.profession_id, scaling_mode:stage.scaling_mode, description:stage.description,
                boss_elements:stage.boss_elements, boss_base:stage.boss_base, boss_growth:stage.boss_growth, balance_x:stage.balance_x,
                ...(stage.balance_stats ? {balance_stats: stage.balance_stats} : {}),
                arena:stage.arena, combat_level:combatLevel, preparation_mode:preparationMode, gameplay_mode:gameplayMode, waves, grades});
        }
        ids.push(arc.id);
        arcs.push(Object.assign({id: arc.id, display_name: arc.display_name, stages, enabled:arc.enabled !== false},
            arc.enabled === false ? {is_open:false, opens_at_ms:null, closes_at_ms:null, next_open_at_ms:null}
                : ruinsScheduleWindow(arc.anchor_ms, arc.duration_ms, arc.cadence, now)));
    }
    arcs.sort((a, b) => Number(b.is_open) - Number(a.is_open)
        || (a.closes_at_ms || a.next_open_at_ms || Infinity) - (b.closes_at_ms || b.next_open_at_ms || Infinity)
        || a.id.localeCompare(b.id));
    return arcs;
}

function combatSettlementRunMatches(run: any, runId: string): boolean {
    return run?.run_id === runId && run.status === "active";
}

function combatSettlementHealthValid(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function combatSettlementVictoryTooEarly(now: number, started: number, minimum: number): boolean {
    return now - started < minimum;
}

function combatSettlementItemsReady(nk: nkruntime.Nakama, userId: string, run: any, abandon = false): boolean {
    return run.combat_items_protocol !== 1 || combatPouchReady(nk, userId, run.run_id, abandon);
}

function ruinsStatus(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!ctx.userId) return JSON.stringify({success: false, code: "AUTH_REQUIRED"});
    const rows = nk.storageRead([
        {collection: "player_profiles", key: "main", userId: ctx.userId},
        {collection: "player_inventory", key: "items", userId: ctx.userId},
        {collection: "player_stage_runs", key: "active", userId: ctx.userId},
    ]);
    const profile = rows.find(row => row.collection === "player_profiles");
    const access = featureAccess(profile ? profile.value : {}, "ruins", featureConfig(nk));
    if (!access.success) return JSON.stringify(access);

    const config = readContentConfig(nk, "ruins");
    const invalid = () => {
        logger.warn(JSON.stringify({event: "ruins.status.config_invalid", config_id: "ruins"}));
        return JSON.stringify({success: false, code: "RUINS_CONFIG_INVALID", error_code: "RUINS_CONFIG_INVALID", message: "Cấu hình Di tích chưa sẵn sàng."});
    };
    const now = Date.now();
    const weekStart = ruinsWeekStart(now);
    const arcs = ruinsConfigArcs(config, now, profile?.value?.ruins_grades);
    if (!arcs) return invalid();
    const inventory = rows.find(row => row.collection === "player_inventory");
    let used: number;
    let adLimit: number;
    try { adLimit = ruinsAdWeeklyLimit(config); } catch (_) { return invalid(); }
    try { used = ruinsWeeklyAttempts(nk, ctx.userId, weekStart); }
    catch (_) {
        logger.warn(JSON.stringify({event: "ruins.status.weekly_invalid", week_start_ms: weekStart}));
        return JSON.stringify({success: false, code: "RUINS_WEEKLY_INVALID", error_code: "RUINS_WEEKLY_INVALID", message: "Chưa tải được lượt Di tích."});
    }
    const activeRunRow = rows.find(row => row.collection === "player_stage_runs");
    const activeRun = activeRunRow?.value;
    const activeRuinsRun = activeRun?.mode === "ruins" && activeRun.status === "active"
        && activeRun.expires_at_ms > now ? activeRun : null;
    return JSON.stringify({success: true, server_time_ms: now, week_start_ms: weekStart,
        week_end_ms: weekStart + RUINS_WEEK_MS, tickets: sweepCount(cpArray(inventory && inventory.value.items), "ruins_sweep_ticket"),
        attempts_remaining: 10 - used, ads_weekly_limit: adLimit,
        ads_remaining: Math.max(0, adLimit - ruinsAdClaimsUsed(nk, ctx.userId, weekStart)),
        config_revision:config.revision || "seed", arcs:arcs.filter(arc => arc.enabled),
        active_run: activeRuinsRun});
}

function ruinsAdminDocument(config: any, revision: string): any {
    const now = Date.now();
    const windows = ruinsConfigArcs(config, now);
    if (!windows) throw Error("RUINS_CONFIG_INVALID");
    return {config, revision, server_time_ms:now, windows:windows.map(arc => ({
        id:arc.id, display_name:arc.display_name, enabled:arc.enabled, is_open:arc.is_open, opens_at_ms:arc.opens_at_ms,
        closes_at_ms:arc.closes_at_ms, next_open_at_ms:arc.next_open_at_ms,
    }))};
}

function rpcAdminTribulationGet(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!isConfigAdmin(ctx)) throw {message:"Forbidden",code:7};
    const row = nk.sqlQuery("SELECT payload,md5(payload::text) AS revision FROM game_content_configs WHERE id='tribulation' AND active",[])[0];
    return row ? JSON.stringify({success:true,data:{config:parseJsonb(row.payload),revision:String(row.revision)}})
        : JSON.stringify({success:false,code:404,message:"Chưa có cấu hình Thiên Kiếp."});
}

function rpcAdminTribulationPublish(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw {message:"Forbidden",code:7};
    const fail=(code:number,message:string)=>JSON.stringify({success:false,code,message});
    let request:any;
    try { if(payload.length>40000)throw Error();request=JSON.parse(payload); } catch(_e){return fail(400,"Yêu cầu không hợp lệ.");}
    if(!request||typeof request.expected_revision!=="string"||!/^[0-9a-f]{32}$/.test(request.expected_revision)
        ||!Array.isArray(request.forms)||request.forms.length!==4)return fail(400,"Danh sách Lôi Linh không hợp lệ.");
    const sanitizedForms: any[] = [];
    for(let index=0;index<4;index++){
        const form=request.forms[index];
        if(!form||typeof form!=="object"||Array.isArray(form)||form.id!=="tribulation_loi_linh_"+(index+1)
            ||typeof form.display_name!=="string"||!form.display_name.trim()
            ||(form.formula_version!==undefined&&form.formula_version!==1&&form.formula_version!==2)
            ||!validStatBalance(form.balance_x||[]))return fail(422,"Thông tin hoặc Balance X Lôi Linh không hợp lệ.");
        if(form.formula_version===2){
            const bx=Array.isArray(form.balance_x)?form.balance_x:[];
            const cap=bx.length?Number(bx[bx.length-1]?.to_level):0;
            if(!bx.length||cap<100||cumulativeV2(bx,1,cap)<0)
                return fail(422,"Balance X V2 của Lôi Linh "+(index+1)+" phải phủ kín liên tục từ cấp 1 đến tối thiểu cấp 100.");
        }
        const base=form.base_attributes;
        const growth=form.growth_per_level;
        if(!base||typeof base!=="object"||Array.isArray(base)||!growth||typeof growth!=="object"||Array.isArray(growth))
            return fail(422,"Thiếu chỉ số nền hoặc tăng trưởng của Lôi Linh "+(index+1)+".");
        const cleanBase: Record<string, number> = {};
        const cleanGrowth: Record<string, number> = {};
        for(const key of ["hp","atk","def"]){
            const bv=base[key];
            const gv=growth[key];
            const minBase=key==="def"?0:1;
            if(typeof bv!=="number"||!Number.isFinite(bv)||bv<minBase||bv>1e12)
                return fail(422,"Chỉ số nền không hợp lệ ("+key+") tại Lôi Linh "+(index+1)+".");
            if(typeof gv!=="number"||!Number.isFinite(gv)||gv<0||gv>1e12)
                return fail(422,"Chỉ số tăng trưởng không hợp lệ ("+key+") tại Lôi Linh "+(index+1)+".");
            cleanBase[key]=roundBossStat4(bv);
            cleanGrowth[key]=roundBossStat4(gv);
        }
        for(const key of Object.keys(BOSS_EXTENDED_BASE_LIMITS)){
            const [minBase,maxBase]=BOSS_EXTENDED_BASE_LIMITS[key];
            const bv=base[key]!==undefined?base[key]:TRIBULATION_EXT_DEFAULTS[key];
            const gv=growth[key]!==undefined?growth[key]:0;
            if(typeof bv!=="number"||!Number.isFinite(bv)||bv<minBase||bv>maxBase)
                return fail(422,"Chỉ số nền không hợp lệ ("+key+") tại Lôi Linh "+(index+1)+".");
            if(typeof gv!=="number"||!Number.isFinite(gv)||gv<0||gv>1e12)
                return fail(422,"Chỉ số tăng trưởng không hợp lệ ("+key+") tại Lôi Linh "+(index+1)+".");
            cleanBase[key]=roundBossStat4(bv);
            cleanGrowth[key]=roundBossStat4(gv);
        }
        let visualScale: number | undefined;
        if (form.visual_scale !== undefined) {
            if (typeof form.visual_scale !== "number" || !Number.isFinite(form.visual_scale) || form.visual_scale < 0.1 || form.visual_scale > 5.0) {
                return fail(422, "Tỷ lệ scale không hợp lệ tại Lôi Linh " + (index + 1) + ".");
            }
            visualScale = form.visual_scale;
        }
        let cleanBalanceStats: Record<string, StatBalanceBand[]> | undefined;
        if(form.balance_stats!==undefined){
            if(!form.balance_stats||typeof form.balance_stats!=="object"||Array.isArray(form.balance_stats))
                return fail(422,"Cấu hình balance_stats của Lôi Linh "+(index+1)+" không hợp lệ.");
            cleanBalanceStats={};
            for(const k of Object.keys(form.balance_stats)){
                const sb=form.balance_stats[k];
                if(!validStatBalance(sb))return fail(422,"balance_stats."+k+" của Lôi Linh "+(index+1)+" không hợp lệ.");
                if(form.formula_version===2){
                    const scap=sb.length?Number(sb[sb.length-1]?.to_level):0;
                    if(!sb.length||scap<100||cumulativeV2(sb,1,scap)<0)
                        return fail(422,"balance_stats."+k+" của Lôi Linh "+(index+1)+" phải phủ kín liên tục từ cấp 1.");
                }
                cleanBalanceStats[k]=sb;
            }
        }
        sanitizedForms.push({
            ...(form.formula_version===2 ? {formula_version:2} : {}),
            id: form.id,
            display_name: form.display_name.trim(),
            base_attributes: cleanBase,
            growth_per_level: cleanGrowth,
            balance_x: form.balance_x || [],
            ...(cleanBalanceStats !== undefined ? { balance_stats: cleanBalanceStats } : {}),
            ...(visualScale !== undefined ? { visual_scale: visualScale } : {}),
        });
    }
    const prior=nk.sqlQuery("SELECT payload FROM game_content_configs WHERE id='tribulation' AND active AND md5(payload::text)=$1",[request.expected_revision])[0];
    if(!prior)return fail(409,"Cấu hình đã thay đổi. Hãy tải lại trước khi publish.");
    const old=parseJsonb(prior.payload);
    const oldForms=Array.isArray(old.forms)?old.forms:[];
    const forms=sanitizedForms.map((form:any,index:number)=>({...((oldForms[index]&&typeof oldForms[index]==="object")?oldForms[index]:{}),...form}));
    const replacement=JSON.stringify({balance_version:4,forms});
    const result=nk.sqlQuery(`WITH prior AS (
        SELECT payload FROM game_content_configs WHERE id='tribulation' AND active AND md5(payload::text)=$1 FOR UPDATE
    ), updated AS (
        UPDATE game_content_configs SET payload=((SELECT payload FROM prior) - 'boss_profiles')||$2::jsonb,updated_at=NOW()
        WHERE id='tribulation' AND active AND EXISTS(SELECT 1 FROM prior) RETURNING payload
    ), audited AS (
        INSERT INTO admin_tribulation_profile_audit(id,actor,previous_config,published_config)
        SELECT $3,$4,(SELECT payload FROM prior),payload FROM updated RETURNING published_config
    ) SELECT published_config AS payload,md5(published_config::text) AS revision FROM audited`,
        [request.expected_revision,replacement,nk.uuidv4(),ctx.userId||"admin"])[0];
    if(!result)return fail(409,"Cấu hình đã thay đổi. Hãy tải lại trước khi publish.");
    logger.info(JSON.stringify({event:"tribulation.admin.profiles_published",actor:ctx.userId,revision:String(result.revision),balance_version:4}));
    return JSON.stringify({success:true,data:{config:parseJsonb(result.payload),revision:String(result.revision)}});
}

function rpcAdminRuinsGet(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!isConfigAdmin(ctx)) throw {message:"Forbidden", code:7};
    const row = nk.sqlQuery("SELECT payload, md5(payload::text) AS revision FROM game_content_configs WHERE id='ruins' AND active")[0];
    if (!row) return JSON.stringify({success:true, data:ruinsAdminDocument({arcs:[]},"")});
    try { return JSON.stringify({success:true, data:ruinsAdminDocument(parseJsonb(row.payload),String(row.revision))}); }
    catch (_) { return JSON.stringify({success:false,code:422,message:"Cấu hình Di tích đang lưu không hợp lệ."}); }
}

function rpcAdminRuinsPublish(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw {message:"Forbidden", code:7};
    const fail = (code: number, message: string) => JSON.stringify({success:false, code, message});
    if (payload.length > 200000) return fail(400,"Cấu hình quá lớn.");
    let input: any;
    try { input = JSON.parse(payload); } catch (_) { return fail(400,"JSON không hợp lệ."); }
    if (!input || typeof input.expected_revision !== "string" || !/^(|[0-9a-f]{32})$/.test(input.expected_revision))
        return fail(400,"Phiên bản cấu hình không hợp lệ.");
    const now = Date.now();
    let arcs: any[] | null;
    try {
        ruinsAdWeeklyLimit(input.config);
        arcs = ruinsConfigArcs(input.config, now);
    } catch (_) { arcs = null; }
    if (!arcs || arcs.length > 50) return fail(422,"Lịch, cấp, kỹ năng hoặc bảng thưởng Di tích không hợp lệ.");
    const knownSkills = ["thien_mon_kim_trao", "thien_nhan_lam_quang", "van_vu_thien_tru", "cuu_thien_bach_trach_an"];
    if (arcs.some(arc => arc.stages.some((stage: any) => stage.boss_id !== "bach_trach"
        || stage.grades.some((grade: any) => Object.keys(grade.skills).some(skill => !knownSkills.includes(skill))))))
        return fail(422,"Boss hoặc kỹ năng chưa được đăng ký trong runtime Di tích.");
    const enemyIds = new Set<string>();
    for (const arc of arcs) for (const stage of arc.stages) for (const wave of stage.waves)
        for (const entry of wave.entries) enemyIds.add(entry.enemy_id);
    for (const id of enemyIds) if (!nk.sqlQuery("SELECT 1 FROM game_enemies WHERE id=$1", [id]).length)
        return fail(422,"Không tìm thấy quái " + id + " trong catalog.");
    if (arcs.length && !nk.sqlQuery("SELECT 1 FROM game_items WHERE id='aperture_stone'").length)
        return fail(422,"Thiếu Đá Khai Khiếu trong catalog.");
    for (const arc of arcs) for (const stage of arc.stages) for (const grade of stage.grades) {
        const id = grade.bonus_item?.item_id;
        if (id && !nk.sqlQuery("SELECT 1 FROM game_items WHERE id=$1", [id]).length)
            return fail(422,"Không tìm thấy vật phẩm thưởng " + id + " trong catalog.");
    }
    const publishId = nk.uuidv4();
    const document = {arcs:input.config.arcs, ads_weekly_limit:ruinsAdWeeklyLimit(input.config), revision:publishId};
    const rows = nk.sqlQuery(`WITH prior AS (
        SELECT payload FROM game_content_configs WHERE id='ruins' AND active AND md5(payload::text)=$1 FOR UPDATE
    ), saved AS (
        UPDATE game_content_configs SET payload=$2::jsonb, updated_at=NOW() WHERE id='ruins'
        AND active AND md5(payload::text)=$1 AND EXISTS(SELECT 1 FROM prior) RETURNING payload
    ), initialized AS (
        INSERT INTO game_content_configs(id,payload,active) SELECT 'ruins',$2::jsonb,TRUE WHERE $1=''
        ON CONFLICT(id) DO NOTHING RETURNING payload
    ), published AS (SELECT payload FROM saved UNION ALL SELECT payload FROM initialized),
    reviewed AS (
        INSERT INTO admin_ruins_config_audit(revision,previous_revision,actor,previous_config,published_config)
        SELECT $3,NULLIF($1,''),$4,(SELECT payload FROM prior),payload FROM published
        RETURNING published_config
    ) SELECT published_config AS payload, md5(published_config::text) AS revision FROM reviewed`,
        [input.expected_revision,JSON.stringify(document),publishId,ctx.userId || "admin"]);
    if (!rows.length) return fail(409,"Cấu hình đã đổi. Hãy tải lại trước khi publish.");
    logger.info(JSON.stringify({event:"ruins.admin.published", revision:publishId, actor:ctx.userId || "admin", arc_count:arcs.length}));
    return JSON.stringify({success:true, data:ruinsAdminDocument(parseJsonb(rows[0].payload),String(rows[0].revision))});
}

function startRuins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code: string, message: string) => JSON.stringify({success:false, code, message});
    if (!ctx.userId) return fail("AUTH_REQUIRED", "Cần đăng nhập.");
    let req: any;
    try { req = JSON.parse(payload); } catch (_) { return fail("INVALID_REQUEST", "Yêu cầu không hợp lệ."); }
    const id = (value: any) => typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(value);
    if (!req || ![req.arc_id, req.stage_id, req.grade_id, req.hero_id].every(id)
        || typeof req.request_id !== "string" || !/^[a-zA-Z0-9_-]{8,64}$/.test(req.request_id))
        return fail("INVALID_REQUEST", "Yêu cầu không hợp lệ.");
    const fingerprint = JSON.stringify([req.arc_id, req.stage_id, req.grade_id, req.hero_id]);
    const userId = ctx.userId;
    const receiptRef = {collection:"player_item_requests", key:"ruins_start:"+req.request_id, userId};
    const replay = (row: any): string|null => {
        if (!row) return null;
        return row.value.fingerprint === fingerprint ? JSON.stringify(row.value.response)
            : fail("REQUEST_CONFLICT", "Mã yêu cầu đã được dùng cho lượt khác.");
    };
    const rows = nk.storageRead([
        receiptRef, {collection:"player_profiles", key:"main", userId}, {collection:"player_inventory", key:"items", userId},
        {collection:"player_heroes", key:"states", userId}, {collection:"player_stage_runs", key:"active", userId},
        {collection:"player_combat_items", key:"active", userId}]);
    const get = (collection: string) => rows.find(row => row.collection === collection);
    const previous = replay(get(receiptRef.collection));
    if (previous) return previous;
    const pendingPouch = get("player_combat_items");
    if (pendingPouch?.value && pendingPouch.value.closed !== true)
        return fail("POUCH_RECOVERY_REQUIRED", "Vui lòng đối soát túi vật phẩm trận trước đó.");
    const p = get("player_profiles"), inv = get("player_inventory"), heroRows = get("player_heroes");
    const active = get("player_stage_runs");
    if (!p || !inv || !heroRows) return fail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ.");
    const profile = p.value, now = Date.now();
    if ((active?.value?.status === "active" && active.value.expires_at_ms > now)
        || profile.breakthrough?.in_tribulation || sweepCombatError(profile))
        return fail("COMBAT_ACTIVE", "Hãy kết thúc hoạt động hiện tại.");
    const status = JSON.parse(ruinsStatus(ctx, logger, nk, "{}"));
    if (!status.success) return JSON.stringify(status);
    const arc = status.arcs.find((entry: any) => entry.id === req.arc_id);
    const stage = arc?.stages.find((entry: any) => entry.id === req.stage_id);
    const grade = stage?.grades.find((entry: any) => entry.id === req.grade_id);
    if (!grade) return fail("RUINS_NOT_FOUND", "Không tìm thấy ải Di tích.");
    if (!arc.is_open) return fail("RUINS_CLOSED", "Di tích đang đóng.");
    if (Number(profile.level || 1) < grade.required_user_level) return fail("LEVEL_REQUIRED", "Chưa đủ cấp tham gia.");
    if (status.attempts_remaining < 1) return fail("RUINS_WEEKLY_LIMIT", "Đã hết lượt Di tích trong tuần.");
    const owned = cpArray(heroRows.value.heroes).find((entry: any) => entry.hero_id === req.hero_id && entry.owned === true);
    if (!owned) return fail("HERO_NOT_OWNED", "Bạn chưa sở hữu nhân vật này.");
    const draft = ruinsHeroDraft(nk, req.hero_id, owned, stage.combat_level);
    if (!draft) return fail("RUINS_DRAFT_INVALID", "Cấu hình chọn thẻ Di tích chưa sẵn sàng.");
    const items = cpArray(inv.value.items);
    const combat = ruinsCombatSnapshot(nk, profile, items, owned, req.hero_id, stage, grade, userId);
    if (!combat) return fail("RUINS_COMBAT_INVALID", "Cấu hình đấu trường Di tích chưa sẵn sàng.");
    const ticketBalance = talismanItemQuantity(items, "ruins_sweep_ticket");
    if (ticketBalance < 1) return fail("NO_RUINS_TICKET", "Không còn vé Di tích.");
    const issued = talismanCreateStageRun(nk, userId, "stage_ruins_" + stage.id, grade.id, req.hero_id);
    const seeds = stage.boss_elements;
    const random = parseInt(issued.run.run_id.slice(0, 8), 16);
    const bossSkillMultipliers: Record<string, number> = {};
    for (const skillId of Object.keys(grade.skills))
        bossSkillMultipliers[skillId] = 0.8 + 0.2 * grade.skills[skillId];
    const upgradeCount = stage.preparation_mode === "draft" ? stage.combat_level - 1 : 0;
    const run = Object.assign(issued.run, combat, {
        mode: "ruins", charge_entry_on_win: true, phase: upgradeCount ? "preparing" : "countdown",
        server_exp_multiplier_bps:progressionServerExpBps(nk),
        arc_id: arc.id, stage_key: stage.id, grade_id: grade.id,
        hero_id: req.hero_id, request_id: req.request_id, combat_level:stage.combat_level, upgrade_count:upgradeCount,
        gameplay_mode:stage.gameplay_mode, wave_count:stage.waves.length, waves:stage.waves,
        boss_element: seeds[random % seeds.length], week_start_ms: status.week_start_ms,
        boss_id:stage.boss_id, boss_level:grade.boss_level, boss_skills:grade.skills,
        boss_profession_id:stage.profession_id, boss_scaling_mode:stage.scaling_mode,
        boss_cast_interval_ms:grade.cast_interval_ms,
        boss_skill_multipliers:bossSkillMultipliers,
        config_revision:status.config_revision,
        draft_catalog: draft.catalog, skill_levels: draft.levels, player_picks: [],
        card_category_weights:draft.weights ?? CARD_OFFER_WEIGHTS,
        reward_snapshot: {stone_min: grade.stone_min, stone_max: grade.stone_max, exp:grade.exp, gold:grade.gold,
            ...(grade.bonus_item ? {bonus_item:grade.bonus_item} : {}), grades:sweepConfig(nk).grades},
    });
    run.draft_offer = upgradeCount ? ruinsNextOffer(run) : [];
    if (upgradeCount && !run.draft_offer.length) return fail("RUINS_DRAFT_INVALID", "Cấu hình chọn thẻ Di tích chưa sẵn sàng.");
    if (!upgradeCount) run.combat_started_at_ms = Date.now() + 5000;
    profile.activity = {type:"combat", activity_id:run.run_id};
    const response = {success:true, server_time_ms:Date.now(), run, tickets:ticketBalance, attempts_remaining:status.attempts_remaining};
    const writes = [
        {collection:"player_profiles", key:"main", userId, value:profile, version:p.version, permissionRead:1, permissionWrite:0},
        {collection:"player_stage_runs", key:"active", userId, value:run, version:active?.version || "*", permissionRead:1, permissionWrite:0},
        {...receiptRef, value:{fingerprint, response},
            version:"*", permissionRead:0, permissionWrite:0},
    ];
    try {
        nk.storageWrite(writes);
    } catch (_) {
        const persisted = replay(nk.storageRead([receiptRef])[0]);
        if (persisted) return persisted;
        return fail("RUINS_RETRY", "Dữ liệu đã thay đổi. Hãy thử lại cùng yêu cầu.");
    }
    logger.info(JSON.stringify({event:"ruins.admission.committed", run_id:run.run_id, request_id:req.request_id,
        arc_id:arc.id, stage_id:stage.id, grade_id:grade.id, gameplay_mode:run.gameplay_mode, week_start_ms:status.week_start_ms, outcome:"started"}));
    return JSON.stringify(response);
}

function ruinsQuotaIsExhausted(nk: nkruntime.Nakama, userId: string, weekStart: number, quantity: number): boolean {
    try {
        return weekStart === ruinsWeekStart(Date.now()) && ruinsWeeklyAttempts(nk, userId, weekStart) + quantity > 10;
    } catch (_) { return false; }
}

function ruinsArenaValid(arena: any): boolean {
    const size = arena?.world_size;
    return Array.isArray(size) && size.length === 2
        && Number.isFinite(size[0]) && size[0] >= 720 && size[0] <= 10000
        && Number.isFinite(size[1]) && size[1] >= 1280 && size[1] <= 10000
        && Number.isFinite(arena.edge_margin) && arena.edge_margin > 0 && arena.edge_margin < size[1] * 0.1
        && Number.isFinite(arena.spawn_gap) && arena.spawn_gap > 0 && arena.spawn_gap < size[1];
}

function ruinsCombatSnapshot(nk: nkruntime.Nakama, profile: any, items: any[], owned: any,
        heroId: string, stage: any, grade: any, userId: string = ""): any {
    const arena = stage.arena ?? readContentConfig(nk, "trial_tower")?.arena;
    if (!ruinsArenaValid(arena)) return null;
    const level = Math.max(1, Math.min(progressionMaxHeroLevel(nk), Number(owned.level) || 1));
    const stored = cpObject(owned.current_attribute);
    const catalog = readCombatPowerCatalog(nk);
    const hero = catalog.heroes.find((row: any) => row.id === heroId);
    const attributesBase = cpApplyEquipment(hero?.balance_x === undefined && Object.keys(stored).length ? stored : progressionHeroAttributes(nk, heroId, level),
        cpEquipped(items, catalog.items), catalog.progression.combat_power, catalog.progression.element_combat);
    const meridianSnap = typeof mrdBattleSnapshot === "function" ? mrdBattleSnapshot(nk, userId || String(profile.user_id || profile.id || ""), profile) : {};
    const domainSnap = typeof hdBattleSnapshot === "function" ? hdBattleSnapshot(nk, userId || String(profile.user_id || profile.id || ""), profile, heroId, level) : {};
    const attributesMrd = typeof mrdApplyStatsToAttributes === "function" && Object.keys(cpObject(meridianSnap.stats)).length
        ? mrdApplyStatsToAttributes(attributesBase, cpObject(meridianSnap.stats), catalog.progression.element_combat, catalog.progression.combat_power)
        : attributesBase;
    const attributes = typeof hdApplyStatsToAttributes === "function" && Object.keys(cpObject(domainSnap.self_stats)).length
        ? hdApplyStatsToAttributes(attributesMrd, cpObject(domainSnap.self_stats), catalog.progression.element_combat, catalog.progression.combat_power)
        : attributesMrd;
    Object.assign(attributes, thanLuanStats(profile, thanLuanConfig(nk)));
    if (!(attributes.hp > 0) || !(attributes.atk > 0) || Object.keys(attributes).some(key => !Number.isFinite(attributes[key])))
        return null;
    const boss: any = {};
    if (stage.formula_version === 2) {
        const bx = Array.isArray(stage.balance_x) ? stage.balance_x : [];
        const cap = bx.length ? Number(bx[bx.length - 1]?.to_level) : 0;
        const perStat = stage.balance_stats && typeof stage.balance_stats === "object" ? stage.balance_stats : {};
        for (const key of ["hp", "atk", "def"]) {
            const sb = Array.isArray(perStat[key]) ? perStat[key] : bx;
            const scap = sb.length ? Number(sb[sb.length - 1]?.to_level) : cap;
            const growthLevel = cumulativeV2(sb, grade.boss_level, scap);
            if (growthLevel < 0) return null;
            boss[key] = roundBossStat4(stage.boss_base[key] + growthLevel * stage.boss_growth[key]);
        }
        for (const key of Object.keys(RUINS_EXT_DEFAULTS)) {
            const sb = Array.isArray(perStat[key]) ? perStat[key] : bx;
            const scap = sb.length ? Number(sb[sb.length - 1]?.to_level) : cap;
            const growthLevel = cumulativeV2(sb, grade.boss_level, scap);
            if (growthLevel < 0) return null;
            const baseVal = Number.isFinite(stage.boss_base?.[key]) ? stage.boss_base[key] : RUINS_EXT_DEFAULTS[key];
            const growVal = Number.isFinite(stage.boss_growth?.[key]) ? stage.boss_growth[key] : 0;
            boss[key] = clampBossExtendedStat(key, baseVal + growthLevel * growVal);
        }
    } else {
        const growthLevel = Array.isArray(stage.balance_x) && stage.balance_x.length
            ? statBalanceLevelFactor(stage.balance_x, grade.boss_level) : grade.boss_level - 1;
        for (const key of ["hp", "atk", "def"]) boss[key] = roundBossStat4(stage.boss_base[key] + growthLevel * stage.boss_growth[key]);
        for (const key of Object.keys(RUINS_EXT_DEFAULTS)) {
            const baseVal = Number.isFinite(stage.boss_base?.[key]) ? stage.boss_base[key] : RUINS_EXT_DEFAULTS[key];
            const growVal = Number.isFinite(stage.boss_growth?.[key]) ? stage.boss_growth[key] : 0;
            boss[key] = clampBossExtendedStat(key, baseVal + growthLevel * growVal);
        }
    }
    const specialRoleMults = (cpObject(cpObject(cpObject(catalog.progression.stat_engine_v2).combat_roles).special_boss).multipliers)
        || { hp: 10, atk: 1, def: 0.8, move_speed: 0.9, attack_speed: 0.75 };
    for (const key of ["hp", "atk", "def", "move_speed", "attack_speed"]) {
        const mult = Number(specialRoleMults[key]);
        if (Number.isFinite(boss[key]) && Number.isFinite(mult) && mult > 0) {
            boss[key] = roundBossStat4(boss[key] * mult);
        }
    }
    return {attributes, boss_attributes:boss, arena, meridian_snapshot:meridianSnap, domain_snapshot:domainSnap,
        ...(hero?.balance_x !== undefined ? { hero_growth_input: {
            balance_x:cpArray(hero.balance_x), level_up_stats:cpObject(hero.level_up_stats),
            ...(Number(hero.formula_version) === 2 ? { formula_version: 2, balance_stats: cpObject(hero.balance_stats), combat_rates: cpObject(hero.combat_rates) } : {}),
        } } : {}),
        hero_element_profile:{
        affinities:cpObject(profile.element_affinities), levels:cpObject(profile.elements),
    }};
}

function ruinsHeroDraft(nk: nkruntime.Nakama, heroId: string, owned: any, combatLevel: number): any {
    const combatCatalog = readCombatPowerCatalog(nk);
    const hero = combatCatalog.heroes.find((record: any) => record.id === heroId);
    const prep = readContentConfig(nk, "trial_tower").preparation;
    if (!hero || !Array.isArray(prep?.supports) || prep.supports.length < 5 || !prep.supports.every(towerSupportValid)) return null;
    const level = Math.max(1, Math.min(progressionMaxHeroLevel(nk), Number(owned.level) || 1));
    const catalog = towerHeroDraftCatalog(nk, heroId, level, prep.supports, combatLevel);
    const starting = cpArray(hero.starting_skills).map((s: any) => typeof s === "string" ? s : s.skill_id || s.id)
        .find((entry: string) => catalog.some((card: any) => card.skill_id === entry));
    return starting ? {catalog, levels: {[starting]:1}, weights:cardOfferWeights(combatCatalog.progression)} : null;
}

const CARD_OFFER_WEIGHTS = {skill:70, buff:20, effect:10};
type CardOfferCategory = keyof typeof CARD_OFFER_WEIGHTS;

function cardOfferWeights(progression: any): typeof CARD_OFFER_WEIGHTS {
    const configured = progression?.card_category_weights;
    return configured && Object.keys(CARD_OFFER_WEIGHTS).every(key => Number.isFinite(configured[key]) && configured[key] > 0)
        ? {skill:configured.skill, buff:configured.buff, effect:configured.effect} : CARD_OFFER_WEIGHTS;
}

function cardOfferCategory(card: any): CardOfferCategory {
    if (card.skill_id) return "skill";
    return card.effect?.type === "tactical_stat" ? "effect" : "buff";
}

function rollWeightedCardOffer(eligible: any[], weights: typeof CARD_OFFER_WEIGHTS, random: () => number): any[] {
    let pool = eligible.slice();
    const offer: any[] = [];
    const family = (card: any): string => card.skill_id ? "skill:" + card.skill_id : "support:" + (card.support_family || card.id);
    while (pool.length && offer.length < 3) {
        const groups = (Object.keys(CARD_OFFER_WEIGHTS) as CardOfferCategory[])
            .map(category => ({weight:weights[category], cards:pool.filter(card => cardOfferCategory(card) === category)}))
            .filter(group => group.cards.length > 0);
        let roll = random() * groups.reduce((sum, group) => sum + group.weight, 0);
        const group = groups.find(candidate => (roll -= candidate.weight) < 0) || groups[groups.length - 1];
        const chosen = group.cards[Math.floor(random() * group.cards.length)];
        offer.push(chosen);
        pool = pool.filter(card => family(card) !== family(chosen));
    }
    return offer;
}

function ruinsNextOffer(run: any): string[] {
    const pool = run.draft_catalog.filter((card: any) => towerDraftLegal(card, run.skill_levels));
    const result: string[] = [];
    const key = run.run_id + ":" + run.player_picks.length;
    let seed = 2166136261;
    for (let index = 0; index < key.length; index++) seed = Math.imul(seed ^ key.charCodeAt(index), 16777619);
    if (run.card_category_weights) {
        return rollWeightedCardOffer(pool, cardOfferWeights(run), () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
        }).map(card => card.id);
    }
    while (pool.length && result.length < 3) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const [card] = pool.splice(seed % pool.length, 1);
        result.push(card.id);
    }
    return result;
}

function getRuinsRun(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!ctx.userId) return JSON.stringify({success:false, code:"AUTH_REQUIRED"});
    const row = nk.storageRead([{collection:"player_stage_runs", key:"active", userId:ctx.userId}])[0];
    const run = row?.value;
    return JSON.stringify({success:true, server_time_ms:Date.now(), run:run?.mode === "ruins" && run.status === "active"
        && run.expires_at_ms > Date.now() ? run : null});
}

function checkpointRuins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code: string) => JSON.stringify({success:false, code});
    if (!ctx.userId) return fail("AUTH_REQUIRED");
    if (payload.length > 16000) return fail("INVALID_CHECKPOINT");
    let req: any;
    try { req = JSON.parse(payload); } catch (_) { return fail("INVALID_CHECKPOINT"); }
    const state = req?.state;
    const bounded = (n: any, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi;
    const point = (v: any) => Array.isArray(v) && v.length === 2 && v.every(n => bounded(n,-10000,10000));
    if (typeof req?.run_id !== "string" || !Number.isSafeInteger(req.revision) || req.revision < 0
        || !state || !bounded(state.elapsed,0,14400) || !bounded(state.hero_hp,0,1) || !bounded(state.boss_hp,0,1)
        || !point(state.hero_position) || !point(state.boss_position) || !bounded(state.next_cast_at,0,14430)
        || !Number.isSafeInteger(state.cast_index) || !bounded(state.cast_index,0,10000)
        || !state.skill_manager || typeof state.skill_manager !== "object" || Array.isArray(state.skill_manager))
        return fail("INVALID_CHECKPOINT");
    const ref = {collection:"player_stage_runs",key:"active",userId:ctx.userId};
    const row = nk.storageRead([ref])[0];
    const run = row?.value, now = Date.now();
    if (!run || run.mode !== "ruins" || run.run_id !== req.run_id || run.status !== "active"
        || run.phase !== "countdown" || !Number.isFinite(run.combat_started_at_ms)
        || !Number.isFinite(run.expires_at_ms) || now >= run.expires_at_ms)
        return fail("RUN_MISMATCH");
    if (now < run.combat_started_at_ms)
        return JSON.stringify({success:false,code:"NOT_STARTED",retry_after_ms:run.combat_started_at_ms-now});
    const effects = state.item_effects ?? {};
    const shield = state.item_shield_ratio ?? 0;
    if (typeof effects !== "object" || Array.isArray(effects) || Object.keys(effects).length > COMBAT_POUCH_KINDS.length
        || !bounded(shield,0,1)) return fail("INVALID_CHECKPOINT");
    if (Object.keys(effects).length || shield > 0) {
        const pouch = nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}])[0]?.value;
        if (!pouch || pouch.run_id !== req.run_id || pouch.mode !== "ruins" || pouch.closed || !pouch.valid)
            return fail("INVALID_CHECKPOINT");
        const applied = new Map<string, string>();
        for (const event of pouch.events) {
            const kind = pouch.items[event.item_id]?.effect?.kind;
            if (kind) applied.set(kind, event.item_id);
        }
        for (const [kind, active] of Object.entries(effects) as [string, any][]) {
            const itemId = applied.get(kind);
            const definition = itemId ? pouch.items[itemId].effect : null;
            if (!definition || !active || active.item_id !== itemId || active.value !== definition.value
                || active.duration !== definition.duration || !bounded(active.remaining,0,definition.duration))
                return fail("INVALID_CHECKPOINT");
        }
        if (shield > (effects.shield?.value ?? 0) + 0.000001) return fail("INVALID_CHECKPOINT");
    }
    const waveIndex = state.wave_index ?? 0;
    const wave = (run.waves ?? [{kind:"boss",entries:[]}])[waveIndex];
    const creeps = state.creeps ?? [];
    if (!Number.isSafeInteger(waveIndex) || waveIndex < 0 || !wave
        || !Array.isArray(creeps) || creeps.length > 12 || (wave.kind === "boss" && creeps.length))
        return fail("INVALID_CHECKPOINT");
    const remaining: Record<string,number> = {};
    for (const entry of wave.entries) remaining[entry.enemy_id] = (remaining[entry.enemy_id] || 0) + entry.count;
    for (const creep of creeps) {
        if (!creep || typeof creep.enemy_id !== "string" || !point(creep.position) || !bounded(creep.hp,0,1)
            || !(remaining[creep.enemy_id] > 0)) return fail("INVALID_CHECKPOINT");
        remaining[creep.enemy_id]--;
    }
    if (state.cast !== null) {
        const cast = state.cast;
        if (wave.kind !== "boss" || !cast || typeof cast.skill_id !== "string" || !Object.prototype.hasOwnProperty.call(run.boss_skills,cast.skill_id)
            || !point(cast.origin) || !point(cast.locked_target) || !bounded(cast.age,-0.001,3)
            || cast.boss_width !== 200 || !Array.isArray(cast.hit_indexes) || cast.hit_indexes.length > 12
            || cast.hit_indexes.some((v: any) => !Number.isSafeInteger(v) || !bounded(v,0,11)))
            return fail("INVALID_CHECKPOINT");
    }
    const previous = run.checkpoint, revision = previous?.revision || 0;
    const previousState = previous?.state;
    if (req.revision < revision && req.revision + 1 === revision && combatPouchCanonicalJson(previousState) === combatPouchCanonicalJson(state))
        return JSON.stringify({success:true, checkpoint:previous});
    if (revision !== req.revision) return fail("CHECKPOINT_CONFLICT");
    if (state.elapsed > (now - run.combat_started_at_ms) / 1000 * 4 + 2
        || (previousState && (state.elapsed < previousState.elapsed || state.boss_hp > previousState.boss_hp
            || waveIndex < (previousState.wave_index ?? 0)
            || state.cast_index < previousState.cast_index))) return fail("INVALID_CHECKPOINT");
    run.checkpoint = {revision:revision+1, state};
    try { nk.storageWrite([{...ref,value:run,version:row.version,permissionRead:1,permissionWrite:0}]); }
    catch (_) { return fail("CHECKPOINT_RETRY"); }
    if (revision === 0) logger.info(JSON.stringify({event:"ruins.checkpoint.started",run_id:run.run_id,grade_id:run.grade_id}));
    return JSON.stringify({success:true, checkpoint:run.checkpoint});
}

function ruinsAward(nk: nkruntime.Nakama, profile: any, inventory: any, hero: any, run: any, grade: string): any {
    const rewards = run.reward_snapshot;
    const rule = cpArray(rewards?.grades).find((entry: any) => entry.grade === grade);
    if (!rule || !Number.isFinite(rule.multiplier) || rule.multiplier <= 0 || rule.multiplier > 1) return null;
    const stoneSpan = rewards.stone_max - rewards.stone_min + 1;
    const seed = parseInt(run.run_id.replace(/-/g, "").slice(-8), 16);
    const stones = rewards.stone_min + seed % stoneSpan;
    const exp = progressionServerExp(nk,Math.floor(rewards.exp * rule.multiplier),
      run.server_exp_multiplier_bps===undefined?undefined:Number(run.server_exp_multiplier_bps));
    const gold = Math.floor(rewards.gold * rule.multiplier);
    const resources = cpObject(profile.resources);
    const goldBalance = Number(resources.gold || 0) + gold;
    if (!Number.isSafeInteger(stones) || stones <= 0 || !Number.isSafeInteger(exp) || exp < 0
        || !Number.isSafeInteger(gold) || gold < 0 || !Number.isSafeInteger(goldBalance)) return null;
    inventory.items = cpArray(inventory.items);
    if (!serverGrantInventoryItem(nk, inventory.items, "aperture_stone", stones)) return null;
    const bonus = rewards.bonus_item;
    const roll = parseInt(run.run_id.slice(0, 8), 16) / 0x100000000;
    const bonusQuantity = bonus && roll < bonus.chance
        ? bonus.min + parseInt(run.run_id.slice(9, 13), 16) % (bonus.max - bonus.min + 1) : 0;
    if (bonusQuantity && !serverGrantInventoryItem(nk, inventory.items, bonus.item_id, bonusQuantity)) return null;
    resources.gold = goldBalance;
    profile.resources = resources;
    progressionApplyUser(nk, profile, exp);
    progressionReconcileLevelUnlocks(nk, profile);
    let level = Number(hero.level || 1), xp = Number(hero.exp || 0) + exp, next = progressionNextHeroExp(nk, level);
    const cap = Math.min(progressionMaxHeroLevel(nk), profile.level);
    while (level < cap && next > 0 && xp >= next) { xp -= next; level++; next = progressionNextHeroExp(nk, level); }
    hero.level = level;
    hero.exp = level >= progressionMaxHeroLevel(nk) ? 0 : Math.min(xp, next);
    hero.next_level_exp = level >= progressionMaxHeroLevel(nk) ? 0 : next;
    hero.current_attribute = progressionHeroAttributes(nk, run.hero_id, level);
    return {exp, gold, aperture_stone:stones, ...(bonusQuantity ? {bonus_item:{item_id:bonus.item_id, quantity:bonusQuantity}} : {})};
}

function finishRuins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code: string, message: string) => JSON.stringify({success:false, code, message});
    if (!ctx.userId) return fail("AUTH_REQUIRED", "Cần đăng nhập.");
    let req: any;
    try { req = JSON.parse(payload); } catch (_) { return fail("INVALID_REQUEST", "Kết quả không hợp lệ."); }
    if (!req || typeof req.run_id !== "string" || !/^[0-9a-f-]{36}$/i.test(req.run_id)
        || !["win", "loss", "abandon"].includes(req.result)) return fail("INVALID_REQUEST", "Kết quả không hợp lệ.");
    const fingerprint = JSON.stringify([req.result, req.result === "abandon" ? null : req.player_hp_ratio,
        req.result === "abandon" ? null : req.boss_hp_ratio]);
    const userId = ctx.userId;
    const receipt = {collection:"player_item_requests", key:"ruins_finish:"+req.run_id, userId};
    const replay = (row: any): string|null => !row ? null : row.value.fingerprint === fingerprint
        ? JSON.stringify(row.value.response) : fail("RESULT_CONFLICT", "Trận đã ghi nhận kết quả khác.");
    const ref = (collection: string, key: string) => ({collection, key, userId});
    const rows = nk.storageRead([receipt, ref("player_stage_runs","active"), ref("player_profiles","main"),
        ref("player_inventory","items"), ref("player_heroes","states")]);
    const get = (collection: string) => rows.find(row => row.collection === collection);
    const prior = replay(get(receipt.collection));
    if (prior) return prior;
    const runRow = get("player_stage_runs"), profileRow = get("player_profiles");
    const run = runRow?.value, profile = profileRow?.value;
    if (!profile || run?.mode !== "ruins" || !combatSettlementRunMatches(run, req.run_id))
        return fail("RUN_MISMATCH", "Không tìm thấy phiên Di tích đang hoạt động.");
    if (!combatSettlementItemsReady(nk, userId, run, req.result === "abandon"))
        return fail("ITEM_RESULT_REJECTED", "Cần đối soát túi vật phẩm trước khi kết toán.");
    const now = Date.now();
    let grade = "F";
    const outcome = req.result;
    if (req.result !== "abandon") {
        if (run.phase !== "countdown" || !Number.isFinite(run.combat_started_at_ms) || now < run.combat_started_at_ms)
            return fail("NOT_STARTED", "Trận chưa bắt đầu.");
        if (now >= run.expires_at_ms) return fail("RUN_EXPIRED", "Phiên Di tích đã hết hạn.");
        const hp = req.player_hp_ratio, bossHp = req.boss_hp_ratio;
        const timedOutBossLoss = req.result === "loss" && bossHp > 0 && hp > 0 && now - run.combat_started_at_ms >= 298000;
        if (![hp, bossHp].every(combatSettlementHealthValid)
            || (req.result === "win" ? hp <= 0 || bossHp !== 0 : (hp !== 0 && !timedOutBossLoss)))
            return fail("INVALID_RESULT", "Sinh lực kết thúc không hợp lệ.");
        if (req.result === "win") {
            if (combatSettlementVictoryTooEarly(now, run.combat_started_at_ms, run.min_win_duration_ms))
                return fail("TOO_EARLY", "Chưa thể xác nhận kết quả.");
            grade = cpArray(run.reward_snapshot?.grades).find((entry: any) => hp > entry.above)?.grade || "";
            if (!["S", "A", "B", "C", "D"].includes(grade))
                return fail("REWARD_CONFIG_INVALID", "Cấu hình xếp hạng không hợp lệ.");
        }
    }
    const write = (row: any) => ({...ref(row.collection,row.key), value:row.value, version:row.version, permissionRead:1, permissionWrite:0});
    const writes = [write(runRow), write(profileRow)];
    const key = [run.arc_id, run.stage_key, run.grade_id].join(":");
    const rankOrder = ["S", "A", "B", "C", "D"];
    const best = cpObject(profile.ruins_grades);
    let rewards = null;
    const changes: any[] = [];
    const chargeEntry = outcome === "win" && run.charge_entry_on_win === true;
    const weekStart = ruinsWeekStart(now);
    const inventory = get("player_inventory");
    if (outcome === "win") {
        const heroes = get("player_heroes");
        const hero = cpArray(heroes?.value?.heroes).find((entry: any) => entry.hero_id === run.hero_id && entry.owned === true);
        if (!inventory || !hero) return fail("PROFILE_INCOMPLETE", "Thiếu hồ sơ nhận thưởng.");
        if (chargeEntry) {
            if (ruinsQuotaIsExhausted(nk, userId, weekStart, 1))
                return fail("RUINS_WEEKLY_LIMIT", "Đã hết lượt Di tích trong tuần.");
            const items = cpArray(inventory.value.items);
            if (!talismanRemoveItems(items, "ruins_sweep_ticket", 1))
                return fail("NO_RUINS_TICKET", "Không còn vé Di tích.");
            inventory.value.items = items;
            changes.push({type:"item", id:"ruins_sweep_ticket", delta:-1,
                balance_after:talismanItemQuantity(items, "ruins_sweep_ticket")});
        }
        const oldExp = Number(profile.exp || 0), oldLevel = Number(profile.level || 1);
        rewards = ruinsAward(nk, profile, inventory.value, hero, run, grade);
        if (!rewards) return fail("REWARD_CONFIG_INVALID", "Không thể cấp phần thưởng Di tích.");
        if (!rankOrder.includes(best[key]) || rankOrder.indexOf(grade) < rankOrder.indexOf(best[key])) best[key] = grade;
        profile.ruins_grades = best;
        writes.push(write(inventory), write(heroes));
        const bounty = ruinsWeeklyBountyWrite(nk, userId, now, 1);
        if (bounty) writes.push(bounty);
        changes.push({type:"resource", id:"gold", delta:rewards.gold, balance_after:profile.resources.gold},
            {type:"item", id:"aperture_stone", delta:rewards.aperture_stone,
                balance_after:talismanItemQuantity(inventory.value.items,"aperture_stone")});
        if (rewards.bonus_item) {
            const bonus = rewards.bonus_item;
            changes.push({type:"item", id:bonus.item_id, delta:bonus.quantity,
                balance_after:talismanItemQuantity(inventory.value.items,bonus.item_id)});
        }
        if (profile.exp !== oldExp) changes.push({type:"resource", id:"exp", delta:profile.exp-oldExp, balance_after:profile.exp});
        if (profile.level !== oldLevel) changes.push({type:"progression", id:"level", delta:profile.level-oldLevel, balance_after:profile.level});
    }
    run.status = "settled"; run.result = outcome; run.settled_at_ms = now;
    if (profile.activity?.activity_id === run.run_id) delete profile.activity;
    const result = {success:true, run_id:run.run_id, arc_id:run.arc_id, stage_id:run.stage_key, grade_id:run.grade_id,
        result:outcome, grade, best_grade:best[key] || null, rewards};
    writes.push({...receipt, value:{fingerprint, response:result, asset_changes:changes,
        ...(chargeEntry ? {ruins_usage:{week_start_ms:weekStart, quantity:1}} : {})},
        version:"*", permissionRead:0, permissionWrite:0});
    try { nk.storageWrite(writes); }
    catch (_) {
        const persisted = replay(nk.storageRead([receipt])[0]);
        if (persisted) return persisted;
        if (chargeEntry && ruinsQuotaIsExhausted(nk, userId, weekStart, 1))
            return fail("RUINS_WEEKLY_LIMIT", "Đã hết lượt Di tích trong tuần.");
        return fail("RUINS_RETRY", "Chưa lưu được kết quả. Hãy thử lại.");
    }
    logger.info(JSON.stringify({event:"ruins.settlement.committed", run_id:run.run_id, arc_id:run.arc_id,
        stage_id:run.stage_key, grade_id:run.grade_id, gameplay_mode:run.gameplay_mode ?? "pk", week_start_ms:chargeEntry ? weekStart : run.week_start_ms, result:outcome, grade}));
    return JSON.stringify(Object.assign({}, result, {
        profile,
        inventory: inventory ? inventory.value : undefined,
    }));
}

function sweepRuins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code: string, message: string) => JSON.stringify({success:false, code, message});
    if (!ctx.userId) return fail("AUTH_REQUIRED", "Cần đăng nhập.");
    let req: any;
    try { req = JSON.parse(payload); } catch (_) { return fail("INVALID_REQUEST", "Yêu cầu không hợp lệ."); }
    const id = (value: any) => typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(value);
    if (!req || ![req.arc_id, req.stage_id, req.grade_id, req.hero_id].every(id)
        || !Number.isSafeInteger(req.quantity) || req.quantity < 1 || req.quantity > 10
        || !sweepRequestIdValid(req.request_id, 64))
        return fail("INVALID_REQUEST", "Yêu cầu càn quét không hợp lệ.");
    const fingerprint = JSON.stringify([req.arc_id, req.stage_id, req.grade_id, req.hero_id, req.quantity]);
    const userId = ctx.userId;
    const ref = (collection: string, key: string) => ({collection, key, userId});
    const receipt = sweepRequestReceipt(userId, "ruins_sweep:"+req.request_id);
    const replay = (row: any): string|null => !row ? null : sweepRequestMatches(row, fingerprint)
        ? JSON.stringify(row.value.response) : fail("REQUEST_CONFLICT", "Mã yêu cầu đã được dùng cho lượt khác.");
    const rows = nk.storageRead([receipt, ref("player_profiles","main"), ref("player_inventory","items"),
        ref("player_heroes","states"), ref("player_stage_runs","active")]);
    const get = (collection: string) => rows.find(row => row.collection === collection);
    const prior = replay(get(receipt.collection));
    if (prior) return prior;
    const p = get("player_profiles"), inventory = get("player_inventory"), heroes = get("player_heroes");
    const profile = p?.value, active = get("player_stage_runs")?.value;
    if (!profile || !inventory || !heroes) return fail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ.");
    if (sweepCombatInProgress(active, profile) || sweepCombatError(profile))
        return fail("COMBAT_ACTIVE", "Hãy kết thúc hoạt động hiện tại.");
    const status = JSON.parse(ruinsStatus(ctx, logger, nk, "{}"));
    if (!status.success) return JSON.stringify(status);
    const arc = status.arcs.find((entry: any) => entry.id === req.arc_id);
    const stage = arc?.stages.find((entry: any) => entry.id === req.stage_id);
    const grade = stage?.grades.find((entry: any) => entry.id === req.grade_id);
    if (!grade) return fail("RUINS_NOT_FOUND", "Không tìm thấy ải Di tích.");
    if (!arc.is_open) return fail("RUINS_CLOSED", "Di tích đang đóng.");
    if (Number(profile.level || 1) < grade.required_user_level) return fail("LEVEL_REQUIRED", "Chưa đủ cấp tham gia.");
    if (grade.best_grade !== "S") return fail("STAGE_S_REQUIRED", "Cần hạng S đúng ải và phẩm.");
    if (req.quantity > status.attempts_remaining) return fail("RUINS_WEEKLY_LIMIT", "Không đủ lượt Di tích trong tuần.");
    const hero = cpArray(heroes.value.heroes).find((entry: any) => entry.hero_id === req.hero_id && entry.owned === true);
    if (!hero) return fail("HERO_NOT_OWNED", "Bạn chưa sở hữu nhân vật này.");
    const items = cpArray(inventory.value.items);
    if (!talismanRemoveItems(items, "ruins_sweep_ticket", req.quantity)) return fail("NO_RUINS_TICKET", "Không đủ vé Di tích.");
    inventory.value.items = items;
    const snapshot = {stone_min:grade.stone_min, stone_max:grade.stone_max, exp:grade.exp, gold:grade.gold,
        bonus_item:grade.bonus_item, grades:sweepConfig(nk).grades};
    const rewards: {exp:number; gold:number; aperture_stone:number; bonus_item?:{item_id:string; quantity:number}} =
        {exp:0, gold:0, aperture_stone:0};
    const oldExp = Number(profile.exp || 0), oldLevel = Number(profile.level || 1);
    for (let index = 0; index < req.quantity; index++) {
        const awarded = ruinsAward(nk, profile, inventory.value, hero, {
            run_id:nk.uuidv4(), hero_id:req.hero_id, reward_snapshot:snapshot,
        }, "S");
        if (!awarded) return fail("REWARD_CONFIG_INVALID", "Không thể cấp phần thưởng Di tích.");
        rewards.exp += awarded.exp;
        rewards.gold += awarded.gold;
        rewards.aperture_stone += awarded.aperture_stone;
        if (awarded.bonus_item) rewards.bonus_item = {item_id:awarded.bonus_item.item_id,
            quantity:(rewards.bonus_item?.quantity ?? 0) + awarded.bonus_item.quantity};
    }
    const left = status.attempts_remaining - req.quantity;
    const tickets = talismanItemQuantity(items, "ruins_sweep_ticket");
    const result = {success:true, arc_id:arc.id, stage_id:stage.id, grade_id:grade.id, quantity:req.quantity,
        grade:"S", rewards, tickets, attempts_remaining:left};
    const changes = [
        {type:"item", id:"ruins_sweep_ticket", delta:-req.quantity, balance_after:tickets},
        {type:"item", id:"aperture_stone", delta:rewards.aperture_stone, balance_after:talismanItemQuantity(items,"aperture_stone")},
        {type:"resource", id:"gold", delta:rewards.gold, balance_after:profile.resources.gold},
    ];
    if (rewards.bonus_item) changes.push({type:"item", id:rewards.bonus_item.item_id, delta:rewards.bonus_item.quantity,
        balance_after:talismanItemQuantity(items,rewards.bonus_item.item_id)});
    if (profile.exp !== oldExp) changes.push({type:"resource", id:"exp", delta:profile.exp-oldExp, balance_after:profile.exp});
    if (profile.level !== oldLevel) changes.push({type:"progression", id:"level", delta:profile.level-oldLevel, balance_after:profile.level});
    const writes = [p, inventory, heroes].map(row => ({...ref(row.collection,row.key), value:row.value, version:row.version, permissionRead:1, permissionWrite:0}));
    writes.push(sweepRequestReceiptWrite(receipt, fingerprint, {response:result,
        ruins_usage:{week_start_ms:status.week_start_ms, quantity:req.quantity}, asset_changes:changes}));
    const bounty = ruinsWeeklyBountyWrite(nk, userId, Date.now(), req.quantity);
    if (bounty) writes.push(bounty);
    try { nk.storageWrite(writes); }
    catch (_) {
        const persisted = replay(nk.storageRead([receipt])[0]);
        if (persisted) return persisted;
        if (ruinsQuotaIsExhausted(nk, userId, status.week_start_ms, req.quantity))
            return fail("RUINS_WEEKLY_LIMIT", "Không đủ lượt Di tích trong tuần.");
        return fail("RUINS_RETRY", "Chưa lưu được lượt càn quét. Hãy thử lại.");
    }
    logger.info(JSON.stringify({event:"ruins.sweep.committed", request_id:req.request_id, arc_id:arc.id,
        stage_id:stage.id, grade_id:grade.id, week_start_ms:status.week_start_ms, quantity:req.quantity}));
    return JSON.stringify(result);
}

function pickRuinsCard(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code: string, message: string) => JSON.stringify({success:false, code, message});
    if (!ctx.userId) return fail("AUTH_REQUIRED", "Cần đăng nhập.");
    let req: any;
    try { req = JSON.parse(payload); } catch (_) { return fail("INVALID_REQUEST", "Yêu cầu không hợp lệ."); }
    if (!req || typeof req.run_id !== "string" || !Number.isSafeInteger(req.pick_index) || req.pick_index < 0
        || typeof req.card_id !== "string" || req.card_id.length < 1 || req.card_id.length > 128)
        return fail("INVALID_REQUEST", "Yêu cầu không hợp lệ.");
    const ref = {collection:"player_stage_runs", key:"active", userId:ctx.userId};
    const row = nk.storageRead([ref])[0], run = row?.value;
    if (!run || run.mode !== "ruins" || run.run_id !== req.run_id || run.status !== "active")
        return fail("RUN_MISMATCH", "Không tìm thấy phiên Di tích.");
    if (Date.now() >= run.expires_at_ms) return fail("RUN_EXPIRED", "Phiên Di tích đã hết hạn.");
    const picks = run.player_picks;
    if (!Array.isArray(picks) || !Array.isArray(run.draft_catalog) || !Array.isArray(run.draft_offer))
        return fail("RUINS_DRAFT_INVALID", "Phiên chọn thẻ không hợp lệ.");
    const alreadyChosen = (current: any): string|null =>
        current?.run_id === req.run_id && Array.isArray(current.player_picks) && current.player_picks.length > req.pick_index
            ? current.player_picks[req.pick_index] === req.card_id ? JSON.stringify({success:true, server_time_ms:Date.now(), run:current})
                : fail("PICK_CONFLICT", "Ô này đã được chọn thẻ khác.")
            : null;
    const prior = alreadyChosen(run);
    if (prior) return prior;
    if (run.phase !== "preparing" || req.pick_index !== picks.length || picks.length >= run.upgrade_count)
        return fail("PICK_OUT_OF_ORDER", "Hãy tải lại lượt chọn hiện tại.");
    const card = run.draft_catalog.find((entry: any) => entry.id === req.card_id);
    if (!card || !run.draft_offer.includes(card.id) || !towerDraftLegal(card, run.skill_levels))
        return fail("PICK_NOT_OFFERED", "Thẻ không có trong lượt chọn hiện tại.");
    towerDraftApply(card, run.skill_levels);
    picks.push(card.id);
    const completed = picks.length === run.upgrade_count;
    run.draft_offer = completed ? [] : ruinsNextOffer(run);
    if (!completed && !run.draft_offer.length) return fail("RUINS_DRAFT_INVALID", "Không còn thẻ hợp lệ.");
    if (completed) {
        run.phase = "countdown";
        run.combat_started_at_ms = Date.now() + 5000;
    }
    try {
        nk.storageWrite([{...ref, value:run, version:row.version, permissionRead:1, permissionWrite:0}]);
    } catch (_) {
        return alreadyChosen(nk.storageRead([ref])[0]?.value) || fail("RUINS_RETRY", "Chưa lưu được thẻ. Hãy thử lại.");
    }
    logger.info(JSON.stringify({event:"ruins.draft.pick_committed", run_id:run.run_id, pick_index:req.pick_index,
        card_id:card.id, stage_id:run.stage_key, grade_id:run.grade_id, completed}));
    return JSON.stringify({success:true, server_time_ms:Date.now(), run});
}

function towerHeroDraftCatalog(nk: nkruntime.Nakama, heroId: string, heroLevel: number, supports: any[], combatLevel = 20): any[] {
    const skills = nk.sqlQuery("SELECT id,display_name,criteria_unlock,hero_level_unlock,levels FROM game_skills WHERE id IN (SELECT jsonb_array_elements_text(skill_pool) FROM game_heroes WHERE id=$1) ORDER BY id", [heroId]);
    return skills.filter((s: any) => cpArray(s.levels).length > 0 && Number(s.hero_level_unlock || 1) <= heroLevel
        && Number(cpObject(s.criteria_unlock).level || 1) <= combatLevel).map((s: any) => ({
        id:s.id, skill_id:s.id, title:s.display_name, priority:0, max_level:cpArray(s.levels).length,
        required_skill:cpObject(s.criteria_unlock).required_skill || "", icon_id:s.id,
    })).concat(supports);
}

function trialTowerStatus(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    const fail = (code: number, message: string) => JSON.stringify({success:false,code,message});
    if (!ctx.userId) return fail(401, "Authentication required");
    const live = towerReadLiveConfig(nk);
    const config = live.config;
    if (!config || Number(config.schema_version) !== 2 || !config.settings || typeof config.settings.enabled !== "boolean"
        || !Number.isInteger(Number(config.settings.daily_tickets)) || Number(config.settings.daily_tickets) < 0
        || !Number.isInteger(Number(config.settings.ticket_cap)) || Number(config.settings.ticket_cap) < 1
        || !Array.isArray(config.floors) || config.floors.length < 1)
        return fail(503, "Tháp chưa được cấu hình.");
    const floorCount = config.floors.length;
    const dailyTickets = Number(config.settings.daily_tickets);
    const cfgTicketCap = Number(config.settings.ticket_cap);
    const validRewards = (rewards: any) => Array.isArray(rewards) && rewards.every((r: any) =>
        r && typeof r.label === "string" && r.label.trim().length > 0);
    for (let i = 0; i < floorCount; i++) {
        const f = config.floors[i];
        const sm = f && f.stat_multipliers;
        if (!f || Number(f.floor) !== i + 1 || typeof f.hero_id !== "string" || !f.hero_id
            || !sm || !(Number(sm.hp) > 0) || !(Number(sm.atk) > 0) || !(Number(sm.attack_speed) > 0)
            || !(Number(f.cooldown_speed_multiplier) > 0)
            || !validRewards(f.first_rewards) || !validRewards(f.repeat_rewards))
            return fail(503, "Cấu hình tầng không hợp lệ.");
    }
    const now = Date.now();
    const rewardProfileRow=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
    const rewardProfile=rewardProfileRow?rewardProfileRow.value:{level:1};
    // Optional hero/domain/item metadata enrichment (tolerates minimal unit test mocks)
    const heroesById: Record<string, any> = {};
    const itemsById: Record<string, any> = {};
    const domainKitsByHero: Record<string, any> = {};
    try {
        const hRows = nk.sqlQuery("SELECT * FROM game_heroes ORDER BY id", []);
        for (const h of hRows) {
            const p = processHero(Object.assign({}, h));
            heroesById[String(p.id)] = p;
        }
    } catch (_) { /* unit test mocks may not provide game_heroes SQL */ }
    try {
        const itRows = nk.sqlQuery("SELECT id, display_name, icon_id, rarity FROM game_items", []);
        for (const it of itRows) itemsById[String(it.id)] = it;
    } catch (_) { /* optional */ }
    try {
        const hdBundle = typeof hdReadBundle === "function" ? hdReadBundle(nk) : null;
        if (hdBundle && Array.isArray(hdBundle.kits)) {
            for (const k of hdBundle.kits) domainKitsByHero[k.hero_id] = k;
        }
    } catch (_) { /* optional */ }
    const fallbackElements: Record<string, string> = {
        hero_1: "water", hero_2: "fire", hero_3: "earth", hero_4: "wood", hero_5: "metal",
        hero_6: "metal", hero_7: "earth", hero_8: "wood", hero_9: "fire", hero_10: "water",
    };
    const day = Math.floor((now + 7 * 3600000) / 86400000);
    const ref = {collection:"player_trial_tower",key:"main",userId:ctx.userId};
    for (let attempt = 0; attempt < 3; attempt++) {
        const rows = nk.storageRead([ref]);
        const previous = rows.length ? rows[0].value as any : null;
        const ticketCap = previous && previous.admin_test_ticket_cap === 100 ? 100 : cfgTicketCap;
        if (previous && (!Number.isInteger(previous.highest_cleared) || previous.highest_cleared < 0
            || previous.highest_cleared > floorCount || !Number.isInteger(previous.tickets) || previous.tickets < 0
            || previous.tickets > ticketCap || !Number.isSafeInteger(previous.last_ticket_day) || previous.last_ticket_day < 0))
            return fail(503, "Tiến độ tháp không hợp lệ.");
        if (rows.length && !previous) return fail(503, "Tiến độ tháp không hợp lệ.");
        const state = previous ? Object.assign({}, previous) : {highest_cleared:0,tickets:dailyTickets,last_ticket_day:day};
        if (previous && day > previous.last_ticket_day) {
            state.tickets = Math.max(previous.tickets, Math.min(cfgTicketCap, previous.tickets + (day - previous.last_ticket_day) * dailyTickets));
            state.last_ticket_day = day;
        }
        if (!previous || state.last_ticket_day !== previous.last_ticket_day) {
            try {
                const operation=towerBegin(ctx,nk,'tower_daily','tower_day_'+day,{day});
                towerWrite(ctx,nk,operation,[Object.assign({},ref,{value:state,version:rows.length ? rows[0].version : "*",
                    permissionRead:0,permissionWrite:0})],{success:true});
                if(operation){const saved=nk.storageRead([ref])[0];if(!saved)throw Error('INVALID_TOWER_STATE');Object.assign(state,saved.value);}
            } catch (error) {
                if (attempt < 2) continue;
                logger.warn("Trial tower status write could not complete");
                return fail(409, "Tiến độ đang được cập nhật. Hãy thử lại.");
            }
        }
        const combatRules = Object.assign({ damage_multiplier: 0.5 }, towerObj(config.combat_rules));
        const profileLvl = Number(rewardProfile && rewardProfile.level || 1);
        const maxULvl = typeof progressionMaxUserLevel === "function" ? progressionMaxUserLevel(nk) : 99;
        const cachedNextExp = Number.isInteger(profileLvl) && profileLvl >= 1 && profileLvl <= maxULvl
            ? progressionNextUserExp(nk, profileLvl)
            : undefined;
        return JSON.stringify({success:true,snapshot:{
            schema_version: 2,
            floor_count: floorCount,
            release_id: live.releaseId,
            settings: config.settings,
            combat_rules: combatRules,
            floors:config.floors.map((f:any)=>{
                const h = heroesById[String(f.hero_id)];
                const demonElement = h && h.element ? String(h.element) : (fallbackElements[String(f.hero_id)] || "neutral");
                const demonHeroName = h && h.display_name ? String(h.display_name) : String(f.hero_id);
                const demonStartingSkills = h ? cpArray(h.starting_skills).map((s:any)=>typeof s==='string'?s:String(s.skill_id||s.id||'')) : [];
                const demonSkillPool = h ? cpArray(h.skill_pool).map((s:any)=>typeof s==='string'?s:String(s.skill_id||s.id||'')) : [];
                const kit = domainKitsByHero[String(f.hero_id)];
                const sm = towerObj(f.stat_multipliers);
                return Object.assign({}, f, {
                    demon_hero_id: String(f.hero_id),
                    demon_hero_name: demonHeroName,
                    demon_element: demonElement,
                    demon_starting_skills: demonStartingSkills,
                    demon_skill_pool: demonSkillPool,
                    domain_kit_name: kit ? String(kit.display_name) : "",
                    domain_id: kit ? String(kit.domain_id) : "",
                    first_rewards: towerResolveRewards(nk, f.first_rewards, rewardProfile, f.floor, config.reward_rules, itemsById, cachedNextExp),
                    repeat_rewards: towerResolveRewards(nk, f.repeat_rewards, rewardProfile, f.floor, config.reward_rules, itemsById, cachedNextExp),
                    stat_multiplier: towerRound4(Number(sm.hp || 1)),
                    speed_multiplier: towerRound4(Number(sm.attack_speed || 1)),
                });
            }),
            highest_cleared:state.highest_cleared,tickets:state.tickets,daily_tickets:dailyTickets,ticket_cap:ticketCap,
            server_time:Math.floor(now/1000),next_ticket_at:Math.floor(((Math.max(day,state.last_ticket_day)+1)*86400000-7*3600000)/1000)
        }});
    }
    return fail(409, "Hãy thử lại.");
}

function startTrialTower(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    const fail = (code:string,message:string,extra:any={})=>JSON.stringify(Object.assign({success:false,code,message},extra));
    if(!ctx.userId)return fail('AUTH_REQUIRED','Authentication required');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return fail('INVALID_REQUEST','Invalid JSON');}
    if(!req||typeof req!=='object'||Array.isArray(req)||!Number.isInteger(req.floor)||req.floor<1||typeof req.hero_id!=='string'
        ||typeof req.request_id!=='string'||!/^[a-zA-Z0-9_-]{8,128}$/.test(req.request_id))return fail('INVALID_REQUEST','Yêu cầu không hợp lệ.');
    let operation:EconomyProfileCommand|null;
    try{operation=towerBegin(ctx,nk,'tower_start',req.request_id,
        {request_id:req.request_id,floor:req.floor,hero_id:req.hero_id});
        if(operation&&operation.prior!==null){
            return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,logger,nk,payload,operation.prior,"trial_tower"):operation.prior;
        }
    }catch(error){return economyProfileError(error);}
    const status=JSON.parse(trialTowerStatus(ctx,logger,nk,'{}'));
    if(!status.success)return JSON.stringify(status);
    const live = towerReadLiveConfig(nk);
    const config = live.config;
    if(!config || !Array.isArray(config.floors))return fail('CONFIG_INVALID','Chưa cấu hình Tâm Ma Tháp.');
    if(config.settings && config.settings.enabled === false)return fail('TOWER_DISABLED','Tâm Ma Tháp đang tạm đóng.');
    if(req.floor > config.floors.length)return fail('INVALID_REQUEST','Tầng không hợp lệ.');
    if(req.floor>status.snapshot.highest_cleared+1)return fail('FLOOR_LOCKED','Chưa mở tầng này.');
    const floorDef = towerResolveFloor(config, req.floor);
    if(!floorDef)return fail('CONFIG_INVALID','Không tìm thấy cấu hình tầng.');
    const rules=config.combat_rules,arena=config.arena;
    if(!arena||!Array.isArray(arena.world_size)||arena.world_size.length!==2
        ||arena.world_size.some((v:any)=>!Number.isFinite(v)||v>10000)
        ||arena.world_size[0]<720||arena.world_size[1]<1280||!Number.isFinite(arena.edge_margin)
        ||arena.edge_margin<=0||arena.edge_margin>=Math.min(...arena.world_size)/4
        ||!Number.isFinite(arena.spawn_gap)||arena.spawn_gap<=0||arena.spawn_gap>=arena.world_size[1]-2*arena.edge_margin)
        return fail('CONFIG_INVALID','Chưa cấu hình đấu trường tháp.');
    if(!rules||(rules.frenzy_after_sec!==undefined&&(!Number.isFinite(rules.frenzy_after_sec)||rules.frenzy_after_sec<0))
        ||(rules.frenzy_atk_per_sec!==undefined&&!(rules.frenzy_atk_per_sec>=0))
        ||(rules.frenzy_resist_per_sec!==undefined&&!(rules.frenzy_resist_per_sec>=0))
        ||(rules.frenzy_resist_cap!==undefined&&!(rules.frenzy_resist_cap>=0&&rules.frenzy_resist_cap<=100))
        ||(rules.frenzy_control_resist_per_sec!==undefined&&!(rules.frenzy_control_resist_per_sec>=0))
        ||(!Number.isFinite(Number(rules.damage_multiplier))||Number(rules.damage_multiplier)<=0||Number(rules.damage_multiplier)>1))
        return fail('CONFIG_INVALID','Chưa cấu hình trận tháp.');
    const refs=[{collection:'player_profiles',key:'main',userId:ctx.userId},
        {collection:'player_heroes',key:'states',userId:ctx.userId},{collection:'player_stage_runs',key:'active',userId:ctx.userId},
        {collection:'player_inventory',key:'items',userId:ctx.userId},{collection:'player_trial_tower',key:'main',userId:ctx.userId},
        {collection:'player_combat_items',key:'active',userId:ctx.userId}];
    const rows=nk.storageRead(refs),p=rows.find(r=>r.collection==='player_profiles'),h=rows.find(r=>r.collection==='player_heroes'),
        old=rows.find(r=>r.collection==='player_stage_runs'),inv=rows.find(r=>r.collection==='player_inventory');
    if(!p||!h)return fail('PROFILE_INCOMPLETE','Chưa tải đủ nhân vật.');
    const pendingPouch=rows.find(r=>r.collection==='player_combat_items');
    if(pendingPouch?.value&&pendingPouch.value.closed!==true)
        return fail('POUCH_RECOVERY_REQUIRED','Vui lòng đối soát túi vật phẩm trận trước đó.');
    const profile=cpObject(p.value),previous=old?cpObject(old.value):{};
    if(previous.request_id===req.request_id&&previous.stage_id==='stage_trial_tower') {
        if(previous.hero_id!==req.hero_id||previous.floor!==req.floor)return fail('REQUEST_CONFLICT','Yêu cầu đã dùng.');
        if(previous.status==='active'&&previous.expires_at_ms>Date.now()){
            const out=JSON.stringify({success:true,run:previous});
            return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,logger,nk,payload,out,"trial_tower"):out;
        }
        return fail('REQUEST_COMPLETED','Lượt thử này đã kết thúc.');
    }
    if(previous.status==='active'&&previous.expires_at_ms>Date.now())return fail(previous.stage_id==='stage_trial_tower'?'TOWER_RUN_ACTIVE':'COMBAT_ACTIVE',
        'Bạn đang có trận chưa kết thúc.',previous.stage_id==='stage_trial_tower'?{run_id:previous.run_id}:{});
    if((profile.breakthrough||{}).in_tribulation||sweepCombatError(profile))return fail('COMBAT_ACTIVE','Hãy kết thúc hoạt động hiện tại.');
    const towerRow=rows.find(r=>r.collection==='player_trial_tower');
    if(!towerRow||Number(towerRow.value.tickets||0)<1)return fail('NO_TOWER_ENTRIES','Không còn lượt vào tháp.');
    const catalog=readCombatPowerCatalog(nk),hero=catalog.heroes.find((v:any)=>v.id===req.hero_id),
        state=cpArray(h.value.heroes).find((v:any)=>v.hero_id===req.hero_id);
    if(!hero||!state||state.owned!==true)return fail('HERO_NOT_OWNED','Bạn chưa sở hữu nhân vật này.');
    const maxHeroLvl = progressionMaxHeroLevel(nk);
    const level=Math.max(1,Math.min(maxHeroLvl,Number(state.level)||1));
    const storedAttributes=cpObject(state.current_attribute);
    const playerBaseAttributes=Object.assign({},hero.balance_x === undefined && Object.keys(storedAttributes).length?storedAttributes:progressionHeroAttributes(nk,req.hero_id,level));
    const heroElementProfile={affinities:Object.assign({},cpObject(profile.element_affinities)),levels:Object.assign({},cpObject(profile.elements))};
    const zeroRoots:any={};
    for(const key of Object.keys(heroElementProfile.affinities).concat(Object.keys(heroElementProfile.levels)))zeroRoots[key]=0;
    const demonElementProfile={affinities:Object.assign({},heroElementProfile.affinities),levels:zeroRoots};
    const attrsBase=cpApplyEquipment(playerBaseAttributes,cpEquipped(cpArray(inv&&inv.value.items),catalog.items),
        catalog.progression.combat_power,catalog.progression.element_combat);
    const meridianSnap=typeof mrdBattleSnapshot==='function'?mrdBattleSnapshot(nk,ctx.userId,profile):{};
    const domainSnap=typeof hdBattleSnapshot==='function'?hdBattleSnapshot(nk,ctx.userId,profile,req.hero_id,level):{};
    const attrsMrd=typeof mrdApplyStatsToAttributes==='function'&&Object.keys(cpObject(meridianSnap.stats)).length
        ?mrdApplyStatsToAttributes(attrsBase,cpObject(meridianSnap.stats),catalog.progression.element_combat,catalog.progression.combat_power)
        :attrsBase;
    const attrs=typeof hdApplyStatsToAttributes==='function'&&Object.keys(cpObject(domainSnap.self_stats)).length
        ?hdApplyStatsToAttributes(attrsMrd,cpObject(domainSnap.self_stats),catalog.progression.element_combat,catalog.progression.combat_power)
        :attrsMrd;
    let playerTlCfg: any = null;
    try { playerTlCfg = thanLuanConfig(nk); } catch (_) { playerTlCfg = null; }
    const playerTlSnap = playerTlCfg ? thanLuanBattleSnapshot(profile, playerTlCfg) : {};
    Object.assign(attrs, playerTlCfg ? thanLuanStats(profile, playerTlCfg) : {});
    if(!(attrs.hp>0)||!(attrs.atk>0)||Object.keys(attrs).some(k=>!Number.isFinite(attrs[k])))return fail('CONFIG_INVALID','Chỉ số nhân vật không hợp lệ.');
    const prep=config.preparation;
    const combatLevel = Number(prep && prep.combat_level);
    const upgradeCount = Number(prep && prep.upgrade_count);
    const countdownSec = Number(prep && prep.countdown_sec);
    if(!prep||!Number.isInteger(combatLevel)||combatLevel<1||!Number.isInteger(upgradeCount)||upgradeCount<1||!Number.isFinite(countdownSec)||countdownSec<0||!Array.isArray(prep.supports)||prep.supports.length<5||prep.supports.some((c:any)=>!towerSupportValid(c)))
        return fail('CONFIG_INVALID','Chưa cấu hình chuẩn bị tháp.');
    const draftCatalog=towerHeroDraftCatalog(nk,req.hero_id,level,prep.supports,combatLevel);
    const skills:any={};
    const starting=cpArray(hero.starting_skills).map((s:any)=>typeof s==='string'?s:s.skill_id||s.id).find((id:any)=>draftCatalog.some(c=>c.skill_id===id));
    if(starting)skills[starting]=1;
    if(!Object.keys(skills).length)return fail('CONFIG_INVALID','Chưa cấu hình kỹ năng.');

    // C181 V2: Resolve demon directly from floor.hero_id
    const demonHero=catalog.heroes.find((v:any)=>v.id===floorDef.hero_id);
    if(!demonHero)return fail('CONFIG_INVALID','Không tìm thấy hero Tâm Ma của tầng.');
    const demonElement=String(demonHero.element||'neutral');
    const originalAffinity=demonElementProfile.affinities[hero.element]||0;
    demonElementProfile.affinities[hero.element]=demonElementProfile.affinities[demonElement]||0;
    demonElementProfile.affinities[demonElement]=originalAffinity;

    let demonHeroLevelRes: { mode: string; requested_level: number | null; resolved_level: number };
    let demonTlRes: { mode: string; requested_level: number | null; resolved_level: number; stats: Record<string, number>; snapshot: Record<string, any> };
    let demonDomainRes: { mode: string; requested_level: number | null; resolved_level: number; self_stats: Record<string, number>; snapshot: Record<string, any> };
    let demonAttrBuild: { hero_base_at_level: Record<string, number>; after_multipliers: Record<string, number>; after_than_luan: Record<string, number>; final_attributes: Record<string, number> };
    try {
        demonHeroLevelRes = towerResolveHeroLevel(nk, floorDef, level, maxHeroLvl);
        demonTlRes = towerResolveThanLuan(nk, floorDef, profile, playerTlCfg);
        demonDomainRes = towerResolveDomain(nk, floorDef, demonHero.id, req.hero_id, level, profile, demonElementProfile.affinities);
        demonAttrBuild = towerBuildDemonAttributes(nk, floorDef, demonHero, demonHeroLevelRes.resolved_level, demonTlRes, demonDomainRes, catalog, maxHeroLvl);
    } catch (resolveErr) {
        return JSON.stringify({success:false,code:'CONFIG_INVALID',error_code:'TOWER_CONFIG_INVALID',message:'Không thể khởi tạo chỉ số Tâm Ma: ' + String(resolveErr)});
    }

    const demonDraftCatalog=towerHeroDraftCatalog(nk,demonHero.id,demonHeroLevelRes.resolved_level,prep.supports,combatLevel);
    const demonSkills:any={};
    const demonStarting=cpArray(demonHero.starting_skills).map((s:any)=>typeof s==='string'?s:s.skill_id||s.id).find((id:any)=>demonDraftCatalog.some((c:any)=>c.skill_id===id));
    if(!demonStarting)return fail('CONFIG_INVALID','Tâm Ma thiếu kỹ năng khởi đầu hợp lệ.');
    demonSkills[demonStarting]=1;

    const issued=talismanCreateStageRun(nk,ctx.userId,'stage_trial_tower','floor_'+req.floor,req.hero_id);
    const demonDomainAmpPct = Number(demonDomainRes.snapshot.effective_domain_amp_pct || 0);
    const demonBaseDomainAmpPct = Number(demonDomainRes.snapshot.domain_amp_pct || 0);
    const frozenRules = Object.assign({damage_multiplier:0.5}, rules);
    const sm = towerObj(floorDef.stat_multipliers);
    const run:any=Object.assign(issued.run,{
        schema_version: 2,
        release_id: live.releaseId,
        tower_release_id: live.releaseId,
        charge_entry_on_win:true,request_id:req.request_id,floor:req.floor,hero_id:req.hero_id,skill_levels:skills,
        server_exp_multiplier_bps:progressionServerExpBps(nk),
        attributes:towerRoundAttributes4(attrs),
        than_luan:Object.assign({},profile.than_luan),
        than_luan_snapshot:playerTlSnap,
        meridian_snapshot:meridianSnap,
        domain_snapshot:domainSnap,
        demon_hero_id:demonHero.id,
        demon_hero_name:String(demonHero.display_name||demonHero.id),
        demon_hero_level:demonHeroLevelRes.resolved_level,
        demon_than_luan_level:demonTlRes.resolved_level,
        demon_domain_level:demonDomainRes.resolved_level,
        demon_than_luan_snapshot:demonTlRes.snapshot,
        demon_domain_snapshot:demonDomainRes.snapshot,
        demon_domain_amp_pct:demonDomainAmpPct,
        demon_base_domain_amp_pct:demonBaseDomainAmpPct,
        demon_attributes:demonAttrBuild.final_attributes,
        demon_attributes_precomputed:true,
        stat_multipliers:sm,
        cooldown_speed_multiplier:Number(floorDef.cooldown_speed_multiplier||1),
        stat_multiplier:towerRound4(Number(sm.hp||1)),
        speed_multiplier:towerRound4(Number(sm.attack_speed||1)),
        combat_rules:frozenRules,
        reward_rules:Object.assign({},towerObj(config.reward_rules)),
        frozen_first_rewards:JSON.parse(JSON.stringify(floorDef.first_rewards||[])),
        frozen_repeat_rewards:JSON.parse(JSON.stringify(floorDef.repeat_rewards||[])),
        ...(hero.balance_x !== undefined ? { hero_growth_input: {
            balance_x:cpArray(hero.balance_x), level_up_stats:cpObject(hero.level_up_stats),
            ...(Number(hero.formula_version) === 2 ? { formula_version: 2, balance_stats: cpObject(hero.balance_stats), combat_rates: cpObject(hero.combat_rates) } : {}),
        } } : {}),
        ...(demonHero.balance_x !== undefined ? { demon_hero_growth_input: {
            balance_x:cpArray(demonHero.balance_x), level_up_stats:cpObject(demonHero.level_up_stats),
            ...(Number(demonHero.formula_version) === 2 ? { formula_version: 2, balance_stats: cpObject(demonHero.balance_stats), combat_rates: cpObject(demonHero.combat_rates) } : {}),
        } } : {}),
        hero_element_profile:heroElementProfile,demon_element_profile:demonElementProfile,
        demon_element:demonElement,demon_skill_levels:demonSkills,demon_draft_catalog:demonDraftCatalog,
        phase:'preparing',combat_level:combatLevel,upgrade_count:upgradeCount,countdown_sec:countdownSec,
        draft_catalog:draftCatalog,skill_unlock_version:5,card_category_weights:cardOfferWeights(catalog.progression),arena
    });
    profile.activity={type:'combat',activity_id:run.run_id};
    try{
        const out=towerWrite(ctx,nk,operation,[{...refs[0],value:profile,version:p.version,permissionRead:0,permissionWrite:0},
            {...refs[4],value:towerRow.value,version:towerRow.version,permissionRead:0,permissionWrite:0},
            {...refs[2],value:run,version:issued.version,permissionRead:0,permissionWrite:0}],{success:true,run});
        return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,logger,nk,payload,out,"trial_tower"):out;
    }
    catch(_e){return fail('CONFLICT','Có thao tác khác. Hãy thử lại.');}
    return JSON.stringify({success:true,run});
}

function towerSupportValid(c:any):boolean {
    if(!c||typeof c.id!=='string'||!c.id||!c.effect||!Number.isFinite(c.effect.value)||c.effect.value<=0||!Number.isFinite(c.priority))return false;
    const e=c.effect;
    if(e.type==='tactical_stat') {
        const stats:any={deep_wound:'deep_wound_reduction',effect_accuracy:'effect_accuracy',effect_resistance:'harmful_effect_resistance',control_tenacity:'control_duration_reduction',healing_power:'healing_received_bonus'};
        if(!stats[c.support_family]||stats[c.support_family]!==e.stat||!['common','rare','legendary'].includes(c.tier)||e.value>1)return false;
        return c.support_family!=='deep_wound'||(Number.isFinite(e.duration)&&e.duration>0&&Number.isFinite(e.chance)&&e.chance>0&&e.chance<=1);
    }
    return e.type==='cooldown_reduction'?e.value<=1:e.type==='stat_percent'&&['atk','def','hp','attack_speed'].includes(e.stat);
}

function towerDraftLegal(c:any,levels:any):boolean {
    if(c.effect&&c.effect.type==='tactical_stat')return Number(c.effect.value)>Number(levels['support:'+c.effect.stat]||0);
    return !c.skill_id || ((levels[c.skill_id]||0)<c.max_level&&(!c.required_skill||levels[c.required_skill]>0));
}

function towerDraftApply(c:any,levels:any):void {
    if(c.skill_id)levels[c.skill_id]=(levels[c.skill_id]||0)+1;
    else if(c.effect&&c.effect.type==='tactical_stat')levels['support:'+c.effect.stat]=c.effect.value;
}

function prepareTrialTower(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    const fail=(code:string,message:string)=>JSON.stringify({success:false,code,message});
    if(!ctx.userId)return fail('AUTH_REQUIRED','Authentication required');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return fail('INVALID_REQUEST','Invalid JSON');}
    if(!req||typeof req.run_id!=='string'||!Array.isArray(req.picks)||req.picks.some((p:any)=>typeof p!=='string'))
        return fail('INVALID_BUILD','Yêu cầu nâng cấp không hợp lệ.');
    let operation:EconomyProfileCommand|null;
    try{operation=towerBegin(ctx,nk,'tower_prepare','tower_prepare_'+req.run_id,{run_id:req.run_id,picks:req.picks});
        if(operation&&operation.prior!==null){
            return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,_logger,nk,payload,operation.prior,"trial_tower"):operation.prior;
        }
    }catch(error){return economyProfileError(error);}
    const ref={collection:'player_stage_runs',key:'active',userId:ctx.userId},rows=nk.storageRead([ref]);
    const row=rows[0],run=row&&cpObject(row.value);
    if(!run||run.run_id!==req.run_id||run.stage_id!=='stage_trial_tower'||run.status!=='active')return fail('RUN_MISMATCH','Trận không hợp lệ.');
    const requiredPicks = Number.isInteger(Number(run.upgrade_count)) && Number(run.upgrade_count) >= 1 ? Number(run.upgrade_count) : 19;
    const countdownMs = Math.max(0, Math.round((Number.isFinite(Number(run.countdown_sec)) ? Number(run.countdown_sec) : 5) * 1000));
    if(req.picks.length!==requiredPicks)
        return JSON.stringify({success:false,code:'INVALID_BUILD',error_code:'TOWER_PICKS_REQUIRED',error_params:{count:requiredPicks},message:`Cần chọn đủ ${requiredPicks} nâng cấp.`});
    if(Date.now()>run.expires_at_ms)return fail('RUN_EXPIRED','Trận đã hết hạn.');
    if(run.skill_unlock_version!==5||!run.demon_draft_catalog||!run.demon_skill_levels)return fail('RUN_RULES_CHANGED','Luật kỹ năng đã thay đổi. Hãy về tháp để tạo trận mới.');
    const slimPrepare = req.response_version === 2;
    const buildPrepareResponse = (r: any) => slimPrepare
        ? { success: true, response_version: 2, run_patch: { run_id: r.run_id, phase: r.phase, player_picks: r.player_picks, demon_picks: r.demon_picks, combat_started_at_ms: r.combat_started_at_ms } }
        : { success: true, run: r };
    if(run.phase==='countdown'){
        if(run.player_picks&&JSON.stringify(run.player_picks)===JSON.stringify(req.picks)){
            const out=JSON.stringify(buildPrepareResponse(run));
            return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,_logger,nk,payload,out,"trial_tower"):out;
        }
        return JSON.stringify({success:false,code:'BUILD_LOCKED',message:'Build đã xác nhận.'});
    }
    if(run.phase!=='preparing'||!Array.isArray(run.draft_catalog))return fail('RUN_MISMATCH','Hãy vào lại tháp.');
    const levels=Object.assign({},run.skill_levels);
    for(const id of req.picks){const c=run.draft_catalog.find((v:any)=>v.id===id);
        if(!c||!towerDraftLegal(c,levels))return fail('INVALID_BUILD','Nâng cấp không hợp lệ.');
        towerDraftApply(c,levels);
    }
    const aiLevels=Object.assign({},run.demon_skill_levels),aiPicks:string[]=[];
    for(let i=0;i<requiredPicks;i++){
        const pool=run.demon_draft_catalog.filter((c:any)=>towerDraftLegal(c,aiLevels));
        const offer=rollWeightedCardOffer(pool, cardOfferWeights(run), Math.random);
        if(!offer.length)return fail('CONFIG_INVALID','Không đủ nâng cấp cho Tâm Ma.');
        const priority=Math.min(...offer.map(c=>c.priority)),best=offer.filter(c=>c.priority===priority),chosen=best[Math.floor(Math.random()*best.length)];
        aiPicks.push(chosen.id);towerDraftApply(chosen,aiLevels);
    }
    run.player_picks=req.picks;run.demon_picks=aiPicks;run.phase='countdown';run.combat_started_at_ms=Date.now()+countdownMs;
    const prepareResp=buildPrepareResponse(run);
    try{
        const out=towerWrite(ctx,nk,operation,[{...ref,value:run,version:row.version,permissionRead:0,permissionWrite:0}],prepareResp);
        return typeof attachCombatStartBundle==="function"?attachCombatStartBundle(ctx,_logger,nk,payload,out,"trial_tower"):out;
    }
    catch(_e){return fail('CONFLICT','Chưa xác nhận được build. Hãy thử lại.');}
    return JSON.stringify(prepareResp);
}

function finishTrialTower(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string,refreshDaily=true):string {
    const fail=(code:string,message:string)=>JSON.stringify({success:false,code,message});
    if(!ctx.userId)return fail('AUTH_REQUIRED','Authentication required');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return fail('INVALID_REQUEST','Invalid JSON');}
    if(!req||typeof req.run_id!=='string'||['win','loss','abandon'].indexOf(req.result)<0)return fail('INVALID_REQUEST','Kết quả không hợp lệ.');
    let operation:EconomyProfileCommand|null;
    try{operation=towerBegin(ctx,nk,'tower_finish','tower_finish_'+req.run_id,
        {run_id:req.run_id,result:req.result,player_hp:req.player_hp??null,demon_hp:req.demon_hp??null});
        if(operation&&operation.prior!==null)return operation.prior;
    }catch(error){return economyProfileError(error);}
    const refs=[{collection:'player_stage_runs',key:'active',userId:ctx.userId},
        {collection:'player_trial_tower',key:'main',userId:ctx.userId},{collection:'player_profiles',key:'main',userId:ctx.userId}];
    const rows=nk.storageRead(refs),r=rows.find(v=>v.collection==='player_stage_runs'),t=rows.find(v=>v.collection==='player_trial_tower'),p=rows.find(v=>v.collection==='player_profiles');
    if(!r||!t||!p)return fail('RUN_MISSING','Không tìm thấy trận.');
    const run=cpObject(r.value),tower=cpObject(t.value),profile=cpObject(p.value);
    if(run.run_id!==req.run_id||run.stage_id!=='stage_trial_tower')return fail('RUN_MISMATCH','Trận không hợp lệ.');
    if(run.status==='settled')return run.result===req.result?JSON.stringify({success:true,duplicate:true,result:run.result,highest_cleared:tower.highest_cleared,tickets:tower.tickets,rewards:run.tower_rewards||[],rewards_granted:run.tower_rewards!==undefined}):fail('RESULT_CONFLICT','Trận đã kết thúc.');
    if(run.status!=='active')return fail('RUN_CLOSED','Trận đã kết thúc.');
    if(!combatSettlementItemsReady(nk,ctx.userId,run,req.result==='abandon'))return fail('ITEM_RESULT_REJECTED','Cần đối soát túi vật phẩm trước khi kết toán.');
    if(req.result!=='abandon') {
        if(run.phase!=='countdown'||!Number.isFinite(run.combat_started_at_ms)||Date.now()<run.combat_started_at_ms)return fail('NOT_STARTED','Trận chưa bắt đầu.');
        if(Date.now()>run.expires_at_ms)return fail('RUN_EXPIRED','Trận đã hết hạn.');
        const elapsedMs = Date.now() - run.combat_started_at_ms;
        const timedOut = elapsedMs >= 298000;
        const validWin = req.player_hp > 0 && (req.demon_hp === 0 || (timedOut && req.player_hp > req.demon_hp));
        const validLoss = req.player_hp === 0 || (timedOut && req.player_hp <= req.demon_hp);
        if(!Number.isFinite(req.player_hp)||!Number.isFinite(req.demon_hp)||req.player_hp<0||req.demon_hp<0
            ||(req.result==='win'?!validWin:!validLoss))return fail('INVALID_RESULT','Sinh lực kết thúc không hợp lệ.');
        if(req.result==='win'&&Date.now()-run.combat_started_at_ms<run.min_win_duration_ms)return fail('TOO_EARLY','Chưa thể xác nhận kết quả. Hãy thử lại.');
    }
    const chargeEntry=req.result==='win'&&run.charge_entry_on_win===true;
    if(chargeEntry&&refreshDaily&&Math.floor((Date.now()+7*3600000)/86400000)>tower.last_ticket_day){
        const status=JSON.parse(trialTowerStatus(ctx,logger,nk,'{}'));
        if(!status.success)return JSON.stringify(status);
        return finishTrialTower(ctx,logger,nk,payload,false);
    }
    if(chargeEntry&&(!Number.isSafeInteger(tower.tickets)||tower.tickets<1))
        return fail('NO_TOWER_ENTRIES','Không còn lượt vào tháp.');
    if(!Number.isInteger(tower.highest_cleared)||run.floor>tower.highest_cleared+1)return fail('PROGRESS_CONFLICT','Tiến độ không hợp lệ.');
    const rewardWrites:any[]=[],rewardState:any={};
    if(req.result==='win'){
        const rewardRows=nk.storageRead([{collection:'player_inventory',key:'items',userId:ctx.userId},{collection:'player_heroes',key:'states',userId:ctx.userId}]);
        const inv=rewardRows.find(r=>r.collection==='player_inventory'),heroRow=rewardRows.find(r=>r.collection==='player_heroes');
        if(!inv||!heroRow)return fail('PROFILE_INCOMPLETE','Thiếu dữ liệu phần thưởng.');
        const inventory=cpObject(inv.value),heroes=cpObject(heroRow.value),hero=cpArray(heroes.heroes).find((h:any)=>h.hero_id===run.hero_id&&h.owned===true);
        if(!hero)return fail('HERO_NOT_OWNED','Không tìm thấy tướng.');
        const isFirstClear = run.floor > tower.highest_cleared;
        let rawRewards: any[] | null = isFirstClear
            ? (Array.isArray(run.frozen_first_rewards) ? run.frozen_first_rewards : null)
            : (Array.isArray(run.frozen_repeat_rewards) ? run.frozen_repeat_rewards : null);
        let rewardRules: any = run.reward_rules || null;
        if (!rawRewards) {
            const frozenCfg = (run.tower_release_id ? towerReadReleaseConfig(nk, String(run.tower_release_id)) : null) || towerReadLiveConfig(nk).config;
            const floorDefinition = frozenCfg ? towerResolveFloor(frozenCfg, run.floor) : null;
            if (!floorDefinition) return fail('REWARD_CONFIG_INVALID', 'Cấu hình thưởng không hợp lệ.');
            rawRewards = isFirstClear ? floorDefinition.first_rewards : floorDefinition.repeat_rewards;
            rewardRules = rewardRules || frozenCfg.reward_rules;
        }
        let rewards:any[];
        try{rewards=towerResolveRewards(nk,rawRewards,profile,run.floor,rewardRules);}
        catch(_e){return fail('REWARD_CONFIG_INVALID','Cấu hình thưởng không hợp lệ.');}
        let exp=0;inventory.items=cpArray(inventory.items);profile.resources=cpObject(profile.resources);
        for(const reward of rewards){
            if(reward.kind==='exp'){reward.amount=progressionServerExp(nk,Math.floor(reward.amount*progressionGameplayBoostMultiplier(profile,'exp')),
              run.server_exp_multiplier_bps===undefined?undefined:Number(run.server_exp_multiplier_bps));exp+=reward.amount;}
            else if(reward.kind==='item'){if(!serverGrantInventoryItem(nk,inventory.items,reward.item_id,reward.amount))return fail('REWARD_ITEM_INVALID','Vật phẩm thưởng không hợp lệ.');}
            else{if(reward.kind==='gold')reward.amount=Math.floor(reward.amount*progressionGameplayBoostMultiplier(profile,'gold'));const balance=Number(profile.resources[reward.kind]||0)+reward.amount;if(!Number.isSafeInteger(balance))return fail('RESOURCE_OVERFLOW','Số dư vượt giới hạn.');profile.resources[reward.kind]=balance;}
        }
        progressionApplyUser(nk,profile,exp);progressionReconcileLevelUnlocks(nk,profile);
        let level=Number(hero.level||1),xp=Number(hero.exp||0)+exp,next=progressionNextHeroExp(nk,level);
        while(level<Math.min(progressionMaxHeroLevel(nk),profile.level)&&next>0&&xp>=next){xp-=next;level++;next=progressionNextHeroExp(nk,level);}
        hero.level=level;hero.exp=level>=progressionMaxHeroLevel(nk)?0:Math.min(xp,next);hero.next_level_exp=level>=progressionMaxHeroLevel(nk)?0:next;hero.current_attribute=progressionHeroAttributes(nk,run.hero_id,level);
        run.tower_rewards=rewards;
        rewardState.inventory=inventory;rewardState.heroes=heroes.heroes;
        rewardWrites.push({collection:'player_inventory',key:'items',userId:ctx.userId,value:inventory,version:inv.version,permissionRead:1,permissionWrite:0},{collection:'player_heroes',key:'states',userId:ctx.userId,value:heroes,version:heroRow.version,permissionRead:1,permissionWrite:0});
        if(chargeEntry)tower.tickets--;
        tower.highest_cleared=Math.max(tower.highest_cleared,run.floor);
    }
    run.status='settled';run.result=req.result;run.settled_at_ms=Date.now();
    if((profile.activity||{}).activity_id===run.run_id)delete profile.activity;
    const slimSettlement = req.settlement_response_version === 2;
    const response = slimSettlement
        ? { success: true, settlement_response_version: 2, result: req.result, highest_cleared: tower.highest_cleared, tickets: tower.tickets, rewards: run.tower_rewards || [], rewards_granted: run.tower_rewards !== undefined }
        : Object.assign({success:true,result:req.result,highest_cleared:tower.highest_cleared,tickets:tower.tickets,rewards:run.tower_rewards||[],rewards_granted:run.tower_rewards!==undefined,profile},rewardState);
    try{return towerWrite(ctx,nk,operation,[{...refs[0],value:run,version:r.version,permissionRead:0,permissionWrite:0},
        {...refs[1],value:tower,version:t.version,permissionRead:0,permissionWrite:0},
        {...refs[2],value:profile,version:p.version,permissionRead:0,permissionWrite:0}].concat(rewardWrites),response);}
    catch(_e){return fail('CONFLICT','Chưa lưu được kết quả. Hãy thử lại.');}
    return JSON.stringify(response);
}

const PROGRESSION_VERSION = 2;

const CULTIVATION_MAX_ATTEMPTS = 3;
const CULTIVATION_ELEMENTS = ["metal", "wood", "water", "fire", "earth"];
const CULTIVATION_TIERS: any[] = [
    { id: "thai_co", weight: 1, score_min: 90, score_max: 100, main_min: 0.8, main_max: 0.95, base_waves: 7 },
    { id: "cuc_pham", weight: 5, score_min: 80, score_max: 90, main_min: 0.6, main_max: 0.8, base_waves: 6 },
    { id: "thien_linh_can", weight: 10, score_min: 70, score_max: 80, main_min: 0.5, main_max: 0.7, base_waves: 5 },
    { id: "thuong_pham", weight: 15, score_min: 60, score_max: 70, main_min: 0.4, main_max: 0.6, base_waves: 4 },
    { id: "trung_pham", weight: 20, score_min: 50, score_max: 60, main_min: 0.3, main_max: 0.5, base_waves: 3 },
    { id: "ha_pham", weight: 49, score_min: 10, score_max: 50, main_min: 0.2, main_max: 0.4, base_waves: 2 },
];

function cultivationConfig(): any {
    return {
        max_attempts: CULTIVATION_MAX_ATTEMPTS, penalty_exp_percent: 0.3,
        element_cap: 400, reward_base: 5, reward_main_bonus: 2.5,
        reward_secondary_variance: 0.5, reward_main_variance: 1.0, reward_multiplier_min: 0.8,
        reward_multiplier_max: 1.2, performance_weight: 0.2,
        failure_penalty: 0.05, luck_min: -0.1, luck_max: 0.1,
        elements: CULTIVATION_ELEMENTS, tiers: CULTIVATION_TIERS,
        wave_delta: [
            { delta: 0, weight: 70 }, { delta: -1, weight: 15 },
            { delta: 1, weight: 10 }, { delta: 2, weight: 5 },
        ],
    };
}

function cultivationRound1(value: number): number { return Math.round(value * 10) / 10; }

// Independent permanent sources: reroll may replace innate/growth, never earned bonuses.
function cultivationEnsureSources(profile: any): void {
    if (profile.element_sources && profile.element_sources.version === 1) return;
    const current = profile.element_affinities || {};
    const tribulation: any = {}, fruit: any = {}, base: any = {}, growth: any = {};
    const history = (profile.breakthrough || {}).history || [];
    const unclassifiedHistory = history.some((row: any) => !row.gains && !(row.reward || {}).gains);
    CULTIVATION_ELEMENTS.forEach(id => {
        tribulation[id] = cultivationRound1(history.reduce((sum: number, row: any) => sum + Math.max(0, Number((row.gains || (row.reward || {}).gains || {})[id] || 0)), 0));
        tribulation[id] = Math.min(Math.max(0, Number(current[id] || 0)), tribulation[id]);
    });
    const remaining = CULTIVATION_ELEMENTS.reduce((sum, id) => sum + Math.max(0, Number(current[id] || 0) - tribulation[id]), 0);
    // Old histories stored wave counts only. Their rewards cannot be recovered:
    // conservatively retain all unclassified points rather than erase an earned bonus.
    const ratio = unclassifiedHistory ? 0 : (remaining > 0 ? Math.min(1, Math.max(0, Number(profile.talent_score || remaining)) / remaining) : 1);
    CULTIVATION_ELEMENTS.forEach(id => {
        const value = Math.max(0, Number(current[id] || 0) - tribulation[id]);
        base[id] = cultivationRound1(value * ratio);
        fruit[id] = cultivationRound1(value - base[id]); // Preserve unclassified legacy permanent gains.
        growth[id] = 0;
    });
    profile.element_sources = {version: 1, base, growth_per_level: growth, growth_levels: Number(profile.level || 1), tribulation, fruit};
}

function cultivationRebuildSources(profile: any): void {
    const sources = profile.element_sources;
    const totals: any = {};
    CULTIVATION_ELEMENTS.forEach(id => {
        totals[id] = cultivationRound1(Math.max(0, Number(sources.base[id] || 0)
            + Number(sources.growth_per_level[id] || 0) * Number(sources.growth_levels || 0)
            + Number(sources.tribulation[id] || 0) + Number(sources.fruit[id] || 0)));
    });
    profile.element_affinities = totals;
}

function cultivationApplyReroll(profile: any, rolled: any, config: any): void {
    cultivationEnsureSources(profile);
    const sources = profile.element_sources;
    sources.base = rolled.element_affinities;
    sources.growth_levels = Number(profile.level || 1);
    CULTIVATION_ELEMENTS.forEach(id => {
        sources.growth_per_level[id] = Number(id === rolled.main_element ? config.main_growth : config.secondary_growth);
    });
    profile.talent_tier = rolled.talent_tier;
    profile.talent_score = rolled.talent_score;
    profile.main_element = rolled.main_element;
    cultivationRebuildSources(profile);
}
function isBreakthroughMilestone(nk:nkruntime.Nakama, level: number): boolean { return level < progressionMaxUserLevel(nk) && level % 10 === 9; }

function cultivationSplit(mainElement: string, mainPct: number): any {
    const result: any = {}; result[mainElement] = mainPct;
    let open = CULTIVATION_ELEMENTS.filter((id: string) => id !== mainElement);
    const cap = Math.min(0.25, mainPct);
    let remaining = 1 - mainPct;
    while (remaining > 0.00001 && open.length > 0) {
        const weights: any = {}; let totalWeight = 0;
        open.forEach((id: string) => { weights[id] = 0.01 + Math.random() * 0.99; totalWeight += weights[id]; });
        let distributed = 0; const nextOpen: string[] = [];
        open.forEach((id: string) => {
            const available = cap - Number(result[id] || 0);
            const applied = Math.min(available, remaining * weights[id] / totalWeight);
            result[id] = Number(result[id] || 0) + applied;
            distributed += applied;
            if (available - applied > 0.00001) nextOpen.push(id);
        });
        remaining -= distributed; open = nextOpen;
    }
    return result;
}

function cultivationRollProfile(): any {
    const roll = Math.floor(Math.random() * 100) + 1;
    let cursor = 0; let tier = CULTIVATION_TIERS[CULTIVATION_TIERS.length - 1];
    for (let i = 0; i < CULTIVATION_TIERS.length; i++) {
        cursor += CULTIVATION_TIERS[i].weight;
        if (roll <= cursor) { tier = CULTIVATION_TIERS[i]; break; }
    }
    const score = cultivationRound1(tier.score_min + Math.random() * (tier.score_max - tier.score_min));
    const mainElement = CULTIVATION_ELEMENTS[Math.floor(Math.random() * CULTIVATION_ELEMENTS.length)];
    const u = Math.random();
    const mainPct = tier.main_min + (tier.main_max - tier.main_min) * u * u;
    const percentages = cultivationSplit(mainElement, mainPct);
    const affinities: any = {}; let sum = 0;
    CULTIVATION_ELEMENTS.forEach((id: string) => { affinities[id] = cultivationRound1(score * Number(percentages[id] || 0)); sum += affinities[id]; });
    affinities[mainElement] = cultivationRound1(affinities[mainElement] + score - cultivationRound1(sum));
    CULTIVATION_ELEMENTS.forEach((id: string) => {
        if (id === mainElement || Number(affinities[id] || 0) <= Number(affinities[mainElement] || 0)) return;
        const transfer = cultivationRound1((Number(affinities[id]) - Number(affinities[mainElement]) + 0.1) * 0.5);
        affinities[id] = cultivationRound1(Number(affinities[id]) - transfer);
        affinities[mainElement] = cultivationRound1(Number(affinities[mainElement]) + transfer);
    });
    return { talent_tier: tier.id, talent_score: score, main_element: mainElement, element_affinities: affinities };
}

function cultivationDefaultBreakthrough(history?: any[]): any {
	return { milestone_level: 0, attempts_left: CULTIVATION_MAX_ATTEMPTS, tribulation_count: 0,
		count_rolled: false, in_tribulation: false, failures: 0,
		ruleset_version: 1, encounter_id: "", encounter_seed: 0, skill_set: [], started_at: 0,
		history: Array.isArray(history) ? history : [] };
}

function cultivationPhase2Encounter(state: any): void {
	const waveCount = Math.max(1, Math.min(9, Number(state.tribulation_count || 1)));
	const skills = ["loi_tru"];
	if (waveCount >= 2) skills.push("loi_vong");
	if (waveCount >= 3) skills.push("loi_vuc");
	if (waveCount >= 5) skills.push("thien_phat");
	state.ruleset_version = 2;
	state.encounter_id = `${Date.now()}-${Math.floor(Math.random() * 1000000000)}`;
	state.encounter_seed = Math.floor(Math.random() * 2147483647);
	state.skill_set = skills;
	state.started_at = Date.now();
	state.item_cooldowns = {};
	state.item_revives = 0;
}

// Returns true when migration or interrupted-run recovery changed the profile.
function cultivationEnsureProfile(nk: nkruntime.Nakama, profile: any, recoverInterrupted: boolean): boolean {
    let changed = thanLuanReconcile(profile, thanLuanReconcileConfig(nk));
    const required = ["talent_tier", "talent_score", "main_element", "element_affinities"];
    if (required.some((key: string) => profile[key] === undefined || profile[key] === null)) {
        const rolled = cultivationRollProfile();
        // A partial legacy object must not be rerolled on each load. Fill only
        // absent fields, then persist the completed authoritative snapshot.
        required.forEach((key: string) => { if (profile[key] === undefined || profile[key] === null) profile[key] = rolled[key]; });
        changed = true;
    }
    if (!Array.isArray(profile.affinity_flags)) { profile.affinity_flags = []; changed = true; }
    if (!Number.isFinite(Number(profile.comprehension_points))) { profile.comprehension_points = 0; changed = true; }
    if (!Array.isArray(profile.unlocked_laws)) { profile.unlocked_laws = []; changed = true; }
    if (!profile.breakthrough || typeof profile.breakthrough !== "object" || Array.isArray(profile.breakthrough)) {
        profile.breakthrough = cultivationDefaultBreakthrough(); changed = true;
    }
    const state = profile.breakthrough;
    const history = Array.isArray(state.history) ? state.history : [];
    const defaults = cultivationDefaultBreakthrough(history);
    Object.keys(defaults).forEach((key: string) => { if (state[key] === undefined) { state[key] = defaults[key]; changed = true; } });
    state.attempts_left = Math.max(0, Math.min(CULTIVATION_MAX_ATTEMPTS, Math.floor(Number(state.attempts_left))));
    state.tribulation_count = Math.max(0, Math.min(9, Math.floor(Number(state.tribulation_count))));
    state.failures = Math.max(0, Math.floor(Number(state.failures)));
    if (recoverInterrupted && state.in_tribulation === true) {
        state.in_tribulation = false;
        state.failures += 1;
        state.attempts_left = Math.max(0, state.attempts_left - 1);
        if (state.attempts_left <= 0) {
            const threshold = progressionNextUserExp(nk, Math.max(1, Number(profile.level || 1)));
            profile.exp = Math.max(0, Number(profile.exp || 0) - Math.round(threshold * 0.3));
            state.attempts_left = CULTIVATION_MAX_ATTEMPTS;
            state.penalty_applied = true;
        }
        changed = true;
    }
    return changed;
}

function cultivationRollWaves(profile: any): number {
    const state = profile.breakthrough || cultivationDefaultBreakthrough();
    const history = Array.isArray(state.history) ? state.history : [];
    if (history.length === 0) {
        const tier = CULTIVATION_TIERS.filter((item: any) => item.id === String(profile.talent_tier || ""))[0];
        return Math.max(1, Math.min(9, Number(tier ? tier.base_waves : 2)));
    }
    const previous = Math.max(1, Math.min(9, Number(history[history.length - 1].waves || 1)));
    const roll = Math.floor(Math.random() * 100) + 1; let cursor = 0; let delta = 0;
    const options = cultivationConfig().wave_delta;
    for (let i = 0; i < options.length; i++) { cursor += options[i].weight; if (roll <= cursor) { delta = options[i].delta; break; } }
    return Math.max(1, Math.min(9, previous + delta));
}

function cultivationEnsurePreview(nk: nkruntime.Nakama, profile: any): boolean {
    const level = Math.max(1, Math.min(progressionMaxUserLevel(nk), Number(profile.level || 1)));
    const threshold = progressionNextUserExp(nk, level);
    if (!isBreakthroughMilestone(nk, level) || threshold <= 0 || Number(profile.exp || 0) < threshold) return false;
    let state = profile.breakthrough || cultivationDefaultBreakthrough();
    let changed = false;
    if (Number(state.milestone_level || 0) !== level) {
        state = cultivationDefaultBreakthrough(state.history); state.milestone_level = level; changed = true;
    }
    if (state.count_rolled !== true) {
        profile.breakthrough = state;
        state.tribulation_count = cultivationRollWaves(profile); state.count_rolled = true; changed = true;
    }
    profile.breakthrough = state;
    return changed;
}

function cultivationReward(profile: any, waves: number, failures: number, hpRatio: number): any {
    cultivationEnsureSources(profile);
    const config = cultivationConfig();
    let multiplier = 1 + (Math.max(0, Math.min(1, hpRatio)) - 0.5) * config.performance_weight;
    multiplier -= failures * config.failure_penalty;
    multiplier += config.luck_min + Math.random() * (config.luck_max - config.luck_min);
    multiplier = Math.max(config.reward_multiplier_min, Math.min(config.reward_multiplier_max, multiplier));
    const gains: any = {}; const affinities = profile.element_affinities || {};
    CULTIVATION_ELEMENTS.forEach((id: string) => {
        let base = config.reward_base;
        if (id === profile.main_element) {
            base += config.reward_main_bonus + Math.max(0, waves - 5);
            base += -config.reward_main_variance + Math.random() * (config.reward_main_variance * 2);
        } else {
            base += -config.reward_secondary_variance + Math.random() * (config.reward_secondary_variance * 2);
        }
        const requested = cultivationRound1(base * multiplier);
        const before = Math.max(0, Number(affinities[id] || 0));
        const after = before + Math.max(0, Math.min(config.element_cap - before, requested));
        affinities[id] = cultivationRound1(after);
        gains[id] = cultivationRound1(after - before);
        profile.element_sources.tribulation[id] = cultivationRound1(Number(profile.element_sources.tribulation[id] || 0) + gains[id]);
    });
    profile.element_affinities = affinities;
    return { multiplier: Math.round(multiplier * 100) / 100, gains };
}

function progressionObject(value: any): any {
    const parsed = parseJsonb(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

interface PersistentLeveling {
    max_user_level: number; max_hero_level: number;
    user_exp_required: number[]; hero_exp_required: number[];
}
const PERSISTENT_LEVELING_SQL = "SELECT value FROM game_config WHERE key='progression'";
function persistentLevelingValue(value: unknown): PersistentLeveling {
    if(!value || typeof value!=='object' || Array.isArray(value))throw Error('CONFIG_INVALID: persistent_leveling');
    const rules=value as PersistentLeveling;
    for(const kind of ['user','hero']) {
        const cap=(rules as any)['max_'+kind+'_level'], entries=(rules as any)[kind+'_exp_required'];
        if(!Number.isSafeInteger(cap)||cap<1||cap>1000||!Array.isArray(entries)||entries.length!==cap)
            throw Error('CONFIG_INVALID: persistent_leveling.'+kind);
        for(let i=0;i<cap;i++)if(!Number.isSafeInteger(entries[i])||(i===cap-1?entries[i]!==0:entries[i]<=0))
            throw Error('CONFIG_INVALID: persistent_leveling.'+kind+'_exp_required');
    }
    if(rules.max_hero_level>rules.max_user_level)throw Error('CONFIG_INVALID: hero cap exceeds user cap');
    return rules;
}
function readPersistentLeveling(nk:nkruntime.Nakama):PersistentLeveling {
    const row=nk.sqlQuery(PERSISTENT_LEVELING_SQL,[])[0];
    if(!row)throw Error('CONFIG_UNAVAILABLE: progression');
    return persistentLevelingValue(parseJsonb(row.value).persistent_leveling);
}
function thienDaoLevelingOverlay(nk:nkruntime.Nakama,base:PersistentLeveling):PersistentLeveling {
    const scope=typeof characterContext==='function'?characterContext(nk):null;
    if(!scope)return base;
    let cap=(nk as any).__c308LevelCap;
    if(cap===undefined) {
        const rows=nk.sqlQuery('SELECT level_cap FROM game_servers WHERE server_id=$1 AND generation=$2',
          [scope.serverId,scope.generation]);
        if(!rows.length)throw Error('SERVER_SCOPE_FENCED');
        cap=Number(rows[0].level_cap);
        (nk as any).__c308LevelCap=cap;
    }
    if(!Number.isSafeInteger(cap)||cap<99||cap>200)throw Error('SERVER_LEVEL_CAP_INVALID');
    if(cap===99)return base;
    const cached=(nk as any).__c308Leveling as PersistentLeveling|undefined;
    if(cached)return cached;
    if(base.max_user_level!==99||base.max_hero_level!==99)throw Error('THIEN_DAO_BASE_CURVE_INVALID');
    const rules=thienDaoRules(nk),extension=rules.post_pass_leveling||{};
    if(extension.version!==1||extension.from_level!==99||extension.max_level!==200)
        throw Error('THIEN_DAO_LEVEL_CURVE_INVALID');
    const result:any=Object.assign({},base,{max_user_level:cap,max_hero_level:cap,
      user_exp_required:[],hero_exp_required:[]});
    for(const kind of ['user','hero']) {
        const values=extension[kind]&&extension[kind].exp_required_99_to_200;
        const prior=(base as any)[kind+'_exp_required'];
        const second=prior[97]-2*prior[96]+prior[95];
        const next=prior[97]+(prior[97]-prior[96])+second;
        if(!Array.isArray(values)||values.length!==102||values[101]!==0
          ||extension[kind].second_difference!==second||values[0]!==next
          ||values.slice(0,101).some((v:any,i:number)=>!Number.isSafeInteger(v)||v<=0||(i>0&&v<=values[i-1])))
            throw Error('THIEN_DAO_LEVEL_CURVE_INVALID');
        const merged=prior.slice(0,98).concat(values);
        const active=merged.slice(0,cap);
        active[cap-1]=0;
        result[kind+'_exp_required']=active;
    }
    const effective=persistentLevelingValue(result);
    (nk as any).__c308Leveling=effective;
    return effective;
}
function persistentLeveling(nk:nkruntime.Nakama):PersistentLeveling {
    const cat = (nk as any).__c277Catalog as C277StaticCatalog | undefined;
    if (cat) return thienDaoLevelingOverlay(nk,cat.persistentLevelingRules);
    const reader=(nk as any).__readPersistentLeveling;
    return thienDaoLevelingOverlay(nk,typeof reader==='function'?reader():readPersistentLeveling(nk));
}
interface EconomyCampaignRewardRules {
    version: number; stage_id: string; difficulty_id: string; arc_id: string;
    is_boss: boolean; is_training: boolean; exp_multiplier: number;
    max_base_exp: number; min_win_duration_ms: number;
    grades: {grade:string;above:number;multiplier:number}[];
    loot_by_grade: Record<string,Record<string,unknown>[]>;
    ticket_probabilities: number[]; tower_ticket_rate: number;
    grant_inputs?: Record<string,unknown>;
}
function economyCampaignNumber(value:unknown,min:number,max:number,integral:boolean=false,code:string='MATCH_REWARD_RULES_INVALID'):number {
    if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(integral&&!Number.isSafeInteger(value)))
        throw Error(code);
    return value;
}
function economyCampaignText(value:unknown,max:number,code:string='MATCH_REWARD_RULES_INVALID'):string {
    if(typeof value!=='string'||!value.length||value.length>max)throw Error(code);
    return value;
}
function economyCampaignJsonSize(value:unknown):number {
    return economyCampaignUtf8Size(JSON.stringify(value));
}
function economyCampaignUtf8Size(text:string):number {
    // Collapse ASCII runs in native code. Keep one separator so isolated
    // surrogate halves on either side can never become a valid pair.
    const originalLength=text.length;
    if(originalLength>=1024)text=text.replace(/[\x00-\x7f]+/g,' ');
    let bytes=originalLength-text.length;
    for(let index=0;index<text.length;index++){
        const code=text.charCodeAt(index);
        if(code<128)bytes++;else if(code<2048)bytes+=2;
        else if(code>=0xd800&&code<=0xdbff){
            const next=text.charCodeAt(++index);
            if(!(next>=0xdc00&&next<=0xdfff))throw Error('MATCH_REWARD_RULES_INVALID');
            bytes+=4;
        }else{if(code>=0xdc00&&code<=0xdfff)throw Error('MATCH_REWARD_RULES_INVALID');bytes+=3;}
    }
    return bytes;
}
function economyCampaignJsonbSize(value:unknown):number {
    // jsonb::text adds separator spaces and expands JSON exponent notation.
    let bytes=economyCampaignJsonSize(value);
    function visit(node:unknown):void {
        if(typeof node==='number'){
            if(!Number.isFinite(node))throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
            // ECMAScript only uses exponent notation outside this interval.
            const magnitude=Math.abs(node);
            if(magnitude===0||(magnitude>=1e-6&&magnitude<1e21))return;
            const text=String(node),match=/^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(text);
            if(match){
                const digits=match[2].length+(match[3]||'').length,point=match[2].length+Number(match[4]);
                const expanded=match[1].length+(point<=0?2-point+digits:point>=digits?point:digits+1);
                bytes+=Math.max(0,expanded-text.length);
            }
        }else if(Array.isArray(node)){
            bytes+=Math.max(0,node.length-1);for(const child of node)visit(child);
        }else if(node&&typeof node==='object'){
            const object=node as Record<string,unknown>,keys=Object.keys(object);
            bytes+=keys.length+Math.max(0,keys.length-1);for(const key of keys)visit(object[key]);
        }
    }
    visit(value);return bytes;
}
function economyCampaignLootRows(value:unknown,strict:boolean=false):Record<string,unknown>[] {
    if(!Array.isArray(value)||value.length>256)throw Error('MATCH_REWARD_RULES_INVALID');
    return value.map(input=>{
        const row=economyMatchObject(input),item=row.item_id,resource=row.resource_id;
        if(strict&&Object.keys(row).some(key=>['quantity','item_id','resource_id','group','drop_rate','group_drop_rate','weight','min_qty','quantity_outcomes'].indexOf(key)<0))
            throw Error('MATCH_REWARD_RULES_INVALID');
        if((item===undefined)===(resource===undefined))throw Error('MATCH_REWARD_RULES_INVALID');
        const result:Record<string,unknown>={quantity:economyCampaignNumber(row.quantity,1,Number.MAX_SAFE_INTEGER,true)};
        if(item!==undefined)result.item_id=economyCampaignText(item,160);
        else result.resource_id=economyCampaignText(resource,160);
        if(row.group!==undefined)result.group=economyCampaignText(row.group,32);
        for(const key of ['drop_rate','group_drop_rate'])if(row[key]!==undefined)
            result[key]=economyCampaignNumber(row[key],0,1);
        if(row.weight!==undefined)result.weight=economyCampaignNumber(row.weight,0,1000000000);
        if(row.min_qty!==undefined){
            // Catalog quantity bounds are already resolved by sweepRewardTable.
            // Only fragment rolls need their lower bound in the frozen snapshot.
            if(result.group==='fragment')
                result.min_qty=economyCampaignNumber(row.min_qty,1,Number(result.quantity),true);
            else if(strict)throw Error('MATCH_REWARD_RULES_INVALID');
        }
        if(row.quantity_outcomes!==undefined){
            if(result.group!=='fragment'||!Array.isArray(row.quantity_outcomes)||row.quantity_outcomes.length!==3||Number(result.quantity)!==3)throw Error('MATCH_REWARD_RULES_INVALID');
            const expected=[0.7,0.2,0.1];
            result.quantity_outcomes=row.quantity_outcomes.map((input:unknown,index:number)=>{
                const outcome=economyMatchObject(input);economyHeroKeys(outcome,['quantity','probability']);
                const quantity=economyCampaignNumber(outcome.quantity,1,3,true),probability=economyCampaignNumber(outcome.probability,0,1);
                if(quantity!==index+1||Math.abs(probability-expected[index])>0.0000001)throw Error('MATCH_REWARD_RULES_INVALID');
                return {quantity,probability};
            });
        }
        return result;
    });
}
function economyCampaignReadRewardRules(value:unknown):EconomyCampaignRewardRules {
    if(economyCampaignJsonSize(value)>131072)throw Error('MATCH_REWARD_RULES_LIMIT');
    const data=economyMatchObject(value);
    const keys=['version','stage_id','difficulty_id','arc_id','is_boss','is_training','exp_multiplier',
        'max_base_exp','min_win_duration_ms','grades','loot_by_grade','ticket_probabilities','tower_ticket_rate'];
    if(data.version===2)keys.push('grant_inputs');
    if(Object.keys(data).length!==keys.length||keys.some(key=>!Object.prototype.hasOwnProperty.call(data,key))||(data.version!==1&&data.version!==2))
        throw Error('MATCH_REWARD_RULES_INVALID');
    economyCampaignText(data.stage_id,128);economyCampaignText(data.difficulty_id,64);economyCampaignText(data.arc_id,128);
    if(typeof data.is_boss!=='boolean'||typeof data.is_training!=='boolean'
        ||data.is_training!==(data.stage_id==='stage_0_1'||data.arc_id==='arc_0'))throw Error('MATCH_REWARD_RULES_INVALID');
    economyCampaignNumber(data.exp_multiplier,0,1000000);
    economyCampaignNumber(data.max_base_exp,0,Number.MAX_SAFE_INTEGER,true);
    economyCampaignNumber(data.min_win_duration_ms,0,86400000,true);
    if(!Array.isArray(data.grades)||!Array.isArray(data.ticket_probabilities))throw Error('MATCH_REWARD_RULES_INVALID');
    for(const row of data.grades){
        const grade=economyMatchObject(row);
        if(Object.keys(grade).sort().join(',')!=='above,grade,multiplier')throw Error('MATCH_REWARD_RULES_INVALID');
    }
    // Reuse publication's authoritative grade/probability validator.
    sweepValidateConfig({version:1,enabled:true,round_duration_ms:1000,max_rounds:1,ticket_cost:1,stamina_cost:1,
        grades:data.grades,ticket_probabilities:data.ticket_probabilities});
    const tables=economyMatchObject(data.loot_by_grade);
    if(Object.keys(tables).sort().join(',')!=='A,B,C,D,S')throw Error('MATCH_REWARD_RULES_INVALID');
    for(const grade of ['S','A','B','C','D']){
        economyCampaignLootRows(tables[grade],true);
    }
    economyCampaignNumber(data.tower_ticket_rate,0,1);
    if(data.version===2){
        economyMatchObject(data.grant_inputs);
        economyCampaignReadGrantInputs(data.grant_inputs,data as unknown as EconomyCampaignRewardRules);
    }
    return JSON.parse(JSON.stringify(data)) as EconomyCampaignRewardRules;
}
function economyCampaignGrantScope(nk:nkruntime.Nakama,input:unknown,rewardInput:unknown,preValidated:boolean=false):{nk:nkruntime.Nakama;inputs:Record<string,unknown>} {
    const rewards=preValidated?(rewardInput as EconomyCampaignRewardRules):economyCampaignReadRewardRules(rewardInput);
    const data=preValidated?(input as Record<string,unknown>):economyCampaignReadGrantInputs(input,rewards);
    const definitions=new Map<string,{stackable:boolean;max_stack:number}>();
    for(const value of data.items as Record<string,unknown>[])definitions.set(String(value.id),{stackable:value.stackable as boolean,max_stack:Number(value.max_stack)});
    const scoped=Object.create(nk) as nkruntime.Nakama;
    scoped.sqlQuery=(sql:string,params:unknown[]=[])=>{
        if(sql==='SELECT stackable, max_stack FROM game_items WHERE id = $1'){
            if(params.length!==1||typeof params[0]!=='string')throw Error('MATCH_GRANT_QUERY_INVALID');
            const definition=definitions.get(params[0]);if(!definition)throw Error('MATCH_GRANT_QUERY_INVALID');
            return [{stackable:definition.stackable,max_stack:definition.max_stack}];
        }
        if(/\bgame_items\b/i.test(sql))throw Error('MATCH_GRANT_QUERY_INVALID');
        return nk.sqlQuery(sql,params);
    };
    return {nk:scoped,inputs:data};
}
function economyCampaignRequiredGrantIds(rewards:EconomyCampaignRewardRules):Set<string> {
    const required=new Set<string>();
    for(const grade of ['S','A','B','C','D'])for(const row of rewards.loot_by_grade[grade])if(row.item_id!==undefined)required.add(String(row.item_id));
    if(!rewards.is_training){
        if(rewards.ticket_probabilities[0]<1)required.add(SWEEP_TICKET);
        if(campaignFinalBossStage(rewards.stage_id,rewards.is_boss)&&rewards.tower_ticket_rate>0)required.add(TOWER_SWEEP_TICKET);
    }
    return required;
}
function economyCampaignReadGrantInputs(input:unknown,rewards:EconomyCampaignRewardRules):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input,262144),{bytes:262144,nodes:10000,depth:4,array:1282}));
    economyHeroKeys(data,['version','items']);
    if(data.version!==1||!Array.isArray(data.items)||data.items.length>1282)throw Error('MATCH_GRANT_INPUT_INVALID');
    const required=economyCampaignRequiredGrantIds(rewards);
    const definitions=new Map<string,{stackable:boolean;max_stack:number}>();
    for(const value of data.items){
        const row=economyHeroObject(value);economyHeroKeys(row,['id','stackable','max_stack']);
        const id=economyCampaignText(row.id,160);
        if(typeof row.stackable!=='boolean'||!Number.isSafeInteger(row.max_stack)||Number(row.max_stack)<1
            ||definitions.has(id)||!required.has(id))throw Error('MATCH_GRANT_INPUT_INVALID');
        if(/^talisman_fragment_([1-9]|[12][0-9]|30)$/.test(id)
            &&(row.stackable!==true||row.max_stack!==999999))throw Error('MATCH_GRANT_INPUT_INVALID');
        definitions.set(id,{stackable:row.stackable,max_stack:Number(row.max_stack)});
    }
    if(definitions.size!==required.size)throw Error('MATCH_GRANT_INPUT_INVALID');
    return data;
}
function economyCampaignCaptureGrantInputs(rows:Record<string,unknown>[],rewards:EconomyCampaignRewardRules):Record<string,unknown> {
    const byId=new Map<string,Record<string,unknown>>();
    for(const row of rows){const id=economyCampaignText(row.id,160);if(byId.has(id))throw Error('MATCH_GRANT_INPUT_INVALID');byId.set(id,row);}
    const items:Record<string,unknown>[]=[];
    for(const id of Array.from(economyCampaignRequiredGrantIds(rewards)).sort()){
        if(/^talisman_fragment_([1-9]|[12][0-9]|30)$/.test(id)){items.push({id,stackable:true,max_stack:999999});continue;}
        const row=byId.get(id);if(!row)throw Error('MATCH_GRANT_INPUT_INVALID');
        if(row.stackable!==null&&typeof row.stackable!=='boolean')throw Error('MATCH_GRANT_INPUT_INVALID');
        const raw=row.max_stack;
        if(raw!==null&&(typeof raw!=='number'&&(typeof raw!=='string'||!/^\d+$/.test(raw))))throw Error('MATCH_GRANT_INPUT_INVALID');
        const limit=Math.max(1,Math.floor(Number(raw||999)));
        items.push({id,stackable:row.stackable!==false,max_stack:limit});
    }
    return economyCampaignReadGrantInputs({version:1,items},rewards);
}
function economyCampaignRewardSnapshot(nk:nkruntime.Nakama,stageId:string,difficultyId:string,
    run:Record<string,unknown>,ruleInputs?:{stage_sweep:unknown;tower_sweep:unknown}):EconomyCampaignRewardRules {
    economyCampaignText(stageId,128);economyCampaignText(difficultyId,64);
    const stages=nk.sqlQuery('SELECT exp_weight,is_boss,arc_id FROM game_stages WHERE id=$1 LIMIT 2',[stageId]);
    const levels=nk.sqlQuery('SELECT exp_multiplier,gold_reward,loot_table,boss_loot_table FROM game_stage_levels WHERE stage_id=$1 AND level_id=$2 LIMIT 2',[stageId,difficultyId]);
    if(stages.length!==1||levels.length!==1)throw Error('MATCH_REWARD_RULES_INVALID');
    const stage=stages[0],level=Object.assign({},levels[0]);
    if(typeof stage.is_boss!=='boolean')throw Error('MATCH_REWARD_RULES_INVALID');
    economyCampaignText(stage.arc_id,128);
    // SQL numeric columns may be returned as number or decimal text, never client input.
    const sqlNumber=(value:unknown,max:number=1000000,integral:boolean=false):number=>{
        if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+(\.\d+)?$/.test(value)))throw Error('MATCH_REWARD_RULES_INVALID');
        return economyCampaignNumber(Number(value),0,max,integral);
    };
    const exp=sqlNumber(stage.exp_weight)*sqlNumber(level.exp_multiplier);
    sqlNumber(level.gold_reward,Number.MAX_SAFE_INTEGER,true);
    for(const key of ['loot_table','boss_loot_table']){
        const raw=level[key];
        if(typeof raw==='string'&&raw.length>131072)throw Error('MATCH_REWARD_RULES_LIMIT');
        if(Array.isArray(raw)&&raw.length>131072)throw Error('MATCH_REWARD_RULES_LIMIT');
        if(raw&&typeof raw==='object'&&typeof (raw as {byteLength?:unknown}).byteLength==='number'
            &&Number((raw as {byteLength:number}).byteLength)>131072)throw Error('MATCH_REWARD_RULES_LIMIT');
        const table=parseJsonb(raw);
        if(!Array.isArray(table)||table.length>256||economyCampaignJsonSize(table)>131072)throw Error('MATCH_REWARD_RULES_LIMIT');
        for(const row of table)economyMatchObject(row);
        level[key]=table;
    }
    const rules=ruleInputs?sweepValidateConfig(ruleInputs.stage_sweep):sweepConfig(nk),cache:Record<string,Record<string,unknown>[]>={};
    const catalog:nkruntime.Nakama=Object.create(nk);
    catalog.sqlQuery=(sql:string,params:unknown[])=>{
        let bounded:string,limit:number;
        if(sql==='SELECT element FROM game_arcs WHERE id = $1'){bounded=sql+' LIMIT 2';limit=1;}
        else if(sql==='SELECT id, element FROM game_talismans WHERE tier = $1 ORDER BY id'){bounded=sql+' LIMIT 257';limit=256;}
        else throw Error('MATCH_REWARD_QUERY_INVALID');
        const key=JSON.stringify([sql,params]);
        if(!Object.prototype.hasOwnProperty.call(cache,key)){
            const rows=nk.sqlQuery(bounded,params);
            if(rows.length>limit)throw Error('MATCH_REWARD_RULES_LIMIT');
            if(!rows.length)throw Error('MATCH_REWARD_RULES_INVALID');
            if(limit===256)for(const row of rows){
                sqlNumber(row.id,Number.MAX_SAFE_INTEGER,true);
                if(Number(row.id)<1)throw Error('MATCH_REWARD_RULES_INVALID');
                economyCampaignText(row.element,64);
            }
            cache[key]=rows;
        }
        return cache[key];
    };
    const tables:Record<string,Record<string,unknown>[]>={};
    for(const row of rules.grades)
        tables[row.grade]=economyCampaignLootRows(sweepRewardTable(catalog,stageId,difficultyId,stage,level,row.grade,rules));
    const value={version:1,stage_id:stageId,difficulty_id:difficultyId,arc_id:stage.arc_id,is_boss:stage.is_boss,
        is_training:stageId==='stage_0_1'||stage.arc_id==='arc_0',exp_multiplier:exp,
        max_base_exp:run.max_stage_base_exp,min_win_duration_ms:run.min_win_duration_ms,
        grades:rules.grades.map((row:Record<string,unknown>)=>({grade:row.grade,above:row.above,multiplier:row.multiplier})),
        loot_by_grade:tables,ticket_probabilities:rules.ticket_probabilities.slice(),
        tower_ticket_rate:campaignFinalBossStage(stageId,stage.is_boss)?(ruleInputs?towerSweepValidateConfig(ruleInputs.tower_sweep):towerSweepConfig(nk)).boss_ticket_rates[difficultyId]:0};
    return economyCampaignReadRewardRules(value);
}
function economyCampaignGrade(rules:EconomyCampaignRewardRules,ratio:number,won:boolean):string {
    if(typeof won!=='boolean')throw Error('INVALID_MATCH_REQUEST');
    if(!won)return '';
    economyCampaignNumber(ratio,0,1);
    return rules.grades.find(row=>ratio>row.above)!.grade;
}
function economyCampaignTicketQuantity(rules:EconomyCampaignRewardRules,roll:number):number {
    if(typeof roll!=='number'||!Number.isFinite(roll)||roll<0||roll>=1)throw Error('INVALID_MATCH_REQUEST');
    return roll<rules.ticket_probabilities[0]?0:(roll<rules.ticket_probabilities[0]+rules.ticket_probabilities[1]?1:2);
}
function economyHeroDecode(value:unknown,maxBytes:number=262144):unknown {
    if(typeof value==='string'&&value.length>maxBytes)throw Error('MATCH_HERO_INPUTS_LIMIT');
    if(Array.isArray(value)&&typeof value[0]==='number'&&value.length>maxBytes)throw Error('MATCH_HERO_INPUTS_LIMIT');
    if(value&&typeof value==='object'&&typeof (value as {byteLength?:unknown}).byteLength==='number'
        &&Number((value as {byteLength:number}).byteLength)>maxBytes)throw Error('MATCH_HERO_INPUTS_LIMIT');
    return parseJsonb(value);
}
function economyHeroObject(value:unknown):Record<string,unknown> {
    const parsed=economyHeroDecode(value);
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('MATCH_HERO_INPUTS_INVALID');
    return parsed as Record<string,unknown>;
}
function economyFastLeafJsonBytes(value:string):number {
    let bytes=2;
    for(let i=0;i<value.length;i++){
        const c=value.charCodeAt(i);
        if(c>=32&&c<127&&c!==34&&c!==92)bytes++;
        else return economyCampaignUtf8Size(JSON.stringify(value));
    }
    return bytes;
}
function economyHeroKeys(value:Record<string,unknown>,keys:string[]):void {
    const actual=Object.keys(value);
    if(actual.length!==keys.length)throw Error('MATCH_HERO_INPUTS_INVALID');
    if(actual.length===1){if(actual[0]!==keys[0])throw Error('MATCH_HERO_INPUTS_INVALID');return;}
    if(actual.sort().join(',')!==keys.slice().sort().join(','))throw Error('MATCH_HERO_INPUTS_INVALID');
}
function economyHeroBoundedCopy(value:unknown,limits={bytes:131072,nodes:16384,depth:10,array:1024}):unknown {
    const budget={nodes:0,bytes:0};
    const add=(bytes:number)=>{budget.bytes+=bytes;if(budget.bytes>limits.bytes)throw Error('MATCH_HERO_INPUTS_LIMIT');};
    const copy=(input:unknown,depth:number):unknown=>{
        if(++budget.nodes>limits.nodes||depth>limits.depth)throw Error('MATCH_HERO_INPUTS_LIMIT');
        if(input===null){add(4);return input;}
        const t=typeof input;
        if(t==='boolean'){add(input?4:5);return input;}
        if(t==='number'){
            if(!Number.isFinite(input as number)||Math.abs(input as number)>Number.MAX_SAFE_INTEGER)throw Error('MATCH_HERO_INPUTS_INVALID');
            add(String(input).length);return input;
        }
        if(t==='string'){
            if((input as string).length>2048)throw Error('MATCH_HERO_INPUTS_LIMIT');
            add(economyFastLeafJsonBytes(input as string));return input;
        }
        if(Array.isArray(input)){
            if(input.length>limits.array)throw Error('MATCH_HERO_INPUTS_LIMIT');
            add(2+Math.max(0,input.length-1));return input.map(item=>copy(item,depth+1));
        }
        if(t!=='object')throw Error('MATCH_HERO_INPUTS_INVALID');
        const object=input as Record<string,unknown>,keys=Object.keys(object),out:Record<string,unknown>={};
        if(keys.length>128)throw Error('MATCH_HERO_INPUTS_LIMIT');
        add(2+Math.max(0,keys.length-1));
        for(const key of keys){
            if(!key.length||key.length>128||['__proto__','constructor','prototype'].indexOf(key)>=0)throw Error('MATCH_HERO_INPUTS_INVALID');
            add(economyFastLeafJsonBytes(key)+1);out[key]=copy(object[key],depth+1);
        }
        return out;
    };
    return copy(value,0);
}
function economyHeroIds(value:unknown):string[] {
    const array=economyHeroDecode(value);
    if(!Array.isArray(array)||array.length>64)throw Error('MATCH_HERO_INPUTS_INVALID');
    const ids=array.map(id=>economyCampaignText(id,160));
    if(new Set(ids).size!==ids.length)throw Error('MATCH_HERO_INPUTS_INVALID');
    return ids;
}
function economyHeroNumericMap(value:unknown,nonnegative:boolean=false,integral:boolean=false):Record<string,unknown> {
    const object=economyHeroObject(value);
    if(Object.keys(object).length>64)throw Error('MATCH_HERO_INPUTS_LIMIT');
    for(const key of Object.keys(object)){
        economyCampaignText(key,64);
        economyCampaignNumber(object[key],nonnegative?0:-Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,integral);
    }
    return object;
}
function economyCampaignValidateSkills(skills:unknown,expected:string[]):void {
    if(expected.length>64||!Array.isArray(skills)||skills.length!==expected.length)throw Error('MATCH_HERO_INPUTS_INVALID');
    for(let index=0;index<skills.length;index++){
        const skill=economyHeroObject(skills[index]);
        economyHeroKeys(skill,['id','element','skill_class','activation','skill_type','hero_level_unlock','criteria_unlock','cast_config','levels']);
        if(skill.id!==expected[index]||['neutral','metal','wood','water','fire','earth','thunder'].indexOf(String(skill.element))<0
            ||typeof skill.element!=='string'||['active','passive','buff'].indexOf(String(skill.skill_class))<0)throw Error('MATCH_HERO_INPUTS_INVALID');
        if(skill.id==='hero_basic_attack'&&skill.element!=='neutral')throw Error('MATCH_HERO_INPUTS_INVALID');
        economyCampaignText(skill.activation,64);economyCampaignText(skill.skill_type,64);
        economyCampaignNumber(skill.hero_level_unlock,1,1000,true);
        economyHeroObject(skill.criteria_unlock);economyHeroObject(skill.cast_config);
        if(!Array.isArray(skill.levels)||!skill.levels.length||skill.levels.length>100)throw Error('MATCH_HERO_INPUTS_INVALID');
        for(let i=0;i<skill.levels.length;i++){
            const level=economyHeroObject(skill.levels[i]);
            if(level.level!==i+1||Object.keys(level).some(key=>['level','stats','cast_config','effects','passive_effects'].indexOf(key)<0))throw Error('MATCH_HERO_INPUTS_INVALID');
            economyHeroObject(level.stats);
            if(level.cast_config!==undefined)economyHeroObject(level.cast_config);
            for(const key of ['effects','passive_effects'])if(level[key]!==undefined&&!Array.isArray(level[key]))throw Error('MATCH_HERO_INPUTS_INVALID');
        }
    }
}
function economyCampaignReadHeroInputs(input:unknown):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input)));
    economyHeroKeys(data,['version','hero_id','profile_version','heroes_version','user_level','hero_level','main_element',
        'element_affinities','root_levels','leveling','definition','skills']);
    if(data.version!==1)throw Error('MATCH_HERO_INPUTS_INVALID');
    for(const key of ['hero_id','profile_version','heroes_version']){
        economyCampaignText(data[key],key==='hero_id'?160:128);if(data[key]==='*')throw Error('MATCH_HERO_INPUTS_INVALID');
    }
    const leveling=economyHeroObject(data.leveling);
    economyHeroKeys(leveling,['max_user_level','max_hero_level','user_exp_required','hero_exp_required']);
    const caps=persistentLevelingValue(leveling);
    const user=economyCampaignNumber(data.user_level,1,caps.max_user_level,true,'MATCH_HERO_INPUTS_INVALID');
    economyCampaignNumber(data.hero_level,1,Math.min(user,caps.max_hero_level),true,'MATCH_HERO_INPUTS_INVALID');
    if(data.main_element!==null)economyCampaignText(data.main_element,64);
    economyHeroNumericMap(data.element_affinities,true);
    if(data.root_levels!==null)economyHeroNumericMap(data.root_levels,true,true);
    const definition=economyHeroObject(data.definition);
    const definitionKeys=['element','auto_basic_attack','basic_attack_range','attributes','level_up_stats','starting_skills','skill_pool'];
    if (definition.balance_x !== undefined) definitionKeys.push('balance_x');
    if (definition.formula_version !== undefined) definitionKeys.push('formula_version');
    if (definition.balance_stats !== undefined) definitionKeys.push('balance_stats');
    if (definition.combat_rates !== undefined) definitionKeys.push('combat_rates');
    economyHeroKeys(definition,definitionKeys);
    if(['','neutral','metal','wood','water','fire','earth','thunder'].indexOf(String(definition.element))<0
        ||typeof definition.element!=='string'||typeof definition.auto_basic_attack!=='boolean')throw Error('MATCH_HERO_INPUTS_INVALID');
    if(definition.basic_attack_range!==null)economyCampaignNumber(definition.basic_attack_range,0,Number.MAX_SAFE_INTEGER);
    const attrs=economyHeroNumericMap(definition.attributes);
    for(const key of ['hp','atk','def','move_speed','attack_speed','attack_range'])economyCampaignNumber(attrs[key],key==='hp'?Number.MIN_VALUE:0,Number.MAX_SAFE_INTEGER);
    economyHeroNumericMap(definition.level_up_stats);
    if (definition.balance_x !== undefined && !validStatBalance(definition.balance_x)) throw Error("MATCH_HERO_INPUTS_INVALID");
    if (definition.formula_version !== undefined && definition.formula_version !== 1 && definition.formula_version !== 2) throw Error("MATCH_HERO_INPUTS_INVALID");
    if (definition.formula_version === 2) {
        const bs = economyHeroObject(definition.balance_stats);
        for (const k of Object.keys(bs)) {
            if (!validStatBalance(bs[k])) throw Error("MATCH_HERO_INPUTS_INVALID");
        }
        const cr = economyHeroObject(definition.combat_rates);
        economyHeroKeys(cr, ['hp', 'atk', 'def']);
        for (const k of ['hp', 'atk', 'def']) {
            const arr = cr[k];
            if (!Array.isArray(arr) || arr.length < 1 || arr.length > 1000) throw Error("MATCH_HERO_INPUTS_INVALID");
            for (const v of arr) economyCampaignNumber(v, 0, Number.MAX_SAFE_INTEGER);
        }
    }
    const starting=economyHeroIds(definition.starting_skills),pool=economyHeroIds(definition.skill_pool);
    if(starting.some(id=>pool.indexOf(id)<0))throw Error('MATCH_HERO_INPUTS_INVALID');
    const expected=pool.slice();if(definition.auto_basic_attack&&expected.indexOf('hero_basic_attack')<0)expected.push('hero_basic_attack');
    expected.sort();
    economyCampaignValidateSkills(data.skills,expected);
    return data;
}
function economyCampaignGrowthScope(nk:nkruntime.Nakama,input:unknown,preValidated:boolean=false):{nk:nkruntime.Nakama;hero:Record<string,unknown>} {
    const hero=preValidated?(input as Record<string,unknown>):economyCampaignReadHeroInputs(input),definition=economyHeroObject(hero.definition);
    const leveling=persistentLevelingValue(hero.leveling),scoped=Object.create(nk) as nkruntime.Nakama;
    (scoped as unknown as {__readPersistentLeveling:()=>PersistentLeveling}).__readPersistentLeveling=()=>leveling;
    scoped.sqlQuery=(sql:string,params:unknown[])=>{
        if(sql==='SELECT attributes, level_up_stats, balance_x FROM game_heroes WHERE id = $1'
            || sql==='SELECT attributes, level_up_stats, balance_x, formula_version, balance_stats, combat_rates FROM game_heroes WHERE id = $1'){
            if(params.length!==1||params[0]!==hero.hero_id)throw Error('MATCH_REPORT_CONFLICT');
            return [{
                attributes:Object.assign({},definition.attributes as Record<string,unknown>),
                level_up_stats:Object.assign({},definition.level_up_stats as Record<string,unknown>),
                ...(definition.balance_x === undefined ? {} : {balance_x:definition.balance_x}),
                ...(definition.formula_version === undefined ? {} : {formula_version:definition.formula_version}),
                ...(definition.balance_stats === undefined ? {} : {balance_stats:definition.balance_stats}),
                ...(definition.combat_rates === undefined ? {} : {combat_rates:definition.combat_rates}),
            }];
        }
        return nk.sqlQuery(sql,params);
    };
    return {nk:scoped,hero};
}
function economyCampaignSkillInputs(nk:nkruntime.Nakama,ids:string[]):Record<string,unknown>[] {
    const cat=(nk as any).__c277Catalog as C277StaticCatalog|undefined;
    let skills:Record<string,unknown>[];
    if(cat){
        skills=[];
        for(const id of ids){const row=cat.skillsById[id];if(row)skills.push(row);}
    }else{
        skills=ids.length?nk.sqlQuery(`SELECT id,element,skill_class,activation,skill_type,hero_level_unlock,criteria_unlock,cast_config,levels
            FROM game_skills WHERE id IN(SELECT jsonb_array_elements_text($1::jsonb)) ORDER BY id LIMIT 65`,[JSON.stringify(ids)]):[];
    }
    if(skills.length!==ids.length)throw Error('MATCH_HERO_INPUTS_INVALID');
    skills.sort((a,b)=>String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0);
    return skills.map(skill=>{
        const entries=economyHeroDecode(skill.levels);
        if(!Array.isArray(entries)||entries.length>100)throw Error('MATCH_HERO_INPUTS_LIMIT');
        return {id:skill.id,element:skill.element,skill_class:skill.skill_class,activation:skill.activation,skill_type:skill.skill_type,
            hero_level_unlock:skill.hero_level_unlock,criteria_unlock:economyHeroDecode(skill.criteria_unlock),cast_config:economyHeroDecode(skill.cast_config),
            levels:entries.map(entry=>{
                const source=economyHeroObject(entry),out:Record<string,unknown>={level:source.level,stats:source.stats};
                for(const key of ['cast_config','effects','passive_effects'])if(source[key]!==undefined)out[key]=source[key];
                return out;
            })};
    });
}
function economyHeroBalanceFields(input: unknown): Record<string, unknown> {
    if (input === undefined || input === null) return {};
    const ranges = economyHeroDecode(input);
    if (!validStatBalance(ranges)) throw Error('MATCH_HERO_INPUTS_INVALID');
    return {balance_x:ranges};
}
function economyCampaignHeroInputs(nk:nkruntime.Nakama,userId:string,heroId:string,
    profileObject:nkruntime.StorageObject,heroesObject:nkruntime.StorageObject):Record<string,unknown> {
    economyMatchUuid(userId);economyCampaignText(heroId,160);
    for(const pair of [[profileObject,'player_profiles','main'],[heroesObject,'player_heroes','states']]){
        const row=pair[0] as nkruntime.StorageObject;
        if(!row||row.userId!==userId||row.collection!==pair[1]||row.key!==pair[2]
            ||typeof row.version!=='string'||!row.version.length||row.version==='*')throw Error('MATCH_HERO_INPUTS_INVALID');
    }
    const profile=economyHeroObject(profileObject.value),states=economyHeroObject(heroesObject.value).heroes;
    if(!Array.isArray(states)||states.length>256)throw Error('MATCH_HERO_INPUTS_LIMIT');
    const selected=states.filter(value=>economyHeroObject(value).hero_id===heroId);
    if(selected.length!==1||selected[0].owned!==true)throw Error('MATCH_HERO_NOT_OWNED');
    const levels=persistentLeveling(nk);
    const rows=nk.sqlQuery('SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,formula_version,balance_stats,combat_rates,starting_skills,skill_pool FROM game_heroes WHERE id=$1 LIMIT 2',[heroId]);
    if(rows.length!==1)throw Error('MATCH_HERO_INPUTS_INVALID');
    const hero=rows[0],starting=economyHeroIds(hero.starting_skills),pool=economyHeroIds(hero.skill_pool);
    const ids=pool.slice();if(hero.auto_basic_attack&&ids.indexOf('hero_basic_attack')<0)ids.push('hero_basic_attack');
    if(ids.length>64)throw Error('MATCH_HERO_INPUTS_LIMIT');ids.sort();
    const normalized=economyCampaignSkillInputs(nk,ids);
    const isV2 = Number(hero.formula_version) === 2;
    return economyCampaignReadHeroInputs({version:1,hero_id:heroId,profile_version:profileObject.version,heroes_version:heroesObject.version,
        user_level:profile.level,hero_level:selected[0].level,main_element:profile.main_element===undefined?null:profile.main_element,
        element_affinities:profile.element_affinities,root_levels:profile.elements===undefined?null:profile.elements,
        leveling:{max_user_level:levels.max_user_level,max_hero_level:levels.max_hero_level,
            user_exp_required:levels.user_exp_required,hero_exp_required:levels.hero_exp_required},
        definition:{element:hero.element,auto_basic_attack:hero.auto_basic_attack,basic_attack_range:hero.basic_attack_range,
            attributes:economyHeroDecode(hero.attributes),level_up_stats:economyHeroDecode(hero.level_up_stats),...economyHeroBalanceFields(hero.balance_x),
            ...(isV2 ? {formula_version:2,balance_stats:economyHeroDecode(hero.balance_stats),combat_rates:economyHeroDecode(hero.combat_rates)} : {}),
            starting_skills:starting,skill_pool:pool},skills:normalized});
}
function economyCampaignReadEquipmentInputs(input:unknown):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input)));
    economyHeroKeys(data,data.version===2?['version','inventory_version','rules','equipped','skills']:['version','inventory_version','rules','equipped']);
    if((data.version!==1&&data.version!==2)||data.inventory_version==='*')throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    economyCampaignText(data.inventory_version,128,'MATCH_EQUIPMENT_INPUTS_INVALID');
    const rules=economyHeroObject(data.rules);
    economyHeroKeys(rules,['max_equipped_talismans','durability_tiers','default_durability_loss_win','default_durability_loss_loss']);
    if(rules.max_equipped_talismans!==1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    for(const key of ['default_durability_loss_win','default_durability_loss_loss'])economyCampaignNumber(rules[key],0,100,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
    if(rules.durability_tiers!==null&&(!Array.isArray(rules.durability_tiers)||!rules.durability_tiers.length||rules.durability_tiers.length>16))throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    let previous=-1;
    for(const value of (rules.durability_tiers===null?[]:rules.durability_tiers as unknown[])){
        const tier=economyHeroObject(value);economyHeroKeys(tier,['max','factor']);
        const max=economyCampaignNumber(tier.max,0,100,false,'MATCH_EQUIPMENT_INPUTS_INVALID');
        if(max<=previous)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');previous=max;
        economyCampaignNumber(tier.factor,0,1,false,'MATCH_EQUIPMENT_INPUTS_INVALID');
    }
    if((rules.durability_tiers!==null&&previous!==100)||!Array.isArray(data.equipped)||data.equipped.length>1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    for(const value of data.equipped){
        const item=economyHeroObject(value);
        economyHeroKeys(item,['instance_id','item_id','quantity','level','durability','skill_id','max_battle_uses',
            'current_stats','base_rolled_stats','definition']);
        economyCampaignText(item.instance_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');economyCampaignText(item.item_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');
        if(!/^talisman_[0-9]+$/.test(String(item.item_id))||item.quantity!==1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        const def=economyHeroObject(item.definition);
        economyHeroKeys(def,['element','skill_id','max_level','max_durability','max_battle_uses','durability_cost_per_cast',
            'durability_cost_per_battle','base_stats','stat_growth']);
        if(typeof def.element!=='string'||['neutral','metal','wood','water','fire','earth','thunder'].indexOf(def.element)<0)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        economyCampaignText(def.skill_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');
        const cap=economyCampaignNumber(def.max_level,1,1000,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
        const durability=economyCampaignNumber(def.max_durability,1,100,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
        economyCampaignNumber(item.level,1,cap,true,'MATCH_EQUIPMENT_INPUTS_INVALID');economyCampaignNumber(item.durability,0,durability,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
        for(const key of ['max_battle_uses','durability_cost_per_cast','durability_cost_per_battle'])economyCampaignNumber(def[key],0,10000,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
        if(item.skill_id!==null&&item.skill_id!==def.skill_id)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        if(item.max_battle_uses!==null&&item.max_battle_uses!==def.max_battle_uses)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        for(const key of ['current_stats','base_rolled_stats'])if(item[key]!==null)economyHeroNumericMap(item[key]);
        economyHeroNumericMap(def.base_stats);economyHeroNumericMap(def.stat_growth);
    }
    if(data.version===2){
        const ids=data.equipped.map(value=>String(economyHeroObject(economyHeroObject(value).definition).skill_id));
        economyCampaignValidateSkills(data.skills,ids);
    }
    return data;
}
function economyCampaignTalismanProjection(input:unknown,preValidated:boolean=false):Record<string,unknown>|null {
    const equipment=preValidated?(input as Record<string,unknown>):economyCampaignReadEquipmentInputs(input);
    const item=(equipment.equipped as Record<string,unknown>[])[0];
    if(!item)return null;
    const definition=economyHeroObject(item.definition);
    return {instance_id:item.instance_id,item_id:item.item_id,skill_id:definition.skill_id,level:item.level,
        durability:item.durability,max_uses:definition.max_battle_uses,
        durability_cost_per_cast:definition.durability_cost_per_cast,durability_cost_per_battle:definition.durability_cost_per_battle};
}
function economyCampaignDurabilityPlan(input:unknown,runTalisman:unknown,items:unknown,won:boolean,preValidated:boolean=false):{index:number;loss:number;durability:number} {
    const equipment=preValidated?(input as Record<string,unknown>):economyCampaignReadEquipmentInputs(input),projection=economyCampaignTalismanProjection(equipment,true);
    if(typeof won!=='boolean'||!Array.isArray(items)||items.length>2048
        ||economyCampaignJsonIdentity(runTalisman)!==economyCampaignJsonIdentity(projection))throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
    const instances=new Set<string>();let selected=-1;
    for(let index=0;index<items.length;index++){
        const item=economyHeroObject(items[index]);
        if(item.instance_id!==undefined&&item.instance_id!==null){
            if(typeof item.instance_id!=='string'||!item.instance_id.length||instances.has(item.instance_id))throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
            instances.add(item.instance_id);
        }
        if(item.is_equipped===true){if(selected!==-1)throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');selected=index;}
        else if(item.is_equipped!==undefined&&item.is_equipped!==false)throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
    }
    if(projection===null){
        if(selected!==-1)throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
        return {index:-1,loss:0,durability:0};
    }
    const frozen=(equipment.equipped as Record<string,unknown>[])[0],definition=economyHeroObject(frozen.definition);
    if(selected<0)throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
    const current=economyHeroObject(items[selected]);
    if(current.instance_id!==frozen.instance_id||current.item_id!==frozen.item_id||current.quantity!==1||current.level!==frozen.level
        ||(current.skill_id!==undefined&&current.skill_id!==definition.skill_id)
        ||(current.max_battle_uses!==undefined&&current.max_battle_uses!==definition.max_battle_uses)
        ||typeof current.durability!=='number'||!Number.isSafeInteger(current.durability)||current.durability<0
        ||current.durability>Number(definition.max_durability))throw Error('MATCH_EQUIPMENT_STATE_CONFLICT');
    const rules=economyHeroObject(equipment.rules),custom=Number(definition.durability_cost_per_battle);
    const loss=custom>0?(won?custom:custom*2):Number(won?rules.default_durability_loss_win:rules.default_durability_loss_loss);
    return {index:selected,loss,durability:Math.max(0,current.durability-loss)};
}
function economyCampaignEquipmentSelection(userId:string,inventoryObject:nkruntime.StorageObject):Record<string,unknown>[] {
    economyMatchUuid(userId);
    if(!inventoryObject||inventoryObject.userId!==userId||inventoryObject.collection!=='player_inventory'
        ||inventoryObject.key!=='items'||typeof inventoryObject.version!=='string'||!inventoryObject.version.length
        ||inventoryObject.version==='*')throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const inventory=economyHeroObject(inventoryObject.value).items;
    if(!Array.isArray(inventory)||inventory.length>2048)throw Error('MATCH_EQUIPMENT_INPUTS_LIMIT');
    const selected:Record<string,unknown>[]=[],instances=new Set<string>();
    for(const value of inventory){
        const item=economyHeroObject(value);
        if(typeof item.instance_id==='string'){
            if(instances.has(item.instance_id))throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
            instances.add(item.instance_id);
        }
        if(item.is_equipped===true){
            if(selected.length)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');selected.push(item);
        }else if(item.is_equipped!==undefined&&item.is_equipped!==false)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    }
    return selected;
}
function economyCampaignEquipmentInputs(nk:nkruntime.Nakama,userId:string,inventoryObject:nkruntime.StorageObject):Record<string,unknown> {
    const selected=economyCampaignEquipmentSelection(userId,inventoryObject);
    const configRows=nk.sqlQuery("SELECT value->'talisman_system' AS value FROM game_config WHERE key = 'progression' LIMIT 2",[]);
    if(configRows.length!==1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const config=economyHeroObject(configRows[0].value);
    const rules:Record<string,unknown>={};
    for(const key of ['max_equipped_talismans','durability_tiers','default_durability_loss_win','default_durability_loss_loss'])rules[key]=config[key];
    if(config.durability_tiers===undefined)rules.durability_tiers=null;
    const equipped=selected.map(item=>{
        economyCampaignText(item.item_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');
        if(item.instance_id===undefined||item.level===undefined||item.durability===undefined)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        if(!/^talisman_[0-9]+$/.test(String(item.item_id)))throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        const rows=nk.sqlQuery("SELECT id,attributes FROM game_items WHERE id=$1 AND category='talisman' LIMIT 2",[item.item_id]);
        if(rows.length!==1||rows[0].id!==item.item_id)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        const attrs=economyHeroObject(rows[0].attributes),definition:Record<string,unknown>={};
        for(const key of ['element','skill_id','max_level','max_durability','max_battle_uses','durability_cost_per_cast',
            'durability_cost_per_battle','base_stats','stat_growth'])definition[key]=attrs[key];
        return {instance_id:item.instance_id,item_id:item.item_id,quantity:item.quantity,level:item.level,durability:item.durability,
            skill_id:item.skill_id===undefined?null:item.skill_id,max_battle_uses:item.max_battle_uses===undefined?null:item.max_battle_uses,
            current_stats:item.current_stats===undefined?null:economyHeroDecode(item.current_stats),
            base_rolled_stats:item.base_rolled_stats===undefined?null:economyHeroDecode(item.base_rolled_stats),definition};
    });
    const skills=economyCampaignSkillInputs(nk,equipped.map(item=>String(item.definition.skill_id)));
    return economyCampaignReadEquipmentInputs({version:2,inventory_version:inventoryObject.version,rules,equipped,skills});
}
function economyCampaignReadCombatRules(input:unknown):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input)));
    economyHeroKeys(data,['version','kernel','combat_speed','element_combat']);
    if(data.version!==1||data.kernel!=='C240-v1')throw Error('MATCH_COMBAT_RULES_INVALID');
    const speed=economyHeroObject(data.combat_speed);
    economyHeroKeys(speed,['version','hero_unit','enemy_source_unit','reference_spd','skill_flight_enabled']);
    if((speed.version!==1&&speed.version!==2)||speed.hero_unit!=='spd_points'||speed.enemy_source_unit!==(speed.version===2?'spd_points':'attacks_per_second')
        ||speed.reference_spd!==100||speed.skill_flight_enabled!==false)throw Error('MATCH_COMBAT_RULES_INVALID');
    const elements=['metal','wood','water','fire','earth'],element=economyHeroObject(data.element_combat);
    economyHeroKeys(element,['ruleset_version','supported_elements','affinity_resistance_ratio','modifier_floor_pct',
        'talisman_resistance_cap_pct','matchup_modifier_pct','root_levels']);
    if(element.ruleset_version!==2||!Array.isArray(element.supported_elements)
        ||element.supported_elements.length!==5||elements.some(id=>(element.supported_elements as unknown[]).filter(x=>x===id).length!==1))
        throw Error('MATCH_COMBAT_RULES_INVALID');
    economyCampaignNumber(element.affinity_resistance_ratio,0,Number.MAX_SAFE_INTEGER);
    economyCampaignNumber(element.modifier_floor_pct,-100,Number.MAX_SAFE_INTEGER);
    economyCampaignNumber(element.talisman_resistance_cap_pct,0,100);
    const matrix=economyHeroObject(element.matchup_modifier_pct);economyHeroKeys(matrix,elements);
    for(const id of elements){
        const row=economyHeroObject(matrix[id]);economyHeroKeys(row,elements);
        for(const target of elements)economyCampaignNumber(row[target],-100,Number.MAX_SAFE_INTEGER);
    }
    const roots=economyHeroObject(element.root_levels),ids=Object.keys(roots);
    if(ids.length>32||elements.some(id=>ids.indexOf(id)<0))throw Error('MATCH_COMBAT_RULES_INVALID');
    for(const id of ids){
        if(!/^[a-z][a-z0-9_]{0,63}$/.test(id))throw Error('MATCH_COMBAT_RULES_INVALID');
        const levels=economyHeroObject(roots[id]),keys=Object.keys(levels);
        if(!keys.length||levels['0']!==0)throw Error('MATCH_COMBAT_RULES_INVALID');
        for(let i=0;i<keys.length;i++){
            if(!Object.prototype.hasOwnProperty.call(levels,String(i)))throw Error('MATCH_COMBAT_RULES_INVALID');
            economyCampaignNumber(levels[String(i)],0,Number.MAX_SAFE_INTEGER);
        }
    }
    return data;
}
function economyCampaignCombatRules(preparedProgression:unknown):Record<string,unknown> {
    const progression=economyHeroObject(preparedProgression),source=economyHeroObject(progression.element_combat);
    const element:Record<string,unknown>={};
    for(const key of ['ruleset_version','supported_elements','affinity_resistance_ratio','modifier_floor_pct',
        'talisman_resistance_cap_pct','matchup_modifier_pct','root_levels'])element[key]=source[key];
    return economyCampaignReadCombatRules({version:1,kernel:'C240-v1',combat_speed:progression.combat_speed,element_combat:element});
}
function economyCampaignReadLawInputs(input:unknown):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input)));
    economyHeroKeys(data,['version','profile_version','user_level','unlock_level','max_level','state','active']);
    if(data.version!==1||data.profile_version==='*')throw Error('MATCH_LAW_INPUTS_INVALID');
    economyCampaignText(data.profile_version,128);
    const user=economyCampaignNumber(data.user_level,1,Number.MAX_SAFE_INTEGER,true);
    const unlock=economyCampaignNumber(data.unlock_level,1,500,true),max=economyCampaignNumber(data.max_level,1,100,true);
    let level=0;
    if(data.state!==null){
        const state=economyHeroObject(data.state);economyHeroKeys(state,['level','revision']);
        level=economyCampaignNumber(state.level,0,max,true);economyCampaignNumber(state.revision,0,Number.MAX_SAFE_INTEGER,true);
    }
    if(user>=unlock&&level===0)throw Error('MATCH_LAW_STATE_INVALID');
    if(user<unlock){if(data.active!==null)throw Error('MATCH_LAW_INPUTS_INVALID');}
    else {
        const active=economyHeroObject(data.active);economyHeroKeys(active,['level','aura_id','stats']);
        if(active.level!==level||TL_VALID_AURAS.indexOf(String(active.aura_id))<0)throw Error('MATCH_LAW_INPUTS_INVALID');
        const stats=economyHeroObject(active.stats),baseKeys=['persistent_damage_reduction','dot_damage_reduction','control_duration_reduction'];
        const hasCrit=stats.crit_rate!==undefined||stats.crit_damage!==undefined;
        economyHeroKeys(stats,hasCrit?baseKeys.concat(['crit_rate','crit_damage']):baseKeys);
        for(const key of baseKeys)economyCampaignNumber(stats[key],0,.95);
        if(hasCrit){economyCampaignNumber(stats.crit_rate,0,1.0);economyCampaignNumber(stats.crit_damage,0,5.0);}
    }
    return data;
}
function economyCampaignLawInputs(profile:nkruntime.StorageObject,config:unknown):Record<string,unknown> {
    if(!profile||profile.collection!=='player_profiles'||profile.key!=='main')throw Error('MATCH_LAW_INPUTS_INVALID');
    const value=economyHeroObject(profile.value),rules=economyHeroObject(config),raw=value.than_luan;
    const state=raw===undefined?null:economyHeroObject(raw);
    const selected=economyHeroObject(thanLuanBattleSnapshot(value,rules));
    return economyCampaignReadLawInputs({version:1,profile_version:profile.version,user_level:value.level,
        unlock_level:rules.unlock_level,max_level:rules.max_level,state:state===null?null:{level:state.level,revision:state.revision},
        active:Object.keys(selected).length?{level:selected.level,aura_id:selected.aura_id,stats:selected.stats}:null});
}
function economyCampaignLoadoutInputs(nk:nkruntime.Nakama,userId:string,heroId:string,
    profile:nkruntime.StorageObject,heroes:nkruntime.StorageObject,inventory:nkruntime.StorageObject):Record<string,unknown> {
    economyMatchUuid(userId);economyCampaignText(heroId,160);
    const selected=economyCampaignEquipmentSelection(userId,inventory);
    const itemId=selected.length?economyCampaignText(selected[0].item_id,160):null;
    const rows=nk.sqlQuery(`WITH hero AS MATERIALIZED (
        SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,formula_version,balance_stats,combat_rates,starting_skills,skill_pool
        FROM game_heroes WHERE id=$1 LIMIT 2
    ), item AS MATERIALIZED (
        SELECT id,attributes FROM game_items WHERE id=$2 AND category='talisman' LIMIT 2
    ), skill_ids AS (
        SELECT jsonb_array_elements_text(skill_pool) AS id FROM hero
        UNION SELECT 'hero_basic_attack' FROM hero WHERE auto_basic_attack=true
        UNION SELECT attributes->>'skill_id' FROM item
    ), skills AS (
        SELECT id,element,skill_class,activation,skill_type,hero_level_unlock,criteria_unlock,cast_config,levels
        FROM game_skills WHERE id IN(SELECT id FROM skill_ids) ORDER BY id LIMIT 66
    ), law_config AS (
        SELECT unlock_level,max_level,charm_item_id,charm_multiplier FROM game_than_luan_config WHERE id='default' LIMIT 2
    ), law_levels AS (
        ${TL_LEVELS_SQL} LIMIT 101
    ), config AS (
        SELECT jsonb_build_object('persistent_leveling',value->'persistent_leveling',
            'combat_speed',value->'combat_speed','element_combat',value->'element_combat','talisman_system',
            jsonb_build_object('max_equipped_talismans',value#>'{talisman_system,max_equipped_talismans}',
                'durability_tiers',value#>'{talisman_system,durability_tiers}',
                'default_durability_loss_win',value#>'{talisman_system,default_durability_loss_win}',
                'default_durability_loss_loss',value#>'{talisman_system,default_durability_loss_loss}')) AS value
        FROM game_config WHERE key='progression' LIMIT 2
    ), roots AS (
        SELECT r.id,r.display_name,r.description,r.icon_id,r.max_level,r.active,r.sort_order,
            r.material_prefix,r.amplification_multiplier,r.use_template,
            COALESCE((SELECT jsonb_agg(l) FROM (
                SELECT level,gold_cost::TEXT,success_rate_bps,materials,attributes
                FROM game_spirit_root_levels WHERE root_id=r.id ORDER BY level LIMIT 101
            ) l),'[]'::jsonb) AS levels
        FROM game_spirit_roots r ORDER BY r.sort_order,r.id LIMIT 33
    ), templates AS (
        SELECT level,gold_cost::TEXT,success_rate_bps,base_amplification_pct,materials
        FROM game_spirit_root_level_templates ORDER BY level ASC LIMIT 101
    ), captured AS MATERIALIZED (SELECT jsonb_build_object(
        'heroes',COALESCE((SELECT jsonb_agg(h) FROM hero h),'[]'::jsonb),
        'items',COALESCE((SELECT jsonb_agg(i) FROM item i),'[]'::jsonb),
        'skills',COALESCE((SELECT jsonb_agg(s) FROM skills s),'[]'::jsonb),
        'config',COALESCE((SELECT jsonb_agg(c) FROM config c),'[]'::jsonb),
        'roots',COALESCE((SELECT jsonb_agg(r) FROM roots r),'[]'::jsonb),
        'templates',COALESCE((SELECT jsonb_agg(t) FROM templates t),'[]'::jsonb),
        'law_config',COALESCE((SELECT jsonb_agg(c) FROM law_config c),'[]'::jsonb),
        'law_levels',COALESCE((SELECT jsonb_agg(l) FROM law_levels l),'[]'::jsonb))::TEXT AS catalog_text
    ), measured AS MATERIALIZED (
        SELECT catalog_text,octet_length(catalog_text)>262144 AS catalog_limit FROM captured
    )
        SELECT CASE WHEN catalog_limit THEN NULL ELSE catalog_text END AS catalog,
            catalog_limit FROM measured`,[heroId,itemId]);
    if(rows.length!==1)throw Error('MATCH_LOADOUT_CATALOG_INVALID');
    if(rows[0].catalog_limit===true)throw Error('MATCH_LOADOUT_CATALOG_LIMIT');
    const encoded=rows[0].catalog;
    // PostgreSQL measures the exact UTF-8 text returned by this statement.
    const wireText=typeof encoded==='string'&&rows[0].catalog_limit===false;
    const catalog=economyHeroObject(encoded);
    if(!wireText&&economyCampaignJsonSize(catalog)>262144)throw Error('MATCH_LOADOUT_CATALOG_LIMIT');
    economyHeroKeys(catalog,['heroes','items','skills','config','roots','templates','law_config','law_levels']);
    for(const key of ['heroes','items','skills','config','roots','templates','law_config','law_levels']){
        const entries=catalog[key];
        const limit=key==='skills'?65:key==='roots'?32:key==='templates'||key==='law_levels'?100:1;
        if(!Array.isArray(entries)||entries.length>limit)throw Error('MATCH_LOADOUT_CATALOG_INVALID');
        for(const row of entries)economyHeroObject(row);
    }
    if(!(catalog.law_config as unknown[]).length||!(catalog.law_levels as unknown[]).length)throw Error('MATCH_LAW_INPUTS_INVALID');
    for(const row of catalog.roots as Record<string,unknown>[]){
        if(!Array.isArray(row.levels)||row.levels.length>100)throw Error('MATCH_LOADOUT_CATALOG_INVALID');
    }
    const readOnly={sqlQuery:(sql:string,params:unknown[])=>{
        const query=sql.replace(/\s+/g,' ').trim();
        if(query==="SELECT to_regclass('game_than_luan_config') AS cfg_tbl, to_regclass('game_than_luan_levels') AS lvl_tbl"&&params.length===0)
            return [{cfg_tbl:'game_than_luan_config',lvl_tbl:'game_than_luan_levels'}];
        if(query==="SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id = 'default'"&&params.length===0)
            return catalog.law_config as Record<string,unknown>[];
        if(query===TL_LEVELS_SQL&&params.length===0)
            return catalog.law_levels as Record<string,unknown>[];
        if(query==='SELECT level, gold_cost::TEXT, success_rate_bps, base_amplification_pct, materials FROM game_spirit_root_level_templates ORDER BY level ASC'
            &&params.length===0)return catalog.templates as Record<string,unknown>[];
        if(query===`SELECT r.id,r.display_name,r.description,r.icon_id,r.max_level,r.active,r.sort_order, r.material_prefix,r.amplification_multiplier,r.use_template, COALESCE(jsonb_agg(jsonb_build_object('level',l.level,'gold_cost',l.gold_cost::TEXT, 'success_rate_bps',l.success_rate_bps,'materials',l.materials,'attributes',l.attributes) ORDER BY l.level) FILTER(WHERE l.level IS NOT NULL),'[]'::jsonb) AS levels FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l ON l.root_id=r.id WHERE ($1='' OR r.id=$1) GROUP BY r.id ORDER BY r.sort_order,r.id`
            &&params.length===1&&params[0]==='')return catalog.roots as Record<string,unknown>[];
        if(query===PERSISTENT_LEVELING_SQL&&params.length===0)return catalog.config as Record<string,unknown>[];
        if(query==="SELECT value->'talisman_system' AS value FROM game_config WHERE key = 'progression' LIMIT 2"&&params.length===0)
            return (catalog.config as Record<string,unknown>[]).map(row=>({value:economyHeroObject(row.value).talisman_system}));
        if((query==='SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,starting_skills,skill_pool FROM game_heroes WHERE id=$1 LIMIT 2'
            || query==='SELECT id,element,auto_basic_attack,basic_attack_range,attributes,level_up_stats,balance_x,formula_version,balance_stats,combat_rates,starting_skills,skill_pool FROM game_heroes WHERE id=$1 LIMIT 2')
            &&params.length===1&&params[0]===heroId)return catalog.heroes as Record<string,unknown>[];
        if(query==="SELECT id,attributes FROM game_items WHERE id=$1 AND category='talisman' LIMIT 2"
            &&params.length===1&&params[0]===itemId)return catalog.items as Record<string,unknown>[];
        if(query==='SELECT id,element,skill_class,activation,skill_type,hero_level_unlock,criteria_unlock,cast_config,levels FROM game_skills WHERE id IN(SELECT jsonb_array_elements_text($1::jsonb)) ORDER BY id LIMIT 65'
            &&params.length===1){
            const ids=economyHeroIds(params[0]);
            return (catalog.skills as Record<string,unknown>[]).filter(row=>ids.indexOf(String(row.id))>=0);
        }
        throw Error('MATCH_LOADOUT_QUERY_INVALID');
    }} as unknown as nkruntime.Nakama;
    const heroInputs=economyCampaignHeroInputs(readOnly,userId,heroId,profile,heroes);
    const equipmentInputs=economyCampaignEquipmentInputs(readOnly,userId,inventory);
    const prepared=srOverlayProgression(readOnly,economyHeroObject((catalog.config as Record<string,unknown>[])[0].value));
    const combatRules=economyCampaignCombatRules(prepared);
    if(heroInputs.root_levels!==null){
        const playerRoots=economyHeroObject(heroInputs.root_levels),levels=economyHeroObject(economyHeroObject(combatRules.element_combat).root_levels);
        for(const id of Object.keys(playerRoots)){
            const root=levels[id];
            if(!root||!Object.prototype.hasOwnProperty.call(root,String(playerRoots[id])))throw Error('MATCH_LOADOUT_CATALOG_INVALID');
        }
    }
    const lawInputs=economyCampaignLawInputs(profile,thanLuanConfig(readOnly));
    return {version:3,source_versions:{player_heroes:heroes.version,player_inventory:inventory.version},
        hero_inputs:heroInputs,equipment_inputs:equipmentInputs,combat_rules:combatRules,law_inputs:lawInputs};
}
function economyWaveNativeRefs(value:unknown,atlas:Record<string,unknown>,ids:Set<string>,depth:number=0,budget={nodes:0}):void {
    if(++budget.nodes>10000||depth>16)throw Error('MATCH_WAVE_INPUTS_LIMIT');
    if(Array.isArray(value)){for(const row of value)economyWaveNativeRefs(row,atlas,ids,depth+1,budget);return;}
    if(!value||typeof value!=='object')return;
    const object=value as Record<string,unknown>;
    if(object.skill_id!==undefined){
        const id=economyCampaignText(object.skill_id,160),skill=economyHeroObject(atlas[id]);
        if(!Array.isArray(skill.levels)||!skill.levels.some(row=>economyHeroObject(row).level===object.level))throw Error('MATCH_WAVE_INPUTS_INVALID');
        ids.add(id);
    }
    for(const key of Object.keys(object))economyWaveNativeRefs(object[key],atlas,ids,depth+1,budget);
}
function economyWaveNeededLevels(value:unknown,needed:Map<string,Set<number>|null>,depth:number=0):void {
    if(depth>16||value===null||typeof value!=='object')return;
    if(Array.isArray(value)){
        for(const child of value)economyWaveNeededLevels(child,needed,depth+1);
        return;
    }
    const object=value as Record<string,unknown>;
    if(typeof object.skill_id==='string'){
        const id=object.skill_id;
        if(!Number.isInteger(object.level)||Number(object.level)<1)needed.set(id,null);
        else if(needed.get(id)!==null){
            if(!needed.has(id))needed.set(id,new Set<number>());
            (needed.get(id) as Set<number>).add(Number(object.level));
        }
    }
    for(const child of Object.values(object))economyWaveNeededLevels(child,needed,depth+1);
}
function economyCampaignResolveWave(doc:any,framework:any,difficulty:string,seed:number,version:string):any {
    if(doc?.stage_rules?.stage_designer_version===1)return campaignResolve(doc,framework,difficulty,seed,version);
    if(!['normal','epic','legend'].includes(difficulty)
        ||!Number.isInteger(seed)||seed<0||seed>4294967295||!EC_ID.test(doc?.id||'')||!EC_ID.test(doc?.arc_id||'')
        ||typeof doc?.display_name!=='string'||!Array.isArray(doc?.waves)||!doc.waves.length||doc.waves.length>100)
        throw Error('MATCH_WAVE_INPUTS_INVALID');
    if(doc?.stage_rules?.enemy_framework_version!==2){
        let total_count=0,total_exp=0;
        for(const wave of doc.waves){
            if(!ecObject(wave)||!Array.isArray(wave.entries)||!wave.entries.length||wave.entries.length>100)throw Error('MATCH_WAVE_INPUTS_INVALID');
            for(const entry of wave.entries){
                if(!ecObject(entry)||typeof entry.enemy_id!=='string'||!entry.enemy_id.length||entry.enemy_id.length>128)throw Error('MATCH_WAVE_INPUTS_INVALID');
                const count=Number(entry.count);
                if(!Number.isSafeInteger(count)||count<0||count>10000)throw Error('MATCH_WAVE_INPUTS_INVALID');
                const rawExp=entry.exp!==undefined?entry.exp:entry.modifiers?.exp;
                const exp=rawExp===undefined?0:Number(rawExp);
                if(!Number.isSafeInteger(exp)||exp<0)throw Error('MATCH_WAVE_INPUTS_INVALID');
                total_count+=count;total_exp+=count*exp;
            }
        }
        if(total_count>10000||!Number.isSafeInteger(total_exp))throw Error('MATCH_WAVE_INPUTS_LIMIT');
        return {version:3,compat_version:1,stage_id:doc.id,difficulty_id:difficulty,content_version:version,seed,stage:ecCopy(doc),total_count,total_exp};
    }
    let total_count=0,total_exp=0;
    for(const wave of doc.waves){
        if(!ecObject(wave)||!Array.isArray(wave.entries)||!wave.entries.length||wave.entries.length>100)throw Error('MATCH_WAVE_INPUTS_INVALID');
        for(const entry of wave.entries){
            if(!ecObject(entry)||!ecObject(entry.difficulty_overrides||{}))throw Error('MATCH_WAVE_INPUTS_INVALID');
            for(const mode of ['normal','epic','legend']){
                const override=(entry.difficulty_overrides||{})[mode]||{};
                if(!ecObject(override)||Object.keys(override).some(k=>!['level','skills','skills_by_element','loadout_template_id','passive_ids'].includes(k)))throw Error('MATCH_WAVE_INPUTS_INVALID');
                if(['skills','skills_by_element','loadout_template_id'].filter(key=>Object.prototype.hasOwnProperty.call(override,key)).length>1)throw Error('MATCH_WAVE_INPUTS_INVALID');
                if(ecValidateEntry(ecEffectiveEntry(entry,override),framework,doc))throw Error('MATCH_WAVE_INPUTS_INVALID');
            }
            if(!Number.isSafeInteger(entry.exp)||entry.exp<0)throw Error('MATCH_WAVE_INPUTS_INVALID');
            total_count+=entry.count;total_exp+=entry.count*entry.exp;
        }
    }
    if(total_count>10000||!Number.isSafeInteger(total_exp))throw Error('MATCH_WAVE_INPUTS_LIMIT');
    return {version:2,stage_id:doc.id,difficulty_id:difficulty,content_version:version,seed,stage:ecCopy(doc),total_count,total_exp};
}
function economyCampaignReadWaveInputs(input:unknown):Record<string,unknown> {
    try {
        const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input,1048576),{bytes:1048576,nodes:200000,depth:16,array:10000}));
        economyHeroKeys(data,['version','run_id','stage_id','difficulty_id','content_version','seed','document','framework','total_count','total_exp']);
        if(data.version!==1||data.seed!==campaignPlanSeed(economyMatchUuid(data.run_id)))throw Error('MATCH_WAVE_INPUTS_INVALID');
        economyCampaignText(data.stage_id,128);economyCampaignText(data.content_version,128);
        const doc=economyHeroObject(data.document),framework=economyHeroObject(data.framework);
        if(doc.id!==data.stage_id||['normal','epic','legend'].indexOf(String(data.difficulty_id))<0)throw Error('MATCH_WAVE_INPUTS_INVALID');
        for(const pair of [['species',64],['skill_atlas',128],['loadout_templates',64]]){
            if(Object.keys(economyHeroObject(framework[String(pair[0])])).length>Number(pair[1]))throw Error('MATCH_WAVE_INPUTS_LIMIT');
        }
        for(const key of ['native_defaults','enemy_skill_bindings'])economyWaveNativeRefs(framework[key],economyHeroObject(framework.skill_atlas),new Set<string>());
        const plan=economyCampaignResolveWave(doc,framework,String(data.difficulty_id),Number(data.seed),String(data.content_version));
        if(data.total_count!==plan.total_count||data.total_exp!==plan.total_exp)throw Error('MATCH_WAVE_INPUTS_INVALID');
        economyCampaignNumber(data.total_count,1,10000,true);economyCampaignNumber(data.total_exp,0,Number.MAX_SAFE_INTEGER,true);
        return data;
    } catch(error){
        throw Error(String(error).indexOf('LIMIT')>=0?'MATCH_WAVE_INPUTS_LIMIT':'MATCH_WAVE_INPUTS_INVALID');
    }
}
function economyCampaignWaveInputs(document:unknown,frameworkInput:unknown,difficulty:string,runId:string,contentVersion:string):Record<string,unknown> {
    const doc=economyHeroObject(document),framework=economyHeroObject(frameworkInput);
    economyMatchUuid(runId);economyCampaignText(contentVersion,128);
    if(economyCampaignJsonSize(doc)>1048576)throw Error('MATCH_WAVE_INPUTS_LIMIT');
    const seed=campaignPlanSeed(runId),plan=economyCampaignResolveWave(doc,framework,difficulty,seed,contentVersion);
    if(plan.compat_version===1){
        const compatSelected:Record<string,unknown>={catalog_version:framework.catalog_version,compat_version:1,species:{},skill_atlas:{},loadout_templates:{}};
        return economyCampaignReadWaveInputs({version:1,run_id:runId,stage_id:doc.id,difficulty_id:difficulty,
            content_version:contentVersion,seed,document:doc,framework:compatSelected,total_count:plan.total_count,total_exp:plan.total_exp});
    }
    // Validate the authored document in every mode above, then freeze only the
    // effective entries for this run. The discarded branches cannot affect its
    // spawn plan, settlement counters or immutable replay evidence.
    const frozenDoc=ecCopy(doc);
    const frozenTemplates:Record<string,unknown>={};
    if(frozenDoc.stage_rules?.stage_designer_version!==1){
        for(const wave of frozenDoc.waves){
            wave.entries=wave.entries.map((entry:any)=>{
                const effective=ecEffectiveEntry(entry,(entry.difficulty_overrides||{})[difficulty]||{});
                delete effective.difficulty_overrides;
                return effective;
            });
        }
        const frozenPlan=economyCampaignResolveWave(frozenDoc,framework,difficulty,seed,contentVersion);
        if(frozenPlan.total_count!==plan.total_count||frozenPlan.total_exp!==plan.total_exp)
            throw Error('MATCH_WAVE_INPUTS_INVALID');
        if(frozenDoc.stage_rules?.enemy_framework_version===2){
            const repeated=new Map<string,number>(),references=new Map<string,string>();
            for(const wave of frozenDoc.waves)for(const entry of wave.entries){
                if(!Array.isArray(entry.skills)||!Array.isArray(entry.elements)||entry.elements.length!==1||entry.random_elements)continue;
                const identity=JSON.stringify([entry.elements[0],entry.skills]);
                repeated.set(identity,(repeated.get(identity)||0)+1);
            }
            for(const wave of frozenDoc.waves)for(const entry of wave.entries){
                if(!Array.isArray(entry.skills)||!Array.isArray(entry.elements)||entry.elements.length!==1||entry.random_elements)continue;
                const identity=JSON.stringify([entry.elements[0],entry.skills]);
                if((repeated.get(identity)||0)<2)continue;
                let id=references.get(identity);
                if(!id){
                    id='frozen_loadout_'+(references.size+1);
                    if((framework.loadout_templates||{})[id]!==undefined||references.size>=64)continue;
                    references.set(identity,id);
                    frozenTemplates[id]={[entry.elements[0]]:entry.skills};
                }
                delete entry.skills;
                entry.loadout_template_id=id;
            }
            // Also deduplicate repeated inline skills_by_element loadouts across waves.
            const repeatedSbe=new Map<string,number>(),refsSbe=new Map<string,string>();
            for(const wave of frozenDoc.waves)for(const entry of wave.entries){
                if(!entry.skills_by_element||typeof entry.skills_by_element!=='object'||Array.isArray(entry.skills_by_element)||entry.loadout_template_id)continue;
                const identity=JSON.stringify(entry.skills_by_element);
                repeatedSbe.set(identity,(repeatedSbe.get(identity)||0)+1);
            }
            let totalFrozen=references.size;
            for(const wave of frozenDoc.waves)for(const entry of wave.entries){
                if(!entry.skills_by_element||typeof entry.skills_by_element!=='object'||Array.isArray(entry.skills_by_element)||entry.loadout_template_id)continue;
                const identity=JSON.stringify(entry.skills_by_element);
                if((repeatedSbe.get(identity)||0)<2)continue;
                let id=refsSbe.get(identity);
                if(!id){
                    if(totalFrozen>=64)continue;
                    id='frozen_loadout_sbe_'+(refsSbe.size+1);
                    if((framework.loadout_templates||{})[id]!==undefined||frozenTemplates[id]!==undefined)continue;
                    refsSbe.set(identity,id);
                    frozenTemplates[id]=entry.skills_by_element;
                    totalFrozen++;
                }
                delete entry.skills_by_element;
                entry.loadout_template_id=id;
            }
        }
    }
    const species=new Set<string>(),skills=new Set<string>(),templates=new Set<string>();
    const atlas=economyHeroObject(framework.skill_atlas),pool=Object.assign({},economyHeroObject(framework.loadout_templates||{}),frozenTemplates);
    for(const wave of frozenDoc.waves as Record<string,unknown>[])for(const entry of wave.entries as Record<string,unknown>[]){
        species.add(String(entry.species_id));
        const overrides=economyHeroObject(entry.difficulty_overrides||{});
        for(const mode of frozenDoc.stage_rules?.stage_designer_version===1?['normal','epic','legend']:[difficulty]){
            const effective=ecEffectiveEntry(entry,overrides[mode]||{});
            let branches:unknown[];
            if(effective.loadout_template_id){
                const id=String(effective.loadout_template_id);templates.add(id);branches=Object.values(economyHeroObject(pool[id]));
            }else if(effective.skills_by_element)branches=Object.values(economyHeroObject(effective.skills_by_element));
            else branches=[effective.skills];
            for(const refs of branches){
                if(!Array.isArray(refs))throw Error('MATCH_WAVE_INPUTS_INVALID');
                for(const ref of refs)skills.add(economyCampaignText(economyHeroObject(ref).skill_id,160));
            }
        }
    }
    const selected:Record<string,unknown>=Object.assign({},framework,{species:{},skill_atlas:{},loadout_templates:{}});
    for(const id of Array.from(species).sort())(selected.species as Record<string,unknown>)[id]=economyHeroObject(framework.species)[id];
    if(framework.enemy_skill_bindings!==undefined){
        const keys=new Set<string>(Array.from(species));
        for(const row of Object.values(selected.species as Record<string,unknown>)){
            const data=economyHeroObject(row);if(typeof data.visual_definition_id==='string')keys.add(data.visual_definition_id);
            if(Array.isArray(data.presentation_variants))for(const id of data.presentation_variants)keys.add(String(id));
        }
        const bindings=economyHeroObject(framework.enemy_skill_bindings),kept:Record<string,unknown>={};
        for(const key of Object.keys(bindings))if(keys.has(key))kept[key]=bindings[key];
        selected.enemy_skill_bindings=kept;
    }
    for(const key of ['native_defaults','enemy_skill_bindings'])economyWaveNativeRefs(selected[key],atlas,skills);
    if(species.size>64||skills.size>128||templates.size>64)throw Error('MATCH_WAVE_INPUTS_LIMIT');
    for(const id of Array.from(skills).sort())(selected.skill_atlas as Record<string,unknown>)[id]=atlas[id];
    for(const id of Array.from(templates).sort())(selected.loadout_templates as Record<string,unknown>)[id]=pool[id];
    if(frozenDoc.stage_rules?.enemy_framework_version===2&&frozenDoc.stage_rules?.stage_designer_version!==1){
        const needed=new Map<string,Set<number>|null>();
        economyWaveNeededLevels(frozenDoc,needed);
        economyWaveNeededLevels(selected.loadout_templates,needed);
        economyWaveNeededLevels(selected.native_defaults,needed);
        economyWaveNeededLevels(selected.enemy_skill_bindings,needed);
        economyWaveNeededLevels(selected.species,needed);
        for(const id of skills){
            const required=needed.get(id),definition=economyHeroObject(atlas[id]);
            if(required instanceof Set&&required.size>0&&Array.isArray(definition.levels))
                (selected.skill_atlas as Record<string,unknown>)[id]=Object.assign({},definition,
                    {levels:definition.levels.filter((row:Record<string,unknown>)=>required.has(Number(row.level)))});
        }
    }
    return economyCampaignReadWaveInputs({version:1,run_id:runId,stage_id:doc.id,difficulty_id:difficulty,
        content_version:contentVersion,seed,document:frozenDoc,framework:selected,total_count:plan.total_count,total_exp:plan.total_exp});
}
function combatLevelingValue(input:unknown):{version:number;max_level:number;exp_required:number[]} {
    const rules=economyHeroObject(input);economyHeroKeys(rules,['version','max_level','exp_required']);
    if(rules.version!==1)throw Error('COMBAT_LEVELING_INVALID');
    const max=economyCampaignNumber(rules.max_level,1,500,true),table=rules.exp_required;
    if(!Array.isArray(table)||table.length!==max)throw Error('COMBAT_LEVELING_INVALID');
    for(let i=0;i<table.length;i++){
        economyCampaignNumber(table[i],i===max-1?0:1,Number.MAX_SAFE_INTEGER,true);
        if(i===max-1&&table[i]!==0)throw Error('COMBAT_LEVELING_INVALID');
    }
    return {version:1,max_level:max,exp_required:table.slice()};
}
interface CombatProgressionState {version:number;level:number;exp:number;earned_choices:number;}
function combatProgressionInitial(input:unknown):CombatProgressionState {
    combatLevelingValue(input);
    return {version:1,level:1,exp:0,earned_choices:0};
}
function combatProgressionAdvance(input:unknown,stateInput:unknown,awardInput:unknown):{state:CombatProgressionState;level_gains:number} {
    const rules=combatLevelingValue(input),state=economyHeroObject(stateInput),award=economyHeroObject(awardInput);
    economyHeroKeys(state,['version','level','exp','earned_choices']);economyHeroKeys(award,['exp','direct_levels']);
    if(state.version!==1)throw Error('COMBAT_PROGRESSION_INVALID');
    const before=economyCampaignNumber(state.level,1,rules.max_level,true);
    let level=before,exp=economyCampaignNumber(state.exp,0,Number.MAX_SAFE_INTEGER,true);
    const choices=economyCampaignNumber(state.earned_choices,0,rules.max_level-1,true);
    if(choices!==level-1||(level===rules.max_level?exp!==0:exp>=rules.exp_required[level-1]))throw Error('COMBAT_PROGRESSION_INVALID');
    let remaining=economyCampaignNumber(award.exp,0,Number.MAX_SAFE_INTEGER,true);
    const direct=economyCampaignNumber(award.direct_levels,0,Number.MAX_SAFE_INTEGER,true);
    if(direct>0){level+=Math.min(direct,rules.max_level-level);exp=0;}
    else {
        while(level<rules.max_level&&remaining>0){
            const needed=rules.exp_required[level-1]-exp;
            if(remaining<needed){exp+=remaining;remaining=0;}
            else {remaining-=needed;level++;exp=0;}
        }
        if(level===rules.max_level)exp=0;
    }
    return {state:{version:1,level,exp,earned_choices:choices+level-before},level_gains:level-before};
}
function economyCampaignBoostInputs(input:unknown):Record<string,unknown> {
    const raw=input===undefined?{}:economyHeroObject(input),boosts:Record<string,unknown>={};
    economyHeroKeys(raw,Object.keys(raw).filter(key=>key==='exp'||key==='gold'||key==='privilege_card'));
    for(const key of ['exp','gold']){
        if(raw[key]===undefined||raw[key]===null){boosts[key]=null;continue;}
        const value=economyHeroObject(raw[key]);economyHeroKeys(value,['multiplier','expires_at_ms']);
        boosts[key]={multiplier:economyCampaignNumber(value.multiplier,1,5),expires_at_ms:economyCampaignNumber(value.expires_at_ms,0,Number.MAX_SAFE_INTEGER,true)};
    }
    if(raw.privilege_card!==undefined&&raw.privilege_card!==null){
        const priv=economyHeroObject(raw.privilege_card);
        economyHeroKeys(priv,['expires_at_ms','gold_bonus','exp_bonus']);
        boosts.privilege_card={
            expires_at_ms:economyCampaignNumber(priv.expires_at_ms,0,Number.MAX_SAFE_INTEGER,true),
            gold_bonus:economyCampaignNumber(priv.gold_bonus===undefined?0.2:priv.gold_bonus,0,2),
            exp_bonus:economyCampaignNumber(priv.exp_bonus===undefined?0.1:priv.exp_bonus,0,2),
        };
    }
    return boosts;
}
function economyCampaignReadRoadmap(input:unknown):Record<string,unknown> {
    const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input,196608),{bytes:196608,nodes:50000,depth:5,array:8192}));
    economyHeroKeys(data,['version','arcs','stages','levels']);
    if(data.version!==1||!Array.isArray(data.arcs)||!Array.isArray(data.stages)||!Array.isArray(data.levels)
        ||!data.arcs.length||data.arcs.length>128||!data.stages.length||data.stages.length>2048||data.levels.length>6144)throw Error('MATCH_ROADMAP_INVALID');
    const arcs=new Set<string>(),stages=new Set<string>(),orders=new Set<string>(),pairs=new Set<string>();
    for(const value of data.arcs){
        const row=economyHeroObject(value);economyHeroKeys(row,['id','level_min','sort_order']);
        const id=economyCampaignText(row.id,128);economyCampaignNumber(row.level_min,0,1000,true);
        economyCampaignNumber(row.sort_order,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,true);
        const order=String(row.sort_order);if(arcs.has(id)||orders.has(order))throw Error('MATCH_ROADMAP_INVALID');arcs.add(id);orders.add(order);
    }
    orders.clear();
    for(const value of data.stages){
        const row=economyHeroObject(value);economyHeroKeys(row,['id','arc_id','sort_order']);
        const id=economyCampaignText(row.id,128),arc=economyCampaignText(row.arc_id,128);
        economyCampaignNumber(row.sort_order,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,true);
        const order=JSON.stringify([arc,row.sort_order]);if(!arcs.has(arc)||stages.has(id)||orders.has(order))throw Error('MATCH_ROADMAP_INVALID');stages.add(id);orders.add(order);
    }
    for(const value of data.levels){
        const row=economyHeroObject(value);economyHeroKeys(row,['stage_id','level_id','sort_order']);
        const stage=economyCampaignText(row.stage_id,128),level=economyCampaignText(row.level_id,64);
        economyCampaignNumber(row.sort_order,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,true);
        const pair=JSON.stringify([stage,level]);if(!stages.has(stage)||pairs.has(pair))throw Error('MATCH_ROADMAP_INVALID');pairs.add(pair);
    }
    return data;
}
function economyCampaignRoadmapScope(nk:nkruntime.Nakama,input:unknown,preValidated:boolean=false):{nk:nkruntime.Nakama;roadmap:Record<string,unknown>} {
    const cat = (nk as any).__c277Catalog as C277StaticCatalog | undefined;
    const roadmap = (preValidated && input && typeof input === 'object' ? input : economyCampaignReadRoadmap(input)) as Record<string, unknown>;
    const cacheKey = cat && roadmap === cat.roadmap ? 'cat:' + cat.stamp : '';
    let idx = cacheKey ? (_C277_ROADMAP_SCOPE_MAP.get(cacheKey) as { roadmap: Record<string, unknown>; arcs: Record<string, unknown>[]; arcById: Record<string, Record<string, unknown>>; stages: Record<string, unknown>[]; stagesByArc: Record<string, Record<string, unknown>[]>; stageById: Record<string, Record<string, unknown>>; joined: Record<string, unknown>[] } | undefined) : undefined;
    if (!idx) {
        const textOrder=(a:unknown,b:unknown)=>String(a)<String(b)?-1:String(a)>String(b)?1:0;
        const order=(a:Record<string,unknown>,b:Record<string,unknown>)=>Number(a.sort_order)-Number(b.sort_order)||textOrder(a.id,b.id);
        const arcs=(roadmap.arcs as Record<string,unknown>[]).slice().sort(order);
        const stages=(roadmap.stages as Record<string,unknown>[]).slice().sort(order);
        const levels=roadmap.levels as Record<string,unknown>[];
        const arcById:Record<string,Record<string,unknown>>={},stagesByArc:Record<string,Record<string,unknown>[]>={},stageById:Record<string,Record<string,unknown>>={};
        for(const a of arcs)arcById[String(a.id)]=a;
        for(const s of stages){stageById[String(s.id)]=s;const aid=String(s.arc_id);if(!stagesByArc[aid])stagesByArc[aid]=[];stagesByArc[aid].push(s);}
        const joined:Record<string,unknown>[]=[];
        for(const stage of stages.slice().sort((a,b)=>textOrder(a.arc_id,b.arc_id)||order(a,b))){
            const owned=levels.filter(row=>row.stage_id===stage.id).slice().sort((a,b)=>Number(a.sort_order)-Number(b.sort_order)||textOrder(a.level_id,b.level_id));
            for(const level of owned)joined.push({stage_id:stage.id,arc_id:stage.arc_id,level_id:level.level_id});
        }
        idx={roadmap,arcs,arcById,stages,stagesByArc,stageById,joined};
        if(cacheKey){
            _C277_ROADMAP_SCOPE_MAP.clear();
            _C277_ROADMAP_SCOPE_MAP.set(cacheKey, idx as unknown as Record<string, unknown>);
        }
    }
    const scoped=Object.create(nk) as nkruntime.Nakama;
    const copy=(rows:Record<string,unknown>[])=>rows.map(r=>Object.assign({},r));
    scoped.sqlQuery=(sql:string,params:unknown[]=[])=>{
        if(sql==='SELECT id FROM game_arcs WHERE level_min <= $1 ORDER BY sort_order')return copy(idx!.arcs.filter(row=>Number(row.level_min)<=Number(params[0])).map(row=>({id:row.id})));
        if(sql==='SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order')return copy(idx!.arcs);
        if(sql==='SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order')return copy((idx!.stagesByArc[String(params[0])]||[]).map(row=>({id:row.id})));
        if(sql==='SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1')return copy((idx!.stagesByArc[String(params[0])]||[]).slice(0,1).map(row=>({id:row.id})));
        if(sql==='SELECT arc_id, sort_order FROM game_stages WHERE id = $1'){const s=idx!.stageById[String(params[0])];return s?[{arc_id:s.arc_id,sort_order:s.sort_order}]:[];}
        if(sql==='SELECT id FROM game_stages WHERE arc_id = $1 AND sort_order > $2 ORDER BY sort_order LIMIT 1'){
            const list=idx!.stagesByArc[String(params[0])]||[],minO=Number(params[1]);
            for(const row of list)if(Number(row.sort_order)>minO)return [{id:row.id}];
            return [];
        }
        if(sql==='SELECT sort_order FROM game_arcs WHERE id = $1'){const a=idx!.arcById[String(params[0])];return a?[{sort_order:a.sort_order}]:[];}
        if(sql==='SELECT id FROM game_arcs WHERE sort_order > $1 ORDER BY sort_order LIMIT 1'){
            const minO=Number(params[0]);
            for(const row of idx!.arcs)if(Number(row.sort_order)>minO)return [{id:row.id}];
            return [];
        }
        if(sql==='SELECT s.id AS stage_id,s.arc_id,l.level_id FROM game_stages s JOIN game_stage_levels l ON l.stage_id=s.id ORDER BY s.arc_id,s.sort_order,l.sort_order')
            return copy(idx!.joined);
        if(/\bgame_(arcs|stages|stage_levels)\b/i.test(sql))throw Error('MATCH_ROADMAP_QUERY_INVALID');
        return nk.sqlQuery(sql,params);
    };
    return {nk:scoped,roadmap};
}
function economyCampaignReadSettlementInputs(input:unknown):Record<string,unknown> {
    const raw=economyHeroObject(input);
    economyHeroKeys(raw,raw.version===2?['version','stamina','boosts','roadmap']:['version','stamina','boosts']);
    const data=economyHeroObject(economyHeroBoundedCopy({version:raw.version,stamina:raw.stamina,boosts:raw.boosts},{bytes:4096,nodes:64,depth:5,array:4}));
    if(data.version!==1&&data.version!==2)throw Error('MATCH_SETTLEMENT_INPUTS_INVALID');
    const limits=economyHeroObject(data.stamina);economyHeroKeys(limits,['stamina_max','stamina_storage_max']);
    const active=economyCampaignNumber(limits.stamina_max,1,Number.MAX_SAFE_INTEGER,true);
    economyCampaignNumber(limits.stamina_storage_max,active,Number.MAX_SAFE_INTEGER,true);
    economyHeroKeys(economyHeroObject(data.boosts),['exp','gold']);
    const result:Record<string,unknown>={version:data.version,stamina:limits,boosts:economyCampaignBoostInputs(data.boosts)};
    if(data.version===2)result.roadmap=economyCampaignReadRoadmap(raw.roadmap);
    return result;
}
// Shared only on this node for the operator-selected stage. The DB stamp
// scopes the entry, and the per-run seed and ID are added after lookup.
function c277SharedWaveKey(nk:nkruntime.Nakama,cat:C277StaticCatalog,stage:string,mode:string,selected?:string):string {
    if(!cat.stamp || !stage || !nk.localcacheGet || !nk.localcachePut)return '';
    if(selected!==stage)return '';
    return cat.stamp+':static-wave:v2:'+mode+':'+stage;
}
function c277ReadSharedWave(nk:nkruntime.Nakama,key:string,stage:string,mode:string,version:string){
    if(!key)return undefined;
    try{
        const text=c277BootText(nk,key);
        if(!text || text.length>524288)return undefined;
        const sw=JSON.parse(text),wave=sw.wave_base;
        if(!Number.isSafeInteger(sw.sizeDelta) || sw.sizeDelta<0 || sw.doc_size_ok!==true || wave.version!==1 || wave.stage_id!==stage || wave.difficulty_id!==mode ||
            wave.content_version!==version || 'run_id' in wave || 'seed' in wave ||
            !wave.document || wave.document.id!==stage || !wave.framework || sw.reward_base.version!==2 ||
            !Number.isSafeInteger(sw.min_time) || sw.min_time<3000 || sw.min_time>120000 ||
            !Number.isSafeInteger(sw.stamina_cost) || sw.stamina_cost<0 ||
            !Number.isSafeInteger(sw.total_exp) || sw.total_exp!==wave.total_exp)return undefined;
        return sw;
    }catch(_){return undefined;}
}

// Each node holds at most 16 hero/equipment combinations. A slot collision
// only evicts an entry. Always compare the entire generation and both IDs.
function c277HeroSlot(key:string):string {
    let slot=0;
    for(let i=0;i<key.length;i++)slot=(slot*31+key.charCodeAt(i))&15;
    return 'hero-static:v1:'+slot;
}
function c277ReadHeroStatic(nk:nkruntime.Nakama,key:string,equipped:boolean){
    if(!key)return undefined;
    try{
        const text=c277BootText(nk,c277HeroSlot(key));
        if(!text || text.length>262144)return undefined;
        const row=JSON.parse(text),hs=row.value;
        if(row.key!==key || !hs.definition || !Array.isArray(hs.skills) || !hs.eqRules ||
            !Array.isArray(hs.eqSkills) || (equipped ? !hs.eqDef : hs.eqDef!==null) ||
            !Number.isSafeInteger(hs.sizeDelta) || hs.sizeDelta<0)return undefined;
        return hs;
    }catch(_){return undefined;}
}
// Replacing an object with null preserves its key and both adjacent separators.
// Joining two non-empty JSONB objects removes two braces and adds ", ".
function c277StaticDelta(parts:unknown[]):number {
    let bytes=0;
    for(const part of parts)bytes+=economyCampaignJsonbSize(part)-4;
    return bytes;
}
function c277DynamicSnapshotSize(snapshot:Record<string,unknown>,waveDelta:number,heroDelta:number):number {
    const hero=snapshot.hero_inputs as Record<string,unknown>;
    const settlement=snapshot.settlement_inputs as Record<string,unknown>;
    const wave=snapshot.wave_inputs as Record<string,unknown>;
    return waveDelta+heroDelta+economyCampaignJsonbSize(Object.assign({},snapshot,{
        wave_inputs:{run_id:wave.run_id,seed:wave.seed},reward_rules:null,combat_rules:null,combat_leveling:null,
        settlement_inputs:Object.assign({},settlement,{roadmap:null}),
        hero_inputs:Object.assign({},hero,{definition:null,skills:null})
    }));
}

function economyCampaignSnapshot(nk:nkruntime.Nakama,userId:string,heroId:string,profile:nkruntime.StorageObject,
    heroes:nkruntime.StorageObject,inventory:nkruntime.StorageObject,stageId:string,difficulty:string,runId:string,expectedContentVersion:string,prewarmStage?:string):Record<string,unknown> {
    economyCampaignText(stageId,128);economyMatchUuid(runId);economyCampaignText(expectedContentVersion,128);
    if(['normal','epic','legend'].indexOf(difficulty)<0)throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
    const cachedCat=(nk as any).__c277Catalog as C277StaticCatalog|undefined;
    if(cachedCat){
        economyMatchUuid(userId);economyCampaignText(heroId,160);
        if(cachedCat.contentVersion==='0'||cachedCat.contentVersion!==expectedContentVersion
            ||String(cachedCat.enemyFramework.catalog_version)!==cachedCat.contentVersion)throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
        const swKey=stageId+':'+difficulty;
        let sw=cachedCat.stageWaveCache[swKey] as {wave_base:Record<string,unknown>;reward_base:Record<string,unknown>;min_time:number;stamina_cost:number;total_exp:number;doc_size_ok:boolean;sizeDelta?:number}|undefined;
        const sharedKey=sw?'':c277SharedWaveKey(nk,cachedCat,stageId,difficulty,prewarmStage);
        if(!sw && sharedKey){
            sw=c277ReadSharedWave(nk,sharedKey,stageId,difficulty,cachedCat.contentVersion);
            if(sw)cachedCat.stageWaveCache[swKey]=sw;
        }
        if(!sw){
            const stRow=cachedCat.stagesById[stageId],lvlRow=cachedCat.stageLevelsByPair[swKey];
            const wRows=c277StageWaves(cachedCat,nk,stageId);
            if(!stRow||!lvlRow||!wRows||!wRows.length||!cachedCat.release)throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
            const waves=wRows.map(row=>({id:row.wave_id,display_name:row.display_name||'',entries:row.entries} as Record<string,unknown>));
            const rules=economyHeroObject(stRow.stage_rules||{}),rates=economyHeroObject(rules.wave_element_rates||{});
            for(const wave of waves)if(rates[String(wave.id)])wave.element_rates=rates[String(wave.id)];
            const docObj={id:stRow.id,arc_id:stRow.arc_id,display_name:stRow.display_name,stage_rules:rules,waves};
            const waveBuilt=economyCampaignWaveInputs(docObj,cachedCat.enemyFramework,difficulty,runId,cachedCat.contentVersion);
            if(docObj.stage_rules&&Number((docObj.stage_rules as Record<string,unknown>).stage_designer_version)===1){
                const errs=campaignValidate(docObj,cachedCat.enemyFramework);
                if(errs.length)throw Error('MATCH_WAVE_INPUTS_INVALID');
                cachedCat.validatedStageDocs[stageId]=true;
            }
            const minTime=Math.min(120000,Math.max(3000,waves.length*1500));
            const relRules=cachedCat.release.rules;
            const rewardBuilt=economyCampaignRewardSnapshot(nk,stageId,difficulty,{max_stage_base_exp:waveBuilt.total_exp,min_win_duration_ms:minTime},
                {stage_sweep:relRules.stage_sweep,tower_sweep:relRules.tower_sweep});
            const lootRows:string[]=[];
            for(const k of ['loot_table','boss_loot_table']){
                const tbl=parseJsonb(lvlRow[k]);
                if(Array.isArray(tbl))for(const it of tbl)if(it&&typeof it==='object'&&typeof (it as Record<string,unknown>).item_id==='string')lootRows.push(String((it as Record<string,unknown>).item_id));
            }
            const reqGrantIds=new Set<string>(lootRows);
            reqGrantIds.add('campaign_sweep_ticket');reqGrantIds.add('tower_sweep_ticket');
            if(difficulty==='legend'&&stRow.is_boss===true&&/^stage_[1-7]_10$/.test(stageId)){
                for(const tal of cachedCat.talismansList)reqGrantIds.add('talisman_fragment_'+String(tal.id));
            }
            const grantRows:Record<string,unknown>[]=[];
            for(const gid of Array.from(reqGrantIds)){
                const gi=cachedCat.itemsById[gid];
                if(gi)grantRows.push({id:gi.id,stackable:gi.stackable,max_stack:gi.max_stack});
            }
            rewardBuilt.grant_inputs=economyCampaignCaptureGrantInputs(grantRows,rewardBuilt);
            (rewardBuilt as unknown as Record<string,unknown>).version=2;
            const waveBase=Object.assign({},waveBuilt);
            delete (waveBase as Record<string,unknown>).run_id;delete (waveBase as Record<string,unknown>).seed;
            sw={
                wave_base:waveBase,
                reward_base:rewardBuilt as unknown as Record<string,unknown>,
                min_time:minTime,
                stamina_cost:economyCampaignNumber(lvlRow.stamina_cost,0,Number.MAX_SAFE_INTEGER,true),
                total_exp:Number(waveBuilt.total_exp),
                doc_size_ok:true
            };
            if(sharedKey)sw.sizeDelta=economyCampaignJsonbSize(waveBase)+c277StaticDelta([
                sw.reward_base,cachedCat.combatRules,cachedCat.combatLeveling,cachedCat.roadmap]);
            cachedCat.stageWaveCache[swKey]=sw as unknown as Record<string,unknown>;
            if(sharedKey){
                try{
                    const serialized=JSON.stringify(sw);
                    if(serialized.length<=524288)nk.localcachePut(C277_BOOT_KEY+sharedKey,serialized,180);
                }catch(_){ /* Keep using the validated VM-local value. */ }
            }
        }
        const selectedEq=economyCampaignEquipmentSelection(userId,inventory);
        const itemId=selectedEq.length?economyCampaignText(selectedEq[0].item_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID'):'';
        const hKey=JSON.stringify([heroId,itemId]);
        const sharedHeroKey=prewarmStage===stageId && cachedCat.stamp && nk.localcacheGet && nk.localcachePut
            ? JSON.stringify([cachedCat.stamp,heroId,itemId]):'';
        let hs=cachedCat.heroStaticCache[hKey] as {definition:Record<string,unknown>;skills:Record<string,unknown>[];eqRules:Record<string,unknown>;eqDef:Record<string,unknown>|null;eqSkills:Record<string,unknown>[];sizeDelta?:number}|undefined;
        if(!hs && sharedHeroKey){
            hs=c277ReadHeroStatic(nk,sharedHeroKey,!!itemId);
            if(hs)cachedCat.heroStaticCache[hKey]=hs;
        }
        if(!hs){
            const heroRow=cachedCat.heroesById[heroId];
            if(!heroRow)throw Error('MATCH_HERO_INPUTS_INVALID');
            const starting=economyHeroIds(heroRow.starting_skills),pool=economyHeroIds(heroRow.skill_pool);
            const hSkillIds=pool.slice();if(heroRow.auto_basic_attack&&hSkillIds.indexOf('hero_basic_attack')<0)hSkillIds.push('hero_basic_attack');
            if(hSkillIds.length>64)throw Error('MATCH_HERO_INPUTS_LIMIT');hSkillIds.sort();
            const hSkills=economyCampaignSkillInputs(nk,hSkillIds);
            economyCampaignValidateSkills(hSkills,hSkillIds);
            const isV2 = Number(heroRow.formula_version) === 2;
            let v2BalanceStats:Record<string,unknown>|undefined=undefined,v2CombatRates:Record<string,unknown>|undefined=undefined;
            if (isV2) {
                v2BalanceStats=economyHeroObject(heroRow.balance_stats);
                for (const k of Object.keys(v2BalanceStats)) {
                    if (!validStatBalance(v2BalanceStats[k])) throw Error('MATCH_HERO_INPUTS_INVALID');
                }
                v2CombatRates=economyHeroObject(heroRow.combat_rates);
                economyHeroKeys(v2CombatRates,['hp','atk','def']);
                for (const k of ['hp','atk','def']) {
                    const arr=v2CombatRates[k];
                    if (!Array.isArray(arr)||arr.length<1||arr.length>1000) throw Error('MATCH_HERO_INPUTS_INVALID');
                    for (const v of arr) economyCampaignNumber(v,0,Number.MAX_SAFE_INTEGER,false,'MATCH_HERO_INPUTS_INVALID');
                }
            }
            const defObj={element:heroRow.element,auto_basic_attack:heroRow.auto_basic_attack,basic_attack_range:heroRow.basic_attack_range,
                attributes:economyHeroDecode(heroRow.attributes),level_up_stats:economyHeroDecode(heroRow.level_up_stats),...economyHeroBalanceFields(heroRow.balance_x),
                ...(isV2 ? {formula_version:2,balance_stats:v2BalanceStats,combat_rates:v2CombatRates} : {}),
                starting_skills:starting,skill_pool:pool};
            const tsCfg=economyHeroObject(cachedCat.rawProgression.talisman_system);
            const eqRules:Record<string,unknown>={max_equipped_talismans:tsCfg.max_equipped_talismans,
                durability_tiers:tsCfg.durability_tiers===undefined?null:tsCfg.durability_tiers,
                default_durability_loss_win:tsCfg.default_durability_loss_win,default_durability_loss_loss:tsCfg.default_durability_loss_loss};
            let eqDef:Record<string,unknown>|null=null,eqSkills:Record<string,unknown>[]=[];
            if(itemId){
                if(!/^talisman_[0-9]+$/.test(itemId))throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
                const itRow=cachedCat.itemsById[itemId];
                if(!itRow||itRow.category!=='talisman')throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
                const attrs=economyHeroObject(itRow.attributes);
                eqDef={};
                for(const k of ['element','skill_id','max_level','max_durability','max_battle_uses','durability_cost_per_cast','durability_cost_per_battle','base_stats','stat_growth'])eqDef[k]=attrs[k];
                eqSkills=economyCampaignSkillInputs(nk,[String(eqDef.skill_id)]);
                economyCampaignValidateSkills(eqSkills,[String(eqDef.skill_id)]);
            }
            hs={definition:defObj,skills:hSkills,eqRules,eqDef,eqSkills};
            if(sharedHeroKey){
                hs.sizeDelta=c277StaticDelta([defObj,hSkills]);
                try{
                    const text=JSON.stringify({key:sharedHeroKey,value:hs});
                    if(text.length<=262144)nk.localcachePut(C277_BOOT_KEY+c277HeroSlot(sharedHeroKey),text,180);
                }catch(_){ /* VM-local fallback. */ }
            }
            cachedCat.heroStaticCache[hKey]=hs as unknown as Record<string,unknown>;
        }
        for(const pair of [[profile,'player_profiles','main'],[heroes,'player_heroes','states']]){
            const row=pair[0] as nkruntime.StorageObject;
            if(!row||row.userId!==userId||row.collection!==pair[1]||row.key!==pair[2]
                ||typeof row.version!=='string'||!row.version.length||row.version==='*')throw Error('MATCH_HERO_INPUTS_INVALID');
        }
        const profVal=economyHeroObject(profile.value),states=economyHeroObject(heroes.value).heroes;
        if(!Array.isArray(states)||states.length>256)throw Error('MATCH_HERO_INPUTS_LIMIT');
        const hSel=states.filter(v=>economyHeroObject(v).hero_id===heroId);
        if(hSel.length!==1||hSel[0].owned!==true)throw Error('MATCH_HERO_NOT_OWNED');
        const caps=cachedCat.persistentLevelingRules;
        const userLevel=economyCampaignNumber(profVal.level,1,caps.max_user_level,true,'MATCH_HERO_INPUTS_INVALID');
        const heroLevel=economyCampaignNumber(hSel[0].level,1,Math.min(userLevel,caps.max_hero_level),true,'MATCH_HERO_INPUTS_INVALID');
        const mainEl=profVal.main_element===undefined?null:profVal.main_element;
        if(mainEl!==null)economyCampaignText(mainEl,64);
        economyHeroNumericMap(profVal.element_affinities,true);
        const rootLevels=profVal.elements===undefined?null:economyHeroNumericMap(profVal.elements,true,true);
        if(rootLevels!==null){
            const combatRoots=economyHeroObject(economyHeroObject(cachedCat.combatRules.element_combat).root_levels);
            for(const id of Object.keys(rootLevels)){
                const root=combatRoots[id];
                if(!root||!Object.prototype.hasOwnProperty.call(root,String(rootLevels[id])))throw Error('MATCH_LOADOUT_CATALOG_INVALID');
            }
        }
        const heroInputs:Record<string,unknown>={
            version:1,hero_id:heroId,profile_version:profile.version,heroes_version:heroes.version,
            user_level:userLevel,hero_level:heroLevel,main_element:mainEl,
            element_affinities:profVal.element_affinities,root_levels:rootLevels,
            leveling:{max_user_level:caps.max_user_level,max_hero_level:caps.max_hero_level,
                user_exp_required:caps.user_exp_required,hero_exp_required:caps.hero_exp_required},
            definition:hs.definition,skills:hs.skills
        };
        const equipped=selectedEq.map(item=>{
            const def=hs!.eqDef!;
            const cap=economyCampaignNumber(def.max_level,1,1000,true,'MATCH_EQUIPMENT_INPUTS_INVALID'),durCap=economyCampaignNumber(def.max_durability,1,100,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
            economyCampaignText(item.instance_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');economyCampaignText(item.item_id,160,'MATCH_EQUIPMENT_INPUTS_INVALID');
            if(item.quantity!==1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
            economyCampaignNumber(item.level,1,cap,true,'MATCH_EQUIPMENT_INPUTS_INVALID');economyCampaignNumber(item.durability,0,durCap,true,'MATCH_EQUIPMENT_INPUTS_INVALID');
            if(item.skill_id!==undefined&&item.skill_id!==null&&item.skill_id!==def.skill_id)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
            if(item.max_battle_uses!==undefined&&item.max_battle_uses!==null&&item.max_battle_uses!==def.max_battle_uses)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
            if(item.current_stats!==undefined&&item.current_stats!==null)economyHeroNumericMap(item.current_stats);
            if(item.base_rolled_stats!==undefined&&item.base_rolled_stats!==null)economyHeroNumericMap(item.base_rolled_stats);
            return {instance_id:item.instance_id,item_id:item.item_id,quantity:item.quantity,level:item.level,durability:item.durability,
                skill_id:item.skill_id===undefined?null:item.skill_id,max_battle_uses:item.max_battle_uses===undefined?null:item.max_battle_uses,
                current_stats:item.current_stats===undefined?null:economyHeroDecode(item.current_stats),
                base_rolled_stats:item.base_rolled_stats===undefined?null:economyHeroDecode(item.base_rolled_stats),definition:def};
        });
        const equipmentInputs={version:2,inventory_version:inventory.version,rules:hs.eqRules,equipped,skills:hs.eqSkills};
        const lawInputs=economyCampaignLawInputs(profile,cachedCat.thanLuanCfg);
        const rel=cachedCat.release!;
        const waveInputs=Object.assign({},sw.wave_base,{run_id:runId,seed:campaignPlanSeed(runId)});
        const roadmap=cachedCat.roadmap;
        if(!(roadmap.stages as Record<string,unknown>[]).some(r=>r.id===stageId)
            ||(roadmap.levels as Record<string,unknown>[]).every(r=>r.stage_id!==stageId||r.level_id!==difficulty))
            throw Error('MATCH_SNAPSHOT_INVALID');
        const snapshot:Record<string,unknown>={
            version:3,
            source_versions:{player_heroes:heroes.version,player_inventory:inventory.version},
            hero_inputs:heroInputs,
            equipment_inputs:equipmentInputs,
            combat_rules:cachedCat.combatRules,
            law_inputs:lawInputs,
            snapshot_version:3,
            run_id:runId,
            stage_id:stageId,
            difficulty_id:difficulty,
            combat_leveling:cachedCat.combatLeveling,
            content_version:cachedCat.contentVersion,
            config_version:rel.config_version,
            rule_version:'campaign-v3:'+rel.config_version+':'+cachedCat.contentVersion,
            wave_inputs:waveInputs,
            reward_rules:sw.reward_base,
            max_stage_base_exp:sw.total_exp,
            min_win_duration_ms:sw.min_time,
            stamina_cost:sw.stamina_cost,
            settlement_inputs:{version:2,stamina:rel.rules.stamina,boosts:economyCampaignBoostInputs(profVal.gameplay_boosts),roadmap}
        };
        const snapshotBytes=sw.sizeDelta!==undefined && hs.sizeDelta!==undefined
            ? c277DynamicSnapshotSize(snapshot,sw.sizeDelta,hs.sizeDelta) : economyCampaignJsonbSize(snapshot);
        if(snapshotBytes>524288)throw Error('MATCH_CAMPAIGN_SOURCE_LIMIT');
        return snapshot;
    }
    let captured:Record<string,unknown>|null=null,calls=0;
    const captureNk={sqlQuery:(sql:string,params:unknown[])=>{
        if(calls++||params.length!==2||sql.indexOf('WITH hero AS MATERIALIZED')!==0)throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
        const result=nk.sqlQuery(`WITH loadout AS MATERIALIZED (${sql}), stage AS (
            SELECT id,arc_id,display_name,stage_rules,exp_weight,is_boss FROM game_stages WHERE id=$3 LIMIT 2
        ), difficulty AS (
            SELECT exp_multiplier,gold_reward,loot_table,boss_loot_table,stamina_cost FROM game_stage_levels WHERE stage_id=$3 AND level_id=$4 LIMIT 2
        ), waves AS (
            SELECT wave_id,display_name,entries,wave_index FROM game_stage_waves WHERE stage_id=$3 ORDER BY wave_index LIMIT 101
        ), framework AS (SELECT value->'enemy_framework' AS value,value->'combat_leveling' AS combat_leveling FROM game_config WHERE key='progression' LIMIT 2),
        catalog_state AS (SELECT COALESCE(metadata->>'runtime_version',active_release::TEXT) AS version FROM enemy_catalog_state WHERE id=1 LIMIT 2),
        release AS (SELECT config_version,jsonb_build_object('stage_sweep',snapshot#>'{system,stage_sweep}',
            'tower_sweep',snapshot#>'{system,tower_sweep}','stamina',jsonb_build_object(
            'stamina_max',snapshot#>'{system,stamina_max}','stamina_storage_max',snapshot#>'{system,stamina_storage_max}')) AS rules FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),
        arcs AS (SELECT id,element FROM game_arcs WHERE id IN(SELECT arc_id FROM stage) LIMIT 2),
        talismans AS (SELECT id,element,tier FROM game_talismans WHERE $4='legend' AND EXISTS(
            SELECT 1 FROM stage WHERE is_boss=true AND id ~ '^stage_[1-7]_10$') ORDER BY tier,id LIMIT 513
        ), requested_items AS (
            SELECT DISTINCT item->>'item_id' AS id FROM difficulty d CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(d.loot_table)='array' THEN d.loot_table ELSE '[]'::jsonb END ||
                CASE WHEN jsonb_typeof(d.boss_loot_table)='array' THEN d.boss_loot_table ELSE '[]'::jsonb END) item
                WHERE jsonb_typeof(item->'item_id')='string'
            UNION SELECT 'campaign_sweep_ticket' UNION SELECT 'tower_sweep_ticket'
            UNION SELECT 'talisman_fragment_'||id::text FROM talismans
        ), grant_items AS (
            SELECT i.id,i.stackable,i.max_stack FROM game_items i JOIN requested_items r ON r.id=i.id ORDER BY i.id LIMIT 1283
        ),
        roadmap AS (SELECT jsonb_build_object('version',1,
            'arcs',(SELECT COALESCE(jsonb_agg(a),'[]'::jsonb) FROM (SELECT id,level_min,sort_order FROM game_arcs ORDER BY sort_order,id LIMIT 129) a),
            'stages',(SELECT COALESCE(jsonb_agg(s),'[]'::jsonb) FROM (SELECT id,arc_id,sort_order FROM game_stages ORDER BY arc_id,sort_order,id LIMIT 2049) s),
            'levels',(SELECT COALESCE(jsonb_agg(l),'[]'::jsonb) FROM (SELECT stage_id,level_id,sort_order FROM game_stage_levels ORDER BY stage_id,sort_order,level_id LIMIT 6145) l)) AS value),
        source AS MATERIALIZED (SELECT jsonb_build_object('grant_items',COALESCE((SELECT jsonb_agg(i) FROM grant_items i),'[]'::jsonb),
            'roadmap',COALESCE((SELECT jsonb_agg(r) FROM roadmap r),'[]'::jsonb),
            'loadout',COALESCE((SELECT jsonb_agg(l) FROM loadout l),'[]'::jsonb),
            'stage',COALESCE((SELECT jsonb_agg(s) FROM stage s),'[]'::jsonb),
            'difficulty',COALESCE((SELECT jsonb_agg(d) FROM difficulty d),'[]'::jsonb),
            'waves',COALESCE((SELECT jsonb_agg(w) FROM waves w),'[]'::jsonb),
            'framework',COALESCE((SELECT jsonb_agg(f) FROM framework f),'[]'::jsonb),
            'catalog_state',COALESCE((SELECT jsonb_agg(c) FROM catalog_state c),'[]'::jsonb),
            'release',COALESCE((SELECT jsonb_agg(r) FROM release r),'[]'::jsonb),
            'arcs',COALESCE((SELECT jsonb_agg(a) FROM arcs a),'[]'::jsonb),
            'talismans',COALESCE((SELECT jsonb_agg(t) FROM talismans t),'[]'::jsonb)) AS value)
        SELECT CASE WHEN octet_length(value::TEXT)>2097152 THEN NULL ELSE value END AS source,
            octet_length(value::TEXT)>2097152 AS source_limit FROM source`,params.concat([stageId,difficulty]));
        if(result.length!==1)throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
        if(result[0].source_limit===true)throw Error('MATCH_CAMPAIGN_SOURCE_LIMIT');
        const source=economyHeroObject(economyHeroDecode(result[0].source,2097152));
        if(economyCampaignJsonSize(source)>2097152)throw Error('MATCH_CAMPAIGN_SOURCE_LIMIT');
        economyHeroKeys(source,['loadout','stage','difficulty','waves','framework','catalog_state','release','arcs','talismans','roadmap','grant_items']);
        for(const key of Object.keys(source)){
            const values=source[key],limit=key==='waves'?100:key==='talismans'?512:key==='grant_items'?1282:1;
            if(!Array.isArray(values)||values.length>limit||(!values.length&&['arcs','talismans','grant_items'].indexOf(key)<0))throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
            for(const row of values)economyHeroObject(row);
        }
        captured=source;return source.loadout as Record<string,unknown>[];
    }} as unknown as nkruntime.Nakama;
    const loadout=economyCampaignLoadoutInputs(captureNk,userId,heroId,profile,heroes,inventory);
    if(!captured)throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
    const source=captured as Record<string,Record<string,unknown>[]>,stage=source.stage[0],level=source.difficulty[0];
    const framework=economyHeroObject(source.framework[0].value),content=economyCampaignText(source.catalog_state[0].version,128);
    if(content==='0'||content!==expectedContentVersion||String(framework.catalog_version)!==content)throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
    const waves=source.waves.map(row=>({id:row.wave_id,display_name:row.display_name||'',entries:row.entries} as Record<string,unknown>));
    const rules=economyHeroObject(stage.stage_rules||{}),rates=economyHeroObject(rules.wave_element_rates||{});
    for(const wave of waves)if(rates[String(wave.id)])wave.element_rates=rates[String(wave.id)];
    const waveInputs=economyCampaignWaveInputs({id:stage.id,arc_id:stage.arc_id,display_name:stage.display_name,stage_rules:rules,waves},framework,difficulty,runId,content);
    const minTime=Math.min(120000,Math.max(3000,waves.length*1500));
    const readOnly={sqlQuery:(sql:string,params:unknown[])=>{
        if(sql==='SELECT exp_weight,is_boss,arc_id FROM game_stages WHERE id=$1 LIMIT 2'&&params.length===1&&params[0]===stageId)return source.stage;
        if(sql==='SELECT exp_multiplier,gold_reward,loot_table,boss_loot_table FROM game_stage_levels WHERE stage_id=$1 AND level_id=$2 LIMIT 2'
            &&params.length===2&&params[0]===stageId&&params[1]===difficulty)return source.difficulty;
        if(sql==='SELECT element FROM game_arcs WHERE id = $1 LIMIT 2'&&params.length===1&&params[0]===stage.arc_id)return source.arcs;
        if(sql==='SELECT id, element FROM game_talismans WHERE tier = $1 ORDER BY id LIMIT 257'&&params.length===1)
            return source.talismans.filter(row=>row.tier===params[0]);
        throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
    }} as unknown as nkruntime.Nakama;
    const released=economyHeroObject(source.release[0].rules),configVersion=economyCampaignNumber(source.release[0].config_version,1,Number.MAX_SAFE_INTEGER,true);
    const reward=economyCampaignRewardSnapshot(readOnly,stageId,difficulty,{max_stage_base_exp:waveInputs.total_exp,min_win_duration_ms:minTime},
        {stage_sweep:released.stage_sweep,tower_sweep:released.tower_sweep});
    reward.grant_inputs=economyCampaignCaptureGrantInputs(source.grant_items,reward);reward.version=2;
    const snapshot=Object.assign({},loadout,{snapshot_version:3,run_id:runId,stage_id:stageId,difficulty_id:difficulty,
        combat_leveling:combatLevelingValue(source.framework[0].combat_leveling),
        content_version:content,config_version:configVersion,rule_version:economyCampaignText('campaign-v3:'+configVersion+':'+content,128),
        wave_inputs:waveInputs,reward_rules:reward,max_stage_base_exp:waveInputs.total_exp,min_win_duration_ms:minTime,
        stamina_cost:economyCampaignNumber(level.stamina_cost,0,Number.MAX_SAFE_INTEGER,true),
        settlement_inputs:economyCampaignReadSettlementInputs({version:2,stamina:released.stamina,boosts:economyCampaignBoostInputs(economyHeroObject(profile.value).gameplay_boosts),roadmap:source.roadmap[0].value})});
    if(economyCampaignJsonbSize(snapshot)>524288)throw Error('MATCH_CAMPAIGN_SOURCE_LIMIT');
    return economyCampaignReadSnapshot(snapshot);
}
function economyCampaignReadSnapshot(input:unknown):Record<string,unknown> {
    try {
        const data=economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input,1048576),{bytes:1048576,nodes:250000,depth:20,array:10000}));
        const keys=['version','source_versions','hero_inputs','equipment_inputs','combat_rules','law_inputs',
            'snapshot_version','run_id','stage_id','difficulty_id','content_version','config_version','rule_version',
            'wave_inputs','reward_rules','max_stage_base_exp','min_win_duration_ms','stamina_cost'];
        if(data.snapshot_version===2||data.snapshot_version===3)keys.push('combat_leveling');
        if(data.snapshot_version===3)keys.push('settlement_inputs');
        economyHeroKeys(data,keys);
        if([1,2,3].indexOf(data.snapshot_version as number)<0||data.version!==3)throw Error('MATCH_SNAPSHOT_INVALID');
        if(data.snapshot_version===2||data.snapshot_version===3)data.combat_leveling=combatLevelingValue(data.combat_leveling);
        if(data.snapshot_version===3)data.settlement_inputs=economyCampaignReadSettlementInputs(data.settlement_inputs);
        if(data.snapshot_version===3&&economyHeroObject(data.settlement_inputs).version===2){
            const roadmap=economyHeroObject(economyHeroObject(data.settlement_inputs).roadmap);
            const stage=(roadmap.stages as Record<string,unknown>[]).find(row=>row.id===data.stage_id);
            if(!stage||(roadmap.levels as Record<string,unknown>[]).every(row=>row.stage_id!==data.stage_id||row.level_id!==data.difficulty_id))throw Error('MATCH_SNAPSHOT_INVALID');
            if(stage.arc_id!==economyHeroObject(economyHeroObject(data.wave_inputs).document).arc_id)throw Error('MATCH_SNAPSHOT_INVALID');
        }
        economyMatchUuid(data.run_id);economyCampaignText(data.stage_id,128);economyCampaignText(data.content_version,128);
        const config=economyCampaignNumber(data.config_version,1,Number.MAX_SAFE_INTEGER,true);
        if(data.content_version==='0'||data.rule_version!=='campaign-v'+data.snapshot_version+':'+config+':'+data.content_version)throw Error('MATCH_SNAPSHOT_INVALID');
        economyCampaignText(data.rule_version,128);economyCampaignNumber(data.stamina_cost,0,Number.MAX_SAFE_INTEGER,true);
        const sources=economyHeroObject(data.source_versions);economyHeroKeys(sources,['player_heroes','player_inventory']);
        for(const key of Object.keys(sources)){economyCampaignText(sources[key],128);if(sources[key]==='*')throw Error('MATCH_SNAPSHOT_INVALID');}
        const hero=economyCampaignReadHeroInputs(data.hero_inputs),equipment=economyCampaignReadEquipmentInputs(data.equipment_inputs);
        const combat=economyCampaignReadCombatRules(data.combat_rules),law=economyCampaignReadLawInputs(data.law_inputs);
        const wave=economyCampaignReadWaveInputs(data.wave_inputs),reward=economyCampaignReadRewardRules(data.reward_rules);
        if(equipment.version!==2||hero.heroes_version!==sources.player_heroes||equipment.inventory_version!==sources.player_inventory
            ||hero.profile_version!==law.profile_version||hero.user_level!==law.user_level)throw Error('MATCH_SNAPSHOT_INVALID');
        if(wave.run_id!==data.run_id||wave.stage_id!==data.stage_id||wave.difficulty_id!==data.difficulty_id
            ||wave.content_version!==data.content_version||String(economyHeroObject(wave.framework).catalog_version)!==data.content_version
            ||reward.stage_id!==data.stage_id||reward.difficulty_id!==data.difficulty_id
            ||reward.arc_id!==economyHeroObject(wave.document).arc_id||reward.max_base_exp!==wave.total_exp
            ||data.max_stage_base_exp!==wave.total_exp)throw Error('MATCH_SNAPSHOT_INVALID');
        const waves=economyHeroObject(wave.document).waves as unknown[];
        const minimum=Math.min(120000,Math.max(3000,waves.length*1500));
        if(data.min_win_duration_ms!==minimum||reward.min_win_duration_ms!==minimum)throw Error('MATCH_SNAPSHOT_INVALID');
        if(hero.root_levels!==null){
            const levels=economyHeroObject(economyHeroObject(combat.element_combat).root_levels),owned=economyHeroObject(hero.root_levels);
            for(const id of Object.keys(owned))if(!levels[id]||!Object.prototype.hasOwnProperty.call(levels[id],String(owned[id])))throw Error('MATCH_SNAPSHOT_INVALID');
        }
        return Object.assign(data,{hero_inputs:hero,equipment_inputs:equipment,combat_rules:combat,law_inputs:law,wave_inputs:wave,reward_rules:reward});
    }catch(_error){throw Error('MATCH_SNAPSHOT_INVALID');}
}
function progressionMaxUserLevel(nk:nkruntime.Nakama):number{return persistentLeveling(nk).max_user_level;}
function progressionMaxHeroLevel(nk:nkruntime.Nakama):number{return persistentLeveling(nk).max_hero_level;}
function progressionRequiredExp(nk:nkruntime.Nakama,level:number,kind:'user'|'hero'):number {
    const rules=persistentLeveling(nk), cap=kind==='user'?rules.max_user_level:rules.max_hero_level;
    if(!Number.isSafeInteger(level)||level<1||level>cap)throw Error('STATE_INVALID: '+kind+' level');
    return (kind==='user'?rules.user_exp_required:rules.hero_exp_required)[level-1];
}
function progressionNextHeroExp(nk:nkruntime.Nakama,level:number):number{return progressionRequiredExp(nk,level,'hero');}
function progressionNextUserExp(nk:nkruntime.Nakama,level:number):number{return progressionRequiredExp(nk,level,'user');}

// Timed reward cards are profile-owned and evaluated only by the server at
// settlement. Expired entries are inert; inventory use replaces or extends
// them atomically before this point.
function progressionGameplayBoostMultiplier(profile: any, resource: string, now: number = Date.now()): number {
    const boosts = progressionObject(profile && profile.gameplay_boosts);
    const boost = progressionObject(boosts[resource]);
    const expiry = Number(boost.expires_at_ms || 0);
    const multiplier = Number(boost.multiplier || 1);
    let total = (expiry > now && Number.isFinite(multiplier) && multiplier >= 1 && multiplier <= 5) ? multiplier : 1;
    const priv = progressionObject(boosts.privilege_card);
    if (Number(priv.expires_at_ms || 0) > now) {
        const rawBonus = resource === 'gold' ? Number(priv.gold_bonus ?? 0.2) : (resource === 'exp' ? Number(priv.exp_bonus ?? 0.1) : 0);
        if (Number.isFinite(rawBonus) && rawBonus > 0 && rawBonus <= 2) {
            total = Math.min(5, Number((total + rawBonus).toFixed(4)));
        }
    }
    return total;
}

function progressionServerExpBps(nk:nkruntime.Nakama):number {
    const scope=typeof characterContext==='function'?characterContext(nk):null;
    if(!scope)return 10000;
    let bps=(nk as any).__c308ExpBps;
    if(bps===undefined) {
        const rows=nk.sqlQuery('SELECT exp_multiplier_bps FROM game_servers WHERE server_id=$1 AND generation=$2',
          [scope.serverId,scope.generation]);
        if(!rows.length)throw Error('SERVER_SCOPE_FENCED');
        bps=Number(rows[0].exp_multiplier_bps);
        if(!Number.isSafeInteger(bps)||bps<10000||bps>100000)throw Error('SERVER_EXP_RATE_INVALID');
        (nk as any).__c308ExpBps=bps;
    }
    return bps;
}
function progressionServerExp(nk:nkruntime.Nakama,amount:number,frozenBps?:number):number {
    if(!Number.isSafeInteger(amount)||amount<0)throw Error('SERVER_EXP_INPUT_INVALID');
    if(amount===0)return amount;
    const bps=frozenBps===undefined?progressionServerExpBps(nk):frozenBps;
    if(!Number.isSafeInteger(bps)||bps<10000||bps>100000)throw Error('SERVER_EXP_RATE_INVALID');
    const awarded=Math.floor(amount/10000)*bps+Math.floor((amount%10000)*bps/10000);
    if(!Number.isSafeInteger(awarded))throw Error('SERVER_EXP_OVERFLOW');
    return awarded;
}

function progressionApplyUser(nk: nkruntime.Nakama, profile: any, awarded: number): any {
    cultivationEnsureSources(profile);
    let level = Math.max(1, Math.min(progressionMaxUserLevel(nk), Number(profile.level || 1)));
    const priorExp = Math.max(0, Number(profile.exp || 0));
    let exp = priorExp + awarded;
    let next = progressionNextUserExp(nk, level);
    let gained = 0;
    while (level < progressionMaxUserLevel(nk) && next > 0 && exp >= next) {
        // Preserve any prior dimensional EXP accumulated while at a previous max_user_level cap,
        // while capping new intermediate EXP at active breakthrough gates.
        if (isBreakthroughMilestone(nk, level)) { exp = Math.max(priorExp, next); break; }
        exp -= next;
        level++;
        gained++;
        next = progressionNextUserExp(nk, level);
    }
    if (level >= progressionMaxUserLevel(nk)) { next = 0; }
    profile.level = level;
    profile.element_sources.growth_levels = level;
    cultivationRebuildSources(profile);
    profile.exp = exp;
    profile.next_level_exp = next;
    profile.progression_version = PROGRESSION_VERSION;
    // Sweeps and every other EXP source must return a usable milestone preview.
    // Existing previews are retained; this does not reroll attempts or encounters.
    cultivationEnsurePreview(nk, profile);
    // Every actual account-level gain restores the active stamina bar, while
    // preserving the configured storage ceiling as the authoritative bound.
    if (gained > 0) {
        profile.stamina = staminaClamp(nk, Math.max(Number(profile.stamina || 0), staminaMax(nk)));
        profile.last_stamina_update = Math.floor(Date.now() / 1000);
    }
    return { level, exp, next_level_exp: next, levels_gained: gained };
}

function progressionReconcileLevelUnlocks(nk: nkruntime.Nakama, profile: any): void {
    thanLuanReconcile(profile, thanLuanReconcileConfig(nk));
    const level = Number(profile.level || 1);
    const arcs = nk.sqlQuery("SELECT id FROM game_arcs WHERE level_min <= $1 ORDER BY sort_order", [level]);
    const unlockedArcs: string[] = Array.isArray(profile.unlocked_arcs) ? profile.unlocked_arcs : [];
    const unlockedStages: any[] = Array.isArray(profile.unlocked_stages) ? profile.unlocked_stages : [];
    for (let i = 0; i < arcs.length; i++) {
        const arcId = String(arcs[i].id || "");
        if (!progressionCampaignArcAllowed(nk, profile, arcId)) continue;
        if (arcId && unlockedArcs.indexOf(arcId) === -1) unlockedArcs.push(arcId);
        const stages = nk.sqlQuery("SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1", [arcId]);
        const stageId = stages.length > 0 ? String(stages[0].id || "") : "";
        if (stageId && !unlockedStages.some((entry: any) => entry && String(entry.stage_id || entry) === stageId)) {
            unlockedStages.push({ stage_id: stageId, unlocked_levels: ["normal"] });
        }
    }
    profile.unlocked_arcs = unlockedArcs;
    profile.unlocked_stages = unlockedStages;
}

// C178 v2: permanent character progression backed by relational tables (with legacy game_config fallback for isolated tests).
const TL_VALID_AURAS = ['tl_1', 'tl_2', 'tl_3', 'tl_4', 'tl_5'];

const TL_LEVELS_SQL = "SELECT level, aura_id, gold_cost::text AS gold_cost, success_rate, materials, persistent_damage_reduction, dot_damage_reduction, control_duration_reduction, crit_rate, crit_damage FROM game_than_luan_levels ORDER BY level ASC";

function tlReadRelationalConfig(nk: nkruntime.Nakama): any | null {
    const existsRows = nk.sqlQuery("SELECT to_regclass('game_than_luan_config') AS cfg_tbl, to_regclass('game_than_luan_levels') AS lvl_tbl", []);
    if (!existsRows.length || !existsRows[0].cfg_tbl || !existsRows[0].lvl_tbl) return null;
    const cfgRows = nk.sqlQuery("SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id = 'default'", []);
    if (!cfgRows.length) return null;
    const lvlRows = nk.sqlQuery(TL_LEVELS_SQL, []);
    if (!lvlRows.length) return null;
    const c = cfgRows[0];
    return {
        schema_version: 2,
        unlock_level: Number(c.unlock_level),
        max_level: Number(c.max_level),
        charm_item_id: String(c.charm_item_id || ''),
        charm_multiplier: Number(c.charm_multiplier),
        levels: lvlRows.map((row: any) => {
            const rawMats = parseJsonb(row.materials);
            if (!Array.isArray(rawMats)) throw Error('THAN_LUAN_CONFIG_INVALID');
            const mats = rawMats.map((m: any) => {
                if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.item_id !== 'string'
                    || (typeof m.quantity !== 'number' && (typeof m.quantity !== 'string' || !/^(0|[1-9][0-9]*)$/.test(m.quantity))))
                    throw Error('THAN_LUAN_CONFIG_INVALID');
                return {item_id:m.item_id,quantity:Number(m.quantity)};
            });
            const firstMat = mats[0];
            return {
                level: Number(row.level),
                aura_id: String(row.aura_id || ''),
                stats: {
                    persistent_damage_reduction: Number(row.persistent_damage_reduction),
                    dot_damage_reduction: Number(row.dot_damage_reduction),
                    control_duration_reduction: Number(row.control_duration_reduction),
                    crit_rate: Number(row.crit_rate || 0),
                    crit_damage: Number(row.crit_damage || 0),
                },
                success_rate: Number(row.success_rate),
                materials: mats,
                cost: {
                    item_id: firstMat ? firstMat.item_id : '',
                    quantity: firstMat ? firstMat.quantity : 0,
                    gold: Number(row.gold_cost),
                },
            };
        }),
    };
}

function tlNormalizeAndValidateConfig(config: any): any {
    if (!config || config.schema_version !== 2
        || !Number.isInteger(config.unlock_level) || config.unlock_level < 1 || config.unlock_level > 500
        || !Number.isInteger(config.max_level) || config.max_level < 1 || config.max_level > 100
        || typeof config.charm_item_id !== 'string' || !config.charm_item_id.trim()
        || !Number.isFinite(Number(config.charm_multiplier)) || Number(config.charm_multiplier) < 1 || Number(config.charm_multiplier) > 10
        || !Array.isArray(config.levels) || config.levels.length !== config.max_level) {
        throw Error('THAN_LUAN_CONFIG_INVALID');
    }
    for (let i = 0; i < config.max_level; i++) {
        const row = config.levels[i], stats = row && row.stats, cost = row && row.cost;
        if (!row || row.level !== i + 1 || TL_VALID_AURAS.indexOf(String(row.aura_id || '')) < 0 || !stats) {
            throw Error('THAN_LUAN_CONFIG_INVALID');
        }
        const gold = Number(cost && cost.gold !== undefined ? cost.gold : 0);
        const rate = Number(row.success_rate);
        if (!Number.isSafeInteger(gold) || gold < 0 || !Number.isInteger(rate) || rate < 0 || rate > 100) {
            throw Error('THAN_LUAN_CONFIG_INVALID');
        }
        if (row.materials !== undefined && !Array.isArray(row.materials)) throw Error('THAN_LUAN_CONFIG_INVALID');
        const mats = Array.isArray(row.materials)
            ? row.materials.map((m: any) => {
                if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.item_id !== 'string'
                    || (typeof m.quantity !== 'number' && (typeof m.quantity !== 'string' || !/^(0|[1-9][0-9]*)$/.test(m.quantity))))
                    throw Error('THAN_LUAN_CONFIG_INVALID');
                return {item_id:m.item_id,quantity:Number(m.quantity)};
            })
            : (cost && cost.item_id && Number(cost.quantity) > 0 ? [{ item_id: String(cost.item_id), quantity: Number(cost.quantity) }] : []);
        const seenMaterials = new Set<string>();
        if (mats.length > 20 || mats.some((m: any) => {
            if (!m.item_id.trim() || m.item_id.length > 200 || m.item_id === config.charm_item_id
                || seenMaterials.has(m.item_id) || !Number.isSafeInteger(m.quantity) || m.quantity <= 0) return true;
            seenMaterials.add(m.item_id);
            return false;
        })) {
            throw Error('THAN_LUAN_CONFIG_INVALID');
        }
        row.materials = mats;
        if (!row.cost) {
            row.cost = { item_id: mats[0] ? mats[0].item_id : '', quantity: mats[0] ? mats[0].quantity : 0, gold };
        }
        if (['persistent_damage_reduction', 'dot_damage_reduction', 'control_duration_reduction'].some(
            k => typeof stats[k] !== 'number' || !Number.isFinite(stats[k]) || stats[k] < 0 || stats[k] > .95
        )) {
            throw Error('THAN_LUAN_CONFIG_INVALID');
        }
        const critRate = stats.crit_rate === undefined ? 0 : stats.crit_rate;
        const critDmg = stats.crit_damage === undefined ? 0 : stats.crit_damage;
        if (typeof critRate !== 'number' || !Number.isFinite(critRate) || critRate < 0 || critRate > 1.0
            || typeof critDmg !== 'number' || !Number.isFinite(critDmg) || critDmg < 0 || critDmg > 5.0) {
            throw Error('THAN_LUAN_CONFIG_INVALID');
        }
        stats.crit_rate = critRate;
        stats.crit_damage = critDmg;
    }
    return config;
}

function thanLuanConfig(nk: nkruntime.Nakama): any {
    const relational = tlReadRelationalConfig(nk);
    if (relational) return tlNormalizeAndValidateConfig(relational);
    const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'", []);
    const config = rows.length ? cpObject(rows[0].value).than_luan : null;
    return tlNormalizeAndValidateConfig(config);
}

function tlOverlayProgression(nk: nkruntime.Nakama, progression: Record<string, unknown>): Record<string, unknown> {
    const relational = tlReadRelationalConfig(nk);
    if (relational) {
        progression.than_luan = tlNormalizeAndValidateConfig(relational);
    }
    return progression;
}

function thanLuanReconcileConfig(nk:nkruntime.Nakama):{unlock_level:number;max_level:number} {
    const reader=(nk as unknown as {__readFrozenLawLimits?:()=>{unlock_level:number;max_level:number}}).__readFrozenLawLimits;
    return typeof reader==='function'?reader():thanLuanConfig(nk);
}
function economyCampaignLawScope(nk:nkruntime.Nakama,input:unknown,preValidated:boolean=false):{nk:nkruntime.Nakama;law:Record<string,unknown>} {
    const law=preValidated?(input as Record<string,unknown>):economyCampaignReadLawInputs(input),scoped=Object.create(nk) as nkruntime.Nakama;
    (scoped as unknown as {__readFrozenLawLimits:()=>{unlock_level:number;max_level:number}}).__readFrozenLawLimits=
        ()=>({unlock_level:Number(law.unlock_level),max_level:Number(law.max_level)});
    return {nk:scoped,law};
}
function thanLuanReconcile(profile:any, config:any):boolean {
    if (profile.than_luan===undefined) {
        profile.than_luan={level:Number(profile.level||1)>=config.unlock_level?1:0,revision:0};return true;
    }
    const state=profile.than_luan;
    if (!state || !Number.isSafeInteger(state.level)||state.level<0||state.level>config.max_level
        || !Number.isSafeInteger(state.revision)||state.revision<0) throw Error('THAN_LUAN_STATE_INVALID');
    if (!state.level && Number(profile.level||1)>=config.unlock_level) {state.level=1;state.revision++;return true;}
    return false;
}

function thanLuanBattleSnapshot(profile:any, config:any):any {
    const level=Number(profile.level||1)>=config.unlock_level?Number(cpObject(profile.than_luan).level||0):0;
    return level>0&&Number.isInteger(level)&&level<=config.max_level?JSON.parse(JSON.stringify(config.levels[level-1])):{};
}

function thanLuanStats(profile:any, config:any):any {
    const level=Number(profile.level||1)>=config.unlock_level?Number(cpObject(profile.than_luan).level||0):0;
    return level>0&&Number.isInteger(level)&&level<=config.max_level?Object.assign({},config.levels[level-1].stats):{};
}

function thanLuanResponse(profile:any, inventory:any, config:any):any {
    const level=profile.than_luan.level, materials:any={}, watchedIds:Record<string,boolean>={[config.charm_item_id]:true};
    for(const lvl of cpArray(config.levels)){
        for(const m of cpArray(lvl&&lvl.materials))if(m&&m.item_id)watchedIds[String(m.item_id)]=true;
        if(lvl&&lvl.cost&&lvl.cost.item_id)watchedIds[String(lvl.cost.item_id)]=true;
    }
    for(const item of cpArray(inventory.items))if(item&&watchedIds[String(item.item_id)]){
        if(!Number.isSafeInteger(item.quantity)||item.quantity<0)throw Error('THAN_LUAN_INVENTORY_INVALID');
        materials[item.item_id]=(materials[item.item_id]||0)+item.quantity;
        if(!Number.isSafeInteger(materials[item.item_id]))throw Error('THAN_LUAN_INVENTORY_INVALID');
    }
    return {success:true,state:{level,revision:profile.than_luan.revision,stats:thanLuanStats(profile,config),
        aura_id:level?config.levels[level-1].aura_id:'',next:level<config.max_level?config.levels[level]:null,materials,
        gold_owned:Number(cpObject(profile.resources).gold||0),charm_item_id:config.charm_item_id,charm_multiplier:config.charm_multiplier},
        profile,inventory:cpArray(inventory.items)};
}

function getThanLuanState(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,_payload:string):string {
    if(!ctx.userId)return JSON.stringify({success:false,code:'AUTH_REQUIRED',message:'Cần đăng nhập.'});
    try {
        const config=thanLuanConfig(nk), rows=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
        const p=rows.find(r=>r.collection==='player_profiles'), inv=rows.find(r=>r.collection==='player_inventory');
        if(!p||!inv)return JSON.stringify({success:false,code:'PROFILE_INCOMPLETE',message:'Chưa tải đủ nhân vật.'});
        const profile=cpObject(p.value);
        if(thanLuanReconcile(profile,config))nk.storageWrite([{collection:'player_profiles',key:'main',userId:ctx.userId,value:profile,version:p.version,permissionRead:1,permissionWrite:0}]);
        return JSON.stringify(thanLuanResponse(profile,cpObject(inv.value),config));
    }catch(_e){return JSON.stringify({success:false,code:'STATE_UNAVAILABLE',message:'Chưa tải được Pháp Tắc. Hãy thử lại.'});}
}

function upgradeThanLuan(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    if (!ctx.env || ctx.env.LOG_ECONOMY_ENABLED !== 'true')
        return upgradeThanLuanPlan(ctx,logger,nk,payload,null);
    let operation:EconomyProfileCommand|null=null;
    try {
        const req=JSON.parse(payload||'{}');
        if(!req||typeof req!=='object'||Array.isArray(req)||
           !Number.isSafeInteger(req.expected_level)||req.expected_level<1||req.expected_level>100||
           !Number.isSafeInteger(req.expected_revision)||req.expected_revision<0||typeof req.use_charm!=='boolean')
            throw Error('INVALID_PROFILE_COMMAND');
        const command={expected_level:req.expected_level,expected_revision:req.expected_revision,use_charm:req.use_charm};
        operation=economyProfileBegin(ctx,nk,'upgrade_than_luan',payload,command);
        if(!operation)throw Error('ECONOMY_UNAVAILABLE');
        if(operation.prior!==null)return operation.prior;
        const result=upgradeThanLuanPlan(ctx,logger,nk,payload,operation);
        const decision=JSON.parse(result);
        const sealable=['LEVEL_CONFLICT','REVISION_CONFLICT','MAX_LEVEL','INSUFFICIENT_MATERIALS',
            'INSUFFICIENT_GOLD','INSUFFICIENT_CHARM','FEATURE_LOCKED'];
        if(decision.success===false && sealable.indexOf(decision.code)>=0){
            // A legacy writer may have committed this request before cutover.
            // Never replace that receipt with a new rejection after config drift.
            const legacy=nk.storageRead([{collection:'player_item_requests',
                key:'than_luan_'+operation.requestId,userId:ctx.userId}]);
            if(legacy.length)return result;
            const profile=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}]);
            if(profile.length!==1)throw Error('ECONOMY_UNAVAILABLE');
            const rejection=Object.assign({},decision,{receipt_state:'rejected',request_id:operation.requestId});
            const limits=economyRejectionLimits(ctx);
            const rows=nk.sqlQuery('SELECT log_economy.commit_profile_rejection($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::int,$10::int) AS result',
                [ctx.userId,operation.scope,operation.source,operation.requestId,JSON.stringify(operation.command),
                 profile[0].version,JSON.stringify(profile[0].value),JSON.stringify(rejection),limits[0],limits[1]]);
            if(rows.length!==1)throw Error('ECONOMY_UNAVAILABLE');
            const winner=parseJsonb(rows[0].result);
            if(!winner||typeof winner!=='object'||Array.isArray(winner)||typeof winner.success!=='boolean')throw Error('ECONOMY_UNAVAILABLE');
            return JSON.stringify(winner);
        }
        if(decision.attempted!==true){
            const replay=economyProfileBegin(ctx,nk,operation.source,payload,command);
            if(replay&&replay.prior!==null)return replay.prior;
        }
        return result;
    } catch(error) {
        if(operation){
            try {
                const replay=economyProfileBegin(ctx,nk,operation.source,payload,operation.command);
                if(replay&&replay.prior!==null)return replay.prior;
            } catch(replayError) {return economyProfileError(replayError);}
        }
        return economyProfileError(error);
    }
}

function upgradeThanLuanPlan(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string,
    operation:EconomyProfileCommand|null):string {
    const fail=(code:string,message:string)=>JSON.stringify({success:false,code,message});
    if(!ctx.userId)return fail('AUTH_REQUIRED','Cần đăng nhập.');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return fail('INVALID_REQUEST','Yêu cầu không hợp lệ.');}
    if(!req||typeof req.request_id!=='string'||!/^[a-zA-Z0-9_-]{8,128}$/.test(req.request_id)
        ||!Number.isSafeInteger(req.expected_level)||req.expected_level<1||req.expected_level>100
        ||!Number.isSafeInteger(req.expected_revision)||req.expected_revision<0||typeof req.use_charm!=='boolean')return fail('INVALID_REQUEST','Yêu cầu không hợp lệ.');
    let config:any;try{config=thanLuanConfig(nk);}catch(_e){return fail('CONFIG_INVALID','Cấu hình Pháp Tắc chưa sẵn sàng.');}
    if(req.expected_level>config.max_level)return fail('INVALID_REQUEST','Cấp độ nâng cấp vượt quá giới hạn.');
    const receiptRef={collection:'player_item_requests',key:'than_luan_'+req.request_id,userId:ctx.userId};
    const rows=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId},receiptRef]);
    const p=rows.find(r=>r.collection==='player_profiles'), inv=rows.find(r=>r.collection==='player_inventory'), receipt=rows.find(r=>r.collection==='player_item_requests');
    if(!p||!inv)return fail('PROFILE_INCOMPLETE','Chưa tải đủ nhân vật.');
    const profile=cpObject(p.value), inventory=cpObject(inv.value);
    try{thanLuanReconcile(profile,config);}catch(_e){return fail('STATE_INVALID','Tiến độ Pháp Tắc không hợp lệ.');}
    if(Number(profile.level||1)<config.unlock_level)return JSON.stringify({success:false,code:'FEATURE_LOCKED',error_code:'THAN_LUAN_LEVEL_REQUIRED',error_params:{level:config.unlock_level},message:`Pháp Tắc mở ở Lv.${config.unlock_level}.`});
    if(receipt){
        if(receipt.value.expected_level!==req.expected_level||receipt.value.expected_revision!==req.expected_revision||receipt.value.use_charm!==req.use_charm)return fail('REQUEST_CONFLICT','Mã yêu cầu đã được dùng.');
        return JSON.stringify(Object.assign(thanLuanResponse(profile,inventory,config),receipt.value.outcome,{duplicate:true}));
    }
    if(profile.than_luan.level!==req.expected_level)return fail('LEVEL_CONFLICT','Tiến độ đã thay đổi. Hãy tải lại.');
    if(profile.than_luan.revision!==req.expected_revision)return fail('REVISION_CONFLICT','Lần nâng cấp đã thay đổi. Hãy tải lại.');
    if(profile.than_luan.level>=config.max_level)return fail('MAX_LEVEL','Đã đạt cấp tối đa.');
    const targetRow=config.levels[profile.than_luan.level];
    const cost=targetRow.cost;
    const requiredMats:any[]=Array.isArray(targetRow.materials)&&targetRow.materials.length?targetRow.materials:(cost&&cost.item_id&&cost.quantity>0?[{item_id:cost.item_id,quantity:cost.quantity}]:[]);
    let response:any;try{response=thanLuanResponse(profile,inventory,config);}catch(_e){return fail('INVENTORY_INVALID','Nguyên liệu không hợp lệ.');}
    for(const mat of requiredMats){
        if((response.state.materials[mat.item_id]||0)<Number(mat.quantity))return fail('INSUFFICIENT_MATERIALS','Không đủ nguyên liệu Pháp Tắc.');
    }
    const resources=cpObject(profile.resources),gold=Number(resources.gold||0),goldCost=Number(cost&&cost.gold||0);
    if(!Number.isSafeInteger(gold)||gold<goldCost)return fail('INSUFFICIENT_GOLD','Không đủ vàng.');
    if(req.use_charm&&(response.state.materials[config.charm_item_id]||0)<1)return fail('INSUFFICIENT_CHARM','Không đủ Pháp Tắc Phù.');
    for(const mat of requiredMats){
        let remaining=Number(mat.quantity);
        for(const item of inventory.items)if(item.item_id===mat.item_id&&remaining>0){const spend=Math.min(item.quantity,remaining);item.quantity-=spend;remaining-=spend;}
        inventory.items=inventory.items.filter((i:any)=>i.item_id!==mat.item_id||i.quantity>0);
    }
    if(req.use_charm){
        const charm=inventory.items.find((i:any)=>i.item_id===config.charm_item_id&&i.quantity>0);
        charm.quantity--;inventory.items=inventory.items.filter((i:any)=>i.item_id!==config.charm_item_id||i.quantity>0);
    }
    resources.gold=gold-goldCost;profile.resources=resources;
    const successRate=Math.min(100,Math.round(config.levels[profile.than_luan.level].success_rate*(req.use_charm?config.charm_multiplier:1)));
    const upgraded=Math.random()<successRate/100;
    const outcome={attempted:true,consumed:true,upgraded,charm_consumed:req.use_charm,success_rate:successRate,
        previous_level:profile.than_luan.level,new_level:profile.than_luan.level+(upgraded?1:0)};
    profile.than_luan={level:profile.than_luan.level+(upgraded?1:0),revision:profile.than_luan.revision+1};
    let result:string;
    if(operation){
        result=economyProfileCommit(ctx,nk,operation,p.version,profile,
            Object.assign(thanLuanResponse(profile,inventory,config),outcome),
            [{collection:'player_inventory',expected_version:inv.version,value:inventory}]);
    }else try{nk.storageWrite([
        {collection:'player_profiles',key:'main',userId:ctx.userId,value:profile,version:p.version,permissionRead:1,permissionWrite:0},
        {collection:'player_inventory',key:'items',userId:ctx.userId,value:inventory,version:inv.version,permissionRead:1,permissionWrite:0},
        {...receiptRef,value:{expected_level:req.expected_level,expected_revision:req.expected_revision,use_charm:req.use_charm,outcome},version:'*',permissionRead:0,permissionWrite:0}
    ]);result=JSON.stringify(Object.assign(thanLuanResponse(profile,inventory,config),outcome));}catch(_e){return fail('CONFLICT','Có thao tác khác. Hãy tải lại và thử lại.');}
    if(upgraded && typeof writePlayerLeaderboardRecords==='function') {
        try{const committed=operation?JSON.parse(result).profile:profile;
            writePlayerLeaderboardRecords(nk,ctx.userId,committed,committed.display_name,true,1);}
        catch(_e){_logger.warn('Phap Tac committed; leaderboard refresh deferred until profile sync.');}
    }
    return result;
}

function progressionCompleteStage(nk: nkruntime.Nakama, profile: any, stageId: string, levelId: string): void {
    const completed: any[] = Array.isArray(profile.completed_stage_levels) ? profile.completed_stage_levels : [];
    if (!completed.some((entry: any) => entry && String(entry.stage_id) === stageId && String(entry.level_id) === levelId)) {
        completed.push({ stage_id: stageId, level_id: levelId });
    }
    profile.completed_stage_levels = completed;
    const unlockedStages: any[] = Array.isArray(profile.unlocked_stages) ? profile.unlocked_stages : [];
    let current = unlockedStages.find((entry: any) => entry && String(entry.stage_id || entry) === stageId);
    if (!current || typeof current !== "object") {
        current = { stage_id: stageId, unlocked_levels: ["normal"] }; unlockedStages.push(current);
    }
    if (!Array.isArray(current.unlocked_levels)) current.unlocked_levels = ["normal"];
    // Campaign normal clear unlocks the next stage in the same arc.
    if (levelId === "normal") {
        const stageRows = nk.sqlQuery("SELECT arc_id, sort_order FROM game_stages WHERE id = $1", [stageId]);
        if (stageRows.length > 0) {
            const nextRows = nk.sqlQuery("SELECT id FROM game_stages WHERE arc_id = $1 AND sort_order > $2 ORDER BY sort_order LIMIT 1",
                [stageRows[0].arc_id, stageRows[0].sort_order]);
            if (nextRows.length > 0) {
                const nextStage = String(nextRows[0].id || "");
                if (nextStage && !unlockedStages.some((entry: any) => entry && String(entry.stage_id || entry) === nextStage)) {
                    unlockedStages.push({ stage_id: nextStage, unlocked_levels: ["normal"] });
                }
            } else {
                // The final normal clear in an arc unlocks the following arc
                // and its first stage. Previously this branch did nothing,
                // leaving the client UI ahead of the server-authoritative
                // profile and causing `Stage level is locked` on start.
                const arcRows = nk.sqlQuery("SELECT sort_order FROM game_arcs WHERE id = $1", [stageRows[0].arc_id]);
                if (arcRows.length > 0) {
                    const nextArcRows = nk.sqlQuery("SELECT id FROM game_arcs WHERE sort_order > $1 ORDER BY sort_order LIMIT 1", [arcRows[0].sort_order]);
                    if (nextArcRows.length > 0) {
                        const nextArcId = String(nextArcRows[0].id || "");
                        const unlockedArcs: string[] = Array.isArray(profile.unlocked_arcs) ? profile.unlocked_arcs : [];
                        if (!progressionCampaignArcAllowed(nk, profile, nextArcId)) {
                            profile.unlocked_stages = unlockedStages;
                            progressionReconcileArcModes(nk, profile);
                            return;
                        }
                        if (nextArcId && unlockedArcs.indexOf(nextArcId) === -1) unlockedArcs.push(nextArcId);
                        profile.unlocked_arcs = unlockedArcs;
                        const firstStageRows = nk.sqlQuery("SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1", [nextArcId]);
                        const firstStageId = firstStageRows.length > 0 ? String(firstStageRows[0].id || "") : "";
                        if (firstStageId && !unlockedStages.some((entry: any) => entry && String(entry.stage_id || entry) === firstStageId)) {
                            unlockedStages.push({ stage_id: firstStageId, unlocked_levels: ["normal"] });
                        }
                    }
                }
            }
        }
    }
    profile.unlocked_stages = unlockedStages;
    progressionReconcileArcModes(nk, profile);
}

// Repair profiles earned before cross-arc unlocks were persisted. This is
// called by start_stage so a player never has to replay the previous boss.
function progressionReconcileCampaignUnlocks(nk: nkruntime.Nakama, profile: any): boolean {
    const completed: any[] = Array.isArray(profile.completed_stage_levels) ? profile.completed_stage_levels : [];
    const unlockedStages: any[] = Array.isArray(profile.unlocked_stages) ? profile.unlocked_stages : [];
    const unlockedArcs: string[] = Array.isArray(profile.unlocked_arcs) ? profile.unlocked_arcs : [];
    let changed = false;
    for (const entry of completed) {
        if (!entry || String(entry.level_id || "") !== "normal") continue;
        const stageId = String(entry.stage_id || "");
        const stageRows = nk.sqlQuery("SELECT arc_id, sort_order FROM game_stages WHERE id = $1", [stageId]);
        if (stageRows.length === 0) continue;
        const nextRows = nk.sqlQuery("SELECT id FROM game_stages WHERE arc_id = $1 AND sort_order > $2 ORDER BY sort_order LIMIT 1", [stageRows[0].arc_id, stageRows[0].sort_order]);
        if (nextRows.length > 0) continue;
        const arcRows = nk.sqlQuery("SELECT sort_order FROM game_arcs WHERE id = $1", [stageRows[0].arc_id]);
        if (arcRows.length === 0) continue;
        const nextArcRows = nk.sqlQuery("SELECT id FROM game_arcs WHERE sort_order > $1 ORDER BY sort_order LIMIT 1", [arcRows[0].sort_order]);
        if (nextArcRows.length === 0) continue;
        const nextArcId = String(nextArcRows[0].id || "");
        if (!progressionCampaignArcAllowed(nk, profile, nextArcId)) continue;
        if (nextArcId && unlockedArcs.indexOf(nextArcId) === -1) {
            unlockedArcs.push(nextArcId);
            changed = true;
        }
        const firstStageRows = nk.sqlQuery("SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1", [nextArcId]);
        const firstStageId = firstStageRows.length > 0 ? String(firstStageRows[0].id || "") : "";
        if (firstStageId && !unlockedStages.some((value: any) => value && String(value.stage_id || value) === firstStageId)) {
            unlockedStages.push({ stage_id: firstStageId, unlocked_levels: ["normal"] });
            changed = true;
        }
    }
    profile.unlocked_arcs = unlockedArcs;
    profile.unlocked_stages = unlockedStages;
    return changed;
}

function progressionMigrate(nk: nkruntime.Nakama, profile: any, heroes: any[]): void {
    if (Number(profile.progression_version || 1) >= PROGRESSION_VERSION) return;
    let highest = Math.max(1, Math.min(progressionMaxUserLevel(nk), Number(profile.level || 1)));
    for (let i = 0; i < heroes.length; i++) {
        const hero = heroes[i] || {};
        hero.level = Math.max(1, Math.min(progressionMaxHeroLevel(nk), Number(hero.level || 1)));
        hero.exp = Math.max(0, Number(hero.exp || 0)) * 10;
        hero.next_level_exp = progressionNextHeroExp(nk, hero.level);
        highest = Math.max(highest, hero.level);
    }
    // Legacy accounts had no account XP. Preserve earned hero levels rather than downgrading them.
    profile.level = highest;
    profile.exp = 0;
    profile.next_level_exp = progressionNextUserExp(nk, highest);
    profile.progression_version = PROGRESSION_VERSION;
}

function progressionMaxStageBaseExp(nk: nkruntime.Nakama, stageId: string): number {
    const waves = nk.sqlQuery("SELECT entries FROM game_stage_waves WHERE stage_id = $1", [stageId]);
    let total = 0;
    for (let i = 0; i < waves.length; i++) {
        const entries = parseJsonb(waves[i].entries);
        if (!Array.isArray(entries)) continue;
        for (let j = 0; j < entries.length; j++) {
            const entry = entries[j] || {};
            if (entry.species_id !== undefined) {
                const exp = Number(entry.exp), count = Number(entry.count);
                if (!Number.isInteger(exp) || exp < 0 || !Number.isInteger(count) || count < 0) throw new Error("Invalid levelled stage EXP");
                total += count * exp;
                continue;
            }
            const enemyId = String(entry.enemy_id || "");
            const enemyRows = nk.sqlQuery("SELECT exp FROM game_enemies WHERE id = $1", [enemyId]);
            if (enemyRows.length === 0) continue;
            const modifiers = progressionObject(entry.modifiers);
            const exp = Math.max(0, Number(modifiers.exp !== undefined ? modifiers.exp : enemyRows[0].exp || 0));
            total += Math.max(0, Number(entry.count || 0)) * exp;
        }
    }
    return Math.floor(total);
}

function progressionHeroAttributes(nk: nkruntime.Nakama, heroId: string, level: number): any {
    const rows = nk.sqlQuery("SELECT attributes, level_up_stats, balance_x, formula_version, balance_stats, combat_rates FROM game_heroes WHERE id = $1", [heroId]);
    if (rows.length === 0) return {};
    // Cached catalog rows are shared across requests. Growth must work on a
    // detached copy or each calculation inflates the next battle's Lv1 base.
    const attributes = Object.assign({}, progressionObject(rows[0].attributes));
    const levelUp = progressionObject(rows[0].level_up_stats);
    const ranges = rows[0].balance_x === undefined ? undefined : parseJsonb(rows[0].balance_x);
    if (Number(rows[0].formula_version) === 2) {
        const cap = progressionMaxHeroLevel(nk);
        const clamped = Math.max(1, Math.min(cap, Math.floor(level || 1)));
        return heroAttributesV2({
            formula_version: 2,
            attributes,
            level_up_stats: levelUp,
            balance_x: Array.isArray(ranges) ? ranges : [],
            balance_stats: progressionObject(rows[0].balance_stats),
        }, clamped, cap);
    }
    if (Array.isArray(ranges) && ranges.length) {
        applyHeroStatBalance(attributes, levelUp, ranges, level);
        return attributes;
    }
    const multiplicative: any = { hp: true, atk: true, def: true, move_speed: true, attack_speed: true, attack_range: true };
    for (let i = 1; i < level; i++) {
        Object.keys(levelUp).forEach((key: string) => {
            const value = Number(levelUp[key] || 0);
            attributes[key] = multiplicative[key] ? Number(attributes[key] || 0) * value : Number(attributes[key] || 0) + value;
        });
        attributes.crit_rate = Math.max(0, Math.min(1, Number(attributes.crit_rate || 0)));
        attributes.crit_damage = Math.max(1, Math.min(10, Number(attributes.crit_damage || 1)));
        attributes.regen_percent_per_10s = Math.max(0, Math.min(0.1, Number(attributes.regen_percent_per_10s || 0)));
        attributes.def = Math.max(0, Number(attributes.def || 0));
    }
    attributes.luck = Math.min(70, Math.max(0, Number(attributes.luck || 0)));
    return attributes;
}

interface StageSettlementObservation {
    type:string;amount:number;context:Record<string,string>;ref_id:string;
}
interface RunLeaderboardStats {
    wave_reached: number;
    killed_enemies: number;
    won: boolean;
    stage_id: string;
    difficulty_id: string;
    hero_id: string;
    is_training: boolean;
}
// Only compare score inputs settlement can mutate. EXP, loot, durability and
// per-run counters alone do not change permanent player scores.
function campaignPlayerScoreInputs(profile:any,heroes:any[],items:any[]):string {
    return JSON.stringify([
        profile.level, Array.isArray(profile.unlocked_stages)?profile.unlocked_stages.length:0,
        profile.than_luan?.level, profile.element_affinities, profile.elements,
        heroes.map(h=>h&&[h.hero_id,h.owned,h.level]),
        items.filter(i=>i&&i.is_equipped===true&&Number(i.quantity??1)>0)
            .map(i=>[i.item_id,i.instance_id,i.level,i.current_stats])
    ]);
}

interface StageSettlementPlan {
    response:string;writes:nkruntime.StorageWriteRequest[];observations:StageSettlementObservation[];
    leaderboardProfile?:Record<string,unknown>;
    runLeaderboard?:RunLeaderboardStats;
    refreshPlayerScores?:boolean;
}
function stageSettlementReply(value:unknown,writes:nkruntime.StorageWriteRequest[]=[],
    observations:StageSettlementObservation[]=[],leaderboardProfile?:Record<string,unknown>,runLeaderboard?:RunLeaderboardStats):StageSettlementPlan {
    return {response:JSON.stringify(value),writes,observations,leaderboardProfile,runLeaderboard};
}
function prepareStageSettlement(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,frozenRewardInput?:unknown,frozenEquipmentInput?:unknown,frozenHeroInput?:unknown,frozenSettlementInput?:unknown,frozenLawInput?:unknown,frozenGrantInput?:unknown,trustedSnapshot:boolean=false):StageSettlementPlan {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_) { return stageSettlementReply({ success: false, message: "Invalid JSON" }); }
    const stageId = String(req.stage_id || "");
    const difficultyId = String(req.difficulty_id || "");
    const heroId = String(req.hero_id || "");
    const runId = String(req.run_id || "").slice(0, 128);
    if(stageId==='stage_0_admin_performance')return stageSettlementReply({success:false,code:'SANDBOX_NO_SETTLEMENT'});
    const frozen=frozenRewardInput===undefined?null:(trustedSnapshot?(frozenRewardInput as EconomyCampaignRewardRules):economyCampaignReadRewardRules(frozenRewardInput));
    if(frozen&&frozen.version===2){
        if(frozenGrantInput!==undefined){
            const supplied=economyCampaignReadGrantInputs(frozenGrantInput,frozen).items as Record<string,unknown>[];
            const stored=(frozen.grant_inputs as Record<string,unknown>).items as Record<string,unknown>[];
            if(supplied.some(row=>!stored.some(other=>row.id===other.id&&row.stackable===other.stackable&&row.max_stack===other.max_stack)))
                throw Error('MATCH_GRANT_INPUT_INVALID');
        }
        frozenGrantInput=frozen.grant_inputs;
    }
    if(frozenGrantInput!==undefined){
        if(!frozen)throw Error('MATCH_SNAPSHOT_INVALID');
        nk=economyCampaignGrantScope(nk,frozenGrantInput,frozen,trustedSnapshot).nk;
    }
    if(frozenEquipmentInput!==undefined&&!frozen)throw Error('MATCH_SNAPSHOT_INVALID');
    let frozenHero:Record<string,unknown>|null=null;
    if(frozenHeroInput!==undefined){
        if(!frozen)throw Error('MATCH_SNAPSHOT_INVALID');
        const scope=economyCampaignGrowthScope(nk,frozenHeroInput,trustedSnapshot);frozenHero=scope.hero;
        if(frozenHero.hero_id!==heroId)throw Error('MATCH_REPORT_CONFLICT');
        nk=scope.nk;
    }
    if(frozen&&(frozen.stage_id!==stageId||frozen.difficulty_id!==difficultyId))throw Error('MATCH_REPORT_CONFLICT');
    const settlementPolicy=frozenSettlementInput===undefined?null:(trustedSnapshot?(frozenSettlementInput as Record<string,unknown>):economyCampaignReadSettlementInputs(frozenSettlementInput));
    if(settlementPolicy){
        if(!frozen||frozenEquipmentInput===undefined||frozenHeroInput===undefined)throw Error('MATCH_SNAPSHOT_INVALID');
        if(settlementPolicy.version===2)nk=economyCampaignRoadmapScope(nk,settlementPolicy.roadmap,trustedSnapshot).nk;
        const scoped=Object.create(nk) as nkruntime.Nakama;
        (scoped as unknown as {__readStaminaLimits:()=>unknown}).__readStaminaLimits=()=>settlementPolicy.stamina;
        nk=scoped;
    }
    let frozenLaw:Record<string,unknown>|null=null;
    if(frozenLawInput!==undefined){
        if(!settlementPolicy||!frozenHero)throw Error('MATCH_SNAPSHOT_INVALID');
        const scope=economyCampaignLawScope(nk,frozenLawInput,trustedSnapshot);frozenLaw=scope.law;
        if(frozenLaw.profile_version!==frozenHero.profile_version||frozenLaw.user_level!==frozenHero.user_level)throw Error('MATCH_SNAPSHOT_INVALID');
        nk=scope.nk;
    }
    const settlementNow=Date.now();
    const won = req.won === true;
    if(won&&!combatSettlementHealthValid(req.objective_hp_ratio))return stageSettlementReply({success:false,code:'INVALID_OBJECTIVE_HP',message:'Invalid objective HP report'});
    const killedEnemies = Math.max(0, Math.floor(Number(req.killed_enemies || 0)));
    const waveReached = req.wave_reached === undefined ? 0 : req.wave_reached;
    const requestedBaseExp = Number(req.base_exp || 0);
    if (!stageId || !difficultyId || !heroId || !runId || !Number.isSafeInteger(requestedBaseExp) || requestedBaseExp < 0
        || !Number.isSafeInteger(killedEnemies) || killedEnemies > 10000
        || typeof waveReached !== "number" || !Number.isSafeInteger(waveReached) || waveReached < 0 || waveReached > 1000) {
        return stageSettlementReply({ success: false, message: "Invalid stage progression request" });
    }

    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
		{ collection: "player_heroes", key: "states", userId: ctx.userId },
		{ collection: "player_inventory", key: "items", userId: ctx.userId },
		{ collection: "player_stage_runs", key: "active", userId: ctx.userId }
    ]);
    let profileObject: nkruntime.StorageObject | null = null;
    let heroesObject: nkruntime.StorageObject | null = null;
	let inventoryObject: nkruntime.StorageObject | null = null;
	let runObject: nkruntime.StorageObject | null = null;
    for (let i = 0; i < stored.length; i++) {
        if (stored[i].collection === "player_profiles") profileObject = stored[i];
        if (stored[i].collection === "player_heroes") heroesObject = stored[i];
		if (stored[i].collection === "player_inventory") inventoryObject = stored[i];
		if (stored[i].collection === "player_stage_runs") runObject = stored[i];
    }
	if (!profileObject || !heroesObject || !inventoryObject || !runObject) {
		return stageSettlementReply({ success: false, message: "Player run state is incomplete" });
	}
	const run = progressionObject(runObject.value);
	if (!combatSettlementRunMatches(run, runId)
		|| String(run.stage_id || "") !== stageId || String(run.difficulty_id || "") !== difficultyId
		|| Date.now() > Number(run.expires_at_ms || 0)) {
		return stageSettlementReply({ success: false, message: "Run validation failed" });
	}
    if (!combatSettlementItemsReady(nk,ctx.userId,run)) return stageSettlementReply({success:false,code:"ITEM_RESULT_REJECTED",message:"Combat items must reconcile before results"});
	const skipMinDuration = ctx.env?.APP_ENVIRONMENT === "develop" && ctx.env?.C277_TEST_SKIP_MIN_DURATION === "true";
	if (!skipMinDuration && won && combatSettlementVictoryTooEarly(Date.now(), Number(run.started_at_ms || 0), frozen?frozen.min_win_duration_ms:Math.max(0, Number(run.min_win_duration_ms || 0)))) {
		return stageSettlementReply({ success: false, message: "Victory reported before the server minimum run duration" });
	}

    const stageRows = frozen?[{exp_weight:1,is_boss:frozen.is_boss,arc_id:frozen.arc_id}]:nk.sqlQuery("SELECT exp_weight, is_boss, arc_id FROM game_stages WHERE id = $1", [stageId]);
	const difficultyRows = frozen?[{exp_multiplier:frozen.exp_multiplier}]:nk.sqlQuery("SELECT exp_multiplier, gold_reward, loot_table, boss_loot_table FROM game_stage_levels WHERE stage_id = $1 AND level_id = $2", [stageId, difficultyId]);
    if (stageRows.length === 0 || difficultyRows.length === 0) return stageSettlementReply({ success: false, message: "Unknown stage or difficulty" });
    const maxBaseExp = frozen?frozen.max_base_exp:Number.isSafeInteger(run.max_stage_base_exp) && run.max_stage_base_exp >= 0
        ? run.max_stage_base_exp : progressionMaxStageBaseExp(nk, stageId);
    if (requestedBaseExp > maxBaseExp) return stageSettlementReply({ success: false, message: "Invalid stage EXP" });

    const profile = progressionObject(profileObject.value);
    if (typeof sweepReconcileStageGrades === "function") sweepReconcileStageGrades(profile);
    const isBossStage = Boolean(frozen ? frozen.is_boss : stageRows[0]?.is_boss);
    const reviveUsed = won && Number(run.item_revives || 0) > 0;
    const totalRunDurationMs = Math.max(0, settlementNow - Number(run.started_at_ms || settlementNow));
    const rawBossWaveMs = req.boss_wave_duration_ms;
    const bossWaveDurationMs = (typeof rawBossWaveMs === "number" && Number.isSafeInteger(rawBossWaveMs) && rawBossWaveMs >= 0 && rawBossWaveMs <= 14400000) ? rawBossWaveMs : totalRunDurationMs;
    const gradesConfig = frozen ? frozen.grades : sweepConfig(nk).grades;
    const gradeEval = evaluateStageGradeCriteria(gradesConfig, Number(req.objective_hp_ratio), reviveUsed, bossWaveDurationMs, isBossStage, won);
    const grade = gradeEval.grade;
    if(won) sweepSetBest(profile,stageId,difficultyId,grade);
    delete profile.activity;
    const heroesData = progressionObject(heroesObject.value);
    const heroes: any[] = Array.isArray(heroesData.heroes) ? heroesData.heroes : [];
	const inventoryValue = progressionObject(inventoryObject.value);
	const inventoryItems: any[] = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
    if(frozenLaw){
        const state=profile.breakthrough,lawState=profile.than_luan,initial=frozenLaw.state as Record<string,unknown>|null;
        if(typeof profile.talent_tier!=='string'||!CULTIVATION_TIERS.some(tier=>tier.id===profile.talent_tier)
            ||typeof profile.talent_score!=='number'||!Number.isFinite(profile.talent_score)||profile.talent_score<0||profile.talent_score>100
            ||typeof profile.main_element!=='string'||!profile.main_element.length||profile.main_element.length>64
            ||!profile.element_affinities||typeof profile.element_affinities!=='object'||Array.isArray(profile.element_affinities)
            ||!Array.isArray(profile.affinity_flags)||!Array.isArray(profile.unlocked_laws)
            ||typeof profile.comprehension_points!=='number'||!Number.isFinite(profile.comprehension_points)||profile.comprehension_points<0
            ||!state||typeof state!=='object'||Array.isArray(state)||!Array.isArray(state.history)||state.in_tribulation!==false
            ||typeof state.count_rolled!=='boolean'||!Number.isSafeInteger(state.tribulation_count)||state.tribulation_count<0||state.tribulation_count>9
            ||!Number.isSafeInteger(state.failures)||state.failures<0||!Number.isSafeInteger(state.milestone_level)||state.milestone_level<0
            ||!Number.isSafeInteger(state.attempts_left)||state.attempts_left<0||state.attempts_left>CULTIVATION_MAX_ATTEMPTS
            ||(lawState===undefined&&initial!==null))throw Error('MATCH_CULTIVATION_STATE_CONFLICT');
        for(const key of Object.keys(profile.element_affinities))if(typeof profile.element_affinities[key]!=='number'
            ||!Number.isFinite(profile.element_affinities[key])||profile.element_affinities[key]<0)throw Error('MATCH_CULTIVATION_STATE_CONFLICT');
        if(lawState!==undefined&&(!lawState||typeof lawState!=='object'||Array.isArray(lawState)
            ||!Number.isSafeInteger(lawState.level)||lawState.level<Number(initial?initial.level:0)||lawState.level>Number(frozenLaw.max_level)
            ||!Number.isSafeInteger(lawState.revision)||lawState.revision<Number(initial?initial.revision:0)))throw Error('MATCH_CULTIVATION_STATE_CONFLICT');
    }
    if(settlementPolicy&&(typeof profile.stamina!=='number'||!Number.isSafeInteger(profile.stamina)||profile.stamina<0||profile.stamina>Number(economyHeroObject(settlementPolicy.stamina).stamina_storage_max)))throw Error('MATCH_STAMINA_STATE_CONFLICT');
    if(settlementPolicy&&economyCampaignJsonIdentity(economyCampaignBoostInputs(profile.gameplay_boosts))!==economyCampaignJsonIdentity(settlementPolicy.boosts))throw Error('MATCH_BOOST_STATE_CONFLICT');
    if(frozenHero){
        const caps=persistentLevelingValue(frozenHero.leveling),selected=heroes.filter(entry=>entry&&entry.hero_id===heroId&&entry.owned===true);
        if(selected.length!==1||profile.progression_version!==PROGRESSION_VERSION
            ||typeof profile.level!=='number'||!Number.isSafeInteger(profile.level)||profile.level<Number(frozenHero.user_level)||profile.level>caps.max_user_level
            ||typeof profile.exp!=='number'||!Number.isSafeInteger(profile.exp)||profile.exp<0
            ||typeof selected[0].level!=='number'||!Number.isSafeInteger(selected[0].level)||selected[0].level<Number(frozenHero.hero_level)
            ||selected[0].level>Math.min(caps.max_hero_level,profile.level)
            ||typeof selected[0].exp!=='number'||!Number.isSafeInteger(selected[0].exp)||selected[0].exp<0)
            throw Error('MATCH_GROWTH_STATE_CONFLICT');
    }
    const previousScores=campaignPlayerScoreInputs(profile,heroes,inventoryItems);
    progressionMigrate(nk, profile, heroes);
    cultivationEnsureProfile(nk, profile, false);
    const awardedRuns: string[] = Array.isArray(profile._progression_run_ids) ? profile._progression_run_ids : [];
    if (awardedRuns.indexOf(runId) !== -1) return stageSettlementReply({ success: false, message: "Run already rewarded" });
    let hero: any = null;
    for (let i = 0; i < heroes.length; i++) if (heroes[i] && String(heroes[i].hero_id || "") === heroId) hero = heroes[i];
    if (!hero || hero.owned !== true) return stageSettlementReply({ success: false, message: "Hero is not owned" });

    const multiplier = frozen?frozen.exp_multiplier:Math.max(0, Number(stageRows[0].exp_weight || 1)) * Math.max(0, Number(difficultyRows[0].exp_multiplier || 1));
    const completed: any[] = Array.isArray(profile.completed_stage_levels) ? profile.completed_stage_levels : [];
    const firstClear = won && !completed.some((entry: any) => entry
        && String(entry.stage_id) === stageId && String(entry.level_id) === difficultyId);
    // The skill-testing arena may grant temporary run levels, never persistent EXP.
    const isTrainingStage = frozen?frozen.is_training:stageId === "stage_0_1" || String(stageRows[0].arc_id || "") === "arc_0";
    const ordinaryExp = isTrainingStage ? 0 : Math.max(0, Math.round(requestedBaseExp * multiplier));
    const firstClearBonusExp = firstClear ? ordinaryExp : 0;
    const expBoostMultiplier = progressionGameplayBoostMultiplier(settlementPolicy?{gameplay_boosts:settlementPolicy.boosts}:profile, "exp",settlementNow);
    const frozenServerRate=run.server_exp_multiplier_bps===undefined?undefined:Number(run.server_exp_multiplier_bps);
    const awardedExp = progressionServerExp(nk,Math.max(0, Math.round((ordinaryExp + firstClearBonusExp) * expBoostMultiplier)),frozenServerRate);
    const boostedFirstClearBonusExp = progressionServerExp(nk,Math.max(0, Math.round(firstClearBonusExp * expBoostMultiplier)),frozenServerRate);
    const userResult = progressionApplyUser(nk, profile, awardedExp);
	cultivationEnsurePreview(nk, profile);
	["talent_tier", "talent_score", "main_element", "element_affinities", "affinity_flags",
	 "comprehension_points", "unlocked_laws", "breakthrough"].forEach((key: string) => { userResult[key] = profile[key]; });
	progressionReconcileLevelUnlocks(nk, profile);
	if (won) progressionCompleteStage(nk, profile, stageId, difficultyId);
    let heroLevel = Math.max(1, Math.min(progressionMaxHeroLevel(nk), Number(hero.level || 1)));
    let heroExp = Math.max(0, Number(hero.exp || 0)) + awardedExp;
    let heroNext = progressionNextHeroExp(nk, heroLevel);
    let heroLevelsGained = 0;
    const heroCap = Math.min(progressionMaxHeroLevel(nk), userResult.level);
    while (heroLevel < heroCap && heroNext > 0 && heroExp >= heroNext) {
        heroExp -= heroNext;
        heroLevel++;
        heroLevelsGained++;
        heroNext = progressionNextHeroExp(nk, heroLevel);
    }
    if (heroLevel >= progressionMaxHeroLevel(nk)) { heroExp = 0; heroNext = 0; }
    else heroExp = Math.min(heroExp, heroNext);
    hero.level = heroLevel;
    hero.exp = heroExp;
    hero.next_level_exp = heroNext;
	if (heroLevelsGained > 0) hero.current_attribute = progressionHeroAttributes(nk, heroId, heroLevel);
    awardedRuns.push(runId);
    profile._progression_run_ids = awardedRuns.slice(-100);

	// Durability settlement is derived from the server-issued run snapshot. The
	// client cannot choose the equipped item or the amount to subtract.
	let talismanDurability = 0;
	const snapshot = run.talisman && typeof run.talisman === "object" ? run.talisman : null;
    if(frozenEquipmentInput!==undefined){
        const durabilityPlan=economyCampaignDurabilityPlan(frozenEquipmentInput,run.talisman,inventoryItems,won,trustedSnapshot);
        if(durabilityPlan.index>=0)inventoryItems[durabilityPlan.index].durability=durabilityPlan.durability;
        talismanDurability=durabilityPlan.durability;
    }else if (snapshot) {
		const equipped = inventoryItems.find((entry: any) => entry
			&& String(entry.instance_id || "") === String(snapshot.instance_id || "")
			&& String(entry.item_id || "") === String(snapshot.item_id || ""));
		if (equipped) {
			const config = talismanConfig(nk);
			const custom = Math.max(0, Math.floor(Number(snapshot.durability_cost_per_battle || 0)));
			const fallback = won ? Number(config.default_durability_loss_win || 3) : Number(config.default_durability_loss_loss || 6);
			const durabilityLoss = custom > 0 ? (won ? custom : custom * 2) : Math.max(0, Math.floor(fallback));
			equipped.durability = Math.max(0, Number(equipped.durability === undefined ? 100 : equipped.durability) - durabilityLoss);
			talismanDurability = Number(equipped.durability || 0);
		}
	}

	const loot: any[] = [];
    const goldBoostMultiplier = progressionGameplayBoostMultiplier(settlementPolicy?{gameplay_boosts:settlementPolicy.boosts}:profile, "gold",settlementNow);
    if(won){
        const rewards=sweepRoll(frozen?frozen.loot_by_grade[grade]:sweepRewardTable(nk,stageId,difficultyId,stageRows[0],difficultyRows[0],grade));
        for(const reward of rewards){
			if (reward.resource_id === "gold") reward.quantity = Math.max(0, Math.round(Number(reward.quantity || 0) * goldBoostMultiplier));
            if(reward.item_id){
                if(!serverGrantInventoryItem(nk,inventoryItems,reward.item_id,reward.quantity))throw new Error('REWARD_ITEM_INVALID');
            }else if(reward.resource_id){
                profile.resources=progressionObject(profile.resources);
                profile.resources[reward.resource_id]=Number(profile.resources[reward.resource_id]||0)+reward.quantity;
            }
            loot.push({item_id:reward.item_id,resource_id:reward.resource_id,quantity:reward.quantity});
        }
    }
	inventoryValue.items = inventoryItems;
	run.status = "settled";
	delete run.encounter_plan;
	run.settled_at_ms = Date.now();
	run.won = won;
	run.stage_reward = { eligible: won && !isTrainingStage && (awardedExp > 0 || loot.length > 0),
        hero_id: heroId, base_exp: awardedExp, first_clear_bonus_exp: boostedFirstClearBonusExp,
        base_loot: loot.slice(), claimed: false };
    if(won&&!isTrainingStage){
        const ticketLootStart = loot.length;
        const quantity=frozen?economyCampaignTicketQuantity(frozen,Math.random()):stageTicketQuantity(nk);
        if(quantity>0){if(!serverGrantInventoryItem(nk,inventoryItems,SWEEP_TICKET,quantity))throw new Error('SWEEP_TICKET_CONFIG_MISSING');loot.push({item_id:SWEEP_TICKET,quantity});}
        if(campaignFinalBossStage(stageId,stageRows[0].is_boss)&&Math.random()<(frozen?frozen.tower_ticket_rate:Number(towerSweepConfig(nk).boss_ticket_rates[difficultyId]||0))){
            if(!serverGrantInventoryItem(nk,inventoryItems,TOWER_SWEEP_TICKET,1))throw Error('TOWER_TICKET_CONFIG_MISSING');
            loot.push({item_id:TOWER_SWEEP_TICKET,quantity:1});
        }
        // Result HUD uses stage_reward.total_loot after the initial loot event.
        // Persist ticket lines separately so summaries retain them without ads
        // multiplying or granting them a second time.
        run.stage_reward.fixed_loot = loot.slice(ticketLootStart);
    }

    const writes:nkruntime.StorageWriteRequest[] = [
        { collection: "player_profiles", key: "main", userId: ctx.userId, value: profile, permissionRead: 1, permissionWrite: 0, version: profileObject.version },
		{ collection: "player_heroes", key: "states", userId: ctx.userId, value: { heroes }, permissionRead: 1, permissionWrite: 0, version: heroesObject.version },
		{ collection: "player_inventory", key: "items", userId: ctx.userId, value: inventoryValue, permissionRead: 1, permissionWrite: 0, version: inventoryObject.version },
		{ collection: "player_stage_runs", key: "active", userId: ctx.userId, value: run, permissionRead: 1, permissionWrite: 0, version: runObject.version }
    ];
    const observations:StageSettlementObservation[]=[];
    const observe=(type:string,amount:number,context:Record<string,string>,ref_id:string)=>observations.push({type,amount,context,ref_id});
    if (won) {
        observe("stage_clear", 1, { stage_id: stageId, difficulty_id: difficultyId }, runId);
        observe("specific_stage_clear", 1, { stage_id: stageId, difficulty_id: difficultyId }, runId);
    }
    if (killedEnemies > 0) observe("enemy_kill", killedEnemies, { stage_id: stageId }, runId);
    observe("user_level_reached", Math.max(1, Number(profile.level || 1)), {}, runId);
    for (const reward of loot) {
        if (reward.item_id && Number(reward.quantity || 0) > 0) {
            observe("item_earned", Number(reward.quantity), { item_id: String(reward.item_id) }, `${runId}:${reward.item_id}`);
        }
    }
    userResult.than_luan = profile.than_luan;
    userResult.unlocked_arcs = profile.unlocked_arcs;
    userResult.unlocked_stages = profile.unlocked_stages;
    userResult.completed_stage_levels = profile.completed_stage_levels;
    userResult.stage_grades=profile.stage_grades;
	const result = stageSettlementReply({ success: true, grade, grade_criteria: gradeEval.criteria, best_grade:(profile.stage_grades||{})[stageId+':'+difficultyId]||'', stage_reward: stageRewardSummary(run), exp_awarded: awardedExp, first_clear: firstClear,
		first_clear_bonus_exp: boostedFirstClearBonusExp, gameplay_boosts: {exp:expBoostMultiplier,gold:goldBoostMultiplier}, profile: userResult,
		inventory: inventoryValue, resources: profile.resources, loot, talisman_durability: talismanDurability, hero: {

        hero_id: heroId, level: heroLevel, exp: heroExp, next_level_exp: heroNext, levels_gained: heroLevelsGained,
        current_attribute: hero.current_attribute || {}
    }},writes,observations,profile,{ wave_reached: waveReached, killed_enemies: killedEnemies, won, stage_id: stageId, difficulty_id: difficultyId, hero_id: heroId, is_training: isTrainingStage });
    result.refreshPlayerScores=previousScores!==campaignPlayerScoreInputs(profile,heroes,inventoryItems);
    return result;
}
const awardStageProgression:nkruntime.RpcFunction=(ctx,_logger,nk,payload):string=>{
    const plan=prepareStageSettlement(ctx,nk,payload);
    if(plan.writes.some(row=>row.collection==='player_stage_runs'&&row.value.match_session_id))
        return economyMatchError('MATCH_FEATURE_UNAVAILABLE');
    const clear = plan.observations.find(observation => observation.type === "specific_stage_clear");
    if (clear && plan.writes.length && typeof dailyStageBountyWrite === "function") {
        const bounty = dailyStageBountyWrite(nk, ctx.userId, plan.leaderboardProfile, Date.now(),
            String(clear.context.stage_id || ""), String(clear.context.difficulty_id || ""), clear.amount);
        if (bounty) plan.writes.push(bounty);
    }
    if(plan.writes.length)nk.storageWrite(plan.writes);
    for(const observation of plan.observations)eventRecord(nk,ctx.userId,observation.type,observation.amount,observation.context,observation.ref_id);
    if(plan.refreshPlayerScores!==false&&plan.leaderboardProfile&&typeof writePlayerLeaderboardRecords==='function'){
        try{writePlayerLeaderboardRecords(nk,ctx.userId,plan.leaderboardProfile,plan.leaderboardProfile.display_name);}catch(_lbErr){}
    }
    if(plan.leaderboardProfile&&plan.runLeaderboard&&typeof writeStageRunLeaderboardRecords==='function'){
        try{writeStageRunLeaderboardRecords(nk,ctx.userId,plan.leaderboardProfile,plan.runLeaderboard,String(plan.leaderboardProfile.display_name||''));}catch(_runLbErr){}
    }
    if(clear&&plan.writes.length&&typeof maybeRecordStageLowestClear==='function'){
        const profileObj=(plan.leaderboardProfile||{}) as Record<string,unknown>;
        const info=typeof extractProfileCombatPower==='function'
            ? extractProfileCombatPower(nk,ctx.userId,Object.keys(profileObj).length?profileObj:null)
            : {power:0,displayName:'',avatarUrl:''};
        maybeRecordStageLowestClear(
            ctx,_logger,nk,
            String(clear.context.stage_id||''),
            String(clear.context.difficulty_id||''),
            info.power,
            info.displayName,
            info.avatarUrl,
            String(plan.runLeaderboard?.hero_id||'')
        );
    }
    if(plan.writes.length&&typeof recordStageEndTelemetry==='function'){
        try{
            const parsedResp=JSON.parse(plan.response||'{}');
            if(parsedResp&&parsedResp.success===true){
                const runWrite=plan.writes.find(w=>w.collection==='player_stage_runs');
                const runVal:any=runWrite?runWrite.value:{};
                const profWrite=plan.writes.find(w=>w.collection==='player_profiles');
                const profVal:any=profWrite?profWrite.value:{};
                const stageId=String(plan.runLeaderboard?.stage_id||runVal.stage_id||'');
                const arcRows=stageId?nk.sqlQuery('SELECT arc_id FROM game_stages WHERE id=$1',[stageId]):[];
                const won=Boolean(plan.runLeaderboard?plan.runLeaderboard.won:runVal.won===true);
                const durSec=Math.max(0,Math.round((Number(runVal.settled_at_ms||Date.now())-Number(runVal.started_at_ms||Date.now()))/1000));
                const newLv=Math.max(1,Number(profVal.level||1));
                const prevLv=Math.max(1,newLv-(Number(parsedResp.profile?.levels_gained||0)));
                const cp=typeof extractCombatPowerScore==='function'?extractCombatPowerScore(profVal.combat_power):0;
                recordStageEndTelemetry(nk,_logger,ctx.userId,{
                    won,
                    runId:String(runVal.run_id||''),
                    arcId:arcRows.length?String(arcRows[0].arc_id||''):'',
                    stageId,
                    difficultyId:String(plan.runLeaderboard?.difficulty_id||runVal.difficulty_id||''),
                    heroId:String(plan.runLeaderboard?.hero_id||runVal.hero_id||''),
                    durationSec:durSec,
                    failWave:Number(plan.runLeaderboard?.wave_reached||0),
                    combatPower:cp,
                    recommendedPower:Number(runVal.recommended_power||0),
                    grade:String(parsedResp.grade||''),
                    failReason:won?'':'defeat',
                    oldLevel:prevLv,
                    newLevel:newLv,
                });
            }
        }catch(_telErr){}
    }
    return plan.response;
};

function stageRewardSummary(run: any): any {
    const snapshot = run.stage_reward || {};
    const factor = snapshot.claimed === true ? Number(snapshot.multiplier || 1) : 1;
    return { run_id: String(run.run_id || ""), eligible: snapshot.eligible === true, claimed: snapshot.claimed === true,
        multiplier: factor, total_exp: Math.max(0, Number(snapshot.base_exp || 0)) * factor,
        first_clear_bonus_exp: Math.max(0, Number(snapshot.first_clear_bonus_exp || 0)) * factor,
        total_loot: (Array.isArray(snapshot.base_loot) ? snapshot.base_loot : []).map((r: any) => Object.assign({}, r, { quantity: Number(r.quantity) * factor }))
            .concat((Array.isArray(snapshot.fixed_loot) ? snapshot.fixed_loot : []).map((r:any)=>Object.assign({},r))) };
}

function readSettledRewardRun(nk: nkruntime.Nakama, userId: string, runId: string): any {
    const rows = nk.storageRead([{collection: "player_stage_runs", key: "active", userId}]);
    if (!rows.length) return null;
    const run = rows[0].value;
    if (String(run.run_id || "") !== runId || run.status !== "settled" || run.won !== true
        || !run.stage_reward || run.stage_reward.eligible !== true) return null;
    return {object: rows[0], run};
}

function grantStageRewardMultiplier(nk: nkruntime.Nakama, userId: string, adSessionId: string, multiplier: number, limit: number): any {
    const sessions = nk.sqlQuery("SELECT context FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2", [adSessionId, userId]);
    const context = sessions.length ? objectValue(parseJsonb(sessions[0].context)) : {};
    const stored = readSettledRewardRun(nk, userId, String(context.run_id || ""));
    if (!stored) return {granted: false, message: "Winning result is no longer available"};
    const run = stored.run, snapshot = run.stage_reward;
    if (snapshot.claimed) {
        if (snapshot.ad_session_id === adSessionId) return {granted: true, reward_type: "stage_reward_x2", stage_reward: stageRewardSummary(run)};
        // A different verified session lost the storage CAS race. It did not
        // grant rewards, so its reservation must not spend another daily use.
        nk.sqlExec("DELETE FROM monetization_daily_reward_claims WHERE ad_session_id=$1 AND user_id=$2", [adSessionId, userId]);
        nk.sqlExec("UPDATE monetization_ad_rewards SET status='rejected' WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
        return {granted: false, message: "This victory already received its multiplier"};
    }
    if (!Number.isSafeInteger(multiplier) || multiplier < 2 || multiplier > 10 || limit <= 0) return {granted: false, message: "Reward multiplier config is disabled"};
    const rows = nk.storageRead([
        {collection: "player_profiles", key: "main", userId},
        {collection: "player_heroes", key: "states", userId},
        {collection: "player_inventory", key: "items", userId}
    ]);
    const p = rows.find((r: any) => r.collection === "player_profiles"), h = rows.find((r: any) => r.collection === "player_heroes"),
        inv = rows.find((r: any) => r.collection === "player_inventory");
    if (!p || !h || !inv) return {granted: false, message: "Player reward state missing"};
    const hero = (h.value.heroes || []).find((r: any) => String(r.hero_id) === snapshot.hero_id && r.owned === true);
    if (!hero) return {granted: false, message: "Reward hero is not owned"};
    const claim = reserveDailyRewardClaim(nk, userId, "stage_reward_x2_ad", adSessionId, limit);
    if (!claim) return {granted: false, message: "Daily victory reward quota reached"};
    const extraExp = Number(snapshot.base_exp) * (multiplier - 1);
    const profile = p.value;
    const userResult = progressionApplyUser(nk, profile, extraExp);
    cultivationEnsurePreview(nk, profile);
    progressionReconcileLevelUnlocks(nk, profile);
    let level = Math.max(1, Math.min(progressionMaxHeroLevel(nk), Number(hero.level || 1)));
    let exp = Math.max(0, Number(hero.exp || 0)) + extraExp;
    let next = progressionNextHeroExp(nk, level);
    const beforeLevel = level;
    while (level < Math.min(progressionMaxHeroLevel(nk), userResult.level) && next > 0 && exp >= next) {
        exp -= next; level++; next = progressionNextHeroExp(nk, level);
    }
    if (level >= progressionMaxHeroLevel(nk)) { exp = 0; next = 0; }
    else exp = Math.min(exp, next);
    hero.level = level; hero.exp = exp; hero.next_level_exp = next;
    if (level > beforeLevel) hero.current_attribute = progressionHeroAttributes(nk, snapshot.hero_id, level);
    inv.value.items = Array.isArray(inv.value.items) ? inv.value.items : [];
    profile.resources = profile.resources || {};
    for (const reward of snapshot.base_loot) {
        const quantity = Number(reward.quantity) * (multiplier - 1);
        if (!Number.isSafeInteger(quantity) || quantity <= 0) throw Error("Invalid settled reward quantity");
        if (reward.item_id) addStoreInventoryItem(nk, inv.value.items, String(reward.item_id), quantity);
        else if (["gold", "gems"].indexOf(String(reward.resource_id)) >= 0) profile.resources[reward.resource_id] = Math.max(0, Number(profile.resources[reward.resource_id] || 0)) + quantity;
        else throw Error("Unknown settled reward");
    }
    snapshot.claimed = true; snapshot.multiplier = multiplier; snapshot.ad_session_id = adSessionId;
    nk.storageWrite([
        {collection: "player_profiles", key: "main", userId, value: profile, version: p.version, permissionRead: 1, permissionWrite: 0},
        {collection: "player_heroes", key: "states", userId, value: h.value, version: h.version, permissionRead: 1, permissionWrite: 0},
        {collection: "player_inventory", key: "items", userId, value: inv.value, version: inv.version, permissionRead: 1, permissionWrite: 0},
        {collection: "player_stage_runs", key: "active", userId, value: run, version: stored.object.version, permissionRead: 1, permissionWrite: 0}
    ]);
    return {granted: true, reward_type: "stage_reward_x2", reward_amount: multiplier, stage_reward: stageRewardSummary(run)};
}

const tribulationAction: nkruntime.RpcFunction = (
    ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string
): string => {
    let request: any = {};
    try { request = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ ok: false, message: "Invalid JSON" }); }
    const action = String(request.action || "");
    if (["start", "success", "fail"].indexOf(action) === -1) return JSON.stringify({ ok: false, message: "Invalid action" });
    const hpRatio = Number(request.hp_ratio || 0);
    if (!Number.isFinite(hpRatio) || hpRatio < 0 || hpRatio > 1) return JSON.stringify({ ok: false, message: "Invalid hp_ratio" });
	const encounterId = String(request.encounter_id || "");
	const durationMs = Math.floor(Number(request.duration_ms || 0));
	const wavesCleared = Math.floor(Number(request.waves_cleared || 0));
    let operation:EconomyProfileCommand|null=null;
    if(ctx.env?.LOG_ECONOMY_ENABLED==='true'){
        try{
            operation=economyProfileBegin(ctx,nk,action==='start'?'tribulation_start':'tribulation_finish',
                JSON.stringify({request_id:action==='start'?request.request_id:'tribulation_finish_'+encounterId}),
                action==='start'?{request_id:request.request_id,combat_items_protocol:request.combat_items_protocol}
                    :{encounter_id:encounterId,action,hp_ratio:hpRatio,duration_ms:durationMs,waves_cleared:wavesCleared});
            if(operation&&operation.prior!==null){
                if(action==='start'&&typeof attachCombatStartBundle==='function')return attachCombatStartBundle(ctx,_logger,nk,payload,operation.prior,'tribulation');
                return operation.prior;
            }
        }catch(error){return economyProfileError(error);}
    }
    const objects = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (objects.length === 0) return JSON.stringify({ ok: false, message: "Player profile is missing" });
    const object = objects[0]; const profile = progressionObject(object.value);
    cultivationEnsureProfile(nk, profile, false);
    const level = Math.max(1, Math.min(progressionMaxUserLevel(nk), Number(profile.level || 1)));
    const threshold = progressionNextUserExp(nk, level);
    const ready = isBreakthroughMilestone(nk, level) && threshold > 0 && Number(profile.exp || 0) >= threshold;
    let state = profile.breakthrough;

    if (action === "start") {
        const block=sweepCombatError(profile);if(block)return JSON.stringify(block);
        if(request.combat_items_protocol!==1)return JSON.stringify({ok:false,code:"CLIENT_UPDATE_REQUIRED",message:"Update client for combat item reconciliation"});
        const runs=nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}]);
        if(runs.length&&runs[0].value.status==='active'&&Number(runs[0].value.expires_at_ms)>Date.now())return JSON.stringify({ok:false,success:false,code:'COMBAT_ACTIVE',message:'Combat is active'});
        const pendingPouches=nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}]);
        if(pendingPouches.length&&!pendingPouches[0].value.closed&&state.in_tribulation!==true)return JSON.stringify({ok:false,code:"POUCH_RECOVERY_REQUIRED",message:"Reconcile the previous item pouch first"});
        if (!ready) return JSON.stringify({ ok: false, message: "Breakthrough is not ready" });
        if (state.in_tribulation === true) {
            if (typeof request.request_id==="string" && request.request_id===state.start_request_id){
                const out=JSON.stringify({ok:true,profile});
                return typeof attachCombatStartBundle==='function'?attachCombatStartBundle(ctx,_logger,nk,payload,out,'tribulation'):out;
            }
            return JSON.stringify({ ok: false, message: "Tribulation is already in progress" });
        }
        if (Number(state.milestone_level || 0) !== level) state = cultivationDefaultBreakthrough(state.history);
        state.milestone_level = level;
        if (state.count_rolled !== true) { state.tribulation_count = cultivationRollWaves(profile); state.count_rolled = true; }
        if (Number(state.attempts_left || 0) <= 0) return JSON.stringify({ ok: false, message: "No attempts remaining" });
		cultivationPhase2Encounter(state);
        const auraConfig=thanLuanConfig(nk);
        state.than_luan_snapshot=thanLuanBattleSnapshot(profile,auraConfig);
        state.meridian_snapshot=typeof mrdBattleSnapshot==='function'?mrdBattleSnapshot(nk,ctx.userId,profile):{};
        const tribHeroRows=nk.storageRead([{collection:'player_heroes',key:'states',userId:ctx.userId}]);
        const tribHeroId=String(profile.selected_hero_id||'hero_1');
        const tribHeroEntry=cpArray(tribHeroRows[0]?.value?.heroes).find((h:any)=>h&&String(h.hero_id||'')===tribHeroId);
        const tribHeroLvl=Math.max(1,Math.floor(Number(tribHeroEntry?.level||1)));
        state.domain_snapshot=typeof hdBattleSnapshot==='function'?hdBattleSnapshot(nk,ctx.userId,profile,tribHeroId,tribHeroLvl):{};
        state.combat_items_protocol=1;
        state.start_request_id=request.request_id;
        state.in_tribulation = true; state.penalty_applied = false; profile.breakthrough = state;
        profile.activity={type:'combat',activity_id:state.encounter_id};
        if(operation){
            const out=economyProfileCommit(ctx,nk,operation,object.version,profile,
                {success:true,ok:true,outcome_success:false,attempts_left:state.attempts_left,tribulation_count:state.tribulation_count,
                    than_luan_snapshot:state.than_luan_snapshot,meridian_snapshot:state.meridian_snapshot,domain_snapshot:state.domain_snapshot,encounter:{id:state.encounter_id,seed:state.encounter_seed,
                        ruleset_version:state.ruleset_version,skill_set:state.skill_set,server_started_at:state.started_at},profile});
            return typeof attachCombatStartBundle==='function'?attachCombatStartBundle(ctx,_logger,nk,payload,out,'tribulation'):out;
        }
        nk.storageWrite([{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: object.version }]);
        const out=JSON.stringify({ ok: true, outcome_success: false, attempts_left: state.attempts_left,
			tribulation_count: state.tribulation_count, than_luan_snapshot: state.than_luan_snapshot, meridian_snapshot: state.meridian_snapshot, domain_snapshot: state.domain_snapshot, encounter: { id: state.encounter_id, seed: state.encounter_seed, ruleset_version: state.ruleset_version, skill_set: state.skill_set, server_started_at: state.started_at }, profile });
        return typeof attachCombatStartBundle==='function'?attachCombatStartBundle(ctx,_logger,nk,payload,out,'tribulation'):out;
    }

    if (state.in_tribulation !== true || Number(state.milestone_level || 0) !== level || !ready) {
        return JSON.stringify({ ok: false, message: "No active tribulation" });
    }
	if (encounterId === "" || encounterId !== String(state.encounter_id || "")) return JSON.stringify({ ok: false, message: "Invalid encounter" });
	if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 3600000) return JSON.stringify({ ok: false, message: "Invalid encounter duration" });
	if (action === "success" && (wavesCleared < Number(state.tribulation_count || 1) || wavesCleared > Number(state.tribulation_count || 1))) return JSON.stringify({ ok: false, message: "Invalid waves cleared" });
    if (state.combat_items_protocol===1 && !combatPouchReady(nk,ctx.userId,encounterId)) return JSON.stringify({ok:false,code:"ITEM_RESULT_REJECTED",message:"Combat items must reconcile before results"});
    state.in_tribulation = false;
    delete profile.activity;
    if (action === "fail") {
        state.failures = Math.max(0, Number(state.failures || 0)) + 1;
        state.attempts_left = Math.max(0, Number(state.attempts_left || CULTIVATION_MAX_ATTEMPTS) - 1);
        let penaltyApplied = false;
        if (state.attempts_left <= 0) {
            profile.exp = Math.max(0, Number(profile.exp || 0) - Math.round(threshold * 0.3));
            state.attempts_left = CULTIVATION_MAX_ATTEMPTS; state.penalty_applied = true; penaltyApplied = true;
        }
        if(operation)return economyProfileCommit(ctx,nk,operation,object.version,profile,
            {success:true,ok:true,outcome_success:false,old_level:level,new_level:level,
                attempts_left:state.attempts_left,penalty_applied:penaltyApplied,profile});
        nk.storageWrite([{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: object.version }]);
        return JSON.stringify({ ok: true, outcome_success: false, old_level: level, new_level: level,
            attempts_left: state.attempts_left, penalty_applied: penaltyApplied, profile });
    }

    const waves = Math.max(1, Math.min(9, Number(state.tribulation_count || 1)));
    const failures = Math.max(0, Number(state.failures || 0));
    cultivationEnsureSources(profile);
    profile.level = Math.min(progressionMaxUserLevel(nk), level + 1);
    profile.element_sources.growth_levels = profile.level;
    cultivationRebuildSources(profile);
    profile.exp = Math.max(0, Number(profile.exp || 0) - threshold);
    profile.next_level_exp = progressionNextUserExp(nk, profile.level);
    profile.progression_version = PROGRESSION_VERSION;
    const reward = cultivationReward(profile, waves, failures, hpRatio);
    const history = Array.isArray(state.history) ? state.history : [];
    history.push({ level: profile.level, waves, failures, gains: reward.gains });
    profile.breakthrough = cultivationDefaultBreakthrough(history);
    progressionApplyUser(nk, profile, 0);
    progressionReconcileLevelUnlocks(nk, profile);
    let committed:string|null=null;
    if(operation)committed=economyProfileCommit(ctx,nk,operation,object.version,profile,
        {success:true,ok:true,outcome_success:true,old_level:level,new_level:profile.level,
            attempts_left:CULTIVATION_MAX_ATTEMPTS,penalty_applied:false,reward,profile});
    else nk.storageWrite([{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
        permissionRead: 1, permissionWrite: 0, version: object.version }]);
    if (typeof writePlayerLeaderboardRecords === "function") {
        try {
            writePlayerLeaderboardRecords(nk, ctx.userId, profile, profile.display_name);
        } catch (_lbErr) { }
    }
    if(committed!==null)return committed;
    return JSON.stringify({ ok: true, outcome_success: true, old_level: level, new_level: profile.level,
        attempts_left: CULTIVATION_MAX_ATTEMPTS, penalty_applied: false, reward, profile });
};

// C186: separate from the disposable combat sandbox's identity gate.
function adminExpTestAllowed(ctx: nkruntime.Context, nk: nkruntime.Nakama): boolean {
    return isConfigAdmin(ctx);
}
const adminExpTestAccess: nkruntime.RpcFunction = (ctx,_logger,nk) =>
    JSON.stringify({success:true,allowed:adminExpTestAllowed(ctx,nk)});
const adminExpTest: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    const fail=(code:string)=>JSON.stringify({success:false,code});
    if(!adminExpTestAllowed(ctx,nk))return fail("FORBIDDEN");
    let req:any;try{req=JSON.parse(payload||"{}");}catch(_){return fail("INVALID_REQUEST");}
    if(!req||typeof req.hero_id!=="string")return fail("INVALID_REQUEST");
    const reason = typeof req.reason === "string" && req.reason.trim() ? req.reason.trim().slice(0, 500) : "admin_exp_test";
    let operation: EconomyProfileCommand|null = null;
    if (ctx.env?.LOG_ECONOMY_ENABLED === 'true') {
        try {
            operation = economyProfileBegin(ctx,nk,'admin_exp_test',payload,{hero_id:req.hero_id,reason});
            if (operation?.prior) return operation.prior;
        } catch (error) { return economyProfileError(error); }
    }
    const rows=nk.storageRead([{collection:"player_profiles",key:"main",userId:ctx.userId},
        {collection:"player_heroes",key:"states",userId:ctx.userId},
        {collection:"player_stage_runs",key:"active",userId:ctx.userId}]);
    const p=rows.find(r=>r.collection==="player_profiles"),h=rows.find(r=>r.collection==="player_heroes"),run=rows.find(r=>r.collection==="player_stage_runs");
    if(!p||!h)return fail("STATE_MISSING");
    if(p.value.activity || sweepActive(p.value) || (p.value.breakthrough||{}).in_tribulation===true || (run && run.value.status==="active"))return fail("ACTIVITY_ACTIVE");
    const hero=(h.value.heroes||[]).find((r:any)=>r.hero_id===req.hero_id&&r.owned===true);
    if(!hero)return fail("HERO_NOT_OWNED");
    const userLevel=Number(p.value.level),heroLevel=Number(hero.level);
    if(!Number.isSafeInteger(userLevel)||userLevel<1||userLevel>progressionMaxUserLevel(nk)||!Number.isSafeInteger(heroLevel)||heroLevel<1||heroLevel>progressionMaxHeroLevel(nk))return fail("STATE_INVALID");
    const level=Math.max(heroLevel,Math.min(userLevel,progressionMaxHeroLevel(nk)));
    const next=level>=progressionMaxHeroLevel(nk)?0:progressionNextHeroExp(nk,level);
    const attrs=progressionHeroAttributes(nk,req.hero_id,level);
    if((level<progressionMaxHeroLevel(nk)&&!(next>0))||!attrs||!Object.keys(attrs).length)return fail("CONFIG_INVALID");
    hero.level=level;hero.exp=0;hero.next_level_exp=next;hero.current_attribute=attrs;
    const response = {success:true,hero};
    try {
        if (operation) return economyProfileCommit(ctx,nk,operation,p.version,p.value,response,
            [{collection:'player_heroes',expected_version:h.version,value:h.value}]);
        nk.storageWrite([
        {collection:"player_profiles",key:"main",userId:ctx.userId,value:p.value,version:p.version,permissionRead:1,permissionWrite:0},
        {collection:"player_heroes",key:"states",userId:ctx.userId,value:h.value,version:h.version,permissionRead:1,permissionWrite:0}]);}
    catch(error){return operation ? economyProfileError(error) : fail("STATE_CONFLICT");}
    return JSON.stringify(response);
};

// C192: derive advanced modes from complete, authoritative arc catalogs.
function progressionArcModeRows(nk:nkruntime.Nakama):any[] {
    return nk.sqlQuery("SELECT s.id AS stage_id,s.arc_id,l.level_id FROM game_stages s JOIN game_stage_levels l ON l.stage_id=s.id ORDER BY s.arc_id,s.sort_order,l.sort_order",[]);
}
function progressionArcModeFromRows(profile:any,stageId:string,mode:string,rows:any[]):boolean {
    if(mode!=='normal'&&mode!=='epic'&&mode!=='legend')return false;
    const target=rows.find(r=>r.stage_id===stageId&&r.level_id===mode);
    if(!target)return false;
    if(target.arc_id==='arc_0')return true;
    if(!target.arc_id)return false;
    const arc=rows.filter(r=>r.arc_id===target.arc_id),normal=arc.filter(r=>r.level_id==='normal');
    if(!normal.length)return false;
    const completed=Array.isArray(profile.completed_stage_levels)?profile.completed_stage_levels:[];
    const cleared=(stageId:string,required:string)=>completed.some((c:any)=>c&&c.stage_id===stageId&&c.level_id===required);
    const all=(required:string)=>normal.every(stage=>arc.some(r=>r.stage_id===stage.stage_id&&r.level_id===required)&&cleared(stage.stage_id,required));
    if(mode==='epic'&&!all('normal'))return false;
    if(mode==='legend'&&(!all('normal')||!all('epic')))return false;
    const index=normal.findIndex(stage=>stage.stage_id===stageId);
    return index>=0&&(index===0||cleared(normal[index-1].stage_id,mode));
}
function progressionArcModeAllowed(nk:nkruntime.Nakama,profile:any,stageId:string,mode:string):boolean {
    const stageRows = nk.sqlQuery('SELECT arc_id, sort_order FROM game_stages WHERE id = $1', [stageId]);
    if (!stageRows.length || !progressionCampaignArcAllowed(nk, profile, String(stageRows[0].arc_id))) return false;
    return progressionArcModeFromRows(profile,stageId,mode,progressionArcModeRows(nk));
}

function progressionCampaignArcAllowed(nk:nkruntime.Nakama,profile:any,arcId:string):boolean {
    if (arcId === 'arc_0') return true;
    const arcs = nk.sqlQuery('SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order', []).filter((arc:any)=>arc.id !== 'arc_0');
    const index = arcs.findIndex((arc:any)=>arc.id === arcId);
    if (index < 0 || Number(profile.level || 1) < Number(arcs[index].level_min || 1)) return false;
    if (index === 0) return true;
    const stages = nk.sqlQuery('SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order', [arcs[index-1].id]);
    const completed = Array.isArray(profile.completed_stage_levels) ? profile.completed_stage_levels : [];
    return stages.length > 0 && stages.every((stage:any)=>completed.some((entry:any)=>entry.stage_id === stage.id && entry.level_id === 'normal'));
}
function progressionReconcileArcModes(nk:nkruntime.Nakama,profile:any):boolean {
    const rows=progressionArcModeRows(nk),stages=Array.isArray(profile.unlocked_stages)?profile.unlocked_stages:[];
    const before=JSON.stringify(stages);
    // Stage IDs are unique across arcs. Keep player progress local to this call.
    const catalog:any=Object.create(null), cleared:any=Object.create(null), arcs:any=Object.create(null);
    const positions:any=Object.create(null);
    stages.forEach((s:any,i:number)=>{
        const id=String(s.stage_id||s);
        if(positions[id]===undefined)positions[id]=i;
    });
    for(const c of Array.isArray(profile.completed_stage_levels)?profile.completed_stage_levels:[]){
        if(c&&typeof c.stage_id==='string'&&typeof c.level_id==='string'){
            const modes=cleared[c.stage_id]||(cleared[c.stage_id]=Object.create(null));
            modes[c.level_id]=true;
        }
    }
    for(const r of rows){
        const modes=catalog[r.stage_id]||(catalog[r.stage_id]=Object.create(null));
        modes[r.level_id]=true;
    }
    const normal=rows.filter(r=>r.level_id==='normal'&&r.arc_id&&r.arc_id!=='arc_0');
    for(const r of normal){
        const arc=arcs[r.arc_id]||(arcs[r.arc_id]={normal:true,epic:true,previous:null});
        const done=cleared[r.stage_id];
        if(!done||!done.normal)arc.normal=false;
        if(!done||!done.epic||!catalog[r.stage_id].epic)arc.epic=false;
    }
    for(const row of normal){
        const id=row.stage_id, arc=arcs[row.arc_id], previous=arc.previous;
        arc.previous=cleared[id]||Object.create(null);
        const epic=arc.normal&&catalog[id].epic&&(!previous||previous.epic);
        const index=positions[id];
        let entry=stages[index];
        if(!entry&&epic){
            entry={stage_id:id,unlocked_levels:['normal']};stages.push(entry);
        }
        if(typeof entry==='string'){entry={stage_id:id,unlocked_levels:['normal']};stages[index]=entry;}
        if(!entry||typeof entry!=='object')continue;
        const levels:string[]=[];
        if(!previous||previous.normal)levels.push('normal');
        if(epic)levels.push('epic');
        if(arc.normal&&arc.epic&&catalog[id].legend&&(!previous||previous.legend))levels.push('legend');
        entry.unlocked_levels=levels;
    }
    if(JSON.stringify(stages)===before)return false;
    profile.unlocked_stages=stages;return true;
}

// ============================================================================
// Content Release Store & Snapshot V4 (release_id + ID + dynamic player state)
// ============================================================================

const _C401_REL_CACHE = new Map<string, Record<string, unknown>>();
const _C401_STAGE_CACHE = new Map<string, Record<string, unknown>>();
const _C401_SETTLE_CACHE = new Map<string, Record<string, unknown>>();
function c401CachePut(map: Map<string, Record<string, unknown>>, key: string, val: Record<string, unknown>, max: number): void {
    if (map.size >= max) map.clear();
    map.set(key, val);
}

function getActiveContentReleaseId(nk: nkruntime.Nakama): string {
    const cat = (nk as any).__c277Catalog as C277StaticCatalog | undefined;
    if (cat && cat.activeReleaseId) return cat.activeReleaseId;
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    try {
        const rows = rawNk.sqlQuery("SELECT release_id FROM log_economy.content_release_active WHERE id=1", []);
        return rows.length && rows[0].release_id ? String(rows[0].release_id) : '';
    } catch (_) { return ''; }
}

function c401IsV4Enabled(ctx: nkruntime.Context, nk: nkruntime.Nakama): boolean {
    if (ctx.env && ctx.env.MATCH_SNAPSHOT_V4_ENABLED === 'false') return false;
    return !!getActiveContentReleaseId(nk);
}

function c401BuildSkillLevelMap(atlas: Record<string, unknown>): Record<string, Record<number, unknown>> {
    const map: Record<string, Record<number, unknown>> = Object.create(null);
    for (const skId of Object.keys(atlas)) {
        const sk = atlas[skId] as Record<string, unknown> | undefined;
        if (!sk || !Array.isArray(sk.levels)) continue;
        const lvls: Record<number, unknown> = Object.create(null);
        for (const lrow of sk.levels as Record<string, unknown>[]) {
            if (lrow && typeof lrow.level === 'number') lvls[lrow.level] = lrow;
        }
        map[skId] = lvls;
    }
    return map;
}

function c401CompactStageDoc(
    doc: Record<string, unknown>,
    framework: Record<string, unknown>,
    difficulty: string,
    _contentVersion: string,
    skillLevelMap?: Record<string, Record<number, unknown>>,
    nativeRefIds?: string[]
): {
    stageDoc: Record<string, unknown>;
    species: string[];
    skills: string[];
    templates: string[];
    totalCount: number;
    totalExp: number;
    minTime: number;
} {
    const rules = economyHeroObject(doc.stage_rules || {});
    const isV2 = Number(rules.enemy_framework_version) === 2;
    const isDesigner = Number(rules.stage_designer_version) === 1;
    const authoredTpls = economyHeroObject(framework.loadout_templates || {});
    const atlas = economyHeroObject(framework.skill_atlas || {});
    const wavesIn = Array.isArray(doc.waves) ? doc.waves as Record<string, unknown>[] : [];
    if (!wavesIn.length || wavesIn.length > 100) throw Error('MATCH_WAVE_INPUTS_INVALID');

    const speciesSet = new Set<string>();
    const skillsSet = new Set<string>();
    const templatesSet = new Set<string>();
    let totalCount = 0;
    let totalExp = 0;
    const frozenWaves: Record<string, unknown>[] = [];

    for (const w of wavesIn) {
        const rawEntries = Array.isArray(w.entries) ? w.entries as Record<string, unknown>[] : [];
        if (!rawEntries.length || rawEntries.length > 100) throw Error('MATCH_WAVE_INPUTS_INVALID');
        const frozenEntries: Record<string, unknown>[] = [];
        for (const rawEntry of rawEntries) {
            if (!isV2) {
                const count = Number(rawEntry.count);
                const rawExp = rawEntry.exp !== undefined ? rawEntry.exp : (rawEntry.modifiers as Record<string, unknown> | undefined)?.exp;
                const exp = rawExp === undefined ? 0 : Number(rawExp);
                if (!Number.isSafeInteger(count) || count < 0 || count > 10000 || !Number.isSafeInteger(exp) || exp < 0) {
                    throw Error('MATCH_WAVE_INPUTS_INVALID');
                }
                totalCount += count;
                totalExp += count * exp;
                frozenEntries.push(rawEntry);
                continue;
            }
            const ovs = economyHeroObject(rawEntry.difficulty_overrides || {});
            const eff = isDesigner ? Object.assign({}, rawEntry) : ecEffectiveEntry(rawEntry, ovs[difficulty] || {});
            if (!isDesigner) {
                delete eff.difficulty_overrides;
                const vErr = ecValidateEntry(eff, framework, doc, skillLevelMap);
                if (vErr) throw Error('MATCH_WAVE_INPUTS_INVALID: ' + vErr);
            }
            const count = Number(eff.count);
            const exp = Number(eff.exp);
            if (!Number.isSafeInteger(count) || count < 1 || count > 1000 || !Number.isSafeInteger(exp) || exp < 0) {
                throw Error('MATCH_WAVE_INPUTS_INVALID');
            }
            totalCount += count;
            totalExp += count * exp;
            if (typeof eff.species_id === 'string') speciesSet.add(eff.species_id);
            const modes = isDesigner ? ['normal', 'epic', 'legend'] : [difficulty];
            for (const m of modes) {
                const mEff = isDesigner ? ecEffectiveEntry(rawEntry, ovs[m] || {}) : eff;
                let branches: unknown[] = [];
                if (typeof mEff.loadout_template_id === 'string' && mEff.loadout_template_id) {
                    const tid = mEff.loadout_template_id;
                    if (!Object.prototype.hasOwnProperty.call(authoredTpls, tid)) throw Error('MATCH_WAVE_INPUTS_INVALID');
                    templatesSet.add(tid);
                    branches = Object.values(economyHeroObject(authoredTpls[tid]));
                } else if (mEff.skills_by_element && typeof mEff.skills_by_element === 'object') {
                    branches = Object.values(economyHeroObject(mEff.skills_by_element));
                } else if (Array.isArray(mEff.skills)) {
                    branches = [mEff.skills];
                }
                for (const refs of branches) {
                    if (!Array.isArray(refs)) throw Error('MATCH_WAVE_INPUTS_INVALID');
                    for (const ref of refs) {
                        const skId = (ref as Record<string, unknown>)?.skill_id;
                        if (typeof skId === 'string' && skId) skillsSet.add(skId);
                    }
                }
            }
            frozenEntries.push(eff);
        }
        const fwOut: Record<string, unknown> = { id: w.id, display_name: w.display_name || '', entries: frozenEntries };
        if (w.element_rates !== undefined) fwOut.element_rates = w.element_rates;
        frozenWaves.push(fwOut);
    }

    if (totalCount < 1 || totalCount > 10000 || !Number.isSafeInteger(totalExp)) throw Error('MATCH_WAVE_INPUTS_LIMIT');

    // Include native_defaults + enemy_skill_bindings skill references for referenced species
    if (isV2) {
        if (nativeRefIds) {
            for (const sid of nativeRefIds) if (atlas[sid]) skillsSet.add(sid);
        }
        const esb = economyHeroObject(framework.enemy_skill_bindings || {});
        const spMap = economyHeroObject(framework.species || {});
        const bindKeys = new Set<string>(Array.from(speciesSet));
        for (const spId of Array.from(speciesSet)) {
            const sp = spMap[spId] as Record<string, unknown> | undefined;
            if (!sp) continue;
            if (typeof sp.visual_definition_id === 'string') bindKeys.add(sp.visual_definition_id);
            if (Array.isArray(sp.presentation_variants)) {
                for (const pv of sp.presentation_variants) bindKeys.add(String(pv));
            }
        }
        for (const bk of Array.from(bindKeys)) {
            const bv = esb[bk];
            if (!bv) continue;
            const bIds = new Set<string>();
            economyWaveNativeRefs(bv, atlas, bIds);
            for (const sid of Array.from(bIds)) skillsSet.add(sid);
        }
    }

    const stageDoc: Record<string, unknown> = {
        id: doc.id,
        arc_id: doc.arc_id,
        display_name: doc.display_name,
        stage_rules: rules,
        waves: frozenWaves,
    };
    const minTime = Math.min(120000, Math.max(3000, frozenWaves.length * 1500));
    return {
        stageDoc,
        species: Array.from(speciesSet).sort(),
        skills: Array.from(skillsSet).sort(),
        templates: Array.from(templatesSet).sort(),
        totalCount,
        totalExp,
        minTime,
    };
}

function c401LoadReleaseHeader(nk: nkruntime.Nakama, releaseId: string): Record<string, unknown> {
    const cached = _C401_REL_CACHE.get(releaseId);
    if (cached) return cached;
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const rows = rawNk.sqlQuery(`
        SELECT r.release_id, r.content_version, r.config_version, r.roadmap_sha256,
               r.stamina_rules_json, r.sweep_rules_json,
               b_cr.payload::text AS combat_rules,
               b_cl.payload::text AS combat_leveling,
               b_tr.payload::text AS talisman_rules,
               b_tl.payload::text AS than_luan,
               rm.roadmap::text AS roadmap
          FROM log_economy.content_release r
          JOIN log_economy.content_release_blob b_cr ON b_cr.blob_sha256 = r.combat_rules_sha256
          JOIN log_economy.content_release_blob b_cl ON b_cl.blob_sha256 = r.combat_leveling_sha256
          JOIN log_economy.content_release_blob b_tr ON b_tr.blob_sha256 = r.talisman_rules_sha256
          JOIN log_economy.content_release_blob b_tl ON b_tl.blob_sha256 = r.than_luan_sha256
          JOIN log_economy.roadmap_catalog rm ON rm.roadmap_sha256 = r.roadmap_sha256
         WHERE r.release_id = $1`, [releaseId]);
    if (rows.length !== 1) throw Error('CONTENT_RELEASE_UNAVAILABLE');
    const row = rows[0];
    const header: Record<string, unknown> = {
        release_id: String(row.release_id),
        content_version: String(row.content_version),
        config_version: Number(row.config_version),
        roadmap_sha256: String(row.roadmap_sha256),
        stamina_rules: parseJsonb(row.stamina_rules_json),
        sweep_rules: parseJsonb(row.sweep_rules_json),
        combat_rules: parseJsonb(row.combat_rules),
        combat_leveling: parseJsonb(row.combat_leveling),
        talisman_rules: parseJsonb(row.talisman_rules),
        than_luan: parseJsonb(row.than_luan),
        roadmap: parseJsonb(row.roadmap),
    };
    c401CachePut(_C401_REL_CACHE, releaseId, header, 8);
    return header;
}

function c401LoadReleaseStage(nk: nkruntime.Nakama, releaseId: string, stageId: string, difficulty: string): Record<string, unknown> {
    const key = releaseId + '|' + stageId + '|' + difficulty;
    const cached = _C401_STAGE_CACHE.get(key);
    if (cached) return cached;
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const rows = rawNk.sqlQuery(`
        SELECT release_id, stage_id, difficulty_id, arc_id, stage_doc_sha256, stage_doc::text AS stage_doc,
               to_json(referenced_species)::text AS referenced_species,
               to_json(referenced_skills)::text AS referenced_skills,
               to_json(referenced_templates)::text AS referenced_templates,
               to_json(wave_skill_ids)::text AS wave_skill_ids,
               reward_rules::text AS reward_rules, total_count, total_exp, min_win_duration_ms,
               stamina_cost, stage_sha256
          FROM log_economy.content_release_stage
         WHERE release_id = $1 AND stage_id = $2 AND difficulty_id = $3`,
        [releaseId, stageId, difficulty]);
    if (rows.length !== 1) throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');
    const r = rows[0];
    const stageDoc = parseJsonb(r.stage_doc);
    const refSpecies = parseJsonb(r.referenced_species);
    const refSkills = parseJsonb(r.referenced_skills);
    const refTemplates = parseJsonb(r.referenced_templates);
    const waveSkillIds = parseJsonb(r.wave_skill_ids);
    const out: Record<string, unknown> = {
        release_id: String(r.release_id),
        stage_id: String(r.stage_id),
        difficulty_id: String(r.difficulty_id),
        arc_id: String(r.arc_id),
        stage_doc_sha256: String(r.stage_doc_sha256),
        stage_doc: stageDoc,
        wave_count: Array.isArray(stageDoc && stageDoc.waves) ? stageDoc.waves.length : 0,
        referenced_species: Array.isArray(refSpecies) ? refSpecies : [],
        referenced_skills: Array.isArray(refSkills) ? refSkills : [],
        referenced_templates: Array.isArray(refTemplates) ? refTemplates : [],
        wave_skill_ids: Array.isArray(waveSkillIds) ? waveSkillIds : [],
        reward_rules: parseJsonb(r.reward_rules),
        total_count: Number(r.total_count),
        total_exp: Number(r.total_exp),
        min_win_duration_ms: Number(r.min_win_duration_ms),
        stamina_cost: Number(r.stamina_cost),
        stage_sha256: String(r.stage_sha256),
    };
    c401CachePut(_C401_STAGE_CACHE, key, out, 128);
    return out;
}

function c401LoadEntityBlob(nk: nkruntime.Nakama, releaseId: string, kind: string, id: string): { sha: string; payload: Record<string, unknown> } {
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const rows = rawNk.sqlQuery(`
        SELECT e.blob_sha256, b.payload::text AS payload
          FROM log_economy.content_release_entity e
          JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
         WHERE e.release_id = $1 AND e.entity_kind = $2 AND e.entity_id = $3`,
        [releaseId, kind, id]);
    if (rows.length !== 1) throw Error(kind === 'talisman' ? 'MATCH_EQUIPMENT_INPUTS_INVALID' : 'MATCH_HERO_INPUTS_INVALID');
    return { sha: String(rows[0].blob_sha256), payload: parseJsonb(rows[0].payload) };
}

function c401LoadEntitiesByKind(nk: nkruntime.Nakama, releaseId: string, kind: string, ids?: string[]): Record<string, Record<string, unknown>> {
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const rows = ids !== undefined
        ? (ids.length ? rawNk.sqlQuery(`
            SELECT e.entity_id, b.payload::text AS payload
              FROM log_economy.content_release_entity e
              JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
             WHERE e.release_id = $1 AND e.entity_kind = $2 AND e.entity_id = ANY($3::TEXT[])
             ORDER BY e.entity_id`, [releaseId, kind, ids]) : [])
        : rawNk.sqlQuery(`
            SELECT e.entity_id, b.payload::text AS payload
              FROM log_economy.content_release_entity e
              JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
             WHERE e.release_id = $1 AND e.entity_kind = $2
             ORDER BY e.entity_id`, [releaseId, kind]);
    const map: Record<string, Record<string, unknown>> = {};
    for (const r of rows) map[String(r.entity_id)] = parseJsonb(r.payload);
    return map;
}

function publishContentRelease(nk: nkruntime.Nakama): { release_id: string; stages: number; entities: number; content_version: string; config_version: number } {
    c277InvalidateCatalogCache();
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const cat = c277EnsureCatalog(rawNk, true, 0, false);
    if (!cat || !cat.release) throw Error('CONTENT_RELEASE_CATALOG_UNAVAILABLE');
    const contentVersion = cat.contentVersion;
    const configVersion = cat.release.config_version;
    const fw = cat.enemyFramework;
    if (contentVersion === '0' || String(fw.catalog_version) !== contentVersion) {
        throw Error('CONTENT_RELEASE_VERSION_MISMATCH');
    }

    const tsCfg = economyHeroObject(cat.rawProgression.talisman_system);
    const talismanRules: Record<string, unknown> = {
        max_equipped_talismans: tsCfg.max_equipped_talismans,
        durability_tiers: tsCfg.durability_tiers === undefined ? null : tsCfg.durability_tiers,
        default_durability_loss_win: tsCfg.default_durability_loss_win,
        default_durability_loss_loss: tsCfg.default_durability_loss_loss,
    };

    const caps = cat.persistentLevelingRules;
    const entities: { kind: string; id: string; payload: unknown }[] = [];

    // Heroes (+ embedded leveling caps for self-contained reconstruction)
    for (const heroRow of cat.heroesList) {
        const heroId = String(heroRow.id);
        const starting = economyHeroIds(heroRow.starting_skills);
        const pool = economyHeroIds(heroRow.skill_pool);
        const isV2 = Number(heroRow.formula_version) === 2;
        const defObj: Record<string, unknown> = {
            element: heroRow.element,
            auto_basic_attack: heroRow.auto_basic_attack,
            basic_attack_range: heroRow.basic_attack_range,
            attributes: economyHeroDecode(heroRow.attributes),
            level_up_stats: economyHeroDecode(heroRow.level_up_stats),
            ...economyHeroBalanceFields(heroRow.balance_x),
            ...(isV2 ? {
                formula_version: 2,
                balance_stats: economyHeroObject(heroRow.balance_stats),
                combat_rates: economyHeroObject(heroRow.combat_rates),
            } : {}),
            starting_skills: starting,
            skill_pool: pool,
        };
        entities.push({
            kind: 'hero',
            id: heroId,
            payload: {
                id: heroId,
                definition: defObj,
                leveling: {
                    max_user_level: caps.max_user_level,
                    max_hero_level: caps.max_hero_level,
                    user_exp_required: caps.user_exp_required,
                    hero_exp_required: caps.hero_exp_required,
                },
            },
        });
    }

    // Hero skills
    for (const sk of cat.skillsList) {
        entities.push({
            kind: 'hero_skill',
            id: String(sk.id),
            payload: {
                id: String(sk.id),
                element: sk.element,
                skill_class: sk.skill_class,
                activation: sk.activation,
                skill_type: sk.skill_type,
                hero_level_unlock: sk.hero_level_unlock,
                criteria_unlock: parseJsonb(sk.criteria_unlock),
                cast_config: parseJsonb(sk.cast_config),
                levels: parseJsonb(sk.levels),
            },
        });
    }

    // Talismans
    for (const it of cat.talismanItemsList) {
        const attrs = economyHeroObject(it.attributes);
        const def: Record<string, unknown> = {};
        for (const k of ['element', 'skill_id', 'max_level', 'max_durability', 'max_battle_uses', 'durability_cost_per_cast', 'durability_cost_per_battle', 'base_stats', 'stat_growth']) {
            def[k] = attrs[k];
        }
        entities.push({ kind: 'talisman', id: String(it.id), payload: { id: String(it.id), definition: def } });
    }

    // Enemy framework deduplicated entities
    const speciesMap = economyHeroObject(fw.species || {});
    for (const spId of Object.keys(speciesMap).sort()) {
        entities.push({ kind: 'enemy_species', id: spId, payload: speciesMap[spId] });
    }
    const atlasMap = economyHeroObject(fw.skill_atlas || {});
    for (const skId of Object.keys(atlasMap).sort()) {
        entities.push({ kind: 'enemy_skill', id: skId, payload: atlasMap[skId] });
    }
    const tplMap = economyHeroObject(fw.loadout_templates || {});
    for (const tId of Object.keys(tplMap).sort()) {
        entities.push({ kind: 'loadout_template', id: tId, payload: tplMap[tId] });
    }
    if (fw.creep_passives) entities.push({kind:'native_defaults',id:'creep_passives',payload:fw.creep_passives});
    if (fw.native_defaults !== undefined) {
        entities.push({ kind: 'native_defaults', id: 'default', payload: fw.native_defaults });
    }
    const esbMap = economyHeroObject(fw.enemy_skill_bindings || {});
    for (const bId of Object.keys(esbMap).sort()) {
        entities.push({ kind: 'enemy_skill_binding', id: bId, payload: esbMap[bId] });
    }

    // Other modes (Migration 403): thien_dao_boss, ruins_boss, tribulation_boss, tower_floor
    const modeKindMap: Record<string, string> = {
        thien_dao: 'thien_dao_boss',
        ruins: 'ruins_boss',
        tribulation: 'tribulation_boss',
        trial_tower: 'tower_floor',
    };
    const modeCfgRows = rawNk.sqlQuery(
        "SELECT id, payload FROM game_content_configs WHERE id IN ('thien_dao','ruins','tribulation','trial_tower') AND active = TRUE",
        []
    );
    for (const mr of modeCfgRows) {
        const mId = String(mr.id || '');
        const kind = modeKindMap[mId];
        if (!kind) continue;
        entities.push({ kind, id: 'active', payload: parseJsonb(mr.payload) });
    }

    // Build all stage x difficulty entries
    const readOnlyNk = {
        sqlQuery: (sql: string, params: unknown[]) => {
            if (sql === 'SELECT exp_weight,is_boss,arc_id FROM game_stages WHERE id=$1 LIMIT 2') {
                const s = cat.stagesById[String(params[0])];
                return s ? [s] : [];
            }
            if (sql === 'SELECT exp_multiplier,gold_reward,loot_table,boss_loot_table FROM game_stage_levels WHERE stage_id=$1 AND level_id=$2 LIMIT 2') {
                const l = cat.stageLevelsByPair[String(params[0]) + ':' + String(params[1])];
                return l ? [l] : [];
            }
            if (sql === 'SELECT element FROM game_arcs WHERE id = $1 LIMIT 2') {
                const a = cat.arcsById[String(params[0])];
                return a ? [a] : [];
            }
            if (sql === 'SELECT id, element FROM game_talismans WHERE tier = $1 ORDER BY id LIMIT 257') {
                return cat.talismansList.filter(row => row.tier === params[0]);
            }
            throw Error('CONTENT_RELEASE_QUERY_INVALID');
        },
    } as unknown as nkruntime.Nakama;

    const stagesOut: Record<string, unknown>[] = [];
    const relRules = cat.release.rules;
    const difficulties = ['normal', 'epic', 'legend'];
    const skillLevelMap = c401BuildSkillLevelMap(atlasMap);
    const nativeRefSet = new Set<string>();
    if (fw.native_defaults !== undefined) economyWaveNativeRefs(fw.native_defaults, atlasMap, nativeRefSet);
    const nativeRefIds = Array.from(nativeRefSet);

    for (const stRow of cat.stagesList) {
        const stageId = String(stRow.id);
        if (stageId === 'stage_0_admin_test' || stageId === 'stage_0_admin_performance') continue;
        const wRows = c277StageWaves(cat, rawNk, stageId);
        if (!wRows || !wRows.length) continue;
        const waves = wRows.map(row => ({ id: row.wave_id, display_name: row.display_name || '', entries: row.entries } as Record<string, unknown>));
        const rules = economyHeroObject(stRow.stage_rules || {});
        const rates = economyHeroObject(rules.wave_element_rates || {});
        for (const wave of waves) {
            if (rates[String(wave.id)]) wave.element_rates = rates[String(wave.id)];
        }
        const docObj = { id: stageId, arc_id: String(stRow.arc_id), display_name: String(stRow.display_name || ''), stage_rules: rules, waves };
        const isDesigner = Number(rules.stage_designer_version) === 1;
        if (isDesigner) {
            const errs = campaignValidate(docObj, fw);
            if (errs.length) throw Error('CONTENT_RELEASE_STAGE_INVALID: ' + stageId + ': ' + errs[0]);
        }

        for (const difficulty of difficulties) {
            const lvlRow = cat.stageLevelsByPair[stageId + ':' + difficulty];
            if (!lvlRow) continue;
            const compact = c401CompactStageDoc(docObj, fw, difficulty, contentVersion, skillLevelMap, nativeRefIds);
            const rewardBuilt = economyCampaignRewardSnapshot(
                readOnlyNk, stageId, difficulty,
                { max_stage_base_exp: compact.totalExp, min_win_duration_ms: compact.minTime },
                { stage_sweep: relRules.stage_sweep, tower_sweep: relRules.tower_sweep }
            );
            const lootIds = new Set<string>(['campaign_sweep_ticket', 'tower_sweep_ticket']);
            for (const k of ['loot_table', 'boss_loot_table']) {
                const tbl = parseJsonb(lvlRow[k]);
                if (Array.isArray(tbl)) {
                    for (const it of tbl) {
                        if (it && typeof it === 'object' && typeof (it as Record<string, unknown>).item_id === 'string') {
                            lootIds.add(String((it as Record<string, unknown>).item_id));
                        }
                    }
                }
            }
            if (difficulty === 'legend' && stRow.is_boss === true && /^stage_[1-7]_10$/.test(stageId)) {
                for (const tal of cat.talismansList) lootIds.add('talisman_fragment_' + String(tal.id));
            }
            const grantRows: Record<string, unknown>[] = [];
            for (const gid of Array.from(lootIds)) {
                const gi = cat.itemsById[gid];
                if (gi) grantRows.push({ id: gi.id, stackable: gi.stackable, max_stack: gi.max_stack });
            }
            rewardBuilt.grant_inputs = economyCampaignCaptureGrantInputs(grantRows, rewardBuilt);
            (rewardBuilt as unknown as Record<string, unknown>).version = 2;

            stagesOut.push({
                stage_id: stageId,
                difficulty_id: difficulty,
                arc_id: String(stRow.arc_id),
                stage_doc: compact.stageDoc,
                referenced_species: compact.species,
                referenced_skills: compact.skills,
                referenced_templates: compact.templates,
                wave_skill_ids: [],
                reward_rules: rewardBuilt,
                total_count: compact.totalCount,
                total_exp: compact.totalExp,
                min_win_duration_ms: compact.minTime,
                stamina_cost: economyCampaignNumber(lvlRow.stamina_cost, 0, Number.MAX_SAFE_INTEGER, true),
            });
        }
    }

    const releasePayload = {
        content_version: contentVersion,
        config_version: configVersion,
        combat_rules: cat.combatRules,
        combat_leveling: cat.combatLeveling,
        talisman_rules: talismanRules,
        than_luan: cat.thanLuanCfg,
        stamina_rules: relRules.stamina,
        sweep_rules: { stage_sweep: relRules.stage_sweep, tower_sweep: relRules.tower_sweep },
    };

    const rows = rawNk.sqlQuery(
        'SELECT log_economy.commit_content_release($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb) AS release_id',
        [JSON.stringify(releasePayload), JSON.stringify(entities), JSON.stringify(stagesOut), JSON.stringify(cat.roadmap)]
    );
    const releaseId = rows.length ? String(rows[0].release_id || '') : '';
    if (!releaseId) throw Error('CONTENT_RELEASE_COMMIT_FAILED');
    _C401_REL_CACHE.clear();
    _C401_STAGE_CACHE.clear();
    _C401_SETTLE_CACHE.clear();
    c277InvalidateCatalogCache();
    return { release_id: releaseId, stages: stagesOut.length, entities: entities.length, content_version: contentVersion, config_version: configVersion };
}

function economyCampaignReadSnapshotV4(input: unknown): Record<string, unknown> {
    const data = economyHeroObject(economyHeroBoundedCopy(economyHeroDecode(input, 16384), { bytes: 16384, nodes: 1024, depth: 8, array: 128 }));
    economyHeroKeys(data, ['version', 'snapshot_version', 'rule_version', 'release_id', 'content_version', 'config_version',
        'run_id', 'stage_id', 'difficulty_id', 'seed', 'stage_sha256', 'source_versions', 'player_ref', 'summary']);
    if (data.version !== 4 || data.snapshot_version !== 4) throw Error('MATCH_SNAPSHOT_INVALID');
    economyCampaignText(data.release_id, 128);
    economyCampaignText(data.content_version, 128);
    const cfg = economyCampaignNumber(data.config_version, 1, Number.MAX_SAFE_INTEGER, true);
    if (data.rule_version !== 'campaign-v4:' + cfg + ':' + data.content_version) throw Error('MATCH_SNAPSHOT_INVALID');
    economyMatchUuid(data.run_id);
    economyCampaignText(data.stage_id, 128);
    if (['normal', 'epic', 'legend'].indexOf(String(data.difficulty_id)) < 0) throw Error('MATCH_SNAPSHOT_INVALID');
    economyCampaignNumber(data.seed, 0, 4294967295, true);
    if (typeof data.stage_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.stage_sha256)) throw Error('MATCH_SNAPSHOT_INVALID');
    const sources = economyHeroObject(data.source_versions);
    economyHeroKeys(sources, ['player_heroes', 'player_inventory', 'player_profile']);
    for (const k of ['player_heroes', 'player_inventory', 'player_profile']) {
        economyCampaignText(sources[k], 128);
        if (sources[k] === '*') throw Error('MATCH_SNAPSHOT_INVALID');
    }
    const pref = economyHeroObject(data.player_ref);
    economyHeroKeys(pref, ['hero_id', 'hero_blob_sha256', 'user_level', 'hero_level', 'main_element',
        'element_affinities', 'root_levels', 'than_luan_level', 'than_luan_revision', 'equipped_talisman', 'boosts']);
    economyCampaignText(pref.hero_id, 160);
    if (typeof pref.hero_blob_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(pref.hero_blob_sha256)) throw Error('MATCH_SNAPSHOT_INVALID');
    economyCampaignNumber(pref.user_level, 1, 1000, true);
    economyCampaignNumber(pref.hero_level, 1, Number(pref.user_level), true);
    economyCampaignBoostInputs(pref.boosts);
    const sum = economyHeroObject(data.summary);
    economyHeroKeys(sum, ['wave_count', 'total_count', 'max_stage_base_exp', 'min_win_duration_ms', 'stamina_cost', 'formula_version', 'speed_version']);
    economyCampaignNumber(sum.wave_count, 1, 100, true);
    economyCampaignNumber(sum.total_count, 0, 10000, true);
    economyCampaignNumber(sum.max_stage_base_exp, 0, Number.MAX_SAFE_INTEGER, true);
    economyCampaignNumber(sum.min_win_duration_ms, 3000, 120000, true);
    economyCampaignNumber(sum.stamina_cost, 0, Number.MAX_SAFE_INTEGER, true);
    return data;
}

function economyCampaignSnapshotV4(
    nk: nkruntime.Nakama,
    userId: string,
    heroId: string,
    profile: nkruntime.StorageObject,
    heroes: nkruntime.StorageObject,
    inventory: nkruntime.StorageObject,
    stageId: string,
    difficulty: string,
    runId: string,
    expectedContentVersion: string,
    expectedReleaseId?: string
): { snapshot: Record<string, unknown>; stageSlice: Record<string, unknown>; heroBlob: Record<string, unknown>; talismanProjection: Record<string, unknown>; lawActive: Record<string, unknown> } {
    economyMatchUuid(userId);
    economyCampaignText(heroId, 160);
    economyCampaignText(stageId, 128);
    economyMatchUuid(runId);
    if (['normal', 'epic', 'legend'].indexOf(difficulty) < 0) throw Error('MATCH_CAMPAIGN_SOURCE_INVALID');

    const releaseId = getActiveContentReleaseId(nk);
    if (!releaseId) throw Error('CONTENT_RELEASE_UNAVAILABLE');
    if (expectedReleaseId && expectedReleaseId !== releaseId) throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');

    const header = c401LoadReleaseHeader(nk, releaseId);
    if (String(header.content_version) === '0' || String(header.content_version) !== expectedContentVersion) {
        throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
    }
    const stageSlice = c401LoadReleaseStage(nk, releaseId, stageId, difficulty);
    const roadmap = economyHeroObject(header.roadmap);
    if (!(roadmap.stages as Record<string, unknown>[]).some(r => r.id === stageId)
        || (roadmap.levels as Record<string, unknown>[]).every(r => r.stage_id !== stageId || r.level_id !== difficulty)) {
        throw Error('MATCH_SNAPSHOT_INVALID');
    }

    for (const pair of [[profile, 'player_profiles', 'main'], [heroes, 'player_heroes', 'states']]) {
        const row = pair[0] as nkruntime.StorageObject;
        if (!row || row.userId !== userId || row.collection !== pair[1] || row.key !== pair[2]
            || typeof row.version !== 'string' || !row.version.length || row.version === '*') {
            throw Error('MATCH_HERO_INPUTS_INVALID');
        }
    }
    const profVal = economyHeroObject(profile.value);
    const states = economyHeroObject(heroes.value).heroes;
    if (!Array.isArray(states) || states.length > 256) throw Error('MATCH_HERO_INPUTS_LIMIT');
    const hSel = states.filter(v => economyHeroObject(v).hero_id === heroId);
    if (hSel.length !== 1 || hSel[0].owned !== true) throw Error('MATCH_HERO_NOT_OWNED');

    const heroEnt = c401LoadEntityBlob(nk, releaseId, 'hero', heroId);
    const heroBlob = heroEnt.payload;
    const leveling = economyHeroObject(heroBlob.leveling);
    const userLevel = economyCampaignNumber(profVal.level, 1, Number(leveling.max_user_level), true, 'MATCH_HERO_INPUTS_INVALID');
    const heroLevel = economyCampaignNumber(hSel[0].level, 1, Math.min(userLevel, Number(leveling.max_hero_level)), true, 'MATCH_HERO_INPUTS_INVALID');
    const mainEl = profVal.main_element === undefined ? null : profVal.main_element;
    if (mainEl !== null) economyCampaignText(mainEl, 64);
    economyHeroNumericMap(profVal.element_affinities, true);
    const rootLevels = profVal.elements === undefined ? null : economyHeroNumericMap(profVal.elements, true, true);
    if (rootLevels !== null) {
        const combatRoots = economyHeroObject(economyHeroObject(economyHeroObject(header.combat_rules).element_combat).root_levels);
        for (const id of Object.keys(rootLevels)) {
            const root = combatRoots[id];
            if (!root || !Object.prototype.hasOwnProperty.call(root, String(rootLevels[id]))) {
                throw Error('MATCH_LOADOUT_CATALOG_INVALID');
            }
        }
    }

    const selectedEq = economyCampaignEquipmentSelection(userId, inventory);
    let equippedTalisman: Record<string, unknown> | null = null;
    let talismanEqInputs: Record<string, unknown> = {
        version: 2,
        inventory_version: inventory.version,
        rules: header.talisman_rules,
        equipped: [],
        skills: [],
    };
    if (selectedEq.length) {
        const item = selectedEq[0];
        const itemId = economyCampaignText(item.item_id, 160, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        if (!/^talisman_[0-9]+$/.test(itemId)) throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        const eqEnt = c401LoadEntityBlob(nk, releaseId, 'talisman', itemId);
        const def = economyHeroObject(eqEnt.payload.definition);
        const cap = economyCampaignNumber(def.max_level, 1, 1000, true, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        const durCap = economyCampaignNumber(def.max_durability, 1, 100, true, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        economyCampaignText(item.instance_id, 160, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        if (item.quantity !== 1) throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        economyCampaignNumber(item.level, 1, cap, true, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        economyCampaignNumber(item.durability, 0, durCap, true, 'MATCH_EQUIPMENT_INPUTS_INVALID');
        if (item.skill_id !== undefined && item.skill_id !== null && item.skill_id !== def.skill_id) throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        if (item.max_battle_uses !== undefined && item.max_battle_uses !== null && item.max_battle_uses !== def.max_battle_uses) throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        if (item.current_stats !== undefined && item.current_stats !== null) economyHeroNumericMap(item.current_stats);
        if (item.base_rolled_stats !== undefined && item.base_rolled_stats !== null) economyHeroNumericMap(item.base_rolled_stats);
        equippedTalisman = {
            instance_id: item.instance_id,
            item_id: itemId,
            blob_sha256: eqEnt.sha,
            level: item.level,
            durability: item.durability,
            skill_id: item.skill_id === undefined ? null : item.skill_id,
            max_battle_uses: item.max_battle_uses === undefined ? null : item.max_battle_uses,
            current_stats: item.current_stats === undefined ? null : economyHeroDecode(item.current_stats),
            base_rolled_stats: item.base_rolled_stats === undefined ? null : economyHeroDecode(item.base_rolled_stats),
        };
        const skBlob = c401LoadEntityBlob(nk, releaseId, 'hero_skill', String(def.skill_id)).payload;
        talismanEqInputs = {
            version: 2,
            inventory_version: inventory.version,
            rules: header.talisman_rules,
            equipped: [{
                instance_id: equippedTalisman.instance_id,
                item_id: itemId,
                quantity: 1,
                level: equippedTalisman.level,
                durability: equippedTalisman.durability,
                skill_id: equippedTalisman.skill_id,
                max_battle_uses: equippedTalisman.max_battle_uses,
                current_stats: equippedTalisman.current_stats,
                base_rolled_stats: equippedTalisman.base_rolled_stats,
                definition: def,
            }],
            skills: [skBlob],
        };
    }

    const lawInputs = economyCampaignLawInputs(profile, header.than_luan);
    const lawState = lawInputs.state === null ? null : economyHeroObject(lawInputs.state);
    const lawActive = lawInputs.active === null ? {} : economyHeroObject(lawInputs.active);
    const heroDef = economyHeroObject(heroBlob.definition);
    const combatRules = economyHeroObject(header.combat_rules);
    const speedVer = Number(economyHeroObject(combatRules.combat_speed || {}).version || 2);
    const formulaVer = Number(heroDef.formula_version || 2);

    const snapshot: Record<string, unknown> = {
        version: 4,
        snapshot_version: 4,
        rule_version: 'campaign-v4:' + Number(header.config_version) + ':' + String(header.content_version),
        release_id: releaseId,
        content_version: String(header.content_version),
        config_version: Number(header.config_version),
        run_id: runId,
        stage_id: stageId,
        difficulty_id: difficulty,
        seed: campaignPlanSeed(runId),
        stage_sha256: String(stageSlice.stage_sha256),
        source_versions: {
            player_heroes: heroes.version,
            player_inventory: inventory.version,
            player_profile: profile.version,
        },
        player_ref: {
            hero_id: heroId,
            hero_blob_sha256: heroEnt.sha,
            user_level: userLevel,
            hero_level: heroLevel,
            main_element: mainEl,
            element_affinities: profVal.element_affinities,
            root_levels: rootLevels,
            than_luan_level: lawState ? lawState.level : null,
            than_luan_revision: lawState ? lawState.revision : null,
            equipped_talisman: equippedTalisman,
            boosts: economyCampaignBoostInputs(profVal.gameplay_boosts),
        },
        summary: {
            wave_count: Number(stageSlice.wave_count),
            total_count: Number(stageSlice.total_count),
            max_stage_base_exp: Number(stageSlice.total_exp),
            min_win_duration_ms: Number(stageSlice.min_win_duration_ms),
            stamina_cost: Number(stageSlice.stamina_cost),
            formula_version: formulaVer === 1 || formulaVer === 2 ? formulaVer : 2,
            speed_version: speedVer === 1 || speedVer === 2 ? speedVer : 2,
        },
    };

    const talismanProjection = economyCampaignTalismanProjection(talismanEqInputs, true);
    return { snapshot, stageSlice, heroBlob, talismanProjection, lawActive };
}

function economyCampaignHydrateV4ForSettlement(nk: nkruntime.Nakama, rawSnap: Record<string, unknown>): Record<string, unknown> {
    const snap = economyCampaignReadSnapshotV4(rawSnap);
    const releaseId = String(snap.release_id);
    const stageId = String(snap.stage_id);
    const difficulty = String(snap.difficulty_id);
    const sources = economyHeroObject(snap.source_versions);
    const pref = economyHeroObject(snap.player_ref);
    const sum = economyHeroObject(snap.summary);
    const heroId = String(pref.hero_id);
    const eq = pref.equipped_talisman ? economyHeroObject(pref.equipped_talisman) : null;
    const eqItemId = eq ? String(eq.item_id) : '';

    const header = c401LoadReleaseHeader(nk, releaseId);
    const stageSlice = c401LoadReleaseStage(nk, releaseId, stageId, difficulty);
    if (String(stageSlice.stage_sha256) !== String(snap.stage_sha256)) throw Error('MATCH_SNAPSHOT_INVALID');

    const staticKey = releaseId + '|' + heroId + '|' + eqItemId;
    let cachedStatic = _C401_SETTLE_CACHE.get(staticKey) as { heroDef: Record<string, unknown>; heroLeveling: Record<string, unknown>; heroSkills: Record<string, unknown>[]; eqDef: Record<string, unknown> | null; eqSkills: Record<string, unknown>[] } | undefined;
    if (!cachedStatic) {
        const heroBlob = c401LoadEntityBlob(nk, releaseId, 'hero', heroId).payload;
        const heroDef = economyHeroObject(heroBlob.definition);
        const heroLeveling = economyHeroObject(heroBlob.leveling);
        const pool = economyHeroIds(heroDef.skill_pool);
        const skillIds = pool.slice();
        if (heroDef.auto_basic_attack && skillIds.indexOf('hero_basic_attack') < 0) skillIds.push('hero_basic_attack');
        skillIds.sort();
        const heroSkillsMap = c401LoadEntitiesByKind(nk, releaseId, 'hero_skill', skillIds);
        const heroSkills = skillIds.map(id => heroSkillsMap[id]).filter(Boolean);
        let eqDef: Record<string, unknown> | null = null;
        let eqSkills: Record<string, unknown>[] = [];
        if (eqItemId) {
            const eqBlob = c401LoadEntityBlob(nk, releaseId, 'talisman', eqItemId).payload;
            eqDef = economyHeroObject(eqBlob.definition);
            const eqSkillMap = c401LoadEntitiesByKind(nk, releaseId, 'hero_skill', [String(eqDef.skill_id)]);
            if (eqSkillMap[String(eqDef.skill_id)]) eqSkills = [eqSkillMap[String(eqDef.skill_id)]];
        }
        cachedStatic = { heroDef, heroLeveling, heroSkills, eqDef, eqSkills };
        c401CachePut(_C401_SETTLE_CACHE, staticKey, cachedStatic as unknown as Record<string, unknown>, 64);
    }

    const tlCfg = economyHeroObject(header.than_luan);
    const tlLevel = pref.than_luan_level === null || pref.than_luan_level === undefined ? null : Number(pref.than_luan_level);
    const lawSyntheticProfile = {
        collection: 'player_profiles',
        key: 'main',
        version: String(sources.player_profile),
        value: {
            level: Number(pref.user_level),
            than_luan: tlLevel !== null ? { level: tlLevel, revision: Number(pref.than_luan_revision || 0) } : undefined,
        },
    } as unknown as nkruntime.StorageObject;
    const lawInputs = economyCampaignLawInputs(lawSyntheticProfile, tlCfg);

    const equipped = eq && cachedStatic.eqDef ? [{
        instance_id: eq.instance_id,
        item_id: eq.item_id,
        quantity: 1,
        level: eq.level,
        durability: eq.durability,
        skill_id: eq.skill_id === undefined ? null : eq.skill_id,
        max_battle_uses: eq.max_battle_uses === undefined ? null : eq.max_battle_uses,
        current_stats: eq.current_stats === undefined ? null : eq.current_stats,
        base_rolled_stats: eq.base_rolled_stats === undefined ? null : eq.base_rolled_stats,
        definition: cachedStatic.eqDef,
    }] : [];

    return {
        version: 4,
        snapshot_version: 4,
        release_id: releaseId,
        rule_version: snap.rule_version,
        run_id: snap.run_id,
        stage_id: stageId,
        difficulty_id: difficulty,
        content_version: snap.content_version,
        config_version: snap.config_version,
        seed: snap.seed,
        stage_sha256: snap.stage_sha256,
        source_versions: {
            player_heroes: sources.player_heroes,
            player_inventory: sources.player_inventory,
        },
        hero_inputs: {
            version: 1,
            hero_id: heroId,
            profile_version: sources.player_profile,
            heroes_version: sources.player_heroes,
            user_level: pref.user_level,
            hero_level: pref.hero_level,
            main_element: pref.main_element,
            element_affinities: pref.element_affinities,
            root_levels: pref.root_levels,
            leveling: cachedStatic.heroLeveling,
            definition: cachedStatic.heroDef,
            skills: cachedStatic.heroSkills,
        },
        equipment_inputs: {
            version: 2,
            inventory_version: sources.player_inventory,
            rules: header.talisman_rules,
            equipped,
            skills: cachedStatic.eqSkills,
        },
        combat_rules: header.combat_rules,
        combat_leveling: header.combat_leveling,
        law_inputs: lawInputs,
        wave_inputs: {
            version: 1,
            run_id: snap.run_id,
            seed: snap.seed,
            stage_id: stageId,
            difficulty_id: difficulty,
            content_version: snap.content_version,
            document: stageSlice.stage_doc,
            total_count: stageSlice.total_count,
            total_exp: stageSlice.total_exp,
        },
        reward_rules: stageSlice.reward_rules,
        max_stage_base_exp: sum.max_stage_base_exp,
        min_win_duration_ms: sum.min_win_duration_ms,
        stamina_cost: sum.stamina_cost,
        settlement_inputs: {
            version: 2,
            stamina: header.stamina_rules,
            boosts: pref.boosts,
            roadmap: header.roadmap,
        },
    };
}

function economyGetReleaseMatchBundle(ctx: nkruntime.Context, nk: nkruntime.Nakama, matchId: string): string {
    if (!ctx.userId) return JSON.stringify({ success: false, code: 'AUTH_REQUIRED' });
    economyMatchUuid(matchId);
    const scope = economyMatchScope(ctx, nk);
    if (!scope) return JSON.stringify({ success: false, code: 'MATCH_FEATURE_UNAVAILABLE' });
    const rawNk: nkruntime.Nakama = (nk as any).__c277RawNk || nk;
    const rows = rawNk.sqlQuery(`
        SELECT snapshot::text AS snapshot, release_id
          FROM log_economy.match_session
         WHERE match_id = $1::uuid AND user_id = $2::uuid AND scope = $3`,
        [matchId, ctx.userId, scope]);
    if (rows.length !== 1) return JSON.stringify({ success: false, code: 'MATCH_NOT_FOUND' });
    const snap = economyHeroObject(parseJsonb(rows[0].snapshot));
    if (Number(snap.snapshot_version) !== 4 || !rows[0].release_id) {
        return JSON.stringify({ success: false, code: 'NOT_RELEASE_V4_SESSION' });
    }
    const releaseId = String(rows[0].release_id);
    const stageId = String(snap.stage_id);
    const difficulty = String(snap.difficulty_id);
    const pref = economyHeroObject(snap.player_ref);
    const heroId = String(pref.hero_id);
    const eq = pref.equipped_talisman ? economyHeroObject(pref.equipped_talisman) : null;

    const header = c401LoadReleaseHeader(rawNk, releaseId);
    const stageSlice = c401LoadReleaseStage(rawNk, releaseId, stageId, difficulty);
    const spIds = stageSlice.referenced_species as string[];
    const skIds = stageSlice.referenced_skills as string[];
    const tplIds = stageSlice.referenced_templates as string[];
    const species = c401LoadEntitiesByKind(rawNk, releaseId, 'enemy_species', spIds);
    const enemySkills = c401LoadEntitiesByKind(rawNk, releaseId, 'enemy_skill', skIds);
    const loadoutTemplates = c401LoadEntitiesByKind(rawNk, releaseId, 'loadout_template', tplIds);
    const nativeDefaultsMap = c401LoadEntitiesByKind(rawNk, releaseId, 'native_defaults', ['default','creep_passives']);
    const heroBlob = c401LoadEntityBlob(rawNk, releaseId, 'hero', heroId).payload;
    const heroDef = economyHeroObject(heroBlob.definition);
    const hSkIds = economyHeroIds(heroDef.skill_pool).slice();
    if (heroDef.auto_basic_attack && hSkIds.indexOf('hero_basic_attack') < 0) hSkIds.push('hero_basic_attack');
    const heroSkills = c401LoadEntitiesByKind(rawNk, releaseId, 'hero_skill', hSkIds);
    const talisman = eq ? c401LoadEntityBlob(rawNk, releaseId, 'talisman', String(eq.item_id)).payload : null;

    return JSON.stringify({
        success: true,
        match_id: matchId,
        release_id: releaseId,
        content_version: header.content_version,
        config_version: header.config_version,
        stage_id: stageId,
        difficulty_id: difficulty,
        stage_sha256: stageSlice.stage_sha256,
        stage_doc: stageSlice.stage_doc,
        framework_slice: {
            catalog_version: header.content_version,
            species,
            skill_atlas: enemySkills,
            loadout_templates: loadoutTemplates,
            native_defaults: nativeDefaultsMap.default || {},
            creep_passives: nativeDefaultsMap.creep_passives || {},
        },
        hero: heroBlob,
        hero_skills: heroSkills,
        talisman,
        combat_rules: header.combat_rules,
        combat_leveling: header.combat_leveling,
    });
}

function encodeStageProgressV2(profile: Record<string, unknown>): Record<string, string> {
    const diffs = ['normal', 'epic', 'legend'];
    const unlockedMap: Record<string, Record<string, boolean>> = {};
    const unlockedList = Array.isArray(profile?.unlocked_stages) ? profile.unlocked_stages : [];
    for (const entry of unlockedList) {
        if (!entry || typeof entry !== 'object') continue;
        const sid = String((entry as Record<string, unknown>).stage_id || '');
        if (!sid) continue;
        const lvls = Array.isArray((entry as Record<string, unknown>).unlocked_levels)
            ? ((entry as Record<string, unknown>).unlocked_levels as unknown[])
            : [];
        if (!unlockedMap[sid]) unlockedMap[sid] = {};
        for (const l of lvls) unlockedMap[sid][String(l)] = true;
    }
    const completedMap: Record<string, Record<string, boolean>> = {};
    const completedList = Array.isArray(profile?.completed_stage_levels) ? profile.completed_stage_levels : [];
    for (const entry of completedList) {
        if (!entry || typeof entry !== 'object') continue;
        const sid = String((entry as Record<string, unknown>).stage_id || '');
        const lid = String((entry as Record<string, unknown>).level_id || '');
        if (!sid || !lid) continue;
        if (!completedMap[sid]) completedMap[sid] = {};
        completedMap[sid][lid] = true;
    }
    const gradesMap = profile?.stage_grades && typeof profile.stage_grades === 'object' && !Array.isArray(profile.stage_grades)
        ? (profile.stage_grades as Record<string, unknown>)
        : {};
    const stageIds = new Set<string>([
        ...Object.keys(unlockedMap),
        ...Object.keys(completedMap),
    ]);
    for (const k of Object.keys(gradesMap)) {
        const idx = k.lastIndexOf(':');
        if (idx > 0) stageIds.add(k.slice(0, idx));
    }
    const out: Record<string, string> = {};
    for (const sid of Array.from(stageIds).sort()) {
        let code = '';
        for (const d of diffs) {
            const rawGrade = gradesMap[sid + ':' + d];
            const g = typeof rawGrade === 'string' && /^[SABCD]$/.test(rawGrade) ? rawGrade : '';
            if (g) {
                code += g;
            } else if (completedMap[sid]?.[d]) {
                code += 'X';
            } else if (unlockedMap[sid]?.[d]) {
                code += 'U';
            } else {
                code += '_';
            }
        }
        if (code !== '___') out[sid] = code;
    }
    return out;
}

function compactInventoryV2(items: unknown): { version: 2; stackables: Record<string, number>; instances: Record<string, unknown>[] } {
    const stackables: Record<string, number> = {};
    const instances: Record<string, unknown>[] = [];
    if (Array.isArray(items)) {
        for (const raw of items) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const it = raw as Record<string, unknown>;
            const iid = String(it.item_id || '');
            if (!iid) continue;
            const isInstance = Boolean(
                it.instance_id || it.is_equipped === true || it.level !== undefined || it.durability !== undefined
                || it.current_stats !== undefined || it.base_rolled_stats !== undefined || it.skill_id !== undefined
            );
            if (isInstance) {
                const clone: Record<string, unknown> = Object.assign({}, it);
                delete clone.definition;
                instances.push(clone);
            } else {
                const qty = Math.max(0, Math.floor(Number(it.quantity || 0)));
                if (qty > 0) stackables[iid] = (stackables[iid] || 0) + qty;
            }
        }
    }
    return { version: 2, stackables, instances };
}

function rpc_admin_publish_content_release(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!ctx.userId || !isConfigAdmin(ctx)) return JSON.stringify({ success: false, code: 403, message: 'Forbidden' });
    try {
        const res = publishContentRelease(nk);
        return JSON.stringify({ success: true, data: res });
    } catch (err) {
        logger.error('admin_publish_content_release failed: %s', String(err));
        return JSON.stringify({ success: false, code: 500, message: String(err) });
    }
}

function rpc_admin_content_release_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!ctx.userId || !isConfigAdmin(ctx)) return JSON.stringify({ success: false, code: 403, message: 'Forbidden' });
    try {
        const activeRows = nk.sqlQuery(
            `SELECT a.release_id, r.config_version, r.content_version,
                    to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_iso,
                    (SELECT count(*)::int FROM log_economy.content_release_stage s WHERE s.release_id = a.release_id) AS stage_count,
                    (SELECT count(*)::int FROM log_economy.content_release_entity e WHERE e.release_id = a.release_id) AS entity_count,
                    (SELECT count(*)::int FROM log_economy.content_release_blob) AS blob_count
             FROM log_economy.content_release_active a
             JOIN log_economy.content_release r ON r.release_id = a.release_id
             WHERE a.id = 1`,
            []
        );
        const recentRows = nk.sqlQuery(
            `SELECT release_id, config_version, content_version,
                    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_iso
             FROM log_economy.content_release
             ORDER BY created_at DESC LIMIT 8`,
            []
        );
        const active = activeRows[0] || null;
        const parseCatalogNum = (cv: unknown): number => {
            const m = String(cv || '').match(/(\d+)/);
            return m ? Number(m[1]) : 0;
        };
        return JSON.stringify({
            success: true,
            data: {
                active_release_id: active ? String(active.release_id || '') : '',
                config_version: active ? Number(active.config_version || 0) : 0,
                enemy_catalog_version: active ? parseCatalogNum(active.content_version) : 0,
                v4_enabled: c401IsV4Enabled(ctx, nk),
                stage_count: active ? Number(active.stage_count || 0) : 0,
                entity_count: active ? Number(active.entity_count || 0) : 0,
                blob_count: active ? Number(active.blob_count || 0) : 0,
                published_iso: active ? String(active.published_iso || '') : '',
                releases: recentRows.map((r: any) => ({
                    release_id: String(r.release_id || ''),
                    config_version: Number(r.config_version || 0),
                    enemy_catalog_version: parseCatalogNum(r.content_version),
                    published_iso: String(r.published_iso || ''),
                })),
            },
        });
    } catch (err) {
        logger.error('admin_content_release_status failed: %s', String(err));
        return JSON.stringify({ success: false, code: 500, message: String(err) });
    }
}

function rpc_get_release_match_bundle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    try {
        const req = JSON.parse(payload || '{}');
        return economyGetReleaseMatchBundle(ctx, nk, String(req.match_session_id || ''));
    } catch (err) {
        logger.warn('get_release_match_bundle failed: %s', String(err));
        return JSON.stringify({ success: false, code: 'MATCH_BUNDLE_UNAVAILABLE', message: String(err) });
    }
}
