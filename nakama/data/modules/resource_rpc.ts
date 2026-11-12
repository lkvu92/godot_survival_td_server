function parseJsonObject(value: any): any {
    const parsed = parseJsonb(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function staminaConfigValue(value:any):any {
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('CONFIG_INVALID: stamina');
    for(const key of ['stamina_max','stamina_storage_max','stamina_purchase_amount','stamina_regen_interval_sec'])
        if(!Number.isSafeInteger(value[key])||value[key]<1)throw Error('CONFIG_INVALID: '+key);
    for(const key of ['stamina_regen_amount','stamina_ad_reward'])
        if(!Number.isSafeInteger(value[key])||value[key]<0)throw Error('CONFIG_INVALID: '+key);
    if(value.stamina_storage_max<value.stamina_max||!Array.isArray(value.stamina_purchase_prices)||!value.stamina_purchase_prices.length||
        value.stamina_purchase_prices.some((price:any)=>!Number.isSafeInteger(price)||price<1))throw Error('CONFIG_INVALID: stamina limits/prices');
    return value;
}
function staminaConfig(nk:nkruntime.Nakama):any {return staminaConfigValue(getActiveRemoteConfig(nk).config.system);}
function staminaMax(nk: nkruntime.Nakama): number {return staminaConfig(nk).stamina_max;}
function staminaStorageMax(nk: nkruntime.Nakama): number {return staminaConfig(nk).stamina_storage_max;}
function staminaClamp(nk: nkruntime.Nakama, value: number): number {
    return Math.max(0, Math.min(staminaStorageMax(nk), Number(value) || 0));
}

const ELEMENT_ENLIGHTENMENT_CHARM_ID = "element_enlightenment_charm";

function upgradeCharmMultiplier(nk: nkruntime.Nakama, itemId: string, context: string): number {
    const rows = nk.sqlQuery("SELECT attributes FROM game_items WHERE id = $1", [itemId]);
    if (rows.length === 0) return 1.0;
    const attrs = parseJsonObject(rows[0].attributes);
    if (String(attrs.upgrade_context || "") !== context) return 1.0;
    return Math.max(1.0, Number(attrs.success_rate_multiplier || 1.0));
}

const upgradeElement: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    let req: Record<string, unknown>;
    try { req = srObject(JSON.parse(payload || "{}")); } catch (_) { return JSON.stringify({success:false,message:"Invalid JSON"}); }
    const element = String(req.element || ""), useCharm = req.use_charm === true;
    const requestId = String(req.request_id || "");
    if (requestId && !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return JSON.stringify({success:false,message:"Invalid request_id"});
    const receiptRef = {collection:"player_item_requests",key:"element:"+requestId,userId:ctx.userId};
    if (requestId) {
        const receipts = nk.storageRead([receiptRef]);
        if (receipts.length) {
            const receipt = parseJsonObject(receipts[0].value);
            if (receipt.element !== element || receipt.use_charm !== useCharm) return JSON.stringify({success:false,message:"request_id đã dùng cho thao tác khác"});
            return JSON.stringify(Object.assign({},receipt.result,{duplicate:true}));
        }
    }
    let root: SpiritRoot | undefined;
    try { root = srCurrentRoots(nk).find(row => row.id === element); }
    catch (_) { return JSON.stringify({success:false,message:"Cấu hình linh căn chưa sẵn sàng"}); }
    if (!root || !root.active) return JSON.stringify({success:false,message:"Linh căn không hợp lệ hoặc đã tắt",root});
    const stored = nk.storageRead([
        {collection:"player_profiles",key:"main",userId:ctx.userId},
        {collection:"player_inventory",key:"items",userId:ctx.userId}
    ]);
    const profileObject = stored.find(entry => entry.collection === "player_profiles");
    const inventoryObject = stored.find(entry => entry.collection === "player_inventory");
    if (!profileObject || !inventoryObject) return JSON.stringify({success:false,message:"Player profile is incomplete",root});
    const profile = parseJsonObject(profileObject.value), inventory = parseJsonObject(inventoryObject.value);
    const elements = parseJsonObject(profile.elements), resources = parseJsonObject(profile.resources);
    const level = Number(elements[element] || 0);
    if (!Number.isInteger(level) || level < 0) return JSON.stringify({success:false,message:"Cấp linh căn không hợp lệ",root});
    if (level >= root.max_level) return JSON.stringify({success:false,message:"Element is already max level",root});
    const target = root.levels[level];
    const materials = target.materials.slice();
    if (useCharm) materials.push({item_id:ELEMENT_ENLIGHTENMENT_CHARM_ID,quantity:"1"});
    const items = Array.isArray(inventory.items) ? inventory.items : [];
    const goldCost = Number(target.gold_cost), gold = Number(resources.gold || 0);
    if (!Number.isSafeInteger(gold) || gold < goldCost) return JSON.stringify({success:false,message:"Not enough gold",root});
    for (const material of materials) {
        const owned = items.filter(item => item && item.item_id === material.item_id)
            .reduce((sum: number,item: {quantity: number}) => sum + Math.max(0,Number(item.quantity || 0)),0);
        if (!Number.isSafeInteger(owned) || owned < Number(material.quantity)) return JSON.stringify({success:false,message:"Thiếu nguyên liệu: " + material.item_id,root});
    }
    resources.gold = gold - goldCost;
    for (const material of materials) {
        let remaining = Number(material.quantity);
        for (let i = items.length - 1; i >= 0 && remaining > 0; i--) {
            const item = items[i];
            if (!item || item.item_id !== material.item_id) continue;
            const taken = Math.min(remaining,Math.max(0,Number(item.quantity || 0)));
            item.quantity = Number(item.quantity || 0) - taken; remaining -= taken;
            if (item.quantity <= 0) items.splice(i,1);
        }
    }
    const effectiveRate = Math.min(1, target.success_rate_bps / 10000 * (useCharm ? upgradeCharmMultiplier(nk,ELEMENT_ENLIGHTENMENT_CHARM_ID,"element") : 1));
    const success = Math.random() < effectiveRate;
    if (success) elements[element] = level + 1;
    profile.elements = elements; profile.resources = resources; inventory.items = items;
    const result = {success,attempted:true,consumed:true,charm_consumed:useCharm,success_rate:effectiveRate*100,
        new_level:Number(elements[element] || level),element,profile,inventory,root,
        message:success?"Element upgraded":"Element upgrade failed"};
    const writes: nkruntime.StorageWriteRequest[] = [
        {collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,permissionRead:1,permissionWrite:0,version:profileObject.version},
        {collection:"player_inventory",key:"items",userId:ctx.userId,value:inventory,permissionRead:1,permissionWrite:0,version:inventoryObject.version}
    ];
    if (requestId) writes.push(Object.assign({},receiptRef,{value:{element,use_charm:useCharm,result},permissionRead:0,permissionWrite:0,version:"*"}));
    try { nk.storageWrite(writes); }
    catch (_) { return JSON.stringify({success:false,message:"Dữ liệu đã thay đổi, hãy tải lại trước khi thử tiếp",root}); }
    if (success) eventRecord(nk,ctx.userId,"element_upgrade",1,{element},`${element}:${level+1}`);
    return JSON.stringify(result);
};

// Shared by the generic spend RPC and server-authoritative purchases.
function debitResource(profile: any, resourceId: string, amount: number): any {
    if (resourceId !== "gold" && resourceId !== "gems") {
        return { success: false, message: "Unsupported currency" };
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
        return { success: false, message: "Invalid amount" };
    }

    const resources = parseJsonObject(profile.resources);
    const current = Number(resources[resourceId] || 0);
    if (!Number.isSafeInteger(current) || current < amount) {
        return {
            success: false,
            message: `Not enough ${resourceId} (have ${current}, need ${amount})`
        };
    }

    resources[resourceId] = current - amount;
    profile.resources = resources;
    return { success: true, remaining: resources[resourceId] };
}

const spendResource: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    const req = JSON.parse(payload || "{}");
    const resourceId = String(req.resource_id || "");
    const amount = Number(req.amount || 0);
    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId }
    ]);
    if (stored.length === 0) {
        return JSON.stringify({ success: false, message: "No profile found" });
    }

    const profile = stored[0].value;
    const debit = debitResource(profile, resourceId, amount);
    if (!debit.success) return JSON.stringify(debit);

    nk.storageWrite([{
        collection: "player_profiles", key: "main",
        userId: ctx.userId, value: profile,
        permissionRead: 1, permissionWrite: 0,
        version: stored[0].version
    }]);
    return JSON.stringify(debit);
};

const purchaseStamina: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string => {
    const config=staminaConfig(nk);
    const staminaAmount=config.stamina_purchase_amount, prices=config.stamina_purchase_prices;
    const today = new Date().toISOString().slice(0, 10);
    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId }
    ]);
    if (stored.length === 0) {
        return JSON.stringify({ success: false, message: "No profile found" });
    }
    const profileObject = stored[0];
    const profile = parseJsonObject(profileObject.value);
    const purchaseDay = String(profile.stamina_purchase_day || "");
    const purchasesToday = purchaseDay === today
        ? Math.max(0, Math.min(prices.length, Number(profile.stamina_purchases_today || 0)))
        : 0;
    if (purchasesToday >= prices.length) {
        return JSON.stringify({
            success: false,
            message: "Daily stamina purchase limit reached",
            purchases_today: purchasesToday
        });
    }
    if (staminaClamp(nk, profile.stamina) >= staminaStorageMax(nk)) return JSON.stringify({ success: false, message: "Stamina storage is already full" });
    const gemCost = prices[purchasesToday];
    const debit = debitResource(profile, "gems", gemCost);
    if (!debit.success) {
        return JSON.stringify({
            success: false,
            message: debit.message,
            gem_cost: gemCost,
            purchases_today: purchasesToday,
            gems: Number(parseJsonObject(profile.resources).gems || 0)
        });
    }
    const currentStamina = staminaClamp(nk, profile.stamina);
    const staminaAdded = Math.max(0, Math.min(staminaAmount, staminaStorageMax(nk) - currentStamina));
    profile.stamina = currentStamina + staminaAdded;
    profile.stamina_purchase_day = today;
    profile.stamina_purchases_today = purchasesToday + 1;
    nk.storageWrite([{
        collection: "player_profiles", key: "main", userId: ctx.userId,
        value: profile, permissionRead: 1, permissionWrite: 0,
        version: profileObject.version
    }]);
    return JSON.stringify({
        success: true,
        stamina_added: staminaAdded,
        stamina: profile.stamina,
        gems: debit.remaining,
        gem_cost: gemCost,
        purchases_today: purchasesToday + 1,
        purchases_remaining: prices.length - purchasesToday - 1,
        purchase_day: today
    });
};

const purchaseHero: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    const req = JSON.parse(payload || "{}");
    const heroId = String(req.hero_id || "");
    const currencyId = String(req.currency_id || "");
    if (!heroId || (currencyId !== "gold" && currencyId !== "gems")) {
        return JSON.stringify({ success: false, message: "Invalid purchase request" });
    }

    const rows = nk.sqlQuery(
        "SELECT id, display_name, price, require FROM game_heroes WHERE id = $1",
        [heroId]
    );
    if (rows.length === 0) {
        return JSON.stringify({ success: false, message: "Hero does not exist" });
    }

    const hero = rows[0];
    const price = parseJsonObject(hero.price);
    const requirement = parseJsonObject(hero.require);
    const cost = Number(price[currencyId] || 0);
    const isFree = Number(price.gold || 0) <= 0 && Number(price.gems || 0) <= 0;
    if (!isFree && (!Number.isSafeInteger(cost) || cost <= 0)) {
        return JSON.stringify({ success: false, message: "Hero is not sold for this currency" });
    }

    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_heroes", key: "states", userId: ctx.userId }
    ]);
    let profileObject: nkruntime.StorageObject | null = null;
    let heroesObject: nkruntime.StorageObject | null = null;
    for (const object of stored) {
        if (object.collection === "player_profiles") profileObject = object;
        if (object.collection === "player_heroes") heroesObject = object;
    }
    if (!profileObject || !heroesObject) {
        return JSON.stringify({ success: false, message: "Player profile is incomplete" });
    }

    const profile = parseJsonObject(profileObject.value);
    const heroesData = parseJsonObject(heroesObject.value);
    const heroes = Array.isArray(heroesData.heroes) ? heroesData.heroes : [];
    const state = heroes.find((entry: any) => entry && String(entry.hero_id || "") === heroId);
    if (!state) {
        return JSON.stringify({ success: false, message: "Hero state is missing" });
    }
    if (state.owned === true) {
        return JSON.stringify({ success: false, message: "Hero is already owned" });
    }

    const requiredLevel = Math.max(1, Number(requirement.level || 1));
    const requiredVip = Math.max(0, Number(requirement.vip || 0));
    const playerLevel = Math.max(1, Number(profile.level || 1));
    const playerVip = readVipProgress(nk, ctx.userId, monetizationMode(ctx)).level;
    // VIP 0 disables the VIP alternative; it must not unlock every hero.
    const requirementMet = playerLevel >= requiredLevel ||
        (requiredVip > 0 && playerVip >= requiredVip);
    if (!requirementMet) {
        return JSON.stringify({
            success: false,
            message: `Requires level ${requiredLevel}` +
                (requiredVip > 0 ? ` or VIP ${requiredVip}` : "")
        });
    }

    let debit: any = {
        success: true,
        remaining: Number(parseJsonObject(profile.resources)[currencyId] || 0)
    };
    if (!isFree) {
        debit = debitResource(profile, currencyId, cost);
        if (!debit.success) return JSON.stringify(debit);
    }
    state.owned = true;

    // A single storageWrite makes resource debit and ownership one transaction.
    nk.storageWrite([
        {
            collection: "player_profiles", key: "main", userId: ctx.userId,
            value: profile, permissionRead: 1, permissionWrite: 0,
            version: profileObject.version
        },
        {
            collection: "player_heroes", key: "states", userId: ctx.userId,
            value: { heroes }, permissionRead: 1, permissionWrite: 0,
            version: heroesObject.version
        }
    ]);

    logger.info("Hero purchased user=%s hero=%s currency=%s cost=%d", ctx.userId, heroId, currencyId, isFree ? 0 : cost);
    return JSON.stringify({
        success: true,
        message: `Unlocked ${String(hero.display_name || heroId)}`,
        hero_id: heroId,
        currency_id: currencyId,
        cost: isFree ? 0 : cost,
        remaining: debit.remaining
    });
};

const startStage: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({ success: false, message: "Invalid JSON" }); }
    const stageId = String(req.stage_id || "");
    const levelId = String(req.level_id || "");
    if (!stageId || !levelId) return JSON.stringify({ success: false, message: "Invalid stage" });
    const stored = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (stored.length === 0) return JSON.stringify({ success: false, message: "Player profile is incomplete" });
    const profile = parseJsonObject(stored[0].value);
    const stageRequirement = nk.sqlQuery("SELECT stage_rules FROM game_stages WHERE id=$1", [stageId]);
    if (stageRequirement.length) {
        const rules = parseJsonObject(stageRequirement[0].stage_rules);
        if (rules.required_user_level !== undefined) {
            const required = Number(rules.required_user_level);
            if (!Number.isSafeInteger(required) || required < 1 || required > progressionMaxUserLevel(nk)) return JSON.stringify({success:false,code:"STAGE_CONFIG_INVALID",message:"Invalid stage level requirement"});
            const current = Math.max(1,Number(profile.level || 1));
            if (current < required) return JSON.stringify({success:false,code:"STAGE_LEVEL_REQUIRED",required_level:required,current_level:current,message:"Requires player level " + required});
        }
    }
    const sweepBlock = sweepCombatError(profile);
    if (sweepBlock) return JSON.stringify(sweepBlock);
    if(req.combat_items_protocol!==1)return JSON.stringify({success:false,code:"CLIENT_UPDATE_REQUIRED",message:"Update client for combat item reconciliation"});
    if ((profile.breakthrough || {}).in_tribulation === true) return JSON.stringify({success:false,code:'COMBAT_ACTIVE',message:'Tribulation is active'});
    const existingRuns=nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}]);
    if(existingRuns.length&&existingRuns[0].value.status==='active'&&Number(existingRuns[0].value.expires_at_ms)>Date.now()){
        const run=existingRuns[0].value;
        if(typeof req.request_id==='string'&&req.request_id===run.start_request_id&&run.stage_id===stageId&&run.difficulty_id===levelId)return JSON.stringify({success:true,run_id:run.run_id,encounter_plan:run.encounter_plan||null,talisman:run.talisman,than_luan_snapshot:run.than_luan_snapshot,stamina_cost:0,stamina_remaining:profile.stamina});
        return JSON.stringify({success:false,code:'COMBAT_ACTIVE',message:'Combat is active'});
    }
    const pendingPouches=nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}]);
    if(pendingPouches.length&&!pendingPouches[0].value.closed)return JSON.stringify({success:false,code:"POUCH_RECOVERY_REQUIRED",message:"Reconcile the previous item pouch first"});
    if(stageRequirement.length&&Number(parseJsonObject(stageRequirement[0].stage_rules).stage_designer_version)===1&&req.stage_plan_version!==1)return JSON.stringify({success:false,code:'CLIENT_UPDATE_REQUIRED',message:'Update client for Stage Designer'});
    if(stageRequirement.length&&Number(parseJsonObject(stageRequirement[0].stage_rules).stage_designer_version)===1&&req.enemy_catalog_version!==enemyCatalogVersion(nk))return JSON.stringify({success:false,code:409,reason:'CONFIG_UPDATED',message:'Content changed; reload before entering stage'});
    if(stageId==='stage_0_admin_test'||stageId==='stage_0_admin_performance') {
        if(levelId!=='normal')return JSON.stringify({success:false,code:'INVALID_STAGE_LEVEL'});
        const allowed=nk.sqlQuery("SELECT 1 FROM users WHERE id=$1::UUID AND LOWER(email) IN (LOWER($2),LOWER($3)) AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0 LIMIT 1",[ctx.userId,'lkvu92@gmail.com','lkvu921@gmail.com']);
        if(!allowed.length)return JSON.stringify({success:false,code:'FORBIDDEN'});
        const state=talismanCreateStageRun(nk,ctx.userId,stageId,levelId);
        state.run.combat_items_protocol=1;
        profile.activity={type:'combat',activity_id:state.run.run_id};
        nk.storageWrite([{collection:'player_profiles',key:'main',userId:ctx.userId,value:profile,version:stored[0].version,permissionRead:1,permissionWrite:0},{collection:'player_stage_runs',key:'active',userId:ctx.userId,value:state.run,version:state.version,permissionRead:1,permissionWrite:0}]);
        return JSON.stringify({success:true,run_id:state.run.run_id,than_luan_snapshot:state.run.than_luan_snapshot,stamina_cost:0,stamina_remaining:profile.stamina});
    }
    // A run must never charge stamina if its mandatory grading/reward rules
    // cannot also be used at settlement on this release.
    try{sweepConfig(nk);}catch(_error){return JSON.stringify({success:false,code:'SWEEP_CONFIG_INVALID',message:'Stage grading configuration is unavailable'});}
    // Migrate campaign completions produced before final-stage cross-arc
    // unlocking existed, before validating the requested stage.
    progressionReconcileCampaignUnlocks(nk, profile);
    progressionReconcileArcModes(nk, profile);
    if (typeof sweepReconcileStageGrades === "function") sweepReconcileStageGrades(profile);
    const unlock = (Array.isArray(profile.unlocked_stages) ? profile.unlocked_stages : [])
        .find((entry: any) => entry && String(entry.stage_id || entry) === stageId);
    const unlockedLevels = unlock && typeof unlock === "object" && Array.isArray(unlock.unlocked_levels)
        ? unlock.unlocked_levels : (unlock ? ["normal"] : []);
    if (!progressionArcModeAllowed(nk,profile,stageId,levelId)) return JSON.stringify({success:false,code:"ARC_MODE_LOCKED",message:"Clear the previous difficulty across this arc first"});
    if (unlockedLevels.indexOf(levelId) === -1) return JSON.stringify({ success: false, message: "Stage level is locked" });
    const rows = nk.sqlQuery("SELECT stamina_cost FROM game_stage_levels WHERE stage_id = $1 AND level_id = $2", [stageId, levelId]);
    if (rows.length === 0) return JSON.stringify({ success: false, message: "Unknown stage level" });
    const cost = Math.max(0, Number(rows[0].stamina_cost || 0));
    const stamina = Math.max(0, Number(profile.stamina || 0));
    if (stamina < cost) return JSON.stringify({ success: false, message: "Not enough stamina", stamina_cost: cost, stamina });
    profile.stamina = stamina - cost;
	const runState = talismanCreateStageRun(nk, ctx.userId, stageId, levelId);
    runState.run.combat_items_protocol=1;
    try {
        const plan=stageRequirement.length&&Number(parseJsonObject(stageRequirement[0].stage_rules).stage_designer_version)===1?campaignRunPlan(nk,stageId,levelId,runState.run.run_id):null;
        if(plan){if(plan.content_version!==runState.run.enemy_catalog_version||plan.content_version!==enemyCatalogVersion(nk))return JSON.stringify({success:false,code:'CONFIG_CHANGED',message:'Reload configuration'});runState.run.encounter_plan=plan;runState.run.max_stage_base_exp=plan.total_exp;}
        if(typeof req.request_id==='string'&&req.request_id.length<=128)runState.run.start_request_id=req.request_id;
    } catch(_error){return JSON.stringify({success:false,code:'STAGE_CONFIG_INVALID',message:'Cannot prepare stage plan'});}
	profile.activity={type:'combat',activity_id:runState.run.run_id};
	nk.storageWrite([
		{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
			permissionRead: 1, permissionWrite: 0, version: stored[0].version },
		{ collection: "player_stage_runs", key: "active", userId: ctx.userId, value: runState.run,
			permissionRead: 1, permissionWrite: 0, version: runState.version }
	]);
	if (cost > 0) eventRecord(nk, ctx.userId, "stamina_spent", cost,
		{ stage_id: stageId, difficulty_id: levelId }, String(runState.run.run_id));
	return JSON.stringify({ success: true, stamina_cost: cost, stamina_remaining: profile.stamina,
		run_id: runState.run.run_id, encounter_plan:runState.run.encounter_plan||null, than_luan_snapshot:runState.run.than_luan_snapshot, talisman: runState.run.talisman });
};
