// Nullable extension columns preserve pre-migration client fallback until seeded.
function processSeedExtensions(row: any, table: string): any {
    if (!row) return row;
    const columns = seedExtensionColumns()[table] || {};
    Object.keys(columns).forEach(key => {
        if (row[key] === null || row[key] === undefined) delete row[key];
        else if (columns[key] === "JSONB") row[key] = parseJsonb(row[key]);
    });
    return row;
}

const getGameConfig: nkruntime.RpcFunction = (ctx,logger,nk,payload) => {
    const before=typeof enemyCatalogVersion==='function'?enemyCatalogVersion(nk):'0';
    const result=getGameConfigTables(ctx,logger,nk,payload);
    if(typeof enemyCatalogVersion==='function'&&before!==enemyCatalogVersion(nk))return JSON.stringify({success:false,code:409,reason:'ENEMY_CATALOG_CHANGED',message:'Enemy catalog changed during bootstrap; retry'});
    return result;
};

// Client gọi RPC này để lấy game config — tương đương DataRegistry._load_json()
function decodeUtf8Bytes(val: number[]): string {
    let str = "";
    let ascii = true;
    for (let i = 0; i < val.length; i++) {
        if (val[i] >= 128) { ascii = false; break; }
    }
    const batchSize = 1000;
    for (let i = 0; i < val.length; i += batchSize) {
        str += String.fromCharCode.apply(null, val.slice(i, i + batchSize));
    }
    if (ascii) return str;
    try {
        return decodeURIComponent(escape(str));
    } catch (e) {
        let out = "";
        let i = 0;
        while (i < val.length) {
            const c = val[i++];
            if (c < 128) {
                out += String.fromCharCode(c);
            } else if (c > 191 && c < 224) {
                const c2 = val[i++];
                out += String.fromCharCode(((c & 31) << 6) | (c2 & 63));
            } else if (c > 223 && c < 240) {
                const c2 = val[i++];
                const c3 = val[i++];
                out += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
            } else if (c > 239 && c < 248) {
                const c2 = val[i++];
                const c3 = val[i++];
                const c4 = val[i++];
                const u = (((c & 7) << 18) | ((c2 & 63) << 12) | ((c3 & 63) << 6) | (c4 & 63)) - 0x10000;
                out += String.fromCharCode((u >> 10) + 0xD800, (u & 0x3FF) + 0xDC00);
            }
        }
        return out;
    }
}

function parseJsonb(val: any): any {
    if (val === null || val === undefined) return null;
    if (typeof val === 'string') {
        try { return JSON.parse(val); } catch(e) { return val; }
    }
    const isByteView = typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(val);
    if (Array.isArray(val) || isByteView) {
        const bytes: number[] = Array.isArray(val) ? val : Array.prototype.slice.call(val);
        if (bytes.length > 0 && typeof bytes[0] === 'number') {
            try {
                const jsonStr = decodeUtf8Bytes(bytes);
                return JSON.parse(jsonStr);
            } catch(e) {
                return val;
            }
        }
    }
    return val;
}

function processHero(row: any): any {
    if (!row) return row;
    processSeedExtensions(row, "heroes");
    row.attributes = parseJsonb(row.attributes);
    row.level_up_stats = parseJsonb(row.level_up_stats);
    row.balance_x = parseJsonb(row.balance_x) || [];
    if (row.formula_version !== undefined && row.formula_version !== null) {
        row.formula_version = Number(row.formula_version);
    }
    if (row.balance_stats !== undefined && row.balance_stats !== null) {
        row.balance_stats = parseJsonb(row.balance_stats) || {};
    }
    if (row.combat_rates !== undefined && row.combat_rates !== null) {
        row.combat_rates = parseJsonb(row.combat_rates) || {};
    }
    if (row.profession_id !== undefined && row.profession_id !== null) {
        row.profession_id = String(row.profession_id);
    }
    if (row.scaling_override !== undefined && row.scaling_override !== null) {
        row.scaling_override = parseJsonb(row.scaling_override) || {};
    }
    row.price = parseJsonb(row.price);
    row.require = parseJsonb(row.require);
    row.skill_pool = parseJsonb(row.skill_pool);
    row.starting_skills = parseJsonb(row.starting_skills);
    return row;
}

function processEnemy(row: any): any {
    if (!row) return row;
	if(row.catalog_projection){const projection=parseJsonb(row.catalog_projection);if(projection&&typeof projection==='object')Object.assign(row,projection);}
	delete row.catalog_projection;
	processSeedExtensions(row, "enemies");
    row.attack_skill = parseJsonb(row.attack_skill);
    row.attributes = parseJsonb(row.attributes);
    row.boss_skills = parseJsonb(row.boss_skills);
    row.attack_effects = parseJsonb(row.attack_effects);
    row.generic_skills = parseJsonb(row.generic_skills);
    row.reward = parseJsonb(row.reward);
    row.skills = parseJsonb(row.skills);
    return row;
}

function processItem(row: any): any {
    if (!row) return row;
    row.attributes = parseJsonb(row.attributes);
    row.tags = parseJsonb(row.tags);
    return row;
}

function processSkill(row: any): any {
    if (!row) return row;
    const metadata = parseJsonb(row.metadata);
    delete row.metadata;
    if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
        Object.keys(metadata).forEach(key => { if (!(key in row)) row[key] = metadata[key]; });
    }
    row.levels = parseJsonb(row.levels);
    row.criteria_unlock = parseJsonb(row.criteria_unlock);
    row.positioning = parseJsonb(row.positioning);
    row.deployment = parseJsonb(row.deployment);
    row.vfx_frames = parseJsonb(row.vfx_frames);
    row.cast_config = parseJsonb(row.cast_config) || {};
    row.description_rows = parseJsonb(row.description_rows) || [];
    if (row.scaling_config !== undefined && row.scaling_config !== null) {
        row.scaling_config = parseJsonb(row.scaling_config) || {};
    }
    return row;
}

function processArc(row: any): any {
    if (!row) return row;
    processSeedExtensions(row, "arcs");
    row.enabled_if = parseJsonb(row.enabled_if);
    row.stage_ids = parseJsonb(row.stage_ids);
    return row;
}

function processCard(row: any): any {
    if (!row) return row;
    processSeedExtensions(row, "cards");
    row.effect = parseJsonb(row.effect);
    return row;
}

function processTalisman(row: any): any {
    if (!row) return row;
    processSeedExtensions(row, "talismans");
    row.stats = parseJsonb(row.stats);
    row.materials = parseJsonb(row.materials);
    if (!row.name && row.display_name) row.name = row.display_name;
    return row;
}

function processEffect(row: any): any {
    if (!row) return row;
    row.default_props = parseJsonb(row.default_props);
	const metadata = parseJsonb(row.metadata);
	delete row.metadata;
	if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
		Object.assign(row, metadata);
	}
    return row;
}

function processStage(row: any, nk: nkruntime.Nakama, prefetchedWaves?: any[]): any {
	if (!row) return row;
    processSeedExtensions(row, "stages");
	row.enabled_if = parseJsonb(row.enabled_if);
	row.difficulty_levels = parseJsonb(row.difficulty_levels);
	row.loot_table = parseJsonb(row.loot_table);
    
    const waves = prefetchedWaves !== undefined ? prefetchedWaves : nk.sqlQuery(
        "SELECT id,stage_id,wave_index,wave_id,display_name,entries::TEXT AS entries FROM game_stage_waves WHERE stage_id = $1 ORDER BY wave_index",
        [row.id]
    );
    row.waves = waves.map((w: any) => ({
        id: w.wave_id || w.id,
        wave_id: w.wave_id,
        display_name: w.display_name,
        entries: parseJsonb(w.entries)
    }));
    return row;
}

function loadConfigStages(nk: nkruntime.Nakama, deferV2Waves: boolean = false): any[] {
    const stages = nk.sqlQuery("SELECT * FROM game_stages ORDER BY sort_order, level, id", []);
    if (!deferV2Waves) {
        const waves = nk.sqlQuery("SELECT id,stage_id,wave_index,wave_id,display_name,entries::TEXT AS entries FROM game_stage_waves ORDER BY stage_id, wave_index", []);
        const grouped: {[key:string]:any[]} = Object.create(null);
        for (const wave of waves) (grouped[String(wave.stage_id)] || (grouped[String(wave.stage_id)] = [])).push(wave);
        return stages.map(stage => processStage(stage, nk, grouped[String(stage.id)] || []));
    }
    const waveCounts: {[key:string]:number} = Object.create(null);
    const countRows = nk.sqlQuery("SELECT stage_id, COUNT(*)::INT AS wave_count FROM game_stage_waves GROUP BY stage_id", []);
    for (const row of countRows) waveCounts[String(row.stage_id)] = Number(row.wave_count || 0);
    const nonV2Ids: string[] = [];
    const processedMeta = stages.map(raw => {
        const row = processSeedExtensions(raw, "stages");
        row.enabled_if = parseJsonb(row.enabled_if);
        row.difficulty_levels = parseJsonb(row.difficulty_levels);
        row.loot_table = parseJsonb(row.loot_table);
        const rules = row.stage_rules && typeof row.stage_rules === "object" ? row.stage_rules : {};
        const isV2 = Number(rules.enemy_framework_version || 0) === 2;
        if (!isV2) nonV2Ids.push(String(row.id));
        return { row, isV2 };
    });
    const nonV2Waves: {[key:string]:any[]} = Object.create(null);
    if (nonV2Ids.length > 0) {
        const waves = nk.sqlQuery(
            "SELECT id,stage_id,wave_index,wave_id,display_name,entries::TEXT AS entries FROM game_stage_waves WHERE stage_id IN (SELECT jsonb_array_elements_text($1::JSONB)) ORDER BY stage_id, wave_index",
            [JSON.stringify(nonV2Ids)]
        );
        for (const wave of waves) (nonV2Waves[String(wave.stage_id)] || (nonV2Waves[String(wave.stage_id)] = [])).push(wave);
    }
    return processedMeta.map(({ row, isV2 }) => {
        const sid = String(row.id);
        const count = waveCounts[sid] || 0;
        if (isV2) {
            row.waves = [];
            row.waves_deferred = true;
            row.wave_count = count;
            return row;
        }
        const waves = nonV2Waves[sid] || [];
        row.waves = waves.map((w: any) => ({
            id: w.wave_id || w.id,
            wave_id: w.wave_id,
            display_name: w.display_name,
            entries: parseJsonb(w.entries)
        }));
        row.wave_count = row.waves.length;
        return row;
    });
}

function processStageLevel(row: any): any {
    if (!row) return row;
    row.enemy_modifiers = parseJsonb(row.enemy_modifiers);
    row.loot_table = parseJsonb(row.loot_table);
	row.boss_loot_table = parseJsonb(row.boss_loot_table);
    row.unlock_condition = parseJsonb(row.unlock_condition);
    row.stage_rules = parseJsonb(row.stage_rules);
    row.ui = parseJsonb(row.ui);
    return row;
}

function stageLevelsWithCompletionLoot(nk:nkruntime.Nakama):any[] {
	// This read-only projection repeatedly resolves identical rules and fragment
	// catalogs. Keep results only for this call; never retain them across requests.
	const base=nk,readOnly:any=Object.create(base),reads:any={};
	readOnly.sqlQuery=(query:string,args:any[])=>{
		const key=JSON.stringify([query,args]);
		if(!Object.prototype.hasOwnProperty.call(reads,key))reads[key]=base.sqlQuery(query,args);
		return reads[key];
	};
	nk=readOnly;
    const stages=nk.sqlQuery('SELECT id,arc_id,is_boss FROM game_stages',[]);
    const rules=sweepConfig(nk),ticketProbabilities=rules.ticket_probabilities;
    return nk.sqlQuery("SELECT * FROM game_stage_levels ORDER BY stage_id, sort_order, id", []).map((raw:any)=>{
        const row=processStageLevel(raw),stage=stages.find((s:any)=>s.id===row.stage_id);
        if(stage)row.completion_loot=stageCompletionLoot(nk,stage,row,ticketProbabilities,rules);
        return row;
    });
}

function buildStoreConfigs(nk: nkruntime.Nakama): any {
    const products = nk.sqlQuery("SELECT * FROM game_store_products ORDER BY tab_id, product_id", []);
    const platformProducts=nk.sqlQuery("SELECT platform,product_id,store_product_id,active FROM game_store_platform_products ORDER BY platform,product_id",[]);
    const allRewards = nk.sqlQuery(
        "SELECT product_id, reward_type, reward_id, quantity, metadata FROM game_store_product_rewards ORDER BY product_id, line_no",
        []
    );
    const rewardsByProduct: {[key:string]: any[]} = Object.create(null);
    for (const reward of allRewards) {
        const pid = String(reward.product_id);
        (rewardsByProduct[pid] || (rewardsByProduct[pid] = [])).push({
            reward_type: String(reward.reward_type), reward_id: String(reward.reward_id),
            quantity: Number(reward.quantity), metadata: parseJsonb(reward.metadata) || {},
        });
    }
    const platformByProduct: {[key:string]: any[]} = Object.create(null);
    for (const mapping of platformProducts) {
        const pid = String(mapping.product_id);
        (platformByProduct[pid] || (platformByProduct[pid] = [])).push(mapping);
    }
    const packsByTab: any = {};
    let firstTopup: any = {};
    products.forEach((row: any) => {
        const ui = parseJsonb(row.ui) || {};
        const pid = String(row.product_id);
        const rewards = rewardsByProduct[pid] || [];
        ui.product_id = pid;
        ui.store_product_ids={android:pid};
        for(const mapping of (platformByProduct[pid] || [])) {
            if(mapping.active===true)ui.store_product_ids[String(mapping.platform)]=String(mapping.store_product_id);
            else delete ui.store_product_ids[String(mapping.platform)];
        }
        ui.id = String(row.pack_id);
        ui.active = row.active === true;
        ui.fulfillment_type = String(row.fulfillment_type);
        ui.unique_purchase = row.unique_purchase === true;
        ui.rewards = rewards;
        if (String(row.tab_id) === "first_topup") {
            ui.grant_lines = rewards;
            ui.rewards = Array.isArray(ui.presentation_rewards) ? ui.presentation_rewards : [];
            firstTopup = ui;
        }
        else {
            const tabId = String(row.tab_id);
            if (!packsByTab[tabId]) packsByTab[tabId] = [];
            packsByTab[tabId].push(ui);
        }
    });
    return { packs: { packs_by_tab: packsByTab }, first_topup: firstTopup };
}

function readContentConfig(nk: nkruntime.Nakama, id: string): any {
    const rows = nk.sqlQuery("SELECT payload FROM game_content_configs WHERE id = $1 AND active = TRUE", [id]);
    return rows.length > 0 ? (parseJsonb(rows[0].payload) || {}) : {};
}

const getGameConfigTables: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    const req = JSON.parse(payload);
    const table = req.table as string;

    switch (table) {
        case "heroes":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_heroes ORDER BY id", []).map(processHero));
        case "enemies":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_enemies ORDER BY id", []).map(processEnemy));
        case "items":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_items ORDER BY sort_order, id", []).map(processItem));
        case "skills":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_skills ORDER BY id", []).map(processSkill));
        case "arcs":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_arcs ORDER BY sort_order, id", []).map(processArc));
        case "cards":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_cards ORDER BY id", []).map(processCard));
        case "talismans":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_talismans ORDER BY id", []).map(processTalisman));
        case "effects":
            return JSON.stringify(nk.sqlQuery("SELECT * FROM game_effects ORDER BY id", []).map(processEffect));
        case "stages": {
            return JSON.stringify(loadConfigStages(nk));
        }
        case "stage_levels":
            return JSON.stringify(stageLevelsWithCompletionLoot(nk));
        case "progression": {
            const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
            if(!rows.length)return "{}";
            const progression=synthesisOverlayProgression(nk,hdOverlayProgression(nk,mrdOverlayProgression(nk,tlOverlayProgression(nk,srOverlayProgression(nk,parseJsonb(rows[0].value))))));
            progression.persistent_leveling=thienDaoLevelingOverlay(nk,persistentLevelingValue(progression.persistent_leveling));
            return JSON.stringify(progression);
        }
        case "packs": return JSON.stringify(buildStoreConfigs(nk).packs);
        case "first_topup": return JSON.stringify(buildStoreConfigs(nk).first_topup);
        case "daily_checkin": return JSON.stringify(readContentConfig(nk, "daily_checkin"));
        case "events": return JSON.stringify(typeof eventConfig === "function" ? eventConfig(nk) : readContentConfig(nk, "events"));
        case "tribulation": return JSON.stringify(readContentConfig(nk, "tribulation"));
        case "all": {
            const deferStageWaves = req.defer_stage_waves === true && ctx.env?.LOG_CAMPAIGN_DURABLE_ENABLED === "true";
            const cat = (nk as any).__c277Catalog;
            const cacheKey = deferStageWaves ? "deferred_v2" : "full";
            if (cat && cat.serializedAllCatalog && typeof cat.serializedAllCatalog[cacheKey] === "string") {
                return cat.serializedAllCatalog[cacheKey];
            }
            const result: any = {schema_version: 2};
            if (typeof getActiveContentReleaseId === "function") {
                const relId = getActiveContentReleaseId(nk);
                if (relId) result.release_id = relId;
            }
            if (deferStageWaves) result.stage_waves_deferred = true;
            result.heroes = nk.sqlQuery("SELECT * FROM game_heroes ORDER BY id", []).map(processHero);
            result.enemies = nk.sqlQuery("SELECT * FROM game_enemies ORDER BY id", []).map(processEnemy);
            result.items = nk.sqlQuery("SELECT * FROM game_items ORDER BY sort_order, id", []).map(processItem);
            result.skills = nk.sqlQuery("SELECT * FROM game_skills ORDER BY id", []).map(processSkill);
            result.arcs = nk.sqlQuery("SELECT * FROM game_arcs ORDER BY sort_order, id", []).map(processArc);
            result.cards = nk.sqlQuery("SELECT * FROM game_cards ORDER BY id", []).map(processCard);
            result.effects = nk.sqlQuery("SELECT * FROM game_effects ORDER BY id", []).map(processEffect);

            result.stages = loadConfigStages(nk, deferStageWaves);
            result.stage_levels = stageLevelsWithCompletionLoot(nk);

            const progRows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
            result.progression = synthesisOverlayProgression(nk, hdOverlayProgression(nk, mrdOverlayProgression(nk, tlOverlayProgression(nk, srOverlayProgression(nk, progRows.length > 0 ? parseJsonb(progRows[0].value) : {})))));
            if(progRows.length)result.progression.persistent_leveling=thienDaoLevelingOverlay(nk,
              persistentLevelingValue(result.progression.persistent_leveling));

            const store = buildStoreConfigs(nk);
            result.packs = store.packs;
            result.first_topup = store.first_topup;
            result.daily_checkin = readContentConfig(nk, "daily_checkin");
            result.events = typeof eventConfig === "function" ? eventConfig(nk) : readContentConfig(nk, "events");
            result.stamina = readContentConfig(nk, "stamina");
            result.tribulation = readContentConfig(nk, "tribulation");
            result.enemy_skills = readContentConfig(nk, "enemy_skills");
            result.boss_skills = readContentConfig(nk, "boss_skills");
            result.vip = readContentConfig(nk, "vip");
            result.rewarded_ads = rewardedAdsConfig(nk);
            result.talismans = nk.sqlQuery("SELECT * FROM game_talismans ORDER BY id", []).map(processTalisman);

            const serialized = JSON.stringify(result);
            if (cat && cat.serializedAllCatalog) {
                cat.serializedAllCatalog[cacheKey] = serialized;
            }
            return serialized;
        }
        default:
            throw new Error(`Unknown config table: ${table}`);
    }
};

function compareVersions(left: string, right: string): number {
    const a = left.split(".").map(v => Number(v) || 0);
    const b = right.split(".").map(v => Number(v) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0) ? -1 : 1;
    }
    return 0;
}

// Shared by bootstrap, legacy gameplay handlers and individually gated RPCs.
// Old snapshots share one version policy. Never mutate a cached release.
function mobileVersionPolicy(system: any, platform: string): any {
    if (!system || platform !== "ios") return system;
    const min = system.ios_min_app_version;
    const latest = system.ios_latest_app_version;
    if (min === undefined && latest === undefined) return system;
    const valid = (v: unknown) => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);
    if (!valid(min) || !valid(latest) || compareVersions(min, latest) > 0) return null;
    return {min_app_version:min, latest_app_version:latest, store_urls:system.store_urls};
}

function releaseStoreUrl(config: any, platform: string, fallback: string): string {
    const urls = config && config.system && config.system.store_urls;
    if (urls && typeof urls[platform] === "string") return urls[platform];
    return platform === "android" ? fallback : "";
}

function requireCurrentAppVersion(nk: nkruntime.Nakama, payload: string): string | null {
    let request: any;
    try { request = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({success:false,status:"error",code:400,message:"Invalid JSON"}); }
    if (!request || typeof request !== "object" || Array.isArray(request))
        return JSON.stringify({success:false,status:"error",code:400,message:"Invalid request"});
    const active = getActiveRemoteConfig(nk);
    const system = mobileVersionPolicy(active.config && active.config.system, String(request.platform || "").toLowerCase());
    if (!active.version || !system || !/^\d+\.\d+\.\d+$/.test(String(system.min_app_version)) || !/^\d+\.\d+\.\d+$/.test(String(system.latest_app_version)))
        return JSON.stringify({success:false,status:"error",code:503,reason:"CONFIG_UNAVAILABLE",message:"No valid published app-version policy"});
    const appVersion = typeof request.app_version === "string" && /^\d+\.\d+\.\d+$/.test(request.app_version) ? request.app_version : "0.0.0";
    if (appVersion !== "0.0.0" && compareVersions(appVersion, system.min_app_version) >= 0) return null;
    const platform = String(request.platform || "").toLowerCase();
    let url = releaseStoreUrl(active.config, platform, "");
    if (!url && platform === "android" && !(system.store_urls && typeof system.store_urls.android === "string")) {
        const rows = nk.sqlQuery("SELECT store_url FROM remote_config_releases WHERE config_version=$1", [active.version]);
        url = rows.length ? String(rows[0].store_url || "") : "";
    }
    return JSON.stringify({success:false,status:"force_update",error:"force_update",code:426,
        config_version:active.version,min_app_version:system.min_app_version,
        latest_app_version:system.latest_app_version,store_url:url});
}

function isAppVersionExemptRpc(id: string): boolean {
    // Account recovery, admin operations and trusted provider callbacks remain available.
    return id.indexOf("admin_") === 0 || id.indexOf("mail_admin_") === 0 || [
        "get_config_bootstrap", "publish_config_release", "seed_game_data", "gift_code_admin", "sync_all_leaderboards",
        "session_status", "health_heartbeat", "list_servers", "list_my_characters", "enter_server", "create_character",
        "account_identity_status", "account_password_status", "setup_account_password", "google_link_status",
        "prepare_google_link", "confirm_google_link", "compliance_access", "save_compliance_profile",
        "get_compliance_profile", "account_history", "request_account_deletion", "cancel_account_deletion",
        "resolve_purchase_order", "iap_track_pending_purchase", "admob_ssv_confirm", "google_play_rtdn_confirm"
    ].indexOf(id) >= 0;
}

// Nakama RPC transports version metadata in JSON rather than custom HTTP
// headers. The response has the same semantics as GET /config/bootstrap.
const getConfigBootstrap: nkruntime.RpcFunction = (
    ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string
): string => {
    if (!ctx.userId) return JSON.stringify({ status: "error", code: 401, message: "Authentication required" });
    let request: any = {};
    try { request = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({ status: "error", code: 400, message: "Invalid JSON" }); }
    const platform=String(request.platform || "").toLowerCase();
    if (platform !== "android" && platform !== "ios") {
        return JSON.stringify({ status: "error", code: 400, message: "Unsupported platform" });
    }
    const release = nk.sqlQuery(`SELECT config_version, snapshot, min_app_version, latest_app_version, store_url,
        EXTRACT(EPOCH FROM NOW())::BIGINT AS server_time
        FROM remote_config_releases ORDER BY config_version DESC LIMIT 1`, []);
    if (release.length === 0) return JSON.stringify({ status: "error", code: 503, message: "No config release" });
    const row = release[0];
    const snapshot=parseJsonb(row.snapshot)||{};
    if (snapshot.system && typeof snapshot.system === "object") {
        delete snapshot.system.leaderboard_rewards;
    }
    if (platform === "ios" && snapshot.system) {
        const policy = mobileVersionPolicy(snapshot.system, platform);
        if (!policy) return JSON.stringify({status:"error",code:503,reason:"CONFIG_UNAVAILABLE"});
        if (snapshot.system.ios_min_app_version !== undefined) {
            row.min_app_version = policy.min_app_version;
            row.latest_app_version = policy.latest_app_version;
        }
    }
    row.store_url=releaseStoreUrl(snapshot, platform, String(row.store_url || ""));
    const appVersion = typeof request.app_version === "string" && /^\d+\.\d+\.\d+$/.test(request.app_version) ? request.app_version : "0.0.0";
    if (appVersion === "0.0.0" || compareVersions(appVersion, String(row.min_app_version)) < 0) {
        return JSON.stringify({ success: false, error: "force_update", code: 426, status: "force_update", config_version: Number(row.config_version),
            min_app_version: row.min_app_version, latest_app_version: row.latest_app_version, store_url: row.store_url,
            server_time: Number(row.server_time) });
    }
    const activeRelId = typeof getActiveContentReleaseId === "function" ? getActiveContentReleaseId(nk) : "";
    return JSON.stringify({
        status: compareVersions(appVersion, String(row.latest_app_version)) < 0 ? "soft_update" : "ok",
        config_version: Number(row.config_version), min_app_version: row.min_app_version,
        latest_app_version: row.latest_app_version, store_url: row.store_url,
        ...(activeRelId ? { release_id: activeRelId } : {}),
        config: snapshot, server_time: Number(row.server_time)
    });
};

function getActiveRemoteConfig(nk: nkruntime.Nakama, bypassRequestCache: boolean = false): any {
    const cat = (nk as any).__c277Catalog;
    if (!bypassRequestCache && cat && cat.release) return { version: cat.release.config_version, config: cat.release.snapshot };
    if (!bypassRequestCache && (nk as any).__requestActiveRemoteConfig) return (nk as any).__requestActiveRemoteConfig;
    const queryNk: nkruntime.Nakama = (bypassRequestCache && (nk as any).__c277RawNk) ? (nk as any).__c277RawNk : nk;
    const rows = queryNk.sqlQuery("SELECT config_version, snapshot FROM remote_config_releases ORDER BY config_version DESC LIMIT 1", []);
    const active = rows.length === 0
        ? { version: 0, config: {} }
        : { version: Number(rows[0].config_version || 0), config: parseJsonb(rows[0].snapshot) || {} };
    if (!bypassRequestCache && (nk as any).__requestScopedConfigCache === true) {
        (nk as any).__requestActiveRemoteConfig = active;
    }
    return active;
}

function isRemoteFlagEnabled(nk: nkruntime.Nakama, key: string): boolean {
    const value=getRemoteConfigValue(nk,'system',key);
    if(typeof value!=='boolean')throw Error('CONFIG_INVALID: system.'+key);
    return value;
}

function getRemoteConfigValue(nk: nkruntime.Nakama, module: string, key: string): any {
    const active = getActiveRemoteConfig(nk);
    const values = active.config && active.config[module];
    if(!values || !Object.prototype.hasOwnProperty.call(values,key) || values[key]===null || values[key]===undefined)
        throw Error('CONFIG_UNAVAILABLE: '+module+'.'+key);
    return values[key];
}

// All authenticated Nakama RPCs receive version metadata in their JSON payload.
// This is the RPC equivalent of the requested X-App-Version / X-Config-Version
// middleware. Responses always include the active config version.
function invokeWithVersionGate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string, handler: nkruntime.RpcFunction): string {
        let request: any = {};
        try { request = JSON.parse(payload || "{}"); } catch (_e) {
            return JSON.stringify({ status: "error", code: 400, message: "Invalid JSON" });
        }
        const bossFinish = typeof thienDaoFinish === 'function' && handler === thienDaoFinish;
        const active = getActiveRemoteConfig(nk);
        // The registered boss finish route already passed accountGuardedRpc's
        // app-version check. Its receipt does not read or write player storage.
        if (!bossFinish && (nk as any).__requestAppVersionChecked !== payload) {
            const versionRejected = requireCurrentAppVersion(nk, payload);
            if (versionRejected) return versionRejected;
        }
        if (typeof startStage==='function' && handler===startStage && typeof enemyCatalogVersion==='function'
            && enemyCatalogVersion(nk)!=='0' && Number(request.config_version)!==active.version) {
            return JSON.stringify({success:false,code:409,reason:'CONFIG_UPDATED',config_version:active.version,
                message:'Cấu hình đã thay đổi. Vui lòng đồng bộ trước khi bắt đầu trận.'});
        }
        const raw = handler(ctx, logger, bossFinish?nk:sweepResourceRuntime(nk,ctx.userId), payload);
        if (bossFinish && raw.length > 2 && raw[0] === '{' && raw[raw.length - 1] === '}')
            return raw.slice(0,-1)+',"config_version":'+active.version+'}';
        if (handler === getGameConfig && getActiveRemoteConfig(nk, true).version !== active.version) {
            return JSON.stringify({success:false,code:409,reason:'ENEMY_CATALOG_CHANGED',message:'Config changed during bootstrap; retry'});
        }
        // The bulk producer already serialized valid JSON. Avoid decoding and
        // encoding the entire catalog again just to add two small metadata fields.
        if (handler === getGameConfig && request.table === 'all' && raw.length > 2 && raw[0] === '{' && raw[raw.length - 1] === '}') {
            const metadata:any = {config_version:active.version};
            if(ctx.userId && typeof featureRuntime === 'function') {
                const row=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
                if(row&&row.value.feature_unlocks)metadata.feature_unlocks=row.value.feature_unlocks;
            }
            return raw.slice(0,-1)+','+JSON.stringify(metadata).slice(1);
        }
        try {
            const response = JSON.parse(raw || "{}");
            if (response && typeof response === "object" && !Array.isArray(response)) {
                response.config_version = active.version;
                if(ctx.userId && typeof featureRuntime === 'function') {
                    const row=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
                    if(row&&row.value.feature_unlocks)response.feature_unlocks=row.value.feature_unlocks;
                }
                return JSON.stringify(response);
            }
        } catch (_e) { }
        return raw;
}

// Nakama's JS runtime requires every registered callback to be a named static
// function; do not register a closure returned by a factory here.
const gatedGetGameConfig: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, getGameConfig);
const gatedPublishConfigRelease: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, publishConfigRelease);
const gatedSavePlayerProfile: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, savePlayerProfile);
const gatedLoadPlayerProfile: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, loadPlayerProfile);
const gatedAbandonRun: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, abandonRun);
const gatedUpdateInventory: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, updateInventory);
const gatedTalismanAction: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, talismanAction);
const gatedStorePurchase: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, storePurchase);
const gatedTalismanCast: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, talismanCast);
const gatedUseConsumable: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, useConsumable);
const gatedSynthesizeItem: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, synthesizeItem);
const gatedSpendResource: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, spendResource);
const gatedPurchaseStamina: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, purchaseStamina);
const gatedPurchaseHero: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, purchaseHero);
const gatedStartStage: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, campaignStartRoute);
const gatedResumeMatchSession: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, resumeMatchSession);
const gatedUpgradeElement: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, upgradeElement);
const gatedAwardStageProgression: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, campaignSettlementRoute);
const gatedTribulationAction: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, tribulationAction);
const gatedGetMonetizationStatus: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, getMonetizationStatus);
const gatedGetDailyPackStatus: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, getDailyPackStatus);
const gatedClaimDailyPack: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, claimDailyPack);
const gatedCreatePurchaseOrder: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, createPurchaseOrder);
const gatedSyncPlayPurchase: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, syncPlayPurchase);
const gatedIapGoogleClaim: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, iapGoogleClaim);
const gatedPrepareRewardedAd: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, prepareRewardedAd);
const gatedConfirmRewardedAd: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, confirmRewardedAd);
const gatedConsumeAdGameplayReward: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, consumeAdGameplayReward);
const gatedSaveComplianceProfile: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, saveComplianceProfile);
const gatedGetComplianceProfile: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, getComplianceProfile);
const gatedDailyCheckinStatus: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, dailyCheckinStatus);
const gatedDailyCheckinClaim: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, dailyCheckinClaim);
const gatedEventList: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, eventList);
const gatedEventClaim: nkruntime.RpcFunction = (ctx, logger, nk, payload) => invokeWithVersionGate(ctx, logger, nk, payload, eventClaim);

function parseRemoteSetting(valueType: string, raw: string): any {
    if (valueType === "int") {
        const value = Number(raw); if (!Number.isInteger(value)) throw new Error("Expected int"); return value;
    }
    if (valueType === "float") {
        const value = Number(raw); if (!Number.isFinite(value)) throw new Error("Expected float"); return value;
    }
    if (valueType === "bool") {
        if (raw !== "true" && raw !== "false") throw new Error("Expected bool"); return raw === "true";
    }
    if (valueType === "json") return JSON.parse(raw);
    if (valueType === "string") return raw;
    throw new Error("Unknown setting type");
}

// Backend-only publication endpoint. Configure CONFIG_ADMIN_USER_ID on Nakama;
// the client never receives credentials or permission to publish releases.
const publishConfigRelease: nkruntime.RpcFunction = (
    ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string
): string => {
    if (typeof isConfigAdmin === 'function' ? !isConfigAdmin(ctx) : !(ctx.env && ctx.env.CONFIG_ADMIN_USER_ID && ctx.userId && String(ctx.env.CONFIG_ADMIN_USER_ID).split(',').map((s:any)=>s.trim().toLowerCase()).includes(String(ctx.userId).trim().toLowerCase()))) {
        return JSON.stringify({ status: "error", code: 403, message: "Forbidden" });
    }
    return publishValidatedConfig(ctx.userId, nk, payload);
};

function publishValidatedConfig(publisher:string, nk:nkruntime.Nakama, payload:string):string {
    let request: any = {};
    try { request = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({ status: "error", code: 400, message: "Invalid JSON" }); }
    const rows = nk.sqlQuery("SELECT module, key, value_type, value FROM remote_config_settings WHERE is_active = TRUE ORDER BY module, key", []);
    const snapshot: any = { system: {}, game_play: {} };
    try {
        rows.forEach((row: any) => {
            if (String(row.module) === "system" && String(row.key) === "leaderboard_rewards") return;
            snapshot[String(row.module)][String(row.key)] = parseRemoteSetting(String(row.value_type), String(row.value));
        });
    } catch (e) { return JSON.stringify({ status: "error", code: 422, message: String(e) }); }
    if(typeof enemyCatalogVersion==='function'){
        const catalogVersion=enemyCatalogVersion(nk);
        if(catalogVersion!=='0')snapshot.system.enemy_catalog_version=catalogVersion;
    }
    snapshot.system.store_urls = Object.assign({}, snapshot.system.store_urls || {}, {
        android: snapshot.system.store_urls?.android || "https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd"
    });
    const invalid=validateReleaseSnapshot(nk,snapshot);
    if(invalid)return invalid;
    const minVersion=String(snapshot.system.min_app_version);
    const latestVersion=String(snapshot.system.latest_app_version);
    const active = getActiveRemoteConfig(nk);
    const version = active.version + 1;
    nk.sqlExec(`INSERT INTO remote_config_releases
        (config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
        VALUES ($1, $2::jsonb, $3, $4, $5, $6)`,
        [version, JSON.stringify(snapshot), minVersion, latestVersion, snapshot.system.store_urls.android, publisher]);
    let releaseId = "";
    if (typeof publishContentRelease === "function") {
        try { releaseId = publishContentRelease(nk).release_id; } catch (_err) { /* Non-fatal if release table missing during early bootstrap */ }
    }
    return JSON.stringify(Object.assign({ status: "ok", config_version: version }, releaseId ? { release_id: releaseId } : {}));
};

function validCampaignWavePressure(value:any):boolean {
    if(!value || value.version!==1)return false;
    for(const key of ['opening_wave_count','growth_interval'])
        if(!Number.isInteger(value[key]) || value[key]<1 || value[key]>100)return false;
    for(const key of ['opening_count_multiplier','hp_growth','def_growth','skill_recovery_growth'])
        if(typeof value[key]!=='number' || !Number.isFinite(value[key]) || value[key]<0 || value[key]>1)return false;
    return value.opening_count_multiplier>0;
}

function validLinhCoGeneral(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const limits: Record<string, number[]> = {
        leash:[100,1500], charge_hits:[1,20,1], needle_count:[1,12,1], needle_delay:[0,1],
        quake_start:[0,30], quake_range:[1,1500], quake_radius:[1,1000], quake_stun:[0,5],
        quake_cooldown:[1,60], quake_waves:[1,8,1], quake_interval:[0.05,2], quake_ratio:[0.01,5],
        fists_start:[0,30], fists_count:[1,16,1], fists_radius:[1,1000], fists_interval:[0.05,2],
        fists_flight:[0.05,3], fists_cooldown:[1,60], fists_ratio:[0.01,5],
    };
    return Object.keys(value).every(key => {
        if (!Object.prototype.hasOwnProperty.call(limits,key)) return false;
        const n = (value as Record<string,unknown>)[key];
        const bounds = limits[key];
        return typeof n === "number" && n >= bounds[0] && n <= bounds[1]
            && (!bounds[2] || Number.isInteger(n)) && Math.round(n*10000)/10000 === n;
    });
}

function validateReleaseSnapshot(nk:nkruntime.Nakama,snapshot:any):string|null {
    if(!snapshot || !snapshot.system || typeof snapshot.system!=='object')
        return JSON.stringify({status:'error',code:422,message:'Missing system config'});
    if (snapshot.game_play && snapshot.game_play.linh_co_general !== undefined && !validLinhCoGeneral(snapshot.game_play.linh_co_general))
        return JSON.stringify({status:"error",code:422,message:"Invalid game_play.linh_co_general"});
    if(snapshot.system.payment_financials!==undefined){try{financialPolicy(snapshot.system.payment_financials);}catch(_e){return JSON.stringify({status:'error',code:422,message:'Invalid system.payment_financials'});}}
    if(snapshot.system.account_history!==undefined) {
        try{accountHistoryPolicy(snapshot.system.account_history);}catch(_e){return JSON.stringify({status:'error',code:422,message:'Invalid system.account_history'});}
    }
    if(snapshot.system.payment_reconciliation!==undefined) {
        const p=snapshot.system.payment_reconciliation;
        if(!p || p.schema_version!==1 || !Number.isSafeInteger(p.revision) || p.revision<1 || !Number.isSafeInteger(p.lookback_days) || p.lookback_days<1 || p.lookback_days>365 || !Number.isSafeInteger(p.pending_grace_seconds) || p.pending_grace_seconds<60 || p.pending_grace_seconds>604800 || !Number.isSafeInteger(p.delivery_grace_seconds) || p.delivery_grace_seconds<60 || p.delivery_grace_seconds>604800)
            return JSON.stringify({status:'error',code:422,message:'Invalid system.payment_reconciliation'});
    }
    if(snapshot.system.privacy_consent!==undefined){try{privacyPolicyValue(snapshot.system.privacy_consent);}catch(_e){return JSON.stringify({status:'error',code:422,message:'Invalid system.privacy_consent'});}}
    if(snapshot.system.compliance_policy!==undefined) {
        try {compliancePolicyValue(snapshot.system.compliance_policy);}
        catch(_e){return JSON.stringify({status:'error',code:422,message:'Invalid system.compliance_policy'});}
    }
    try{featureValidateConfig(snapshot.system.feature_unlocks,snapshot.system.realm_milestones);}
    catch(_error){return JSON.stringify({status:"error",code:422,message:"Missing or invalid system.feature_unlocks / realm_milestones"});}
    if (snapshot.system.store_urls?.android && snapshot.system.store_urls.android !== "https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd")
        return JSON.stringify({status:"error",code:422,message:"Invalid Google Play URL"});
    const iosUrl = snapshot.system.store_urls && snapshot.system.store_urls.ios;
    if (!mobileVersionPolicy(snapshot.system, "ios") || (iosUrl && (typeof iosUrl !== "string" || iosUrl.indexOf("https://apps.apple.com/") !== 0))) {
        return JSON.stringify({status:"error",code:422,message:"Invalid iOS versions or App Store URL"});
    }
    const minVersion = String(snapshot.system.min_app_version || "");
    try{staminaConfigValue(snapshot.system);}catch(_){return JSON.stringify({status:"error",code:422,message:"Invalid stamina settings"});}
    if(snapshot.system.campaign_wave_pressure!==undefined && !validCampaignWavePressure(snapshot.system.campaign_wave_pressure))
        return JSON.stringify({status:'error',code:422,message:'Invalid system.campaign_wave_pressure'});
    if(snapshot.system.mailbox!==undefined){
        const mail=snapshot.system.mailbox;
        if(!mail||!Number.isSafeInteger(mail.warning_hours)||mail.warning_hours<1||mail.warning_hours>720||!Number.isSafeInteger(mail.retention_days)||mail.retention_days<1||mail.retention_days>365)
            return JSON.stringify({status:'error',code:422,message:'Invalid system.mailbox'});
    }
    {
        try{towerSweepValidateConfig(snapshot.system.tower_sweep);}
        catch(_error){return JSON.stringify({status:'error',code:422,message:'Missing or invalid system.tower_sweep'});}
    }
    {
        try{sweepValidateConfig(snapshot.system.stage_sweep);}
        catch(_error){return JSON.stringify({status:'error',code:422,message:'Missing or invalid system.stage_sweep'});}
    }
    if (!validRewardedAdsConfig(snapshot.system.rewarded_ads)) return JSON.stringify({ status: "error", code: 422, message: "Missing or invalid system.rewarded_ads" });
    const staminaMaxValue = Number(snapshot.system.stamina_max);
    const staminaStorageValue = Number(snapshot.system.stamina_storage_max);
    const staminaAdReward = Number(snapshot.system.stamina_ad_reward);
    const staminaPurchaseAmount = Number(snapshot.system.stamina_purchase_amount);
    const staminaPrices = snapshot.system.stamina_purchase_prices;
    if (!Number.isSafeInteger(staminaMaxValue) || staminaMaxValue < 1
        || !Number.isSafeInteger(staminaStorageValue) || staminaStorageValue < staminaMaxValue
        || !Number.isSafeInteger(staminaAdReward) || staminaAdReward < 0
        || !Number.isSafeInteger(staminaPurchaseAmount) || staminaPurchaseAmount < 1
        || !Array.isArray(staminaPrices) || staminaPrices.length < 1 || staminaPrices.some((price:any) => !Number.isSafeInteger(price) || price < 1))
        return JSON.stringify({status:'error',code:422,message:'Invalid stamina economy settings'});
    const latestVersion = String(snapshot.system.latest_app_version || "");
    const gameplayVip = snapshot.system.gameplay_vip;
    if (gameplayVip !== undefined && (!gameplayVip || Array.isArray(gameplayVip)
        || ["speed_3x", "auto_card_pick"].some(key => !Number.isSafeInteger(gameplayVip[key]) || gameplayVip[key] < 0)))
        return JSON.stringify({status:"error",code:422,message:"Invalid system.gameplay_vip"});
    if (typeof snapshot.system.ads_enabled !== "boolean" || typeof snapshot.system.payment_enabled !== "boolean") {
        return JSON.stringify({status: "error", code: 422, message: "Missing or invalid monetization flags"});
    }
    if (snapshot.system.bonus_pct !== undefined) {
        const bp = Number(snapshot.system.bonus_pct);
        if (!Number.isSafeInteger(bp) || bp < 0 || bp > 500) {
            return JSON.stringify({ status: "error", code: 422, message: "Invalid system.bonus_pct (integer 0..500 required)" });
        }
    }
    if (!/^\d+\.\d+\.\d+$/.test(minVersion) || !/^\d+\.\d+\.\d+$/.test(latestVersion) || compareVersions(minVersion, latestVersion) > 0) {
        return JSON.stringify({ status: "error", code: 422, message: "Invalid app-version settings" });
    }
    return null;
}

// Independent operator identity; Nakama also enforces HTTP-key authentication.
function operatorConfigRelease(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    let request:any;
    try {request=JSON.parse(payload||'{}');} catch(_e) {return JSON.stringify({status:'error',code:400,message:'Invalid JSON'});}
    const expected=String(ctx.env.CONFIG_PUBLISH_TOKEN||'');
    if(ctx.userId || expected.length<64 || !request || typeof request!=='object' || request.publish_token!==expected)
        return JSON.stringify({status:'error',code:403,message:'Invalid operator credential; configure runtime and recreate Nakama'});
    if(request.check_active===true) {
        const active=getActiveRemoteConfig(nk);
        try {
            if(!active.version)throw Error('No active release');
            const invalid=validateReleaseSnapshot(nk,active.config);
            if(invalid)return invalid;
        } catch(_e) {return JSON.stringify({status:'error',code:422,message:'Active release missing/invalid system.tower_sweep or system.stage_sweep; publish a valid draft'});}
        return JSON.stringify({status:'ok',config_version:active.version});
    }
    return publishValidatedConfig('operator:deploy',nk,JSON.stringify({store_url:request.store_url}));
}

function rpcAdminConfigGet(ctx: nkruntime.Context, _l: nkruntime.Logger, nk: nkruntime.Nakama, _payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: 'Forbidden', code: 7 };
    const settings = nk.sqlQuery("SELECT module, key, value_type, value, description, is_active, EXTRACT(EPOCH FROM updated_at)*1000 AS updated_at_ms, updated_by FROM remote_config_settings ORDER BY module, key", []);
    const active = getActiveRemoteConfig(nk);
    const releases = nk.sqlQuery("SELECT config_version, min_app_version, latest_app_version, store_url, EXTRACT(EPOCH FROM published_at)*1000 AS published_at_ms, published_by FROM remote_config_releases ORDER BY config_version DESC LIMIT 20", []);
    return JSON.stringify({
        success: true,
        data: {
            active_version: active.version,
            active_config: active.config,
            settings: settings.map((s: any) => ({
                module: String(s.module),
                key: String(s.key),
                value_type: String(s.value_type),
                value: String(s.value),
                description: String(s.description || ''),
                is_active: Boolean(s.is_active),
                updated_at_ms: Number(s.updated_at_ms || 0),
                updated_by: String(s.updated_by || '')
            })),
            releases: releases.map((r: any) => ({
                config_version: Number(r.config_version),
                min_app_version: String(r.min_app_version),
                latest_app_version: String(r.latest_app_version),
                store_url: String(r.store_url || ''),
                published_at_ms: Number(r.published_at_ms || 0),
                published_by: String(r.published_by || '')
            }))
        }
    });
}

function rpcAdminConfigUpdate(ctx: nkruntime.Context, _l: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: 'Forbidden', code: 7 };
    let req: any;
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return JSON.stringify({ success: false, status: 'error', code: 400, message: 'Invalid JSON' }); }
    const items = Array.isArray(req.updates) ? req.updates : [req];
    for (const item of items) {
        if (!item.module || !item.key || item.value === undefined) {
            return JSON.stringify({ success: false, status: 'error', code: 400, message: 'Module, key and value are required' });
        }
        if (item.module === "game_play" && item.key === "linh_co_general"
            && ((item.value_type && item.value_type !== "json") || !validLinhCoGeneral(item.value)))
            return JSON.stringify({success:false,status:"error",code:422,message:"Invalid game_play.linh_co_general"});
        if (String(item.module) === 'system' && String(item.key) === 'bonus_pct') {
            const bp = Number(item.value);
            if (!Number.isSafeInteger(bp) || bp < 0 || bp > 500) {
                return JSON.stringify({ success: false, status: 'error', code: 422, message: 'system.bonus_pct phải là số nguyên từ 0 đến 500' });
            }
        }
        const valStr = typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value);
        let valType = String(item.value_type || '');
        if (!valType) {
            if (typeof item.value === 'boolean' || valStr === 'true' || valStr === 'false') valType = 'bool';
            else if (typeof item.value === 'number') valType = Number.isInteger(item.value) ? 'int' : 'float';
            else if (typeof item.value === 'object') valType = 'json';
            else valType = 'string';
        }
        const isActive = item.is_active !== undefined ? Boolean(item.is_active) : true;
        const desc = String(item.description || '');
        nk.sqlExec(
            `INSERT INTO remote_config_settings(module, key, value_type, value, description, is_active, updated_at, updated_by)
             VALUES($1, $2, $3, $4, $5, $6, NOW(), $7)
             ON CONFLICT (module, key) DO UPDATE SET
               value_type = EXCLUDED.value_type,
               value = EXCLUDED.value,
               description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE remote_config_settings.description END,
               is_active = EXCLUDED.is_active,
               updated_at = NOW(),
               updated_by = EXCLUDED.updated_by`,
            [String(item.module), String(item.key), valType, valStr, desc, isActive, ctx.userId || 'admin']
        );
    }
    return JSON.stringify({ success: true, message: `Updated ${items.length} setting(s) successfully` });
}

function rpcAdminConfigToggle(ctx: nkruntime.Context, _l: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: 'Forbidden', code: 7 };
    let req: any;
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return JSON.stringify({ success: false, status: 'error', code: 400, message: 'Invalid JSON' }); }
    if (!req.module || !req.key || typeof req.is_active !== 'boolean') {
        return JSON.stringify({ success: false, status: 'error', code: 400, message: 'module, key and is_active (boolean) are required' });
    }
    nk.sqlExec("UPDATE remote_config_settings SET is_active = $1, updated_at = NOW(), updated_by = $2 WHERE module = $3 AND key = $4",
        [req.is_active, ctx.userId || 'admin', String(req.module), String(req.key)]);
    return JSON.stringify({ success: true, module: req.module, key: req.key, is_active: req.is_active });
}

function rpcAdminConfigValidate(ctx: nkruntime.Context, _l: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: 'Forbidden', code: 7 };
    let req: any = {};
    try { req = JSON.parse(payload || '{}'); } catch (_e) { /* use current settings */ }
    let snapshot = req.snapshot;
    if (!snapshot || typeof snapshot !== 'object') {
        const rows = nk.sqlQuery("SELECT module, key, value_type, value FROM remote_config_settings WHERE is_active = TRUE ORDER BY module, key", []);
        snapshot = { system: {}, game_play: {} };
        try {
            rows.forEach((row: any) => { snapshot[String(row.module)][String(row.key)] = parseRemoteSetting(String(row.value_type), String(row.value)); });
        } catch (e) { return JSON.stringify({ success: false, valid: false, code: 422, message: String(e) }); }
    }
    const invalid = validateReleaseSnapshot(nk, snapshot);
    if (invalid) {
        const parsed = JSON.parse(invalid);
        return JSON.stringify({ success: false, valid: false, ...parsed });
    }
    return JSON.stringify({ success: true, valid: true, message: 'Configuration snapshot is valid' });
}

function rpcAdminConfigRollback(ctx: nkruntime.Context, _l: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!isConfigAdmin(ctx)) throw { message: 'Forbidden', code: 7 };
    let req: any;
    try { req = JSON.parse(payload || '{}'); } catch (_e) { return JSON.stringify({ success: false, status: 'error', code: 400, message: 'Invalid JSON' }); }
    const targetVersion = Number(req.target_version);
    if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
        return JSON.stringify({ success: false, status: 'error', code: 400, message: 'target_version is required' });
    }
    const rows = nk.sqlQuery("SELECT snapshot, min_app_version, latest_app_version, store_url FROM remote_config_releases WHERE config_version = $1", [targetVersion]);
    if (rows.length === 0) {
        return JSON.stringify({ success: false, status: 'error', code: 404, message: `Release version ${targetVersion} not found` });
    }
    const target = rows[0];
    const snapshot = parseJsonb(target.snapshot);
    if (!snapshot || !snapshot.system) {
        return JSON.stringify({ success: false, status: 'error', code: 500, message: 'Target release snapshot corrupted' });
    }
    if (!snapshot.game_play || snapshot.game_play.linh_co_general === undefined)
        nk.sqlExec("UPDATE remote_config_settings SET value = '{}' WHERE module = 'game_play' AND key = 'linh_co_general'", []);
    for (const mod of ['system', 'game_play']) {
        const section = snapshot[mod] || {};
        for (const [k, v] of Object.entries(section)) {
            const valStr = typeof v === 'object' ? JSON.stringify(v) : String(v);
            let valType = 'string';
            if (typeof v === 'boolean') valType = 'bool';
            else if (typeof v === 'number') valType = Number.isInteger(v) ? 'int' : 'float';
            else if (typeof v === 'object') valType = 'json';
            nk.sqlExec(
                `INSERT INTO remote_config_settings(module, key, value_type, value, description, is_active, updated_at, updated_by)
                 VALUES($1, $2, $3, $4, '', TRUE, NOW(), $5)
                 ON CONFLICT (module, key) DO UPDATE SET value_type = EXCLUDED.value_type, value = EXCLUDED.value, is_active = TRUE, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
                [mod, k, valType, valStr, `rollback to v${targetVersion} by ${ctx.userId}`]
            );
        }
    }
    return publishValidatedConfig(ctx.userId || 'admin:rollback', nk, JSON.stringify({
        store_url: target.store_url || '',
        reason: `Rollback to version ${targetVersion}: ${String(req.reason || '')}`
    }));
}
