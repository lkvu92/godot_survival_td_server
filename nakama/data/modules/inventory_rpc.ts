/** Atomic, replayable item activation. Combat remains simulated by the client,
 * matching talisman_cast; inventory, allowed effects and run limits are server owned. */
const useConsumable: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    const fail = (message: string) => JSON.stringify({success:false,message});
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return fail("Invalid JSON"); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return fail("Invalid request");
    const itemId = String(req.item_id || ""), requestId = String(req.request_id || ""), runId = String(req.run_id || "");
    const quantity = req.quantity === undefined ? 1 : req.quantity;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) return fail("Invalid request");
    const fingerprint = JSON.stringify(["use_consumable", itemId, quantity, runId, req.confirm_replace === true]);
    let operation:EconomyProfileCommand|null=null;
    if (ctx.env && ctx.env.LOG_ECONOMY_ENABLED==='true') {
        try {
            operation=economyProfileBegin(ctx,nk,'use_consumable',payload,
                {item_id:itemId,quantity,run_id:runId,confirm_replace:req.confirm_replace===true,
                    paused:req.paused,alive:req.alive});
            if(operation&&operation.prior!==null)return operation.prior;
        } catch(error){return economyProfileError(error);}
    }
    const stored = nk.storageRead([
        {collection:"player_profiles",key:"main",userId:ctx.userId},
        {collection:"player_inventory",key:"items",userId:ctx.userId},
        {collection:"player_item_requests",key:requestId,userId:ctx.userId},
        {collection:"player_stage_runs",key:"active",userId:ctx.userId}
    ]);
    const profileObject = stored.find(row => row.collection === "player_profiles");
    const inventoryObject = stored.find(row => row.collection === "player_inventory");
    const previous = stored.find(row => row.collection === "player_item_requests");
    const runObject = stored.find(row => row.collection === "player_stage_runs");
    if (!profileObject || !inventoryObject) return fail("Profile is incomplete");
    const profile = talismanJsonObject(profileObject.value), inventory = talismanJsonObject(inventoryObject.value);
    const items = Array.isArray(inventory.items) ? inventory.items : [];
    const balancesBefore:any={gold:Number((profile.resources||{}).gold||0),gems:Number((profile.resources||{}).gems||0),stamina:Number(profile.stamina||0),exp:Number(profile.exp||0),level:Number(profile.level||1)};
    if (previous) {
        if (previous.value.fingerprint !== fingerprint) return fail("Request ID conflict");
        return JSON.stringify({success:true,duplicate:true,inventory:items,profile,effect:previous.value.effect,receipt_id:requestId});
    }
    const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id=$1", [itemId]);
    if (!rows.length) return fail("Unknown item");
    const attrs = talismanJsonObject(rows[0].attributes), effect = talismanJsonObject(attrs.effect);
    const kind = String(effect.kind || ""), value = Number(effect.value);
    const isGameplayBoost = kind === "gameplay_boost";
    const boostMultiplier = Number(effect.multiplier), boostDuration = Number(effect.duration);
    if (attrs.enabled === false || attrs.use_action !== "use_consumable"
        || (isGameplayBoost
            ? (!['exp','gold'].includes(String(effect.resource || '')) || !Number.isFinite(boostMultiplier) || boostMultiplier <= 1 || !Number.isSafeInteger(boostDuration) || ![3600, 86400].includes(boostDuration))
            : (!Number.isFinite(value) || value <= 0))) return fail("Item effect is unavailable");
    if (talismanItemQuantity(items, itemId) < quantity) return fail("Not enough items");
    const stageRun = runObject ? talismanJsonObject(runObject.value) : {};
    const tribulation = (profile.breakthrough || {}).in_tribulation === true;
    const run = tribulation ? profile.breakthrough : stageRun;
    const now = Date.now(), combat = effect.context === "combat";
    if (combat) {
        const reserved=nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}]);
        if (reserved.length && reserved[0].value.run_id===runId) return fail("Use the reserved combat item pouch");
        if (!runId || quantity !== 1) return fail("Invalid combat request");
        if (tribulation) {
            const started = Number(run.started_at);
            if (runId !== run.encounter_id || !Number.isFinite(started) || started <= 0 || now < started || now >= started + 3600000) return fail("No active tribulation encounter");
        } else if (run.run_id !== runId || run.status !== "active" || now >= Number(run.expires_at_ms || 0)) return fail("No active stage run");
        if (req.paused !== false || (kind !== "revive" && req.alive !== true)) return fail("Cannot use while paused or dead");
        const cooldowns = talismanJsonObject(run.item_cooldowns);
        if (now < Number(cooldowns[itemId] || 0)) return fail("Item is on cooldown");
        if (kind === "revive" && (req.alive !== false || Number(run.item_revives || 0) >= 1)) return fail("Revive unavailable");
        if (["attack","defense","cooldown","resistance","critical","attack_speed","heal","shield","slow","revive"].indexOf(kind) < 0) return fail("Unsupported combat effect");
        if (!Number.isFinite(Number(effect.duration || 0)) || !Number.isFinite(Number(effect.cooldown)) || Number(effect.cooldown) < 0) return fail("Invalid combat config");
        cooldowns[itemId] = now + Number(effect.cooldown) * 1000;
        run.item_cooldowns = cooldowns;
        if (kind === "revive") run.item_revives = Number(run.item_revives || 0) + 1;
    } else {
        if (runId || (run.status === "active" && now < Number(run.expires_at_ms || 0)) || (profile.breakthrough || {}).in_tribulation) return fail("Use this item outside combat");
        if (kind === "gameplay_boost") {
            const resource = String(effect.resource);
            const boosts = talismanJsonObject(profile.gameplay_boosts);
            const current = talismanJsonObject(boosts[resource]);
            const currentExpiry = Number(current.expires_at_ms || 0);
            const activeMultiplier = currentExpiry > now ? Number(current.multiplier || 1) : 1;
            if (activeMultiplier > boostMultiplier) return fail("A stronger %s boost is already active".replace("%s", resource === "exp" ? "EXP" : "Gold"));
            if (activeMultiplier > 1 && boostMultiplier > activeMultiplier && req.confirm_replace !== true) {
                return JSON.stringify({success:false, requires_confirmation:true, code:"BOOST_REPLACEMENT_CONFIRMATION_REQUIRED",
                    message:"A lower boost is active", active_boost:{resource,multiplier:activeMultiplier,expires_at_ms:currentExpiry},
                    replacement_boost:{resource,multiplier:boostMultiplier,duration:boostDuration}});
            }
            const durationMs = boostDuration * 1000 * quantity;
            const expiresAt = activeMultiplier === boostMultiplier ? currentExpiry + durationMs : now + durationMs;
            boosts[resource] = {multiplier:boostMultiplier, expires_at_ms:expiresAt};
            profile.gameplay_boosts = boosts;
        } else if (kind === "gold") {
            const resources = talismanJsonObject(profile.resources);
            const total = Number(resources.gold || 0) + value * quantity;
            if (!Number.isSafeInteger(total)) return fail("Resource overflow");
            resources.gold = total; profile.resources = resources;
        } else if (kind === "exp") {
            const threshold = progressionNextUserExp(nk, Number(profile.level || 1));
            if (Number(profile.level || 1) >= progressionMaxUserLevel(nk) || (isBreakthroughMilestone(nk, Number(profile.level || 1)) && Number(profile.exp || 0) >= threshold)) return fail("Level or breakthrough cap reached");
            if (quantity > 1) {
                const preview = JSON.parse(JSON.stringify(profile));
                progressionApplyUser(nk, preview, progressionServerExp(nk,value * (quantity - 1)));
                if (preview.level >= progressionMaxUserLevel(nk) || (isBreakthroughMilestone(nk, preview.level) && preview.exp >= progressionNextUserExp(nk, preview.level))) return fail("Reduce quantity to avoid wasting items at the breakthrough cap");
            }
            progressionApplyUser(nk, profile, progressionServerExp(nk,value * quantity));
            cultivationEnsurePreview(nk, profile);
            progressionReconcileLevelUnlocks(nk, profile);
        } else if (kind === "stamina") {
            const before = staminaClamp(nk, profile.stamina), storageMax = staminaStorageMax(nk);
            if (before >= storageMax || (quantity > 1 && before + (quantity - 1) * value >= storageMax)) return fail("Stamina storage full or quantity exceeds capacity");
            profile.stamina = Math.min(storageMax, before + value * quantity);
            if (profile.stamina >= staminaMax(nk)) profile.last_stamina_update = Math.floor(sweepStaminaTime(profile,now) / 1000);
        } else if (kind === "affinity") {
            if (CULTIVATION_ELEMENTS.indexOf(String(effect.element)) < 0) return fail("Unsupported element");
            cultivationEnsureSources(profile);
            const element = String(effect.element), before = Number(profile.element_affinities[element] || 0);
            const cap = Number(effect.cap);
            if (!Number.isFinite(cap) || before >= cap || (quantity > 1 && before + (quantity - 1) * value >= cap)) return fail("Affinity cap reached");
            profile.element_sources.fruit[element] = cultivationRound1(Number(profile.element_sources.fruit[element] || 0) + Math.min(value * quantity, cap - before));
            cultivationRebuildSources(profile);
        } else return fail("Unsupported item effect");
    }
    if (!talismanRemoveItems(items, itemId, quantity)) return fail("Inventory changed");
    inventory.items = items;
    const assetChanges:any[]=[{type:'item',id:itemId,delta:-quantity,balance_after:talismanItemQuantity(items,itemId)}];
    const balancesAfter:any={gold:Number((profile.resources||{}).gold||0),gems:Number((profile.resources||{}).gems||0),stamina:Number(profile.stamina||0),exp:Number(profile.exp||0),level:Number(profile.level||1)};
    Object.keys(balancesBefore).forEach(id=>{if(balancesBefore[id]!==balancesAfter[id])assetChanges.push({type:id==='level'?'progression':'resource',id,delta:balancesAfter[id]-balancesBefore[id],balance_after:balancesAfter[id]});});
    const writes: nkruntime.StorageWriteRequest[] = [
        {collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,version:profileObject.version,permissionRead:1,permissionWrite:0},
        {collection:"player_inventory",key:"items",userId:ctx.userId,value:inventory,version:inventoryObject.version,permissionRead:1,permissionWrite:0},
        {collection:"player_item_requests",key:requestId,userId:ctx.userId,value:{fingerprint,effect,created_at:now,asset_changes:assetChanges},version:"*",permissionRead:0,permissionWrite:0}
    ];
    if (combat && !tribulation) writes.push({collection:"player_stage_runs",key:"active",userId:ctx.userId,value:run,version:runObject.version,permissionRead:1,permissionWrite:0});
    const response={success:true,inventory:items,profile,effect,receipt_id:requestId};
    let committed:string|null=null;
    try {
        if(operation)committed=economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response,
            [{collection:'player_inventory',expected_version:inventoryObject.version,value:inventory}].concat(
                combat&&!tribulation?[{collection:'player_stage_runs',expected_version:runObject.version,value:run}]:[]));
        else nk.storageWrite(writes);
    } catch(error) { return operation?economyProfileError(error):fail("Data changed; retry the same request"); }
    if (!combat && balancesAfter.level !== balancesBefore.level && typeof writePlayerLeaderboardRecords === "function") {
        try { writePlayerLeaderboardRecords(nk, ctx.userId, profile, profile.display_name); } catch (_) { /* Next profile refresh reconciles ranking. */ }
    }
    return committed||JSON.stringify(response);
};

// A distinct endpoint prevents legacy Gold-only runtimes from handling new
// clients' Gem requests. No implicit currency default is permitted here.
const storePurchase: nkruntime.RpcFunction = (ctx, logger, nk, payload): string => {
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({success:false,message:"Invalid JSON"}); }
    if (!req || typeof req !== "object" || req.purchase_protocol !== 2 || !["gold", "gems"].includes(req.currency)
        || typeof req.item_id !== "string" || !req.item_id || typeof req.request_id !== "string") {
        return JSON.stringify({success:false,purchase_protocol:2,message:"Invalid store currency or purchase protocol"});
    }
    const response = JSON.parse(talismanAction(ctx, logger, nk, JSON.stringify(Object.assign({}, req, {action:"buy_material"}))));
    const quantity = req.quantity === undefined ? 1 : req.quantity;
    return JSON.stringify(Object.assign(response, {purchase_protocol:2,item_id:req.item_id,currency:req.currency,quantity}));
};

const updateInventory: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    const fail = (message: string) => JSON.stringify({success:false,message});
    let req: any;
    try { req = JSON.parse(payload || '{}'); } catch (_) { return fail('Invalid JSON'); }
    if (!ctx.userId || !req || typeof req !== 'object' || Array.isArray(req)) return fail('Invalid request');
    if (req.action === 'add') return fail('Client item grants are forbidden');
    const itemId = req.item_id, quantity = req.quantity, requestId = req.request_id;
    if (req.action !== 'remove' || typeof itemId !== 'string' || !itemId ||
        !Number.isSafeInteger(quantity) || quantity <= 0 ||
        (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId))))
        return fail('Invalid inventory removal');
    if (itemId === SWEEP_TICKET) return JSON.stringify({success:false,code:'SWEEP_TICKET_MANAGED'});

    const command = {item_id:itemId,quantity};
    const fingerprint = JSON.stringify(['inventory_remove',itemId,quantity]);
    const receipt = {collection:'player_item_requests',key:'inventory_remove:'+requestId,userId:ctx.userId};
    const inventory = {collection:'player_inventory',key:'items',userId:ctx.userId};
    const profile = {collection:'player_profiles',key:'main',userId:ctx.userId};
    const reads = requestId ? [inventory,profile,receipt] : [inventory,profile];
    const legacyReplay = (rows: nkruntime.StorageObject[]): string|null => {
        const prior = requestId && rows.find(row => row.collection === receipt.collection);
        if (!prior) return null;
        if (prior.value.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
        return JSON.stringify(prior.value.response);
    };

    let operation: EconomyProfileCommand|null = null;
    const begin = () => economyProfileBegin(ctx,nk,'inventory_remove',payload,command);
    try {
        operation = begin();
        if (operation?.prior) return operation.prior;
        const rows = nk.storageRead(reads);
        const prior = legacyReplay(rows);
        if (prior) return prior;
        const current = rows.find(row => row.collection === inventory.collection);
        const currentProfile = rows.find(row => row.collection === profile.collection);
        const items = current?.value?.items;
        if (!Array.isArray(items) || items.reduce((total, entry) =>
            total + (entry.item_id === itemId ? entry.quantity : 0), 0) < quantity) {
            return begin()?.prior || fail('Not enough items');
        }
        const itemRows = nk.sqlQuery('SELECT attributes FROM game_items WHERE id=$1',[itemId]);
        if (!itemRows.length) return fail('Unknown item');
        const itemAttrs = talismanJsonObject(itemRows[0].attributes);
        if (itemAttrs.can_sell !== true) return fail('Item cannot be deleted');

        let remaining = quantity;
        for (let i = items.length - 1; i >= 0 && remaining > 0; i--) {
            if (items[i].item_id !== itemId) continue;
            const taken = Math.min(items[i].quantity, remaining);
            remaining -= taken;
            items[i].quantity -= taken;
            if (items[i].quantity === 0) items.splice(i, 1);
        }
        const response = {success:true,inventory:items};
        if (operation) {
            if (!currentProfile) throw Error('ECONOMY_SCOPE_NOT_IMPORTED');
            return economyProfileCommit(ctx,nk,operation,currentProfile.version,currentProfile.value,response,
                [{collection:inventory.collection,expected_version:current!.version,value:current!.value}]);
        }
        const writes: nkruntime.StorageWriteRequest[] = [{
            ...inventory,value:current!.value,version:current!.version,permissionRead:1,permissionWrite:0
        }];
        if (requestId) writes.push({
            ...receipt,value:{fingerprint,response},version:'*',permissionRead:0,permissionWrite:0
        });
        nk.storageWrite(writes);
        return JSON.stringify(response);
    } catch (error) {
        try {
            const prior = begin()?.prior || (requestId ? legacyReplay(nk.storageRead([receipt])) : null);
            if (prior) return prior;
        } catch (retryError) { return economyProfileError(retryError); }
        return economyProfileError(error);
    }
};

function talismanJsonObject(value: any): any {
	const decoded = parseJsonb(value);
	if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) return decoded;
	if (typeof decoded === "string") {
		try {
			const parsed = JSON.parse(decoded);
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        } catch (_e) { return {}; }
    }
    return {};
}

function talismanItemQuantity(items: any[], itemId: string): number {
    return items.filter((entry: any) => entry && String(entry.item_id || "") === itemId)
        .reduce((sum: number, entry: any) => sum + Math.max(0, Number(entry.quantity || 0)), 0);
}

function talismanRemoveItems(items: any[], itemId: string, quantity: number): boolean {
    if (!itemId || quantity <= 0 || talismanItemQuantity(items, itemId) < quantity) return false;
    let remaining = quantity;
    for (let i = items.length - 1; i >= 0 && remaining > 0; i--) {
        const entry = items[i];
        if (!entry || String(entry.item_id || "") !== itemId) continue;
        const current = Math.max(0, Number(entry.quantity || 0));
        const taken = Math.min(current, remaining);
        remaining -= taken;
        entry.quantity = current - taken;
        if (entry.quantity <= 0) items.splice(i, 1);
    }
    return remaining === 0;
}

const TALISMAN_ENHANCE_CHARM_ID = "talisman_enhance_charm";

function talismanCharmMultiplier(nk: nkruntime.Nakama): number {
    const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1", [TALISMAN_ENHANCE_CHARM_ID]);
    if (rows.length === 0) return 1.0;
    const attrs = talismanJsonObject(rows[0].attributes);
    if (String(attrs.upgrade_context || "") !== "talisman") return 1.0;
    return Math.max(1.0, Number(attrs.success_rate_multiplier || 1.0));
}

function talismanCraftRecipe(nk:nkruntime.Nakama, talismanId:number, attrs:any) {
    const quality = String(attrs.quality || (talismanId <= 15 ? "low" : (talismanId <= 25 ? "mid" : "high")));
    const qualityCfg = talismanJsonObject(talismanJsonObject(talismanConfig(nk).qualities)[quality]);
    const fragmentQuantity = qualityCfg.craft_fragments;
    if (!Number.isSafeInteger(fragmentQuantity) || fragmentQuantity < 1) return null;
    return {qualityCfg,fragmentId:"talisman_fragment_"+talismanId,fragmentQuantity};
}

// Plan before writing so a mixed mail or random reward has one atomic receipt.
function talismanRewardPlan(nk:nkruntime.Nakama, items:any[], rewards:any[]):any[] | null {
    const owned = new Set(items.map(row=>row && row.item_id));
    const result:any[] = [];
    for (const reward of rewards) {
        if (reward.type !== "item" || !/^talisman_[1-9][0-9]*$/.test(reward.id)) {
            result.push(reward);
            continue;
        }
        let copies = reward.amount;
        if (!Number.isSafeInteger(copies) || copies < 1) return null;
        if (!owned.has(reward.id)) {
            owned.add(reward.id);
            result.push({type:"item",id:reward.id,amount:1});
            copies--;
        }
        if (!copies) continue;
        const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1 AND category = 'talisman'",[reward.id]);
        if (rows.length !== 1) return null;
        const recipe = talismanCraftRecipe(nk,Number(reward.id.slice(9)),talismanJsonObject(rows[0].attributes));
        if (!recipe) return null;
        const amount = copies * recipe.fragmentQuantity;
        if (!Number.isSafeInteger(amount) || amount > 999999999) return null;
        result.push({type:"item",id:recipe.fragmentId,amount});
    }
    return result;
}

function talismanGrantError(items:any[], itemId:string, quantity:number):string {
    if (!/^talisman_[1-9][0-9]*$/.test(itemId)) return "";
    if (quantity !== 1) return "TALISMAN_QUANTITY_INVALID";
    return items.some(entry => entry && entry.item_id === itemId) ? "TALISMAN_ALREADY_OWNED" : "";
}

function serverGrantInventoryItem(nk: nkruntime.Nakama, items: any[], itemId: string, quantity: number): boolean {
    if (talismanGrantError(items,itemId,quantity)) return false;
    if (!itemId || quantity <= 0) return false;
    const rows = nk.sqlQuery("SELECT stackable, max_stack FROM game_items WHERE id = $1", [itemId]);
    const isFragment = /^talisman_fragment_([1-9]|[12][0-9]|30)$/.test(itemId);
    if (rows.length === 0 && !isFragment) return false;
    const stackable = isFragment || rows[0].stackable !== false;
    const maxStack = isFragment ? 999999 : Math.max(1, Math.floor(Number(rows[0].max_stack || 999)));
    if (!stackable) {
        for (let i = 0; i < quantity; i++) items.push({ item_id: itemId, quantity: 1, acquired_at: new Date().toISOString() });
        return true;
    }
    let remaining = quantity;
    for (const entry of items) {
        if (remaining <= 0) break;
        if (!entry || String(entry.item_id || "") !== itemId) continue;
        const current = Math.max(0, Math.floor(Number(entry.quantity || 0)));
        const added = Math.min(Math.max(0, maxStack - current), remaining);
        entry.quantity = current + added;
        remaining -= added;
    }
    while (remaining > 0) {
        const added = Math.min(maxStack, remaining);
        items.push({ item_id: itemId, quantity: added, acquired_at: new Date().toISOString() });
        remaining -= added;
    }
    return true;
}

function talismanConfig(nk: nkruntime.Nakama): any {
    const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
    if (rows.length === 0) return {};
    return talismanJsonObject(talismanJsonObject(rows[0].value).talisman_system);
}

/** Maps equipment enhancement level (1..30) to active skill tier (1..5), unlocking +1 tier every 5 levels. */
function talismanSkillTier(level: number): number {
    return Math.max(1, Math.min(5, 1 + Math.floor((Math.max(1, Math.floor(level || 1)) - 1) / 5)));
}

/** Mirrors combat_power.ts so every talisman-action response can expose the
 * server-authoritative durability projection for UI previews. */
function talismanDurabilityFactor(config: any, durability: number): number {
    const tiers: any[] = Array.isArray(config.durability_tiers) ? config.durability_tiers : [];
    const value = Math.max(0, Math.min(100, Number(durability || 0)));
    for (const tier of tiers) if (tier && value <= Number(tier.max)) return Number(tier.factor || 0);
    return 1;
}

function talismanEffectiveStats(stats: any, factor: number): any {
    const result: any = {};
    const source = talismanJsonObject(stats);
    for (const key of Object.keys(source)) {
        const value = Number(source[key]);
        if (Number.isFinite(value)) result[key] = value * factor;
    }
    return result;
}

function talismanUpgradeSuccessRate(upgrade: any, currentLevel: number): number {
    const configured = Array.isArray(upgrade.success_rates_by_current_level)
        ? upgrade.success_rates_by_current_level : [];
    if (currentLevel >= 0 && currentLevel < configured.length) {
        return Math.max(0, Math.min(100, Math.floor(Number(configured[currentLevel] || 0))));
    }
    // Compatibility fallback for remote config snapshots predating C113 v1.1.0.
    if (currentLevel < 5) return 100;
    if (currentLevel < 10) return 80 - (currentLevel - 5) * 5;
    if (currentLevel < 15) return 50 - (currentLevel - 10) * 2;
    if (currentLevel < 20) return 40 - (currentLevel - 15) * 2;
    if (currentLevel < 25) return 25 - (currentLevel - 20) * 2;
    return Math.max(0, 15 - (currentLevel - 25) * 3);
}

function talismanUpgradeQuote(nk: nkruntime.Nakama, level: number, items: any[], resources: any, talismanId: number = 0): any {
    const currentLevel = Math.max(1, Math.floor(Number(level || 1)));

    // C280: Prefer database-driven talisman levels when configured.
    if (talismanId > 0 && typeof talismanDbGet === "function") {
        try {
            const tm = talismanDbGet(nk, talismanId);
            if (tm && Array.isArray(tm.levels) && tm.levels.length > 0) {
                const maxLevel = tm.max_level || 30;
                if (currentLevel >= maxLevel) return { maxed: true, current_level: currentLevel, target_level: maxLevel };
                const targetLevel = currentLevel + 1;
                const targetRow = tm.levels.find(l => l.level === targetLevel);
                if (targetRow) {
                    const goldCost = Math.max(0, Math.floor(Number(targetRow.gold_cost || 0)));
                    const successRate = Math.max(0, Math.min(100, Math.round(Number(targetRow.success_rate_bps || 0) / 100)));
                    const materials = (targetRow.materials || []).map((m: any) => ({
                        item_id: String(m.item_id),
                        quantity: Number(m.quantity || 1),
                        owned: talismanItemQuantity(items, String(m.item_id))
                    }));

                    // Find primary material and fragment material for legacy client compatibility
                    const primaryMat = materials.find((m: any) => m.item_id.startsWith("talisman_heavenly_crystal")) || materials[0] || { item_id: "", quantity: 0, owned: 0 };
                    const fragmentMat = materials.find((m: any) => m.item_id.startsWith("talisman_fragment_")) || { item_id: `talisman_fragment_${talismanId}`, quantity: 0, owned: 0 };

                    return {
                        maxed: false,
                        current_level: currentLevel,
                        target_level: targetLevel,
                        material_id: primaryMat.item_id,
                        material_quantity: primaryMat.quantity,
                        material_owned: primaryMat.owned,
                        gold_cost: goldCost,
                        gold_owned: Math.max(0, Number(resources.gold || 0)),
                        success_rate: successRate,
                        fragment_id: fragmentMat.item_id,
                        fragment_quantity: fragmentMat.quantity,
                        fragment_owned: fragmentMat.owned,
                        materials,
                        attributes: targetRow.attributes || []
                    };
                }
            }
        } catch (_err) {
            // Fallback to legacy config if DB lookup fails
        }
    }

    const upgrade = talismanJsonObject(talismanConfig(nk).upgrade);
    const maxLevel = Math.max(1, Math.floor(Number(upgrade.max_level || 30)));
    if (currentLevel >= maxLevel) return { maxed: true, current_level: currentLevel, target_level: maxLevel };
    const targetLevel = currentLevel + 1;
    const tiers: any[] = Array.isArray(upgrade.tiers) ? upgrade.tiers : [];
    const tier = tiers.find((entry: any) => entry && targetLevel >= Number(entry.current_level_min || 0)
        && targetLevel <= Number(entry.current_level_max || 0));
    if (!tier) return { error: "Missing talisman upgrade tier", current_level: currentLevel, target_level: targetLevel };
    const quantityPerLevel = Math.floor(Number(upgrade.material_quantity_per_level || 0));
    if (!isFinite(quantityPerLevel) || quantityPerLevel <= 0) return { error: "Missing Heavenly Crystal cost config; reseed progression", success: false };
    const materialQuantity = currentLevel * quantityPerLevel;
    const gold = talismanJsonObject(upgrade.gold);
    let goldCost = Number(gold.low_base || 10000) + currentLevel * Number(gold.low_growth || 4000);
    if (targetLevel >= 21) goldCost = Number(gold.high_base || 200000) + (currentLevel - 20) * Number(gold.high_growth || 20000);
    else if (targetLevel >= 11) goldCost = Number(gold.medium_base || 50000) + (currentLevel - 10) * Number(gold.medium_growth || 10000);
    const materialId = String(tier.material_id || "");
    const milestones = talismanJsonObject(upgrade.fragment_milestones);
    const fallbackMilestone = [10, 20, 30].indexOf(targetLevel) >= 0 ? targetLevel : 0;
    const fragmentQuantity = Math.max(0, Math.floor(Number(milestones[String(targetLevel)] || fallbackMilestone)));
    const fragmentId = talismanId > 0 ? `talisman_fragment_${talismanId}` : "";
    const successRate = talismanUpgradeSuccessRate(upgrade, currentLevel);
    return {
        maxed: false, current_level: currentLevel, target_level: targetLevel,
        material_id: materialId, material_quantity: materialQuantity,
        material_owned: talismanItemQuantity(items, materialId),
        gold_cost: Math.max(0, Math.floor(goldCost)), gold_owned: Math.max(0, Number(resources.gold || 0)),
        success_rate: successRate, fragment_id: fragmentId, fragment_quantity: fragmentQuantity,
        fragment_owned: fragmentId ? talismanItemQuantity(items, fragmentId) : 0
    };
}

function talismanServerNowMs(): number { return Date.now(); }

function talismanCreateStageRun(nk: nkruntime.Nakama, userId: string, stageId: string, difficultyId: string, heroId?: string, inputs?: nkruntime.StorageObject[]): any {
    const auraProfile=inputs?inputs.find(row=>row.collection==="player_profiles"):nk.storageRead([{collection:'player_profiles',key:'main',userId}])[0];
    const auraConfig=thanLuanConfig(nk);
    const thanLuanSnapshot=auraProfile?thanLuanBattleSnapshot(auraProfile.value,auraConfig):{};
    const meridianSnapshot=auraProfile&&typeof mrdBattleSnapshot==='function'?mrdBattleSnapshot(nk,userId,cpObject(auraProfile.value)):{};
    const objects = inputs || nk.storageRead([
        { collection: "player_inventory", key: "items", userId },
        { collection: "player_stage_runs", key: "active", userId },
        { collection: "player_heroes", key: "states", userId }
    ]);
    const inventoryObject = objects.find((entry: any) => entry.collection === "player_inventory");
    const previousRun = objects.find((entry: any) => entry.collection === "player_stage_runs");
    const heroesObject = objects.find((entry: any) => entry.collection === "player_heroes");
    const profileObj = auraProfile ? cpObject(auraProfile.value) : {};
    const selectedHeroId = heroId || String(profileObj.selected_hero_id || "hero_1");
    const heroStates: any[] = heroesObject && Array.isArray(heroesObject.value?.heroes) ? heroesObject.value.heroes : [];
    const matchedHero = heroStates.find((h: any) => h && String(h.hero_id || "") === selectedHeroId);
    const heroLevel = Math.max(1, Math.floor(Number(matchedHero?.level || 1)));
    const domainSnapshot = auraProfile && typeof hdBattleSnapshot === "function"
        ? hdBattleSnapshot(nk, userId, profileObj, selectedHeroId, heroLevel)
        : {};
    const inventoryValue = inventoryObject ? talismanJsonObject(inventoryObject.value) : { items: [] };
    const items: any[] = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
    const equipped = items.find((entry: any) => entry && entry.is_equipped === true
        && /^talisman_[0-9]+$/.test(String(entry.item_id || "")));
    let talisman: any = null;
    if (equipped) {
        const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1 AND category = 'talisman'", [String(equipped.item_id)]);
        if (rows.length > 0) {
            const attrs = talismanJsonObject(rows[0].attributes);
            talisman = {
                instance_id: String(equipped.instance_id || ""), item_id: String(equipped.item_id || ""),
                skill_id: String(equipped.skill_id || attrs.skill_id || ""),
                level: Math.max(1, Math.floor(Number(equipped.level || 1))),
                durability: Math.max(0, Math.floor(Number(equipped.durability === undefined ? 100 : equipped.durability))),
                max_uses: Math.max(0, Math.floor(Number(equipped.max_battle_uses || attrs.max_battle_uses || 0))),
                durability_cost_per_cast: Math.max(0, Math.floor(Number(attrs.durability_cost_per_cast || 0))),
                durability_cost_per_battle: Math.max(0, Math.floor(Number(attrs.durability_cost_per_battle || 0)))
            };
        }
    }
    const now = talismanServerNowMs();
    const waveRows = nk.sqlQuery("SELECT COUNT(*) AS wave_count FROM game_stage_waves WHERE stage_id = $1", [stageId]);
    const waveCount = waveRows.length > 0 ? Math.max(1, Math.floor(Number(waveRows[0].wave_count || 1))) : 1;
    const run = {
        run_id: nk.uuidv4(), stage_id: stageId, difficulty_id: difficultyId,
        enemy_catalog_version: typeof enemyCatalogVersion === 'function' ? enemyCatalogVersion(nk) : '0',
        max_stage_base_exp: progressionMaxStageBaseExp(nk, stageId),
        status: "active", started_at_ms: now, expires_at_ms: now + 2 * 60 * 60 * 1000,
        // A victory cannot be settled immediately after start. This is not a
        // replacement for a fully authoritative combat simulation, but it
        // rejects impossible instant-win reports using server-owned stage data.
        min_win_duration_ms: Math.min(120000, Math.max(3000, waveCount * 1500)),
        cast_seq: 0, talisman_uses: 0, last_talisman_cast_at_ms: 0,
        ad_card_rerolls_used: 0, than_luan_snapshot:thanLuanSnapshot, meridian_snapshot:meridianSnapshot, domain_snapshot:domainSnapshot, talisman
    };
	return { run, version: previousRun ? previousRun.version : "*" };
}

const talismanCast: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); }
    catch (_e) { return JSON.stringify({ success: false, message: "Invalid JSON" }); }
    const runId = String(req.run_id || "");
    const skillId = String(req.skill_id || "");
    const castSeq = Math.floor(Number(req.cast_seq || 0));
    if (!runId || !skillId || !Number.isSafeInteger(castSeq) || castSeq <= 0) {
        return JSON.stringify({ success: false, message: "Invalid talisman cast request" });
    }
    let operation:EconomyProfileCommand|null=null;
    if(ctx.env?.LOG_ECONOMY_ENABLED==='true'){
        try{operation=economyProfileBegin(ctx,nk,'talisman_cast',JSON.stringify({request_id:'cast_'+runId+'_'+castSeq}),
            {run_id:runId,skill_id:skillId,cast_seq:castSeq});
            if(operation&&operation.prior!==null)return operation.prior;
        }catch(error){return economyProfileError(error);}
    }
    const objects = nk.storageRead([
        { collection: "player_stage_runs", key: "active", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId }
    ]);
    const runObject = objects.find((entry: any) => entry.collection === "player_stage_runs");
    const inventoryObject = objects.find((entry: any) => entry.collection === "player_inventory");
    if (!runObject || !inventoryObject) return JSON.stringify({ success: false, message: "No active server run" });
    const run = talismanJsonObject(runObject.value);
    const inventoryValue = talismanJsonObject(inventoryObject.value);
    const items: any[] = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
    const snapshot = run.talisman && typeof run.talisman === "object" ? run.talisman : null;
    const now = talismanServerNowMs();
    if (String(run.run_id || "") !== runId || String(run.status || "") !== "active" || now > Number(run.expires_at_ms || 0)) {
        return JSON.stringify({ success: false, message: "Run is not active" });
    }
    if (!snapshot || String(snapshot.skill_id || "") !== skillId) {
        return JSON.stringify({ success: false, message: "Skill is not provided by the equipped talisman" });
    }
    if (run.mode === "ruins" && (run.phase !== "countdown" || !Number.isFinite(run.combat_started_at_ms)
        || now < run.combat_started_at_ms)) {
        return JSON.stringify({ success: false, error_code: "RUINS_NOT_IN_COMBAT", message: "Di tích chưa bắt đầu chiến đấu." });
    }
    // Passive talismans are initialized once from this run snapshot by the
    // client. They are not casts and can never consume sequence, uses or
    // durability through the cast RPC, even if a modified client calls it.
    const skillRows = nk.sqlQuery("SELECT skill_class, activation, levels FROM game_skills WHERE id = $1", [skillId]);
    if (skillRows.length === 0) return JSON.stringify({ success: false, message: "Unknown talisman skill" });
    if (String(skillRows[0].skill_class || "").toLowerCase() === "passive"
        || String(skillRows[0].activation || "").toLowerCase() === "passive") {
        return JSON.stringify({ success: false, message: "Passive talisman skills cannot be cast" });
    }
    const slimResponse = req.response_version === 2;
    const currentSeq = Math.max(0, Math.floor(Number(run.cast_seq || 0)));
    if (castSeq === currentSeq) {
        const equippedRetry = items.find((entry: any) => entry && String(entry.instance_id || "") === String(snapshot.instance_id || ""));
        const retryDurability = equippedRetry ? Number(equippedRetry.durability || 0) : 0;
        const retryUsesLeft = Math.max(0, Number(snapshot.max_uses || 0) - Number(run.talisman_uses || 0));
        if (slimResponse) {
            return JSON.stringify({ success: true, duplicate: true, response_version: 2, cast_seq: currentSeq,
                uses_left: retryUsesLeft, durability: retryDurability, instance_id: String(snapshot.instance_id || "") });
        }
        return JSON.stringify({ success: true, duplicate: true, cast_seq: currentSeq,
            uses_left: retryUsesLeft, durability: retryDurability, inventory: items });
    }
    if (castSeq !== currentSeq + 1) return JSON.stringify({ success: false, message: "Invalid cast sequence", expected_seq: currentSeq + 1 });
    const equipped = items.find((entry: any) => entry && entry.is_equipped === true
        && String(entry.instance_id || "") === String(snapshot.instance_id || "")
        && String(entry.item_id || "") === String(snapshot.item_id || ""));
    if (!equipped) return JSON.stringify({ success: false, message: "Equipped talisman changed during run" });
    const durability = Math.max(0, Math.floor(Number(equipped.durability === undefined ? 100 : equipped.durability)));
    if (durability <= 0) return JSON.stringify({ success: false, message: "Talisman is broken" });
    const uses = Math.max(0, Math.floor(Number(run.talisman_uses || 0)));
    const maxUses = Math.max(0, Math.floor(Number(snapshot.max_uses || 0)));
    if (maxUses > 0 && uses >= maxUses) return JSON.stringify({ success: false, message: "Talisman battle-use limit reached" });
    const levels: any[] = parseJsonb(skillRows[0].levels) || [];
    const skillTier = talismanSkillTier(Number(snapshot.level || 1));
    const tierEntry = levels.length > 0 ? (levels[Math.min(skillTier - 1, levels.length - 1)] || levels[0]) : null;
    const stats = tierEntry ? talismanJsonObject(tierEntry.stats) : {};
    const baseCooldownMs = Math.max(0, Number(stats.cooldown || 0) * 1000);
    // Player runtime can legally reduce cooldown, but never below the global 35% cap.
    const minimumCooldownMs = Math.floor(baseCooldownMs * 0.35);
    const lastCastAt = Math.max(0, Number(run.last_talisman_cast_at_ms || 0));
    if (lastCastAt > 0 && now - lastCastAt < minimumCooldownMs) {
        return JSON.stringify({ success: false, message: "Talisman skill is on cooldown", retry_after_ms: minimumCooldownMs - (now - lastCastAt) });
    }
    const durabilityCost = Math.max(0, Math.floor(Number(snapshot.durability_cost_per_cast || 0)));
    equipped.durability = Math.max(0, durability - durabilityCost);
    run.cast_seq = castSeq;
    run.talisman_uses = uses + 1;
    run.last_talisman_cast_at_ms = now;
    inventoryValue.items = items;
    const castWrites=[
        { collection: "player_stage_runs", key: "active", userId: ctx.userId, value: run,
            permissionRead: 1, permissionWrite: 0, version: runObject.version },
        { collection: "player_inventory", key: "items", userId: ctx.userId, value: inventoryValue,
            permissionRead: 1, permissionWrite: 0, version: inventoryObject.version }
    ];
    const usesLeft = maxUses > 0 ? Math.max(0, maxUses - uses - 1) : -1;
    const castResponse = slimResponse
        ? { success: true, duplicate: false, response_version: 2, cast_seq: castSeq,
            uses_left: usesLeft, durability: equipped.durability, instance_id: String(snapshot.instance_id || "") }
        : { success: true, duplicate: false, cast_seq: castSeq,
            uses_left: usesLeft, durability: equipped.durability, inventory: items };
    if(operation)return towerWrite(ctx,nk,operation,castWrites,castResponse);
    nk.storageWrite(castWrites);
    return JSON.stringify(castResponse);
};

/** C284: fill absent legacy identity/durability before a new campaign freezes inventory. */
function talismanEnsureLegacyAdmission(nk:nkruntime.Nakama,userId:string):boolean {
    const rows=nk.storageRead([
        {collection:'player_inventory',key:'items',userId},
        {collection:'player_stage_runs',key:'active',userId},
        {collection:'player_combat_items',key:'active',userId},
        {collection:'player_profiles',key:'main',userId}
    ]);
    const inventory=rows.find(row=>row.collection==='player_inventory');
    const run=rows.find(row=>row.collection==='player_stage_runs');
    const pouch=rows.find(row=>row.collection==='player_combat_items');
    const profile=rows.find(row=>row.collection==='player_profiles');
    // A replay must retain exactly the metadata captured by its run/pouch.
    if((run&&run.value.status==='active')||(pouch&&pouch.value.closed!==true)
        ||(profile&&profile.value.breakthrough&&profile.value.breakthrough.in_tribulation===true))return false;
    if(!inventory||typeof inventory.version!=='string'||!inventory.version.length||inventory.version==='*'
        ||!inventory.value||!Array.isArray(inventory.value.items)||inventory.value.items.length>2048)
        throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const items=inventory.value.items;
    const selected=items.filter((item:any)=>item&&item.is_equipped===true);
    if(selected.length>1)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    if(!selected.length)return false;
    const target=selected[0];
    if(typeof target.item_id!=='string'||!/^talisman_[1-9][0-9]*$/.test(target.item_id)||target.quantity!==1)
        throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const has=(key:string)=>Object.prototype.hasOwnProperty.call(target,key);
    const ids=new Set<string>();
    for(const item of items){
        if(item&&Object.prototype.hasOwnProperty.call(item,'instance_id')){
            if(typeof item.instance_id!=='string'||!item.instance_id.length||item.instance_id.length>160||ids.has(item.instance_id))
                throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
            ids.add(item.instance_id);
        }
    }
    if(has('durability')&&(!Number.isSafeInteger(target.durability)||target.durability<0||target.durability>100))
        throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    if(has('instance_id')&&has('durability')&&has('level'))return false;
    const definitions=nk.sqlQuery("SELECT id,attributes FROM game_items WHERE id=$1 AND category='talisman' LIMIT 2",[target.item_id]);
    if(definitions.length!==1||definitions[0].id!==target.item_id)throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const attrs=parseJsonb(definitions[0].attributes);
    const max=attrs&&attrs.max_durability;
    const cap=attrs&&attrs.max_level!==undefined?attrs.max_level:30;
    if(!Number.isSafeInteger(max)||max<1||max>100||(has('durability')?target.durability:max)>max)
        throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    if(!Number.isSafeInteger(cap)||cap<1||cap>1000||(has('level')&&(!Number.isSafeInteger(target.level)||target.level<1||target.level>cap)))
        throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
    const value=JSON.parse(JSON.stringify(inventory.value));
    const normalized=value.items.find((item:any)=>item&&item.is_equipped===true);
    if(!has('instance_id')){
        if(items.filter((item:any)=>item&&item.item_id===target.item_id).length!==1)
            throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        const scope=typeof characterContext==='function'?characterContext(nk):null;
        const prefix=scope?scope.serverId+':g'+scope.generation+':':'';
        const id='legacy:'+prefix+userId+':'+target.item_id;
        if(id.length>160||ids.has(id))throw Error('MATCH_EQUIPMENT_INPUTS_INVALID');
        normalized.instance_id=id;
    }
    if(!has('durability'))normalized.durability=max;
    if(!has('level'))normalized.level=1;
    try{
        nk.storageWrite([{collection:'player_inventory',key:'items',userId,value,version:inventory.version,
            permissionRead:inventory.permissionRead===0?0:1,permissionWrite:0}]);
    }catch(_error){throw Error('PROFILE_VERSION_CONFLICT');}
    return true;
}

/** Mutates owned talisman instances and related currency in one authoritative RPC. */
function talentPreview(profile:any,process:any):any {
    const preview=JSON.parse(JSON.stringify(profile));
    cultivationApplyReroll(preview,process.new_value,process.metadata.growth);
    return preview.element_affinities;
}

function playerPendingActions(nk:nkruntime.Nakama,userId:string,profile:any):any[] {
    const context=characterContext(nk);
    const rows=nk.sqlQuery(`SELECT id::text AS id,area_type,process_type,target_id,status,new_value::text AS new_value,metadata::text AS metadata
        FROM public.player_action_processes WHERE user_id=$1::uuid AND target_server_id=$2
        AND target_generation=$3 AND status='pending' ORDER BY created_at,id`,
        [userId,context?context.serverId:'legacy',context?context.generation:0]);
    return rows.map((row:any)=>{
        row.new_value=parseJsonb(row.new_value);
        row.metadata=parseJsonb(row.metadata);
        if(row.process_type==='talent_reroll') row.preview=talentPreview(profile,row);
        return row;
    });
}

function talentProcessAction(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,req:any):string {
    const fail=(message:string)=>JSON.stringify({success:false,message});
    const creating=req.action==='reroll_talent_batch';
    const action=req.action;
    if(creating && ((req.max_attempts!==undefined && req.max_attempts!==1) || req.filters!==undefined))
        return fail('INVALID_PROFILE_COMMAND');
    const command=creating?{action,max_attempts:1,filters:{}}
        :{action,process_id:req.process_id,decision:req.decision};
    const op=economyProfileBegin(ctx,nk,'talisman_action',payload,command);
    if(!op)return fail('ECONOMY_UNAVAILABLE');
    if(op.prior!==null)return JSON.stringify({...JSON.parse(op.prior),duplicate:true});
    const userId=ctx.userId;
    const stored=nk.storageRead([{collection:'player_profiles',key:'main',userId},
        {collection:'player_inventory',key:'items',userId},{collection:'player_stage_runs',key:'active',userId}]);
    const record=stored.find(r=>r.collection==='player_profiles');
    const inventory=stored.find(r=>r.collection==='player_inventory');
    const run=stored.find(r=>r.collection==='player_stage_runs');
    if(!record||!inventory)return fail('Hồ sơ người chơi chưa đầy đủ');
    const profile=talismanJsonObject(record.value);
    const items=inventory.value.items;
    let process=playerPendingActions(nk,userId,profile).find(p=>p.process_type==='talent_reroll');
    if(creating && process)return JSON.stringify({success:true,process,inventory:items});
    if(!creating && (!process||process.id!==req.process_id))return JSON.stringify({success:false,code:'PROCESS_STALE'});
    if(!creating && ['confirmed','cancelled'].indexOf(req.decision)<0)return fail('INVALID_PROFILE_COMMAND');
    if((creating||req.decision==='confirmed') && ((run&&run.value.status==='active'&&Number(run.value.expires_at_ms)>Date.now())
        ||(profile.breakthrough&&profile.breakthrough.in_tribulation)))return JSON.stringify({success:false,error_code:'TALENT_LOCKED_IN_COMBAT',message:'Không thể tẩy thiên phú khi đang trong trận hoặc Thiên Kiếp'});
    const response:any={success:true};
    const writes:any[]=[];
    if(creating){
        const catalog=nk.sqlQuery("SELECT attributes FROM game_items WHERE id=$1",["spirit_root_reset"]);
        if(!catalog.length||talismanJsonObject(catalog[0].attributes).use_action!=='reroll_talent')return JSON.stringify({success:false,error_code:'TALENT_ITEM_NOT_CONFIGURED',message:'Tẩy Linh Quả chưa được cấu hình'});
        const rows=nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'",[]);
        const config=rows.length?talismanJsonObject(talismanJsonObject(rows[0].value).consumables).reroll:null;
        if(!config||!Number.isFinite(config.main_growth)||!Number.isFinite(config.secondary_growth))return JSON.stringify({success:false,error_code:'TALENT_CONFIG_MISSING',message:'Thiếu cấu hình tăng trưởng thiên phú'});
        if(!talismanRemoveItems(items,'spirit_root_reset',1))return JSON.stringify({success:false,error_code:'INSUFFICIENT_TALENT_FRUIT',message:'Không đủ Tẩy Linh Quả'});
        process={id:nk.uuidv4(),area_type:'inventory',target_id:'player',process_type:'talent_reroll',status:'pending',
            new_value:cultivationRollProfile(),metadata:{attempts:1,
            growth:{main_growth:config.main_growth,secondary_growth:config.secondary_growth}}};
        process.preview=talentPreview(profile,process);
        writes.push({collection:'player_inventory',expected_version:inventory.version,value:inventory.value});
        response.inventory=items;
    }else{
        process.status=req.decision;
        if(req.decision==='confirmed'){
            cultivationApplyReroll(profile,process.new_value,process.metadata.growth);
            if(profile.breakthrough)Object.assign(profile.breakthrough,{count_rolled:false,tribulation_count:0,encounter_id:'',encounter_seed:0,skill_set:[]});
            response.profile={};
            for(const key of ['talent_tier','talent_score','main_element','element_affinities','element_sources','breakthrough'])
                response.profile[key]=profile[key];
        }
    }
    response.process=process;
    op.playerAction=process;
    const result=economyProfileCommit(ctx,nk,op,record.version,profile,response,writes);
    if(response.profile && !JSON.parse(result).duplicate){
        try{writePlayerLeaderboardRecords(nk,userId,profile,profile.display_name);}catch(_){}
    }
    return result;
}

const talismanAction: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); }
    catch (_e) { return JSON.stringify({ success: false, message: "Dữ liệu yêu cầu không hợp lệ" }); }
    const action = String(req.action || "");
    if(action==='reroll_talent_batch'||action==='resolve_talent'){
        try{return talentProcessAction(ctx,nk,payload,req);}catch(error){return economyProfileError(error);}
    }
    if (["equip", "upgrade", "repair", "quote_upgrade", "quote_craft", "craft", "buy_fragment", "buy_material"].indexOf(action) < 0) {
        return JSON.stringify({ success: false, message: "Thao tác Pháp Bảo không hỗ trợ" });
    }

    let operation:EconomyProfileCommand|null=null;
    if (action !== 'quote_upgrade' && action !== 'quote_craft' && ctx.env && ctx.env.LOG_ECONOMY_ENABLED==='true') {
        try {
            operation=economyProfileBegin(ctx,nk,'talisman_action',payload,{
                action,talisman_id:req.talisman_id===undefined?0:req.talisman_id,
                item_id:req.item_id===undefined?'':req.item_id,
                currency:req.currency===undefined?'gold':req.currency,
                quantity:req.quantity===undefined?1:req.quantity,use_charm:req.use_charm===true
            });
            if(operation&&operation.prior!==null)return operation.prior;
        } catch(error){return economyProfileError(error);}
    }

    const stored = nk.storageRead([
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_profiles", key: "main", userId: ctx.userId }
    ]);
    const inventoryObject = stored.find((entry: any) => entry.collection === "player_inventory");
    const profileObject = stored.find((entry: any) => entry.collection === "player_profiles");
    if (!inventoryObject || !profileObject) {
        return JSON.stringify({ success: false, message: "Hồ sơ người chơi chưa đầy đủ" });
    }
    const inventoryValue = talismanJsonObject(inventoryObject.value);
    const profile = talismanJsonObject(profileObject.value);
    const items: any[] = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
    const resources = talismanJsonObject(profile.resources);
	const purchaseChanges:any[]=[];
	let upgradeAttempted = false;
	let upgradeSucceeded = true;
	let upgradeSuccessRate = 0;
	let charmConsumed = false;
    const talismanId = Math.max(0, Math.floor(Number(req.talisman_id || 0)));
    const itemId = `talisman_${talismanId}`;
    let targetIndex = -1;
    if (talismanId > 0) {
        for (let i = 0; i < items.length; i++) {
            const entry = items[i];
            if (entry && String(entry.item_id || "") === itemId && typeof entry.instance_id === "string" && entry.instance_id.length > 0) {
                targetIndex = i;
                break;
            }
        }
        if (targetIndex < 0) {
            for (let i = 0; i < items.length; i++) {
                const entry = items[i];
                if (entry && String(entry.item_id || "") === itemId) {
                    targetIndex = i;
                    break;
                }
            }
        }
    }
    let target = targetIndex >= 0 ? items[targetIndex] : undefined;
	const requestId = String(req.request_id || "");
	const isItemRequest = action === "buy_material";
	const requestedQuantity = req.quantity === undefined ? 1 : Number(req.quantity);
	const legacyFingerprint = JSON.stringify([action,String(req.item_id||""),req.currency===undefined?"gold":String(req.currency)]);
	const fingerprint = JSON.stringify([action,String(req.item_id||""),req.currency===undefined?"gold":String(req.currency),action === "buy_material" ? requestedQuantity : 1]);
	if (isItemRequest) {
		if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) return JSON.stringify({success:false,message:"Mã yêu cầu không hợp lệ"});
		const previous=nk.storageRead([{collection:"player_item_requests",key:requestId,userId:ctx.userId}]);
		if (previous.length) {
			const acceptsLegacyUnitPurchase = action === "buy_material" && requestedQuantity === 1 && previous[0].value.fingerprint === legacyFingerprint;
			if (previous[0].value.fingerprint!==fingerprint && !acceptsLegacyUnitPurchase) return JSON.stringify({success:false,message:"Mã yêu cầu đã dùng cho giao dịch khác"});
			return JSON.stringify({success:true,duplicate:true,inventory:items,resources,profile,rolled:previous[0].value.rolled});
		}
	}
	const handledRequestIds: string[] = Array.isArray(inventoryValue._talisman_request_ids) ? inventoryValue._talisman_request_ids : [];
	let inventoryGemSpent = 0;
	const inventoryPrevGems = Number(resources.gems || 0);
	if ((action === "craft" || action === "buy_fragment") && requestId && handledRequestIds.indexOf(requestId) >= 0) {
		return JSON.stringify({ success: true, duplicate: true, inventory: items, resources });
	}

    if (action === "buy_material") {
		const requestedItemId = String(req.item_id || "");
		const currency = req.currency === undefined ? "gold" : String(req.currency);
		const purchaseQuantity = req.quantity === undefined ? 1 : Number(req.quantity);
		if (["gold", "gems"].indexOf(currency) < 0 || !requestedItemId || !requestId || requestId.length > 128
			|| !Number.isSafeInteger(purchaseQuantity) || purchaseQuantity < 1 || purchaseQuantity > 99) {
			return JSON.stringify({ success: false, message: "Yêu cầu mua vật phẩm không hợp lệ" });
		}
		const receipts: any[] = Array.isArray(inventoryValue._store_receipts) ? inventoryValue._store_receipts : [];
		const receipt = receipts.find((entry: any) => entry.request_id === requestId);
		if (receipt) {
			const receiptQuantity = receipt.quantity === undefined ? 1 : Number(receipt.quantity);
			if (receipt.item_id !== requestedItemId || receipt.currency !== currency || receiptQuantity !== purchaseQuantity) return JSON.stringify({ success: false, message: "Mã giao dịch đã dùng cho giao dịch khác" });
			return JSON.stringify({ success: true, duplicate: true, inventory: items, resources });
		}
		if (handledRequestIds.indexOf(requestId) >= 0) return JSON.stringify({ success: false, message: "Mã giao dịch đã được sử dụng" });
		const store = talismanJsonObject(talismanConfig(nk).store);
		const materialProducts: any[] = Array.isArray(store.materials) ? store.materials : [];
		if (requestedItemId === "ruins_sweep_ticket") {
			const access = featureAccess(profile, "ruins", featureConfig(nk));
			if (!access.success) return JSON.stringify(access);
		}
		const product = materialProducts.find((entry: any) => entry
			&& String(entry.item_id || "") === requestedItemId
			&& String(entry.currency || "") === currency);
		if (!product || product.enabled === false) return JSON.stringify({ success: false, message: "Vật phẩm chưa được bán bằng loại tiền này" });
		const price = Number(product.price);
		const grantQuantity = Number(product.quantity);
		if (!Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(grantQuantity) || grantQuantity <= 0) return JSON.stringify({ success: false, message: "Cấu hình giá không hợp lệ" });
		const totalPrice = price * purchaseQuantity;
		const totalGrantQuantity = grantQuantity * purchaseQuantity;
		if (!Number.isSafeInteger(totalPrice) || totalPrice <= 0 || !Number.isSafeInteger(totalGrantQuantity) || totalGrantQuantity <= 0) return JSON.stringify({ success: false, message: "Số lượng mua vượt giới hạn an toàn" });
		const balance = Number(resources[currency] || 0);
		if (!Number.isSafeInteger(balance) || balance < 0) return JSON.stringify({success:false,message:"Số dư không hợp lệ; vui lòng đồng bộ lại hồ sơ"});
		if (currency === "gems" && totalPrice > 0 && typeof refundCheckGemSpendAllowed === "function") {
			const sc = characterContext(nk);
			const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : "", sc ? sc.generation : 0);
			if (!check.allowed && check.errorJson) return check.errorJson;
		}
		if (balance < totalPrice) return JSON.stringify({ success: false, message: currency === "gold" ? "Không đủ Vàng" : "Không đủ Đá Quý" });
		if (!serverGrantInventoryItem(nk, items, requestedItemId, totalGrantQuantity)) {
			return JSON.stringify({ success: false, message: "Không thể cấp vật phẩm" });
		}
		resources[currency] = balance - totalPrice;
		if (currency === "gems") inventoryGemSpent += totalPrice;
		purchaseChanges.push({type:'resource',id:currency,delta:-totalPrice,balance_after:resources[currency]},
			{type:'item',id:requestedItemId,delta:totalGrantQuantity,balance_after:talismanItemQuantity(items,requestedItemId)});
		receipts.push({ request_id: requestId, item_id: requestedItemId, currency, quantity: purchaseQuantity });
		inventoryValue._store_receipts = receipts.slice(-100);
		if (requestId) handledRequestIds.push(requestId);
    } else if (action === "buy_fragment") {
		const quantity = Math.max(1, Math.floor(Number(req.quantity || 1)));
		if (talismanId < 26 || talismanId > 30) return JSON.stringify({ success: false, message: "Chỉ mảnh Pháp Bảo cao cấp mới bán bằng Ngọc" });
		const cost = 100 * quantity;
		if (cost > 0 && typeof refundCheckGemSpendAllowed === "function") {
			const sc = characterContext(nk);
			const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : "", sc ? sc.generation : 0);
			if (!check.allowed && check.errorJson) return check.errorJson;
		}
		if (Number(resources.gems || 0) < cost) return JSON.stringify({ success: false, message: "Không đủ Ngọc" });
		if (!serverGrantInventoryItem(nk, items, `talisman_fragment_${talismanId}`, quantity)) return JSON.stringify({ success: false, error_code: "INVENTORY_GRANT_FAILED", message: "Không thể cấp mảnh Pháp Bảo" });
		resources.gems = Number(resources.gems || 0) - cost;
		inventoryGemSpent += cost;
		if (requestId) handledRequestIds.push(requestId);
    } else if (action === "quote_craft" || action === "craft") {
        if (target) return JSON.stringify({ success: false, message: "Bạn đã sở hữu Pháp Bảo này" });
        const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1 AND category = 'talisman'", [itemId]);
        if (rows.length === 0) return JSON.stringify({ success: false, message: "Không tìm thấy Pháp Bảo trong danh mục" });
        const attrs = talismanJsonObject(rows[0].attributes);
        const recipe = talismanCraftRecipe(nk,talismanId,attrs);
        if (!recipe) return JSON.stringify({success:false,code:"TALISMAN_CONFIG_INVALID",message:"C?u h?nh gh?p Ph?p B?o kh?ng h?p l?."});
        const {qualityCfg,fragmentId,fragmentQuantity} = recipe;
        const goldCost = Math.max(0, Number(qualityCfg.craft_gold || 0));
        const quote = { fragment_id: fragmentId, fragment_quantity: fragmentQuantity,
            fragment_owned: talismanItemQuantity(items, fragmentId), gold_cost: goldCost,
            gold_owned: Number(resources.gold || 0) };
        if (action === "quote_craft") return JSON.stringify({ success: true, quote });
        if (quote.fragment_owned < fragmentQuantity) return JSON.stringify({ success: false, message: "Không đủ mảnh Pháp Bảo", quote });
        if (quote.gold_owned < goldCost) return JSON.stringify({ success: false, message: "Không đủ Vàng", quote });
        if (!talismanRemoveItems(items, fragmentId, fragmentQuantity)) return JSON.stringify({ success: false, message: "Trừ mảnh Pháp Bảo thất bại" });
        resources.gold = quote.gold_owned - goldCost;
        const baseStats = talismanJsonObject(attrs.base_stats);
        target = { instance_id: `talisman_${ctx.userId}_${Date.now()}`, item_id: itemId, category: "talisman", quantity: 1,
            acquired_at: new Date().toISOString(), level: 1, exp: 0, max_exp: 1, durability: Number(attrs.base_durability || 100),
            max_durability: Number(attrs.max_durability || 100), is_equipped: false, is_repairable: attrs.is_repairable !== false,
            skill_id: String(attrs.skill_id || `skill_talisman_${talismanId}`), tier_name: String(attrs.tier_name || ""),
            base_rolled_stats: baseStats, current_stats: baseStats, reforge_affixes: [] };
        items.push(target);
		if (requestId) handledRequestIds.push(requestId);
    } else if (action === "equip") {
        if (talismanId > 0 && (targetIndex < 0 || !target)) return JSON.stringify({ success: false, message: "Chưa sở hữu Pháp Bảo này" });
        if (talismanId > 0 && Number(target.quantity) !== 1) return JSON.stringify({ success: false, message: "Dữ liệu Pháp Bảo không hợp lệ" });
        for (let i = 0; i < items.length; i++) {
            const entry = items[i];
            if (!entry || typeof entry !== "object") continue;
            if (/^talisman_[1-9][0-9]*$/.test(String(entry.item_id || ""))) {
                entry.is_equipped = talismanId > 0 && i === targetIndex;
            } else if (Object.prototype.hasOwnProperty.call(entry, "is_equipped")) {
                delete entry.is_equipped;
            }
        }
        if (talismanId > 0 && target && Number(target.quantity) === 1) {
            const needId = typeof target.instance_id !== "string" || !target.instance_id.length || target.instance_id.length > 160;
            const needDur = !Object.prototype.hasOwnProperty.call(target, "durability") || !Number.isSafeInteger(target.durability) || target.durability < 0 || target.durability > 100;
            const needLvl = !Object.prototype.hasOwnProperty.call(target, "level") || !Number.isSafeInteger(target.level) || target.level < 1;
            if (needId || needDur || needLvl) {
                const catRows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1 AND category = 'talisman'", [itemId]);
                if (catRows.length === 0) return JSON.stringify({ success: false, message: "Không tìm thấy Pháp Bảo trong danh mục" });
                const catAttrs = talismanJsonObject(catRows[0].attributes);
                if (needId) {
                    const existingIds = new Set<string>();
                    for (let i = 0; i < items.length; i++) {
                        const entry = items[i];
                        if (entry && i !== targetIndex && typeof entry.instance_id === "string" && entry.instance_id.length > 0) {
                            existingIds.add(entry.instance_id);
                        }
                    }
                    const scope = typeof characterContext === "function" ? characterContext(nk) : null;
                    const prefix = scope ? `${scope.serverId}:g${scope.generation}:` : "";
                    let candidate = `legacy:${prefix}${ctx.userId}:${itemId}`;
                    if (candidate.length > 160 || existingIds.has(candidate)) {
                        let seq = Math.max(0, targetIndex);
                        do {
                            candidate = `talisman_${ctx.userId}_${Date.now()}_${seq++}`;
                        } while (existingIds.has(candidate));
                    }
                    target.instance_id = candidate;
                }
                if (needDur) {
                    const maxDur = Math.max(1, Math.min(100, Math.floor(Number(catAttrs.max_durability || 100))));
                    target.durability = maxDur;
                    if (!Object.prototype.hasOwnProperty.call(target, "max_durability")) target.max_durability = maxDur;
                }
                if (needLvl) target.level = 1;
            }
        }
        let equippedCount = 0;
        for (let i = 0; i < items.length; i++) {
            if (items[i] && items[i].is_equipped === true) equippedCount++;
        }
        if (equippedCount !== (talismanId > 0 ? 1 : 0)) {
            return JSON.stringify({ success: false, message: "Không thể đồng bộ trạng thái trang bị Pháp Bảo" });
        }
    } else {
        if (!target) return JSON.stringify({ success: false, message: "Chưa sở hữu Pháp Bảo này" });
        const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1 AND category = 'talisman'", [itemId]);
        if (rows.length === 0) return JSON.stringify({ success: false, message: "Không tìm thấy Pháp Bảo trong danh mục" });
        const attrs = talismanJsonObject(rows[0].attributes);
        const durability = Math.max(0, Number(target.durability === undefined ? 100 : target.durability));
        const maxDurability = Math.max(1, Number(target.max_durability || attrs.max_durability || 100));

		if (action === "quote_upgrade") {
			const quote = talismanUpgradeQuote(nk, Number(target.level || 1), items, resources, talismanId);
			if (quote.error) return JSON.stringify({ success: false, message: String(quote.error) });
			return JSON.stringify({ success: true, quote });
		}

		if (action === "upgrade") {
			const useCharm = req.use_charm === true;
            if (durability <= 0) return JSON.stringify({ success: false, message: "Hãy sửa chữa Pháp Bảo trước khi cường hóa" });
            let level = Math.max(1, Math.floor(Number(target.level || 1)));
			const quote = talismanUpgradeQuote(nk, level, items, resources, talismanId);
			if (quote.maxed === true) return JSON.stringify({ success: false, message: "Pháp Bảo đã đạt cấp tối đa", quote });
			if (quote.error) return JSON.stringify({ success: false, message: String(quote.error) });
			if (Number(resources.gold || 0) < Number(quote.gold_cost || 0)) {
				return JSON.stringify({ success: false, error_code: "INSUFFICIENT_GOLD", error_params: { gold: Number(quote.gold_cost || 0) }, message: `Không đủ Vàng (cần ${quote.gold_cost})`, quote });
			}
			if (Array.isArray(quote.materials) && quote.materials.length > 0) {
				for (const mat of quote.materials) {
					if (Number(mat.owned || 0) < Number(mat.quantity || 0)) {
						return JSON.stringify({ success: false, error_code: "MISSING_MATERIAL_QTY", error_params: { item_id: String(mat.item_id), qty: Number(mat.quantity) }, message: `Thiếu nguyên liệu: ${mat.item_id} (cần ${mat.quantity})`, quote });
					}
				}
			} else {
				if (Number(quote.material_owned || 0) < Number(quote.material_quantity || 0)) {
					return JSON.stringify({ success: false, error_code: "MISSING_MATERIAL_QTY", error_params: { item_id: String(quote.material_id), qty: Number(quote.material_quantity) }, message: `Thiếu nguyên liệu: ${quote.material_id} (cần ${quote.material_quantity})`, quote });
				}
				const fragmentQuantity = Number(quote.fragment_quantity || 0);
				const fragmentId = `talisman_fragment_${talismanId}`;
				if (fragmentQuantity > 0 && talismanItemQuantity(items, fragmentId) < fragmentQuantity) {
					return JSON.stringify({ success: false, error_code: "MISSING_TALISMAN_FRAGMENT", error_params: { item_id: fragmentId, qty: fragmentQuantity }, message: `Thiếu mảnh Pháp Bảo: ${fragmentId} (cần ${fragmentQuantity})`, quote });
				}
			}
			if (useCharm && talismanItemQuantity(items, TALISMAN_ENHANCE_CHARM_ID) < 1) {
				return JSON.stringify({ success: false, error_code: "INSUFFICIENT_ENHANCE_CHARM", message: "Không đủ Bùa Cường Hóa Pháp Bảo", quote });
			}
			if (Array.isArray(quote.materials) && quote.materials.length > 0) {
				for (const mat of quote.materials) {
					if (!talismanRemoveItems(items, String(mat.item_id), Number(mat.quantity))) {
						return JSON.stringify({ success: false, error_code: "CONSUME_MATERIAL_FAILED", error_params: { item_id: String(mat.item_id) }, message: `Trừ nguyên liệu thất bại: ${mat.item_id}`, quote });
					}
				}
			} else {
				if (!talismanRemoveItems(items, String(quote.material_id), Number(quote.material_quantity))) {
					return JSON.stringify({ success: false, message: "Trừ nguyên liệu thất bại" });
				}
				const fragmentQuantity = Number(quote.fragment_quantity || 0);
				const fragmentId = `talisman_fragment_${talismanId}`;
				if (fragmentQuantity > 0 && !talismanRemoveItems(items, fragmentId, fragmentQuantity)) {
					return JSON.stringify({ success: false, message: "Trừ mảnh Pháp Bảo thất bại", quote });
				}
			}
			if (useCharm && !talismanRemoveItems(items, TALISMAN_ENHANCE_CHARM_ID, 1)) {
				return JSON.stringify({ success: false, message: "Trừ Bùa Cường Hóa thất bại", quote });
			}
			charmConsumed = useCharm;
			resources.gold = Number(resources.gold || 0) - Number(quote.gold_cost || 0);
			upgradeAttempted = true;
			const baseSuccessRate = Math.max(0, Math.min(100, Math.floor(Number(quote.success_rate || 0))));
			upgradeSuccessRate = Math.min(100, Math.round(baseSuccessRate * (useCharm ? talismanCharmMultiplier(nk) : 1.0)));
			upgradeSucceeded = Math.random() < upgradeSuccessRate * 0.01;
			if (!upgradeSucceeded) {
				// Costs have already been consumed; level and rolled stats remain unchanged.
			} else {
				const currentStats = talismanJsonObject(target.current_stats);
				if (Array.isArray(quote.attributes) && quote.attributes.length > 0) {
					for (const attr of quote.attributes) {
						currentStats[attr.code] = Number(attr.value);
					}
				} else {
					const growth = talismanJsonObject(attrs.stat_growth);
					for (const key of Object.keys(growth)) currentStats[key] = Number(currentStats[key] || 0) + Number(growth[key] || 0);
				}
				level = Number(quote.target_level);
				target.level = level; target.exp = 0; target.max_exp = 1; target.current_stats = currentStats;
			}
        } else {
            if (target.is_repairable === false || attrs.is_repairable === false) return JSON.stringify({ success: false, message: "Pháp Bảo này không thể sửa chữa" });
            if (durability >= maxDurability) return JSON.stringify({ success: false, message: "Pháp Bảo không cần sửa chữa" });
            const costPerPoint = Math.max(0, Number(attrs.repair_cost_per_point || 50));
            let goldCost = (maxDurability - durability) * costPerPoint;
            if (durability <= 0) goldCost = maxDurability * costPerPoint * Math.max(1, Number(talismanConfig(nk).severe_break_gold_multiplier || 2));
            if (Number(resources.gold || 0) < goldCost) return JSON.stringify({ success: false, error_code: "INSUFFICIENT_GOLD", error_params: { gold: goldCost }, message: `Không đủ Vàng (cần ${goldCost})` });
            if (durability <= 0) {
                const repairItemId = String(attrs.severe_repair_item_id || "");
                const repairItemQuantity = Math.max(0, Math.floor(Number(attrs.severe_repair_item_quantity || 0)));
                if (!(repairItemId && repairItemQuantity > 0 && talismanRemoveItems(items, repairItemId, repairItemQuantity))) {
                    const gemCost = Math.max(0, Math.floor(Number(talismanConfig(nk).severe_break_gem_cost || 10)));
                    if (gemCost > 0 && typeof refundCheckGemSpendAllowed === "function") {
                        const sc = characterContext(nk);
                        const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : "", sc ? sc.generation : 0);
                        if (!check.allowed && check.errorJson) return check.errorJson;
                    }
                    if (Number(resources.gems || 0) < gemCost) return JSON.stringify({ success: false, error_code: "INSUFFICIENT_GEMS", error_params: { gems: gemCost }, message: `Không đủ Ngọc (cần ${gemCost})` });
                    resources.gems = Number(resources.gems || 0) - gemCost;
                    inventoryGemSpent += gemCost;
                }
            }
            resources.gold = Number(resources.gold || 0) - goldCost;
            target.durability = maxDurability;
        }
    }

    inventoryValue.items = items;
	inventoryValue._talisman_request_ids = handledRequestIds.slice(-100);
    profile.resources = resources;
    const actionWrites:nkruntime.StorageWriteRequest[]=[
        { collection: "player_inventory", key: "items", userId: ctx.userId, value: inventoryValue,
            permissionRead: 1, permissionWrite: 0, version: inventoryObject.version },
        { collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: profileObject.version }
    ];
	if (isItemRequest && !operation) actionWrites.push({collection:"player_item_requests",key:requestId,userId:ctx.userId,
		value:{fingerprint,created_at:Date.now(),asset_changes:purchaseChanges},permissionRead:0,permissionWrite:0,version:"*"});
    const durabilityFactor = target ? talismanDurabilityFactor(talismanConfig(nk), Number(target.durability || 0)) : 0;
    const effectiveStats = target ? talismanEffectiveStats(target.current_stats, durabilityFactor) : {};
    const response = { success: action === "upgrade" ? upgradeSucceeded : true,
        attempted: upgradeAttempted, consumed: upgradeAttempted, charm_consumed: charmConsumed, success_rate: upgradeSuccessRate,
        message: action === "upgrade" && !upgradeSucceeded ? "Cường hóa Pháp Bảo thất bại!" : "",
        inventory: items, resources,
        level: target ? Number(target.level || 1) : 0,
        exp: target ? Number(target.exp || 0) : 0,
        max_exp: target ? Number(target.max_exp || 20) : 0,
        durability: target ? Number(target.durability || 0) : 0,
        durability_factor: durabilityFactor, effective_stats: effectiveStats,
        quote: target ? talismanUpgradeQuote(nk, Number(target.level || 1), items, resources, talismanId) : {} };
    let committedResponse:string;
    const atomicEventProgress=!!ctx.env&&ctx.env.LOG_EVENT_PROGRESS_ENABLED==='true';
    try {
        if(atomicEventProgress){
            if(!operation)throw Error('EVENT_PROGRESS_INVALID');
            operation.eventProgress=action==='upgrade'
                ?[{type:'talisman_enhance',amount:upgradeSucceeded?1:0,context:{talisman_id:talismanId}}]:[];
        }
        if(operation)committedResponse=economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response,
            [{collection:'player_inventory',expected_version:inventoryObject.version,value:inventoryValue}]);
        else {nk.storageWrite(actionWrites);committedResponse=JSON.stringify(response);}
    } catch(error) {
        if(operation||atomicEventProgress)return economyProfileError(error);
        return JSON.stringify({success:false,message:"Dữ liệu đã thay đổi. Vui lòng đồng bộ rồi thử lại."});
    }
	if (action === "upgrade" && upgradeSucceeded && !atomicEventProgress) {
		eventRecord(nk, ctx.userId, "talisman_enhance", 1, { talisman_id: talismanId },
			requestId || `${talismanId}:${Number(target ? target.level : 0)}`);
	}
	if (inventoryGemSpent > 0 && typeof refundRecordGemSpend === "function") {
		try {
			const parsed = JSON.parse(committedResponse);
			if (parsed && parsed.success !== false) {
				const sc = characterContext(nk);
				const opId = operation ? `talisman_action:${operation.requestId}` : `talisman_action:${action}:${requestId || Date.now()}`;
				refundRecordGemSpend(nk, { operationId: opId, userId: ctx.userId, serverId: sc ? sc.serverId : "", generation: sc ? sc.generation : 0, amount: inventoryGemSpent, source: "talisman_action", actor: "player", priorRealBalance: inventoryPrevGems });
			}
		} catch (_rfErr) {}
	}
	return committedResponse;
};


// C130 v2: the server reserves stock once; taps never wait for HTTP.
const COMBAT_POUCH_KINDS = ["attack","defense","cooldown","resistance","critical","attack_speed","heal","shield","slow","revive"];
function combatPouchObjects(nk: nkruntime.Nakama, userId: string): any {
    const rows = nk.storageRead([
        {collection:"player_combat_items",key:"active",userId},
        {collection:"player_inventory",key:"items",userId},
        {collection:"player_stage_runs",key:"active",userId},
        {collection:"player_profiles",key:"main",userId}
    ]);
    return {pouch:rows.find(r=>r.collection==="player_combat_items"),inventory:rows.find(r=>r.collection==="player_inventory"),
        stage:rows.find(r=>r.collection==="player_stage_runs"),profile:rows.find(r=>r.collection==="player_profiles")};
}
function combatPouchRun(objects: any, mode: string, runId: string, active: boolean, nk: nkruntime.Nakama | null = null, userId: string = ""): any {
    if (mode === "campaign" || mode === "ruins") {
        const run=objects.stage && objects.stage.value;
        const expiresAt=run && run.expires_at_ms;
        if (!run || run.run_id!==runId || (mode === "ruins" ? run.mode !== "ruins" : run.mode === "ruins")
            || (active && (run.status!=="active"
            || !Number.isFinite(expiresAt) || expiresAt<=0 || Date.now()>=expiresAt))) throw Error("RUN_INVALID");
        return run;
    }
    if (mode === "trial_tower") {
        const run = objects.stage && objects.stage.value;
        const expiresAt = run && run.expires_at_ms;
        if (!run || run.run_id !== runId || run.stage_id !== "stage_trial_tower"
            || (active && (run.status !== "active"
            || !Number.isFinite(expiresAt) || expiresAt <= 0 || Date.now() >= expiresAt))) throw Error("RUN_INVALID");
        return run;
    }
    if (mode === "thien_dao") {
        if (!nk || !userId || !/^[0-9a-f-]{36}$/i.test(runId)) throw Error("RUN_INVALID");
        const fightRows = nk.sqlQuery(
            "SELECT fight_id, status, EXTRACT(EPOCH FROM expires_at)*1000 AS expires_at_ms FROM log_economy.thien_dao_fight WHERE fight_id = $1::uuid AND character_id = $2::uuid",
            [runId, userId]
        );
        const fight = fightRows.length ? fightRows[0] : null;
        const expiresAt = Number(fight && fight.expires_at_ms);
        if (!fight || (active && (String(fight.status) !== "started"
            || !Number.isFinite(expiresAt) || expiresAt <= 0 || Date.now() >= expiresAt))) throw Error("RUN_INVALID");
        return { fight_id: String(fight.fight_id), status: String(fight.status), expires_at_ms: expiresAt };
    }
    if (mode !== "tribulation") throw Error("MODE_INVALID");
    const run=objects.profile && objects.profile.value.breakthrough;
    const startedAt=Number(run && run.started_at);
    if (!run || run.encounter_id!==runId || (active && (run.in_tribulation!==true
        || !Number.isFinite(startedAt) || startedAt<=0 || Date.now()>=startedAt+3600000))) throw Error("RUN_INVALID");
    return run;
}
function combatPouchWrite(row: any, collection: string, userId: string, value: any): nkruntime.StorageWriteRequest {
    return {collection,key:collection==="player_inventory"?"items":collection==="player_profiles"?"main":"active",userId,
        value,version:row?row.version:"*",permissionRead:0,permissionWrite:0};
}
function combatPouchCommit(ctx:nkruntime.Context,nk:nkruntime.Nakama,objects:any,
    pouch:any,phase:string,writes:nkruntime.StorageWriteRequest[],response:string):string {
    const character=characterContext(nk);
    if((ctx.env?.MULTI_SERVER_ENABLED==='true'&&!character)||(character&&character.accountId!==ctx.userId))
        throw Error("ECONOMY_SCOPE_REQUIRED");
    const scope=character?character.serverId+':g'+character.generation:'legacy';
    const profile=writes.find(row=>row.collection==="player_profiles")||objects.profile;
    if(!profile||!profile.version)throw Error("PROFILE_VERSION_CONFLICT");
    const extras=writes.filter(row=>row.collection!=="player_profiles").map(row=>({
        collection:row.collection,key:row.key,expected_version:row.version,value:row.value
    }));
    const command={run_id:pouch.run_id,mode:pouch.mode,phase,
        report:phase==="reserve"?null:{current:pouch.current,events:pouch.events}};
    const request=pouch.mode+':'+pouch.run_id+':'+phase;
    const rows=nk.sqlQuery("SELECT log_economy.commit_profile_operation($1::uuid,$2,'combat_pouch',encode(sha256(convert_to($3::text,'UTF8')),'hex'),$4::jsonb,$5,$6::jsonb,$7::jsonb,$8::jsonb) AS result",
        [ctx.userId,scope,request,JSON.stringify(command),profile.version,JSON.stringify(profile.value),response,JSON.stringify(extras)]);
    const receipt=rows.length===1?parseJsonb(rows[0].result):null;
    if(!receipt||receipt.success!==true
        ||(phase.startsWith("checkpoint-")
            ? receipt.closed!==false
            : !Array.isArray(receipt.inventory)))
        throw Error("POUCH_RECEIPT_INVALID");
    if(phase==="reserve"&&(receipt.pouch?.run_id!==pouch.run_id||receipt.pouch?.mode!==pouch.mode))
        throw Error("POUCH_RECEIPT_INVALID");
    return JSON.stringify(receipt);
}
function combatPouchReady(nk: nkruntime.Nakama, userId: string, runId: string, allowForfeited = false): boolean {
    const rows=nk.storageRead([{collection:"player_combat_items",key:"active",userId}]);
    return rows.length===1 && rows[0].value.run_id===runId && rows[0].value.closed===true
        && (rows[0].value.valid===true || allowForfeited);
}
const prepareCombatItems: nkruntime.RpcFunction = (ctx,_logger,nk,payload): string => {
    let runId:any="", mode:any="";
    try {
        const req=JSON.parse(payload||"{}"); runId=req.run_id; mode=req.mode;
        if (typeof runId!=="string" || !runId || runId.length>128) throw Error("RUN_INVALID");
        const objects=combatPouchObjects(nk,ctx.userId);
        const run=combatPouchRun(objects,mode,runId,true,nk,ctx.userId);
        if ((mode==="ruins" || mode==="trial_tower") && run.phase!=="countdown") throw Error("RUN_INVALID");
        if (!objects.inventory) throw Error("INVENTORY_MISSING");
        if (objects.pouch && objects.pouch.value.run_id===runId) {
            const pouch=objects.pouch.value;
            if (pouch.closed || !pouch.valid) throw Error("POUCH_CLOSED");
            return JSON.stringify({success:true,pouch,inventory:objects.inventory.value.items});
        }
        if (objects.pouch && !objects.pouch.value.closed) throw Error("POUCH_RECOVERY_REQUIRED");
        const inventory=objects.inventory.value, items=inventory.items;
        if (!Array.isArray(items)) throw Error("INVENTORY_INVALID");
        const snapshot: any = {};
        for (const entry of items) {
            if (!entry || typeof entry.item_id!=="string" || entry.instance_id) continue;
            const rows=nk.sqlQuery("SELECT attributes FROM game_items WHERE id=$1",[entry.item_id]);
            if (!rows.length) continue;
            const attrs=talismanJsonObject(rows[0].attributes), effect=talismanJsonObject(attrs.effect);
            if (attrs.enabled===false || attrs.use_action!=="use_consumable" || effect.context!=="combat" || COMBAT_POUCH_KINDS.indexOf(effect.kind)<0) continue;
            if (["ruins", "trial_tower", "thien_dao"].indexOf(mode)>=0 && effect.kind==="revive") continue;
            if (Array.isArray(effect.modes) && effect.modes.indexOf(mode)<0) continue;
            if (!Number.isSafeInteger(entry.quantity) || entry.quantity<0) throw Error("INVENTORY_INVALID");
            if (!Number.isFinite(effect.value) || effect.value<=0 || !Number.isFinite(effect.cooldown) || effect.cooldown<0
                || !Number.isFinite(Number(effect.duration||0)) || Number(effect.duration||0)<0) throw Error("ITEM_CONFIG_INVALID");
            if (entry.quantity>0) {
                const initial=entry.quantity+(snapshot[entry.item_id]?snapshot[entry.item_id].initial:0);
                if (!Number.isSafeInteger(initial)) throw Error("INVENTORY_INVALID");
                snapshot[entry.item_id]={initial,effect:JSON.parse(JSON.stringify(effect))};
            }
        }
        const pouch={version:2,run_id:runId,mode,items:snapshot,events:[],current:Object.keys(snapshot).reduce((out:any,id)=>{out[id]=snapshot[id].initial;return out;},{}),
            started_at_ms:Date.now(),closed:false,valid:true,inventory_revives:0};
        const writes=[combatPouchWrite(objects.pouch,"player_combat_items",ctx.userId,pouch)];
        if (mode==="ruins" || mode==="trial_tower") {
            run.combat_items_protocol=1;
            writes.push(combatPouchWrite(objects.stage,"player_stage_runs",ctx.userId,run));
        }
        const response=JSON.stringify({success:true,pouch,inventory:inventory.items});
        if(ctx.env?.LOG_COMBAT_POUCH_LEDGER_ENABLED==='true'){
            if(ctx.env.LOG_ECONOMY_ENABLED!=='true')throw Error("ECONOMY_UNAVAILABLE");
            Object.assign(pouch,{ledger_backed:true});
            if(mode==="campaign")writes.push(combatPouchWrite(objects.stage,"player_stage_runs",ctx.userId,run));
            return combatPouchCommit(ctx,nk,objects,pouch,"reserve",writes,JSON.stringify({success:true,pouch,inventory:inventory.items}));
        }
        nk.storageWrite(writes);
        return response;
    } catch(error) {
        const code=String(error.message||error);
        return JSON.stringify({success:false,code,message:"Cannot prepare combat items: "+code});
    }
};
function combatPouchCanonicalJson(input: unknown): string {
    if (typeof economyCampaignJsonIdentity === "function") return economyCampaignJsonIdentity(input);
    const normalize = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(normalize);
        if (value !== null && typeof value === "object") {
            const sorted: Record<string, unknown> = Object.create(null);
            for (const key of Object.keys(value).sort()) sorted[key] = normalize((value as Record<string, unknown>)[key]);
            return sorted;
        }
        return value;
    };
    return JSON.stringify(normalize(input));
}
function combatPouchValidate(pouch: any, req: any): void {
    if (!req.current || typeof req.current!=="object" || Array.isArray(req.current) || !Array.isArray(req.events) || req.events.length>20000) throw Error("ITEM_REPORT_INVALID");
    const keys=Object.keys(pouch.items).sort(), supplied=Object.keys(req.current).sort();
    if (JSON.stringify(keys)!==JSON.stringify(supplied)) throw Error("ITEM_KEYS_MISMATCH");
    const used:any={}, last:any={}; let previous=0, revives=0;
    if (req.events.length<pouch.events.length) throw Error("ITEM_JOURNAL_ROLLBACK");
    for (let i=0;i<req.events.length;i++) {
        const event=req.events[i];
        if (!event || event.seq!==i+1 || typeof event.item_id!=="string" || !Object.prototype.hasOwnProperty.call(pouch.items,event.item_id)
            || !Number.isSafeInteger(event.t_ms) || event.t_ms<previous || event.t_ms>14400000) throw Error("ITEM_EVENT_INVALID");
        if (i<pouch.events.length && combatPouchCanonicalJson(event)!==combatPouchCanonicalJson(pouch.events[i]))
            throw Error("ITEM_JOURNAL_CHANGED");
        const effect=pouch.items[event.item_id].effect;
        if (last[event.item_id]!==undefined && event.t_ms-last[event.item_id]<effect.cooldown*1000) throw Error("ITEM_COOLDOWN");
        last[event.item_id]=event.t_ms; previous=event.t_ms;
        used[event.item_id]=(used[event.item_id]||0)+1;
        if (effect.kind==="revive" && ++revives>1) throw Error("ITEM_REVIVE_LIMIT");
    }
    // Reject impossible accelerated journals, while supporting the existing 3x simulation
    // with bounded clock-drift / NTP slack (3.05x + 15s simulation = 5s wall at 3x).
    const elapsedMs=Math.max(0,Date.now()-Number(pouch.started_at_ms||0));
    if (previous>Math.ceil(elapsedMs*3.05)+15000) throw Error("ITEM_TIME_INVALID");
    for (const id of keys) {
        const current=req.current[id], initial=pouch.items[id].initial, count=used[id]||0;
        if (!Number.isSafeInteger(current) || current<0 || count>initial || current!==initial-count) throw Error("ITEM_BALANCE_MISMATCH");
    }
}
const settleCombatItems: nkruntime.RpcFunction = (ctx,_logger,nk,payload): string => {
    let objects:any, pouch:any;
    try {
        const req=JSON.parse(payload||"{}"); objects=combatPouchObjects(nk,ctx.userId);
        pouch=objects.pouch && objects.pouch.value;
        if (!pouch || req.run_id!==pouch.run_id || req.mode!==pouch.mode) throw Error("POUCH_IDENTITY_MISMATCH");
        if (typeof req.close!=="boolean") throw Error("ITEM_REPORT_INVALID");
        const report=combatPouchCanonicalJson({current:req.current,events:req.events});
        if (pouch.closed) {
            let storedFinal="";
            if (typeof pouch.final_report==="string") {
                try { storedFinal=combatPouchCanonicalJson(JSON.parse(pouch.final_report)); }
                catch(_) { storedFinal=pouch.final_report; }
            }
            if (!pouch.valid || storedFinal!==report || req.close!==true) throw Error("ITEM_FINAL_CONFLICT");
            return JSON.stringify({success:true,duplicate:true,inventory:objects.inventory.value.items});
        }
        if (!pouch.valid) throw Error("ITEM_RESULT_REJECTED");
        // Fresh login ends tribulation, ruins and legacy campaign participation before
        // journal replay. Ledger escrow can no longer pass the active-run
        // guard; return a terminal domain code before mutating or refunding it.
        // The caller may then forfeit that exact pouch without granting items.
        if (pouch.mode==="tribulation" || ((pouch.mode==="campaign" || pouch.mode==="ruins") && pouch.ledger_backed===true)) {
            try { combatPouchRun(objects,pouch.mode,pouch.run_id,true,nk,ctx.userId); }
            catch(error) {
                if (String(error.message||error)!=="RUN_INVALID") throw error;
                return JSON.stringify({success:false,code:"ITEM_RUN_INVALID",
                    message:"Combat has ended; forfeit its reserved item pouch before starting again"});
            }
        }
        combatPouchValidate(pouch,req);
        const addedRevives=req.events.filter((e:any)=>pouch.items[e.item_id].effect.kind==="revive").length-pouch.inventory_revives;
        const run=combatPouchRun(objects,pouch.mode,pouch.run_id,false,nk,ctx.userId);
        if (addedRevives>0 && Number(run.item_revives||0)+addedRevives>1) throw Error("ITEM_REVIVE_LIMIT");
        run.item_revives=Number(run.item_revives||0)+addedRevives;
        pouch.inventory_revives+=addedRevives;
        // Validate the entire immutable prefix first. Only charge its new suffix.
        const incremental=pouch.version===2;
        const changed=req.events.length>pouch.events.length;
        if (incremental && !changed && !req.close)
            return JSON.stringify({success:true,closed:false});
        if (incremental && changed) {
            for (const id of Object.keys(pouch.items)) {
                const delta=pouch.current[id]-req.current[id];
                if (delta>0 && !talismanRemoveItems(objects.inventory.value.items,id,delta))
                    throw Error("ITEM_INVENTORY_CHANGED");
            }
        }
        pouch.events=req.events; pouch.current=req.current;
        const writes=[combatPouchWrite(objects.pouch,"player_combat_items",ctx.userId,pouch)];
        if (pouch.mode==="campaign" || pouch.mode==="ruins" || pouch.mode==="trial_tower") writes.push(combatPouchWrite(objects.stage,"player_stage_runs",ctx.userId,run));
        else if (pouch.mode==="tribulation") writes.push(combatPouchWrite(objects.profile,"player_profiles",ctx.userId,objects.profile.value));
        if (incremental && (changed || req.close))
            writes.push(combatPouchWrite(objects.inventory,"player_inventory",ctx.userId,objects.inventory.value));
        if (incremental && req.close) {
            pouch.closed=true;
            pouch.final_report=report;
        } else if (req.close) {
            const inventory=objects.inventory.value;
            for (const id of Object.keys(pouch.items)) {
                const amount=pouch.items[id].initial-req.events.filter((e:any)=>e.item_id===id).length;
                if (amount>0 && !serverGrantInventoryItem(nk,inventory.items,id,amount)) throw Error("POUCH_REFUND_FAILED");
            }
            pouch.closed=true; pouch.final_report=report;
            writes.push(combatPouchWrite(objects.inventory,"player_inventory",ctx.userId,inventory));
        }
        if(pouch.ledger_backed===true){
            const phase=req.close?"close":"checkpoint-"+req.events.length;
            return combatPouchCommit(ctx,nk,objects,pouch,phase,writes,
                req.close
                    ? JSON.stringify({success:true,inventory:objects.inventory.value.items,closed:true})
                    : JSON.stringify({success:true,closed:false}));
        }
        nk.storageWrite(writes);
        return req.close
            ? JSON.stringify({success:true,inventory:objects.inventory.value.items,closed:true})
            : JSON.stringify({success:true,closed:false});
    } catch(error) {
        const code=String(error.message||error);
        const invalidate=Boolean(pouch && !pouch.closed && code.startsWith("ITEM_") && code!=="ITEM_REFUND_FAILED" && code!=="ITEM_INVENTORY_CHANGED" && objects && objects.pouch);
        // A malformed report can never be corrected later to obtain a valid result.
        if (invalidate) {
            pouch.valid=false;
            try {nk.storageWrite([combatPouchWrite(objects.pouch,"player_combat_items",ctx.userId,pouch)]);} catch(_) {}
        }
        return JSON.stringify({success:false,code,message:"Combat item reconciliation failed: "+code});
    }
};
const forfeitCombatItems: nkruntime.RpcFunction = (ctx,_logger,nk,payload): string => {
    try {
        const req=JSON.parse(payload||"{}"), objects=combatPouchObjects(nk,ctx.userId), pouch=objects.pouch && objects.pouch.value;
        // A superseded journal has nothing to forfeit once the server pouch is closed.
        // Only acknowledge cleanup here. Settlement still requires the exact final report.
        if (!pouch || pouch.closed===true) return JSON.stringify({success:true});
        if (req.run_id && req.run_id!==pouch.run_id) throw Error("POUCH_IDENTITY_MISMATCH");
        if (!pouch.closed) {
            pouch.closed=true;pouch.valid=false;
            const writes=[combatPouchWrite(objects.pouch,"player_combat_items",ctx.userId,pouch)];
            // Pre-cutover escrow only. Never trust client counts on abandonment.
            if (pouch.version===1) {
                const inventory=objects.inventory.value;
                for (const id of Object.keys(pouch.items)) {
                    const amount=pouch.current[id];
                    if (!Number.isSafeInteger(amount) || amount<0 || amount>pouch.items[id].initial ||
                        (amount>0 && !serverGrantInventoryItem(nk,inventory.items,id,amount)))
                        throw Error("POUCH_REFUND_FAILED");
                }
                writes.push(combatPouchWrite(objects.inventory,"player_inventory",ctx.userId,inventory));
                if (pouch.ledger_backed===true)
                    return combatPouchCommit(ctx,nk,objects,pouch,"forfeit",writes,
                        JSON.stringify({success:true,closed:true,inventory:inventory.items}));
            }
            nk.storageWrite(writes);
        }
        return JSON.stringify({success:true});
    } catch(error){
        const code=String(error.message||error);
        return JSON.stringify({success:false,code,message:code});
    }
};
