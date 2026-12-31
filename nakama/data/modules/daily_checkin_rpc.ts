// Server-authoritative, multi-campaign daily check-in.

function checkinConfig(nk: nkruntime.Nakama): any {
    const config = readContentConfig(nk, "daily_checkin");
    return config && typeof config === "object" ? config : {};
}

function checkinLocalDay(ms: number): number {
    // Campaign calendar is deliberately fixed to Vietnam time (UTC+7).
    return Math.floor((ms + 7 * 60 * 60 * 1000) / 86400000);
}

function checkinDayText(day: number): string {
    return new Date(day * 86400000).toISOString().slice(0, 10);
}

function checkinAccountCreatedAtMs(nk: nkruntime.Nakama, userId: string, fallback: number): number {
    const scope=(nk as any).__characterContext;
    if(scope) {
        const characters=nk.sqlQuery('SELECT EXTRACT(EPOCH FROM created_at)*1000 AS created_at_ms FROM player_characters WHERE account_id=$1::UUID AND server_id=$2 AND generation=$3',[userId,scope.serverId,scope.generation]);
        return characters.length?Math.max(0,Number(characters[0].created_at_ms||fallback)):fallback;
    }
    const rows = nk.sqlQuery("SELECT EXTRACT(EPOCH FROM create_time) * 1000 AS created_at_ms FROM users WHERE id = $1::UUID", [userId]);
    return rows.length > 0 ? Math.max(0, Number(rows[0].created_at_ms || fallback)) : fallback;
}

function checkinServerOpenedAtMs(nk: nkruntime.Nakama, fallback: number): number {
    const scope = (nk as any).__characterContext;
    const serverId = scope ? scope.serverId : "s001";
    try {
        const rows = nk.sqlQuery(`SELECT EXTRACT(EPOCH FROM COALESCE(
            (SELECT a.created_at FROM server_operation_audit a WHERE a.server_id = s.server_id AND a.action = 'enable' ORDER BY a.created_at ASC LIMIT 1),
            s.opens_at, s.created_at
        )) * 1000 AS opened_at_ms FROM game_servers s WHERE s.server_id = $1`, [serverId]);
        if (rows.length > 0 && Number(rows[0].opened_at_ms) > 0) return Math.max(0, Number(rows[0].opened_at_ms));
    } catch (_e) {}
    return fallback;
}

function checkinCampaigns(config: any): any[] {
    const definitions = Array.isArray(config.campaigns) && config.campaigns.length > 0 ? config.campaigns : [config];
    return definitions.map((raw: any) => {
        const campaign = raw && typeof raw === "object" ? raw : {};
        const duration = Math.max(1, Math.floor(Number(campaign.duration_days || config.duration_days || 30)));
        const cycle = Math.max(1, Math.floor(Number(campaign.cycle_index || 1)));
        const offsetDays = campaign.offset_days !== undefined ? Math.max(0, Math.floor(Number(campaign.offset_days))) : (cycle - 1) * duration;
        return {
            campaign_id: String(campaign.campaign_id || config.campaign_id || "daily_checkin"),
            title: String(campaign.title || config.title || "ĐIỂM DANH"),
            subtitle: String(campaign.subtitle || config.subtitle || ""),
            start_mode: String(campaign.start_mode || config.start_mode || "server_opened"),
            starts_at: String(campaign.starts_at || ""),
            ends_at: String(campaign.ends_at || ""),
            duration_days: duration,
            cycle_index: cycle,
            offset_days: offsetDays,
            catchup_gem_cost: Math.max(0, Math.floor(Number(campaign.catchup_gem_cost || config.catchup_gem_cost || 50))),
            priority: Math.floor(Number(campaign.priority || 0)),
            days: (Array.isArray(campaign.days) && campaign.days.length > 0 ? campaign.days : (config.days || [])).slice(0, duration)
        };
    }).filter((campaign: any) => campaign.campaign_id.length > 0 && Array.isArray(campaign.days) && campaign.days.length > 0);
}

function checkinCampaignStartMs(campaign: any, accountCreatedAtMs: number, serverOpenedAtMs: number = 0): number {
    if (campaign.start_mode === "fixed") {
        const parsed = Date.parse(String(campaign.starts_at || ""));
        return isNaN(parsed) ? 0 : parsed;
    }
    if (campaign.start_mode === "server_opened") {
        const baseMs = serverOpenedAtMs > 0 ? serverOpenedAtMs : accountCreatedAtMs;
        if (baseMs <= 0) return 0;
        const baseDay = checkinLocalDay(baseMs) + Math.max(0, Math.floor(Number(campaign.offset_days || 0)));
        return baseDay * 86400000 - 7 * 60 * 60 * 1000;
    }
    return accountCreatedAtMs;
}

function checkinCampaignWindow(campaign: any, now: number, accountCreatedAtMs: number, serverOpenedAtMs: number = 0): any {
    const startMs = checkinCampaignStartMs(campaign, accountCreatedAtMs, serverOpenedAtMs);
    if (startMs <= 0) return { active: false, start_ms: 0, end_ms: 0, open_day: 0 };
    const startDay = checkinLocalDay(startMs);
    const duration = Math.max(1, Number(campaign.duration_days || 30));
    let endMs = (startDay + duration) * 86400000 - 7 * 60 * 60 * 1000;
    if (campaign.ends_at) {
        const configuredEnd = Date.parse(String(campaign.ends_at));
        if (!isNaN(configuredEnd)) endMs = configuredEnd;
    }
    const openDay = checkinLocalDay(now) - startDay + 1;
    return { active: now >= startMs && now < endMs && openDay >= 1 && openDay <= duration,
        start_ms: startMs, end_ms: endMs, open_day: openDay };
}

function checkinSelectCampaign(config: any, now: number, accountCreatedAtMs: number, serverOpenedAtMs: number = 0): any {
    const active = checkinCampaigns(config).map((campaign: any) => {
        return { campaign, window: checkinCampaignWindow(campaign, now, accountCreatedAtMs, serverOpenedAtMs) };
    }).filter((entry: any) => entry.window.active);
    active.sort((a: any, b: any) => Number(b.campaign.priority) - Number(a.campaign.priority)
        || Number(b.window.start_ms) - Number(a.window.start_ms));
    return active.length > 0 ? active[0] : null;
}

function checkinStorageKey(campaignId: string): string {
    return ("campaign_" + campaignId.replace(/[^A-Za-z0-9_.-]/g, "_")).slice(0, 120);
}

function checkinState(source: any, campaignId: string, startMs: number): any {
    const raw = source && typeof source === "object" ? source : {};
    const claimed = Array.isArray(raw.claimed_days) ? raw.claimed_days : [];
    return {
        campaign_id: campaignId,
        started_at_ms: startMs,
        claimed_days: claimed.map((d: any) => Math.floor(Number(d)))
            .filter((d: number, index: number, all: number[]) => d > 0 && all.indexOf(d) === index),
        last_claim_date: String(raw.last_claim_date || ""),
        last_free_claim_date: String(raw.last_free_claim_date || "")
    };
}

function checkinStatusFor(state: any, campaign: any, window: any): any {
    const duration = Math.max(1, Math.floor(Number(campaign.duration_days || campaign.days.length || 30)));
    const openDay = Number(window.open_day || 0);
    const claimed: number[] = state.claimed_days.slice().sort((a: number, b: number) => a - b);
    let earliestMissedDay = 0;
    for (let day = 1; day < openDay && day <= duration; day++) {
        if (claimed.indexOf(day) < 0) { earliestMissedDay = day; break; }
    }
    const todayClaimed = openDay >= 1 && openDay <= duration && claimed.indexOf(openDay) >= 0;
    return {
        active: Boolean(window.active), campaign_id: campaign.campaign_id,
        campaign_title: campaign.title, campaign_subtitle: campaign.subtitle,
        duration_days: duration, started_at_ms: Number(window.start_ms), ends_at_ms: Number(window.end_ms),
        today_day: Math.max(0, Math.min(openDay, duration)), claimed_days: claimed,
        earliest_missed_day: earliestMissedDay,
        can_claim_today: Boolean(window.active) && !todayClaimed,
        can_catchup: Boolean(window.active) && earliestMissedDay > 0,
        catchup_gem_cost: campaign.catchup_gem_cost,
        last_claim_date: String(state.last_claim_date || ""),
        last_free_claim_date: String(state.last_free_claim_date || ""),
        days: campaign.days
    };
}

function vipCheckinStatus(nk:nkruntime.Nakama,status:any,level:number):any {
    const config=vipBenefitsConfig(nk);
    return Object.assign({},status,{vip_level:level,vip_reward_multiplier:1+level*config.reward_bonus_per_level,
        days:status.days.map((day:any)=>Object.assign({},day,{base_grants:day.grants,grants:vipScaleRewardGrants(nk,day.grants,level)}))});
}

function checkinGrantItem(items: any[], itemId: string, amount: number): boolean {
    if (/^talisman_[1-9][0-9]*$/.test(itemId) && talismanGrantError(items,itemId,amount)) return false;
    if (!itemId || amount <= 0) return false;
    const existing = items.find((entry: any) => entry && String(entry.item_id || "") === itemId && entry.unique !== true);
    if (existing) existing.quantity = Math.max(0, Number(existing.quantity || 0)) + amount;
    else items.push({ item_id: itemId, quantity: amount, acquired_at: new Date().toISOString() });
    return true;
}

function checkinApplyGrants(nk: nkruntime.Nakama, profile: any, items: any[], grants: any[]): any[] | null {
    const issued: any[] = [];
    for (const raw of grants) {
        if (!raw || typeof raw !== "object") return null;
        const type = String(raw.type || "");
        const amount = Math.max(0, Math.floor(Number(raw.amount || 0)));
        if (amount <= 0) return null;
        if (type === "resource") {
            const id = String(raw.id || "");
            if (id !== "gold" && id !== "gems") return null;
            profile.resources = profile.resources || {};
            profile.resources[id] = Math.max(0, Number(profile.resources[id] || 0)) + amount;
            issued.push({ type, id, amount });
        } else if (type === "stamina") {
            profile.stamina = staminaClamp(nk, Number(profile.stamina || 0) + amount);
            issued.push({ type, amount });
        } else if (type === "item" || type === "random_item") {
            let itemId = String(raw.id || "");
            if (type === "random_item") {
                const pool = Array.isArray(raw.pool) ? raw.pool : [];
                if (pool.length === 0) return null;
                itemId = String(pool[Math.floor(Math.random() * pool.length)] || "");
            }
            const reward = {type:"item",id:itemId,amount};
            const grants = /^talisman_[1-9][0-9]*$/.test(itemId) ? talismanRewardPlan(nk,items,[reward]) : [reward];
            if (!grants) return null;
            for (const line of grants) {
                if (!line.id || nk.sqlQuery("SELECT id FROM game_items WHERE id = $1", [line.id]).length === 0) return null;
                if (!checkinGrantItem(items, line.id, line.amount)) return null;
                issued.push(line);
            }
        } else return null;
    }
    return issued;
}

function checkinReadState(nk: nkruntime.Nakama, userId: string, campaign: any, window: any): any {
    const key = checkinStorageKey(campaign.campaign_id);
    const requests: nkruntime.StorageReadRequest[] = [{ collection: "player_daily_checkin", key, userId }];
    // One-time migration path for the original account-created campaign.
    if (campaign.start_mode === "account_created") requests.push({ collection: "player_daily_checkin", key: "campaign", userId });
    const objects = nk.storageRead(requests);
    const current = objects.find((entry: any) => entry.key === key);
    const legacy = objects.find((entry: any) => entry.key === "campaign");
    const source = current ? current.value : (legacy ? legacy.value : {});
    return { key, object: current, state: checkinState(source, campaign.campaign_id, window.start_ms) };
}

const dailyCheckinStatus: nkruntime.RpcFunction = (ctx, _logger, nk, _payload): string => {
    const config = checkinConfig(nk);
    const now = Date.now();
    const accountCreatedAtMs = checkinAccountCreatedAtMs(nk, ctx.userId, now);
    const serverOpenedAtMs = checkinServerOpenedAtMs(nk, accountCreatedAtMs);
    const selected = checkinSelectCampaign(config, now, accountCreatedAtMs, serverOpenedAtMs);
    if (!selected) return JSON.stringify({ success: true, active: false, campaign_id: "", claimed_days: [], days: [] });
    const stored = checkinReadState(nk, ctx.userId, selected.campaign, selected.window);
    if (!stored.object) {
        const created = nk.storageWrite([{ collection: "player_daily_checkin", key: stored.key, userId: ctx.userId,
            value: stored.state, permissionRead: 1, permissionWrite: 0, version: "*" }]);
        if (created.length !== 1) return JSON.stringify({ success: false, active: false, message: "Không thể khởi tạo dữ liệu điểm danh" });
    }
    const vip=readVipProgress(nk,ctx.userId,monetizationMode(ctx));
    return JSON.stringify(Object.assign({ success: true }, vipCheckinStatus(nk,checkinStatusFor(stored.state, selected.campaign, selected.window),vip.level)));
};

function economyCheckinBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyProfileCommand|null {
    if(!ctx.env||ctx.env.LOG_ECONOMY_ENABLED!=='true')return null;
    if(typeof payload!=='string'||payload.length>8192)throw Error('INVALID_PROFILE_COMMAND');
    let raw:unknown;
    try{raw=JSON.parse(payload||'{}');}catch(_error){throw Error('INVALID_PROFILE_COMMAND');}
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_PROFILE_COMMAND');
    const request=raw as Record<string,unknown>;
    if(typeof request.campaign_id!=='string'||!/^[A-Za-z0-9_.-]{1,111}$/.test(request.campaign_id)
        ||typeof request.day!=='number'||!Number.isSafeInteger(request.day)||request.day<1)throw Error('INVALID_PROFILE_COMMAND');
    return economyProfileBegin(ctx,nk,'checkin_claim',payload,{campaign_id:request.campaign_id,day:request.day});
}
const dailyCheckinClaim: nkruntime.RpcFunction = (ctx, _logger, nk, payload): string => {
    const enabled=!!ctx.env&&ctx.env.LOG_ECONOMY_ENABLED==='true';
    let operation:EconomyProfileCommand|null=null;
    try {
        if(enabled){
            operation=economyCheckinBegin(ctx,nk,payload);
            if(!operation)throw Error('ECONOMY_UNAVAILABLE');
            if(operation.prior!==null)return operation.prior;
        }
        const result=dailyCheckinClaimPlan(ctx,nk,payload,operation);
        if(operation&&JSON.parse(result).success!==true){
            const replay=economyProfileBegin(ctx,nk,operation.source,JSON.stringify({request_id:operation.requestId}),operation.command);
            if(replay&&replay.prior!==null)return replay.prior;
        }
        return result;
    }catch(error){
        if(!enabled)throw error;
        if(operation){
            try {
                const replay=economyProfileBegin(ctx,nk,operation.source,JSON.stringify({request_id:operation.requestId}),operation.command);
                if(replay&&replay.prior!==null)return replay.prior;
            }catch(replayError){return economyProfileError(replayError);}
        }
        return economyProfileError(error);
    }
};

function dailyCheckinClaimPlan(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,operation:EconomyProfileCommand|null):string {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return JSON.stringify({ success: false, message: "Dữ liệu yêu cầu không hợp lệ" }); }
    const config = checkinConfig(nk);
    const now = Date.now();
    const accountCreatedAtMs = checkinAccountCreatedAtMs(nk, ctx.userId, now);
    const serverOpenedAtMs = checkinServerOpenedAtMs(nk, accountCreatedAtMs);
    const selected = checkinSelectCampaign(config, now, accountCreatedAtMs, serverOpenedAtMs);
    if (!selected) return JSON.stringify({ success: false, error_code: "CHECKIN_NO_ACTIVE_CAMPAIGN", message: "Hiện không có chiến dịch điểm danh nào đang mở", active: false });
    if (req.campaign_id && String(req.campaign_id) !== selected.campaign.campaign_id) {
        return JSON.stringify({ success: false, error_code: "CHECKIN_CAMPAIGN_CHANGED", message: "Chiến dịch điểm danh đã thay đổi; vui lòng tải lại và thử lại" });
    }
    if(operation)operation.checkinWindow={starts_at_ms:selected.window.start_ms,ends_at_ms:selected.window.end_ms,
        duration_days:selected.campaign.duration_days,legacy_migration:selected.campaign.start_mode==='account_created'};
    const objects = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId }
    ]);
    const profileObject = objects.find((o: any) => o.collection === "player_profiles");
    const inventoryObject = objects.find((o: any) => o.collection === "player_inventory");
    if (!profileObject || !inventoryObject) return JSON.stringify({ success: false, message: "Dữ liệu người chơi chưa đầy đủ" });
    const stored = checkinReadState(nk, ctx.userId, selected.campaign, selected.window);
    const state = stored.state;
    const authoritativeVip=readVipProgress(nk,ctx.userId,monetizationMode(ctx));
    const status = vipCheckinStatus(nk,checkinStatusFor(state, selected.campaign, selected.window),authoritativeVip.level);
    const requestedDay = Math.floor(Number(req.day || 0));
    if (requestedDay <= 0 || requestedDay > status.today_day) return JSON.stringify({ success: false, error_code: "CHECKIN_REWARD_UNAVAILABLE", message: "Phần thưởng chưa thể nhận lúc này", state: status });
    if (status.claimed_days.indexOf(requestedDay) >= 0) return JSON.stringify({ success: false, error_code: "CHECKIN_ALREADY_CLAIMED", message: "Phần thưởng đã được nhận", state: status });
    let claimMode = "";
    if (requestedDay === status.today_day && status.can_claim_today) claimMode = "free";
    else if (requestedDay === status.earliest_missed_day && status.can_catchup) claimMode = "catchup";
    else return JSON.stringify({ success: false, error_code: "CHECKIN_CATCHUP_ORDER_REQUIRED", message: "Cần nhận bù các ngày bỏ lỡ trước đó", state: status });
    const day = selected.campaign.days.find((entry: any) => Math.floor(Number(entry.day)) === requestedDay);
    if (!day || !Array.isArray(day.grants)) return JSON.stringify({ success: false, message: "Cấu hình phần thưởng không hợp lệ" });
    const profile = profileObject.value || {};
    const inventoryValue = inventoryObject.value || { items: [] };
    const items = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
    const cost = claimMode === "catchup" ? status.catchup_gem_cost : 0;
    profile.resources = profile.resources || {};
    const prevGemsCheckin = Number(profile.resources.gems || 0);
    if (cost > 0 && typeof refundCheckGemSpendAllowed === 'function') {
        const sc = characterContext(nk);
        const check = refundCheckGemSpendAllowed(nk, ctx.userId, sc ? sc.serverId : '', sc ? sc.generation : 0);
        if (!check.allowed && check.errorJson) return check.errorJson;
    }
    if (Number(profile.resources.gems || 0) < cost) return JSON.stringify({ success: false, message: "Không đủ Ngọc để điểm danh bù", gem_cost: cost, state: status });
    profile.resources.gems = Math.max(0, Number(profile.resources.gems || 0) - cost);
    const grants = checkinApplyGrants(nk, profile, items, vipScaleRewardGrants(nk,day.grants,authoritativeVip.level));
    if (!grants) return JSON.stringify({ success: false, message: "Cấu hình phần thưởng không hợp lệ" });
    const grantedGems = grants.filter((g: any) => g && g.type === 'resource' && g.id === 'gems').reduce((s: number, g: any) => s + Math.max(0, Number(g.amount || 0)), 0);
    const grantedGold = grants.filter((g: any) => g && g.type === 'resource' && g.id === 'gold').reduce((s: number, g: any) => s + Math.max(0, Number(g.amount || 0)), 0);
    const grantedItems: Record<string, number> = {};
    for (const g of grants) {
        if (g && g.type === 'item' && g.id && !/^talisman_[1-9][0-9]*$/.test(g.id)) {
            grantedItems[g.id] = (grantedItems[g.id] || 0) + Math.max(0, Number(g.amount || 0));
        }
    }
    let refundOffsetCheckin = 0;
    const refundOffsetAssetsCheckin: Array<{ asset_type: string; asset_id: string; offset: number }> = [];
    if (grantedGems > 0 && typeof refundRecordGemCredit === 'function') {
        try {
            const sc = characterContext(nk);
            const opId = `checkin:${selected.campaign.campaign_id}:${requestedDay}:${ctx.userId}`;
            const credit = refundRecordGemCredit(nk, {
                operationId: opId,
                grantId: opId,
                userId: ctx.userId,
                serverId: sc ? sc.serverId : '',
                generation: sc ? sc.generation : 0,
                amount: grantedGems,
                lotKind: 'free',
                source: 'checkin',
                actor: 'checkin_claim',
                priorRealBalance: prevGemsCheckin,
            });
            refundOffsetCheckin = credit.offset_amount;
            if (credit.enforce_deduct > 0) {
                profile.resources.gems = Math.max(0, Number(profile.resources.gems || 0) - Math.min(Number(profile.resources.gems || 0), credit.enforce_deduct));
            }
        } catch (_rfErr) {}
    }
    if ((grantedGold > 0 || Object.keys(grantedItems).length > 0) && typeof refundRecordAssetCredit === 'function') {
        try {
            const sc = characterContext(nk);
            const baseOp = `checkin:${selected.campaign.campaign_id}:${requestedDay}:${ctx.userId}`;
            if (grantedGold > 0) {
                const gc = refundRecordAssetCredit(nk, {
                    operationId: `${baseOp}:gold`, userId: ctx.userId,
                    serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0,
                    assetType: 'currency', assetId: 'gold', amount: grantedGold,
                    isPaid: false, source: 'checkin', actor: 'checkin_claim',
                });
                if (gc.offset_amount > 0) refundOffsetAssetsCheckin.push({ asset_type: 'currency', asset_id: 'gold', offset: gc.offset_amount });
                if (gc.enforce_deduct > 0) {
                    profile.resources.gold = Math.max(0, Number(profile.resources.gold || 0) - Math.min(Number(profile.resources.gold || 0), gc.enforce_deduct));
                }
            }
            for (const itemId of Object.keys(grantedItems)) {
                const qty = grantedItems[itemId];
                if (qty <= 0) continue;
                const ic = refundRecordAssetCredit(nk, {
                    operationId: `${baseOp}:item:${itemId}`, userId: ctx.userId,
                    serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0,
                    assetType: 'item', assetId: itemId, amount: qty,
                    isPaid: false, source: 'checkin', actor: 'checkin_claim',
                });
                if (ic.offset_amount > 0) refundOffsetAssetsCheckin.push({ asset_type: 'item', asset_id: itemId, offset: ic.offset_amount });
                if (ic.enforce_deduct > 0 && typeof refundDeductStackableInMemory === 'function') {
                    refundDeductStackableInMemory(items, itemId, ic.enforce_deduct);
                }
            }
        } catch (_rfErr) {}
    }
    const claimDate = checkinDayText(checkinLocalDay(now));
    const nextState = { campaign_id: selected.campaign.campaign_id, started_at_ms: selected.window.start_ms,
        claimed_days: status.claimed_days.concat([requestedDay]), last_claim_date: claimDate,
        last_free_claim_date: cost === 0 ? claimDate : state.last_free_claim_date };
    inventoryValue.items = items;
    const response={ success: true, day: requestedDay, campaign_id: selected.campaign.campaign_id,
        claim_mode: claimMode, gem_cost: cost, grants, profile, inventory: items,
        ...(refundOffsetCheckin > 0 ? { refund_offset_gems: refundOffsetCheckin } : {}),
        ...(refundOffsetAssetsCheckin.length > 0 ? { refund_offset_assets: refundOffsetAssetsCheckin } : {}),
        state: vipCheckinStatus(nk,checkinStatusFor(nextState, selected.campaign, selected.window),authoritativeVip.level) };
    const recordCheckinSpend = (): void => {
        if (cost > 0 && typeof refundRecordGemSpend === 'function') {
            try {
                const sc = characterContext(nk);
                refundRecordGemSpend(nk, {
                    operationId: `checkin_catchup:${selected.campaign.campaign_id}:${requestedDay}:${ctx.userId}`,
                    userId: ctx.userId, serverId: sc ? sc.serverId : '', generation: sc ? sc.generation : 0,
                    amount: cost, source: 'checkin_catchup', actor: 'player', priorRealBalance: prevGemsCheckin,
                });
            } catch (_rfErr) {}
        }
    };
    if(operation){
        const committed = economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response,[
            {collection:'player_inventory',expected_version:inventoryObject.version,value:inventoryValue},
            {collection:'player_daily_checkin',key:stored.key,expected_version:stored.object?stored.object.version:'*',value:nextState}
        ]);
        try { if (JSON.parse(committed).success === true) recordCheckinSpend(); } catch (_e) {}
        return committed;
    }
    const writes = nk.storageWrite([
        { collection: "player_profiles", key: "main", userId: ctx.userId, value: profile, permissionRead: 1, permissionWrite: 0, version: profileObject.version },
        { collection: "player_inventory", key: "items", userId: ctx.userId, value: inventoryValue, permissionRead: 1, permissionWrite: 0, version: inventoryObject.version },
        { collection: "player_daily_checkin", key: stored.key, userId: ctx.userId, value: nextState, permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*" }
    ]);
    if (writes.length !== 3) return JSON.stringify({ success: false, message: "Không thể lưu phần thưởng điểm danh" });
    recordCheckinSpend();
    const persisted = nk.storageRead([{ collection: "player_daily_checkin", key: stored.key, userId: ctx.userId }]);
    if (persisted.length !== 1 || !Array.isArray(persisted[0].value.claimed_days)
        || persisted[0].value.claimed_days.indexOf(requestedDay) < 0) {
        return JSON.stringify({ success: false, message: "Chưa xác nhận được lưu phần thưởng điểm danh" });
    }
    return JSON.stringify(response);
}
