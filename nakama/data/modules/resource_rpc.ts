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
function staminaConfig(nk:nkruntime.Nakama):any {
    const cached = (nk as any).__c277Catalog?.staminaCfg;
    if (cached) return cached;
    return staminaConfigValue(getActiveRemoteConfig(nk).config.system);
}
function staminaMax(nk: nkruntime.Nakama): number {
    const cached = (nk as any).__c277Catalog?.staminaCfg;
    if (cached) return cached.stamina_max;
    const read=(nk as any).__readStaminaLimits;return typeof read==='function'?read().stamina_max:staminaConfig(nk).stamina_max;
}
function staminaStorageMax(nk: nkruntime.Nakama): number {
    const cached = (nk as any).__c277Catalog?.staminaCfg;
    if (cached) return cached.stamina_storage_max;
    const read=(nk as any).__readStaminaLimits;return typeof read==='function'?read().stamina_storage_max:staminaConfig(nk).stamina_storage_max;
}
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

function economyElementBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyProfileCommand|null {
    if(!ctx.env||ctx.env.LOG_ECONOMY_ENABLED!=='true')return null;
    if(typeof payload!=='string'||payload.length>8192)throw Error('INVALID_PROFILE_COMMAND');
    let raw:unknown;
    try{raw=JSON.parse(payload||'{}');}catch(_error){throw Error('INVALID_PROFILE_COMMAND');}
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_PROFILE_COMMAND');
    const req=raw as Record<string,unknown>;
    if(typeof req.element!=='string'||!srValidId(req.element)
        ||req.use_charm!==undefined&&typeof req.use_charm!=='boolean')throw Error('INVALID_PROFILE_COMMAND');
    const operation=economyProfileBegin(ctx,nk,'upgrade_element',payload,{element:req.element,use_charm:req.use_charm===true});
    if(!operation||operation.prior!==null)return operation;
    const key='element:'+operation.requestId,prefix=operation.scope==='legacy'?'':operation.scope+':';
    if(operation.requestId.length<=64&&(prefix+key).length<=128){
        const rows=nk.storageRead([{collection:'player_item_requests',key,userId:ctx.userId}]);
        if(rows.length){
            const receipt=parseJsonObject(rows[0].value);
            if(typeof receipt.element!=='string'||typeof receipt.use_charm!=='boolean')throw Error('ELEMENT_RECEIPT_INVALID');
            if(receipt.element!==req.element||receipt.use_charm!==(req.use_charm===true))throw Error('OPERATION_CONFLICT');
            const result=receipt.result;
            if(!result||typeof result!=='object'||Array.isArray(result)||typeof result.success!=='boolean'
                ||result.attempted!==true||result.consumed!==true||result.element!==req.element
                ||result.charm_consumed!==(req.use_charm===true)||!Number.isSafeInteger(result.new_level)||result.new_level<0||result.new_level>100
                ||!result.profile||typeof result.profile!=='object'||Array.isArray(result.profile)
                ||!result.inventory||typeof result.inventory!=='object'||!Array.isArray(result.inventory.items))throw Error('ELEMENT_RECEIPT_INVALID');
            operation.prior=JSON.stringify(Object.assign({},result,{duplicate:true}));
        }
    }
    return operation;
}
const upgradeElement:nkruntime.RpcFunction=(ctx,_logger,nk,payload):string=>{
    const enabled=!!ctx.env&&ctx.env.LOG_ECONOMY_ENABLED==='true';
    let operation:EconomyProfileCommand|null=null;
    try{
        if(ctx.env&&ctx.env.LOG_EVENT_PROGRESS_ENABLED==='true'&&!enabled)throw Error('EVENT_PROGRESS_INVALID');
        if(enabled){
            operation=economyElementBegin(ctx,nk,payload);
            if(!operation)throw Error('ECONOMY_UNAVAILABLE');
            if(operation.prior!==null)return operation.prior;
        }
        const result=upgradeElementPlan(ctx,nk,payload,operation);
        if(operation&&JSON.parse(result).attempted!==true){
            const replay=economyElementBegin(ctx,nk,payload);
            if(replay&&replay.prior!==null)return replay.prior;
        }
        return result;
    }catch(error){
        if(!enabled&&(!ctx.env||ctx.env.LOG_EVENT_PROGRESS_ENABLED!=='true'))throw error;
        if(operation){
            try{
                const replay=economyElementBegin(ctx,nk,payload);
                if(replay&&replay.prior!==null)return replay.prior;
            }catch(replayError){return economyProfileError(replayError);}
        }
        return economyProfileError(error);
    }
};
function upgradeElementPlan(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,operation:EconomyProfileCommand|null):string {
    let req: Record<string, unknown>;
    try { req = srObject(JSON.parse(payload || "{}")); } catch (_) { return JSON.stringify({success:false,message:"Dữ liệu yêu cầu không hợp lệ"}); }
    const element = String(req.element || ""), useCharm = req.use_charm === true;
    const requestId = String(req.request_id || "");
    if (!operation && requestId && !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return JSON.stringify({success:false,message:"Mã yêu cầu không hợp lệ"});
    const receiptRef = {collection:"player_item_requests",key:"element:"+requestId,userId:ctx.userId};
    if (!operation && requestId) {
        const receipts = nk.storageRead([receiptRef]);
        if (receipts.length) {
            const receipt = parseJsonObject(receipts[0].value);
            if (receipt.element !== element || receipt.use_charm !== useCharm) return JSON.stringify({success:false,error_code:"REQUEST_ID_CONFLICT",message:"request_id đã dùng cho thao tác khác"});
            return JSON.stringify(Object.assign({},receipt.result,{duplicate:true}));
        }
    }
    let root: SpiritRoot | undefined;
    try { root = srCurrentRoots(nk).find(row => row.id === element); }
    catch (_) { return JSON.stringify({success:false,error_code:"ELEMENT_CONFIG_NOT_READY",message:"Cấu hình linh căn chưa sẵn sàng"}); }
    if (!root || !root.active) return JSON.stringify({success:false,error_code:"ELEMENT_INVALID",message:"Linh căn không hợp lệ hoặc đã tắt",root});
    const stored = nk.storageRead([
        {collection:"player_profiles",key:"main",userId:ctx.userId},
        {collection:"player_inventory",key:"items",userId:ctx.userId}
    ]);
    const profileObject = stored.find(entry => entry.collection === "player_profiles");
    const inventoryObject = stored.find(entry => entry.collection === "player_inventory");
    if (!profileObject || !inventoryObject) return JSON.stringify({success:false,error_code:"PROFILE_INCOMPLETE",message:"Hồ sơ người chơi chưa đầy đủ",root});
    const profile = parseJsonObject(profileObject.value), inventory = parseJsonObject(inventoryObject.value);
    // Native Storage may expose a host-backed map. Copy own keys into a plain
    // JS data map before defining literal root IDs (including __proto__).
    const elements = Object.assign(Object.create(null),parseJsonObject(profile.elements)), resources = parseJsonObject(profile.resources);
    const level = Number(Object.prototype.hasOwnProperty.call(elements,element)?elements[element]:0);
    if (!Number.isInteger(level) || level < 0) return JSON.stringify({success:false,error_code:"ELEMENT_LEVEL_INVALID",message:"Cấp linh căn không hợp lệ",root});
    if (level >= root.max_level) return JSON.stringify({success:false,error_code:"ELEMENT_MAX_LEVEL",message:"Linh căn đã đạt cấp tối đa",root});
    const target = root.levels[level];
    const materials = target.materials.slice();
    if (useCharm) materials.push({item_id:ELEMENT_ENLIGHTENMENT_CHARM_ID,quantity:"1"});
    const items = Array.isArray(inventory.items) ? inventory.items : [];
    const goldCost = Number(target.gold_cost), gold = Number(resources.gold || 0);
    if (!Number.isSafeInteger(gold) || gold < goldCost) return JSON.stringify({success:false,error_code:"INSUFFICIENT_GOLD",error_params:{gold:goldCost},message:"Không đủ Vàng",root});
    for (const material of materials) {
        const owned = items.filter(item => item && item.item_id === material.item_id)
            .reduce((sum: number,item: {quantity: number}) => sum + Math.max(0,Number(item.quantity || 0)),0);
        if (!Number.isSafeInteger(owned) || owned < Number(material.quantity)) return JSON.stringify({success:false,error_code:"MISSING_MATERIAL_QTY",error_params:{item_id:String(material.item_id),qty:Number(material.quantity)},message:"Thiếu nguyên liệu: " + material.item_id,root});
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
    if(operation&&(!Number.isFinite(effectiveRate)||effectiveRate<0||effectiveRate>1))throw Error('ELEMENT_CONFIG_INVALID');
    const success = Math.random() < effectiveRate;
    if (success) Object.defineProperty(elements,element,{value:level+1,writable:true,enumerable:true,configurable:true});
    profile.elements = elements; profile.resources = resources; inventory.items = items;
    const result = {success,attempted:true,consumed:true,charm_consumed:useCharm,success_rate:effectiveRate*100,
        previous_level:level,new_level:success?level+1:level,element,profile,inventory,root,
        message:success?"Nâng cấp Linh Căn thành công!":"Nâng cấp Linh Căn thất bại!"};
    if(operation){
        if(ctx.env&&ctx.env.LOG_EVENT_PROGRESS_ENABLED==='true')
            operation.eventProgress=[{type:'element_upgrade',amount:success?1:0,context:{element}}];
        const committed=economyProfileCommit(ctx,nk,operation,profileObject.version,profile,result,
            [{collection:'player_inventory',expected_version:inventoryObject.version,value:inventory}]);
        if(success&&typeof writePlayerLeaderboardRecords==='function'){
            try{writePlayerLeaderboardRecords(nk,ctx.userId,profile,String(profile.display_name||''),true,1);}catch(_lbErr){}
        }
        return committed;
    }
    const writes: nkruntime.StorageWriteRequest[] = [
        {collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,permissionRead:1,permissionWrite:0,version:profileObject.version},
        {collection:"player_inventory",key:"items",userId:ctx.userId,value:inventory,permissionRead:1,permissionWrite:0,version:inventoryObject.version}
    ];
    if (requestId) writes.push(Object.assign({},receiptRef,{value:{element,use_charm:useCharm,result},permissionRead:0,permissionWrite:0,version:"*"}));
    try { nk.storageWrite(writes); }
    catch (_) { return JSON.stringify({success:false,message:"Dữ liệu đã thay đổi, hãy tải lại trước khi thử tiếp",root}); }
    if (success) eventRecord(nk,ctx.userId,"element_upgrade",1,{element},`${element}:${level+1}`);
    if(success&&typeof writePlayerLeaderboardRecords==='function'){
        try{writePlayerLeaderboardRecords(nk,ctx.userId,profile,String(profile.display_name||''),true,1);}catch(_lbErr){}
    }
    return JSON.stringify(result);
}

// Shared by the generic spend RPC and server-authoritative purchases.
function debitResource(profile: any, resourceId: string, amount: number): any {
    if (resourceId !== "gold" && resourceId !== "gems") {
        return { success: false, message: "Loại tiền tệ không hỗ trợ" };
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
        return { success: false, message: "Số lượng không hợp lệ" };
    }

    const resources = parseJsonObject(profile.resources);
    const current = Number(resources[resourceId] || 0);
    if (!Number.isSafeInteger(current) || current < amount) {
        return {
            success: false,
            error_code: resourceId === "gold" ? "INSUFFICIENT_GOLD_DETAIL" : "INSUFFICIENT_GEMS_DETAIL",
            error_params: { current, amount },
            message: `Không đủ ${resourceId === "gold" ? "Vàng" : "Ngọc"} (hiện có ${current}, cần ${amount})`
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
    let operation:EconomyProfileCommand|null=null;
    if (ctx.env && ctx.env.LOG_ECONOMY_ENABLED === 'true') {
        if (!ctx.userId || !Number.isSafeInteger(amount) || amount <= 0
            || !['gold','gems'].includes(resourceId) || typeof req.request_id!=='string'
            || !/^[A-Za-z0-9_-]{1,128}$/.test(req.request_id))
            return JSON.stringify({success:false,code:'INVALID_RESOURCE_COMMAND'});
        try {
            operation=economyProfileBegin(ctx,nk,'spend_resource',payload,{resource_id:resourceId,amount});
            if(operation&&operation.prior!==null)return operation.prior;
        } catch (error) {return economyProfileError(error);}
    }
    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId }
    ]);
    if (stored.length === 0) {
        return JSON.stringify({ success: false, message: "Không tìm thấy hồ sơ người chơi" });
    }

    const profile = stored[0].value;
    const prevGems = Number(parseJsonObject(profile.resources).gems || 0);
    if (resourceId === 'gems' && typeof refundCheckGemSpendAllowed === 'function') {
        const sc = characterContext(nk);
        const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : '', sc ? sc.generation : 0);
        if (!check.allowed && check.errorJson) return check.errorJson;
    }
    const debit = debitResource(profile, resourceId, amount);
    if (!debit.success) return JSON.stringify(operation?Object.assign({},debit,{code:'INSUFFICIENT_RESOURCE'}):debit);

    const recordSpend = (): void => {
        if (resourceId === 'gems' && typeof refundRecordGemSpend === 'function') {
            try {
                const sc = characterContext(nk);
                const opId = operation ? `spend_resource:${operation.requestId}` : `spend_resource:${Date.now()}:${amount}`;
                refundRecordGemSpend(nk, { operationId: opId, userId: ctx.userId, serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0, amount, source: 'spend_resource', actor: 'player', priorRealBalance: prevGems });
            } catch (_rfErr) {}
        }
    };

    if(operation) {
        try {
            const committed = economyProfileCommit(ctx,nk,operation,stored[0].version,profile,debit);
            try { if (JSON.parse(committed).success === true) recordSpend(); } catch (_e) {}
            return committed;
        }
        catch(error){return economyProfileError(error);}
    }

    nk.storageWrite([{
        collection: "player_profiles", key: "main",
        userId: ctx.userId, value: profile,
        permissionRead: 1, permissionWrite: 0,
        version: stored[0].version
    }]);
    recordSpend();
    return JSON.stringify(debit);
};

interface EconomyEventTrigger {
    type:string; amount:number; context:Record<string,unknown>;
}
interface EconomyProfileCommand {
    playerAction?: Record<string,unknown>;
    scope: string;
    requestId: string;
    source: string;
    command: Record<string, unknown>;
    prior: string | null;
    checkinWindow?: Record<string,unknown>;
    eventWindow?: Record<string,unknown>;
    eventProgress?: EconomyEventTrigger[];
}

interface EconomyMatchStartCommand {
    scope: string; requestId: string; command: Record<string, unknown>; prior: string | null;
}
interface EconomyMatchSettlement {
    scope: string; matchId: string; report: Record<string, unknown>;
    snapshot: Record<string, unknown>; ruleVersion: string; prior: string | null;
    waveObservation: CampaignWaveObservation;
    clientBuild: string|null;
    trusted?: boolean;
}

interface CampaignWaveObservation {
    version: 1;
    verdict: 'not_observed'|'accepted'|'flagged';
    reason_codes: string[];
}
interface DecodedWaveCounterRow {
    kills: number;
    spawns: number;
    dmg_total: number;
    dmg_max_hit: number;
    gold_gain: number;
    hp_lost: number;
    leaks: number;
    start_ms: number;
    end_ms: number;
    casts: number[];
}
interface DecodedMatchWaveCounters {
    version: 1;
    waves: DecodedWaveCounterRow[];
    totals: {
        waves: number;
        skills: number;
        kills: number;
        spawns: number;
        dmg_total: number;
        dmg_max_hit: number;
        gold_gain: number;
        hp_lost: number;
        leaks: number;
        active_wave_ms: number;
        total_game_ms: number;
        casts: number[];
    };
}
interface CombatSanitySemanticsInput {
    mode?: 'campaign'|'trial_tower'|'tribulation';
    wave_counters?: unknown;
    won?: boolean;
    expected_wave_count?: number;
    wave_scheduled_spawns?: number[];
    total_scheduled_spawns?: number;
    summon_budget?: number;
    max_enemy_hp?: number;
    max_enemy_hp_total?: number;
    killed_enemy_hp_min_total?: number;
    enemy_heal_budget?: number;
    has_hp_bypass_execute?: boolean;
    cdr_floor?: number;
    skill_min_cooldowns_sec?: number[];
    skill_charge_bonuses?: number[];
}
interface CombatSanitySemanticsVerdict {
    version: 1;
    mode: 'campaign'|'trial_tower'|'tribulation';
    verdict: 'accepted'|'flagged'|'not_applicable';
    reason_codes: string[];
}
interface MatchTimingContinuityInput {
    match_id: string;
    wave_counters: unknown;
    won?: boolean;
    wall_time_ms: number;
    min_win_duration_ms?: number;
    pause_ms?: number;
    max_time_scale?: number;
    allow_speed_3x?: boolean;
    clock_skew_ms?: number;
    wave_hashes?: string[];
    final_hash?: string;
    checkpoint_wave_index?: number;
    checkpoint_hash?: string;
    max_stage_bounty?: number;
    max_gold_multiplier?: number;
}
interface MatchProgressionSkillSpec {
    max_level: number;
    initial_level?: number;
    min_wave?: number;
}
interface MatchProgressionChoiceItem {
    offer_seq: number;
    wave_index: number;
    skill_id: string;
    reroll_count?: number;
}
interface MatchProgressionChoicesInput {
    seed: string;
    combat_leveling?: unknown;
    total_wave_exp?: number;
    earned_choices_budget?: number;
    wave_count: number;
    skill_pool: Record<string, MatchProgressionSkillSpec>;
    offer_size?: number;
    max_ad_rerolls?: number;
    choices: MatchProgressionChoiceItem[];
}
interface MatchVerdictReceiptInput {
    match_id: string;
    rule_version: string;
    report_hash: string;
    decision: 'accepted'|'flagged'|'rejected';
    reason_codes: string[];
    asset_deltas?: unknown[];
    settled_at_ms?: number;
}
function economyMatchObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('INVALID_MATCH_REQUEST');
    return value as Record<string, unknown>;
}
function economyMatchUuid(value: unknown): string {
    if (typeof value!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))
        throw Error('INVALID_MATCH_REQUEST');
    return value;
}
function economyMatchScope(ctx:nkruntime.Context,nk:nkruntime.Nakama):string|null {
    if(ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true'
        &&(ctx.env.LOG_MATCH_SESSIONS_ENABLED!=='true'||ctx.env.LOG_ECONOMY_ENABLED!=='true'
            ||ctx.env.LOG_EVENT_PROGRESS_ENABLED!=='true'))throw Error('MATCH_FEATURE_UNAVAILABLE');
    if (!ctx.env || ctx.env.LOG_MATCH_SESSIONS_ENABLED!=='true') return null;
    if (ctx.env.LOG_ECONOMY_ENABLED!=='true' || !ctx.userId) throw Error('MATCH_FEATURE_UNAVAILABLE');
    const context=characterContext(nk);
    if ((ctx.env.MULTI_SERVER_ENABLED==='true'&&!context)||(context&&context.accountId!==ctx.userId))
        throw Error('ECONOMY_SCOPE_REQUIRED');
    return context?context.serverId+':g'+context.generation:'legacy';
}
function economyMatchRequest(payload:string):Record<string,unknown> {
    if (typeof payload!=='string' || payload.length>262144) throw Error('INVALID_MATCH_REQUEST');
    try {return economyMatchObject(JSON.parse(payload||'{}'));}
    catch (_error) {throw Error('INVALID_MATCH_REQUEST');}
}
function economyMatchResponse(value:unknown):string|null {
    const parsed=parseJsonb(value);
    if (parsed===null) return null;
    const result=economyMatchObject(parsed);
    if (typeof result.success!=='boolean') throw Error('MATCH_RECEIPT_INVALID');
    economyMatchUuid(result.match_session_id);
    return JSON.stringify(result);
}
function economyMatchStartBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyMatchStartCommand|null {
    const scope=economyMatchScope(ctx,nk); if(scope===null)return null;
    const request=economyMatchRequest(payload);
    if (typeof request.request_id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(request.request_id)
        ||typeof request.stage_id!=='string'||!request.stage_id.length||request.stage_id.length>128
        ||typeof request.level_id!=='string'||!request.level_id.length||request.level_id.length>64)
        throw Error('INVALID_MATCH_REQUEST');
    if(request.combat_items_protocol!==1)throw Error('MATCH_PROTOCOL_REQUIRED');
    const command:Record<string,unknown>={stage_id:request.stage_id,difficulty_id:request.level_id,combat_items_protocol:1};
    for(const key of ['stage_plan_version'])if(request[key]!==undefined){
        if(typeof request[key]!=='number'||!Number.isSafeInteger(request[key])||Number(request[key])<0)
            throw Error('INVALID_MATCH_REQUEST');
        command[key]=request[key];
    }
    if(request.enemy_catalog_version!==undefined){
        if(typeof request.enemy_catalog_version!=='string'||!request.enemy_catalog_version.length||request.enemy_catalog_version.length>160)
            throw Error('INVALID_MATCH_REQUEST');
        command.enemy_catalog_version=request.enemy_catalog_version;
    }
    if(request.hero_id!==undefined){
        if(typeof request.hero_id!=='string'||!request.hero_id.length||request.hero_id.length>128)throw Error('INVALID_MATCH_REQUEST');
        command.hero_id=request.hero_id;
    }
    const rows=nk.sqlQuery(`SELECT log_economy.profile_command_result($1::uuid,$2,'match_start',$3,$4::jsonb)::text AS result,
        log_economy.session_start_result($1::uuid,$2,$3,$4::jsonb)::text AS session`,
        [ctx.userId,scope,request.request_id,JSON.stringify(command)]);
    if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    const prior=economyMatchResponse(rows[0].result);
    if(prior!==null){
        const session=economyMatchObject(parseJsonb(rows[0].session));
        if(JSON.parse(prior).match_session_id!==session.match_id)throw Error('MATCH_RECEIPT_INVALID');
    }
    return {scope,requestId:request.request_id,command,prior};
}
function economyMatchStartCommit(ctx:nkruntime.Context,nk:nkruntime.Nakama,request:EconomyMatchStartCommand,
    snapshot:Record<string,unknown>,ruleVersion:string,ttlSeconds:number,profileVersion:string,
    profile:unknown,response:unknown,runVersion:string,run:unknown,eventPlans?:unknown[],trustedSnapshot:boolean=false):string {
    if(snapshot.snapshot_version===4){
        const v4Snap=economyCampaignReadSnapshotV4(snapshot);
        if(v4Snap.rule_version!==ruleVersion)throw Error('MATCH_SNAPSHOT_INVALID');
        const responseJson=trustedSnapshot&&typeof response==='string'?response:JSON.stringify(response);
        const params:unknown[]=[ctx.userId,request.scope,request.requestId,JSON.stringify(request.command),JSON.stringify(v4Snap),ruleVersion,
            ttlSeconds,profileVersion,JSON.stringify(profile),responseJson,runVersion,JSON.stringify(run),
            eventPlans===undefined?null:JSON.stringify(eventPlans)];
        const rows=nk.sqlQuery(
            "SELECT log_economy.start_profile_session_v4($1::uuid,$2,$3,$4::jsonb,'campaign',$5::jsonb,$6,$7::int,$8,$9::jsonb,$10::jsonb,$11,$12::jsonb,$13::jsonb)::text AS result",
            params);
        if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
        const result=economyMatchResponse(rows[0].result); if(result===null)throw Error('MATCH_RECEIPT_INVALID');
        return result;
    }
    let preparedSnapshot=snapshot;
    if(!trustedSnapshot){
        if(snapshot.snapshot_version!==undefined){
            snapshot=economyCampaignReadSnapshot(snapshot);
            if(snapshot.rule_version!==ruleVersion)throw Error('MATCH_SNAPSHOT_INVALID');
        }
        if(!snapshot.source_versions||typeof snapshot.source_versions!=='object'||Array.isArray(snapshot.source_versions))
            throw Error('MATCH_SNAPSHOT_INVALID');
        const sources=snapshot.source_versions as Record<string,unknown>;
        if(Object.keys(sources).sort().join(',')!=='player_heroes,player_inventory'
            ||['player_heroes','player_inventory'].some(key=>typeof sources[key]!=='string'
                ||!String(sources[key]).length||String(sources[key]).length>128||sources[key]==='*'))
            throw Error('MATCH_SNAPSHOT_INVALID');
        preparedSnapshot=snapshot;
        if(snapshot.combat_rules!==undefined){
            preparedSnapshot=Object.assign({},snapshot,{combat_rules:economyCampaignReadCombatRules(snapshot.combat_rules)});
        }
        if(snapshot.hero_inputs!==undefined){
            const hero=economyCampaignReadHeroInputs(snapshot.hero_inputs);
            if(hero.profile_version!==profileVersion||hero.heroes_version!==sources.player_heroes||hero.hero_id!==request.command.hero_id)
                throw Error('MATCH_SNAPSHOT_INVALID');
            preparedSnapshot=Object.assign({},preparedSnapshot,{hero_inputs:hero});
        }
        if(snapshot.equipment_inputs!==undefined){
            const equipment=economyCampaignReadEquipmentInputs(snapshot.equipment_inputs);
            if(equipment.inventory_version!==sources.player_inventory)throw Error('MATCH_SNAPSHOT_INVALID');
            preparedSnapshot=Object.assign({},preparedSnapshot,{equipment_inputs:equipment});
        }
        if(snapshot.law_inputs!==undefined){
            const law=economyCampaignReadLawInputs(snapshot.law_inputs);
            if(law.profile_version!==profileVersion||law.user_level!==economyMatchObject(profile).level)throw Error('MATCH_SNAPSHOT_INVALID');
            preparedSnapshot=Object.assign({},preparedSnapshot,{law_inputs:law});
        }
        if(snapshot.wave_inputs!==undefined){
            const wave=economyCampaignReadWaveInputs(snapshot.wave_inputs);
            if(wave.run_id!==snapshot.run_id||wave.stage_id!==request.command.stage_id||wave.difficulty_id!==request.command.difficulty_id
                ||wave.content_version!==request.command.enemy_catalog_version||wave.total_exp!==snapshot.max_stage_base_exp)
                throw Error('MATCH_SNAPSHOT_INVALID');
            preparedSnapshot=Object.assign({},preparedSnapshot,{wave_inputs:wave});
        }
    }else{
        if(snapshot.rule_version!==ruleVersion)throw Error('MATCH_SNAPSHOT_INVALID');
        const sources=economyMatchObject(snapshot.source_versions);
        const hero=economyMatchObject(snapshot.hero_inputs),equipment=economyMatchObject(snapshot.equipment_inputs),
            law=economyMatchObject(snapshot.law_inputs),wave=economyMatchObject(snapshot.wave_inputs);
        if(hero.profile_version!==profileVersion||hero.heroes_version!==sources.player_heroes||hero.hero_id!==request.command.hero_id
            ||equipment.inventory_version!==sources.player_inventory
            ||law.profile_version!==profileVersion||law.user_level!==economyMatchObject(profile).level
            ||wave.run_id!==snapshot.run_id||wave.stage_id!==request.command.stage_id||wave.difficulty_id!==request.command.difficulty_id
            ||wave.content_version!==request.command.enemy_catalog_version||wave.total_exp!==snapshot.max_stage_base_exp)
            throw Error('MATCH_SNAPSHOT_INVALID');
    }
    // The trusted planner already produced the exact JSON receipt sent to SQL.
    const responseJson=trustedSnapshot&&typeof response==='string'?response:JSON.stringify(response);
    // Both projections are built together by the trusted planner. SQL verifies
    // the reference against the response and the immutable wave catalog.
    const plannedRef=trustedSnapshot && typeof response==='string' ? economyMatchObject(run).wave_pack_ref : undefined;
    // Older planners can supply the reference only on the response.
    const packRef=typeof plannedRef==='string' ? plannedRef :
        economyMatchObject(trustedSnapshot&&typeof response==='string'?JSON.parse(response):response).wave_pack_ref;
    if(typeof packRef==='string'){
        const wave=economyMatchObject(preparedSnapshot.wave_inputs);
        preparedSnapshot=Object.assign({},preparedSnapshot,{wave_inputs:{pack_ref:packRef,run_id:wave.run_id,seed:wave.seed}});
    }
    const params:unknown[]=[ctx.userId,request.scope,request.requestId,JSON.stringify(request.command),JSON.stringify(preparedSnapshot),ruleVersion,
        ttlSeconds,profileVersion,JSON.stringify(profile),responseJson,runVersion,JSON.stringify(run)];
    const statement=typeof packRef==='string'
        ? "SELECT log_economy.start_profile_session_events_ref($1::uuid,$2,$3,$4::jsonb,'campaign',$5::jsonb,$6,$7::int,$8,$9::jsonb,$10::jsonb,$11,$12::jsonb,$13::jsonb)::text AS result"
        : eventPlans===undefined
        ? "SELECT log_economy.start_profile_session($1::uuid,$2,$3,$4::jsonb,'campaign',$5::jsonb,$6,$7::int,$8,$9::jsonb,$10::jsonb,$11,$12::jsonb)::text AS result"
        : "SELECT log_economy.start_profile_session_events($1::uuid,$2,$3,$4::jsonb,'campaign',$5::jsonb,$6,$7::int,$8,$9::jsonb,$10::jsonb,$11,$12::jsonb,$13::jsonb)::text AS result";
    if(eventPlans!==undefined)params.push(JSON.stringify(eventPlans));
    else if(typeof packRef==='string')params.push(null);
    const rows=nk.sqlQuery(statement,params);
    if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    const result=economyMatchResponse(rows[0].result); if(result===null)throw Error('MATCH_RECEIPT_INVALID');
    return result;
}
function economyMatchResumePayloadValid(payload:string):boolean {
    if(typeof payload!=='string'||payload.length>4096)return false;
    try{return economyCampaignUtf8Size(payload)<=4096;}catch(_error){return false;}
}
const resumeMatchSession:nkruntime.RpcFunction=(_ctx,_logger,_nk,_payload):string=>JSON.stringify({success:false,code:'MATCH_RESUME_DISABLED'});
function economyMatchResumeRequest(payload:string):Record<string,unknown> {
    if(!economyMatchResumePayloadValid(payload))throw Error('INVALID_MATCH_REQUEST');
    const request=economyMatchRequest(payload);
    if(economyCampaignJsonSize(request)>4096||Object.keys(request).some(key=>
        ['match_session_id','app_version','config_version','server_id','generation'].indexOf(key)<0))
        throw Error('INVALID_MATCH_REQUEST');
    if(request.app_version!==undefined&&(typeof request.app_version!=='string'||request.app_version.length>32)
        ||request.config_version!==undefined&&(typeof request.config_version!=='number'||!Number.isSafeInteger(request.config_version)||request.config_version<0)
        ||request.server_id!==undefined&&(typeof request.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(request.server_id))
        ||request.generation!==undefined&&(typeof request.generation!=='number'||!Number.isSafeInteger(request.generation)||request.generation<1))
        throw Error('INVALID_MATCH_REQUEST');
    economyMatchUuid(request.match_session_id);
    return request;
}
const saveMatchCheckpoint:nkruntime.RpcFunction=(_ctx,_logger,_nk,_payload):string=>JSON.stringify({success:false,code:'MATCH_RESUME_DISABLED'});
// Owned read primitive; no lazy writes, current-config lookup or client save input.
function economyMatchProgressionResume(ctx:nkruntime.Context,nk:nkruntime.Nakama,matchId:string):string {
    const scope=economyMatchScope(ctx,nk);if(scope===null)throw Error('MATCH_FEATURE_UNAVAILABLE');
    economyMatchUuid(matchId);
    const rows=nk.sqlQuery('SELECT log_economy.read_match_progression($1::uuid,$2::uuid,$3) AS result',
        [matchId,ctx.userId,scope]);
    if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    const result=economyMatchObject(economyHeroDecode(rows[0].result,589824));
    const keys=Object.keys(result).sort().join(',');
    const legacyKeys='expires_at_ms,match_id,revision,rule_version,snapshot,state,success';
    const v4Keys='combat_leveling,expires_at_ms,match_id,revision,rule_version,snapshot,state,success';
    const isV4=keys===v4Keys;
    if(economyCampaignJsonSize(result)>589824
        ||(keys!==legacyKeys&&!isV4)
        ||result.success!==true||result.match_id!==matchId
        ||typeof result.revision!=='number'||!Number.isInteger(result.revision)||result.revision<0||result.revision>4096
        ||typeof result.expires_at_ms!=='number'||!Number.isSafeInteger(result.expires_at_ms)||result.expires_at_ms<1)
        throw Error('MATCH_RECEIPT_INVALID');
    const snapshot=isV4?economyCampaignReadSnapshotV4(result.snapshot):economyCampaignReadSnapshot(result.snapshot);
    const expectedVers=isV4?[4]:[2,3];
    if(expectedVers.indexOf(Number(snapshot.snapshot_version))<0||snapshot.rule_version!==result.rule_version)throw Error('MATCH_SNAPSHOT_INVALID');
    const leveling=isV4?combatLevelingValue(result.combat_leveling):snapshot.combat_leveling;
    const state=combatProgressionAdvance(leveling,result.state,{exp:0,direct_levels:0}).state;
    if(result.revision===0&&(state.level!==1||state.exp!==0))throw Error('MATCH_RECEIPT_INVALID');
    return JSON.stringify(Object.assign({},result,{snapshot,state}));
}
// Internal only: derive award/source/ref from server facts, never client EXP.
function economyMatchProgressionApply(ctx:nkruntime.Context,nk:nkruntime.Nakama,matchId:string,requestId:string,
    source:string,refId:string,exp:number,directLevels:number):string {
    const scope=economyMatchScope(ctx,nk);if(scope===null)throw Error('MATCH_FEATURE_UNAVAILABLE');
    economyMatchUuid(matchId);
    if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)
        ||typeof source!=='string'||!source.length||source.length>64
        ||typeof refId!=='string'||!refId.length||refId.length>128
        ||!Number.isSafeInteger(exp)||exp<0||!Number.isSafeInteger(directLevels)||directLevels<0)
        throw Error('INVALID_MATCH_PROGRESSION');
    const command={source,ref_id:refId,exp,direct_levels:directLevels};
    if(economyCampaignJsonSize(command)>1024)throw Error('INVALID_MATCH_PROGRESSION');
    const rows=nk.sqlQuery('SELECT log_economy.apply_match_progression($1::uuid,$2::uuid,$3,$4,$5::jsonb) AS result',
        [matchId,ctx.userId,scope,requestId,JSON.stringify(command)]);
    if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    const result=economyMatchObject(parseJsonb(rows[0].result)),state=economyMatchObject(result.state);
    if(Object.keys(result).sort().join(',')!=='level_gains,match_id,revision,state,success'
        ||result.success!==true||result.match_id!==matchId
        ||typeof result.revision!=='number'||!Number.isInteger(result.revision)||result.revision<1||result.revision>4096
        ||Object.keys(state).sort().join(',')!=='earned_choices,exp,level,version'||state.version!==1
        ||typeof state.level!=='number'||!Number.isInteger(state.level)||state.level<1||state.level>500
        ||typeof state.exp!=='number'||!Number.isSafeInteger(state.exp)||state.exp<0||state.earned_choices!==state.level-1
        ||typeof result.level_gains!=='number'||!Number.isInteger(result.level_gains)||result.level_gains<0||result.level_gains>=state.level)
        throw Error('MATCH_RECEIPT_INVALID');
    return JSON.stringify(result);
}
function decodeMatchWaveCounters(value:unknown):DecodedMatchWaveCounters {
    const invalid = () => Error('MATCH_WAVE_COUNTERS_INVALID');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const envelope = value as Record<string,unknown>;
    if (Object.keys(envelope).sort().join(',') !== 'rows_b64,skill_slots,version,wave_count') throw invalid();
    const {version,wave_count:waves,skill_slots:skills,rows_b64:encoded} = envelope;
    if (version !== 1 || typeof waves !== 'number' || !Number.isSafeInteger(waves) || waves < 1 || waves > 128 ||
        typeof skills !== 'number' || !Number.isSafeInteger(skills) || skills < 0 || skills > 32 ||
        typeof encoded !== 'string' || encoded.length > 32768) throw invalid();
    const stride = (9 + skills) * 4;
    const size = waves * stride;
    const padding = (3 - size % 3) % 3;
    if (encoded.length !== Math.ceil(size / 3) * 4 ||
        (padding > 0 && encoded.slice(-padding) !== '='.repeat(padding))) throw invalid();

    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const bytes = new Uint8Array(size);
    let bits = 0, accumulator = 0, cursor = 0;
    for (let i = 0; i < encoded.length - padding; i++) {
        const digit = alphabet.indexOf(encoded[i]);
        if (digit < 0) throw invalid();
        accumulator = (accumulator << 6) | digit;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[cursor++] = accumulator >> bits;
            accumulator &= (1 << bits) - 1;
        }
    }
    if (cursor !== size || accumulator !== 0) throw invalid();
    const field = (offset:number,index:number):number => {
        const i = offset + index * 4;
        return bytes[i] + bytes[i+1]*256 + bytes[i+2]*65536 + bytes[i+3]*16777216;
    };
    let previousEnd = 0;
    const rows:DecodedWaveCounterRow[] = [];
    const totalCasts:number[] = [];
    for (let s = 0; s < skills; s++) totalCasts.push(0);
    let kills = 0, spawns = 0, dmgTotal = 0, dmgMaxHit = 0, goldGain = 0, hpLost = 0, leaks = 0, activeWaveMs = 0;
    for (let offset = 0; offset < size; offset += stride) {
        for (let i = offset + 3; i < offset + stride; i += 4) {
            if (bytes[i] >= 128) throw invalid();
        }
        const rowKills = field(offset,0), rowSpawns = field(offset,1), rowDmg = field(offset,2), rowMaxHit = field(offset,3);
        const rowGold = field(offset,4), rowHpLost = field(offset,5), rowLeaks = field(offset,6);
        const start = field(offset,7), end = field(offset,8);
        if (start < previousEnd || end < start || rowMaxHit > rowDmg) throw invalid();
        previousEnd = end;
        const casts:number[] = [];
        for (let s = 0; s < skills; s++) {
            const c = field(offset,9 + s);
            casts.push(c);
            totalCasts[s] += c;
        }
        rows.push({
            kills: rowKills, spawns: rowSpawns, dmg_total: rowDmg, dmg_max_hit: rowMaxHit,
            gold_gain: rowGold, hp_lost: rowHpLost, leaks: rowLeaks, start_ms: start, end_ms: end, casts
        });
        kills += rowKills;
        spawns += rowSpawns;
        dmgTotal += rowDmg;
        if (rowMaxHit > dmgMaxHit) dmgMaxHit = rowMaxHit;
        goldGain += rowGold;
        hpLost += rowHpLost;
        leaks += rowLeaks;
        activeWaveMs += end - start;
    }
    const totalGameMs = rows[rows.length - 1].end_ms - rows[0].start_ms;
    return {
        version: 1,
        waves: rows,
        totals: {
            waves, skills, kills, spawns, dmg_total: dmgTotal, dmg_max_hit: dmgMaxHit,
            gold_gain: goldGain, hp_lost: hpLost, leaks, active_wave_ms: activeWaveMs,
            total_game_ms: totalGameMs, casts: totalCasts
        }
    };
}
function validateMatchWaveCounters(value:unknown):{waves:number;skills:number;kills:number} {
    const decoded = decodeMatchWaveCounters(value);
    return {waves: decoded.totals.waves, skills: decoded.totals.skills, kills: decoded.totals.kills};
}
function evaluateCombatSanitySemantics(input:CombatSanitySemanticsInput):CombatSanitySemanticsVerdict {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('MATCH_SANITY_INPUT_INVALID');
    const mode = input.mode ?? 'campaign';
    if (mode !== 'campaign' && mode !== 'trial_tower' && mode !== 'tribulation') throw Error('MATCH_SANITY_INPUT_INVALID');
    if (mode !== 'campaign' || input.wave_counters === undefined || input.wave_counters === null) {
        return {version: 1, mode, verdict: 'not_applicable', reason_codes: []};
    }
    const decoded = decodeMatchWaveCounters(input.wave_counters);
    const totals = decoded.totals;
    const reasons:string[] = [];
    const addReason = (code:string):void => { if (reasons.indexOf(code) < 0) reasons.push(code); };

    if (typeof input.expected_wave_count === 'number' && Number.isSafeInteger(input.expected_wave_count) && input.expected_wave_count > 0) {
        if (totals.waves > input.expected_wave_count || (input.won === true && totals.waves !== input.expected_wave_count)) {
            addReason('WAVE_COUNT_MISMATCH');
        }
    }

    const summonBudget = typeof input.summon_budget === 'number' && Number.isSafeInteger(input.summon_budget) && input.summon_budget >= 0
        ? input.summon_budget : 0;
    if (Array.isArray(input.wave_scheduled_spawns)) {
        let cumKills = 0, cumSpawns = 0;
        for (let w = 0; w < decoded.waves.length; w++) {
            cumKills += decoded.waves[w].kills;
            const scheduled = w < input.wave_scheduled_spawns.length ? input.wave_scheduled_spawns[w] : 0;
            if (typeof scheduled !== 'number' || !Number.isSafeInteger(scheduled) || scheduled < 0) throw Error('MATCH_SANITY_INPUT_INVALID');
            cumSpawns += scheduled;
            if (cumKills > cumSpawns + summonBudget) {
                addReason('KILLS_EXCEED_SPAWN');
                break;
            }
        }
    }
    if (typeof input.total_scheduled_spawns === 'number' && Number.isSafeInteger(input.total_scheduled_spawns) && input.total_scheduled_spawns >= 0) {
        if (totals.kills > input.total_scheduled_spawns + summonBudget) {
            addReason('KILLS_EXCEED_SPAWN');
        }
    }

    if (typeof input.max_enemy_hp === 'number' && Number.isFinite(input.max_enemy_hp) && input.max_enemy_hp >= 0) {
        if (totals.dmg_max_hit > input.max_enemy_hp + 1) {
            addReason('DMG_MAX_HIT');
        }
    }

    const enemyHealBudget = typeof input.enemy_heal_budget === 'number' && Number.isFinite(input.enemy_heal_budget) && input.enemy_heal_budget >= 0
        ? input.enemy_heal_budget : 0;
    if (typeof input.max_enemy_hp_total === 'number' && Number.isFinite(input.max_enemy_hp_total) && input.max_enemy_hp_total >= 0) {
        if (totals.dmg_total > input.max_enemy_hp_total + enemyHealBudget + totals.kills) {
            addReason('DMG_TOTAL');
        }
    }

    if (input.has_hp_bypass_execute !== true && typeof input.killed_enemy_hp_min_total === 'number' &&
        Number.isFinite(input.killed_enemy_hp_min_total) && input.killed_enemy_hp_min_total > 0 && totals.kills > 0) {
        if (totals.dmg_total < Math.max(0, input.killed_enemy_hp_min_total - totals.kills)) {
            addReason('DMG_TOO_LOW');
        }
    }

    const cdrFloor = input.cdr_floor === undefined ? 0.35 : input.cdr_floor;
    if (typeof cdrFloor !== 'number' || !Number.isFinite(cdrFloor) || cdrFloor <= 0 || cdrFloor > 1) {
        throw Error('MATCH_SANITY_INPUT_INVALID');
    }
    if (Array.isArray(input.skill_min_cooldowns_sec)) {
        const bonuses = Array.isArray(input.skill_charge_bonuses) ? input.skill_charge_bonuses : [];
        const totalSec = totals.total_game_ms / 1000;
        for (let i = 0; i < totals.casts.length && i < input.skill_min_cooldowns_sec.length; i++) {
            const baseCd = input.skill_min_cooldowns_sec[i];
            if (typeof baseCd !== 'number' || !Number.isFinite(baseCd) || baseCd <= 0) continue;
            const bonus = i < bonuses.length && typeof bonuses[i] === 'number' && Number.isSafeInteger(bonuses[i]) && bonuses[i] >= 0
                ? bonuses[i] : 0;
            const effectiveCd = Math.max(baseCd * cdrFloor, 0.05);
            const maxCasts = Math.floor(totalSec / effectiveCd) + 1 + bonus;
            if (totals.casts[i] > maxCasts) {
                addReason('SKILL_CD_VIOLATION');
                break;
            }
        }
    }

    reasons.sort();
    return {
        version: 1,
        mode,
        verdict: reasons.length ? 'flagged' : 'accepted',
        reason_codes: reasons
    };
}

const SANITY_SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const SANITY_SHA256_INIT = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
];

function sanityUtf8Bytes(text: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
                i++;
                out.push(
                    0xf0 | (code >> 18),
                    0x80 | ((code >> 12) & 0x3f),
                    0x80 | ((code >> 6) & 0x3f),
                    0x80 | (code & 0x3f)
                );
            } else {
                out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
            }
        } else {
            out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        }
    }
    return out;
}

function sanitySha256Hex(text: string): string {
    if (typeof text !== 'string') throw Error('MATCH_SANITY_INPUT_INVALID');
    const bytes = sanityUtf8Bytes(text);
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    const hiLen = Math.floor(bitLen / 4294967296);
    const loLen = bitLen >>> 0;
    bytes.push(
        (hiLen >>> 24) & 0xff, (hiLen >>> 16) & 0xff, (hiLen >>> 8) & 0xff, hiLen & 0xff,
        (loLen >>> 24) & 0xff, (loLen >>> 16) & 0xff, (loLen >>> 8) & 0xff, loLen & 0xff
    );
    const h = SANITY_SHA256_INIT.slice();
    const w = new Array(64);
    const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < bytes.length; offset += 64) {
        for (let i = 0; i < 16; i++) {
            const p = offset + i * 4;
            w[i] = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
        }
        for (let i = 16; i < 64; i++) {
            const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
            const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (let i = 0; i < 64; i++) {
            const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
            const ch = ((e & f) ^ ((~e) & g)) >>> 0;
            const temp1 = (hh + S1 + ch + SANITY_SHA256_K[i] + w[i]) >>> 0;
            const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
            const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
            const temp2 = (S0 + maj) >>> 0;
            hh = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    let hex = '';
    for (let i = 0; i < 8; i++) hex += ('00000000' + h[i].toString(16)).slice(-8);
    return hex;
}

function computeWaveHashChain(matchId: string, decoded: DecodedMatchWaveCounters): { hashes: string[]; final_hash: string } {
    if (typeof matchId !== 'string' || !matchId.length) throw Error('MATCH_TIMING_INPUT_INVALID');
    if (!decoded || !Array.isArray(decoded.waves) || !decoded.waves.length) throw Error('MATCH_WAVE_COUNTERS_INVALID');
    let prev = sanitySha256Hex('c277-wave-chain-v1:' + matchId);
    const hashes: string[] = [];
    for (let w = 0; w < decoded.waves.length; w++) {
        const row = decoded.waves[w];
        const parts: number[] = [
            w, row.kills, row.spawns, row.dmg_total, row.dmg_max_hit,
            row.gold_gain, row.hp_lost, row.leaks, row.start_ms, row.end_ms
        ];
        for (let s = 0; s < row.casts.length; s++) parts.push(row.casts[s]);
        prev = sanitySha256Hex(prev + '|' + parts.join(','));
        hashes.push(prev);
    }
    return { hashes, final_hash: prev };
}

function evaluateMatchTimingAndContinuity(input: MatchTimingContinuityInput): {
    version: 1;
    verdict: 'accepted'|'flagged';
    reason_codes: string[];
    server_reward_uses_client_gold: false;
} {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.match_id !== 'string' || !input.match_id.length ||
        typeof input.wall_time_ms !== 'number' || !Number.isSafeInteger(input.wall_time_ms) || input.wall_time_ms < 0) {
        throw Error('MATCH_TIMING_INPUT_INVALID');
    }
    const pauseMs = input.pause_ms === undefined ? 0 : input.pause_ms;
    if (typeof pauseMs !== 'number' || !Number.isSafeInteger(pauseMs) || pauseMs < 0) throw Error('MATCH_TIMING_INPUT_INVALID');
    const clockSkewMs = input.clock_skew_ms === undefined ? 5000 : input.clock_skew_ms;
    if (typeof clockSkewMs !== 'number' || !Number.isSafeInteger(clockSkewMs) || clockSkewMs < 0) throw Error('MATCH_TIMING_INPUT_INVALID');
    const maxTimeScale = input.max_time_scale !== undefined
        ? input.max_time_scale
        : (input.allow_speed_3x === true ? 3.0 : 2.0);
    if (typeof maxTimeScale !== 'number' || !Number.isFinite(maxTimeScale) || maxTimeScale <= 0 || maxTimeScale > 10) {
        throw Error('MATCH_TIMING_INPUT_INVALID');
    }
    if (input.min_win_duration_ms !== undefined &&
        (typeof input.min_win_duration_ms !== 'number' || !Number.isSafeInteger(input.min_win_duration_ms) || input.min_win_duration_ms < 0)) {
        throw Error('MATCH_TIMING_INPUT_INVALID');
    }
    if (input.max_stage_bounty !== undefined &&
        (typeof input.max_stage_bounty !== 'number' || !Number.isFinite(input.max_stage_bounty) || input.max_stage_bounty < 0)) {
        throw Error('MATCH_TIMING_INPUT_INVALID');
    }
    const maxGoldMultiplier = input.max_gold_multiplier === undefined ? 1.0 : input.max_gold_multiplier;
    if (typeof maxGoldMultiplier !== 'number' || !Number.isFinite(maxGoldMultiplier) || maxGoldMultiplier < 0) {
        throw Error('MATCH_TIMING_INPUT_INVALID');
    }

    const decoded = decodeMatchWaveCounters(input.wave_counters);
    const totals = decoded.totals;
    const reasons: string[] = [];
    const addReason = (code: string): void => { if (reasons.indexOf(code) < 0) reasons.push(code); };

    if (input.won === true && typeof input.min_win_duration_ms === 'number' && input.min_win_duration_ms > 0) {
        const minWallRequired = Math.max(0, Math.floor(input.min_win_duration_ms / maxTimeScale) - clockSkewMs);
        if (totals.total_game_ms < input.min_win_duration_ms || input.wall_time_ms < minWallRequired) {
            addReason('TIME_TOO_SHORT');
        }
    }

    const activeWallMs = Math.max(0, input.wall_time_ms - pauseMs);
    if (totals.total_game_ms > (activeWallMs + clockSkewMs) * maxTimeScale) {
        addReason('TIME_MISMATCH');
    }

    if (input.wave_hashes !== undefined || input.final_hash !== undefined ||
        input.checkpoint_hash !== undefined || input.checkpoint_wave_index !== undefined) {
        const chain = computeWaveHashChain(input.match_id, decoded);
        if (input.wave_hashes !== undefined) {
            if (!Array.isArray(input.wave_hashes) || input.wave_hashes.length !== chain.hashes.length ||
                chain.hashes.some((expected, idx) => input.wave_hashes![idx] !== expected)) {
                addReason('HASH_CHAIN_BROKEN');
            }
        }
        if (input.final_hash !== undefined && input.final_hash !== chain.final_hash) {
            addReason('HASH_CHAIN_BROKEN');
        }
        if (input.checkpoint_hash !== undefined || input.checkpoint_wave_index !== undefined) {
            const idx = input.checkpoint_wave_index;
            if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0 || idx >= chain.hashes.length ||
                input.checkpoint_hash !== chain.hashes[idx]) {
                addReason('HASH_CHAIN_BROKEN');
            }
        }
    }

    if (typeof input.max_stage_bounty === 'number' &&
        totals.gold_gain > Math.floor(input.max_stage_bounty * maxGoldMultiplier)) {
        addReason('GOLD_SPIKE');
    }

    reasons.sort();
    return {
        version: 1,
        verdict: reasons.length ? 'flagged' : 'accepted',
        reason_codes: reasons,
        server_reward_uses_client_gold: false
    };
}

function deriveMatchChoiceOffer(seed: string, offerSeq: number, rerollCount: number, eligiblePool: string[], offerSize = 3): string[] {
    if (typeof seed !== 'string' || !seed.length ||
        typeof offerSeq !== 'number' || !Number.isSafeInteger(offerSeq) || offerSeq < 1 ||
        typeof rerollCount !== 'number' || !Number.isSafeInteger(rerollCount) || rerollCount < 0 ||
        !Array.isArray(eligiblePool) ||
        typeof offerSize !== 'number' || !Number.isSafeInteger(offerSize) || offerSize < 1 || offerSize > 10) {
        throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
    }
    const unique: Record<string, boolean> = Object.create(null);
    const pool: string[] = [];
    for (let i = 0; i < eligiblePool.length; i++) {
        const id = eligiblePool[i];
        if (typeof id !== 'string' || !id.length) throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        if (!unique[id]) {
            unique[id] = true;
            pool.push(id);
        }
    }
    pool.sort();
    const count = Math.min(offerSize, pool.length);
    if (!count) return [];
    const baseDigest = sanitySha256Hex('c277-offer-v1:' + seed + ':' + offerSeq + ':' + rerollCount);
    for (let i = 0; i < count; i++) {
        const stepHex = sanitySha256Hex(baseDigest + ':' + i);
        const u32 = parseInt(stepHex.slice(0, 8), 16) >>> 0;
        const j = i + (u32 % (pool.length - i));
        const tmp = pool[i];
        pool[i] = pool[j];
        pool[j] = tmp;
    }
    return pool.slice(0, count);
}

function evaluateMatchProgressionChoices(input: MatchProgressionChoicesInput): {
    version: 1;
    verdict: 'accepted'|'flagged';
    reason_codes: string[];
    earned_choices: number;
    used_choices: number;
    final_levels: Record<string, number>;
} {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.seed !== 'string' || !input.seed.length ||
        typeof input.wave_count !== 'number' || !Number.isSafeInteger(input.wave_count) || input.wave_count < 1 || input.wave_count > 128 ||
        !input.skill_pool || typeof input.skill_pool !== 'object' || Array.isArray(input.skill_pool) ||
        !Array.isArray(input.choices)) {
        throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
    }
    const offerSize = input.offer_size === undefined ? 3 : input.offer_size;
    if (typeof offerSize !== 'number' || !Number.isSafeInteger(offerSize) || offerSize < 1 || offerSize > 10) {
        throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
    }
    const maxAdRerolls = input.max_ad_rerolls === undefined ? 0 : input.max_ad_rerolls;
    if (typeof maxAdRerolls !== 'number' || !Number.isSafeInteger(maxAdRerolls) || maxAdRerolls < 0) {
        throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
    }

    let earnedChoices: number;
    if (input.earned_choices_budget !== undefined) {
        if (typeof input.earned_choices_budget !== 'number' || !Number.isSafeInteger(input.earned_choices_budget) || input.earned_choices_budget < 0) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        earnedChoices = input.earned_choices_budget;
    } else {
        if (input.combat_leveling === undefined || typeof input.total_wave_exp !== 'number' ||
            !Number.isSafeInteger(input.total_wave_exp) || input.total_wave_exp < 0) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        const initial = combatProgressionInitial(input.combat_leveling);
        earnedChoices = combatProgressionAdvance(input.combat_leveling, initial, { exp: input.total_wave_exp, direct_levels: 0 }).state.earned_choices;
    }

    const poolIds = Object.keys(input.skill_pool).sort();
    const specs: Record<string, { max_level: number; min_wave: number }> = Object.create(null);
    const currentLevels: Record<string, number> = Object.create(null);
    for (let i = 0; i < poolIds.length; i++) {
        const id = poolIds[i];
        const raw = input.skill_pool[id];
        if (!id.length || !raw || typeof raw !== 'object' || Array.isArray(raw) ||
            typeof raw.max_level !== 'number' || !Number.isSafeInteger(raw.max_level) || raw.max_level < 1) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        const initialLevel = raw.initial_level === undefined ? 0 : raw.initial_level;
        const minWave = raw.min_wave === undefined ? 1 : raw.min_wave;
        if (typeof initialLevel !== 'number' || !Number.isSafeInteger(initialLevel) || initialLevel < 0 || initialLevel > raw.max_level ||
            typeof minWave !== 'number' || !Number.isSafeInteger(minWave) || minWave < 1) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        specs[id] = { max_level: raw.max_level, min_wave: minWave };
        currentLevels[id] = initialLevel;
    }

    const reasons: string[] = [];
    const addReason = (code: string): void => { if (reasons.indexOf(code) < 0) reasons.push(code); };
    if (input.choices.length > earnedChoices) addReason('PROGRESSION_BUDGET_EXCEEDED');

    let totalRerolls = 0;
    let prevWaveIndex = 1;
    for (let idx = 0; idx < input.choices.length; idx++) {
        const ch = input.choices[idx];
        if (!ch || typeof ch !== 'object' || Array.isArray(ch) || typeof ch.skill_id !== 'string' || !ch.skill_id.length) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        const rerollCount = ch.reroll_count === undefined ? 0 : ch.reroll_count;
        if (typeof rerollCount !== 'number' || !Number.isSafeInteger(rerollCount) || rerollCount < 0) {
            throw Error('MATCH_PROGRESSION_CHOICE_INPUT_INVALID');
        }
        totalRerolls += rerollCount;

        const validSeq = typeof ch.offer_seq === 'number' && Number.isSafeInteger(ch.offer_seq) && ch.offer_seq === idx + 1;
        const validWave = typeof ch.wave_index === 'number' && Number.isSafeInteger(ch.wave_index) &&
            ch.wave_index >= 1 && ch.wave_index <= input.wave_count && ch.wave_index >= prevWaveIndex;
        if (!validSeq || !validWave) {
            addReason('PROGRESSION_WAVE_ORDER_INVALID');
        }
        if (typeof ch.wave_index === 'number' && Number.isSafeInteger(ch.wave_index) && ch.wave_index >= prevWaveIndex) {
            prevWaveIndex = ch.wave_index;
        }
        const waveForOffer = typeof ch.wave_index === 'number' && Number.isSafeInteger(ch.wave_index)
            ? Math.max(1, Math.min(input.wave_count, ch.wave_index)) : 1;

        const eligiblePool: string[] = [];
        for (let p = 0; p < poolIds.length; p++) {
            const id = poolIds[p];
            if (currentLevels[id] < specs[id].max_level && specs[id].min_wave <= waveForOffer) {
                eligiblePool.push(id);
            }
        }

        const spec = specs[ch.skill_id];
        if (!spec || currentLevels[ch.skill_id] >= spec.max_level || waveForOffer < spec.min_wave) {
            addReason('SKILL_LOCKED');
        } else if (typeof ch.offer_seq === 'number' && Number.isSafeInteger(ch.offer_seq) && ch.offer_seq >= 1) {
            const offer = deriveMatchChoiceOffer(input.seed, ch.offer_seq, rerollCount, eligiblePool, offerSize);
            if (offer.indexOf(ch.skill_id) < 0) {
                addReason('PROGRESSION_OFFER_INVALID');
            }
            currentLevels[ch.skill_id] += 1;
        }
    }
    if (totalRerolls > maxAdRerolls) addReason('PROGRESSION_REROLL_EXCEEDED');

    reasons.sort();
    const finalLevels: Record<string, number> = {};
    for (let i = 0; i < poolIds.length; i++) finalLevels[poolIds[i]] = currentLevels[poolIds[i]];
    return {
        version: 1,
        verdict: reasons.length ? 'flagged' : 'accepted',
        reason_codes: reasons,
        earned_choices: earnedChoices,
        used_choices: input.choices.length,
        final_levels: finalLevels
    };
}

const COMBAT_SANITY_HARD_VIOLATIONS = [
    'WAVE_COUNT_MISMATCH', 'KILL_TOTAL_MISMATCH', 'KILLS_EXCEED_SPAWN', 'DMG_MAX_HIT',
    'DMG_TOO_LOW', 'SKILL_CD_VIOLATION', 'SKILL_LOCKED', 'TIME_TOO_SHORT',
    'HASH_CHAIN_BROKEN', 'PROGRESSION_BUDGET_EXCEEDED', 'PROGRESSION_OFFER_INVALID',
    'PROGRESSION_WAVE_ORDER_INVALID', 'PROGRESSION_REROLL_EXCEEDED', 'STATS_MISMATCH'
];
const COMBAT_SANITY_SOFT_FLAGS = [
    'TIME_MISMATCH', 'GOLD_SPIKE', 'DMG_TOTAL', 'RATE_LIMIT'
];

function classifyMatchSanityVerdict(
    reasonCodes: string[],
    options?: { enforcement_mode?: 'shadow'|'enforce'; daily_rejected_count?: number; daily_flag_threshold?: number }
): {
    version: 1;
    enforcement_mode: 'shadow'|'enforce';
    decision: 'accepted'|'flagged'|'rejected';
    observed_verdict: 'accepted'|'flagged'|'rejected_candidate';
    enforcement_decision: 'accepted'|'flagged'|'rejected';
    allow_reward: boolean;
    manual_review: boolean;
    hard_violations: string[];
    soft_flags: string[];
    reason_codes: string[];
} {
    if (!Array.isArray(reasonCodes)) throw Error('MATCH_VERDICT_INPUT_INVALID');
    const mode = options && options.enforcement_mode !== undefined ? options.enforcement_mode : 'enforce';
    if (mode !== 'shadow' && mode !== 'enforce') throw Error('MATCH_VERDICT_INPUT_INVALID');
    const dailyRejected = options && options.daily_rejected_count !== undefined ? options.daily_rejected_count : 0;
    const dailyThreshold = options && options.daily_flag_threshold !== undefined ? options.daily_flag_threshold : 3;
    if (typeof dailyRejected !== 'number' || !Number.isSafeInteger(dailyRejected) || dailyRejected < 0 ||
        typeof dailyThreshold !== 'number' || !Number.isSafeInteger(dailyThreshold) || dailyThreshold < 1) {
        throw Error('MATCH_VERDICT_INPUT_INVALID');
    }

    const unique: Record<string, boolean> = Object.create(null);
    const normalized: string[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    for (let i = 0; i < reasonCodes.length; i++) {
        const code = reasonCodes[i];
        if (typeof code !== 'string' || !code.length) throw Error('MATCH_VERDICT_INPUT_INVALID');
        if (unique[code]) continue;
        unique[code] = true;
        normalized.push(code);
        if (COMBAT_SANITY_SOFT_FLAGS.indexOf(code) >= 0) soft.push(code);
        else hard.push(code); // Fail-closed: any non-soft or unknown code is a hard violation.
    }
    normalized.sort();
    hard.sort();
    soft.sort();

    const thresholdFlagged = dailyRejected >= dailyThreshold;
    const observedVerdict: 'accepted'|'flagged'|'rejected_candidate' = hard.length
        ? 'rejected_candidate'
        : (soft.length || thresholdFlagged ? 'flagged' : 'accepted');

    if (mode === 'shadow') {
        return {
            version: 1,
            enforcement_mode: mode,
            decision: 'accepted',
            observed_verdict: observedVerdict,
            enforcement_decision: 'accepted',
            allow_reward: true,
            manual_review: observedVerdict !== 'accepted',
            hard_violations: hard,
            soft_flags: soft,
            reason_codes: normalized
        };
    }

    const decision: 'accepted'|'flagged'|'rejected' = hard.length
        ? 'rejected'
        : (soft.length || thresholdFlagged ? 'flagged' : 'accepted');
    return {
        version: 1,
        enforcement_mode: mode,
        decision,
        observed_verdict: observedVerdict,
        enforcement_decision: decision,
        allow_reward: decision !== 'rejected',
        manual_review: decision === 'flagged',
        hard_violations: hard,
        soft_flags: soft,
        reason_codes: normalized
    };
}

function sanitizeMatchVerdictClientResponse(
    decision: 'accepted'|'flagged'|'rejected',
    acceptedResponse: Record<string, unknown>
): Record<string, unknown> {
    if (decision !== 'accepted' && decision !== 'flagged' && decision !== 'rejected') {
        throw Error('MATCH_VERDICT_INPUT_INVALID');
    }
    if (decision === 'rejected') {
        return {
            success: false,
            code: 'MATCH_SETTLEMENT_REJECTED',
            message: 'Không thể xác nhận kết quả trận đấu. Hãy thử lại.'
        };
    }
    if (!acceptedResponse || typeof acceptedResponse !== 'object' || Array.isArray(acceptedResponse)) {
        throw Error('MATCH_VERDICT_INPUT_INVALID');
    }
    const strippedKeys = [
        'reason_codes', 'reason_detail', 'thresholds', 'observed_verdict',
        'enforcement_decision', 'hard_violations', 'soft_flags', 'shadow', 'manual_review'
    ];
    const out: Record<string, unknown> = {};
    const keys = Object.keys(acceptedResponse);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (strippedKeys.indexOf(k) >= 0) continue;
        out[k] = acceptedResponse[k];
    }
    return out;
}

function buildMatchVerdictReceipt(input: MatchVerdictReceiptInput): {
    version: 1;
    match_id: string;
    rule_version: string;
    report_hash: string;
    decision: 'accepted'|'flagged'|'rejected';
    reward_granted: boolean;
    reason_codes: string[];
    asset_deltas: unknown[];
    settled_at_ms: number;
} {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.match_id !== 'string' || !input.match_id.length ||
        typeof input.rule_version !== 'string' || !input.rule_version.length ||
        typeof input.report_hash !== 'string' || !/^[a-f0-9]{64}$/.test(input.report_hash) ||
        (input.decision !== 'accepted' && input.decision !== 'flagged' && input.decision !== 'rejected') ||
        !Array.isArray(input.reason_codes)) {
        throw Error('MATCH_VERDICT_INPUT_INVALID');
    }
    const deltas = input.asset_deltas === undefined ? [] : input.asset_deltas;
    if (!Array.isArray(deltas)) throw Error('MATCH_VERDICT_INPUT_INVALID');
    const settledAt = input.settled_at_ms === undefined ? 0 : input.settled_at_ms;
    if (typeof settledAt !== 'number' || !Number.isSafeInteger(settledAt) || settledAt < 0) {
        throw Error('MATCH_VERDICT_INPUT_INVALID');
    }
    if (input.decision === 'rejected' && deltas.length > 0) {
        throw Error('REJECTED_REWARD');
    }
    const unique: Record<string, boolean> = Object.create(null);
    const reasons: string[] = [];
    for (let i = 0; i < input.reason_codes.length; i++) {
        const code = input.reason_codes[i];
        if (typeof code !== 'string' || !code.length) throw Error('MATCH_VERDICT_INPUT_INVALID');
        if (!unique[code]) {
            unique[code] = true;
            reasons.push(code);
        }
    }
    reasons.sort();
    return {
        version: 1,
        match_id: input.match_id,
        rule_version: input.rule_version,
        report_hash: input.report_hash,
        decision: input.decision,
        reward_granted: input.decision !== 'rejected',
        reason_codes: reasons,
        asset_deltas: input.decision === 'rejected' ? [] : JSON.parse(JSON.stringify(deltas)),
        settled_at_ms: settledAt
    };
}

function observeCampaignWaveCounters(snapshot:Record<string,unknown>,report:Record<string,unknown>,
    counters:ReturnType<typeof validateMatchWaveCounters>|null):CampaignWaveObservation {
    if (!counters || snapshot.wave_inputs === undefined)
        return {version:1,verdict:'not_observed',reason_codes:[]};
    const inputs = economyHeroObject(snapshot.wave_inputs);
    const waves = economyHeroObject(inputs.document).waves as unknown[];
    const reasons:string[] = [];
    if (counters.waves > waves.length || (report.won === true && counters.waves !== waves.length))
        reasons.push('WAVE_COUNT_MISMATCH');
    if (counters.kills !== report.killed_enemies) reasons.push('KILL_TOTAL_MISMATCH');
    return {version:1,verdict:reasons.length ? 'flagged' : 'accepted',reason_codes:reasons};
}

function campaignWaveSkillIds(snapshot:Record<string,unknown>):string[]|null {
    if (snapshot.hero_inputs === undefined) return null;
    const hero = economyHeroObject(snapshot.hero_inputs);
    const ids = economyHeroIds(economyHeroObject(hero.definition).skill_pool);
    return ids.length <= 32 ? ids.slice().sort() : null;
}

function economyMatchSettlementBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyMatchSettlement|null {
    const scope=economyMatchScope(ctx,nk); if(scope===null)return null;
    const request=economyMatchRequest(payload),runId=economyMatchUuid(request.run_id);
    for(const key of ['stage_id','difficulty_id','hero_id'])
        if(typeof request[key]!=='string'||!String(request[key]).length||String(request[key]).length>128)throw Error('INVALID_MATCH_REQUEST');
    if(typeof request.won!=='boolean'||typeof request.base_exp!=='number'||!Number.isSafeInteger(request.base_exp)||request.base_exp<0
       ||typeof request.killed_enemies!=='number'||!Number.isSafeInteger(request.killed_enemies)||request.killed_enemies<0||request.killed_enemies>10000)
        throw Error('INVALID_MATCH_REQUEST');
    const ratio=request.objective_hp_ratio;
    if((request.won||ratio!==undefined)&&(typeof ratio!=='number'||!Number.isFinite(ratio)||ratio<0||ratio>1))throw Error('INVALID_MATCH_REQUEST');
    const report:Record<string,unknown>={run_id:runId,stage_id:request.stage_id,difficulty_id:request.difficulty_id,
        hero_id:request.hero_id,won:request.won,base_exp:request.base_exp,killed_enemies:request.killed_enemies,
        objective_hp_ratio:ratio===undefined?null:ratio};
    if (request.settlement_response_version !== undefined) {
        if (request.settlement_response_version !== 2) throw Error('INVALID_MATCH_REQUEST');
        report.settlement_response_version = 2;
    }
    if (request.wave_reached !== undefined) {
        if (typeof request.wave_reached !== 'number' || !Number.isSafeInteger(request.wave_reached)
            || request.wave_reached < 0 || request.wave_reached > 1000) throw Error('INVALID_MATCH_REQUEST');
        report.wave_reached = request.wave_reached;
    }
    if (request.boss_wave_duration_ms !== undefined) {
        if (typeof request.boss_wave_duration_ms !== 'number' || !Number.isSafeInteger(request.boss_wave_duration_ms)
            || request.boss_wave_duration_ms < 0 || request.boss_wave_duration_ms > 14400000) throw Error('INVALID_MATCH_REQUEST');
        report.boss_wave_duration_ms = request.boss_wave_duration_ms;
    }
    let waveCounters:ReturnType<typeof validateMatchWaveCounters>|null = null;
    if (request.wave_counters !== undefined) {
        waveCounters = validateMatchWaveCounters(request.wave_counters);
        report.wave_counters = request.wave_counters;
    }
    if (request.wave_skill_ids !== undefined) {
        const ids = request.wave_skill_ids;
        if (!waveCounters || !Array.isArray(ids) || ids.length !== waveCounters.skills ||
            ids.some(id => typeof id !== 'string' || !id.length || id.length > 160))
            throw Error('MATCH_WAVE_COUNTERS_INVALID');
        report.wave_skill_ids = ids;
    }
    const cat=(nk as any).__c277Catalog as C277StaticCatalog|undefined;
    // Validate the report against its durable receipt in the same round trip.
    // The commit path still rechecks for a concurrent winner.
    const packed=cat&&cat.hasPackCols;
    const params:unknown[]=[ctx.userId,scope,runId,JSON.stringify(report)];
    if(packed)params.push(JSON.stringify(Array.from(_C277_PACK_CACHE_MAP.keys())),
        JSON.stringify(Array.from(_C277_ROADMAP_SHA_CACHE_MAP.keys())));
    const snapshotExpr=packed
        ? `CASE WHEN snapshot->>'snapshot_version'='4' THEN snapshot
                WHEN pack_sha256 IN(SELECT jsonb_array_elements_text($5::jsonb))
                  AND roadmap_sha256 IN(SELECT jsonb_array_elements_text($6::jsonb))
                THEN snapshot ELSE log_economy.hydrate_match_snapshot(snapshot) END`
        : `CASE WHEN snapshot->>'snapshot_version'='4' THEN snapshot ELSE log_economy.hydrate_match_snapshot(snapshot) END`;
    const rows=nk.sqlQuery(`SELECT match_id, rule_version, ${packed?'pack_sha256, roadmap_sha256,':''}
        (${snapshotExpr})::text AS snapshot,
        COALESCE(log_economy.profile_settlement_result(match_id,$1::uuid,$2,$4::jsonb)::text,'null') AS receipt
        FROM log_economy.match_session
        WHERE user_id=ANY(log_economy.resolve_owner_aliases($1::uuid)) AND scope=$2
          AND profile_backed AND mode='campaign' AND snapshot->>'run_id'=$3`,params);
    let usedPackedFastPath=false;
    if(rows.length!==1)throw Error('MATCH_NOT_FOUND');
    const matchId=economyMatchUuid(rows[0].match_id),rawSnap=economyMatchObject(parseJsonb(rows[0].snapshot));
    const isV4Snap=Number(rawSnap.snapshot_version)===4;
    if(isV4Snap){
        const hydratedV4=economyCampaignHydrateV4ForSettlement(nk,rawSnap);
        if(hydratedV4.run_id!==runId||hydratedV4.stage_id!==report.stage_id||hydratedV4.difficulty_id!==report.difficulty_id)
            throw Error('MATCH_REPORT_CONFLICT');
        if(economyHeroObject(hydratedV4.hero_inputs).hero_id!==report.hero_id)
            throw Error('MATCH_REPORT_CONFLICT');
        if(typeof rows[0].receipt!=='string')throw Error('MATCH_RECEIPT_INVALID');
        const priorV4=economyMatchResponse(rows[0].receipt);
        if(priorV4===null&&waveCounters){
            const expected=campaignWaveSkillIds(hydratedV4);
            const supplied=report.wave_skill_ids as string[]|undefined;
            if(!expected||!supplied||expected.length!==waveCounters.skills||expected.some((id,index)=>id!==supplied[index]))
                throw Error('MATCH_WAVE_COUNTERS_INVALID');
        }
        if(priorV4===null&&hydratedV4.rule_version!==String(rows[0].rule_version))throw Error('MATCH_SNAPSHOT_INVALID');
        const waveObservation=observeCampaignWaveCounters(hydratedV4,report,priorV4===null?waveCounters:null);
        const clientBuild=typeof request.app_version==='string'&&request.app_version.length<=50?request.app_version:null;
        return {scope,matchId,report,snapshot:hydratedV4,ruleVersion:String(rows[0].rule_version),prior:priorV4,waveObservation,clientBuild,trusted:true};
    }
    const packSha=typeof rows[0].pack_sha256==='string'?rows[0].pack_sha256:'';
    const roadmapSha=typeof rows[0].roadmap_sha256==='string'?rows[0].roadmap_sha256:'';
    let snapshot=rawSnap;
    const cachedPackEntry=packSha?_C277_PACK_CACHE_MAP.get(packSha):undefined;
    const cachedRmEntry=roadmapSha?_C277_ROADMAP_SHA_CACHE_MAP.get(roadmapSha):undefined;
    if(packSha&&roadmapSha&&cachedPackEntry&&cachedRmEntry&&rawSnap.pack_ref===packSha&&!rawSnap.combat_rules){
        const cachedPack=cachedPackEntry as {wave_pack:Record<string,unknown>;combat_rules:Record<string,unknown>;hero_static:Record<string,unknown>;reward_static:Record<string,unknown>};
        const rawWave=economyHeroObject(rawSnap.wave_inputs),rawHero=economyHeroObject(rawSnap.hero_inputs),
            rawRew=economyHeroObject(rawSnap.reward_rules),rawPol=economyHeroObject(rawSnap.settlement_inputs);
        snapshot=Object.assign({},rawSnap,{
            combat_rules:cachedPack.combat_rules,
            wave_inputs:Object.assign({},cachedPack.wave_pack,{run_id:rawWave.run_id,seed:rawWave.seed}),
            hero_inputs:Object.assign({},rawHero,cachedPack.hero_static),
            reward_rules:Object.assign({},rawRew,cachedPack.reward_static),
            settlement_inputs:Object.assign({},rawPol,{version:2,roadmap:cachedRmEntry})
        });
        delete snapshot.pack_ref;
        delete (snapshot.settlement_inputs as Record<string,unknown>).roadmap_ref;
        usedPackedFastPath=true;
    }
    if(snapshot.run_id!==runId||snapshot.stage_id!==report.stage_id||snapshot.difficulty_id!==report.difficulty_id)
        throw Error('MATCH_REPORT_CONFLICT');
    if(snapshot.hero_inputs!==undefined&&economyHeroObject(snapshot.hero_inputs).hero_id!==report.hero_id)
        throw Error('MATCH_REPORT_CONFLICT');
    if(typeof rows[0].receipt!=='string')throw Error('MATCH_RECEIPT_INVALID');
    const prior=economyMatchResponse(rows[0].receipt);
    if (prior === null && waveCounters) {
        const expected = campaignWaveSkillIds(snapshot);
        const supplied = report.wave_skill_ids as string[]|undefined;
        if (!expected || !supplied || expected.length !== waveCounters.skills ||
            expected.some((id,index) => id !== supplied[index])) throw Error('MATCH_WAVE_COUNTERS_INVALID');
    }
    let preparedSnapshot=snapshot;
    let trusted=false;
    if(prior===null&&snapshot.snapshot_version!==undefined){
        if(usedPackedFastPath){
            if(snapshot.rule_version!==String(rows[0].rule_version))throw Error('MATCH_SNAPSHOT_INVALID');
            const sources=economyHeroObject(snapshot.source_versions);
            economyHeroKeys(sources,['player_heroes','player_inventory']);
            const hero=economyHeroObject(snapshot.hero_inputs),eq=economyHeroObject(snapshot.equipment_inputs),
                law=economyHeroObject(snapshot.law_inputs),wave=economyHeroObject(snapshot.wave_inputs),
                rew=economyHeroObject(snapshot.reward_rules),pol=economyHeroObject(snapshot.settlement_inputs);
            if(hero.heroes_version!==sources.player_heroes||eq.inventory_version!==sources.player_inventory
                ||hero.profile_version!==law.profile_version||hero.user_level!==law.user_level
                ||wave.run_id!==snapshot.run_id||wave.stage_id!==snapshot.stage_id||wave.difficulty_id!==snapshot.difficulty_id
                ||wave.content_version!==snapshot.content_version||rew.stage_id!==snapshot.stage_id
                ||rew.difficulty_id!==snapshot.difficulty_id||rew.max_base_exp!==wave.total_exp
                ||snapshot.max_stage_base_exp!==wave.total_exp||snapshot.min_win_duration_ms!==rew.min_win_duration_ms)
                throw Error('MATCH_SNAPSHOT_INVALID');
            economyCampaignBoostInputs(pol.boosts);
            economyCampaignReadLawInputs(law);
            economyCampaignReadEquipmentInputs(eq);
            trusted=true;
        }else{
            preparedSnapshot=economyCampaignReadSnapshot(snapshot);
            if(preparedSnapshot.rule_version!==String(rows[0].rule_version))throw Error('MATCH_SNAPSHOT_INVALID');
            trusted=true;
            if(packSha&&roadmapSha&&preparedSnapshot.snapshot_version===3){
                if(_C277_PACK_CACHE_MAP.size>=256)_C277_PACK_CACHE_MAP.clear();
                if(_C277_ROADMAP_SHA_CACHE_MAP.size>=32)_C277_ROADMAP_SHA_CACHE_MAP.clear();
                const wp=Object.assign({},preparedSnapshot.wave_inputs as Record<string,unknown>);
                delete wp.run_id;delete wp.seed;
                const hi=preparedSnapshot.hero_inputs as Record<string,unknown>;
                const rw=Object.assign({},preparedSnapshot.reward_rules as Record<string,unknown>);
                delete rw.max_base_exp;delete rw.min_win_duration_ms;
                const hs:Record<string,unknown>={definition:hi.definition,skills:hi.skills};
                if(hi.leveling!==undefined)hs.leveling=hi.leveling;
                _C277_PACK_CACHE_MAP.set(packSha,{wave_pack:wp,combat_rules:preparedSnapshot.combat_rules,hero_static:hs,reward_static:rw});
                _C277_ROADMAP_SHA_CACHE_MAP.set(roadmapSha,(preparedSnapshot.settlement_inputs as Record<string,unknown>).roadmap as Record<string,unknown>);
            }
        }
    }
    const waveObservation = observeCampaignWaveCounters(preparedSnapshot,report,prior===null?waveCounters:null);
    const clientBuild = typeof request.app_version==='string' && request.app_version.length<=50 ? request.app_version : null;
    return {scope,matchId,report,snapshot:preparedSnapshot,ruleVersion:String(rows[0].rule_version),prior,waveObservation,clientBuild,trusted};
}
function economyMatchSettlementReplay(ctx:nkruntime.Context,nk:nkruntime.Nakama,matchId:string,scope:string,report:Record<string,unknown>):string|null {
    const result=nk.sqlQuery('SELECT log_economy.profile_settlement_result($1::uuid,$2::uuid,$3,$4::jsonb)::text AS result',
        [matchId,ctx.userId,scope,JSON.stringify(report)]);
    if(result.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    return economyMatchResponse(result[0].result);
}
function economyMatchSettlementCommit(ctx:nkruntime.Context,nk:nkruntime.Nakama,request:EconomyMatchSettlement,
    verdict:'accepted'|'rejected'|'flagged',profileVersion:string,profile:unknown,response:unknown,extraWrites:unknown[],eventPlans?:unknown[],waveObservation?:CampaignWaveObservation):string {
    const params:unknown[]=[request.matchId,ctx.userId,request.scope,JSON.stringify(request.report),verdict,profileVersion,
         JSON.stringify(profile),JSON.stringify(response),JSON.stringify(extraWrites)];
    const statement=waveObservation!==undefined
        ?'SELECT log_economy.settle_profile_session_shadow($1::uuid,$2::uuid,$3,$4::jsonb,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb)::text AS result'
        :eventPlans===undefined
        ?'SELECT log_economy.settle_profile_session($1::uuid,$2::uuid,$3,$4::jsonb,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)::text AS result'
        :'SELECT log_economy.settle_profile_session_events($1::uuid,$2::uuid,$3,$4::jsonb,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb)::text AS result';
    if(eventPlans!==undefined || waveObservation!==undefined)params.push(eventPlans===undefined?null:JSON.stringify(eventPlans));
    if(waveObservation!==undefined)params.push(JSON.stringify({...waveObservation,client_build:request.clientBuild,
        sample_percent:ctx.env?.LOG_CAMPAIGN_WAVE_SAMPLE_PERCENT}));
    const rows=nk.sqlQuery(statement,params);
    if(rows.length!==1)throw Error('MATCH_RECEIPT_INVALID');
    const result=economyMatchResponse(rows[0].result); if(result===null)throw Error('MATCH_RECEIPT_INVALID');
    return result;
}
function economyMatchError(error:unknown):string {
    const text=String(error);
    const codes=['INVALID_MATCH_REQUEST','MATCH_PROTOCOL_REQUIRED','MATCH_REPORT_REQUIRED','MATCH_FEATURE_UNAVAILABLE','ECONOMY_SCOPE_REQUIRED','MATCH_WAVE_COUNTERS_INVALID','POUCH_RECOVERY_REQUIRED',
        'MATCH_NOT_FOUND','MATCH_EXPIRED','MATCH_REPORT_CONFLICT','MATCH_REQUEST_CONFLICT','MATCH_ALREADY_ACTIVE','MATCH_ALREADY_SETTLED',
        'PROFILE_VERSION_CONFLICT','ECONOMY_SCOPE_NOT_IMPORTED','ECONOMY_PROJECTION_DRIFT','MATCH_START_INCONSISTENT',
        'MATCH_SETTLEMENT_INCONSISTENT','MATCH_RECEIPT_INVALID','MATCH_START_LEGACY_CONFLICT',
        'MATCH_PROFILE_REQUIRED','MATCH_PROFILE_SETTLEMENT_REQUIRED','REJECTED_REWARD',
        'INVALID_SETTLEMENT_BUNDLE','INVALID_MATCH_START_BUNDLE','INVALID_MATCH_START_COST','INVALID_MATCH_START','MATCH_START_PLAN_INVALID','MATCH_REWARD_RULES_INVALID',
        'MATCH_REWARD_RULES_LIMIT','MATCH_REWARD_QUERY_INVALID','MATCH_SNAPSHOT_INVALID','MATCH_SNAPSHOT_VERSION_CONFLICT',
        'MATCH_HERO_INPUTS_INVALID','MATCH_HERO_INPUTS_LIMIT','MATCH_HERO_NOT_OWNED','MATCH_GROWTH_STATE_CONFLICT','MATCH_CULTIVATION_STATE_CONFLICT','MATCH_ROADMAP_INVALID','MATCH_ROADMAP_QUERY_INVALID','MATCH_BOOST_STATE_CONFLICT','MATCH_BOOST_WINDOW_CHANGED','MATCH_STAMINA_STATE_CONFLICT','MATCH_SETTLEMENT_INPUTS_INVALID',
        'MATCH_EQUIPMENT_INPUTS_INVALID','MATCH_EQUIPMENT_INPUTS_LIMIT','MATCH_EQUIPMENT_STATE_CONFLICT','MATCH_COMBAT_RULES_INVALID',
        'MATCH_LOADOUT_CATALOG_INVALID','MATCH_LOADOUT_CATALOG_LIMIT','MATCH_LOADOUT_QUERY_INVALID',
        'MATCH_LAW_INPUTS_INVALID','MATCH_LAW_STATE_INVALID','MATCH_WAVE_INPUTS_INVALID','MATCH_WAVE_INPUTS_LIMIT',
        'MATCH_CAMPAIGN_SOURCE_INVALID','MATCH_CAMPAIGN_SOURCE_LIMIT','MATCH_CAMPAIGN_CONTENT_CHANGED','CONTENT_RELEASE_UNAVAILABLE',
        'INVALID_MATCH_PROGRESSION','MATCH_PROGRESSION_CONFLICT','MATCH_PROGRESSION_REF_CONFLICT',
        'MATCH_PROGRESSION_LIMIT','MATCH_PROGRESSION_INCONSISTENT','COMBAT_PROGRESSION_INVALID',
        'INVALID_MATCH_CHECKPOINT','MATCH_CHECKPOINT_CONFLICT','MATCH_CHECKPOINT_REVISION_CONFLICT','MATCH_CHECKPOINT_INCONSISTENT',
        'MATCH_CHECKPOINT_REQUIRES_VALIDATED_PROJECTION','MATCH_CHECKPOINT_POLICY_REQUIRED','MATCH_CHECKPOINT_POUCH_CHANGED'];
    const code=text.indexOf('OPERATION_CONFLICT')>=0?'MATCH_REQUEST_CONFLICT':codes.find(value=>text.indexOf(value)>=0)||'MATCH_UNAVAILABLE';
    return JSON.stringify({success:false,code,message:'Không thể xác nhận phiên trận. Hãy thử lại.'});
}
function economyRejectionLimits(ctx:nkruntime.Context):[number,number] {
    const limit=ctx.env?.LOG_REJECTION_LIMIT_PER_WINDOW ?? '20';
    const seconds=ctx.env?.LOG_REJECTION_WINDOW_SECONDS ?? '60';
    if(!/^[0-9]{1,5}$/.test(limit)||!/^[0-9]{1,5}$/.test(seconds))throw Error('ECONOMY_UNAVAILABLE');
    const max=Number(limit),window=Number(seconds);
    if(max<1||max>1000||window<1||window>86400)throw Error('ECONOMY_UNAVAILABLE');
    return [max,window];
}
function economyProfileError(error: unknown): string {
    const text = String(error).replace('FEATURE_PROFILE_CONFLICT','PROFILE_VERSION_CONFLICT');
    const code = ['OPERATION_CONFLICT','OPERATION_RECEIPT_EXPIRED','PROFILE_VERSION_CONFLICT','ECONOMY_SCOPE_NOT_IMPORTED',
        'ECONOMY_PROJECTION_DRIFT','ECONOMY_SCOPE_REQUIRED','INVALID_PROFILE_COMMAND','RUN_MISMATCH','MAIL_EXPIRED',
        'CHECKIN_WINDOW_CHANGED','CHECKIN_STATE_CONFLICT','INVALID_CHECKIN_BUNDLE',
        'EVENT_WINDOW_CHANGED','EVENT_STATE_CONFLICT','INVALID_EVENT_BUNDLE',
        'EVENT_PROGRESS_INVALID','EVENT_PROGRESS_CONFLICT','EVENT_PROGRESS_LIMIT',
        'ELEMENT_STATE_CONFLICT','ELEMENT_RECEIPT_INVALID','ELEMENT_CONFIG_INVALID','RENAME_IDENTITY_CONFLICT','RENAME_INVENTORY_INVALID','REJECTION_RATE_LIMIT','INVALID_SWEEP_TRANSITION']
        .find(value => text.includes(value)) || 'ECONOMY_UNAVAILABLE';
    return JSON.stringify({success:false,code,message:'Không thể xác nhận thao tác. Hãy thử lại.'});
}
function economyScopeAdmission(ctx:nkruntime.Context,nk:nkruntime.Nakama):{context:nkruntime.Context,state:string,scope:string,key:string}|null {
    if(ctx.env?.LOG_SCOPE_ADMISSION_ENABLED!=='true'||ctx.env?.LOG_ECONOMY_ENABLED!=='true'||!ctx.userId)return null;
    const character=characterContext(nk);
    if((ctx.env.MULTI_SERVER_ENABLED==='true'&&!character)||(character&&character.accountId!==ctx.userId))throw Error('ECONOMY_SCOPE_REQUIRED');
    const scope=character?character.serverId+':g'+character.generation:'legacy';
    const key=scope==='legacy'?'main':scope+':main';
    const rows=nk.sqlQuery('SELECT log_economy.scope_admission_state($1::uuid,$2,$3) AS state',[ctx.userId,scope,key]);
    const state=String(rows[0]?.state||'blocked');
    if(state==='ledger')return {context:ctx,state,scope,key};
    if(state!=='legacy'&&state!=='onboard')throw Error('ECONOMY_SCOPE_NOT_IMPORTED');
    const env=Object.assign({},ctx.env);
    for(const flag of ['LOG_ECONOMY_ENABLED','LOG_EVENT_PROGRESS_ENABLED','LOG_MATCH_SESSIONS_ENABLED',
        'LOG_COMBAT_POUCH_LEDGER_ENABLED','LOG_CAMPAIGN_WAVE_SHADOW_ENABLED','LOG_CAMPAIGN_DURABLE_ENABLED','LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED'])env[flag]='false';
    return {context:Object.assign({},ctx,{env}),state,scope,key};
}
function economyStorageRuntime(base:nkruntime.Nakama,ctx:nkruntime.Context,sourceRpc:string):nkruntime.Nakama {
    if(ctx.env?.LOG_ECONOMY_ENABLED!=='true'||!ctx.userId)return base;
    const runtime:any=Object.create(base);
    const financial:Record<string,string>={player_profiles:'main',player_inventory:'items',player_heroes:'states',player_trial_tower:'main'};
    runtime.storageWrite=(writes:any[])=>{
        if(!writes.some(w=>Object.prototype.hasOwnProperty.call(financial,w.collection)))return base.storageWrite(writes);
        if(writes.length>64||writes.some(w=>(w.userId||ctx.userId)!==ctx.userId||typeof w.version!=='string'
            ||(financial[w.collection]&&w.key!==financial[w.collection])))throw Error('INVALID_PROFILE_BUNDLE');
        const context=characterContext(base);
        if((ctx.env.MULTI_SERVER_ENABLED==='true'&&!context)||(context&&context.accountId!==ctx.userId))throw Error('ECONOMY_SCOPE_REQUIRED');
        const scope=context?context.serverId+':g'+context.generation:'legacy';
        // The feature planner has already added any missing mail and delivery markers.
        if (sourceRpc === 'load_player_profile' && writes.every(w =>
            (w.collection === 'player_profiles' || w.collection === 'player_heroes') && w.version !== '*'
        ) && new Set(writes.map(w => w.collection)).size === writes.length) {
            const current = base.storageRead(writes.map(w => ({
                collection: w.collection, key: w.key, userId: ctx.userId,
            })));
            const matched = writes.map(w => current.find(row =>
                row.collection === w.collection && row.key === w.key && row.userId === ctx.userId
                && row.version === w.version && row.permissionRead === w.permissionRead
                && row.permissionWrite === w.permissionWrite
                && economyCampaignJsonIdentity(row.value) === economyCampaignJsonIdentity(w.value)
            ));
            if (matched.every(row => row !== undefined)) {
                return matched.map(row => ({
                    collection: row!.collection, key: row!.key, userId: row!.userId, version: row!.version,
                }));
            }
        }
        const targets=writes.map(w=>({collection:w.collection,key:w.key,expected_version:w.version,value:w.value}))
            .sort((a,b)=>(a.collection+'/'+a.key).localeCompare(b.collection+'/'+b.key));
        const digestRows=base.sqlQuery("SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS hash",[JSON.stringify(targets)]);
        const digest=String(digestRows[0]?.hash||'');if(!/^[a-f0-9]{64}$/.test(digest))throw Error('ECONOMY_UNAVAILABLE');
        const requestId='st_'+digest;
        const run=targets.find(w=>w.collection==='player_stage_runs');
        const command={transition_hash:digest,source_rpc:sourceRpc,run_id:run?run.value.run_id:null};
        const prior=base.sqlQuery('SELECT log_economy.profile_command_result($1::uuid,$2,$3,$4,$5::jsonb) AS result',
            [ctx.userId,scope,'storage_transition',requestId,JSON.stringify(command)]);
        const replay=prior.length?parseJsonb(prior[0].result):null;
        if(replay){if(!Array.isArray(replay.acks))throw Error('ECONOMY_UNAVAILABLE');return replay.acks;}
        let profile=targets.find(w=>w.collection==='player_profiles');
        if(!profile){
            const row=base.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
            if(!row)throw Error('PROFILE_INCOMPLETE');
            profile={collection:'player_profiles',key:'main',expected_version:row.version,value:row.value};
        }
        const ackRows=base.sqlQuery("SELECT jsonb_agg(jsonb_build_object('collection',w->>'collection','key',w->>'key','userId',$2::text,'version',md5((w->'value')::text)) ORDER BY n) AS acks FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY e(w,n)",
            [JSON.stringify(writes),ctx.userId]);
        const acks=parseJsonb(ackRows[0]?.acks);
        const response={success:true,acks};
        const result=base.sqlQuery('SELECT log_economy.commit_profile_operation($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::jsonb) AS result',
            [ctx.userId,scope,'storage_transition',requestId,JSON.stringify(command),profile.expected_version,
                JSON.stringify(profile.value),JSON.stringify(response),JSON.stringify(targets.filter(w=>w!==profile))]);
        const committed=parseJsonb(result[0]?.result);
        if(!committed||!Array.isArray(committed.acks))throw Error('ECONOMY_UNAVAILABLE');
        return committed.acks;
    };
    runtime.storageDelete=(deletes:any[])=>{
        if(deletes.some(w=>Object.prototype.hasOwnProperty.call(financial,w.collection)))throw Error('ECONOMY_FINANCIAL_DELETE_FORBIDDEN');
        return base.storageDelete(deletes);
    };
    return runtime;
}
function economyAdmittedRpc(id:string,handler:nkruntime.RpcFunction):nkruntime.RpcFunction {
    // Loading reads global configuration before load_player_profile can onboard the character.
    if (id === "get_config_bootstrap" || id === "get_game_config") return handler;
    return (ctx,logger,nk,payload)=>{
        let admission:ReturnType<typeof economyScopeAdmission>;
        try{admission=economyScopeAdmission(ctx,nk);}catch(error){return economyProfileError(error);}
        if(admission?.state==='onboard'&&id!=='load_player_profile')return economyProfileError(Error('ECONOMY_SCOPE_NOT_IMPORTED'));
        const effective=admission?admission.context:ctx;
        const reply=handler(effective,logger,economyStorageRuntime(nk,effective,id),payload);
        if(admission?.state==='onboard'){
            let result:any;try{result=JSON.parse(reply);}catch(_e){return reply;}
            if(result.success===false||result.ok===false||result.status==='error')return reply;
            try{nk.sqlQuery('SELECT log_economy.onboard_profile_resources($1::uuid,$2,$3) AS result',[ctx.userId,admission.scope,admission.key]);}
            catch(error){return economyProfileError(error);}
        }
        return reply;
    };
}
function economyProfileBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,source:string,payload:string,
    command:Record<string,unknown>):EconomyProfileCommand|null {
    if (!ctx.env || ctx.env.LOG_ECONOMY_ENABLED !== 'true') return null;
    let request:Record<string,unknown>;
    try { request=JSON.parse(payload||'{}'); } catch (_error) { throw Error('INVALID_PROFILE_COMMAND'); }
    if (!ctx.userId || !request || typeof request.request_id!=='string'
        || !/^[A-Za-z0-9_-]{1,128}$/.test(request.request_id)) throw Error('INVALID_PROFILE_COMMAND');
    const context=characterContext(nk);
    if ((ctx.env.MULTI_SERVER_ENABLED==='true'&&!context)||(context&&context.accountId!==ctx.userId))
        throw Error('ECONOMY_SCOPE_REQUIRED');
    const scope=context?context.serverId+':g'+context.generation:'legacy';
    const rows=nk.sqlQuery('SELECT log_economy.profile_command_result($1::uuid,$2,$3,$4,$5::jsonb) AS result',
        [ctx.userId,scope,source,request.request_id,JSON.stringify(command)]);
    if (!rows.length) throw Error('ECONOMY_UNAVAILABLE');
    const prior=parseJsonb(rows[0].result);
    if (prior!==null && (!prior || typeof prior!=='object' || Array.isArray(prior) || typeof prior.success!=='boolean'))
        throw Error('ECONOMY_UNAVAILABLE');
    return {scope,requestId:request.request_id,source,command,prior:prior===null?null:JSON.stringify(prior)};
}
function economyProfileCommit(ctx:nkruntime.Context,nk:nkruntime.Nakama,request:EconomyProfileCommand,
    version:string,profile:unknown,response:unknown,extraWrites:unknown[]=[]):string {
    let plannedProfile=profile,plannedExtras=extraWrites,reports:any[]=[];
    if(typeof featurePrepareWriteBatch!=='function'||typeof mailCombatPrepareWriteBatch!=='function'||typeof mailPush!=='function')throw Error('ECONOMY_UNAVAILABLE');
    try {
        const primary:any={collection:'player_profiles',key:'main',userId:ctx.userId,value:profile,version};
        const keys:Record<string,string>={player_heroes:'states',player_inventory:'items',player_stage_runs:'active'};
        const writes=extraWrites.map(value=>{
            const write=value as Record<string,unknown>;
            return {collection:write.collection,key:write.key||keys[String(write.collection)],userId:ctx.userId,
                value:write.value,version:write.expected_version};
        });
        const arcPlan=mailCombatPrepareWriteBatch(nk,ctx.userId,[primary].concat(writes));
        const plan=featurePrepareWriteBatch(nk,ctx.userId,arcPlan.writes);
        plannedProfile=primary.value;reports=arcPlan.reports.concat(plan.reports);
        plannedExtras=plan.writes.filter(write=>write!==primary).map(write=>({collection:write.collection,
            key:write.key,expected_version:write.version,value:write.value}));
    } catch(error) {
        // The winner may commit after Begin but before the feature planner's
        // profile read. Its receipt and new profile become visible together.
        if(String(error).indexOf('FEATURE_PROFILE_CONFLICT')>=0){
            const replay=economyProfileBegin(ctx,nk,request.source,JSON.stringify({request_id:request.requestId}),request.command);
            if(replay&&replay.scope===request.scope&&replay.prior!==null)return replay.prior;
        }
        throw error;
    }
    let rows:Record<string,unknown>[];
    if(request.playerAction){
        rows=nk.sqlQuery('SELECT log_economy.commit_player_action($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb) AS result',
            [ctx.userId,request.scope,request.source,request.requestId,JSON.stringify(request.command),version,
             JSON.stringify(plannedProfile),JSON.stringify(response),JSON.stringify(plannedExtras),JSON.stringify(request.playerAction)]);
    }else if(request.eventProgress!==undefined){
        if(!ctx.env||ctx.env.LOG_EVENT_PROGRESS_ENABLED!=='true'||typeof eventPrepareProgressPlans!=='function')
            throw Error('EVENT_PROGRESS_INVALID');
        const plans=eventPrepareProgressPlans(ctx,nk,plannedProfile,request.eventProgress);
        rows=nk.sqlQuery('SELECT log_economy.commit_profile_event_operation($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb) AS result',
            [ctx.userId,request.scope,request.source,request.requestId,JSON.stringify(request.command),version,
             JSON.stringify(plannedProfile),JSON.stringify(response),JSON.stringify(plannedExtras),JSON.stringify(plans)]);
    }else if(request.source==='checkin_claim'){
        const markers=plannedExtras.filter(value=>(value as Record<string,unknown>).collection==='player_daily_checkin');
        if(markers.length!==1||!request.checkinWindow)throw Error('INVALID_CHECKIN_BUNDLE');
        rows=nk.sqlQuery('SELECT log_economy.commit_checkin_operation($1::uuid,$2,$3,$4::jsonb,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb) AS result',
            [ctx.userId,request.scope,request.requestId,JSON.stringify(request.command),version,JSON.stringify(plannedProfile),JSON.stringify(response),
             JSON.stringify(plannedExtras.filter(value=>(value as Record<string,unknown>).collection!=='player_daily_checkin')),
             JSON.stringify(markers[0]),JSON.stringify(request.checkinWindow)]);
    }else if(request.source==='event_claim'){
        const markers=plannedExtras.filter(value=>(value as Record<string,unknown>).collection==='player_event_progress');
        if(markers.length!==1||!request.eventWindow)throw Error('INVALID_EVENT_BUNDLE');
        rows=nk.sqlQuery('SELECT log_economy.commit_event_operation($1::uuid,$2,$3,$4::jsonb,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb) AS result',
            [ctx.userId,request.scope,request.requestId,JSON.stringify(request.command),version,JSON.stringify(plannedProfile),JSON.stringify(response),
             JSON.stringify(plannedExtras.filter(value=>(value as Record<string,unknown>).collection!=='player_event_progress')),
             JSON.stringify(markers[0]),JSON.stringify(request.eventWindow)]);
    }else rows=nk.sqlQuery('SELECT log_economy.commit_profile_operation($1::uuid,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8::jsonb,$9::jsonb) AS result',
        [ctx.userId,request.scope,request.source,request.requestId,JSON.stringify(request.command),version,
            JSON.stringify(plannedProfile),JSON.stringify(response),JSON.stringify(plannedExtras)]);
    if (!rows.length) throw Error('ECONOMY_UNAVAILABLE');
    const result=parseJsonb(rows[0].result);
    if (!result || typeof result!=='object' || Array.isArray(result) || typeof result.success!=='boolean')
        throw Error('ECONOMY_UNAVAILABLE');
    for(const report of reports)if(!report.idempotent)mailPush(nk,ctx.userId,report.id);
    return JSON.stringify(result);
}

const purchaseStamina: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string => {
    let operation:EconomyProfileCommand|null;
    try {
        operation=economyProfileBegin(ctx,nk,'purchase_stamina',_payload,{});
        if (operation && operation.prior!==null) return operation.prior;
    } catch (error) { return economyProfileError(error); }
    const config=staminaConfig(nk);
    const staminaAmount=config.stamina_purchase_amount, prices=config.stamina_purchase_prices;
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId }
    ]);
    if (stored.length === 0) {
        return JSON.stringify({ success: false, message: "Không tìm thấy hồ sơ người chơi" });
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
            message: "Đã đạt giới hạn mua thể lực trong ngày",
            purchases_today: purchasesToday
        });
    }
    const currentStamina = staminaClamp(nk, profile.stamina);
    if (currentStamina + staminaAmount > staminaStorageMax(nk))
        return JSON.stringify({ success: false, error_code: "STAMINA_CAPACITY_EXCEEDED", error_params: { amount: staminaAmount }, message: "Không đủ chỗ chứa thêm " + staminaAmount + " thể lực." });
    const gemCost = prices[purchasesToday];
    const prevGemsStamina = Number(parseJsonObject(profile.resources).gems || 0);
    if (gemCost > 0 && typeof refundCheckGemSpendAllowed === 'function') {
        const sc = characterContext(nk);
        const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : '', sc ? sc.generation : 0);
        if (!check.allowed && check.errorJson) return check.errorJson;
    }
    const debit = debitResource(profile, "gems", gemCost);
    if (!debit.success) {
        return JSON.stringify({
            success: false,
            error_code: debit.error_code,
            error_params: debit.error_params,
            message: debit.message,
            gem_cost: gemCost,
            purchases_today: purchasesToday,
            gems: Number(parseJsonObject(profile.resources).gems || 0)
        });
    }
    const staminaAdded = staminaAmount;
    profile.stamina = currentStamina + staminaAdded;
    profile.stamina_purchase_day = today;
    profile.stamina_purchases_today = purchasesToday + 1;
    const response = {
        success: true,
        stamina_added: staminaAdded,
        stamina: profile.stamina,
        gems: debit.remaining,
        gem_cost: gemCost,
        purchases_today: purchasesToday + 1,
        purchases_remaining: prices.length - purchasesToday - 1,
        purchase_day: today
    };
    const recordStaminaSpend = (): void => {
        if (gemCost > 0 && typeof refundRecordGemSpend === 'function') {
            try {
                const sc = characterContext(nk);
                const opId = operation ? `purchase_stamina:${operation.requestId}` : `purchase_stamina:${today}:${purchasesToday + 1}`;
                refundRecordGemSpend(nk, { operationId: opId, userId: ctx.userId, serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0, amount: gemCost, source: 'purchase_stamina', actor: 'player', priorRealBalance: prevGemsStamina });
            } catch (_rfErr) {}
        }
    };
    if (operation) {
        try {
            const committed = economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response);
            try { if (JSON.parse(committed).success === true) recordStaminaSpend(); } catch (_e) {}
            return committed;
        }
        catch (error) { return economyProfileError(error); }
    }
    nk.storageWrite([{
        collection: "player_profiles", key: "main", userId: ctx.userId,
        value: profile, permissionRead: 1, permissionWrite: 0,
        version: profileObject.version
    }]);
    recordStaminaSpend();
    return JSON.stringify(response);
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
        return JSON.stringify({ success: false, message: "Yêu cầu mua tướng không hợp lệ" });
    }
    let operation:EconomyProfileCommand|null;
    try {
        operation=economyProfileBegin(ctx,nk,'purchase_hero',payload,{hero_id:heroId,currency_id:currencyId});
        if (operation && operation.prior!==null) return operation.prior;
    } catch (error) { return economyProfileError(error); }

    const rows = nk.sqlQuery(
        "SELECT id, display_name, price, require FROM game_heroes WHERE id = $1",
        [heroId]
    );
    if (rows.length === 0) {
        return JSON.stringify({ success: false, message: "Tướng không tồn tại" });
    }

    const hero = rows[0];
    const price = parseJsonObject(hero.price);
    const requirement = parseJsonObject(hero.require);
    const cost = Number(price[currencyId] || 0);
    const isFree = Number(price.gold || 0) <= 0 && Number(price.gems || 0) <= 0;
    if (!isFree && (!Number.isSafeInteger(cost) || cost <= 0)) {
        return JSON.stringify({ success: false, message: "Tướng không bán bằng loại tiền này" });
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
        return JSON.stringify({ success: false, message: "Hồ sơ người chơi chưa đầy đủ" });
    }

    const profile = parseJsonObject(profileObject.value);
    const heroesData = parseJsonObject(heroesObject.value);
    const heroes = Array.isArray(heroesData.heroes) ? heroesData.heroes : [];
    const state = heroes.find((entry: any) => entry && String(entry.hero_id || "") === heroId);
    if (!state) {
        return JSON.stringify({ success: false, message: "Thiếu dữ liệu tướng" });
    }
    if (state.owned === true) {
        return JSON.stringify({ success: false, message: "Bạn đã sở hữu tướng này" });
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
            error_code: requiredVip > 0 ? "HERO_UNLOCK_LEVEL_OR_VIP_REQUIRED" : "HERO_UNLOCK_LEVEL_REQUIRED",
            error_params: requiredVip > 0 ? { level: requiredLevel, vip: requiredVip } : { level: requiredLevel },
            message: `Yêu cầu cấp ${requiredLevel}` +
                (requiredVip > 0 ? ` hoặc VIP ${requiredVip}` : "")
        });
    }

    const prevGemsHero = Number(parseJsonObject(profile.resources).gems || 0);
    if (!isFree && currencyId === 'gems' && typeof refundCheckGemSpendAllowed === 'function') {
        const sc = characterContext(nk);
        const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : '', sc ? sc.generation : 0);
        if (!check.allowed && check.errorJson) return check.errorJson;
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

    const response = {
        success: true,
        message: `Đã mở khóa ${String(hero.display_name || heroId)}`,
        hero_id: heroId,
        currency_id: currencyId,
        cost: isFree ? 0 : cost,
        remaining: debit.remaining
    };
    const recordHeroSpend = (): void => {
        if (!isFree && currencyId === 'gems' && typeof refundRecordGemSpend === 'function') {
            try {
                const sc = characterContext(nk);
                const opId = operation ? `purchase_hero:${operation.requestId}` : `purchase_hero:${heroId}:${ctx.userId}`;
                refundRecordGemSpend(nk, { operationId: opId, userId: ctx.userId, serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0, amount: cost, source: 'purchase_hero', actor: 'player', priorRealBalance: prevGemsHero });
            } catch (_rfErr) {}
        }
    };
    if (operation) {
        try {
            const committed = economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response,
                [{collection:'player_heroes',expected_version:heroesObject.version,value:{heroes}}]);
            try { if (JSON.parse(committed).success === true) recordHeroSpend(); } catch (_e) {}
            return committed;
        }
        catch (error) { return economyProfileError(error); }
    }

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
    recordHeroSpend();

    logger.info("Hero purchased user=%s hero=%s currency=%s cost=%d", ctx.userId, heroId, currencyId, isFree ? 0 : cost);
    return JSON.stringify(response);
};

interface StageStartObservation {
    type:string; amount:number; context:Record<string,string>; ref_id:string;
}
interface StageStartPlan {
    readonly rawResponse?:unknown;
    readonly response:string;
    writes:nkruntime.StorageWriteRequest[];
    observations:StageStartObservation[];
}
function stageStartCombatActiveReply(run: any): Record<string, unknown> {
    const stageId = String(run?.stage_id || "");
    const activeMode = run?.mode === "ruins" ? "ruins" : (stageId === "stage_trial_tower" ? "trial_tower" : "campaign");
    return {
        success: false,
        code: "COMBAT_ACTIVE",
        message: "Đang có trận chiến chưa kết thúc",
        active_mode: activeMode,
        active_run_id: String(run?.run_id || ""),
        active_stage_id: stageId
    };
}
function stageStartReply(value:unknown,writes:nkruntime.StorageWriteRequest[]=[],observations:StageStartObservation[]=[]):StageStartPlan {
    // The durable planner consumes the object, not a stringify/parse copy of the encounter.
    let encoded:string|undefined;
    return {rawResponse:value,get response(){return encoded ?? (encoded=JSON.stringify(value));},writes,observations};
}
function prepareStageStart(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,inputs?:nkruntime.StorageObject[]):StageStartPlan {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_) { return stageStartReply({ success: false, message: "Dữ liệu yêu cầu không hợp lệ" }); }
    const stageId = String(req.stage_id || "");
    const levelId = String(req.level_id || "");
    if (!stageId || !levelId) return stageStartReply({ success: false, message: "Ải không hợp lệ" });
    const stored = inputs ? inputs.filter(row=>row.collection==="player_profiles") : nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (stored.length === 0) return stageStartReply({ success: false, message: "Hồ sơ người chơi chưa đầy đủ" });
    // Planning mutates stamina and unlocks. The snapshot must see the original profile.
    const profile = parseJsonObject(inputs ? JSON.parse(JSON.stringify(stored[0].value)) : stored[0].value);
    const stageRequirement = nk.sqlQuery("SELECT arc_id, stage_rules FROM game_stages WHERE id=$1", [stageId]);
    if (stageRequirement.length && String(stageRequirement[0].arc_id || "") === "arc_0" && !isConfigAdmin(ctx)) {
        return stageStartReply({ success: false, code: "FORBIDDEN", message: "Diễn Võ Trường chỉ dành cho quản trị viên." });
    }
    if (stageRequirement.length) {
        const rules = parseJsonObject(stageRequirement[0].stage_rules);
        if (rules.required_user_level !== undefined) {
            const required = Number(rules.required_user_level);
            if (!Number.isSafeInteger(required) || required < 1 || required > progressionMaxUserLevel(nk)) return stageStartReply({success:false,code:"STAGE_CONFIG_INVALID",message:"Cấu hình cấp độ yêu cầu của ải không hợp lệ"});
            const current = Math.max(1,Number(profile.level || 1));
            if (current < required) return stageStartReply({success:false,code:"STAGE_LEVEL_REQUIRED",error_code:"STAGE_LEVEL_REQUIRED",error_params:{required_level:required,current_level:current},required_level:required,current_level:current,message:"Yêu cầu nhân vật đạt cấp " + required});
        }
    }
    const sweepBlock = sweepCombatError(profile);
    if (sweepBlock) return stageStartReply(sweepBlock);
    if(req.combat_items_protocol!==1)return stageStartReply({success:false,code:"CLIENT_UPDATE_REQUIRED",message:"Vui lòng cập nhật phiên bản mới để đồng bộ túi vật phẩm chiến đấu"});
    if ((profile.breakthrough || {}).in_tribulation === true) return stageStartReply({success:false,code:'COMBAT_ACTIVE',message:'Đang trong trận Thiên Kiếp',active_mode:'tribulation',active_encounter_id:String((profile.breakthrough || {}).encounter_id || '')});
    const existingRuns=inputs?inputs.filter(row=>row.collection==="player_stage_runs"):nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}]);
    if(existingRuns.length&&existingRuns[0].value.status==='active'&&Number(existingRuns[0].value.expires_at_ms)>Date.now()){
        const run=existingRuns[0].value;
        if(run.match_session_id)return stageStartReply(stageStartCombatActiveReply(run));
        if(typeof req.request_id==='string'&&req.request_id===run.start_request_id&&run.stage_id===stageId&&run.difficulty_id===levelId)return stageStartReply({success:true,run_id:run.run_id,encounter_plan:run.encounter_plan||null,hero_growth_input:run.hero_growth_input,talisman:run.talisman,than_luan_snapshot:run.than_luan_snapshot,domain_snapshot:run.domain_snapshot||{},stamina_cost:0,stamina_remaining:profile.stamina});
        return stageStartReply(stageStartCombatActiveReply(run));
    }
    const pendingPouches=inputs?inputs.filter(row=>row.collection==="player_combat_items"):nk.storageRead([{collection:"player_combat_items",key:"active",userId:ctx.userId}]);
    if(pendingPouches.length&&!pendingPouches[0].value.closed)return stageStartReply({success:false,code:"POUCH_RECOVERY_REQUIRED",message:"Vui lòng đối soát túi vật phẩm trận trước đó"});
    if(req.config_version!==undefined&&typeof getActiveRemoteConfig==='function'&&typeof enemyCatalogVersion==='function'&&enemyCatalogVersion(nk)!=='0'){
        const activeCfgVer=getActiveRemoteConfig(nk)?.version;
        if(Number.isSafeInteger(activeCfgVer)&&Number(req.config_version)!==activeCfgVer)
            return stageStartReply({success:false,code:409,reason:'CONFIG_UPDATED',config_version:activeCfgVer,message:'Cấu hình đã thay đổi. Vui lòng đồng bộ trước khi bắt đầu trận.'});
    }
    if(stageRequirement.length){
        const stageRules=parseJsonObject(stageRequirement[0].stage_rules);
        if(Number(stageRules.stage_designer_version)===1&&req.stage_plan_version!==1)return stageStartReply({success:false,code:'CLIENT_UPDATE_REQUIRED',message:'Vui lòng cập nhật phiên bản game mới'});
        if((Number(stageRules.stage_designer_version)===1||Number(stageRules.enemy_framework_version)===2)&&req.enemy_catalog_version!==enemyCatalogVersion(nk))
            return stageStartReply({success:false,code:409,reason:'CONFIG_UPDATED',message:'Dữ liệu ải đã cập nhật; vui lòng tải lại trước khi vào trận'});
    }
    if(stageId==='stage_0_admin_test'||stageId==='stage_0_admin_performance') {
        if(levelId!=='normal')return stageStartReply({success:false,code:'INVALID_STAGE_LEVEL'});
        if(!isConfigAdmin(ctx))return stageStartReply({success:false,code:'FORBIDDEN'});
        const state=talismanCreateStageRun(nk,ctx.userId,stageId,levelId,typeof req.hero_id==='string'?req.hero_id:undefined);
        state.run.combat_items_protocol=1;
        state.run.server_exp_multiplier_bps=typeof progressionServerExpBps==='function'?progressionServerExpBps(nk):10000;
        profile.activity={type:'combat',activity_id:state.run.run_id};
        return stageStartReply({success:true,run_id:state.run.run_id,than_luan_snapshot:state.run.than_luan_snapshot,meridian_snapshot:state.run.meridian_snapshot,domain_snapshot:state.run.domain_snapshot||{},stamina_cost:0,stamina_remaining:profile.stamina},
            [{collection:'player_profiles',key:'main',userId:ctx.userId,value:profile,version:stored[0].version,permissionRead:1,permissionWrite:0},
             {collection:'player_stage_runs',key:'active',userId:ctx.userId,value:state.run,version:state.version,permissionRead:1,permissionWrite:0}]);
    }
    // A run must never charge stamina if its mandatory grading/reward rules
    // cannot also be used at settlement on this release.
    try{sweepConfig(nk);}catch(_error){return stageStartReply({success:false,code:'SWEEP_CONFIG_INVALID',message:'Cấu hình chấm điểm ải chưa khả dụng'});}
    // Migrate campaign completions produced before final-stage cross-arc
    // unlocking existed, before validating the requested stage.
    progressionReconcileCampaignUnlocks(nk, profile);
    progressionReconcileArcModes(nk, profile);
    if (typeof sweepReconcileStageGrades === "function") sweepReconcileStageGrades(profile);
    const unlock = (Array.isArray(profile.unlocked_stages) ? profile.unlocked_stages : [])
        .find((entry: any) => entry && String(entry.stage_id || entry) === stageId);
    const unlockedLevels = unlock && typeof unlock === "object" && Array.isArray(unlock.unlocked_levels)
        ? unlock.unlocked_levels : (unlock ? ["normal"] : []);
    if (!progressionArcModeAllowed(nk,profile,stageId,levelId)) return stageStartReply({success:false,code:"ARC_MODE_LOCKED",message:"Hoàn thành độ khó trước trong arc và ải trước trong độ khó hiện tại."});
    if (unlockedLevels.indexOf(levelId) === -1) return stageStartReply({ success: false, message: "Độ khó này chưa được mở khóa" });
    const rows = nk.sqlQuery("SELECT stamina_cost FROM game_stage_levels WHERE stage_id = $1 AND level_id = $2", [stageId, levelId]);
    if (rows.length === 0) return stageStartReply({ success: false, message: "Không tìm thấy độ khó của ải" });
    const cost = Math.max(0, Number(rows[0].stamina_cost || 0));
    const stamina = Math.max(0, Number(profile.stamina || 0));
    if (stamina < cost) return stageStartReply({ success: false, message: "Không đủ thể lực", stamina_cost: cost, stamina });
    profile.stamina = stamina - cost;
    if (cost > 0) {
        const regenCap = staminaMax(nk);
        if (stamina >= regenCap && profile.stamina < regenCap) {
            profile.last_stamina_update = Math.floor(Date.now() / 1000);
        }
    }
	const runState = talismanCreateStageRun(nk, ctx.userId, stageId, levelId, typeof req.hero_id === "string" ? req.hero_id : undefined, inputs);
    runState.run.combat_items_protocol=1;
    runState.run.server_exp_multiplier_bps=typeof progressionServerExpBps==='function'?progressionServerExpBps(nk):10000;
    try {
        const plan=stageRequirement.length&&Number(parseJsonObject(stageRequirement[0].stage_rules).stage_designer_version)===1?campaignRunPlan(nk,stageId,levelId,runState.run.run_id):null;
        if(plan){if(plan.content_version!==runState.run.enemy_catalog_version||plan.content_version!==enemyCatalogVersion(nk))return stageStartReply({success:false,code:'CONFIG_CHANGED',message:'Vui lòng tải lại cấu hình'});runState.run.encounter_plan=plan;runState.run.max_stage_base_exp=plan.total_exp;}
        if(typeof req.request_id==='string'&&req.request_id.length<=128)runState.run.start_request_id=req.request_id;
    } catch(_error){return stageStartReply({success:false,code:'STAGE_CONFIG_INVALID',message:'Không thể chuẩn bị dữ liệu trận đấu'});}
	profile.activity={type:'combat',activity_id:runState.run.run_id};
	const writes:nkruntime.StorageWriteRequest[] = [
		{ collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
			permissionRead: 1, permissionWrite: 0, version: stored[0].version },
		{ collection: "player_stage_runs", key: "active", userId: ctx.userId, value: runState.run,
			permissionRead: 1, permissionWrite: 0, version: runState.version }
	];
	return stageStartReply({ success: true, stamina_cost: cost, stamina_remaining: profile.stamina,
		run_id: runState.run.run_id, encounter_plan:runState.run.encounter_plan||null, than_luan_snapshot:runState.run.than_luan_snapshot, meridian_snapshot:runState.run.meridian_snapshot, domain_snapshot:runState.run.domain_snapshot||{}, talisman: runState.run.talisman }, writes,
        cost > 0 ? [{type:'stamina_spent',amount:cost,context:{stage_id:stageId,difficulty_id:levelId},ref_id:String(runState.run.run_id)}] : []);
}
interface EconomyCampaignStartPlan {
    response:string;
    prepared?:{request:EconomyMatchStartCommand;snapshot:Record<string,unknown>;
        profile:nkruntime.StorageWriteRequest;run:nkruntime.StorageWriteRequest;observations:StageStartObservation[];trusted?:boolean};
}
function economyCampaignJsonIdentity(input:unknown):string {
    const normalize=(value:unknown):unknown=>{
        if(Array.isArray(value))return value.map(normalize);
        if(value!==null&&typeof value==='object'){
            const sorted:Record<string,unknown>=Object.create(null);
            for(const key of Object.keys(value).sort())sorted[key]=normalize((value as Record<string,unknown>)[key]);
            return sorted;
        }
        return value;
    };
    return JSON.stringify(normalize(input));
}
function economyCampaignClientEncounter(wave:Record<string,unknown>):Record<string,unknown> {
    const doc=economyHeroObject(wave.document),framework=economyHeroObject(wave.framework);
    const encounter=economyCampaignResolveWave(doc,framework,String(wave.difficulty_id),Number(wave.seed),String(wave.content_version));
    if(encounter.version!==2)return encounter;
    const templates=economyHeroObject(framework.loadout_templates||{});
    for(const stageWave of encounter.stage.waves)for(const entry of stageWave.entries){
        const id=entry.loadout_template_id;
        if(typeof id!=='string'||!Array.isArray(entry.elements)||entry.elements.length!==1||entry.random_elements)continue;
        const list=economyHeroObject(templates[id])[String(entry.elements?.[0])];
        if(!Array.isArray(list))throw Error('MATCH_WAVE_INPUTS_INVALID');
        entry.skills=list;
        delete entry.loadout_template_id;
    }
    return encounter;
}
function economyCampaignPrepareStart(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyCampaignStartPlan|null {
    const request=economyMatchStartBegin(ctx,nk,payload);
    if(request===null)return null;
    if(request.prior!==null)return {response:request.prior};
    if(typeof request.command.hero_id!=='string')throw Error('MATCH_HERO_INPUTS_INVALID');
    // One request-local read. Never retain player data on the static catalog.
    const hasCat=!!(nk as any).__c277Catalog;
    const inputs=hasCat?nk.storageRead([
        {collection:'player_profiles',key:'main',userId:ctx.userId},
        {collection:'player_stage_runs',key:'active',userId:ctx.userId},
        {collection:'player_combat_items',key:'active',userId:ctx.userId},
        {collection:'player_heroes',key:'states',userId:ctx.userId},
        {collection:'player_inventory',key:'items',userId:ctx.userId}
    ]):undefined;
    // A previous start may have committed between the receipt lookup and this read.
    // Recheck the exact command before rejecting a different, active run.
    const active=inputs?.find(row=>row.collection==='player_stage_runs' && row.key==='active' && row.userId===ctx.userId)?.value;
    if(active?.status==='active' && active.match_session_id && Number(active.expires_at_ms)>Date.now()){
        const winner=economyMatchStartBegin(ctx,nk,payload);
        return {response:winner?.prior??JSON.stringify(stageStartCombatActiveReply(active))};
    }
    const plan=prepareStageStart(ctx,nk,payload,inputs),response=economyMatchObject(plan.rawResponse??JSON.parse(plan.response));
    if(response.success!==true){
        const winner=economyMatchStartBegin(ctx,nk,payload);
        return {response:winner?.prior??plan.response};
    }
    if(!plan.writes.length)throw Error('MATCH_START_LEGACY_CONFLICT');
    const profile=plan.writes.find(row=>row.collection==='player_profiles'&&row.key==='main'&&row.userId===ctx.userId);
    const run=plan.writes.find(row=>row.collection==='player_stage_runs'&&row.key==='active'&&row.userId===ctx.userId);
    if(plan.writes.length!==2||!profile||!run)throw Error('MATCH_START_PLAN_INVALID');
    const rows=inputs||nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
        {collection:'player_heroes',key:'states',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
    const source=(collection:string,key:string):nkruntime.StorageObject=>{
        const found=rows.filter(row=>row.collection===collection&&row.key===key&&row.userId===ctx.userId);
        if(found.length!==1)throw Error('MATCH_START_PLAN_INVALID');return found[0];
    };
    const original=source('player_profiles','main');
    if(original.version!==profile.version)throw Error('PROFILE_VERSION_CONFLICT');
    const plannedRun=economyMatchObject(run.value),plannedProfile=economyMatchObject(profile.value);
    const useV4 = typeof c401IsV4Enabled==='function' && c401IsV4Enabled(ctx,nk);
    if(useV4){
        const reqObj=economyMatchRequest(payload);
        const expectedRelId=typeof reqObj.release_id==='string'&&reqObj.release_id.length>0?reqObj.release_id:undefined;
        const v4Built=economyCampaignSnapshotV4(nk,ctx.userId,String(request.command.hero_id),original,
            source('player_heroes','states'),source('player_inventory','items'),String(request.command.stage_id),
            String(request.command.difficulty_id),String(plannedRun.run_id),String(request.command.enemy_catalog_version),expectedRelId);
        const snapV4=v4Built.snapshot,sumV4=economyHeroObject(snapV4.summary),stageSlice=v4Built.stageSlice;
        const headerV4=c401LoadReleaseHeader(nk,String(snapV4.release_id));
        if(!progressionArcModeAllowed(economyCampaignRoadmapScope(nk,headerV4.roadmap,true).nk,plannedProfile,String(request.command.stage_id),String(request.command.difficulty_id)))
            throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
        if(response.stamina_cost!==sumV4.stamina_cost||response.stamina_remaining!==plannedProfile.stamina
            ||Number(economyMatchObject(original.value).stamina)-Number(sumV4.stamina_cost)!==plannedProfile.stamina
            ||plannedRun.stage_id!==request.command.stage_id||plannedRun.difficulty_id!==request.command.difficulty_id
            ||plannedRun.enemy_catalog_version!==snapV4.content_version||plannedRun.max_stage_base_exp!==sumV4.max_stage_base_exp
            ||plannedRun.min_win_duration_ms!==sumV4.min_win_duration_ms)
            throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
        const runBase=Object.assign({},plannedRun),responseBase=Object.assign({},response);
        const heroDef=economyHeroObject(v4Built.heroBlob.definition);
        const prefV4=economyHeroObject(snapV4.player_ref);
        if(Array.isArray(heroDef.balance_x)){
            const growthInput:Record<string,unknown>={hero_id:prefV4.hero_id,level:prefV4.hero_level,
                attributes:heroDef.attributes,level_up_stats:heroDef.level_up_stats,balance_x:heroDef.balance_x};
            if(Number(heroDef.formula_version)===2){
                growthInput.formula_version=2;
                growthInput.balance_stats=heroDef.balance_stats;
                growthInput.combat_rates=heroDef.combat_rates;
            }
            Object.assign(runBase,{hero_growth_input:growthInput});
            Object.assign(responseBase,{hero_growth_input:growthInput});
        }
        const encV4={version:2,stage_id:stageSlice.stage_id,difficulty_id:stageSlice.difficulty_id,
            content_version:snapV4.content_version,seed:snapV4.seed,
            stage:stageSlice.stage_doc,total_count:stageSlice.total_count,total_exp:stageSlice.total_exp};
        const encJsonLen=economyCampaignJsonSize(encV4);
        const inlineEnc=encJsonLen<48000;
        const waveRef=String(stageSlice.stage_sha256);
        delete runBase.encounter_plan;delete responseBase.encounter_plan;
        const domainSnap=inputs&&plannedRun.domain_snapshot?plannedRun.domain_snapshot:typeof hdBattleSnapshot==='function'
            ?hdBattleSnapshot(nk,ctx.userId,economyMatchObject(original.value),String(request.command.hero_id),Number(prefV4.hero_level)||1)
            :{};
        run.value=Object.assign({},runBase,
            {release_id:snapV4.release_id,stage_sha256:waveRef,wave_seed:snapV4.seed,wave_pack_ref:waveRef},
            {talisman:v4Built.talismanProjection,than_luan_snapshot:v4Built.lawActive,domain_snapshot:domainSnap});
        const hPool=economyHeroIds(heroDef.skill_pool);
        const waveSkillIds=hPool.length<=32?hPool.slice().sort():null;
        return {response:JSON.stringify(Object.assign({},responseBase,
            inlineEnc?{release_id:snapV4.release_id,encounter_plan:encV4}:{release_id:snapV4.release_id,wave_pack_ref:waveRef},
            {talisman:v4Built.talismanProjection,than_luan_snapshot:v4Built.lawActive,domain_snapshot:domainSnap},
            waveSkillIds===null?{}:{wave_skill_ids:waveSkillIds})),
            prepared:{request,snapshot:snapV4,profile,run,observations:plan.observations,trusted:true}};
    }
    const snapshot=economyCampaignSnapshot(nk,ctx.userId,String(request.command.hero_id),original,
        source('player_heroes','states'),source('player_inventory','items'),String(request.command.stage_id),
        String(request.command.difficulty_id),String(plannedRun.run_id),String(request.command.enemy_catalog_version),ctx.env?.C277_PREWARM_STAGE_ID);
    const policy=hasCat?economyHeroObject(snapshot.settlement_inputs):economyCampaignReadSettlementInputs(snapshot.settlement_inputs);
    if(policy.version===2&&!progressionArcModeAllowed(economyCampaignRoadmapScope(nk,policy.roadmap,hasCat).nk,plannedProfile,String(request.command.stage_id),String(request.command.difficulty_id)))throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
    const wave=hasCat?economyHeroObject(snapshot.wave_inputs):economyCampaignReadWaveInputs(snapshot.wave_inputs);
    let encounter:Record<string,unknown>;
    if(hasCat&&plannedRun.encounter_plan&&economyHeroObject(plannedRun.encounter_plan).version===1){
        const plannedEnc=economyHeroObject(plannedRun.encounter_plan);
        if(plannedEnc.stage_id!==wave.stage_id||plannedEnc.difficulty_id!==wave.difficulty_id
            ||plannedEnc.content_version!==wave.content_version||plannedEnc.seed!==wave.seed
            ||plannedEnc.total_exp!==wave.total_exp||plannedEnc.total_count!==wave.total_count)
            throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
        encounter=plannedEnc;
    }else{
        // Resolve once. The client projection also validates the selected template.
        encounter=economyCampaignClientEncounter(wave);
        if(encounter.version===1?economyCampaignJsonIdentity(plannedRun.encounter_plan)!==economyCampaignJsonIdentity(encounter):plannedRun.encounter_plan!=null)
            throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
    }
    if(response.stamina_cost!==snapshot.stamina_cost||response.stamina_remaining!==plannedProfile.stamina
        ||Number(economyMatchObject(original.value).stamina)-Number(snapshot.stamina_cost)!==plannedProfile.stamina
        ||plannedRun.stage_id!==request.command.stage_id||plannedRun.difficulty_id!==request.command.difficulty_id
        ||plannedRun.enemy_catalog_version!==snapshot.content_version||plannedRun.max_stage_base_exp!==snapshot.max_stage_base_exp
        ||plannedRun.min_win_duration_ms!==snapshot.min_win_duration_ms)
        throw Error('MATCH_CAMPAIGN_CONTENT_CHANGED');
    const talisman=economyCampaignTalismanProjection(snapshot.equipment_inputs,hasCat);
    const law=hasCat?economyHeroObject(snapshot.law_inputs):economyCampaignReadLawInputs(snapshot.law_inputs),aura=law.active===null?{}:law.active;
    let wavePackRef:string|null=null;
    if(encounter.version===2){
        const refKey=hasCat && ctx.env?.C277_PREWARM_STAGE_ID===wave.stage_id
            ? 'wave-ref:v1:'+JSON.stringify([(nk as any).__c277Catalog.stamp,wave.stage_id,wave.difficulty_id,wave.content_version]) : '';
        const hint=refKey?c277BootText(nk,refKey):'';
        if(/^[0-9a-f]{64}$/.test(hint))wavePackRef=hint;
        else{
            const found=nk.sqlQuery('SELECT pack_sha256 FROM log_economy.campaign_wave_pack_catalog WHERE stage_id=$1 AND difficulty_id=$2 AND content_version=$3',
                [wave.stage_id,wave.difficulty_id,wave.content_version]);
            if(found.length)wavePackRef=String(found[0].pack_sha256);
            else{
                const pack=Object.assign({},wave);delete pack.run_id;delete pack.seed;
                wavePackRef=String(nk.sqlQuery(
                    'SELECT log_economy.register_campaign_wave_pack($1::jsonb) AS ref',[JSON.stringify(pack)])[0].ref);
            }
            if(refKey && /^[0-9a-f]{64}$/.test(wavePackRef)){
                try{nk.localcachePut(C277_BOOT_KEY+refKey,wavePackRef,180);}catch(_){ /* SQL remains authoritative. */ }
            }
        }
        if(!/^[0-9a-f]{64}$/.test(wavePackRef))throw Error('CAMPAIGN_WAVE_PACK_UNAVAILABLE');
    }
    const runBase=Object.assign({},plannedRun),responseBase=Object.assign({},response);
    const heroInputs=cpObject(snapshot.hero_inputs);
    const definition=cpObject(heroInputs.definition);
    if (Array.isArray(definition.balance_x)) {
        const growthInput: Record<string, unknown> = {hero_id:heroInputs.hero_id,level:heroInputs.hero_level,
            attributes:definition.attributes,level_up_stats:definition.level_up_stats,balance_x:definition.balance_x};
        if (Number(definition.formula_version) === 2) {
            growthInput.formula_version = 2;
            growthInput.balance_stats = definition.balance_stats;
            growthInput.combat_rates = definition.combat_rates;
        }
        Object.assign(runBase,{hero_growth_input:growthInput});
        Object.assign(responseBase,{hero_growth_input:growthInput});
    }
    if(wavePackRef){delete runBase.encounter_plan;delete responseBase.encounter_plan;}
    const domainSnap=inputs&&plannedRun.domain_snapshot?plannedRun.domain_snapshot:typeof hdBattleSnapshot==='function'
        ?hdBattleSnapshot(nk,ctx.userId,economyMatchObject(original.value),String(request.command.hero_id),Number(heroInputs.hero_level)||1)
        :{};
    run.value=Object.assign({},runBase,wavePackRef?{wave_pack_ref:wavePackRef,wave_seed:wave.seed}:{encounter_plan:encounter},
        {talisman,than_luan_snapshot:aura,domain_snapshot:domainSnap});
    const waveSkillIds=campaignWaveSkillIds(snapshot);
    return {response:JSON.stringify(Object.assign({},responseBase,wavePackRef?{wave_pack_ref:wavePackRef}:{encounter_plan:encounter},
        {talisman,than_luan_snapshot:aura,domain_snapshot:domainSnap},
        waveSkillIds===null?{}:{wave_skill_ids:waveSkillIds})),
        prepared:{request,snapshot,profile,run,observations:plan.observations,trusted:hasCat}};
}
function economyCampaignCommitStart(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,ttlSeconds:number):string|null {
    nk=c277WithStaticCatalog(nk);
    const plan=economyCampaignPrepareStart(ctx,nk,payload);
    if(!plan)return null;
    if(!plan.prepared)return plan.response;
    const p=plan.prepared;
    let eventPlans:unknown[];
    try {
        if(ctx.env?.LOG_EVENT_PROGRESS_ENABLED!=='true')throw Error('EVENT_PROGRESS_INVALID');
        eventPlans=eventPrepareProgressPlans(ctx,nk,p.profile.value,p.observations);
    }catch(error){
        const winner=economyMatchStartBegin(ctx,nk,payload);
        if(winner&&winner.prior!==null)return winner.prior;
        throw error;
    }
    const startedRaw=economyMatchStartCommit(ctx,nk,p.request,p.snapshot,String(p.snapshot.rule_version),ttlSeconds,
        p.profile.version as string,p.profile.value,p.trusted?plan.response:JSON.parse(plan.response),p.run.version as string,p.run.value,eventPlans,p.trusted===true);
    if(typeof recordTelemetryEvent==='function'){
        try{
            const started=JSON.parse(startedRaw||'{}');
            if(started&&started.success===true){
                const cmd:any=(p.request&&p.request.command)||{};
                const runVal:any=(p.run&&p.run.value)||{};
                const profVal:any=(p.profile&&p.profile.value)||{};
                const stageId=String(cmd.stage_id||runVal.stage_id||'');
                const matchKey=String(started.match_session_id||started.run_id||runVal.run_id||'');
                const arcRows=stageId?nk.sqlQuery('SELECT arc_id FROM game_stages WHERE id=$1',[stageId]):[];
                const cp=Number(profVal?.combat_power?.total||profVal?.combat_power||0);
                recordTelemetryEvent(nk,null,{
                    eventName:'stage_start',
                    userId:ctx.userId,
                    releaseId:String((p.snapshot as any)?.release_id||''),
                    eventKey:matchKey?'stage_start:'+matchKey:undefined,
                    props:{
                        arc_id:arcRows.length?String(arcRows[0].arc_id||''):'',
                        stage_id:stageId,
                        difficulty:String(cmd.difficulty_id||runVal.difficulty_id||''),
                        hero_id:String(cmd.hero_id||runVal.hero_id||profVal.selected_hero_id||''),
                        combat_power:Number.isFinite(cp)?Math.round(cp):0,
                        recommended_power:Number(runVal.recommended_power||0),
                        match_id:matchKey,
                    },
                });
            }
        }catch(_telErr){}
    }
    return startedRaw;
}
interface EconomyCampaignSettlementPlan {
    response:string;
    prepared?:{request:EconomyMatchSettlement;profile:nkruntime.StorageWriteRequest;
        extraWrites:{collection:string;expected_version:string;value:unknown}[];
        observations:StageSettlementObservation[];leaderboardProfile?:Record<string,unknown>;
        refreshPlayerScores?:boolean;runLeaderboard?:RunLeaderboardStats;enforcementRejected?:boolean};
}
function economyCampaignRejectedPlan(ctx:nkruntime.Context,nk:nkruntime.Nakama,
    request:EconomyMatchSettlement):EconomyCampaignSettlementPlan {
    const rows=nk.storageRead([
        {collection:'player_profiles',key:'main',userId:ctx.userId},
        {collection:'player_stage_runs',key:'active',userId:ctx.userId},
        {collection:'player_combat_items',key:'active',userId:ctx.userId}]);
    const profile=rows.find(row=>row.collection==='player_profiles');
    const run=rows.find(row=>row.collection==='player_stage_runs');
    const pouch=rows.find(row=>row.collection==='player_combat_items');
    if(pouch&&economyMatchObject(pouch.value).closed!==true)throw Error('POUCH_RECOVERY_REQUIRED');
    if(!profile||!run||!profile.version||!run.version)throw Error('RUN_MISMATCH');
    const profileValue=JSON.parse(JSON.stringify(profile.value));
    const runValue=JSON.parse(JSON.stringify(run.value));
    if(runValue.run_id!==request.report.run_id||runValue.match_session_id!==request.matchId
        ||runValue.stage_id!==request.report.stage_id||runValue.difficulty_id!==request.report.difficulty_id
        ||runValue.status!=='active')throw Error('RUN_MISMATCH');
    if(profileValue.activity!==undefined){
        const activity=economyMatchObject(profileValue.activity);
        if(activity.type!=='combat'||activity.activity_id!==runValue.run_id)throw Error('RUN_MISMATCH');
        delete profileValue.activity;
    }
    runValue.status='settled';runValue.result='rejected';delete runValue.encounter_plan;
    const response=JSON.stringify({success:false,code:'MATCH_REJECTED',
        message:'Không thể xác nhận kết quả trận.',run_id:runValue.run_id,
        match_session_id:request.matchId,rewards_granted:false});
    return {response,prepared:{request,profile:{collection:'player_profiles',key:'main',
        userId:ctx.userId,version:profile.version,value:profileValue},
        extraWrites:[{collection:'player_stage_runs',expected_version:run.version,value:runValue}],
        observations:[],enforcementRejected:true}};
}
function economyCampaignPrepareSettlement(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyCampaignSettlementPlan|null {
    const request=economyMatchSettlementBegin(ctx,nk,payload);
    if(request===null)return null;
    if(request.prior!==null)return {response:request.prior};
    if(ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true'){
        if(request.waveObservation.verdict==='not_observed')throw Error('MATCH_REPORT_REQUIRED');
        if (request.waveObservation.verdict === 'flagged') {
            try {
                return economyCampaignRejectedPlan(ctx, nk, request);
            } catch (error) {
                if (error instanceof Error && error.message === 'RUN_MISMATCH') {
                    const prior = economyMatchSettlementReplay(ctx, nk, request.matchId, request.scope, request.report);
                    if (prior !== null) return {response: prior};
                }
                throw error;
            }
        }
    }
    const snapshot=request.snapshot;
    if((snapshot.snapshot_version!==3&&snapshot.snapshot_version!==4)||economyHeroObject(snapshot.reward_rules).version!==2
        ||economyHeroObject(snapshot.settlement_inputs).version!==2)throw Error('MATCH_SNAPSHOT_VERSION_CONFLICT');
    const plan=prepareStageSettlement(ctx,nk,JSON.stringify(request.report),snapshot.reward_rules,
        snapshot.equipment_inputs,snapshot.hero_inputs,snapshot.settlement_inputs,snapshot.law_inputs,undefined,request.trusted===true);
    const response=economyMatchObject(JSON.parse(plan.response));
    if(response.success!==true){
        // A concurrent winner can settle between Begin and the business read.
        const winner=economyMatchSettlementBegin(ctx,nk,payload);
        return {response:winner&&winner.prior!==null?winner.prior:plan.response};
    }
    const expected:Record<string,string>={player_profiles:'main',player_heroes:'states',player_inventory:'items',player_stage_runs:'active'};
    const seen=new Set<string>();
    for(const row of plan.writes){
        if(!Object.prototype.hasOwnProperty.call(expected,row.collection)||row.key!==expected[row.collection]
            ||row.userId!==ctx.userId||typeof row.version!=='string'||!row.version.length||row.version==='*'
            ||seen.has(row.collection))throw Error('INVALID_SETTLEMENT_BUNDLE');
        seen.add(row.collection);
    }
    if(seen.size!==4)throw Error('INVALID_SETTLEMENT_BUNDLE');
    const profile=plan.writes.find(row=>row.collection==='player_profiles') as nkruntime.StorageWriteRequest;
    const run=economyMatchObject((plan.writes.find(row=>row.collection==='player_stage_runs') as nkruntime.StorageWriteRequest).value);
    if(run.run_id!==request.report.run_id||run.match_session_id!==request.matchId||run.stage_id!==request.report.stage_id
        ||run.difficulty_id!==request.report.difficulty_id||run.status!=='settled')throw Error('INVALID_SETTLEMENT_BUNDLE');
    if (request.report.settlement_response_version === 2) {
        // The client reads current state separately. Replay only the historical reward.
        const inventory = plan.writes.find(row => row.collection === 'player_inventory')!;
        const versions = nk.sqlQuery('SELECT md5(($1::jsonb)::text) AS version', [JSON.stringify(inventory.value)]);
        if (versions.length !== 1 || typeof versions[0].version !== 'string') throw Error('INVALID_SETTLEMENT_BUNDLE');
        response.inventory_version = versions[0].version;
        response.settlement_response_version = 2;
        delete response.inventory;
        delete response.resources;
        delete response.profile;
        delete response.hero;
    }
    return {response:JSON.stringify(Object.assign({},response,{run_id:request.report.run_id,match_session_id:request.matchId})),
        prepared:{request,profile,extraWrites:plan.writes.filter(row=>row!==profile).map(row=>({collection:row.collection,
            expected_version:row.version as string,value:row.value})),observations:plan.observations,leaderboardProfile:plan.leaderboardProfile,refreshPlayerScores:plan.refreshPlayerScores,runLeaderboard:plan.runLeaderboard}};
}
function economyCampaignCommitSettlement(ctx:nkruntime.Context,nk:nkruntime.Nakama,
    plan:EconomyCampaignSettlementPlan,verdict:'accepted'|'flagged'):string {
    if(!plan.prepared)return plan.response;
    const prepared=plan.prepared;
    const replay=()=>economyMatchSettlementReplay(ctx,nk,prepared.request.matchId,prepared.request.scope,prepared.request.report);
    const prior=replay();if(prior!==null)return prior;
    if(prepared.enforcementRejected===true){
        return economyMatchSettlementCommit(ctx,nk,prepared.request,'rejected',prepared.profile.version as string,
            prepared.profile.value,JSON.parse(plan.response),prepared.extraWrites,[],prepared.request.waveObservation);
    }
    if(verdict!=='accepted'&&verdict!=='flagged')throw Error('REJECTED_REWARD');
    let plans:unknown[];
    try {
        if(!ctx.env||ctx.env.LOG_EVENT_PROGRESS_ENABLED!=='true'||typeof eventPrepareProgressPlans!=='function')throw Error('EVENT_PROGRESS_INVALID');
        plans=eventPrepareProgressPlans(ctx,nk,prepared.profile.value,prepared.observations.map(row=>({type:row.type,amount:row.amount,context:row.context})));
    }catch(error){const winner=replay();if(winner!==null)return winner;throw error;}
    const committed=economyMatchSettlementCommit(ctx,nk,prepared.request,verdict,prepared.profile.version as string,
        prepared.profile.value,JSON.parse(plan.response),prepared.extraWrites,plans,
        ctx.env?.LOG_CAMPAIGN_WAVE_SHADOW_ENABLED==='true'?prepared.request.waveObservation:undefined);
    let computedPower: any = null;
    if(prepared.refreshPlayerScores!==false&&prepared.leaderboardProfile&&typeof writePlayerLeaderboardRecords==='function'){
        try{
            const leaderboardProfile=prepared.leaderboardProfile.meridian_progress===undefined&&typeof mrdReadPlayerRows==='function'
                ? {...prepared.leaderboardProfile,meridian_progress:mrdReadPlayerRows(nk,ctx.userId,prepared.leaderboardProfile)}
                : prepared.leaderboardProfile;
            const hero=prepared.extraWrites.find(row=>row.collection==='player_heroes');
            const inventory=prepared.extraWrites.find(row=>row.collection==='player_inventory');
            computedPower=hero&&inventory&&typeof calculatePreparedCombatPower==='function'
                ? calculatePreparedCombatPower(nk,ctx.userId,leaderboardProfile,readCombatPowerCatalog(nk),hero.value,inventory.value,true):null;
            writePlayerLeaderboardRecords(nk,ctx.userId,leaderboardProfile,String(leaderboardProfile.display_name||''),true,0,computedPower,true);
        }catch(_lbErr){}
    }
    if(prepared.leaderboardProfile&&prepared.runLeaderboard&&typeof writeStageRunLeaderboardRecords==='function'){
        try{writeStageRunLeaderboardRecords(nk,ctx.userId,prepared.leaderboardProfile,prepared.runLeaderboard,String(prepared.leaderboardProfile.display_name||''));}catch(_runLbErr){}
    }
    if(verdict==='accepted'&&typeof maybeRecordStageLowestClear==='function'){
        const clearObs=prepared.observations.find(row=>row.type==='specific_stage_clear');
        if(clearObs){
            const profileObj=(prepared.leaderboardProfile||prepared.profile.value) as Record<string,unknown>;
            let clearPower=extractCombatPowerScore(computedPower||profileObj?.combat_power);
            let clearName=String(profileObj?.display_name||'');
            let clearAvatar=String(profileObj?.avatar_url||'');
            if(clearPower<=0&&typeof extractProfileCombatPower==='function'){
                const info=extractProfileCombatPower(nk,ctx.userId,profileObj);
                clearPower=info.power;
                if(!clearName)clearName=info.displayName;
                if(!clearAvatar)clearAvatar=info.avatarUrl;
            }
            maybeRecordStageLowestClear(
                ctx,null,nk,
                String(clearObs.context?.stage_id||''),
                String(clearObs.context?.difficulty_id||''),
                clearPower,
                clearName,
                clearAvatar,
                String(prepared.runLeaderboard?.hero_id||'')
            );
        }
    }
    if(typeof recordStageEndTelemetry==='function'){
        try{
            const rep:any=(prepared.request&&prepared.request.report)||{};
            const runWrite=prepared.extraWrites.find(row=>row.collection==='player_stage_runs');
            const runVal:any=runWrite?runWrite.value:{};
            const profVal:any=prepared.profile.value||{};
            const stageId=String(rep.stage_id||runVal.stage_id||'');
            const arcRows=stageId?nk.sqlQuery('SELECT arc_id FROM game_stages WHERE id=$1',[stageId]):[];
            const parsedResp=JSON.parse(plan.response||'{}');
            const won=Boolean(prepared.runLeaderboard?prepared.runLeaderboard.won:runVal.won===true);
            const durSec=Math.max(0,Math.round((Number(runVal.settled_at_ms||Date.now())-Number(runVal.started_at_ms||Date.now()))/1000));
            const snapHero:any=prepared.request?.snapshot?.hero_inputs||{};
            const oldLv=Math.max(1,Number(snapHero.user_level||profVal.level||1));
            const newLv=Math.max(1,Number(profVal.level||1));
            const cpScore=typeof extractCombatPowerScore==='function'?extractCombatPowerScore(computedPower||profVal.combat_power):0;
            recordStageEndTelemetry(nk,null,ctx.userId,{
                won,
                matchId:String(prepared.request.matchId||''),
                runId:String(rep.run_id||runVal.run_id||''),
                arcId:arcRows.length?String(arcRows[0].arc_id||''):'',
                stageId,
                difficultyId:String(rep.difficulty_id||runVal.difficulty_id||''),
                heroId:String(prepared.runLeaderboard?.hero_id||runVal.hero_id||rep.hero_id||''),
                durationSec:durSec,
                failWave:Number(rep.wave_reached||prepared.runLeaderboard?.wave_reached||0),
                combatPower:cpScore,
                recommendedPower:Number(runVal.recommended_power||0),
                grade:String(parsedResp.grade||''),
                failReason:won?'':String(rep.fail_reason||verdict||'defeat'),
                oldLevel:oldLv,
                newLevel:newLv,
            });
        }catch(_telErr){}
    }
    return committed;
}
const startStage:nkruntime.RpcFunction=(ctx,_logger,nk,payload):string=>{
    nk=c277WithStaticCatalog(nk);
    const plan=prepareStageStart(ctx,nk,payload);
    if(plan.writes.length) nk.storageWrite(plan.writes);
    for(const observation of plan.observations) eventRecord(nk,ctx.userId,observation.type,observation.amount,observation.context,observation.ref_id);
    if(typeof recordTelemetryEvent==='function'){
        try{
            const resp=JSON.parse(plan.response||'{}');
            if(resp&&resp.success===true&&resp.run_id){
                const req=JSON.parse(payload||'{}');
                const stageId=String(req.stage_id||'');
                if(stageId&&stageId!=='stage_0_admin_test'&&stageId!=='stage_0_admin_performance'){
                    const runWrite=plan.writes.find(w=>w.collection==='player_stage_runs');
                    const runVal:any=runWrite?runWrite.value:{};
                    const profWrite=plan.writes.find(w=>w.collection==='player_profiles');
                    const profVal:any=profWrite?profWrite.value:{};
                    const arcRows=nk.sqlQuery('SELECT arc_id FROM game_stages WHERE id=$1',[stageId]);
                    const arcId=arcRows.length?String(arcRows[0].arc_id||''):'';
                    const cp=Number(profVal?.combat_power?.total||profVal?.combat_power||0);
                    recordTelemetryEvent(nk,_logger,{
                        eventName:'stage_start',
                        userId:ctx.userId,
                        eventKey:'stage_start:'+String(resp.run_id),
                        props:{
                            arc_id:arcId,
                            stage_id:stageId,
                            difficulty:String(req.level_id||runVal.difficulty_id||''),
                            hero_id:String(req.hero_id||runVal.hero_id||profVal.selected_hero_id||''),
                            combat_power:Number.isFinite(cp)?Math.round(cp):0,
                            recommended_power:Number(runVal.recommended_power||0),
                            match_id:String(resp.run_id),
                        },
                    });
                }
            }
        }catch(_telErr){}
    }
    return plan.response;
};

function attachCombatStartBundle(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string,
    rawResponse: string,
    mode: "campaign" | "trial_tower" | "tribulation"
): string {
    let response: any;
    try { response = JSON.parse(rawResponse || "{}"); } catch (_e) { return rawResponse; }
    if (!response || typeof response !== "object" || Array.isArray(response)) return rawResponse;
    if (response.success !== true && response.ok !== true) return rawResponse;

    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) {}

    if (typeof srCurrentRoots === "function" && !(req && req.omit_full_inventory === true)) {
        try {
            const roots = srCurrentRoots(nk);
            if (Array.isArray(roots) && roots.length >= 5) {
                response.spirit_roots = roots;
            }
        } catch (_srErr) {}
    }

    if (req && req.include_combat_pouch === true && typeof prepareCombatItems === "function") {
        let runId = "";
        if (mode === "campaign") {
            const stageId = String(req.stage_id || "");
            if (stageId !== "stage_0_admin_test" && stageId !== "stage_0_admin_performance") {
                runId = String(response.run_id || "");
            }
        } else if (mode === "tribulation") {
            runId = String(response.profile?.breakthrough?.encounter_id || response.encounter?.id || "");
        } else if (mode === "trial_tower") {
            if (response.run?.phase === "countdown") {
                runId = String(response.run.run_id || "");
            } else if (response.run_patch?.phase === "countdown") {
                runId = String(response.run_patch.run_id || req.run_id || "");
            }
        }
        if (runId) {
            try {
                const prepRaw = prepareCombatItems(ctx, logger, nk, JSON.stringify({ run_id: runId, mode }));
                const prep = JSON.parse(prepRaw || "{}");
                if (prep && prep.success === true && prep.pouch) {
                    response.combat_items_pouch = prep.pouch;
                    if (Array.isArray(prep.inventory) && req.omit_full_inventory !== true) {
                        response.combat_items_inventory = prep.inventory;
                    }
                }
            } catch (_pouchErr) {}
        }
    }

    if (req && req.compact_profile === true && response.profile && typeof response.profile === "object" && typeof encodeStageProgressV2 === "function") {
        const wireProfile = Object.assign({}, response.profile);
        wireProfile.stage_progress_v2 = encodeStageProgressV2(response.profile);
        delete wireProfile.completed_stage_levels;
        delete wireProfile.unlocked_stages;
        delete wireProfile.stage_grades;
        response.profile = wireProfile;
    }

    if (!response.release_id && typeof getActiveContentReleaseId === "function") {
        try {
            const relId = getActiveContentReleaseId(nk);
            if (relId) response.release_id = relId;
        } catch (_relErr) {}
    }

    return JSON.stringify(response);
}

const campaignStartRoute:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    nk=c277WithStaticCatalog(nk);
    if(ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true'&&ctx.env.LOG_CAMPAIGN_DURABLE_ENABLED!=='true')
        return economyMatchError('MATCH_FEATURE_UNAVAILABLE');
    if(ctx.env?.LOG_CAMPAIGN_DURABLE_ENABLED!=='true'){
        return attachCombatStartBundle(ctx,logger,nk,payload,startStage(ctx,logger,nk,payload),"campaign");
    }
    try {
        const request=economyMatchRequest(payload);
        if(request.stage_id==='stage_0_admin_test'||request.stage_id==='stage_0_admin_performance')
            return attachCombatStartBundle(ctx,logger,nk,payload,startStage(ctx,logger,nk,payload),"campaign");
        const run=nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}])[0]?.value;
        if(run && !run.match_session_id && run.status==='active' && Number(run.expires_at_ms)>Date.now()
            && run.start_request_id===request.request_id && run.stage_id===request.stage_id && run.difficulty_id===request.level_id) {
            if(ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true')return economyMatchError('MATCH_PROFILE_REQUIRED');
            return attachCombatStartBundle(ctx,logger,nk,payload,startStage(ctx,logger,nk,payload),"campaign");
        }
        talismanEnsureLegacyAdmission(nk,ctx.userId);
        const committed = economyCampaignCommitStart(ctx,nk,payload,7200);
        if(!committed)return economyMatchError('MATCH_FEATURE_UNAVAILABLE');
        return attachCombatStartBundle(ctx,logger,nk,payload,committed,"campaign");
    }catch(error){
        const coded=/^Error: ([A-Z][A-Z0-9_]{3,79})$/.exec(String(error));
        const stack=String((error as any)?.stack||'');
        const frame=/index\.js:[0-9]+:[0-9]+/.exec(stack);
        if(coded?.[1]==='MATCH_CAMPAIGN_CONTENT_CHANGED'&&logger&&typeof logger.warn==='function'){
            const command=JSON.parse(payload||'{}');
            logger.warn('campaign_content_changed frame=%s client_catalog=%s server_catalog=%s stage=%s mode=%s',
                frame?frame[0]:'NONE',String(command.enemy_catalog_version||'0'),enemyCatalogVersion(nk),
                String(command.stage_id||''),String(command.level_id||''));
        }
        if(typeof guardedRpcDiagnostic==='function')guardedRpcDiagnostic('campaign_start_detail',logger,nk,400,false,coded?coded[1]:'UNCLASSIFIED');
        else if(logger&&typeof logger.warn==='function')logger.warn('campaign_start_diagnostic code=%s frame=%s',coded?coded[1]:'UNCLASSIFIED',frame?frame[0]:'NONE');
        return economyMatchError(error);
    }
};

const campaignSettlementRoute:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    nk=c277WithStaticCatalog(nk);
    if(ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true'&&ctx.env.LOG_CAMPAIGN_DURABLE_ENABLED!=='true')
        return economyMatchError('MATCH_FEATURE_UNAVAILABLE');
    if(ctx.env?.LOG_CAMPAIGN_DURABLE_ENABLED!=='true')return awardStageProgression(ctx,logger,nk,payload);
    try {
        const request=economyMatchRequest(payload);
        const run=nk.storageRead([{collection:'player_stage_runs',key:'active',userId:ctx.userId}])[0]?.value;
        if(run && !run.match_session_id && run.run_id===request.run_id)
            return ctx.env?.LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED==='true'?economyMatchError('MATCH_PROFILE_REQUIRED'):awardStageProgression(ctx,logger,nk,payload);
        const plan=economyCampaignPrepareSettlement(ctx,nk,payload);
        if(!plan)return economyMatchError('MATCH_FEATURE_UNAVAILABLE');
        return economyCampaignCommitSettlement(ctx,nk,plan,'accepted');
    }catch(error){
        const coded=/Error: ([A-Za-z0-9_:. -]{3,100})/.exec(String(error));
        const stack=String((error as any)?.stack||'');
        const frame=/index\.js:[0-9]+:[0-9]+/.exec(stack);
        if(typeof guardedRpcDiagnostic==='function')guardedRpcDiagnostic('campaign_settle_detail',logger,nk,400,false,coded?coded[1]:'UNCLASSIFIED');
        if(logger&&typeof logger.warn==='function')logger.warn('campaign_settle_diagnostic code=%s frame=%s',coded?coded[1]:String(error).slice(0,100),frame?frame[0]:'NONE');
        return economyMatchError(error);
    }
};
