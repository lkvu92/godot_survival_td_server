const HERO_ID_MIGRATIONS: any = { ice_demoness: "hero_1", flame_archer: "hero_2" };

// C142: read-only identity gate for the disposable admin combat sandbox.
const adminTestAccess: nkruntime.RpcFunction = (ctx, _logger, nk) => {
    if (!ctx.userId) return JSON.stringify({success: true, allowed: false});
    const rows = nk.sqlQuery("SELECT 1 FROM users WHERE id=$1::UUID AND LOWER(email) IN (LOWER($2),LOWER($3)) AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0 LIMIT 1",
        [ctx.userId, "lkvu92@gmail.com", "lkvu921@gmail.com"]);
    return JSON.stringify({success: true, allowed: rows.length > 0});
};

function ensurePlayerName(nk: nkruntime.Nakama, userId: string, profile: any): boolean {
    if (!Number.isSafeInteger(Number(profile.name_changes_used||0)) || Number(profile.name_changes_used||0)<0) throw new Error("Invalid rename counter");
    const identities=nk.storageRead([{collection:"player_identity",key:"name",userId}]);
    if (identities.length) {
        const identity=identities[0].value;
        if (!Number.isSafeInteger(Number(identity.name_changes_used||0)) || Number(identity.name_changes_used||0)<0) throw new Error("Invalid identity rename counter");
        const used=Math.max(0,Number(identity.name_changes_used||0),Number(profile.name_changes_used||0));
        const changed=profile.display_name!==identity.display_name || Number(profile.name_changes_used||0)!==used;
        if (Number(identity.name_changes_used||0)!==used) nk.storageWrite([{collection:"player_identity",key:"name",userId,
            value:Object.assign({},identity,{name_changes_used:used}),permissionRead:1,permissionWrite:0,version:identities[0].version}]);
        profile.display_name=identity.display_name;profile.name_changes_used=used;
        return changed;
    }
    const account=nk.accountGetId(userId);
    const existing=String(profile.display_name||"").trim();
    const generatedGoogle=!!account.user.googleId && existing===String(account.user.username||"") && !Number(profile.name_changes_used||0);
    if (!existing || generatedGoogle) profile.display_name=account.user.googleId
        ? "Tu Giả " + nk.uuidv4().replace(/-/g,"").slice(0,6).toUpperCase()
        : String(account.user.username||"").trim() || "Tu Giả " + nk.uuidv4().replace(/-/g,"").slice(0,6).toUpperCase();
    nk.storageWrite([{collection:"player_identity",key:"name",userId,
        value:{display_name:profile.display_name,name_changes_used:Math.max(0,Number(profile.name_changes_used||0))},
        permissionRead:1,permissionWrite:0,version:"*"}]);
    return !existing || generatedGoogle;
}

const renamePlayer: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    const fail=(code:number,message:string)=>JSON.stringify({success:false,code,message});
    if (!ctx.userId) return fail(401,"Cần đăng nhập lại.");
    let req:any;
    try {req=JSON.parse(payload||"{}");} catch (_e) {return fail(400,"Tên người chơi không hợp lệ.");}
    if (!req || typeof req.display_name!=="string" || req.display_name.length>200) return fail(400,"Tên người chơi không hợp lệ.");
    const name=req.display_name.trim();
    const check = typeof validatePlayerName === 'function'
        ? validatePlayerName(name)
        : (Array.from(name).length<3 || Array.from(name).length>24 || /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff<>\[\]]/.test(name))
            ? { valid: false, code: 400, error_code: 'NAME_INVALID_FORMAT', message: 'Tên cần từ 3 đến 24 ký tự, không chứa ký tự điều khiển hoặc ký hiệu định dạng.' }
            : { valid: true };
    if (!check.valid) {
        return JSON.stringify({
            success: false,
            code: check.code || 400,
            error_code: check.error_code || 'NAME_INVALID_FORMAT',
            message: check.message || 'Tên người chơi không hợp lệ.'
        });
    }
    const rows=nk.storageRead([{collection:"player_profiles",key:"main",userId:ctx.userId}]);
    if (!rows.length) return fail(409,"Chưa tải được hồ sơ. Hãy đăng nhập lại.");
    const profile=rows[0].value;
    try {ensurePlayerName(nk,ctx.userId,profile);} catch (_e) {return fail(409,"Chưa đồng bộ được lượt đổi tên. Hãy tải lại hồ sơ.");}
    const identities=nk.storageRead([{collection:"player_identity",key:"name",userId:ctx.userId}]);
    const used=Math.max(0,Number(profile.name_changes_used||0));
    const inventoryRows=nk.storageRead([{collection:"player_inventory",key:"items",userId:ctx.userId}]);
    const inventoryValue=inventoryRows.length ? inventoryRows[0].value : {items:[]};
    if (profile.display_name===name) return used>0
        ? JSON.stringify({success:true,display_name:name,name_changes_used:used,idempotent:true,inventory:inventoryValue.items||[]})
        : fail(400,"Hãy nhập tên mới khác tên hiện tại.");
    const items:any[]=Array.isArray(inventoryValue.items)?inventoryValue.items:[];
    if (used>=1) {
        const card=items.find((entry:any)=>entry.item_id==="rename_talisman" && Number.isSafeInteger(entry.quantity) && entry.quantity>0);
        if (!card) return fail(409,"Cần 1 Thẻ đổi tên. Bạn đã sử dụng lượt đổi tên miễn phí.");
        card.quantity-=1;
        inventoryValue.items=items.filter((entry:any)=>entry.quantity>0);
    }
    profile.display_name=name;profile.name_changes_used=used+1;
    const writes:nkruntime.StorageWriteRequest[]=[{collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,
        permissionRead:1,permissionWrite:0,version:rows[0].version},
        {collection:"player_identity",key:"name",userId:ctx.userId,value:{display_name:name,name_changes_used:used+1},
            permissionRead:1,permissionWrite:0,version:identities[0].version}];
    if (used>=1) writes.push({collection:"player_inventory",key:"items",userId:ctx.userId,value:inventoryValue,
        permissionRead:1,permissionWrite:0,version:inventoryRows[0].version});
    try {nk.storageWrite(writes);}
    catch (_e) {return fail(409,"Hồ sơ đã thay đổi. Hãy tải lại hồ sơ trước khi thử lại.");}
    return JSON.stringify({success:true,display_name:name,name_changes_used:used+1,used_free:used===0,
        consumed_item_id:used>=1?"rename_talisman":"",inventory:inventoryValue.items||[]});
};

const setPlayerAvatar: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({ success: false, code: 401, message: "Authentication required" });
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({ success: false, code: 400, message: "Invalid JSON" }); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return JSON.stringify({ success: false, code: 400 });
    const heroId = String(req.hero_id || "");
    const heroes = nk.storageRead([{ collection: "player_heroes", key: "states", userId: ctx.userId }]);
    const owned = canonicalHeroStates(nk, heroes.length ? heroes[0].value : null).some(hero => hero.hero_id === heroId && hero.owned === true);
    if (!owned) return JSON.stringify({ success: false, code: 403, message: "Hero is not owned" });
    const profiles = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (!profiles.length) return JSON.stringify({ success: false, code: 409, message: "Profile is not available" });
    const profile = profiles[0].value || {};
    if (profile.avatar_url !== heroId) {
        profile.avatar_url = heroId;
        profile.avatar_revision = Math.max(Date.now(), Number(profile.avatar_revision || 0) + 1);
        try {
            nk.storageWrite([{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile, version: profiles[0].version, permissionRead: 1, permissionWrite: 0 }]);
        } catch (_e) { return JSON.stringify({ success: false, code: 409, message: "Profile changed; please retry" }); }
    }
    return JSON.stringify({ success: true, avatar_url: heroId, avatar_revision: Number(profile.avatar_revision || 0) });
};

const getPlayerAvatars: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({ success: false, code: 401 });
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({ success: false, code: 400 }); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return JSON.stringify({ success: false, code: 400 });
    if (!Array.isArray(req.user_ids) || req.user_ids.length > 20) return JSON.stringify({ success: false, code: 400 });
    const ids: string[] = [];
    for (const id of req.user_ids) {
        if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return JSON.stringify({ success: false, code: 400 });
        if (ids.indexOf(id) < 0) ids.push(id);
    }
    const avatars: any = {};
    if (!ids.length) return JSON.stringify({ success: true, avatars });
    const catalog = nk.sqlQuery("SELECT id FROM game_heroes ORDER BY id", []).map(row => String(row.id));
    const objects = nk.storageRead(ids.map(userId => ({ collection: "player_profiles", key: "main", userId })));
    for (const object of objects) {
        const avatar = String((object.value || {}).avatar_url || "");
        avatars[object.userId] = catalog.indexOf(avatar) >= 0 ? avatar : "hero_1";
    }
    return JSON.stringify({ success: true, avatars });
};

function defaultPlayerProfile(nk:nkruntime.Nakama, displayName: string): any {
    return {
        display_name: displayName,
        avatar_url: "hero_1",
        level: 1, exp: 0, next_level_exp: progressionNextUserExp(nk,1), progression_version: 2, vip: 0, vip_exp: 0,
        feature_unlocks: {schema_version:1,unlocked:{},completed_tours:[]},
        stamina: staminaMax(nk), last_stamina_update: 0,
        resources: { gold: 1000, gems: 100 },
        elements: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
        unlocked_arcs: ["arc_0", "arc_2"],
        unlocked_stages: [
            { stage_id: "stage_0_1", unlocked_levels: ["normal", "epic", "legend"] },
            { stage_id: "stage_flame_frontier", unlocked_levels: ["normal"] }
        ],
        completed_stage_levels: []
    };
}

function defaultPlayerSettings(): any {
    return { master_volume: 1.0, music: 1.0, sfx: 1.0, show_damage: true, show_enemy_hp: true };
}

function canonicalHeroStates(nk: nkruntime.Nakama, source: any): any[] {
    const byId: any = {};
    const states = source && Array.isArray(source.heroes) ? source.heroes : [];
    for (const entry of states) {
        if (!entry || !entry.hero_id) continue;
        const id = String(entry.hero_id);
        const targetId = HERO_ID_MIGRATIONS[id] || id;
        // Prefer an already-current state if an interrupted earlier migration left both.
        if (!byId[targetId] || id === targetId) byId[targetId] = entry;
    }
    const rows = nk.sqlQuery("SELECT id, price, attributes FROM game_heroes ORDER BY id", []);
    return rows.map((hero: any) => {
        const id = String(hero.id);
        const existing = byId[id];
        const price = parseJsonObject(hero.price);
        const freeHero = Number(price.gold || 0) <= 0 && Number(price.gems || 0) <= 0;
        return {
            hero_id: id,
            level: existing ? Math.max(1, Number(existing.level || 1)) : 1,
            exp: existing ? Math.max(0, Number(existing.exp || 0)) : 0,
            next_level_exp: progressionNextHeroExp(nk,existing ? Number(existing.level || 1) : 1),
            owned: existing ? existing.owned === true : freeHero,
            // C238: derived stats must follow current balance, including existing heroes.
            current_attribute: progressionHeroAttributes(nk, id, existing ? Math.max(1, Number(existing.level || 1)) : 1)
        };
    });
}

const savePlayerProfile: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    const data = JSON.parse(payload);
    const writes: nkruntime.StorageWriteRequest[] = [];

    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_heroes", key: "states", userId: ctx.userId }
    ]);
    let storedProfile: nkruntime.StorageObject | null = null;
    let storedHeroes: nkruntime.StorageObject | null = null;
    for (const object of stored) {
        if (object.collection === "player_profiles") storedProfile = object;
        if (object.collection === "player_heroes") storedHeroes = object;
    }

    if (data.profile || !storedProfile) {
        if (storedProfile) {
            const authoritative = storedProfile.value || {};
            cultivationEnsureProfile(nk, authoritative, false);
            // Generic cloud saves may update presentation only. All gameplay and
            // economy fields are server-owned and must use their dedicated RPC.
            data.profile.resources = authoritative.resources || { gold: 0, gems: 0 };
            ["talent_tier", "talent_score", "main_element", "element_affinities",
                "affinity_flags", "comprehension_points", "unlocked_laws", "breakthrough"].forEach((key: string) => {
                data.profile[key] = authoritative[key];
            });
            data.profile = Object.assign({}, authoritative, {
                display_name: String(authoritative.display_name || ""),
                // Explicit avatar changes use set_player_avatar. Delayed cloud
                // saves must never undo a newer confirmed selection.
                avatar_url: String(authoritative.avatar_url || "hero_1")
            });
            ensurePlayerName(nk, ctx.userId, data.profile);
        } else {
            // Account bootstrap is completely server-owned; client supplied
            // currency, unlocks, elements, hero stats and talent rolls are ignored.
            data.profile = defaultPlayerProfile(nk, "");
            ensurePlayerName(nk, ctx.userId, data.profile);
            cultivationEnsureProfile(nk, data.profile, false);
        }
        writes.push({
            collection: "player_profiles",
            key: "main",
            userId: ctx.userId,
            value: data.profile,
            permissionRead: 1,
            permissionWrite: 0,
            version: storedProfile ? storedProfile.version : "*"
        });
    }
    if (data.heroes || !storedHeroes) {
        const sanitizedStates = canonicalHeroStates(nk, storedHeroes ? storedHeroes.value : null);
        data.heroes = {
            heroes: sanitizedStates,
            _iap_reward_ids: storedHeroes && storedHeroes.value
                ? (storedHeroes.value._iap_reward_ids || []) : [],
        };
        writes.push({
            collection: "player_heroes",
            key: "states",
            userId: ctx.userId,
            value: data.heroes,
            permissionRead: 1,
            permissionWrite: 0,
            version: storedHeroes ? storedHeroes.version : "*"
        });
    }
    if (data.inventory || !nk.storageRead([{ collection: "player_inventory", key: "items", userId: ctx.userId }]).length) {
        const storedInventory = nk.storageRead([{ collection: "player_inventory", key: "items", userId: ctx.userId }]);
        // Generic profile save cannot mint items. Trusted reward RPCs own the
        // inventory object; retain the current authoritative contents.
        data.inventory = storedInventory.length > 0 && storedInventory[0].value
            ? storedInventory[0].value : { items: [], _iap_reward_ids: [] };
        writes.push({
            collection: "player_inventory",
            key: "items",
            userId: ctx.userId,
            value: data.inventory,
            permissionRead: 1,
            permissionWrite: 0
        });
    }
    if (data.settings || !nk.storageRead([{ collection: "player_settings", key: "prefs", userId: ctx.userId }]).length) {
        writes.push({
            collection: "player_settings",
            key: "prefs",
            userId: ctx.userId,
            value: data.settings || defaultPlayerSettings(),
            permissionRead: 1,
            permissionWrite: 0
        });
    }

    if (writes.length > 0) {
        nk.storageWrite(writes);
    }
    return JSON.stringify({ success: true });
};

const abandonRun: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({success: false, message: "Invalid JSON"}); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return JSON.stringify({success: false, message: "Invalid request"});
    const runId = String(req.run_id || "");
    const encounterId = String(req.encounter_id || "");
    if (!ctx.userId || (!runId && !encounterId) || runId.length > 128 || encounterId.length > 128) {
        return JSON.stringify({success: false, message: "Run identity is required"});
    }
    const objects = nk.storageRead([
        {collection: "player_stage_runs", key: "active", userId: ctx.userId},
        {collection: "player_profiles", key: "main", userId: ctx.userId}
    ]);
    const stage = objects.find(o => o.collection === "player_stage_runs");
    const storedProfile = objects.find(o => o.collection === "player_profiles");
    if ((runId && (!stage || String(stage.value.run_id || "") !== runId))
        || (encounterId && (!storedProfile || String((storedProfile.value.breakthrough || {}).encounter_id || "") !== encounterId))) {
        return JSON.stringify({success: false, message: "Run identity no longer matches"});
    }
    const purse=nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}]);
    if (purse.length && purse[0].value.run_id===(runId||encounterId) && !purse[0].value.closed) return JSON.stringify({success:false,code:"ITEM_RESULT_REJECTED",message:"Reconcile items before exiting"});
    const writes: nkruntime.StorageWriteRequest[] = [];
    if (runId && stage && stage.value.status === "active") {
        const run = stage.value;
        run.status = "abandoned";
        run.abandoned_at_ms = Date.now();
        writes.push({collection: "player_stage_runs", key: "active", userId: ctx.userId,
            value: run, permissionRead: 1, permissionWrite: 0, version: stage.version});
    }
    if (encounterId && storedProfile && (storedProfile.value.breakthrough || {}).in_tribulation === true) {
        cultivationEnsureProfile(nk, storedProfile.value, true);
        if((storedProfile.value.activity||{}).type==='combat')delete storedProfile.value.activity;
        writes.push({collection: "player_profiles", key: "main", userId: ctx.userId,
            value: storedProfile.value, permissionRead: 1, permissionWrite: 0, version: storedProfile.version});
    }
    if(runId&&stage&&stage.value.status==='abandoned'&&storedProfile&&(storedProfile.value.activity||{}).type==='combat'){
        delete storedProfile.value.activity;
        if(!writes.some(w=>w.collection==='player_profiles'))writes.push({collection:'player_profiles',key:'main',userId:ctx.userId,value:storedProfile.value,version:storedProfile.version,permissionRead:1,permissionWrite:0});
    }
    try { if (writes.length) nk.storageWrite(writes); }
    catch (_) { return JSON.stringify({success: false, message: "Run changed; please retry exiting"}); }
    return JSON.stringify({success: true, profile: storedProfile ? storedProfile.value : {}});
};

const loadPlayerProfile: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    let request: any = {};
    try { request = JSON.parse(payload || "{}"); }
    catch (_) { return JSON.stringify({ success: false, message: "Invalid payload JSON" }); }
    if (!request || typeof request !== "object" || Array.isArray(request)) return JSON.stringify({success: false, message: "Invalid request"});
    const freshLogin = request.fresh_login === true;
    const objects = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_heroes", key: "states", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_settings", key: "prefs", userId: ctx.userId },
        { collection: "player_compliance_profiles", key: "profile", userId: ctx.userId },
        { collection: "player_stage_runs", key: "active", userId: ctx.userId },
    ]);

    const result: any = { profile: {}, heroes: {}, inventory: {}, settings: {}, compliance_profile: {} };
    let profileObject: nkruntime.StorageObject | null = null;
    let inventoryObject: nkruntime.StorageObject | null = null;
	let activeRunObject: nkruntime.StorageObject | null = null;
    for (const obj of objects) {
        switch (obj.collection) {
            case "player_profiles": result.profile = obj.value; profileObject = obj; break;
            case "player_heroes": result.heroes = obj.value; break;
            case "player_inventory": result.inventory = obj.value; inventoryObject = obj; break;
            case "player_settings": result.settings = obj.value; break;
            case "player_compliance_profiles": result.compliance_profile = obj.value; break;
			case "player_stage_runs": activeRunObject = obj; break;
        }
    }

    // Repair incomplete accounts and migrate legacy hero IDs during load. This
    // makes a failed first bootstrap recoverable on the next login.
    const repairWrites: nkruntime.StorageWriteRequest[] = [];
	// Combat is intentionally not resumable. A new authenticated session
	// abandons a still-live server run, so account-wide actions cannot remain
	// locked until its two-hour lease expires. Ordinary profile refreshes omit
	// fresh_login and never alter an active combat run.
	if (freshLogin && activeRunObject) {
		const activeRun: any = activeRunObject.value && typeof activeRunObject.value === "object" ? activeRunObject.value : {};
		if (String(activeRun.status || "") === "active") {
			activeRun.status = "abandoned";
			activeRun.abandoned_at_ms = Date.now();
			repairWrites.push({ collection: "player_stage_runs", key: "active", userId: ctx.userId,
				value: activeRun, permissionRead: 1, permissionWrite: 0, version: activeRunObject.version });
		}
	}
    if (!profileObject) {
        result.profile = defaultPlayerProfile(nk, "");
        ensurePlayerName(nk, ctx.userId, result.profile);
        cultivationEnsureProfile(nk, result.profile, false);
        repairWrites.push({ collection: "player_profiles", key: "main", userId: ctx.userId,
            value: result.profile, permissionRead: 1, permissionWrite: 0, version: "*" });
    } else if (ensurePlayerName(nk, ctx.userId, result.profile)) {
        repairWrites.push({collection:"player_profiles",key:"main",userId:ctx.userId,value:result.profile,
            permissionRead:1,permissionWrite:0,version:profileObject.version});
    }
    if(freshLogin&&profileObject&&(result.profile.activity||{}).type==='combat'){
        delete result.profile.activity;
        if(!repairWrites.some(w=>w.collection==='player_profiles'))repairWrites.push({collection:'player_profiles',key:'main',userId:ctx.userId,value:result.profile,version:profileObject.version,permissionRead:1,permissionWrite:0});
    }
    const canonicalHeroes = canonicalHeroStates(nk, result.heroes);
    for (const hero of canonicalHeroes) {
        const next=Number(hero.level)>=progressionMaxHeroLevel(nk)?0:progressionNextHeroExp(nk,Number(hero.level||1));
        hero.exp=Math.min(Math.max(0,Number(hero.exp||0)),next);
        hero.next_level_exp=next;
    }
    const heroesChanged = !result.heroes || JSON.stringify(result.heroes.heroes || []) !== JSON.stringify(canonicalHeroes);
    if (heroesChanged) {
        result.heroes = { heroes: canonicalHeroes, _iap_reward_ids: result.heroes && result.heroes._iap_reward_ids ? result.heroes._iap_reward_ids : [] };
        const previousHero = objects.find((obj: any) => obj.collection === "player_heroes");
        repairWrites.push({ collection: "player_heroes", key: "states", userId: ctx.userId,
            value: result.heroes, permissionRead: 1, permissionWrite: 0, version: previousHero ? previousHero.version : "*" });
    }
    const inventoryWasMissing = !result.inventory || Object.keys(result.inventory).length === 0;
    if (inventoryWasMissing) {
        result.inventory = { items: [], _iap_reward_ids: [] };
    }
    if (inventoryWasMissing) {
        repairWrites.push({ collection: "player_inventory", key: "items", userId: ctx.userId,
            value: result.inventory, permissionRead: 1, permissionWrite: 0, version: inventoryObject ? inventoryObject.version : "*" });
    }
    if (!result.settings || Object.keys(result.settings).length === 0) {
        result.settings = defaultPlayerSettings();
        repairWrites.push({ collection: "player_settings", key: "prefs", userId: ctx.userId,
            value: result.settings, permissionRead: 1, permissionWrite: 0, version: "*" });
    }
    if ((progressionReconcileArcModes(nk,result.profile) || (typeof sweepReconcileStageGrades === "function" && sweepReconcileStageGrades(result.profile))) && !repairWrites.some(w=>w.collection==='player_profiles')) {
        repairWrites.push({collection:'player_profiles',key:'main',userId:ctx.userId,value:result.profile,version:profileObject?profileObject.version:'*',permissionRead:1,permissionWrite:0});
    }
    if (repairWrites.length > 0) {
        const repaired=nk.storageWrite(repairWrites);
        if (profileObject) {
            const profileAck=repaired.find(ack=>ack.collection==="player_profiles" && ack.key==="main");
            if (profileAck) profileObject.version=profileAck.version;
        }
    }

    result.monetization = buildMonetizationResponse(nk, ctx.userId, monetizationMode(ctx));

    if (result.profile && typeof result.profile === "object" && Object.keys(result.profile).length > 0) {
        let profileChanged = cultivationEnsureProfile(nk, result.profile, freshLogin);
        // Reconcile published feature definitions on every authenticated profile load.
        if(typeof featureRuntime === "function")profileChanged=true;
        if (cultivationEnsurePreview(nk, result.profile)) profileChanged = true;
        // Stamina regeneration uses server UTC and the currently published
        // interval/amount; device time is never trusted.
        const nowRows = nk.sqlQuery("SELECT EXTRACT(EPOCH FROM NOW())::BIGINT AS now", []);
        const realNow = Number(nowRows.length > 0 ? nowRows[0].now : 0);
        // Never advance beyond an unsettled historical sweep debit. The bounded
        // worker reconstructs regeneration between rounds after a restart.
        const now = Math.floor(sweepStaminaTime(result.profile,realNow*1000)/1000);
        const staminaRules=staminaConfig(nk);
        const interval=staminaRules.stamina_regen_interval_sec, amount=staminaRules.stamina_regen_amount;
        const hasLastStaminaUpdate = Number(result.profile.last_stamina_update || 0) > 0;
        const last = hasLastStaminaUpdate
            ? Math.max(0, Number(result.profile.last_stamina_update))
            : now;
        const currentStamina = staminaClamp(nk, result.profile.stamina);
        const staminaMaxValue = staminaMax(nk);
        const ticks = currentStamina < staminaMaxValue && now > last ? Math.floor((now - last) / interval) : 0;
        if (ticks > 0 && amount > 0) {
            result.profile.stamina = Math.min(staminaMaxValue, currentStamina + ticks * amount);
            result.profile.last_stamina_update = result.profile.stamina >= staminaMaxValue ? now : last + ticks * interval;
			profileChanged = true;
        } else if (currentStamina >= staminaMaxValue && last !== now) {
			result.profile.stamina = currentStamina;
			result.profile.last_stamina_update = now;
			profileChanged = true;
        } else if (!hasLastStaminaUpdate) {
            result.profile.last_stamina_update = now;
            profileChanged = true;
        }
        const appliedLast = Math.max(0, Number(result.profile.last_stamina_update || now));
        const elapsedInTick = Math.max(0, now - appliedLast) % interval;
        const canRegenerate = Number(result.profile.stamina || 0) < staminaMaxValue && amount > 0;
        result.stamina_regen = {
            amount: canRegenerate ? amount : 0,
            interval_sec: interval,
            seconds_remaining: canRegenerate ? interval - elapsedInTick : 0,
            server_time: realNow,
        };
        if (!result.profile.avatar_url) {
            result.profile.avatar_url = "hero_1";
        }
        const uArcs = result.profile.unlocked_arcs || [];
        if (Array.isArray(uArcs) && !uArcs.includes("arc_0")) {
            uArcs.unshift("arc_0");
            result.profile.unlocked_arcs = uArcs;
            profileChanged = true;
        }
        const uStages = result.profile.unlocked_stages || [];
        if (Array.isArray(uStages) && !uStages.some((s: any) => s && s.stage_id === "stage_0_1")) {
            uStages.unshift({
                stage_id: "stage_0_1",
                unlocked_levels: ["normal", "epic", "legend"]
            });
            result.profile.unlocked_stages = uStages;
            profileChanged = true;
        }
        if (profileChanged && profileObject) {
            nk.storageWrite([{ collection: "player_profiles", key: "main", userId: ctx.userId,
                value: result.profile, permissionRead: 1, permissionWrite: 0, version: profileObject.version }]);
        }
    }

    if (result.profile && typeof writePlayerLeaderboardRecords === "function") {
        try { writePlayerLeaderboardRecords(nk,ctx.userId,result.profile,result.profile.display_name); }
        catch (e) { logger.warn("Weekly/profile leaderboard sync deferred: " + String(e)); }
    }
    const vip = result.monetization.vip;
    if (vip && vip.configured) {
        result.profile.vip = vip.level;
        result.profile.vip_exp = vip.exp;
        result.profile.vip_progress = vip;
    }
    return JSON.stringify(result);
};
const saveComplianceProfile: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    if (!ctx.userId) {
        return JSON.stringify({ success: false, message: "Unauthorized" });
    }
    let data: any = {};
    try {
        data = JSON.parse(payload || "{}");
    } catch (e) {
        return JSON.stringify({ success: false, message: "Invalid payload JSON" });
    }

    const fullName = String(data.full_name || "").trim().slice(0, 100);
    const birthDate = String(data.birth_date || "").trim().slice(0, 30);
    const idNumber = String(data.id_number || "").trim().slice(0, 30);
    const phoneNumber = String(data.phone_number || "").replace(/[\s.-]/g, '').replace(/^\+84/, '0');
    if (phoneNumber && !/^0[35789]\d{8}$/.test(phoneNumber)) {
        return JSON.stringify({ success: false, message: "Chỉ hỗ trợ số di động Việt Nam hợp lệ." });
    }
    const email = String(data.email || "").trim().slice(0, 120);

    const complianceData: any = {
        user_id: ctx.userId,
        full_name: fullName,
        birth_date: birthDate,
        id_number: idNumber,
        phone_number: phoneNumber,
        email: email,
        is_verified: fullName.length >= 2 && phoneNumber.length >= 8,
        updated_at: Math.floor(Date.now() / 1000)
    };

    nk.storageWrite([
        {
            collection: "player_compliance_profiles",
            key: "profile",
            userId: ctx.userId,
            value: complianceData,
            permissionRead: 1,
            permissionWrite: 0
        }
    ]);
	if (eventProfileComplete(complianceData)) {
		eventRecord(nk, ctx.userId, "profile_complete", 1, {}, `profile:${complianceData.updated_at}`);
	}

    return JSON.stringify({
        success: true,
        profile: complianceData
    });
};

const getComplianceProfile: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string => {
    if (!ctx.userId) {
        return JSON.stringify({ success: false, message: "Unauthorized" });
    }
    const objects = nk.storageRead([
        { collection: "player_compliance_profiles", key: "profile", userId: ctx.userId }
    ]);
    if (objects.length > 0 && objects[0].value) {
        return JSON.stringify({
            success: true,
            profile: objects[0].value
        });
    }
    return JSON.stringify({
        success: true,
        profile: {}
    });
};
