const HERO_ID_MIGRATIONS: any = { ice_demoness: "hero_1", flame_archer: "hero_2" };

// C142 + C313: read-only identity gate and authoritative special-boss sandbox snapshot.
const adminTestAccess: nkruntime.RpcFunction = (ctx, logger, nk) => {
    const allowed = isConfigAdmin(ctx);
    if (!allowed) {
        return JSON.stringify({success: true, allowed: false});
    }
    const specialBossSandbox: Record<string, any> = {};
    try {
        // Cast JSONB -> TEXT explicitly because Nakama Goja returns raw JSONB columns as byte arrays.
        const rows = nk.sqlQuery(
            "SELECT id, payload::text AS payload_text FROM game_content_configs WHERE id IN ('thien_dao', 'ruins') AND active = TRUE",
            []
        );
        for (const row of rows || []) {
            const id = String((row as any).id || "");
            const rawText = (row as any).payload_text !== undefined ? (row as any).payload_text : (row as any).payload;
            const parsed = typeof parseJsonb === "function"
                ? parseJsonb(rawText)
                : (typeof rawText === "string" ? JSON.parse(rawText) : rawText);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
            if (id === "thien_dao") {
                specialBossSandbox.thien_dao = {
                    boss_id: parsed.boss_id,
                    boss_level: parsed.boss_level,
                    boss_combat: parsed.boss_combat,
                    boss_character: parsed.boss_character,
                    boss_stats_reference: parsed.boss_stats_reference
                        ? {level_100_attributes: parsed.boss_stats_reference.level_100_attributes}
                        : undefined,
                };
            } else if (id === "ruins") {
                specialBossSandbox.ruins = {
                    arcs: parsed.arcs,
                };
            }
        }
    } catch (err: any) {
        if (logger && typeof logger.warn === "function") {
            logger.warn("admin_test_access special_boss_sandbox query failed: " + String(err?.message || err));
        }
    }
    return JSON.stringify({success: true, allowed: true, special_boss_sandbox: specialBossSandbox});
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

function renameNameFailure(name:string):string|null {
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
    return null;
}

function economyRenameReject(ctx:nkruntime.Context,nk:nkruntime.Nakama,
    operation:EconomyProfileCommand,decision:Record<string,unknown>):string {
    const profile=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}]);
    if(profile.length!==1)throw Error('ECONOMY_UNAVAILABLE');
    const response=Object.assign({},decision,{receipt_state:'rejected',request_id:operation.requestId,
        display_name:operation.command.display_name});
    const limits=economyRejectionLimits(ctx);
    const rows=nk.sqlQuery('SELECT log_economy.commit_profile_rejection($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::int,$10::int) AS result',
        [ctx.userId,operation.scope,operation.source,operation.requestId,JSON.stringify(operation.command),
         profile[0].version,JSON.stringify(profile[0].value),JSON.stringify(response),limits[0],limits[1]]);
    if(rows.length!==1)throw Error('ECONOMY_UNAVAILABLE');
    const winner=parseJsonb(rows[0].result);
    if(!winner||typeof winner!=='object'||Array.isArray(winner)||typeof winner.success!=='boolean')throw Error('ECONOMY_UNAVAILABLE');
    return JSON.stringify(winner);
}

function economyRenamePlayer(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,name:string):string {
    let operation:EconomyProfileCommand|null=null;
    try {
        operation=economyProfileBegin(ctx,nk,'rename_player',payload,{display_name:name});
        if(!operation)throw Error('ECONOMY_UNAVAILABLE');
        if(operation.prior!==null)return operation.prior;
        const nameFailure=renameNameFailure(name);if(nameFailure!==null)return economyRenameReject(ctx,nk,operation,JSON.parse(nameFailure));
        const refs=[{collection:'player_profiles',key:'main',userId:ctx.userId},
            {collection:'player_identity',key:'name',userId:ctx.userId},
            {collection:'player_inventory',key:'items',userId:ctx.userId}];
        const rows=nk.storageRead(refs), p=rows.find(r=>r.collection==='player_profiles'),
            identity=rows.find(r=>r.collection==='player_identity'), inv=rows.find(r=>r.collection==='player_inventory');
        if(!p||!identity||!inv)throw Error('RENAME_IDENTITY_CONFLICT');
        const profile=JSON.parse(JSON.stringify(p.value)), identityValue=JSON.parse(JSON.stringify(identity.value));
        const inventory=JSON.parse(JSON.stringify(inv.value));
        const used=Number(profile.name_changes_used||0);
        if(!Number.isSafeInteger(used)||used<0||used>=Number.MAX_SAFE_INTEGER||
           Number(identityValue.name_changes_used||0)!==used||typeof profile.display_name!=='string'||
           identityValue.display_name!==profile.display_name||!Array.isArray(inventory.items))
            throw Error('RENAME_IDENTITY_CONFLICT');
        if(profile.display_name===name){
            if(used===0)return economyRenameReject(ctx,nk,operation,{success:false,code:'RENAME_SAME_NAME',message:'H\u00e3y nh\u1eadp t\u00ean m\u1edbi kh\u00e1c t\u00ean hi\u1ec7n t\u1ea1i.'});
            const response={success:true,display_name:name,name_changes_used:used,idempotent:true,inventory:inventory.items};
            const result=nk.sqlQuery('SELECT log_economy.commit_profile_operation($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::jsonb) AS result',
                [ctx.userId,operation.scope,operation.source,operation.requestId,JSON.stringify(operation.command),
                 p.version,JSON.stringify(profile),JSON.stringify(response),'[]']);
            if(result.length!==1)throw Error('ECONOMY_UNAVAILABLE');
            return JSON.stringify(parseJsonb(result[0].result));
        }
        let inventoryWrite:unknown=null;
        if(used>0){
            const card=inventory.items.find((entry:any)=>entry && entry.item_id==='rename_talisman' && Number.isSafeInteger(entry.quantity) && entry.quantity>0);
            if(!card)return economyRenameReject(ctx,nk,operation,{success:false,code:'RENAME_CARD_REQUIRED',message:'C\u1ea7n 1 Th\u1ebb \u0111\u1ed5i t\u00ean. B\u1ea1n \u0111\u00e3 s\u1eed d\u1ee5ng l\u01b0\u1ee3t mi\u1ec5n ph\u00ed.'});
            card.quantity-=1;inventory.items=inventory.items.filter((entry:any)=>entry.quantity>0);
            inventoryWrite={collection:'player_inventory',expected_version:inv.version,value:inventory};
        }
        profile.display_name=name;profile.name_changes_used=used+1;
        identityValue.display_name=name;identityValue.name_changes_used=used+1;
        const response={success:true,display_name:name,name_changes_used:used+1,used_free:used===0,
            consumed_item_id:used>0?'rename_talisman':'',inventory:inventory.items};
        const result=nk.sqlQuery('SELECT log_economy.commit_profile_rename($1::uuid,$2,$3,$4::jsonb,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10::jsonb) AS result',
            [ctx.userId,operation.scope,operation.requestId,JSON.stringify(operation.command),p.version,
             JSON.stringify(profile),JSON.stringify(response),inventoryWrite===null?null:JSON.stringify(inventoryWrite),identity.version,JSON.stringify(identityValue)]);
        if(result.length!==1)throw Error('ECONOMY_UNAVAILABLE');
        const winner=parseJsonb(result[0].result);
        if(!winner||typeof winner!=='object'||Array.isArray(winner)||typeof winner.success!=='boolean')throw Error('ECONOMY_UNAVAILABLE');
        return JSON.stringify(winner);
    } catch(error) {
        if(operation){
            try { const replay=economyProfileBegin(ctx,nk,operation.source,payload,operation.command);
                if(replay&&replay.prior!==null)return replay.prior;
            } catch(replayError) {return economyProfileError(replayError);}
        }
        return economyProfileError(error);
    }
}

const renamePlayer: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    const fail=(code:number,message:string)=>JSON.stringify({success:false,code,message});
    if (!ctx.userId) return fail(401,"Cần đăng nhập lại.");
    let req:any;
    try {req=JSON.parse(payload||"{}");} catch (_e) {return fail(400,"Tên người chơi không hợp lệ.");}
    if (!req || typeof req.display_name!=="string" || req.display_name.length>200) return fail(400,"Tên người chơi không hợp lệ.");
    const name=req.display_name.trim();
    if(ctx.env && ctx.env.LOG_ECONOMY_ENABLED==='true') return economyRenamePlayer(ctx,nk,payload,name);
    const nameFailure=renameNameFailure(name);if(nameFailure!==null)return nameFailure;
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
        unlocked_arcs: ["arc_0", "arc_flame_frontier"],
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
    const cat = (nk as any).__c277Catalog as C277StaticCatalog | undefined;
    if (cat && cat.defaultHeroStates && cat.defaultHeroStates.length) {
        return cat.defaultHeroStates.map((def: any) => {
            const existing = byId[def.hero_id];
            if (!existing) {
                return {
                    hero_id: def.hero_id,
                    level: 1,
                    exp: 0,
                    next_level_exp: def.next_level_exp,
                    owned: def.owned,
                    current_attribute: Object.assign({}, def.current_attribute),
                };
            }
            const lvl = Math.max(1, Number(existing.level || 1));
            const expVal = Math.max(0, Number(existing.exp || 0));
            return {
                hero_id: def.hero_id,
                level: lvl,
                exp: expVal,
                next_level_exp: lvl === 1 ? def.next_level_exp : progressionNextHeroExp(nk, lvl),
                owned: existing.owned === true,
                current_attribute: lvl === 1 ? Object.assign({}, def.current_attribute) : progressionHeroAttributes(nk, def.hero_id, lvl),
            };
        });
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
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    const data = JSON.parse(payload || "{}") || {};
    const writes: nkruntime.StorageWriteRequest[] = [];

    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_heroes", key: "states", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_settings", key: "prefs", userId: ctx.userId }
    ]);
    let storedProfile: nkruntime.StorageObject | null = null;
    let storedHeroes: nkruntime.StorageObject | null = null;
    let storedInventory: nkruntime.StorageObject | null = null;
    let storedSettings: nkruntime.StorageObject | null = null;
    for (const object of stored) {
        if (object.collection === "player_profiles") storedProfile = object;
        if (object.collection === "player_heroes") storedHeroes = object;
        if (object.collection === "player_inventory") storedInventory = object;
        if (object.collection === "player_settings") storedSettings = object;
    }

    if (data.profile || !storedProfile) {
        let shouldWriteProfile = false;
        if (storedProfile) {
            const authoritative = storedProfile.value || {};
            const beforeProfileJson = JSON.stringify(authoritative);
            cultivationEnsureProfile(nk, authoritative, false);
            data.profile = data.profile && typeof data.profile === "object" ? data.profile : {};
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
            shouldWriteProfile = JSON.stringify(data.profile) !== beforeProfileJson;
        } else {
            // Account bootstrap is completely server-owned; client supplied
            // currency, unlocks, elements, hero stats and talent rolls are ignored.
            data.profile = defaultPlayerProfile(nk, "");
            ensurePlayerName(nk, ctx.userId, data.profile);
            cultivationEnsureProfile(nk, data.profile, false);
            shouldWriteProfile = true;
        }
        if (shouldWriteProfile) {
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
    }
    if (data.heroes || !storedHeroes) {
        const sanitizedStates = canonicalHeroStates(nk, storedHeroes ? storedHeroes.value : null);
        data.heroes = {
            heroes: sanitizedStates,
            _iap_reward_ids: storedHeroes && storedHeroes.value
                ? (storedHeroes.value._iap_reward_ids || []) : [],
        };
        if (!storedHeroes || JSON.stringify(data.heroes) !== JSON.stringify(storedHeroes.value || {})) {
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
    }
    if (!storedInventory) {
        // Generic profile save only bootstraps missing inventory; authoritative
        // reward and consumable RPCs own subsequent inventory writes.
        data.inventory = { items: [], _iap_reward_ids: [] };
        writes.push({
            collection: "player_inventory",
            key: "items",
            userId: ctx.userId,
            value: data.inventory,
            permissionRead: 1,
            permissionWrite: 0,
            version: "*"
        });
    }
    if (data.settings || !storedSettings) {
        const nextSettings = data.settings || defaultPlayerSettings();
        if (!storedSettings || JSON.stringify(nextSettings) !== JSON.stringify(storedSettings.value || {})) {
            writes.push({
                collection: "player_settings",
                key: "prefs",
                userId: ctx.userId,
                value: nextSettings,
                permissionRead: 1,
                permissionWrite: 0,
                version: storedSettings ? storedSettings.version : "*"
            });
        }
    }

    if (writes.length > 0) {
        try {
            nk.storageWrite(writes);
        } catch (error) {
            const text = String(error);
            if (text.includes("FEATURE_PROFILE_CONFLICT")
                || text.includes("Storage write rejected")
                || text.includes("CAS conflict")) {
                return JSON.stringify({ success: false, code: 409, message: "Profile changed; please retry" });
            }
            throw error;
        }
    }
    return JSON.stringify({ success: true });
};

function abandonDurableCampaign(ctx: nkruntime.Context, nk: nkruntime.Nakama, runId: string): any {
    economyMatchUuid(runId);
    const character = characterContext(nk);
    if ((!character && ctx.env?.MULTI_SERVER_ENABLED==='true') || (character && character.accountId!==ctx.userId))
        throw Error('ECONOMY_SCOPE_REQUIRED');
    const scope = character ? character.serverId+':g'+character.generation : 'legacy';
    const rows = nk.sqlQuery('SELECT log_economy.abandon_profile_session($1::uuid,$2,$3::uuid) AS result',
        [ctx.userId,scope,runId]);
    const result = rows.length===1 ? parseJsonb(rows[0].result) : null;
    if (result?.success!==true) throw Error('MATCH_NOT_FOUND');
    return result;
}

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
    const pointsToDurable = stage?.value?.run_id===runId && Boolean(stage.value.match_session_id);
    if (runId && (pointsToDurable || (ctx.env?.LOG_CAMPAIGN_DURABLE_ENABLED==='true' && stage?.value?.run_id!==runId))) {
        try {
            if (encounterId) throw Error('INVALID_MATCH_REQUEST');
            return JSON.stringify(abandonDurableCampaign(ctx,nk,runId));
        } catch (error) {
            if (String(error).includes('ITEM_RESULT_REJECTED'))
                return JSON.stringify({success:false,code:'ITEM_RESULT_REJECTED',message:'Reconcile items before exiting'});
            return economyMatchError(error);
        }
    }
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
    const prof=ctx.env?.C277_PROFILE_TIMINGS==='true';
    const t0=prof?Date.now():0;
    let request: any = {};
    try { request = JSON.parse(payload || "{}"); }
    catch (_) { return JSON.stringify({ success: false, message: "Invalid payload JSON" }); }
    if (!request || typeof request !== "object" || Array.isArray(request)) return JSON.stringify({success: false, message: "Invalid request"});
    const freshLogin = request.fresh_login === true;
    const reads = [
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_heroes", key: "states", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_settings", key: "prefs", userId: ctx.userId },
        { collection: "compliance_activation", key: "profile", userId: ctx.userId },
        { collection: "player_stage_runs", key: "active", userId: ctx.userId },
    ];
    if (freshLogin) {
        reads.push({ collection: "player_combat_items", key: "active", userId: ctx.userId });
    }
    let objects = nk.storageRead(reads);
    const tRead=prof?Date.now():0;
    let campaignRecoveryRunId = "";
    const initialRun = objects.find(o => o.collection === "player_stage_runs")?.value;
    if (freshLogin && initialRun?.match_session_id && initialRun.status === "active") {
        try {
            abandonDurableCampaign(ctx,nk,String(initialRun.run_id));
            objects = nk.storageRead(reads);
        } catch (error) {
            if (!String(error).includes('ITEM_RESULT_REJECTED')) return economyMatchError(error);
            // Financial reconciliation only; LoadingScreen closes the pouch and abandons.
            campaignRecoveryRunId = String(initialRun.run_id);
        }
    }

    const result: any = { profile: {}, heroes: {}, inventory: {}, settings: {}, compliance_profile: {} };
    let profileObject: nkruntime.StorageObject | null = null;
    let inventoryObject: nkruntime.StorageObject | null = null;
	let activeRunObject: nkruntime.StorageObject | null = null;
	let activePouchObject: nkruntime.StorageObject | null = null;
    for (const obj of objects) {
        switch (obj.collection) {
            case "player_profiles": result.profile = obj.value; profileObject = obj; break;
            case "player_heroes": result.heroes = obj.value; break;
            case "player_inventory": result.inventory = obj.value; inventoryObject = obj; break;
            case "player_settings": result.settings = obj.value; break;
            case "compliance_activation": result.compliance_profile = compliancePublicProfile(obj.value); break;
			case "player_stage_runs": activeRunObject = obj; break;
			case "player_combat_items": activePouchObject = obj; break;
        }
    }

    // Repair incomplete accounts and migrate legacy hero IDs during load. This
    // makes a failed first bootstrap recoverable on the next login.
    const previousProfile = JSON.stringify(result.profile);
    const repairWrites: nkruntime.StorageWriteRequest[] = [];
    const ledgerWrites: unknown[] = [];
    let importedScope = "";
    let dbNowEpoch = -1;
    if (ctx.env?.LOG_ECONOMY_ENABLED === "true" && ctx.userId) {
        const character = characterContext(nk);
        if ((!character && ctx.env?.MULTI_SERVER_ENABLED === "true") || (character && character.accountId !== ctx.userId))
            return economyProfileError(Error("ECONOMY_SCOPE_REQUIRED"));
        const scope = character ? character.serverId + ":g" + character.generation : "legacy";
        const scopeRows = nk.sqlQuery(
            "SELECT EXTRACT(EPOCH FROM NOW())::BIGINT AS now, EXISTS(SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id=$1::uuid AND scope=$2) AS imported",
            [ctx.userId, scope]
        );
        if (scopeRows.length > 0) {
            dbNowEpoch = Number(scopeRows[0].now || 0);
            if (scopeRows[0].imported === true || scopeRows[0].imported === "t" || scopeRows[0].imported === 1) {
                importedScope = scope;
            }
        }
    }
	// Combat is intentionally not resumable. A new authenticated session
	// abandons a still-live server run, so account-wide actions cannot remain
	// locked until its two-hour lease expires. Ordinary profile refreshes omit
	// fresh_login and never alter an active combat run.
    const durableRun = Boolean(activeRunObject?.value?.match_session_id);
    if (campaignRecoveryRunId) result.campaign_recovery_run_id = campaignRecoveryRunId;
    if (freshLogin && activePouchObject?.value && activePouchObject.value.closed !== true) {
        result.pouch_recovery_required = true;
        if (!campaignRecoveryRunId && typeof activePouchObject.value.run_id === "string") {
            result.pouch_recovery_run_id = activePouchObject.value.run_id;
        }
    }
	if (freshLogin && activeRunObject && !durableRun) {
		const activeRun: any = activeRunObject.value && typeof activeRunObject.value === "object" ? activeRunObject.value : {};
		if (String(activeRun.status || "") === "active") {
			activeRun.status = "abandoned";
			activeRun.abandoned_at_ms = Date.now();
			repairWrites.push({ collection: "player_stage_runs", key: "active", userId: ctx.userId,
				value: activeRun, permissionRead: 1, permissionWrite: 0, version: activeRunObject.version });
		}
	}
    if (!profileObject) result.profile = defaultPlayerProfile(nk, "");
    ensurePlayerName(nk, ctx.userId, result.profile);
    if (freshLogin && !(durableRun && activeRunObject?.value?.status === "active")
        && profileObject && result.profile.activity?.type === "combat") {
        delete result.profile.activity;
    }
    const tPreHeroes=prof?Date.now():0;
    const canonicalHeroes = canonicalHeroStates(nk, result.heroes);
    for (const hero of canonicalHeroes) {
        const next=Number(hero.level)>=progressionMaxHeroLevel(nk)?0:progressionNextHeroExp(nk,Number(hero.level||1));
        hero.exp=Math.min(Math.max(0,Number(hero.exp||0)),next);
        hero.next_level_exp=next;
    }
    const tPostHeroes=prof?Date.now():0;
    // Storage can reorder JSON object keys when it returns a saved hero.
    const heroesChanged = !result.heroes
        || economyCampaignJsonIdentity(result.heroes.heroes || []) !== economyCampaignJsonIdentity(canonicalHeroes);
    if (heroesChanged) {
        const previousOwned = (Array.isArray(result.heroes?.heroes) ? result.heroes.heroes : [])
            .filter((hero: any) => hero?.owned === true).map((hero: any) => hero.hero_id).sort();
        const nextOwned = canonicalHeroes.filter(hero => hero.owned).map(hero => hero.hero_id).sort();
        result.heroes = { heroes: canonicalHeroes, _iap_reward_ids: result.heroes && result.heroes._iap_reward_ids ? result.heroes._iap_reward_ids : [] };
        const previousHero = objects.find((obj: any) => obj.collection === "player_heroes");
        if (importedScope && JSON.stringify(previousOwned) !== JSON.stringify(nextOwned)) {
            if (!previousHero) return economyProfileError(Error("PROFILE_VERSION_CONFLICT"));
            ledgerWrites.push({collection:"player_heroes",expected_version:previousHero.version,value:result.heroes});
        } else {
            repairWrites.push({ collection: "player_heroes", key: "states", userId: ctx.userId,
                value: result.heroes, permissionRead: 1, permissionWrite: 0, version: previousHero ? previousHero.version : "*" });
        }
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
        const previousSettings = objects.find(obj=>obj.collection==="player_settings");
        repairWrites.push({ collection: "player_settings", key: "prefs", userId: ctx.userId,
            value: result.settings, permissionRead: 1, permissionWrite: 0, version: previousSettings?.version || "*" });
    }
    progressionReconcileArcModes(nk, result.profile);
    if (typeof sweepReconcileStageGrades === "function") sweepReconcileStageGrades(result.profile);

    if (result.profile && typeof result.profile === "object" && Object.keys(result.profile).length > 0) {
        cultivationEnsureProfile(nk, result.profile, freshLogin && !!profileObject);
        cultivationEnsurePreview(nk, result.profile);
        // Stamina regeneration uses server UTC and the currently published
        // interval/amount; device time is never trusted.
        let realNow = dbNowEpoch;
        if (realNow < 0) {
            const nowRows = nk.sqlQuery("SELECT EXTRACT(EPOCH FROM NOW())::BIGINT AS now", []);
            realNow = Number(nowRows.length > 0 ? nowRows[0].now : 0);
        }
        // Never advance beyond an unsettled historical sweep debit. The bounded
        // worker reconstructs regeneration between rounds after a restart.
        const now = Math.floor(sweepStaminaTime(result.profile,realNow*1000)/1000);
        const staminaRules=staminaConfig(nk);
        const interval=staminaRules.stamina_regen_interval_sec, amount=staminaRules.stamina_regen_amount;
        const hasLastStaminaUpdate = Number(result.profile.last_stamina_update || 0) > 0;
        const last = hasLastStaminaUpdate
            ? Math.max(0, Number(result.profile.last_stamina_update))
            : now;
        const storedStamina = result.profile.stamina;
        const currentStamina = staminaClamp(nk, storedStamina);
        result.profile.stamina = currentStamina;
        const staminaMaxValue = staminaMax(nk);
        const ticks = currentStamina < staminaMaxValue && now > last ? Math.floor((now - last) / interval) : 0;
        if (ticks > 0 && amount > 0) {
            result.profile.stamina = Math.min(staminaMaxValue, currentStamina + ticks * amount);
            result.profile.last_stamina_update = result.profile.stamina >= staminaMaxValue ? now : last + ticks * interval;
        } else if (!hasLastStaminaUpdate) {
            result.profile.last_stamina_update = now;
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
        const isAdmin = isConfigAdmin(ctx);
        result.is_admin = isAdmin;
        const uArcs = result.profile.unlocked_arcs || [];
        if (Array.isArray(uArcs) && uArcs.includes("arc_2")) {
            uArcs.splice(uArcs.indexOf("arc_2"), 1);
            if (!uArcs.includes("arc_flame_frontier")) {
                uArcs.push("arc_flame_frontier");
            }
            result.profile.unlocked_arcs = uArcs;
        }
        if (isAdmin && Array.isArray(uArcs) && !uArcs.includes("arc_0")) {
            uArcs.unshift("arc_0");
            result.profile.unlocked_arcs = uArcs;
        }
        const uStages = result.profile.unlocked_stages || [];
        if (isAdmin && Array.isArray(uStages) && !uStages.some((s: any) => s && s.stage_id === "stage_0_1")) {
            uStages.unshift({
                stage_id: "stage_0_1",
                unlocked_levels: ["normal", "epic", "legend"]
            });
            result.profile.unlocked_stages = uStages;
        }
        if (importedScope && (ledgerWrites.length || result.profile.stamina !== storedStamina)) {
            if (!profileObject) return economyProfileError(Error("PROFILE_VERSION_CONFLICT"));
            const ledgerBoundCollections: Record<string, boolean> = {
                player_heroes: true, player_inventory: true, player_trial_tower: true,
                player_mail: true, player_mail_deliveries: true,
            };
            const ledgerRepairs = repairWrites.filter(write => ledgerBoundCollections[write.collection] === true);
            const storageRepairs = repairWrites.filter(write => ledgerBoundCollections[write.collection] !== true);
            const extras = ledgerWrites.concat(ledgerRepairs.map(write=>({
                collection: write.collection, key: write.key,
                expected_version: write.version, value: write.value,
            })));
            try {
                const request: EconomyProfileCommand = {
                    scope: importedScope, requestId: nk.uuidv4(), source: "profile_load",
                    command: {profile_version: profileObject.version}, prior: null
                };
                economyProfileCommit(ctx,nk,request,profileObject.version,result.profile,{success:true},extras);
                if (storageRepairs.length) nk.storageWrite(storageRepairs);
            } catch (error) {
                return economyProfileError(error);
            }
            repairWrites.length = 0;
            (result as any).__syncLeaderboard = true;
        } else {
            const profileChanged = previousProfile !== JSON.stringify(result.profile)
                && economyCampaignJsonIdentity(JSON.parse(previousProfile)) !== economyCampaignJsonIdentity(result.profile);
            if (!profileObject || profileChanged
                || (typeof featureNeedsReconcile === "function" && featureNeedsReconcile(nk, ctx.userId, result.profile))) {
                repairWrites.push({ collection: "player_profiles", key: "main", userId: ctx.userId,
                    value: result.profile, permissionRead: 1, permissionWrite: 0, version: profileObject?.version || "*" });
            }
        }
    }
    const hasRepairWrites = repairWrites.length > 0;
    if (hasRepairWrites) nk.storageWrite(repairWrites);
    const shouldSyncLeaderboard = freshLogin || !profileObject || hasRepairWrites || Boolean((result as any).__syncLeaderboard);
    delete (result as any).__syncLeaderboard;

    const tPreMon=prof?Date.now():0;
    result.monetization = buildMonetizationResponse(nk, ctx.userId, monetizationMode(ctx));
    const tPostMon=prof?Date.now():0;

    if (shouldSyncLeaderboard && result.profile && typeof writePlayerLeaderboardRecords === "function") {
        try { writePlayerLeaderboardRecords(nk,ctx.userId,result.profile,result.profile.display_name); }
        catch (e) { logger.warn("Weekly/profile leaderboard sync deferred"); }
    }
    const tPostLb=prof?Date.now():0;
    const vip = result.monetization.vip;
    if (vip && vip.configured) {
        result.profile.vip = vip.level;
        result.profile.vip_exp = vip.exp;
        result.profile.vip_progress = vip;
    }
    if (request.compact_profile === true && result.profile && typeof result.profile === "object" && typeof encodeStageProgressV2 === "function") {
        const wireProfile = Object.assign({}, result.profile);
        wireProfile.stage_progress_v2 = encodeStageProgressV2(result.profile);
        delete wireProfile.completed_stage_levels;
        delete wireProfile.unlocked_stages;
        delete wireProfile.stage_grades;
        result.profile = wireProfile;
    }
    result.pending_processes = playerPendingActions(nk,ctx.userId,result.profile);
    if (request.compact_inventory === true && result.inventory && Array.isArray(result.inventory.items) && typeof compactInventoryV2 === "function") {
        result.inventory_v2 = compactInventoryV2(result.inventory.items);
        result.inventory = { version: 2 };
    }
    if(prof)logger.info('C277_PROF load_player_profile total=%d read=%d heroes=%d mon=%d postMon=%d lb=%d',
      tPostLb-t0, tRead-t0, tPostHeroes-tPreHeroes, tPostMon-tPreMon, tPostLb-tPostMon, tPostLb-t0);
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
    return JSON.stringify({success:false,reason:"OTP_REQUIRED",message:"Vui lòng cập nhật hồ sơ qua xác thực số điện thoại."});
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
        { collection: "compliance_activation", key: "profile", userId: ctx.userId }
    ]);
    if (objects.length > 0 && objects[0].value) {
        return JSON.stringify({
            success: true,
            profile: compliancePublicProfile(objects[0].value)
        });
    }
    return JSON.stringify({
        success: true,
        profile: {}
    });
};
