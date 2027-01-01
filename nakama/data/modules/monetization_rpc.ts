interface StoreRewardLine {
    reward_type: string;
    reward_id: string;
    quantity: number;
    metadata?: any;
}

function financialPolicy(p:any):any {
    if(!p||p.schema_version!==1||!Number.isSafeInteger(p.revision)||p.revision<1||typeof p.enabled!=='boolean')throw Error('FINANCIAL_POLICY_INVALID');
    for(const spec of [['batch_size',1,100],['retry_seconds',30,86400],['resync_seconds',60,2592000],['lookback_days',1,3650]] as any[])
        if(!Number.isSafeInteger(p[spec[0]])||p[spec[0]]<spec[1]||p[spec[0]]>spec[2])throw Error('FINANCIAL_POLICY_INVALID');
    return p;
}
function financialSnapshot(value:any):any {
    const amount=(v:any)=>typeof v==='string'&&/^\d{1,18}\.\d{9}$/.test(v);
    if(!value||value.schema_version!==1||value.source!=='google_orders_api'||typeof value.google_order_id!=='string'||!value.google_order_id||value.google_order_id.length>200||!/^[A-Z]{3}$/.test(value.currency)||!amount(value.paid_amount)||!amount(value.refunded_amount)||(value.tax_amount!==null&&!amount(value.tax_amount))||!isFinite(Date.parse(value.provider_event_at))||typeof value.provider_state!=='string'||value.provider_state.length>64||!Array.isArray(value.events)||value.events.length>100)throw Error('FINANCIAL_DATA_INVALID');
    const events=value.events.map((e:any)=>{
        if(!e||['partial_refund','full_refund'].indexOf(e.type)<0||!isFinite(Date.parse(e.time))||typeof e.state!=='string'||e.state.length>64||!amount(e.amount)||e.currency!==value.currency)throw Error('FINANCIAL_EVENT_INVALID');
        return {type:e.type,time:String(e.time),state:e.state,amount:e.amount,currency:e.currency};
    });
    return {schema_version:1,source:'google_orders_api',google_order_id:value.google_order_id,currency:value.currency,paid_amount:value.paid_amount,tax_amount:value.tax_amount,refunded_amount:value.refunded_amount,provider_state:value.provider_state,provider_event_at:String(value.provider_event_at),events:events};
}
// Nakama transaction IDs can be purchase tokens. Only expose a validated Play order ID.
function financialOrdersSql():string {
    return `SELECT o.id,o.created_at,COALESCE(NULLIF(o.store_product_id,''),o.product_id) AS store_product_id,
        COALESCE(NULLIF(p.raw_response->>'orderId',''),o.transaction_id) AS google_order_id
      FROM monetization_purchase_orders o
      LEFT JOIN purchase p ON p.transaction_id=o.transaction_id AND p.user_id::text=o.user_id
        AND p.store=1 AND p.product_id=COALESCE(NULLIF(o.store_product_id,''),o.product_id)
      WHERE o.platform='android' AND o.status='fulfilled' AND COALESCE(o.vip_environment,'')<>'mock'
        AND COALESCE(NULLIF(p.raw_response->>'orderId',''),o.transaction_id) ~ '^GPA[.][0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{5}$'`;
}
function financialRecordSql():string {
    return `WITH binding AS (SELECT id FROM (${financialOrdersSql()}) eligible WHERE id=$1 AND google_order_id=$2),
      record AS (INSERT INTO payment_financial_records(purchase_order_id,google_order_id,currency,original_amount,tax_amount)
      SELECT id,$2,$3,$4::numeric,$5::numeric FROM binding WHERE $6::numeric<=$4::numeric
      ON CONFLICT(purchase_order_id) DO UPDATE SET last_synced_at=NOW()
      WHERE payment_financial_records.google_order_id=EXCLUDED.google_order_id AND payment_financial_records.currency=EXCLUDED.currency AND payment_financial_records.original_amount=EXCLUDED.original_amount
      RETURNING purchase_order_id),
      snap AS (INSERT INTO payment_financial_snapshots(purchase_order_id,snapshot_hash,provider_event_at,provider_state,refunded_amount,snapshot)
      SELECT purchase_order_id,encode(sha256(convert_to(($9::jsonb)::text,'UTF8')),'hex'),$7::timestamptz,$8,$6::numeric,$9::jsonb FROM record
      ON CONFLICT DO NOTHING RETURNING 1)
      SELECT EXISTS(SELECT 1 FROM record) AS accepted,(SELECT COUNT(*) FROM snap) AS inserted`;
}
function googlePlayFinancialSync(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    let req:any;
    try{req=JSON.parse(payload||'{}');}catch(_e){return JSON.stringify({success:false,reason:'INVALID_REQUEST'});}
    if(ctx.userId||!ctx.env||!ctx.env.MONETIZATION_VERIFIER_SECRET||req.verifier_secret!==ctx.env.MONETIZATION_VERIFIER_SECRET)return JSON.stringify({success:false,reason:'FORBIDDEN'});
    let p:any;try{p=financialPolicy(getRemoteConfigValue(nk,'system','payment_financials'));}catch(_e){return JSON.stringify({success:false,reason:'POLICY_UNAVAILABLE'});}
    if(!p.enabled)return JSON.stringify(req.action==='batch'?{success:true,policy:p,orders:[]}:{success:false,reason:'SYNC_DISABLED'});
    if(req.action==='batch'){
        const orders=nk.sqlQuery(`SELECT o.id AS purchase_order_id,o.google_order_id,o.store_product_id
          FROM (${financialOrdersSql()}) o LEFT JOIN payment_financial_records f ON f.purchase_order_id=o.id LEFT JOIN payment_financial_attempts a ON a.purchase_order_id=o.id
          WHERE o.created_at>=NOW()-($1*INTERVAL '1 day') AND (f.last_synced_at IS NULL OR f.last_synced_at<NOW()-($2*INTERVAL '1 second'))
          AND (a.last_attempt_at IS NULL OR a.last_attempt_at<NOW()-($3*INTERVAL '1 second'))
          ORDER BY COALESCE(a.last_attempt_at,o.created_at),o.id LIMIT $4`,[p.lookback_days,p.resync_seconds,p.retry_seconds,p.batch_size]);
        return JSON.stringify({success:true,policy:p,orders:orders});
    }
    const orderId=String(req.purchase_order_id||'');
    if(!orderId||orderId.length>200)return JSON.stringify({success:false,reason:'INVALID_ORDER'});
    if(req.action==='error'){
        nk.sqlExec(`INSERT INTO payment_financial_attempts(purchase_order_id,failures) SELECT id,1 FROM monetization_purchase_orders WHERE id=$1 AND platform='android' AND status='fulfilled'
          ON CONFLICT(purchase_order_id) DO UPDATE SET last_attempt_at=NOW(),failures=payment_financial_attempts.failures+1`,[orderId]);
        return JSON.stringify({success:true});
    }
    if(req.action==='record'){
        try{
            const f=financialSnapshot(req.financial);
            const rows=nk.sqlQuery(financialRecordSql(),[orderId,f.google_order_id,f.currency,f.paid_amount,f.tax_amount,f.refunded_amount,f.provider_event_at,f.provider_state,JSON.stringify(f)]);
            if(!rows.length||!rows[0].accepted)return JSON.stringify({success:false,reason:'FINANCIAL_BINDING_OR_AMOUNT_CONFLICT'});
            nk.sqlExec(`INSERT INTO payment_financial_attempts(purchase_order_id,failures) VALUES($1,0) ON CONFLICT(purchase_order_id) DO UPDATE SET last_attempt_at=NOW(),failures=0`,[orderId]);
            if (typeof refundProcessOrderRevocation === 'function' && (Number(f.refunded_amount) > 0 || f.provider_state === 'REFUNDED')) {
                try {
                    refundProcessOrderRevocation(nk, {
                        eventKey: 'orders_fin:' + orderId + ':' + f.refunded_amount,
                        source: 'orders_financial',
                        purchaseOrderId: orderId,
                        googleOrderId: f.google_order_id,
                        financialOnlyNoRevoke: true,
                    });
                } catch (_rfErr) { /* Keep financial record committed */ }
            }
            return JSON.stringify({success:true,inserted:Number(rows[0].inserted)});
        }catch(_e){return JSON.stringify({success:false,reason:'FINANCIAL_DATA_REJECTED'});}
    }
    return JSON.stringify({success:false,reason:'INVALID_ACTION'});
}

const MONETIZATION_PRODUCTS: { [key: string]: number } = {
    remove_ads_1d: 24 * 60 * 60,
    remove_ads_3d: 3 * 24 * 60 * 60,
    remove_ads_7d: 7 * 24 * 60 * 60,
    remove_ads_30d: 30 * 24 * 60 * 60,
    remove_ads_permanent: 100 * 365 * 24 * 60 * 60,
};

function validRewardedAdsConfig(config: any): boolean {
    if (!config || config.schema_version !== 2) return false;
    const placements = objectValue(config.placements);
    if (!Object.keys(placements).length) return false;
    const expectedTypes: any = {stamina_dialog_ad:"stamina",daily_mission_talisman_fragment_ad:"daily_fragment",card_reroll_ad:"card_reroll",combat_revive_ad:"combat_revive",stage_reward_x2_ad:"stage_reward_x2",talisman_enhance_charm_ad:"item",element_enlightenment_charm_ad:"item",ruins_ticket_ad:"ruins_ticket"};
    for (const id of Object.keys(placements)) {
        const entry = placements[id];
        if (!entry || !Number.isSafeInteger(entry.amount) || entry.amount <= 0
            || (expectedTypes[id] && entry.type !== expectedTypes[id])
            || ["stamina", "item", "daily_fragment", "card_reroll", "combat_revive", "stage_reward_x2", "ruins_ticket"].indexOf(entry.type) < 0
            || (entry.type === "ruins_ticket" && (id !== "ruins_ticket_ad" || entry.amount !== 1 || entry.weekly_limit !== 3
                || entry.daily_limit !== undefined || entry.run_limit !== undefined))
            || (entry.daily_limit !== undefined && (!Number.isSafeInteger(entry.daily_limit) || entry.daily_limit < 0 || entry.daily_limit > 1000))
            || (entry.run_limit !== undefined && (!Number.isSafeInteger(entry.run_limit) || entry.run_limit < 0 || entry.run_limit > 100))
            || (entry.enabled !== undefined && typeof entry.enabled !== "boolean")
            || (entry.type === "item" && !entry.item_id)
            || (["stamina", "item", "daily_fragment", "stage_reward_x2"].indexOf(entry.type) >= 0 && entry.daily_limit === undefined)
            || (["card_reroll", "combat_revive"].indexOf(entry.type) >= 0 && (entry.amount !== 1 || entry.run_limit === undefined))
            || (entry.type === "stage_reward_x2" && (entry.amount < 2 || entry.amount > 10 || entry.daily_limit === undefined))) return false;
    }
    const mission = placements.daily_mission_talisman_fragment_ad;
    if (mission && (!config.daily_mission || !Number.isSafeInteger(config.daily_mission.completion_count)
        || config.daily_mission.completion_count <= 0 || (mission.daily_limit > 0 && config.daily_mission.completion_count > mission.daily_limit))) return false;
    return true;
}

function rewardedAdsConfig(nk: nkruntime.Nakama): any {
    const config = getRemoteConfigValue(nk, "system", "rewarded_ads");
    return validRewardedAdsConfig(config) ? config : {};
}

function rewardedRunLimit(nk: nkruntime.Nakama, placement: string): number {
    const definition = objectValue(rewardedAdsConfig(nk).placements)[placement];
    return definition && definition.enabled !== false ? Math.max(0, Number(definition.run_limit || 0)) : 0;
}

function canonicalRewardPlacement(id: string): string {
    return id === "main_menu_stamina" ? "stamina_dialog_ad" : id;
}

let vipRuntimeMode = "production";

function objectValue(value: any): any {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function readActiveRun(nk: nkruntime.Nakama, userId: string, runId: string): any {
    const objects = nk.storageRead([{ collection: "player_stage_runs", key: "active", userId }]);
    if (objects.length === 0) return null;
    const object = objects[0];
    const run = objectValue(object.value);
    if (String(run.run_id || "") !== runId || String(run.status || "") !== "active" || Date.now() > Number(run.expires_at_ms || 0)) {
        return null;
    }
    return { object, run };
}

function reserveDailyRewardClaim(nk: nkruntime.Nakama, userId: string, placementId: string, adSessionId: string, limit: number): any {
    placementId = canonicalRewardPlacement(placementId);
    const scope=(nk as any).__characterContext;
    if(scope) {
        for(let attempt=0;attempt<limit;attempt++) {
            const existing=nk.sqlQuery('SELECT claim_slot,reward_date::TEXT AS reward_date FROM monetization_daily_reward_claims WHERE ad_session_id=$1 AND user_id=$2 AND target_server_id=$3 AND target_generation=$4',[adSessionId,userId,scope.serverId,scope.generation]);
            if(existing.length)return existing[0];
            const rows=nk.sqlQuery(`INSERT INTO monetization_daily_reward_claims(user_id,placement_id,ad_session_id,reward_date,claim_slot,target_server_id,target_generation)
              SELECT $1,$2,$3,(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,slot,$5,$6 FROM generate_series(1,$4::INT) slot
              WHERE NOT EXISTS(SELECT 1 FROM monetization_daily_reward_claims c WHERE c.user_id=$1 AND c.placement_id=$2
                AND c.target_server_id=$5 AND c.target_generation=$6 AND c.reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AND c.claim_slot=slot)
              ORDER BY slot LIMIT 1 ON CONFLICT DO NOTHING RETURNING claim_slot,reward_date::TEXT AS reward_date`,[userId,placementId,adSessionId,limit,scope.serverId,scope.generation]);
            if(rows.length)return rows[0];
        }
        return null;
    }
    const existing = nk.sqlQuery("SELECT claim_slot, reward_date::TEXT AS reward_date FROM monetization_daily_reward_claims WHERE ad_session_id=$1 AND user_id=$2", [adSessionId, userId]);
    if (existing.length) return existing[0];
    // Concurrent requests can select the same slot. The primary key wins;
    // retry a bounded number of times to claim another still-free slot.
    for (let attempt = 0; attempt < limit; attempt++) {
        const rows = nk.sqlQuery(`INSERT INTO monetization_daily_reward_claims
            (user_id, placement_id, ad_session_id, reward_date, claim_slot)
            SELECT $1,$2,$3,(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE, slot
            FROM generate_series(1,$4::INT) slot
            WHERE NOT EXISTS (SELECT 1 FROM monetization_daily_reward_claims c
                WHERE c.user_id=$1 AND c.placement_id=$2 AND c.reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AND c.claim_slot=slot)
            ORDER BY slot LIMIT 1 ON CONFLICT DO NOTHING
            RETURNING claim_slot, reward_date::TEXT AS reward_date`, [userId, placementId, adSessionId, limit]);
        if (rows.length) return rows[0];
        const raced = nk.sqlQuery("SELECT claim_slot, reward_date::TEXT AS reward_date FROM monetization_daily_reward_claims WHERE ad_session_id=$1 AND user_id=$2", [adSessionId, userId]);
        if (raced.length) return raced[0];
    }
    return null;
}

// Only a dedicated local test node can issue simulator orders. No client
// request field selects the verifier or changes the environment.
function mobileFixtureEnabled(ctx: nkruntime.Context): boolean {
    return ctx.env.APP_ENVIRONMENT === "develop" && ctx.env.MONETIZATION_MODE === "mock"
        && ctx.env.C381_LOCAL_SIMULATOR === "true";
}

function monetizationMode(ctx: nkruntime.Context): string {
    if (mobileFixtureEnabled(ctx)) return "mock";
    const environment = String(ctx.env.APP_ENVIRONMENT || ctx.env.MONETIZATION_MODE || "develop").toLowerCase();
    if (environment === "production") return "production";
    if (environment === "mock") return "mock";
    return "sandbox";
}

function isProductionTestPurchaseAllowed(ctx: nkruntime.Context, nk: nkruntime.Nakama, purchase: nkruntime.ValidatedPurchase): boolean {
    if (monetizationMode(ctx) !== "production" || String(purchase.environment).toLowerCase() === "production") return true;
    const allowedEmails = String(ctx.env.GOOGLE_PLAY_TESTER_EMAILS || "")
        .split(",").map((value) => value.trim().toLowerCase()).filter((value) => value.length > 0);
    if (allowedEmails.length === 0) return false;
    try {
        return allowedEmails.indexOf(String(nk.accountGetId(ctx.userId).email || "").trim().toLowerCase()) >= 0;
    } catch (_e) {
        return false;
    }
}

function environmentValue(ctx: nkruntime.Context, baseName: string): string {
    const suffix = monetizationMode(ctx) === "production" ? "PRODUCTION" : "DEVELOP";
    return String(ctx.env[`${baseName}_${suffix}`] || "");
}

function monetizationError(code: number, message: string): string {
    return JSON.stringify({ status: "error", code, message });
}

function entitlementScope(nk: nkruntime.Nakama): { serverId: string; generation: number } {
    const scope = (nk as any).__characterContext;
    return {
        serverId: scope ? String(scope.serverId || "") : "",
        generation: scope ? Number(scope.generation || 0) : 0,
    };
}

function readEntitlementRow(nk: nkruntime.Nakama, userId: string, anyServer: boolean = false): any {
    if (anyServer) {
        const rows = nk.sqlQuery(
            `SELECT $1::TEXT AS user_id,
                    COALESCE(MAX(EXTRACT(EPOCH FROM no_ads_expires_at))::BIGINT, 0) AS no_ads_expires_at,
                    '' AS source, '' AS last_product_id,
                    EXISTS (SELECT 1 FROM monetization_purchases p WHERE p.user_id = $1 AND p.product_id = 'remove_ads_permanent' AND p.status <> 'voided') AS no_ads_permanent,
                    COALESCE((MAX(EXTRACT(EPOCH FROM updated_at)) * 1000000)::BIGINT, 0) AS revision,
                    EXTRACT(EPOCH FROM NOW())::BIGINT AS server_time
             FROM player_monetization_entitlements
             WHERE user_id = $1`,
            [userId]
        );
        if (rows.length > 0) return rows[0];
    } else {
        const scope = entitlementScope(nk);
        const rows = nk.sqlQuery(
            `SELECT user_id,
                    COALESCE(EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT, 0) AS no_ads_expires_at,
                    source, last_product_id,
                    EXISTS (
                        SELECT 1 FROM monetization_purchases p
                        WHERE p.user_id = $1 AND p.target_server_id = $2 AND p.target_generation = $3
                          AND p.product_id = 'remove_ads_permanent' AND p.status <> 'voided'
                    ) AS no_ads_permanent,
                    (EXTRACT(EPOCH FROM updated_at) * 1000000)::BIGINT AS revision,
                    EXTRACT(EPOCH FROM NOW())::BIGINT AS server_time
             FROM player_monetization_entitlements
             WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3`,
            [userId, scope.serverId, scope.generation]
        );
        if (rows.length > 0) return rows[0];
    }
    const nowRows = nk.sqlQuery("SELECT EXTRACT(EPOCH FROM NOW())::BIGINT AS server_time", []);
    return {
        user_id: userId,
        no_ads_expires_at: 0,
        no_ads_permanent: false,
        revision: 0,
        source: "",
        last_product_id: "",
        server_time: nowRows.length > 0 ? Number(nowRows[0].server_time || 0) : Math.floor(Date.now() / 1000),
    };
}

function buildDailyRewardStatus(nk: nkruntime.Nakama, userId: string): any {
    const scope=(nk as any).__characterContext;
    if(scope) {
        const interrupted=nk.sqlQuery(`SELECT ad_session_id FROM monetization_ad_rewards WHERE user_id=$1 AND target_server_id=$2
          AND target_generation=$3 AND status='verified' ORDER BY created_at LIMIT 32`,[userId,scope.serverId,scope.generation]);
        for(const session of interrupted){try{grantPreparedReward(nk,userId,String(session.ad_session_id),'');}catch(_e){/* Retry CAS on next sync. */}}
        const claims=nk.sqlQuery(`SELECT placement_id FROM monetization_daily_reward_claims
          WHERE user_id=$1 AND target_server_id=$2 AND target_generation=$3 AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE`,[userId,scope.serverId,scope.generation]);
        const daily:any={};const definitions=objectValue(rewardedAdsConfig(nk).placements);
        for(const id in definitions) {
            const limit=Math.max(0,Number(definitions[id].daily_limit||0));
            if(limit>0) {const used=claims.filter((row:any)=>canonicalRewardPlacement(String(row.placement_id))===id).length;daily[id]={limit,claimed:Math.min(limit,used),remaining:Math.max(0,limit-used)};}
        }
        const mission=nk.sqlQuery(`SELECT item_id,granted_at IS NOT NULL AS completed FROM monetization_daily_fragment_rewards
          WHERE user_id=$1 AND target_server_id=$2 AND target_generation=$3 AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE`,[userId,scope.serverId,scope.generation]);
        if(daily.daily_mission_talisman_fragment_ad)Object.assign(daily.daily_mission_talisman_fragment_ad,{completed:mission.length>0&&mission[0].completed===true,item_id:mission.length?String(mission[0].item_id):''});
        return daily;
    }
    const interrupted = nk.sqlQuery(`SELECT ad_session_id FROM monetization_ad_rewards
        WHERE user_id=$1 AND status='verified' AND reward_type IN ('stamina','item','daily_fragment','stage_reward_x2','ruins_ticket')
        ORDER BY created_at LIMIT 32`, [userId]);
    for (const session of interrupted) {
        try { grantPreparedReward(nk, userId, String(session.ad_session_id), ""); }
        catch (_e) { /* A storage-version conflict is retried on the next sync. */ }
    }
    const claims = nk.sqlQuery(
        `SELECT placement_id, ad_session_id FROM monetization_daily_reward_claims
         WHERE user_id = $1 AND reward_date = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE`, [userId]);
    const claimed: { [key: string]: number } = {};
    for (const claim of claims) {
        const id = canonicalRewardPlacement(String(claim.placement_id || ""));
        claimed[id] = (claimed[id] || 0) + 1;
    }
    const dailyRewards: any = {};
    const definitions = objectValue(rewardedAdsConfig(nk).placements);
    for (const placementId in definitions) {
        const limit = Math.max(0, Number(definitions[placementId].daily_limit || 0));
        if (limit <= 0) continue;
        const used = Math.min(limit, claimed[placementId] || 0);
        dailyRewards[placementId] = { limit, claimed: used, remaining: Math.max(0, limit - used) };
        if (claims.some(c => canonicalRewardPlacement(String(c.placement_id)) === placementId && String(c.ad_session_id || "").indexOf("merge:") === 0)) {
            dailyRewards[placementId].blocked_by_account_link = true;
        }
    }
    const mission = nk.sqlQuery("SELECT item_id, granted_at IS NOT NULL AS completed FROM monetization_daily_fragment_rewards WHERE user_id=$1 AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE", [userId]);
    if (dailyRewards.daily_mission_talisman_fragment_ad) Object.assign(dailyRewards.daily_mission_talisman_fragment_ad,
        { completed: mission.length > 0 && mission[0].completed === true, item_id: mission.length ? String(mission[0].item_id) : "" });
    return dailyRewards;
}

function vipConfig(nk: nkruntime.Nakama): any {
    const cached = (nk as any).__c277Catalog?.vipCfg;
    if (cached !== undefined) return cached;
    const rows = nk.sqlQuery("SELECT payload FROM game_content_configs WHERE id='vip' AND active=TRUE", []);
    if (rows.length === 0) return null;
    const config = objectValue(parseJsonb(rows[0].payload));
    const levels = Array.isArray(config.levels) ? config.levels : [];
    let previous = 0;
    if (levels.length !== Number(config.max_level) || levels.length === 0) return null;
    for (let i = 0; i < levels.length; i++) {
        const threshold = Number(levels[i].min_exp);
        if (Number(levels[i].level) !== i + 1 || !Number.isSafeInteger(threshold) || threshold <= previous) return null;
        previous = threshold;
    }
    const products = objectValue(config.product_exp);
    for (const id of Object.keys(products)) {
        if (!Number.isSafeInteger(Number(products[id])) || Number(products[id]) <= 0) return null;
    }
    return config;
}

function vipProgress(exp: number, config: any, environment: string): any {
    exp = Math.max(0, Math.floor(exp));
    let level = 0, minimum = 0, next = 0;
    const levels: any[] = config && Array.isArray(config.levels) ? config.levels : [];
    for (const entry of levels) {
        if (exp >= Number(entry.min_exp)) { level = Number(entry.level); minimum = Number(entry.min_exp); }
        else { next = Number(entry.min_exp); break; }
    }
    const maxed = levels.length > 0 && level === levels.length;
    return { level, exp, level_min_exp: minimum, next_level_exp: next,
        remaining_exp: maxed ? 0 : Math.max(0, next - exp), maxed, environment, configured: !!config };
}

function vipBenefitsConfig(nk:nkruntime.Nakama):any {
    const config=vipConfig(nk);
    if(!config || !Number.isFinite(config.reward_bonus_per_level) || config.reward_bonus_per_level<0 || config.reward_bonus_per_level>1
        || !Array.isArray(config.milestone_rewards) || config.milestone_rewards.length!==12)throw Error('VIP_BENEFITS_CONFIG_INVALID');
    config.milestone_rewards.forEach((m:any,index:number)=>{
        if(m.level!==index+1 || !Array.isArray(m.rewards) || !m.rewards.length || m.rewards.length>20)throw Error('VIP_MILESTONE_CONFIG_INVALID');
        m.rewards.forEach((r:any)=>{
            if(!r || !Number.isSafeInteger(r.amount) || r.amount<1 || r.amount>1000)throw Error('VIP_MILESTONE_AMOUNT_INVALID');
            if(r.type==='item' && typeof r.id==='string' && /^[a-z0-9_]+$/.test(r.id))return;
            if(r.type==='random_items' && Array.isArray(r.pool) && r.pool.length===5 && new Set(r.pool).size===5
                && r.pool.every((id:any)=>typeof id==='string' && /^(?:(?:stone|rune)_(?:metal|water|wood|fire|earth)_(?:low|medium|high)|(?:metal|water|wood|fire|earth)_aptitude_fruit)$/.test(id)))return;
            if(r.type==='random_item_bundle' && Array.isArray(r.pool) && r.pool.length>0 && r.pool.length<=100 && new Set(r.pool).size===r.pool.length
                && r.pool.every((id:any)=>typeof id==='string' && /^talisman_fragment_[0-9]+$/.test(id)))return;
            throw Error('VIP_MILESTONE_REWARD_INVALID');
        });
    });
    return config;
}

function vipScaleRewardGrants(nk:nkruntime.Nakama,grants:any[],level:number):any[] {
    const config=vipBenefitsConfig(nk);
    if(!Number.isSafeInteger(level)||level<0||level>config.max_level||!Array.isArray(grants))throw Error('VIP_REWARD_INPUT_INVALID');
    return grants.map((grant:any)=>{
        if(!grant || !Number.isSafeInteger(grant.amount)||grant.amount<1)throw Error('VIP_REWARD_AMOUNT_INVALID');
        const amount=Math.floor(grant.amount*(1+level*config.reward_bonus_per_level)+1e-9);
        if(!Number.isSafeInteger(amount))throw Error('VIP_REWARD_AMOUNT_INVALID');
        return Object.assign({},grant,{amount});
    });
}

function readVipProgress(nk: nkruntime.Nakama, userId: string, mode: string): any {
    const config = vipConfig(nk);
    if (!config) return vipProgress(0, null, mode);
    const scope=(nk as any).__characterContext;
    if(scope) {
        nk.sqlExec(`INSERT INTO player_vip_credits(purchase_id,user_id,environment,exp)
          SELECT p.id,p.user_id,o.vip_environment,COALESCE(o.vip_exp,0) FROM monetization_purchases p
          JOIN monetization_purchase_orders o ON o.id=COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)
          WHERE p.user_id=$1 AND p.target_server_id=$2 AND p.target_generation=$3
            AND p.status IN ('verified','consumed') AND o.status='fulfilled' AND o.vip_environment<>''
          ON CONFLICT(purchase_id) DO NOTHING`,[userId,scope.serverId,scope.generation]);
        const rows=nk.sqlQuery(`SELECT COALESCE(SUM(CASE WHEN p.status IN ('verified','consumed') THEN c.exp ELSE 0 END),0)::BIGINT AS exp,
          (COUNT(*)*2+COUNT(*) FILTER(WHERE p.status='voided'))::BIGINT AS revision
          FROM player_vip_credits c JOIN monetization_purchases p ON p.id=c.purchase_id
          WHERE c.user_id=$1 AND c.environment=$2 AND p.target_server_id=$3 AND p.target_generation=$4`,[userId,mode,scope.serverId,scope.generation]);
        return Object.assign(vipProgress(Number(rows.length?rows[0].exp:0),config,mode),{user_id:userId,revision:Number(rows.length?rows[0].revision:0)});
    }
    // Durable reconciliation recovers a crash after fulfillment, and safely
    // backfills classified history. Unknown legacy environments are quarantined.
    nk.sqlExec(`INSERT INTO player_vip_credits (purchase_id, user_id, environment, exp)
        SELECT p.id, p.user_id,
            CASE WHEN COALESCE(o.vip_environment,'') <> '' THEN o.vip_environment
                 WHEN p.purchase_token_hash LIKE 'mock:%' THEN 'mock' ELSE 'legacy' END,
            COALESCE(o.vip_exp, ($2::jsonb ->> p.product_id)::BIGINT, 0)
        FROM monetization_purchases p
        LEFT JOIN monetization_purchase_orders o ON o.id = COALESCE(NULLIF(p.purchase_order_id,''), p.request_id)
        WHERE p.user_id=$1 AND p.verified_at IS NOT NULL AND p.status IN ('verified','consumed')
          AND (o.id IS NULL OR o.status='fulfilled')
        ON CONFLICT (purchase_id) DO NOTHING`, [userId, JSON.stringify(config.product_exp || {})]);
    const rows = nk.sqlQuery(`SELECT COALESCE(SUM(CASE WHEN p.status IN ('verified','consumed') THEN c.exp ELSE 0 END),0)::BIGINT AS exp,
        (COUNT(*) * 2 + COUNT(*) FILTER (WHERE p.status='voided'))::BIGINT AS revision
        FROM player_vip_credits c JOIN monetization_purchases p ON p.id=c.purchase_id
        WHERE c.user_id=$1 AND c.environment=$2`, [userId, mode]);
    return Object.assign(vipProgress(Number(rows.length ? rows[0].exp : 0), config, mode), { user_id: userId, revision: Number(rows.length ? rows[0].revision : 0) });
}

function auditLegacyVipOrder(ctx: nkruntime.Context, nk: nkruntime.Nakama, order: any, receipt: string): void {
    if (order.vip_environment || !receipt) return;
    const mode = monetizationMode(ctx);
    if (mode === "mock") return;
    const validation = nk.purchaseValidateGoogle(ctx.userId, receipt, true);
    const purchase = (validation.validatedPurchases || []).find((p: any) => p.productId === order.product_id && isLinkedReceiptOwner(nk,p.userId,ctx.userId));
    if (!purchase || !purchase.transactionId || Number(purchase.refundTime || 0) > 0) throw new Error("Legacy purchase could not be verified");
    if (!isProductionTestPurchaseAllowed(ctx, nk, purchase)) throw new Error("Test purchase is not authorized for this account");
    const wire = JSON.parse(receipt);
    const token = String(wire.purchaseToken || wire.purchase_token || "");
    if (!token) throw new Error("Legacy receipt has no purchase token");
    const hashes = nk.sqlQuery("SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS token_hash", [token]);
    if (!hashes.length || String(hashes[0].token_hash) !== String(order.purchase_token_hash)) throw new Error("Legacy receipt does not match order");
    const config = vipConfig(nk);
    const exp = Number(config && config.product_exp ? config.product_exp[order.product_id] : NaN);
    if (!Number.isSafeInteger(exp) || exp <= 0) throw new Error("Legacy VIP product mapping is missing");
    nk.sqlExec("UPDATE monetization_purchase_orders SET vip_exp=COALESCE(vip_exp,$2), vip_environment=$3 WHERE id=$1 AND vip_environment='' AND status='fulfilled'", [order.id, exp, mode]);
    nk.sqlExec(`UPDATE player_vip_credits c SET environment=$2
        FROM monetization_purchases p WHERE p.id=c.purchase_id AND p.user_id=$1
          AND p.purchase_token_hash=$3 AND c.environment='legacy'`, [ctx.userId, mode, String(hashes[0].token_hash)]);
}

function buildMonetizationResponse(nk: nkruntime.Nakama, userId: string, mode: string): any {
    const scope = entitlementScope(nk);
    const row = readEntitlementRow(nk, userId);
    const serverTime = Number(row.server_time || Math.floor(Date.now() / 1000));
    const expiresAt = Number(row.no_ads_expires_at || 0);
    const permanent = row.no_ads_permanent === true;
    const vip=readVipProgress(nk,userId,mode);
    if(typeof vipEnsureMilestoneMails==='function')vip.milestone_mail_levels=vipEnsureMilestoneMails(nk,userId,vip);
    return {
        mode,
        user_id: userId,
        target_server_id: scope.serverId,
        target_generation: scope.generation,
        vip,
        server_time: serverTime,
        no_ads: {
            active: permanent || expiresAt > serverTime,
            permanent,
            expires_at: expiresAt,
            remaining_seconds: permanent ? 0 : Math.max(0, expiresAt - serverTime),
            source: String(row.source || ""),
            last_product_id: String(row.last_product_id || ""),
            revision: Number(row.revision || 0),
        },
        ads: {
            rewarded_enabled: true,
            interstitial_enabled: true,
            interstitial_min_interval_seconds: 120,
        },
        daily_rewards: buildDailyRewardStatus(nk, userId),
        daily_rewards_date: new Date((serverTime + 7 * 3600) * 1000).toISOString().slice(0, 10),
    };
}

function mirrorEntitlementStorage(nk: nkruntime.Nakama, userId: string, value: any): void {
    const existing = nk.storageRead([{ collection: "player_entitlements", key: "ads", userId }]);
    const write: nkruntime.StorageWriteRequest = {
        collection: "player_entitlements",
        key: "ads",
        userId,
        value,
        permissionRead: 1,
        permissionWrite: 0,
    };
    if (existing.length > 0) write.version = existing[0].version;
    nk.storageWrite([write]);
}

function applyNoAdsGrant(
    nk: nkruntime.Nakama,
    userId: string,
    requestId: string,
    platform: string,
    productId: string,
    tokenHash: string,
    orderId: string,
    grantedSeconds: number,
    source: string,
    purchaseOrderId: string
): any {
    if (tokenHash) {
        const duplicateToken = nk.sqlQuery(
            "SELECT user_id FROM monetization_purchases WHERE purchase_token_hash = $1",
            [tokenHash]
        );
        if (duplicateToken.length > 0) {
            if (String(duplicateToken[0].user_id) !== userId) throw new Error("Purchase token belongs to another account");
            return { applied: false, monetization: buildMonetizationResponse(nk, userId, source === "debug" ? "mock" : "production") };
        }
    }
    const scope = entitlementScope(nk);
    const rows = nk.sqlQuery(
        `WITH inserted AS (
            INSERT INTO monetization_purchases
                (request_id, user_id, platform, product_id, purchase_token_hash, order_id,
                 status, granted_seconds, purchased_at, verified_at, consumed_at, purchase_order_id,
                 target_server_id, target_generation)
            VALUES ($1, $2, $3, $4, $5, $6, 'consumed', $7, NOW(), NOW(), NOW(), $9, $10, $11)
            ON CONFLICT (request_id) DO NOTHING
            RETURNING granted_seconds
        ), entitlement AS (
            INSERT INTO player_monetization_entitlements
                (user_id, target_server_id, target_generation, no_ads_expires_at, source, last_product_id, updated_at)
            SELECT $2, $10, $11, NOW() + make_interval(secs => granted_seconds::DOUBLE PRECISION), $8, $4, NOW()
            FROM inserted
            ON CONFLICT (user_id, target_server_id, target_generation) DO UPDATE SET
                no_ads_expires_at = GREATEST(
                    NOW(),
                    COALESCE(player_monetization_entitlements.no_ads_expires_at, NOW())
                ) + ($7 * INTERVAL '1 second'),
                source = EXCLUDED.source,
                last_product_id = EXCLUDED.last_product_id,
                updated_at = NOW()
            RETURNING EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT AS expires_at
        )
        SELECT expires_at FROM entitlement`,
        [requestId, userId, platform, productId, tokenHash, orderId, grantedSeconds, source, purchaseOrderId, scope.serverId, scope.generation]
    );

    const response = buildMonetizationResponse(nk, userId, source === "debug" ? "mock" : "production");
    mirrorEntitlementStorage(nk, userId, {
        no_ads_expires_at: response.no_ads.expires_at,
        source: response.no_ads.source,
        last_product_id: response.no_ads.last_product_id,
        updated_at: response.server_time,
    });
    return { applied: rows.length > 0, monetization: response };
}

const getMonetizationStatus: nkruntime.RpcFunction = (ctx, _logger, nk, _payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    return JSON.stringify({ status: "success", data: buildMonetizationResponse(nk, ctx.userId, monetizationMode(ctx)) });
};

function addStoreInventoryItem(nk: nkruntime.Nakama, inventory: any[], itemId: string, quantity: number): void {
    if (/^talisman_[1-9][0-9]*$/.test(itemId)) {
        const error = talismanGrantError(inventory,itemId,quantity);
        if (error) throw Error(error);
    }
    const definitions = nk.sqlQuery("SELECT stackable, max_stack FROM game_items WHERE id = $1", [itemId]);
    if (definitions.length === 0) throw new Error(`Unknown catalog item: ${itemId}`);
    const definition = definitions[0];
    if (definition.stackable === false) {
        for (let i = 0; i < quantity; i++) inventory.push({ item_id: itemId, quantity: 1, acquired_at: new Date().toISOString() });
        return;
    }
    let remaining = quantity;
    const maxStack = Math.max(1, Number(definition.max_stack || 999));
    for (const entry of inventory) {
        if (remaining <= 0) break;
        if (!entry || String(entry.item_id || "") !== itemId) continue;
        const added = Math.min(Math.max(0, maxStack - Number(entry.quantity || 0)), remaining);
        entry.quantity = Number(entry.quantity || 0) + added;
        remaining -= added;
    }
    while (remaining > 0) {
        const amount = Math.min(maxStack, remaining);
        inventory.push({ item_id: itemId, quantity: amount, acquired_at: new Date().toISOString() });
        remaining -= amount;
    }
}

const DAILY_PACK_DAY_MS = 86400000;
const DAILY_PACK_IDS = ["daily_deal", "flash_sale", "growth_fund"];
const GROWTH_FUND_ID = "growth_fund";
const PRIVILEGE_CARD_ID = "privilege_card";
const PRIVILEGE_CARD_GOLD_BONUS = 0.2;
const PRIVILEGE_CARD_EXP_BONUS = 0.1;

function getActivePackBonusPct(nk: nkruntime.Nakama): number {
    try {
        const active = getActiveRemoteConfig(nk);
        const raw = active && active.config && active.config.system ? Number(active.config.system.bonus_pct) : 0;
        if (!Number.isSafeInteger(raw) || raw <= 0) return 0;
        return Math.min(500, raw);
    } catch (_e) {
        return 0;
    }
}

function applyPackCurrencyBonus(rewards: StoreRewardLine[], bonusPct: number): StoreRewardLine[] {
    const pct = Number.isSafeInteger(bonusPct) && bonusPct > 0 ? Math.min(500, bonusPct) : 0;
    if (pct <= 0) return rewards;
    return (rewards || []).map((line: StoreRewardLine) => {
        if (line.reward_type === "currency" && (line.reward_id === "gems" || line.reward_id === "gold")) {
            const baseQty = Number(line.quantity);
            const bonusQty = Math.floor((baseQty * (100 + pct) + 50) / 100);
            return {
                reward_type: line.reward_type,
                reward_id: line.reward_id,
                quantity: bonusQty,
                metadata: Object.assign({}, line.metadata || {}, { base_quantity: baseQty, bonus_pct: pct }),
            };
        }
        return line;
    });
}

function dailyPackDurationDays(rewards: StoreRewardLine[], fallback: number = 30): number {
    for (const line of rewards || []) {
        const d = Number(line && line.metadata ? line.metadata.daily_pack_days : 0);
        if (Number.isSafeInteger(d) && d > 0) return d;
    }
    return fallback;
}

function dailyPackTotalDays(pack: any): number {
    if (!pack) return 0;
    const explicit = Number(pack.duration_days || 0);
    if (Number.isSafeInteger(explicit) && explicit > 0) return explicit;
    const span = Number(pack.expires_at_ms || 0) - Number(pack.started_at_ms || 0);
    if (span > 0) return Math.max(1, Math.round(span / DAILY_PACK_DAY_MS));
    return 30;
}

function dailyPackAttachments(rewards: any[]): any[] {
    const attachments: any[] = [];
    for (const reward of rewards || []) {
        const amount = Number(reward.quantity);
        if (!Number.isSafeInteger(amount) || amount <= 0) throw Error("Invalid reward quantity");
        if (reward.reward_type === "currency" && ["gold", "gems"].indexOf(reward.reward_id) >= 0) {
            attachments.push({ type: "resource", id: reward.reward_id, amount });
        } else if (reward.reward_type === "item") {
            attachments.push({ type: "item", id: String(reward.reward_id), amount });
        } else if (reward.reward_type === "stamina" && reward.reward_id === "stamina") {
            const normal = Math.floor(amount / 15), low = Math.ceil((amount % 15) / 5);
            if (normal) attachments.push({ type: "item", id: "energy_elixir", amount: normal });
            if (low) attachments.push({ type: "item", id: "energy_elixir_low", amount: low });
        } else throw Error("Unsupported pack reward");
    }
    return attachments;
}

function growthFundMailBody(rewards: StoreRewardLine[]): string {
    const gems = rewards.filter(r => r.reward_type === "currency" && r.reward_id === "gems")
        .reduce((sum, r) => sum + Number(r.quantity), 0);
    return gems > 0 ? "Đạo hữu hãy nhận " + gems + " Đá Quý hôm nay từ Quỹ Trưởng Thành tại đây."
        : "Đạo hữu hãy nhận quà hôm nay từ Quỹ Trưởng Thành tại đây.";
}

function dispatchGrowthFundDueMails(nk: nkruntime.Nakama, userId: string, profile: any, profileVersion: string | undefined, now: number): number {
    const pack = profile && profile.daily_packs ? profile.daily_packs[GROWTH_FUND_ID] : null;
    if (!pack || !Array.isArray(pack.rewards) || !pack.rewards.length) return 0;
    const startedAt = Number(pack.started_at_ms || 0);
    if (startedAt <= 0 || now < startedAt) return 0;
    const totalDays = dailyPackTotalDays(pack);
    const maxDayIndex = Math.min(totalDays - 1, Math.floor((now - startedAt) / DAILY_PACK_DAY_MS));
    let lastClaimDay = Number(pack.last_claim_day);
    if (!Number.isFinite(lastClaimDay)) lastClaimDay = -1;
    if (maxDayIndex <= lastClaimDay) return 0;
    const attachments = dailyPackAttachments(pack.rewards);
    const writes: any[] = [];
    const mailIds: string[] = [];
    for (let dayIdx = lastClaimDay + 1; dayIdx <= maxDayIndex; dayIdx++) {
        const source = "growth_fund:" + String(pack.grant_id) + ":" + dayIdx;
        const mail = mailDefinition(nk, {
            source_id: source,
            source_type: "daily_pack",
            title: "Quỹ Trưởng Thành — Ngày " + (dayIdx + 1) + "/" + totalDays,
            body: growthFundMailBody(pack.rewards),
            attachments,
        });
        const marker = { collection: "player_mail_deliveries", key: mail.id, userId };
        if (nk.storageRead([marker]).length) continue;
        writes.push(Object.assign(mailWrite(mail, userId), { version: "*" }));
        writes.push(Object.assign({}, marker, { value: { source_id: source, created_at_ms: mail.created_at_ms }, version: "*", permissionRead: 0, permissionWrite: 0 }));
        mailIds.push(mail.id);
    }
    pack.last_claim_day = maxDayIndex;
    writes.push({
        collection: "player_profiles", key: "main", userId, value: profile,
        version: profileVersion || "*", permissionRead: 1, permissionWrite: 0,
    });
    nk.storageWrite(writes);
    for (const id of mailIds) mailPush(nk, userId, id);
    return mailIds.length;
}

function dailyPackState(profile: any, now: number): any {
    const result: any = {};
    for (const id of DAILY_PACK_IDS) {
        const pack = (profile.daily_packs || {})[id];
        const totalDays = pack ? dailyPackTotalDays(pack) : 0;
        const active = !!pack && now >= Number(pack.started_at_ms) && now < Number(pack.expires_at_ms);
        const day = active ? Math.floor((now - Number(pack.started_at_ms)) / DAILY_PACK_DAY_MS) : -1;
        const daysRemaining = active ? Math.max(0, totalDays - day) : 0;
        const claimable = active && id !== GROWTH_FUND_ID && day > Number(pack.last_claim_day);
        result[id] = {
            active,
            claimable,
            day: day + 1,
            days_remaining: daysRemaining,
            duration_days: active ? totalDays : 0,
            auto_mail: id === GROWTH_FUND_ID,
            expires_at: pack ? Math.floor(Number(pack.expires_at_ms) / 1000) : 0,
            rewards: active && Array.isArray(pack.rewards) ? pack.rewards : [],
            next_claim_at: active ? Math.floor((Number(pack.started_at_ms) + (day + 1) * DAILY_PACK_DAY_MS) / 1000) : 0,
        };
    }
    return result;
}

function collectPurchasedProductIds(nk: nkruntime.Nakama, userId: string, profile: any): string[] {
    const seen: { [key: string]: boolean } = {};
    const add = (id: any) => {
        const s = String(id || "").trim();
        if (s) seen[s] = true;
    };
    if (profile && Array.isArray(profile.first_purchased_iap_products)) {
        profile.first_purchased_iap_products.forEach(add);
    }
    if (profile && Array.isArray(profile.owned_iap_products)) {
        profile.owned_iap_products.forEach(add);
    }
    try {
        const scope = typeof characterContext === "function" ? characterContext(nk) : null;
        if (scope) {
            const rows = nk.sqlQuery(
                "SELECT DISTINCT product_id FROM monetization_purchase_orders WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND status = 'fulfilled'",
                [userId, scope.serverId, scope.generation]
            );
            rows.forEach((r: any) => add(r && r.product_id));
            const legacy = nk.sqlQuery(
                "SELECT DISTINCT product_id FROM monetization_purchases WHERE user_id = $1 AND target_server_id = $2 AND target_generation = $3 AND status <> 'voided'",
                [userId, scope.serverId, scope.generation]
            );
            legacy.forEach((r: any) => add(r && r.product_id));
            if (!legacy.some((r:any) => r.product_id === 'remove_ads_permanent'))
                delete seen.remove_ads_permanent;
        }
    } catch (_e) {}
    return Object.keys(seen);
}

function dailyPackResponse(userId: string, profile: any, now: number, purchasedProducts?: string[]): any {
    const payload: any = { user_id: userId, server_time: Math.floor(now / 1000), packs: dailyPackState(profile, now) };
    if (Array.isArray(purchasedProducts)) payload.purchased_products = purchasedProducts;
    return payload;
}

const getDailyPackStatus: nkruntime.RpcFunction = (ctx, _logger, nk, _payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    const rows = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
    if (!rows.length) return monetizationError(404, "Player profile missing");
    const now = Date.now();
    const profile: any = rows[0].value;
    try { dispatchGrowthFundDueMails(nk, ctx.userId, profile, rows[0].version, now); } catch (_e) {}
    const purchased = collectPurchasedProductIds(nk, ctx.userId, profile);
    return JSON.stringify({ status: "success", data: dailyPackResponse(ctx.userId, profile, now, purchased) });
};

const claimDailyPack: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return monetizationError(400, "Invalid JSON"); }
    if (!req || typeof req !== "object" || Array.isArray(req)) return monetizationError(400, "Invalid JSON object");
    const id = String(req.product_id || "");
    if (DAILY_PACK_IDS.indexOf(id) < 0) return monetizationError(400, "Unknown daily pack");
    const rows = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_stage_runs", key: "active", userId: ctx.userId }
    ]);
    const profileRow = rows.find((r: any) => r.collection === "player_profiles");
    const inventoryRow = rows.find((r: any) => r.collection === "player_inventory");
    const run = rows.find((r: any) => r.collection === "player_stage_runs");
    if (!profileRow || !inventoryRow) return monetizationError(404, "Player state missing");
    const now = Date.now();
    if (run && run.value.status === "active" && Number(run.value.expires_at_ms) > now) return monetizationError(409, "Finish combat before claiming pack rewards");
    const profile: any = profileRow.value;
    if (profile.breakthrough && profile.breakthrough.in_tribulation === true) return monetizationError(409, "Finish tribulation before claiming pack rewards");
    const status = dailyPackState(profile, now)[id];
    if (!status.active) return monetizationError(409, "Pack is not active");
    if (!status.claimable) return JSON.stringify({ status: "success", idempotent: true, data: dailyPackResponse(ctx.userId, profile, now) });
    const pack = profile.daily_packs[id];
    if (!Array.isArray(pack.rewards) || !pack.rewards.length) return monetizationError(409, "Pack rewards missing");
    try {
        const attachments = dailyPackAttachments(pack.rewards);
        const source = 'daily_pack:' + pack.grant_id + ':' + (status.day - 1);
        const mail = mailDefinition(nk,{source_id:source,source_type:'daily_pack',title:'Quà gói ngày',
            body:'Đạo hữu hãy nhận phần thưởng gói ngày tại đây.',attachments});
        const marker = {collection:'player_mail_deliveries',key:mail.id,userId:ctx.userId};
        if (nk.storageRead([marker]).length) throw Error("Delivery already exists");
        pack.last_claim_day = status.day - 1;
        nk.storageWrite([
            {collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,version:profileRow.version,permissionRead:1,permissionWrite:0},
            Object.assign(mailWrite(mail,ctx.userId),{version:'*'}),
            Object.assign({},marker,{value:{source_id:source,created_at_ms:mail.created_at_ms},version:'*',permissionRead:0,permissionWrite:0})
        ]);
        mailPush(nk,ctx.userId,mail.id);
        return JSON.stringify({status:"success",data:Object.assign(dailyPackResponse(ctx.userId,profile,now),{mail_id:mail.id,rewards:pack.rewards})});
    } catch (_) { return monetizationError(409, "Pack reward claim failed; refresh and retry"); }
};

function applyPurchaseStorageRewards(
    nk: nkruntime.Nakama, userId: string, grantId: string, productId: string,
    fulfillmentType: string, rewards: StoreRewardLine[], uniquePurchase: boolean = false
): any {
    if((nk as any).__characterContext && !(nk as any).__purchaseBatch) {
        const marker={collection:'player_purchase_grants',key:grantId,userId};
        if(nk.storageRead([marker]).length)return {idempotent:true};
        // All character reward lines and the durable grant marker commit together.
        // The account entitlement/ledger transaction may then retry independently.
        const writes:nkruntime.StorageWriteRequest[]=[];
        const batch:any=Object.create(nk);batch.__purchaseBatch=true;
        batch.storageWrite=(changes:nkruntime.StorageWriteRequest[])=>{for(const change of changes)writes.push(change);return [];};
        const result=applyPurchaseStorageRewards(batch,userId,grantId,productId,fulfillmentType,rewards,uniquePurchase);
        writes.push(Object.assign({},marker,{value:{product_id:productId,granted_at_ms:Date.now()},version:'*',permissionRead:0,permissionWrite:0}));
        nk.storageWrite(writes);
        return result;
    }
    const profileObjects = nk.storageRead([{ collection: "player_profiles", key: "main", userId }]);
    if (profileObjects.length === 0) throw new Error("Player profile does not exist");
    const profile = profileObjects[0].value || {};
    const profileGrants: string[] = Array.isArray(profile._iap_reward_ids)
        ? profile._iap_reward_ids.map((value: any) => String(value)) : [];
    const rememberPurchase = (): void => {
        const firstPurchased: string[] = Array.isArray(profile.first_purchased_iap_products)
            ? profile.first_purchased_iap_products.map((value: any) => String(value)) : [];
        if (firstPurchased.indexOf(productId) < 0) firstPurchased.push(productId);
        profile.first_purchased_iap_products = firstPurchased;
        if (uniquePurchase || fulfillmentType === "non_consumable") {
            const owned: string[] = Array.isArray(profile.owned_iap_products)
                ? profile.owned_iap_products.map((value: any) => String(value)) : [];
            if (owned.indexOf(productId) < 0) owned.push(productId);
            profile.owned_iap_products = owned;
        }
        profileGrants.push(grantId);
        profile._iap_reward_ids = profileGrants.slice(-200);
    };
    const dailyRewards = DAILY_PACK_IDS.indexOf(productId) >= 0
        ? rewards.filter(line => line.metadata && Number(line.metadata.daily_pack_days) > 0) : [];
    const recurring = dailyRewards.length > 0;
    let growthFundDay0Mail: any = null;
    if (recurring) {
        profile.daily_packs = profile.daily_packs || {};
        const existing = profile.daily_packs[productId];
        if (existing && existing.grant_id === grantId) return { daily_pack: existing };
        const now = Date.now();
        if (dailyPackState(profile, now)[productId].active) throw Error("Daily pack already active");
        const durationDays = dailyPackDurationDays(dailyRewards, 30);
        const pack = {
            grant_id: grantId,
            started_at_ms: now,
            expires_at_ms: now + durationDays * DAILY_PACK_DAY_MS,
            duration_days: durationDays,
            last_claim_day: productId === GROWTH_FUND_ID ? 0 : -1,
            rewards: dailyRewards.map(line => ({ reward_type: line.reward_type, reward_id: line.reward_id, quantity: line.quantity })),
        };
        profile.daily_packs[productId] = pack;
        rewards = rewards.filter(line => dailyRewards.indexOf(line) < 0);
        const writes: any[] = [{
            collection: "player_profiles", key: "main", userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: profileObjects[0].version,
        }];
        if (productId === GROWTH_FUND_ID) {
            const source = "growth_fund:" + grantId + ":0";
            const mail = mailDefinition(nk, {
                source_id: source,
                source_type: "daily_pack",
                title: "Quỹ Trưởng Thành — Ngày 1/" + durationDays,
                body: growthFundMailBody(pack.rewards),
                attachments: dailyPackAttachments(pack.rewards),
            });
            const marker = { collection: "player_mail_deliveries", key: mail.id, userId };
            if (!nk.storageRead([marker]).length) {
                writes.push(Object.assign(mailWrite(mail, userId), { version: "*" }));
                writes.push(Object.assign({}, marker, { value: { source_id: source, created_at_ms: mail.created_at_ms }, version: "*", permissionRead: 0, permissionWrite: 0 }));
                growthFundDay0Mail = mail;
            }
        }
        if (!rewards.length) {
            rememberPurchase();
            nk.storageWrite(writes);
            if (growthFundDay0Mail) mailPush(nk, userId, growthFundDay0Mail.id);
            return { daily_pack: pack, mail: growthFundDay0Mail };
        }
        if (growthFundDay0Mail) {
            nk.storageWrite(writes.slice(1));
        }
    }
    if (profileGrants.indexOf(grantId) < 0) {
        const resources = profile.resources || {};
        rewards.filter(line => line.reward_type === "currency").forEach(line => {
            resources[line.reward_id] = Math.max(0, Number(resources[line.reward_id] || 0)) + Number(line.quantity);
        });
        profile.resources = resources;
        rewards.filter(line => line.reward_type === "stamina").forEach(line => {
            profile.stamina = staminaClamp(nk, Number(profile.stamina || 0) + Number(line.quantity));
        });
        const entitlements = profile.iap_entitlements || {};
        rewards.filter(line => line.reward_type === "entitlement" && line.reward_id !== "no_ads_seconds").forEach(line => {
            if (line.reward_id === "privilege_card_seconds") {
                const nowMs = Date.now();
                profile.gameplay_boosts = profile.gameplay_boosts || {};
                const prev = profile.gameplay_boosts.privilege_card || {};
                const prevExpiry = Number(prev.expires_at_ms || 0);
                const newExpiry = Math.max(nowMs, prevExpiry) + Number(line.quantity) * 1000;
                profile.gameplay_boosts.privilege_card = {
                    expires_at_ms: newExpiry,
                    gold_bonus: PRIVILEGE_CARD_GOLD_BONUS,
                    exp_bonus: PRIVILEGE_CARD_EXP_BONUS,
                };
                entitlements.privilege_card_expires_at = Math.floor(newExpiry / 1000);
            } else {
                entitlements[line.reward_id] = Math.max(0, Number(entitlements[line.reward_id] || 0)) + Number(line.quantity);
            }
        });
        profile.iap_entitlements = entitlements;
        rememberPurchase();
        nk.storageWrite([{
            collection: "player_profiles", key: "main", userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: profileObjects[0].version,
        }]);
    }

    const heroRewards = rewards.filter(line => line.reward_type === "hero");
    if (heroRewards.length > 0) {
        const heroObjects = nk.storageRead([{ collection: "player_heroes", key: "states", userId }]);
        if (heroObjects.length === 0) throw new Error("Player heroes do not exist");
        const heroValue = heroObjects[0].value || {};
        const heroGrants: string[] = Array.isArray(heroValue._iap_reward_ids)
            ? heroValue._iap_reward_ids.map((value: any) => String(value)) : [];
        if (heroGrants.indexOf(grantId) < 0) {
            const heroes: any[] = Array.isArray(heroValue.heroes) ? heroValue.heroes : [];
            heroRewards.forEach(line => {
                const hero = heroes.find((value: any) => value && String(value.hero_id || "") === line.reward_id);
                if (hero) hero.owned = true;
                else heroes.push({ hero_id: line.reward_id, level: 1, exp: 0, next_level_exp:progressionNextHeroExp(nk,1), owned: true, current_attribute: {} });
            });
            heroValue.heroes = heroes;
            heroGrants.push(grantId);
            heroValue._iap_reward_ids = heroGrants.slice(-200);
            nk.storageWrite([{
                collection: "player_heroes", key: "states", userId, value: heroValue,
                permissionRead: 1, permissionWrite: 0, version: heroObjects[0].version,
            }]);
        }
    }

    const itemRewards = rewards.filter(line => line.reward_type === "item");
    if (itemRewards.length > 0) {
        const objects = nk.storageRead([{ collection: "player_inventory", key: "items", userId }]);
        if (objects.length === 0) throw new Error("Player inventory does not exist");
        const value = objects[0].value || {};
        const grants: string[] = Array.isArray(value._iap_reward_ids) ? value._iap_reward_ids.map((v: any) => String(v)) : [];
        if (grants.indexOf(grantId) < 0) {
            const inventory: any[] = Array.isArray(value.items) ? value.items : [];
            const issuedItems: StoreRewardLine[] = [];
            for (const line of itemRewards) {
                const reward = {type:"item",id:line.reward_id,amount:Number(line.quantity)};
                const plan = /^talisman_[1-9][0-9]*$/.test(reward.id)
                    ? talismanRewardPlan(nk,inventory,[reward]) : [reward];
                if (!plan) throw Error("TALISMAN_CONFIG_INVALID");
                for (const grant of plan) {
                    addStoreInventoryItem(nk,inventory,grant.id,grant.amount);
                    issuedItems.push({...line,reward_id:grant.id,quantity:grant.amount});
                }
            }
            rewards = rewards.filter(line=>line.reward_type!=="item").concat(issuedItems);
            value.items = inventory;
            grants.push(grantId);
            value._iap_reward_ids = grants.slice(-200);
            nk.storageWrite([{ collection: "player_inventory", key: "items", userId, value,
                permissionRead: 1, permissionWrite: 0, version: objects[0].version }]);
        }
    }
    return { resources: profile.resources || {}, stamina: Number(profile.stamina || 0), rewards };
}

function checkNewOrderIntegrity(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama,
    req:any, product:string, target:GameServerContext|undefined):string|null {
    const mode=ctx.env && ctx.env.C309_INTEGRITY_MODE;
    if (!mode || mode==="off" || ctx.env.APP_ENVIRONMENT!=="production") return null;
    let decision="missing";
    if (typeof req.integrity_token==="string" && req.integrity_token.length>0 && req.integrity_token.length<=32768 &&
        typeof req.integrity_nonce==="string" && /^[a-f0-9]{32}$/.test(req.integrity_nonce)) {
        decision="unavailable";
        try {
            const reply=nk.httpRequest("http://monetization-verifier:8080/internal/order-integrity","POST",
                {"Content-Type":"application/json","Authorization":"Bearer "+ctx.env.MONETIZATION_VERIFIER_SECRET},
                JSON.stringify({account:ctx.userId,server:target?target.serverId:"",generation:target?target.generation:0,
                    product,nonce:req.integrity_nonce,token:req.integrity_token}),3000);
            if(reply.code===200){
                const value=JSON.parse(reply.body).decision;
                if(["pass","binding","stale","app","signer","license","device","invalid"].indexOf(value)>=0) decision=value;
            }
        } catch (_providerError) { /* Only log the bounded verdict below. */ }
    }
    try { logger.info("order_integrity mode=%s verdict=%s",mode,decision); } catch (_ignored) {}
    if(mode==="observe" || decision==="pass")return null;
    if(decision==="unavailable")return monetizationError(503,"Dịch vụ xác minh đang bận. Vui lòng thử lại sau.");
    return monetizationError(403,"Không thể xác minh ứng dụng. Vui lòng dùng bản cài từ Google Play.");
}

const createPurchaseOrder: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    if (!isRemoteFlagEnabled(nk, "payment_enabled")) return monetizationError(403, "Payments are disabled");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const orderPlatform = String(req.platform || "android");
    const target = (nk as any).__characterContext as GameServerContext | undefined;
    if (["android","ios"].indexOf(orderPlatform)<0) return monetizationError(400,"Unsupported purchase platform");
    // StoreKit verification is deliberately unavailable until a real provider is configured.
    // An iOS request must never enter the Android mock/Google validation path.
    if (orderPlatform === "ios" && !mobileFixtureEnabled(ctx)) return monetizationError(501,"App Store payment provider is not configured");
    const productId = String(req.product_id || "");
    if (productId === 'monthly_card' || productId === 'weekly_card')
        return monetizationError(409, 'CARD_ENTITLEMENT_UNSUPPORTED');
    const products = nk.sqlQuery("SELECT * FROM game_store_products WHERE product_id = $1 AND active = TRUE", [productId]);
    if (products.length === 0) return monetizationError(404, "Product is unavailable");
    const product = products[0];
    if (productId.startsWith('remove_ads_') && productId !== 'remove_ads_permanent') {
        const ownedPermanent = nk.sqlQuery(
            "SELECT 1 FROM monetization_purchases WHERE user_id=$1 AND target_server_id=$2 AND target_generation=$3 AND product_id='remove_ads_permanent' AND status <> 'voided' LIMIT 1",
            [ctx.userId, target ? target.serverId : "", target ? target.generation : 0]
        );
        if (ownedPermanent.length > 0) return monetizationError(409, "No-ads is already permanent");
    }
    const platformProducts=nk.sqlQuery("SELECT store_product_id,active FROM game_store_platform_products WHERE platform=$1 AND product_id=$2",[orderPlatform,productId]);
    if(platformProducts.length && platformProducts[0].active!==true)return monetizationError(404,"Product is unavailable on this platform");
    const storeProductId=platformProducts.length?String(platformProducts[0].store_product_id):productId;

    if (DAILY_PACK_IDS.indexOf(productId) >= 0) {
        const profiles = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
        if (profiles.length && dailyPackState(profiles[0].value, Date.now())[productId].active) {
            return monetizationError(409, productId === GROWTH_FUND_ID
                ? "Quỹ Trưởng Thành đã được kích hoạt trên server này"
                : "Daily pack already active; claim its daily reward instead");
        }
    }
    if (productId === PRIVILEGE_CARD_ID) {
        const profiles = nk.storageRead([{ collection: "player_profiles", key: "main", userId: ctx.userId }]);
        const priv = profiles.length && profiles[0].value && profiles[0].value.gameplay_boosts ? profiles[0].value.gameplay_boosts.privilege_card : null;
        if (priv && Number(priv.expires_at_ms || 0) > Date.now()) {
            return monetizationError(409, "Đặc Quyền Tu Tiên đang còn hiệu lực");
        }
    }
    const previousQuery = `SELECT id, status, catalog_retired, fulfillment_type, reward_snapshot, platform, store_product_id,
        COALESCE(checkout_state, 'OPEN') AS checkout_state,
        (expires_at <= NOW()) AS is_expired,
        (validated_at IS NOT NULL
            OR EXISTS(SELECT 1 FROM store_receipt_reservations r WHERE r.order_id = monetization_purchase_orders.id)
            OR EXISTS(SELECT 1 FROM monetization_purchases mp WHERE COALESCE(NULLIF(mp.purchase_order_id,''), mp.request_id) = monetization_purchase_orders.id)
            OR EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id = monetization_purchase_orders.id OR j.expected_order_id = monetization_purchase_orders.id) AND j.status IN ('queued','processing','retry','delivered'))
        ) AS has_payment_evidence,
        (SELECT j.payment_state FROM payment_delivery_jobs j WHERE (j.purchase_order_id = monetization_purchase_orders.id OR j.expected_order_id = monetization_purchase_orders.id) ORDER BY j.updated_at DESC LIMIT 1) AS job_payment_state,
        (SELECT j.status FROM payment_delivery_jobs j WHERE (j.purchase_order_id = monetization_purchase_orders.id OR j.expected_order_id = monetization_purchase_orders.id) ORDER BY j.updated_at DESC LIMIT 1) AS job_status,
        (SELECT j.review_case_id FROM payment_delivery_jobs j WHERE (j.purchase_order_id = monetization_purchase_orders.id OR j.expected_order_id = monetization_purchase_orders.id) ORDER BY j.updated_at DESC LIMIT 1) AS job_review_case_id,
        (SELECT j.review_code FROM payment_delivery_jobs j WHERE (j.purchase_order_id = monetization_purchase_orders.id OR j.expected_order_id = monetization_purchase_orders.id) ORDER BY j.updated_at DESC LIMIT 1) AS job_review_code
        FROM monetization_purchase_orders
        WHERE user_id = $1 AND product_id = $2 AND target_server_id=$3 AND target_generation=$4 AND status IN ('pending','fulfilled')
          AND NOT (product_id='remove_ads_permanent' AND status='fulfilled' AND EXISTS(
              SELECT 1 FROM monetization_purchases vp
               WHERE vp.user_id=$1 AND vp.target_server_id=$3 AND vp.target_generation=$4
                 AND vp.product_id=$2 AND vp.status='voided'
                 AND COALESCE(NULLIF(vp.purchase_order_id,''),vp.request_id)=monetization_purchase_orders.id))
        ORDER BY created_at DESC`;
    const previousArgs = [ctx.userId, productId, target ? target.serverId : "", target ? target.generation : 0];
    const previous = nk.sqlQuery(previousQuery, previousArgs);
    const fulfilled = previous.filter((row: any) => String(row.status) === "fulfilled");
    if (product.unique_purchase === true && fulfilled.length > 0) {
        return JSON.stringify({ status: "success", data: { purchase_order_id: String(fulfilled[0].id),
            product_id: productId, fulfillment_type: String(product.fulfillment_type), already_fulfilled: true }, idempotent: true });
    }
    if (product.unique_purchase === true) {
        const legacy = nk.sqlQuery(
            "SELECT id FROM monetization_purchases WHERE user_id = $1 AND product_id = $2 AND target_server_id=$3 AND target_generation=$4 AND status <> 'voided' LIMIT 1",
            [ctx.userId, productId,target?target.serverId:'',target?target.generation:0]
        );
        if (legacy.length > 0) return JSON.stringify({ status: "success", data: {
            purchase_order_id: "", product_id: productId, fulfillment_type: String(product.fulfillment_type),
            already_fulfilled: true }, idempotent: true });
    }
    const catalogDurationDays = DAILY_PACK_IDS.indexOf(productId) >= 0
        ? Number((parseJsonb(product.ui) || {}).duration_days || 0) : 0;
    // Keep old snapshots claimable, but do not launch a new advertised purchase
    // against an older catalog version, a different cycle length, or an expired checkout.
    const catalogPricingVersion = Number((parseJsonb(product.ui) || {}).pricing_version || 0);
    const activeBonusPct = getActivePackBonusPct(nk);
    const matchesBonusSnapshot = (snapshot: any): boolean => {
        if (!Array.isArray(snapshot)) return false;
        return snapshot.every((line: any) => {
            if (line && line.reward_type === "currency" && (line.reward_id === "gems" || line.reward_id === "gold")) {
                return Number((line.metadata || {}).bonus_pct || 0) === activeBonusPct;
            }
            return true;
        });
    };
    const isOpenCheckout = (row: any): boolean =>
        String(row.status) === "pending" && row.catalog_retired !== true && String(row.checkout_state || "OPEN") === "OPEN";
    const isCompatibleOpenCheckout = (row: any): boolean =>
        isOpenCheckout(row)
        && row.is_expired !== true
        && String(row.platform || "android") === orderPlatform
        && String(row.store_product_id || productId) === storeProductId
        && matchesBonusSnapshot(parseJsonb(row.reward_snapshot))
        && (catalogDurationDays <= 0 || (
            Array.isArray(parseJsonb(row.reward_snapshot)) && parseJsonb(row.reward_snapshot).length > 0
            && parseJsonb(row.reward_snapshot).some((line: any) => Number((line.metadata || {}).daily_pack_days || 0) === catalogDurationDays)))
        && (!catalogPricingVersion || (Array.isArray(parseJsonb(row.reward_snapshot)) && parseJsonb(row.reward_snapshot).length > 0
            && parseJsonb(row.reward_snapshot).every((line: any) => Number((line.metadata || {}).pricing_version || 0) === catalogPricingVersion)));

    const activePaid = previous.find((row: any) => isOpenCheckout(row) && row.has_payment_evidence === true);
    const recoverableOrder = activePaid || previous.find((row: any) => String(row.status) === "pending" && ["queued", "processing", "retry", "review", "delivered"].indexOf(String(row.job_status || "")) >= 0);
    if (recoverableOrder) {
        const fallback = pdTryFallbackRecoverOrder(ctx, _logger, nk, String(recoverableOrder.id));
        if (fallback.delivered === true) {
            return JSON.stringify({
                status: "success",
                data: {
                    purchase_order_id: String(recoverableOrder.id),
                    product_id: productId,
                    platform: String(recoverableOrder.platform || "android"),
                    store_product_id: String(recoverableOrder.store_product_id || productId),
                    fulfillment_type: String(product.fulfillment_type),
                    checkout_state: "CLOSED",
                    already_fulfilled: true,
                    recovered: true,
                },
                idempotent: true,
            });
        }
        if (fallback.revoked === true) {
            nk.sqlExec(`UPDATE monetization_purchase_orders SET status='cancelled',checkout_state='CLOSED',checkout_closed_at=NOW(),checkout_close_reason='payment_revoked',updated_at=NOW()
                WHERE id=$1 AND user_id=$2 AND status='pending'`, [String(recoverableOrder.id), ctx.userId]);
        } else {
            if (fallback.review === true || (!fallback.attempted && String(recoverableOrder.job_status || "") === "review")) {
                const caseId = String(fallback.review_case_id || recoverableOrder.job_review_case_id || "");
                const reason = String(fallback.reason || recoverableOrder.job_review_code || "DELIVERY_REVIEW_REQUIRED");
                return JSON.stringify({
                    status: "error",
                    code: 409,
                    reason,
                    data: { purchase_order_id: String(recoverableOrder.id), review_case_id: caseId },
                    message: caseId
                        ? `Giao dịch trước đó cần đối soát trước khi khôi phục (Mã hồ sơ: ${caseId}).`
                        : "Giao dịch trước đó cần quản trị viên đối soát trước khi khôi phục.",
                });
            }
            if (recoverableOrder.has_payment_evidence === true || fallback.payment_state === "PENDING") {
                return JSON.stringify({
                    status: "success",
                    data: {
                        purchase_order_id: String(recoverableOrder.id),
                        product_id: productId,
                        platform: String(recoverableOrder.platform || "android"),
                        store_product_id: String(recoverableOrder.store_product_id || productId),
                        fulfillment_type: String(product.fulfillment_type),
                        checkout_state: String(recoverableOrder.checkout_state || "OPEN"),
                        payment_state: String(fallback.payment_state || recoverableOrder.job_payment_state || "PENDING"),
                        payment_pending: true,
                    },
                    idempotent: true,
                });
            }
        }
    }
    const pending = previous.find(isCompatibleOpenCheckout);
    const refundServerId = target ? target.serverId : "";
    const refundGeneration = target ? target.generation : 0;
    const recordOrderTerms = (oid: string, disc: any, acceptedVer?: any): void => {
        if (!disc) return;
        try {
            const acc = Number.isSafeInteger(Number(acceptedVer)) && Number(acceptedVer) > 0 ? Number(acceptedVer) : null;
            nk.sqlExec(
                `INSERT INTO public.order_terms_acceptances(purchase_order_id, user_id, target_server_id, target_generation, policy_version, accepted_policy_version, mode, gross_gems, estimated_offset_gems, estimated_net_gems)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 ON CONFLICT (purchase_order_id) DO UPDATE SET
                   accepted_policy_version = COALESCE(EXCLUDED.accepted_policy_version, public.order_terms_acceptances.accepted_policy_version),
                   gross_gems = EXCLUDED.gross_gems,
                   estimated_offset_gems = EXCLUDED.estimated_offset_gems,
                   estimated_net_gems = EXCLUDED.estimated_net_gems,
                   accepted_at = NOW()`,
                [oid, ctx.userId, refundServerId, refundGeneration, Number(disc.policy_version || 1), acc, String(disc.mode || 'observe'),
                    Number(disc.gross_gems || 0), Number(disc.estimated_offset_gems || 0), Number(disc.estimated_net_gems || 0)]
            );
        } catch (_tErr) { /* Non-blocking if migration pending */ }
    };
    if (pending) {
        const reusedDisclosure = typeof refundComputePackDisclosure === 'function'
            ? refundComputePackDisclosure(nk, ctx.userId, refundServerId, refundGeneration, productId, parseJsonb(pending.reward_snapshot) || undefined)
            : null;
        if (reusedDisclosure && reusedDisclosure.checkout_blocked) {
            return monetizationError(409, reusedDisclosure.checkout_block_reason || 'Tài khoản đang bị hạn chế mua mới');
        }
        recordOrderTerms(String(pending.id), reusedDisclosure, req.accepted_policy_version);
        return JSON.stringify({ status: "success", data: { purchase_order_id: String(pending.id),
            product_id: productId, platform:String(pending.platform||'android'), store_product_id:String(pending.store_product_id||productId), fulfillment_type: String(product.fulfillment_type), checkout_state: "OPEN",
            ...(reusedDisclosure ? { refund_disclosure: reusedDisclosure } : {}) }, idempotent: true });
    }
    if (Number(product.purchase_limit || 0) > 0) {
        const period = String(product.purchase_limit_period || "").trim().toLowerCase();
        let periodClause = "";
        if (period === "day" || period === "daily") {
            periodClause = "AND fulfilled_at >= (DATE_TRUNC('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
        } else if (period === "week" || period === "weekly") {
            periodClause = "AND fulfilled_at >= (DATE_TRUNC('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
        } else if (period === "month" || period === "monthly") {
            periodClause = "AND fulfilled_at >= (DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
        }

        const limitQuery = `SELECT COUNT(*)::INT AS count FROM monetization_purchase_orders
            WHERE user_id = $1 AND product_id = $2 AND status = 'fulfilled'
              AND target_server_id=$3 AND target_generation=$4
              ${periodClause}`;
        const limitCount = nk.sqlQuery(limitQuery, [ctx.userId, productId, target ? target.serverId : '', target ? target.generation : 0]);
        if (Number(limitCount[0]?.count || 0) >= Number(product.purchase_limit)) {
            const periodLabel = (period === "day" || period === "daily") ? "hôm nay"
                : (period === "week" || period === "weekly") ? "tuần này"
                : (period === "month" || period === "monthly") ? "tháng này"
                : "cho gói này";
            return monetizationError(409, `Đã đạt giới hạn lượt mua ${periodLabel}`);
        }
    }

    const rewardRows = nk.sqlQuery(
        "SELECT reward_type, reward_id, quantity, metadata FROM game_store_product_rewards WHERE product_id = $1 ORDER BY line_no",
        [productId]
    );
    const rewards: StoreRewardLine[] = applyPackCurrencyBonus(
        rewardRows.map((row: any) => ({ reward_type: String(row.reward_type),
            reward_id: String(row.reward_id), quantity: Number(row.quantity), metadata: parseJsonb(row.metadata) || {} }))
            .filter((line: StoreRewardLine) => !line.metadata || line.metadata.condition !== "first_purchase" || fulfilled.length === 0),
        activeBonusPct
    );
    if (rewards.length === 0) return monetizationError(409, "Product has no fulfillment lines");
    const refundDisclosure = typeof refundComputePackDisclosure === 'function'
        ? refundComputePackDisclosure(nk, ctx.userId, refundServerId, refundGeneration, productId, rewards)
        : null;
    if (refundDisclosure && refundDisclosure.checkout_blocked) {
        return monetizationError(409, refundDisclosure.checkout_block_reason || 'Tài khoản đang bị hạn chế mua mới');
    }
    const vip = vipConfig(nk);
    const vipExp = Number(vip && vip.product_exp ? vip.product_exp[productId] : NaN);
    if (!Number.isSafeInteger(vipExp) || vipExp <= 0) return monetizationError(409, "VIP product config is missing; seed vip config before selling this pack");
    const integrityError=checkNewOrderIntegrity(ctx,_logger,nk,req,productId,target);
    if(integrityError)return integrityError;
    const orderId = nk.uuidv4();
    // Release only expired or incompatible open checkout slots observed by this request.
    // Original status='pending' and reward_snapshot remain immutable so late Google
    // PURCHASED receipts can still recover against the original order.
    for (const old of previous.filter((row: any) => isOpenCheckout(row) && row.has_payment_evidence !== true)) {
        if (old.is_expired === true) {
            nk.sqlExec(`UPDATE monetization_purchase_orders SET checkout_state='EXPIRED',checkout_closed_at=NOW(),checkout_close_reason='checkout_timeout',updated_at=NOW()
                WHERE id=$1 AND user_id=$2 AND product_id=$3 AND target_server_id=$4 AND target_generation=$5
                  AND status='pending' AND catalog_retired=FALSE AND checkout_state='OPEN'
                  AND validated_at IS NULL
                  AND NOT EXISTS(SELECT 1 FROM store_receipt_reservations r WHERE r.order_id=monetization_purchase_orders.id)
                  AND NOT EXISTS(SELECT 1 FROM monetization_purchases mp WHERE COALESCE(NULLIF(mp.purchase_order_id,''),mp.request_id)=monetization_purchase_orders.id)
                  AND NOT EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id=monetization_purchase_orders.id OR j.expected_order_id=monetization_purchase_orders.id) AND j.status IN ('queued','processing','retry','delivered'))`,
                [String(old.id),ctx.userId,productId,target?target.serverId:'',target?target.generation:0]);
        } else {
            nk.sqlExec(`UPDATE monetization_purchase_orders SET catalog_retired=TRUE,checkout_state='CLOSED',checkout_closed_at=NOW(),checkout_close_reason='catalog_retired',updated_at=NOW()
                WHERE id=$1 AND user_id=$2 AND product_id=$3 AND target_server_id=$4 AND target_generation=$5 AND status='pending' AND catalog_retired=FALSE`,
                [String(old.id),ctx.userId,productId,target?target.serverId:'',target?target.generation:0]);
        }
    }
    try {nk.sqlExec(`INSERT INTO monetization_purchase_orders
        (id, user_id, product_id, status, checkout_state, reward_snapshot, fulfillment_type, vip_exp, vip_environment,
         platform,store_product_id,target_server_id,target_generation)
        VALUES ($1,$2,$3,'pending','OPEN',$4::jsonb,$5,$6,$7,$8,$9,$10,$11)`,
        [orderId, ctx.userId, productId, JSON.stringify(rewards), String(product.fulfillment_type), vipExp, monetizationMode(ctx),
            orderPlatform,storeProductId,target?target.serverId:"",target?target.generation:0]);}
    catch(error){
        const errText = String(error);
        if (errText.indexOf('purchase_orders_one_open_checkout_uq') >= 0 || errText.indexOf('purchase_orders_one_pending_scope_uq') >= 0) {
            // Concurrent requests converge on the single winning open checkout.
            const raced = nk.sqlQuery(previousQuery, previousArgs);
            const winnerPaid = raced.find((row: any) => isOpenCheckout(row) && row.has_payment_evidence === true);
            if (winnerPaid) {
                return JSON.stringify({ status: "success", data: { purchase_order_id: String(winnerPaid.id), product_id: productId,
                    platform: String(winnerPaid.platform || 'android'), store_product_id: String(winnerPaid.store_product_id || productId),
                    fulfillment_type: String(product.fulfillment_type), checkout_state: "OPEN",
                    payment_state: String(winnerPaid.job_payment_state || 'PENDING'), payment_pending: true }, idempotent: true });
            }
            const winner = raced.find(isCompatibleOpenCheckout);
            if (winner) {
                return JSON.stringify({ status: "success", data: { purchase_order_id: String(winner.id), product_id: productId,
                    platform: String(winner.platform || 'android'), store_product_id: String(winner.store_product_id || productId),
                    fulfillment_type: String(product.fulfillment_type), checkout_state: "OPEN" }, idempotent: true });
            }
            return monetizationError(409,'Đạo hữu vừa tạo đơn hàng khác. Hãy tải lại cửa hàng rồi thử lại.');
        }
        throw error;
    }
    recordOrderTerms(orderId, refundDisclosure, req.accepted_policy_version);
    return JSON.stringify({ status: "success", data: { purchase_order_id: orderId, product_id: productId,
        platform:orderPlatform,store_product_id:storeProductId,
        fulfillment_type: String(product.fulfillment_type), checkout_state: "OPEN", rewards,
        ...(refundDisclosure ? { refund_disclosure: refundDisclosure } : {}) } });
};

const iapGoogleClaim: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    // Checkout can be disabled independently of completing an already-paid order.
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const purchaseOrderId = String(req.purchase_order_id || "");
    const receipt = String(req.receipt || "");
    if (!purchaseOrderId) return monetizationError(400, "purchase_order_id is required");
    const orders = nk.sqlQuery("SELECT * FROM monetization_purchase_orders WHERE id = $1 AND user_id = $2", [purchaseOrderId, ctx.userId]);
    if (orders.length === 0) return monetizationError(404, "Purchase order not found");
    const order = orders[0];
    const target=(nk as any).__characterContext;
    if(target&&(String(order.target_server_id)!==target.serverId||Number(order.target_generation)!==target.generation))
        return serverFailure('ORDER_TARGET_MISMATCH',409,'Select the original order server and generation; rewards were not redirected');
    if(String(order.platform||"android")!=="android")return monetizationError(409,"Purchase order belongs to another store platform");
    const productId = String(order.product_id);
    const fulfillmentType = String(order.fulfillment_type);
    const rewardSnapshot: StoreRewardLine[] = parseJsonb(order.reward_snapshot) || [];
    if (String(order.status) === "fulfilled") {
        if(target&&nk.sqlQuery("SELECT 1 FROM monetization_purchases WHERE purchase_order_id=$1 AND status='voided'",[purchaseOrderId]).length)return monetizationError(409,'Purchase was voided');
        try { auditLegacyVipOrder(ctx, nk, order, receipt); }
        catch (e) { return monetizationError(409, "Legacy VIP receipt audit failed: " + String(e)); }
        const data = buildMonetizationResponse(nk, ctx.userId, monetizationMode(ctx));
        data.reward = { product_id: productId, purchase_order_id: purchaseOrderId, fulfillment_type: fulfillmentType };
        return JSON.stringify({ status: "success", data, idempotent: true });
    }
    if (String(order.status) !== "pending") return monetizationError(409, "Purchase order is not claimable");

    const mode = monetizationMode(ctx);
    let transactionId = "";
    let verifiedQuantity: number | undefined = mode === "mock" ? 1 : undefined;
    let purchaseTokenHash = "";
    let seenBefore = false;
    let receiptOwner = ctx.userId;
    if (order.vip_environment && String(order.vip_environment) !== mode) return monetizationError(409, "Purchase order environment does not match server");
    // Pending orders created before C115 receive their snapshot before any
    // rewards are granted. Already-fulfilled legacy orders remain auditable.
    if (order.vip_exp === null || order.vip_exp === undefined || !order.vip_environment) {
        const config = vipConfig(nk);
        const exp = Number(config && config.product_exp ? config.product_exp[productId] : NaN);
        if (!Number.isSafeInteger(exp) || exp <= 0) return monetizationError(409, "VIP config is missing");
        nk.sqlExec("UPDATE monetization_purchase_orders SET vip_exp=$2, vip_environment=$3 WHERE id=$1 AND status='pending' AND vip_exp IS NULL", [purchaseOrderId, exp, mode]);
    }
    if (mode === "mock") {
        transactionId = purchaseOrderId;
    } else {
        if (!receipt) return monetizationError(400, "receipt is required");
        let validation: nkruntime.ValidatePurchaseResponse;
        try {
            validation = nk.purchaseValidateGoogle(ctx.userId, receipt, true);
        } catch (_error) {
            return monetizationError(409, "Purchase is not valid");
        }
        const purchases = validation.validatedPurchases || [];
        const purchase = purchases.find((value: nkruntime.ValidatedPurchase) =>
            value && value.productId === String(order.store_product_id || productId) && isLinkedReceiptOwner(nk,value.userId,ctx.userId));
        if (!purchase || !purchase.transactionId || Number(purchase.refundTime||0)>0) return monetizationError(409, "Validated product does not match claim");
        receiptOwner = String(purchase.userId);
        if (!isProductionTestPurchaseAllowed(ctx, nk, purchase)) return monetizationError(409, "Test purchase is not authorized for this account");
        transactionId = String(purchase.transactionId);
        seenBefore = Boolean(purchase.seenBefore);
        let receiptData: any;
        try { receiptData = JSON.parse(receipt); } catch (_e) { return monetizationError(400, "Invalid Google receipt JSON"); }
        const validatedToken = String(receiptData.purchaseToken || receiptData.purchase_token || "");
        if (!validatedToken) return monetizationError(409, "Validated receipt has no purchase token");
        const hashRows = nk.sqlQuery(
            "SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS token_hash",
            [validatedToken]
        );
        purchaseTokenHash = hashRows.length > 0 ? String(hashRows[0].token_hash || "") : "";
        if (!purchaseTokenHash) return monetizationError(500, "Could not fingerprint purchase");
        if(target) {
            // Server-to-server Google API verification binds the token to the order.
            // Never trust obfuscated account/profile fields embedded in client JSON.
            try {
                const secret=String(ctx.env.MONETIZATION_VERIFIER_SECRET||'');
                if(!secret)throw new Error('Verifier is not configured');
                const result=nk.httpRequest(String(ctx.env.MONETIZATION_VERIFIER_URL||'http://monetization-verifier:8080/google-play/verify'),
                  'post',{'Authorization':'Bearer '+secret,'Content-Type':'application/json'},JSON.stringify({
                    user_id:receiptOwner,product_id:String(order.store_product_id||productId),purchase_token:validatedToken,
                    package_name:String(receiptData.packageName||''),purchase_order_id:purchaseOrderId,verification_only:true}),20000);
                if(result.code!==200)throw new Error('Verifier unavailable');
                const verdict=JSON.parse(result.body);
                if(verdict.verified===false){
                    const reason=['PAYMENT_REVOKED','ORIGINAL_ORDER_REVIEW_REQUIRED'].includes(verdict.reason)?verdict.reason:'RECEIPT_INVALID';
                    return JSON.stringify({status:'error',code:409,reason,message:'Google receipt cannot be delivered automatically'});
                }
                if(verdict.verified!==true)throw new Error('Incomplete verification');
                if (verdict.quantity !== 1) return monetizationError(409, "ORIGINAL_ORDER_REVIEW_REQUIRED");
                verifiedQuantity = verdict.quantity;
                // P0 fix: persist authoritative Google orderId (GPA.*) instead of raw purchase token.
                if(typeof verdict.order_id==='string'&&verdict.order_id.trim().length>0){
                    transactionId=verdict.order_id.trim();
                }
            } catch(_e){return JSON.stringify({status:'error',code:503,reason:'VERIFIER_UNAVAILABLE',message:'Verification pending'});}
        }
    }

    return fulfillVerifiedStoreOrder(ctx,logger,nk,order,{platform:'android',productId,storeProductId:String(order.store_product_id||productId),transactionId,tokenHash:purchaseTokenHash,seenBefore,receiptOwner,mode,verifiedQuantity});
};

interface VerifiedStorePurchase {
    platform:'android'|'ios'; productId:string;storeProductId:string;transactionId:string;tokenHash:string;
    seenBefore:boolean; receiptOwner:string; mode:string; verifiedQuantity?:number;
}

// Called only with a server-verified envelope. A future Apple verifier shares this
// fulfillment path; no client RPC accepts a VerifiedStorePurchase object.
function fulfillVerifiedStoreOrder(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,order:any,verified:VerifiedStorePurchase):string {
    const productId=String(order.product_id),purchaseOrderId=String(order.id),fulfillmentType=String(order.fulfillment_type);
    const rewardSnapshot:StoreRewardLine[]=parseJsonb(order.reward_snapshot)||[];
    const {transactionId,seenBefore,receiptOwner,mode}=verified;
    if(!transactionId || (mode!=='mock'&&!verified.tokenHash) || String(order.platform||'android')!==verified.platform
        || verified.productId!==productId || verified.storeProductId!==String(order.store_product_id||productId)
        || (order.vip_environment&&String(order.vip_environment)!==mode))
        return monetizationError(409,'Invalid verified purchase envelope');
    try {
        const grantId = mode === "mock" ? `mock:${transactionId}` : verified.platform==='android'?verified.tokenHash:'ios:'+verified.tokenHash;
        const target=(nk as any).__characterContext;
        if(target) {
            if(nk.sqlQuery('SELECT 1 FROM store_purchase_voids WHERE token_hash=$1',[grantId]).length)return monetizationError(409,'Purchase was voided; reconciliation required');
            const reservation=nk.sqlQuery(`INSERT INTO store_receipt_reservations(token_hash,order_id,user_id,target_server_id,target_generation)
              VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING order_id`,[grantId,purchaseOrderId,ctx.userId,target.serverId,target.generation]);
            if(!reservation.length) {
                const owned=nk.sqlQuery('SELECT order_id,user_id,target_server_id,target_generation FROM store_receipt_reservations WHERE token_hash=$1',[grantId]);
                if(!owned.length||owned[0].order_id!==purchaseOrderId||owned[0].user_id!==ctx.userId||owned[0].target_server_id!==target.serverId||Number(owned[0].target_generation)!==target.generation)
                    return monetizationError(409,'Receipt already reserved for a different original order');
            }
        }
        const existing = nk.sqlQuery(
            "SELECT user_id, product_id, status, COALESCE(NULLIF(purchase_order_id,''),request_id) AS original_order_id FROM monetization_purchases WHERE purchase_token_hash = $1 OR request_id = $2",
            [grantId, purchaseOrderId]
        );
        if (existing.length > 0) {
            if(existing[0].status==='voided')return monetizationError(409,'Purchase was voided');
            if (String(existing[0].user_id) !== ctx.userId || String(existing[0].product_id) !== productId) {
                return monetizationError(409, "Purchase belongs to another claim");
            }
            const originalOrderId=String(existing[0].original_order_id||purchaseOrderId);
            if (originalOrderId!==purchaseOrderId) {
                // A restored token is already attached to its original order.
                // Do not collide with purchase_orders_token_uq or mint a second order credit.
                nk.sqlExec("UPDATE monetization_purchase_orders SET status='superseded',checkout_state='CLOSED',checkout_closed_at=COALESCE(checkout_closed_at,NOW()),checkout_close_reason='superseded',updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status='pending'",[purchaseOrderId,ctx.userId]);
                const data=buildMonetizationResponse(nk,ctx.userId,mode);
                data.reward={product_id:productId,purchase_order_id:originalOrderId,fulfillment_type:fulfillmentType};
                return JSON.stringify({status:"success",data,idempotent:true});
            }
            nk.sqlExec(`UPDATE monetization_purchase_orders SET status='fulfilled', checkout_state='CLOSED',
                checkout_closed_at=COALESCE(checkout_closed_at, NOW()),
                checkout_close_reason=CASE WHEN checkout_close_reason='' THEN 'fulfilled' ELSE checkout_close_reason END,
                transaction_id=$2,
                purchase_token_hash=$3,
                verified_quantity=COALESCE(verified_quantity, $4),
                validated_at=COALESCE(validated_at, NOW()),
                fulfilled_at=COALESCE(fulfilled_at, NOW()), updated_at=NOW() WHERE id=$1`,
                [purchaseOrderId, transactionId, grantId, verified.verifiedQuantity ?? null]);
            if(target)nk.sqlExec(`UPDATE monetization_purchases SET target_server_id=$2,target_generation=$3
              WHERE request_id=$1 AND purchase_order_id=$1`,[purchaseOrderId,target.serverId,target.generation]);
            const data = buildMonetizationResponse(nk, ctx.userId, mode);
            data.reward = { product_id: productId, purchase_order_id: purchaseOrderId,
                fulfillment_type: fulfillmentType, lines: rewardSnapshot };
            return JSON.stringify({ status: "success", data, idempotent: true });
        }
        if (receiptOwner !== ctx.userId) return monetizationError(409, "Historical linked-account receipt requires support audit; rewards were not replayed");
        const prodMeta = nk.sqlQuery("SELECT unique_purchase FROM game_store_products WHERE product_id = $1", [productId]);
        const isUniquePurchase = prodMeta.length > 0 && prodMeta[0].unique_purchase === true;
        if (isUniquePurchase) {
            const otherOwned = nk.sqlQuery(
                `SELECT id FROM monetization_purchases
                 WHERE user_id = $1 AND product_id = $2 AND target_server_id = $3 AND target_generation = $4
                   AND status <> 'voided' AND purchase_token_hash <> $5
                 LIMIT 1`,
                [ctx.userId, productId, target ? target.serverId : "", target ? target.generation : 0, grantId]
            );
            if (otherOwned.length > 0) {
                return JSON.stringify({
                    status: "error",
                    code: 409,
                    reason: "DUPLICATE_UNIQUE_PURCHASE_PAID",
                    message: "Gói mua một lần đã được cấp ở giao dịch khác; giao dịch mới cần đối soát.",
                });
            }
        }
        const granted = applyPurchaseMailRewards(nk, ctx.userId, grantId, productId, fulfillmentType, rewardSnapshot, isUniquePurchase);
        const noAdsSeconds = rewardSnapshot.filter(line => line.reward_type === "entitlement" && line.reward_id === "no_ads_seconds")
            .reduce((total, line) => total + Number(line.quantity), 0);
        if (noAdsSeconds > 0) {
            applyNoAdsGrant(nk, ctx.userId, purchaseOrderId, verified.platform, productId, grantId, transactionId,
                noAdsSeconds, mode === "mock" ? "debug" : verified.platform==='android'?"google_play":"app_store", purchaseOrderId);
        } else {
            nk.sqlExec(
                `INSERT INTO monetization_purchases
                    (request_id, user_id, platform, product_id, purchase_token_hash, order_id,
                     status, granted_seconds, purchased_at, verified_at, purchase_order_id,target_server_id,target_generation)
                 VALUES ($1, $2, $6, $3, $4, $5, 'verified', 0, NOW(), NOW(), $1,$7,$8)
                 ON CONFLICT DO NOTHING`,
                [purchaseOrderId, ctx.userId, productId, grantId, transactionId,verified.platform,target?target.serverId:'',target?target.generation:0]
            );
        }
        if(target&&nk.sqlQuery(`SELECT void_store_purchase($1) AS revoked WHERE EXISTS(SELECT 1 FROM store_purchase_voids WHERE token_hash=$1)`,[grantId]).length)
            return monetizationError(409,'Purchase refund arrived during delivery; reconciliation queued');
        nk.sqlExec(`UPDATE monetization_purchase_orders SET status='fulfilled', checkout_state='CLOSED',
            checkout_closed_at=COALESCE(checkout_closed_at, NOW()),
            checkout_close_reason=CASE WHEN checkout_close_reason='' THEN 'fulfilled' ELSE checkout_close_reason END,
            transaction_id=$2,
            purchase_token_hash=$3,
            verified_quantity=COALESCE(verified_quantity, $4),
            validated_at=NOW(), fulfilled_at=NOW(), updated_at=NOW()
            WHERE id=$1 AND status='pending'`, [purchaseOrderId, transactionId, grantId, verified.verifiedQuantity ?? null]);
        if(target)nk.sqlExec(`UPDATE monetization_purchases SET target_server_id=$2,target_generation=$3
          WHERE request_id=$1 AND purchase_order_id=$1`,[purchaseOrderId,target.serverId,target.generation]);
        if(typeof recordTelemetryEvent==='function'){
            recordTelemetryEvent(nk,logger,{
                eventName:'iap_verified',
                userId:ctx.userId,
                eventKey:'iap_verified:'+purchaseOrderId,
                props:{
                    product_id:productId,
                    platform:verified.platform,
                    is_test_purchase:Boolean(order.is_test_purchase||mode==='sandbox'||mode==='mock'),
                    fulfillment_type:fulfillmentType,
                },
            });
        }
        const data = buildMonetizationResponse(nk, ctx.userId, mode);
        data.reward = { product_id: productId, purchase_order_id: purchaseOrderId,
            fulfillment_type: fulfillmentType, profile: granted, lines: rewardSnapshot };
        return JSON.stringify({ status: "success", data, idempotent: seenBefore });
    } catch (_error) {
        if(typeof recordTelemetryEvent==='function'){
            recordTelemetryEvent(nk,logger,{
                eventName:'iap_fail',
                userId:ctx.userId,
                props:{ product_id:productId, platform:verified.platform, reason:'FULFILL_ERROR' },
            });
        }
        return monetizationError(500, "Could not grant purchase");
    }
};

// Keep the previous RPC available during rolling client deployments.
const syncPlayPurchase: nkruntime.RpcFunction = iapGoogleClaim;

const resolvePurchaseOrder:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if(!ctx.userId)return monetizationError(401,'Authentication required');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return monetizationError(400,'Invalid JSON');}
    if(!req||req.platform!=='android')return monetizationError(501,'Store restore provider is not configured');
    if(monetizationMode(ctx)==='mock')return monetizationError(409,'Mock purchases require their original order');
    const receipt=String(req.receipt||'');if(!receipt||receipt.length>65536)return monetizationError(400,'Invalid receipt');
    let validation:any,token:string,wire:any={};
    try{validation=nk.purchaseValidateGoogle(ctx.userId,receipt,true);wire=JSON.parse(receipt);token=String(wire.purchaseToken||wire.purchase_token||'');}
    catch(_e){return monetizationError(409,'Purchase is not valid');}
    let tokenHash='';
    if(token){
        const h=nk.sqlQuery("SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS token_hash",[token]);
        if(h.length&&h[0].token_hash)tokenHash=String(h[0].token_hash);
    }
    const reviewHint=():any=>{
        if(!tokenHash)return {};
        const j=nk.sqlQuery("SELECT status,review_code,review_case_id,last_error FROM payment_delivery_jobs WHERE token_hash=$1",[tokenHash])[0];
        if(!j)return {};
        return {job_status:String(j.status||''),review_code:String(j.review_code||j.last_error||''),review_case_id:String(j.review_case_id||'')};
    };
    const ensureReviewRecorded=(reviewCode:string,expectedOrderId:string,productId:string):any=>{
        const existing=reviewHint();
        if(!existing.job_status&&token&&tokenHash){
            pdRecordReviewFromReceipt(ctx,nk,{
                token,
                packageName:String(wire.packageName||''),
                productId,
                expectedOrderId,
                expectedUserId:ctx.userId,
                reviewCode,
            });
            return reviewHint();
        }
        return existing;
    };
    const firstValidated=(validation.validatedPurchases||[])[0]||{};
    const purchase=(validation.validatedPurchases||[]).find((p:any)=>p&&isLinkedReceiptOwner(nk,p.userId,ctx.userId)&&isProductionTestPurchaseAllowed(ctx,nk,p)&&Number(p.refundTime||0)<=0);
    if(!purchase||!token)return JSON.stringify({status:'error',code:409,reason:'PURCHASE_OWNERSHIP_REVIEW_REQUIRED',
        data:ensureReviewRecorded('PURCHASE_OWNERSHIP_REVIEW_REQUIRED','',String(firstValidated.productId||wire.productId||'')),
        message:'This Google Play purchase requires review before it can be restored.'});
    if(!tokenHash)return monetizationError(500,'Could not fingerprint purchase');
    const orders=nk.sqlQuery(`SELECT o.id AS purchase_order_id,o.product_id,o.platform,o.store_product_id,o.fulfillment_type,
      o.target_server_id,o.target_generation FROM monetization_purchases p JOIN monetization_purchase_orders o
      ON o.id=COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)
      WHERE p.purchase_token_hash=$1 AND p.user_id=$2 AND o.user_id=$2 AND o.platform='android'`,[tokenHash,ctx.userId]);
    if(!orders.length && ctx.env && ctx.env.MULTI_SERVER_ENABLED==='true') {
        // A crash after store charge but before fulfillment has no purchase ledger yet.
        // Recover the original order from Google's trusted profile binding, not client JSON.
        try {
            const secret=String(ctx.env.MONETIZATION_VERIFIER_SECRET||'');
            if(!secret)throw new Error('Verifier unavailable');
            const response=nk.httpRequest(String(ctx.env.MONETIZATION_VERIFIER_URL||'http://monetization-verifier:8080/google-play/verify'),
              'post',{'Authorization':'Bearer '+secret,'Content-Type':'application/json'},JSON.stringify({user_id:String(purchase.userId),
                product_id:String(purchase.productId),purchase_token:token,package_name:String(wire.packageName||''),verification_only:true}),20000);
            const verified=JSON.parse(response.body);
            if(response.code!==200 || typeof verified.verified!=='boolean')throw new Error('Verifier unavailable');
            if(!verified.verified||verified.token_hash!==tokenHash||!verified.purchase_order_id)
                return JSON.stringify({status:'error',code:409,reason:'ORIGINAL_ORDER_REVIEW_REQUIRED',
                    data:ensureReviewRecorded('ORIGINAL_ORDER_REVIEW_REQUIRED','',String(purchase.productId||'')),
                    message:'Original purchase destination requires reconciliation'});
            const pending=nk.sqlQuery(`SELECT id AS purchase_order_id,product_id,platform,store_product_id,fulfillment_type,target_server_id,target_generation
              FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2 AND platform='android' AND status IN ('pending','fulfilled')`,[String(verified.purchase_order_id),ctx.userId]);
            if(!pending.length||String(pending[0].store_product_id||pending[0].product_id)!==String(purchase.productId))
                return JSON.stringify({status:'error',code:409,reason:'ORIGINAL_ORDER_REVIEW_REQUIRED',
                    data:ensureReviewRecorded('ORIGINAL_ORDER_REVIEW_REQUIRED',String(verified.purchase_order_id),String(purchase.productId||'')),
                    message:'The original order must be reconciled before restoring this Google Play purchase.'});
            return JSON.stringify({status:'success',data:pending[0]});
        } catch(_e){return JSON.stringify({status:'error',code:503,reason:'VERIFIER_UNAVAILABLE',message:'Original order verification pending'});}
    }
    if(!orders.length)return JSON.stringify({status:'error',code:409,reason:'ORIGINAL_ORDER_REVIEW_REQUIRED',data:ensureReviewRecorded('ORIGINAL_ORDER_REVIEW_REQUIRED','',String(purchase.productId||'')),message:'Original purchase destination requires reconciliation; no new order was created'});
    const order=orders[0];
    if(String(order.store_product_id||order.product_id)!==String(purchase.productId))return monetizationError(409,'Product does not match original order');
    return JSON.stringify({status:'success',data:order});
};

const iapTrackPendingPurchase: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    if (!req || req.platform !== "android") return monetizationError(501, "Pending tracking is only configured for Android");
    if (monetizationMode(ctx) === "mock") return monetizationError(409, "Mock purchases do not require pending tracking");
    const receipt = String(req.receipt || "");
    if (!receipt || receipt.length > 65536) return monetizationError(400, "Invalid receipt");
    let wire: any;
    try { wire = JSON.parse(receipt); } catch (_e) { return monetizationError(400, "Invalid Google receipt JSON"); }
    const token = String(wire.purchaseToken || wire.purchase_token || "");
    const pkg = String(wire.packageName || wire.package_name || "");
    const productId = String(wire.productId || wire.product_id || "");
    const requestedOrderId = String(req.purchase_order_id || "").slice(0, 180);
    if (!token || token.length < 8 || token.length > 8000 || !pkg) return monetizationError(400, "Receipt missing token or packageName");
    const secret = String(ctx.env && ctx.env.MONETIZATION_VERIFIER_SECRET || "");
    if (!secret) return monetizationError(503, "Verifier is not configured");
    const trackUrl = String(
        ctx.env.MONETIZATION_VERIFIER_TRACK_PENDING_URL
        || String(ctx.env.MONETIZATION_VERIFIER_URL || "http://monetization-verifier:8080/google-play/verify")
            .replace(/\/google-play\/verify$/, "/google-play/track-pending")
    );
    let reply: any;
    try {
        const res = nk.httpRequest(
            trackUrl,
            "post",
            { "Authorization": "Bearer " + secret, "Content-Type": "application/json" },
            JSON.stringify({
                user_id: ctx.userId,
                product_id: productId,
                purchase_token: token,
                package_name: pkg,
                purchase_order_id: requestedOrderId,
            }),
            20000
        );
        if (res.code !== 200) return monetizationError(502, "Could not verify pending purchase with Google Play");
        reply = JSON.parse(res.body || "{}");
    } catch (_e) {
        return monetizationError(502, "Could not verify pending purchase with Google Play");
    }
    if (!reply || reply.verified !== true) {
        return JSON.stringify({
            status: "error",
            code: 409,
            reason: String(reply && reply.reason || "PENDING_OWNERSHIP_MISMATCH"),
            message: "Không thể gắn giao dịch đang chờ với tài khoản hoặc đơn gốc này.",
        });
    }
    const orderId = String(reply.purchase_order_id || "");
    if (orderId) {
        const orders = nk.sqlQuery(
            "SELECT id, product_id, status, checkout_state, target_server_id, target_generation FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2 AND platform='android'",
            [orderId, ctx.userId]
        );
        if (!orders.length) {
            return JSON.stringify({
                status: "error",
                code: 409,
                reason: "ORIGINAL_ORDER_NOT_FOUND",
                message: "Không tìm thấy đơn gốc tương ứng với giao dịch đang chờ.",
            });
        }
    }
    const enqueue = reply.enqueue || {};
    return JSON.stringify({
        status: "success",
        data: {
            payment_state: String(reply.state || "UNKNOWN"),
            purchase_order_id: orderId,
            product_id: String(reply.product_id || productId),
            tracked: Boolean(reply.state === "PENDING" || reply.state === "PURCHASED"),
            ready_to_claim: reply.state === "PURCHASED",
            queued: enqueue.queued === true,
            job_status: String(enqueue.job_status || ""),
            review: enqueue.review === true,
            review_code: String(enqueue.review_code || ""),
            review_case_id: String(enqueue.review_case_id || ""),
        },
    });
};

// Platform-neutral boundary. Verifier selection is separate from gameplay fulfillment.
// Adding StoreKit requires a real verifier and canonical transaction envelope here;
// platform-specific code must never accept a client assertion that a purchase is valid.
function claimLocalMobileOrder(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, req:any):string {
    if (!mobileFixtureEnabled(ctx)) return monetizationError(403, "Simulator disabled");
    const target = (nk as any).__characterContext;
    const order = nk.sqlQuery("SELECT * FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2",
        [String(req.purchase_order_id || ""), ctx.userId])[0];
    if (!order || !target || order.vip_environment !== "mock" || order.platform !== req.platform ||
        order.target_server_id !== target.serverId || Number(order.target_generation) !== target.generation)
        return monetizationError(409, "Simulator order scope mismatch");
    if (req.receipt === "c381:refunded" || req.receipt === "c381:revoked") {
        const token = "mock:c381:" + order.platform + ":" + order.id;
        const delivered = nk.sqlQuery(
            "SELECT 1 FROM monetization_purchases WHERE purchase_order_id=$1 AND user_id=$2 AND purchase_token_hash=$3 AND target_server_id=$4 AND target_generation=$5",
            [order.id, ctx.userId, token, target.serverId, target.generation]);
        if (!delivered.length) return monetizationError(409, "No simulator delivery");
        nk.sqlQuery("SELECT void_store_purchase($1)", [token]);
        return JSON.stringify({status:"success", data:buildMonetizationResponse(nk,ctx.userId,"mock")});
    }
    if (order.status !== "pending" && order.status !== "fulfilled")
        return monetizationError(409, "Inactive simulator order");
    // The test store issues one immutable transaction per order. A client
    // cannot supply quantity, product, user ID, transaction ID or rewards.
    if (req.receipt !== "c381:purchased") return monetizationError(422, "Unverified simulator receipt");
    return fulfillVerifiedStoreOrder(ctx, logger, nk, order, {
        platform:order.platform, productId:order.product_id, storeProductId:order.store_product_id,
        transactionId:"c381:" + order.platform + ":" + order.id, seenBefore:order.status === "fulfilled",
        receiptOwner:ctx.userId, tokenHash:"", mode:"mock", verifiedQuantity:1
    });
}

const iapClaim: nkruntime.RpcFunction = (ctx,logger,nk,payload)=>{
    if(!ctx.userId)return monetizationError(401,"Authentication required");
    let req:any;try{req=JSON.parse(payload||"{}");}catch(_e){return monetizationError(400,"Invalid JSON");}
    if(!req || typeof req!=="object" || Array.isArray(req))return monetizationError(400,"Invalid request");
    const platform=String(req.platform||"");
    if(platform!=="android"&&platform!=="ios")return monetizationError(400,"Unsupported purchase platform");
    const rows=nk.sqlQuery("SELECT platform FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2",[String(req.purchase_order_id||""),ctx.userId]);
    if(!rows.length)return monetizationError(404,"Purchase order not found");
    if(String(rows[0].platform||"android")!==platform)return monetizationError(409,"Purchase platform does not match order");
    if (mobileFixtureEnabled(ctx) && (platform === "ios" || String(req.receipt || "").indexOf("c381:") === 0))
        return claimLocalMobileOrder(ctx,logger,nk,req);
    if(platform==="ios")return monetizationError(501,"App Store payment provider is not configured");
    return iapGoogleClaim(ctx,logger,nk,payload);
};

const prepareRewardedAd: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const placementId = canonicalRewardPlacement(String(req.placement_id || ""));
    const reward = objectValue(rewardedAdsConfig(nk).placements)[placementId];
    if (!reward) return monetizationError(400, "Unknown rewarded placement or missing rewarded_ads config");
    if (reward.enabled === false || reward.daily_limit === 0 || reward.run_limit === 0) return monetizationError(403, "Rewarded placement is disabled");
    const requestId = String(req.request_id || nk.uuidv4());
    if (requestId.length > 128) return monetizationError(400, "Invalid reward request ID");
    const target=(nk as any).__characterContext;
    const sessionSql="SELECT * FROM monetization_ad_rewards WHERE user_id=$1 AND client_request_id=$2 AND target_server_id=$3 AND target_generation=$4";
    let sessions = nk.sqlQuery(sessionSql, [ctx.userId, requestId,target?target.serverId:'',target?target.generation:0]);
    if (sessions.length && canonicalRewardPlacement(String(sessions[0].placement_id)) !== placementId) return monetizationError(409, "Reward request already belongs to another placement");
    if (placementId === "ruins_ticket_ad" && !sessions.length) {
        const profile = nk.storageRead([{collection:"player_profiles",key:"main",userId:ctx.userId}])[0];
        if (!profile || !featureAccess(profile.value, "ruins", featureConfig(nk)).success)
            return monetizationError(403, "Di tích chưa mở khóa.");
        if (ruinsAdClaimsUsed(nk, ctx.userId, ruinsWeekStart(Date.now())) >= ruinsAdWeeklyLimit(readContentConfig(nk, "ruins")))
            return monetizationError(409, "Đã hết lượt nhận vé quảng cáo trong tuần.");
    }
    const entitlement = readEntitlementRow(nk, ctx.userId);
    const noAds = Number(entitlement.no_ads_expires_at || 0) > Number(entitlement.server_time || 0);
    if (!noAds && !isRemoteFlagEnabled(nk, "ads_enabled") && monetizationMode(ctx) === "production") return monetizationError(403, "Ads are disabled");
    const dailyLimit = Math.max(0, Number(reward.daily_limit || 0));
    if (dailyLimit > 0 && !sessions.length) {
        const dailyStatus = buildDailyRewardStatus(nk, ctx.userId)[placementId] || {};
        if (Number(dailyStatus.remaining || 0) <= 0) {
            return monetizationError(409, "Daily reward quota reached");
        }
    }
    let rewardContext: any = {};
    if (placementId === "stage_reward_x2_ad") {
        const runId = String(objectValue(req.context).run_id || "");
        const settled = readSettledRewardRun(nk, ctx.userId, runId);
        if (!settled) return monetizationError(409, "A settled winning result is required");
        if (settled.run.stage_reward.claimed && (!sessions.length || settled.run.stage_reward.ad_session_id !== String(sessions[0].ad_session_id))) return monetizationError(409, "Victory multiplier already claimed");
        rewardContext = {run_id: runId};
    }
    if (placementId === "card_reroll_ad") {
        rewardContext = objectValue(req.context);
        const runId = String(rewardContext.run_id || "");
        const offerSeq = Math.floor(Number(rewardContext.offer_seq || 0));
        if (!runId || !Number.isSafeInteger(offerSeq) || offerSeq <= 0) {
            return monetizationError(400, "Card reroll requires an active run and offer sequence");
        }
        const activeRun = readActiveRun(nk, ctx.userId, runId);
        if (!activeRun) return monetizationError(409, "Run is not active");
        if (Math.max(0, Number(activeRun.run.ad_card_rerolls_used || 0)) >= rewardedRunLimit(nk, placementId)) {
            return monetizationError(409, "Card reroll quota reached");
        }
        rewardContext = { run_id: runId, offer_seq: offerSeq };
    }
    if (placementId === "combat_revive_ad") {
        rewardContext = objectValue(req.context);
        const runId = String(rewardContext.run_id || "");
        if (!runId) return monetizationError(400, "Combat revive requires an active run");
        const activeRun = readActiveRun(nk, ctx.userId, runId);
        if (!activeRun) return monetizationError(409, "Run is not active");
        if (Math.max(0, Number(activeRun.run.item_revives || 0)) >= rewardedRunLimit(nk, placementId)) {
            return monetizationError(409, "Revive already used for this run");
        }
        rewardContext = { run_id: runId };
    }
    if (sessions.length && placementId === "card_reroll_ad") {
        const oldContext = objectValue(parseJsonb(sessions[0].context));
        if (oldContext.run_id !== rewardContext.run_id || Number(oldContext.offer_seq) !== Number(rewardContext.offer_seq)) return monetizationError(409, "Reward request belongs to another card offer");
    }
    if (sessions.length && ["combat_revive_ad", "stage_reward_x2_ad"].indexOf(placementId) >= 0) {
        const oldContext = objectValue(parseJsonb(sessions[0].context));
        if (oldContext.run_id !== rewardContext.run_id) return monetizationError(409, "Reward request belongs to another run");
    }
    let adSessionId = sessions.length ? String(sessions[0].ad_session_id) : nk.uuidv4();
    const customData = JSON.stringify({ ad_session_id: adSessionId, user_id: ctx.userId });
    if (!sessions.length) {
        nk.sqlExec(
        `INSERT INTO monetization_ad_rewards
            (ad_session_id, user_id, placement_id, reward_type, reward_amount, custom_data, context, delivery_source, client_request_id,target_server_id,target_generation)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9,$10,$11) ON CONFLICT DO NOTHING`,
        [adSessionId, ctx.userId, placementId, reward.type, reward.amount, customData, JSON.stringify(rewardContext), noAds ? "no_ads" : "ad", requestId,target?target.serverId:'',target?target.generation:0]);
        sessions = nk.sqlQuery(sessionSql, [ctx.userId, requestId,target?target.serverId:'',target?target.generation:0]);
        if (!sessions.length) return monetizationError(409, "Could not reserve reward session");
        adSessionId = String(sessions[0].ad_session_id);
        if (String(sessions[0].placement_id) !== placementId) return monetizationError(409, "Reward request collision");
    }
    if (noAds && String(sessions[0].status) === "prepared") {
        nk.sqlExec("UPDATE monetization_ad_rewards SET delivery_source='no_ads' WHERE ad_session_id=$1 AND user_id=$2 AND status='prepared'", [adSessionId, ctx.userId]);
        sessions[0].delivery_source = "no_ads";
    }
    if (placementId === "card_reroll_ad") {
        const saved = objectValue(parseJsonb(sessions[0].context));
        if (saved.run_id !== rewardContext.run_id || Number(saved.offer_seq) !== Number(rewardContext.offer_seq)) return monetizationError(409, "Reward request belongs to another card offer");
    }
    if (["combat_revive_ad", "stage_reward_x2_ad"].indexOf(placementId) >= 0) {
        const saved = objectValue(parseJsonb(sessions[0].context));
        if (saved.run_id !== rewardContext.run_id) return monetizationError(409, "Reward request belongs to another run");
    }
    const skipAd = String(sessions[0].delivery_source) === "no_ads" || String(sessions[0].status) === "verified" || String(sessions[0].status) === "granted";
    const granted = skipAd ? grantPreparedReward(nk, ctx.userId, adSessionId, "", logger) : {};
    if (skipAd && !granted.granted) return monetizationError(409, String(granted.message || "Reward is not available"));
    if (typeof recordTelemetryEvent === "function") {
        recordTelemetryEvent(nk, logger, {
            eventName: "ad_start",
            userId: ctx.userId,
            eventKey: "ad_start:" + adSessionId,
            props: { placement: placementId, ad_type: "rewarded", skip_ad: skipAd },
        });
        if (skipAd && granted.granted) {
            recordTelemetryEvent(nk, logger, {
                eventName: "ad_complete",
                userId: ctx.userId,
                eventKey: "ad_complete:" + adSessionId,
                props: { placement: placementId, ad_type: "rewarded", reward_amount: Number(granted.reward_amount || reward.amount || 0), skip_ad: true },
            });
        }
    }
    return JSON.stringify({
        status: "success",
        data: Object.assign({
            ad_session_id: adSessionId,
            custom_data: String(sessions[0].custom_data || customData),
            placement_id: placementId,
            reward_type: reward.type,
            reward_amount: reward.amount,
            context: rewardContext,
            skip_ad: skipAd,
            monetization: buildMonetizationResponse(nk, ctx.userId, monetizationMode(ctx)),
        }, granted),
    });
};

function grantDailyMissionFragment(nk: nkruntime.Nakama, userId: string, adSessionId: string, claim: any): any {
    const scope=(nk as any).__characterContext;
    const sid=scope?scope.serverId:'',gen=scope?scope.generation:0;
    const config = rewardedAdsConfig(nk);
    const mission = objectValue(config.daily_mission);
    const quantity = Number(objectValue(config.placements).daily_mission_talisman_fragment_ad?.amount || 0);
    const completionCount = Number(mission.completion_count || 0);
    if (!claim || completionCount <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) return { granted: false, message: "Missing daily mission configuration" };
    let itemId = "";
    let inventory: any[] | undefined;
    if (Number(claim.claim_slot) >= completionCount) {
        nk.sqlExec(`INSERT INTO monetization_daily_fragment_rewards (user_id,reward_date,item_id,target_server_id,target_generation)
            SELECT $1,$2::DATE,id,$4,$5 FROM game_items WHERE category='talisman_fragment'
                AND attributes->>'quality'=$3 ORDER BY RANDOM() LIMIT 1
            ON CONFLICT (user_id,target_server_id,target_generation,reward_date) DO NOTHING`, [userId, String(claim.reward_date), String(mission.fragment_quality || ""),sid,gen]);
        const selected = nk.sqlQuery("SELECT item_id,granted_at FROM monetization_daily_fragment_rewards WHERE user_id=$1 AND reward_date=$2::DATE AND target_server_id=$3 AND target_generation=$4", [userId, String(claim.reward_date),sid,gen]);
        if (!selected.length) return { granted: false, message: "Daily fragment catalog is missing" };
        itemId = String(selected[0].item_id);
        if (!selected[0].granted_at) {
            const objects = nk.storageRead([{ collection: "player_inventory", key: "items", userId }]);
            if (!objects.length) return { granted: false, message: "Player inventory does not exist" };
            const value = objects[0].value || {};
            const markers: string[] = Array.isArray(value._monetization_reward_ids) ? value._monetization_reward_ids : [];
            const marker = `daily-fragment:${String(claim.reward_date)}`;
            inventory = Array.isArray(value.items) ? value.items : [];
            if (markers.indexOf(marker) < 0) {
                addStoreInventoryItem(nk, inventory, itemId, quantity);
                markers.push(marker);
                value.items = inventory;
                value._monetization_reward_ids = markers.slice(-200);
                nk.storageWrite([{ collection: "player_inventory", key: "items", userId, value, permissionRead: 1, permissionWrite: 0, version: objects[0].version }]);
            }
            nk.sqlExec("UPDATE monetization_daily_fragment_rewards SET granted_at=COALESCE(granted_at,NOW()) WHERE user_id=$1 AND reward_date=$2::DATE AND target_server_id=$3 AND target_generation=$4", [userId, String(claim.reward_date),sid,gen]);
        }
    }
    nk.sqlExec("UPDATE monetization_ad_rewards SET status='granted', granted_at=NOW() WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
    return { granted: true, reward_type: "daily_fragment", reward_amount: itemId ? quantity : 0, reward_id: itemId,
        daily_progress: Number(claim.claim_slot), daily_target: completionCount, inventory };
}

function ruinsAdWeekDate(weekStartMs: number): string {
    return new Date(weekStartMs + 7 * 3600000).toISOString().slice(0, 10);
}

function ruinsAdClaimsUsed(nk: nkruntime.Nakama, userId: string, weekStartMs: number): number {
    const rows = nk.sqlQuery(
        "SELECT COUNT(*) AS used FROM monetization_daily_reward_claims WHERE user_id=$1 AND placement_id='ruins_ticket_ad' AND reward_date=$2::date AND target_server_id='' AND target_generation=0",
        [userId, ruinsAdWeekDate(weekStartMs)]);
    return Math.max(0, Number(rows[0]?.used || 0));
}

function reserveRuinsAdClaim(nk: nkruntime.Nakama, userId: string, adSessionId: string, weekStartMs: number): boolean {
    const day = ruinsAdWeekDate(weekStartMs);
    const weeklyLimit = ruinsAdWeeklyLimit(readContentConfig(nk, "ruins"));
    for (let attempt = 0; attempt <= weeklyLimit; attempt++) {
        const own = nk.sqlQuery(
            "SELECT 1 FROM monetization_daily_reward_claims WHERE user_id=$1 AND placement_id='ruins_ticket_ad' AND ad_session_id=$2",
            [userId, adSessionId]);
        if (own.length) return true;
        const reserved = nk.sqlQuery(`INSERT INTO monetization_daily_reward_claims
            (user_id,placement_id,reward_date,claim_slot,ad_session_id,target_server_id,target_generation)
            SELECT $1,'ruins_ticket_ad',$2::date,slot,$3,'',0 FROM generate_series(1,$4::integer) AS slots(slot)
            WHERE NOT EXISTS (SELECT 1 FROM monetization_daily_reward_claims c
                WHERE c.user_id=$1 AND c.placement_id='ruins_ticket_ad' AND c.reward_date=$2::date
                AND c.target_server_id='' AND c.target_generation=0 AND c.claim_slot=slot)
            ORDER BY slot LIMIT 1 ON CONFLICT DO NOTHING RETURNING claim_slot`,
            [userId, day, adSessionId, weeklyLimit]);
        if (reserved.length) return true;
    }
    // The same session may have won the final slot during the last insert.
    return nk.sqlQuery("SELECT 1 FROM monetization_daily_reward_claims WHERE user_id=$1 AND placement_id='ruins_ticket_ad' AND ad_session_id=$2",
        [userId, adSessionId]).length > 0;
}

function grantRuinsAdTicket(nk: nkruntime.Nakama, userId: string, adSessionId: string, logger?: nkruntime.Logger): any {
    const rows = nk.sqlQuery(`SELECT delivery_source, EXTRACT(EPOCH FROM verified_at)*1000 AS verified_ms
        FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2`, [adSessionId, userId]);
    const verifiedMs = Number(rows[0]?.verified_ms || 0);
    if (!['ad', 'no_ads'].includes(String(rows[0]?.delivery_source || '')) || !Number.isFinite(verifiedMs) || verifiedMs <= 0)
        return {granted:false, error_code:"AD_NOT_VERIFIED", message:"Quảng cáo chưa được xác minh."};
    const weekStart = ruinsWeekStart(verifiedMs);
    const receipt = {collection:"player_item_requests", key:"ruins_ad:"+adSessionId, userId};
    const inventoryRef = {collection:"player_inventory", key:"items", userId};
    const result = {granted:true, reward_type:"ruins_ticket", reward_id:"ruins_sweep_ticket", reward_amount:1};
    const complete = () => {
        nk.sqlExec("UPDATE monetization_ad_rewards SET status='granted', granted_at=NOW() WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
        return result;
    };
    for (let attempt = 0; attempt < 3; attempt++) {
        const storage = nk.storageRead([receipt, inventoryRef]);
        if (storage.some(row => row.collection === receipt.collection)) return complete();
        const inventory = storage.find(row => row.collection === inventoryRef.collection);
        if (!inventory) return {granted:false, status:"verified", error_code:"INVENTORY_NOT_LOADED", message:"Chưa tải được túi đồ."};
        const items = cpArray(inventory.value.items);
        if (!serverGrantInventoryItem(nk, items, result.reward_id, 1))
            return {granted:false, status:"verified", error_code:"RUINS_TICKET_GRANT_FAILED", message:"Không thể cấp vé Di tích."};
        if (!reserveRuinsAdClaim(nk, userId, adSessionId, weekStart)) {
            nk.sqlExec("UPDATE monetization_ad_rewards SET status='rejected' WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
            return {granted:false, status:"rejected", error_code:"RUINS_AD_WEEKLY_LIMIT", message:"Đã hết lượt nhận vé quảng cáo trong tuần."};
        }
        try {
            nk.storageWrite([
                {...inventoryRef, value:Object.assign({}, inventory.value, {items}), version:inventory.version, permissionRead:1, permissionWrite:0},
                {...receipt, value:{response:result, week_start_ms:weekStart, asset_changes:[
                    {type:"item", id:result.reward_id, delta:1, balance_after:talismanItemQuantity(items,result.reward_id)}
                ]}, version:"*", permissionRead:0, permissionWrite:0},
            ]);
        } catch (_) { continue; }
        logger?.info(JSON.stringify({event:"ruins.ad_reward.committed", ad_session_id:adSessionId, week_start_ms:weekStart, quantity:1}));
        return complete();
    }
    return {granted:false, status:"verified", message:"Vé đang được đồng bộ. Hãy thử lại."};
}

function grantPreparedReward(nk: nkruntime.Nakama, userId: string, adSessionId: string, transactionId: string, logger?: nkruntime.Logger): any {
    const callbackContext=(nk as any).__economyCallbackContext;
    if(callbackContext&&typeof economyStorageRuntime==='function'){
        const admitted=economyScopeAdmission(callbackContext,nk);
        nk=economyStorageRuntime(nk,admitted?admitted.context:callbackContext,'admob_ssv_confirm');
    }
    const scope=(nk as any).__characterContext;
    if(scope) {
        const rows=nk.sqlQuery('SELECT target_server_id,target_generation FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2',[adSessionId,userId]);
        if(!rows.length||rows[0].target_server_id!==scope.serverId||Number(rows[0].target_generation)!==scope.generation)return {granted:false,message:'Ad session target does not match character'};
    }
    const rows = nk.sqlQuery(
        `UPDATE monetization_ad_rewards SET
            status = 'verified', admob_transaction_id = NULLIF($3, ''), verified_at = NOW()
         WHERE ad_session_id = $1 AND user_id = $2
           AND status = 'prepared' AND expires_at > NOW()
         RETURNING placement_id, reward_type, reward_amount`,
        [adSessionId, userId, transactionId]
    );
    if (rows.length === 0) {
        const existing = nk.sqlQuery(
            "SELECT status, placement_id, reward_type, reward_amount FROM monetization_ad_rewards WHERE ad_session_id = $1 AND user_id = $2",
            [adSessionId, userId]
        );
        if (existing.length === 0) return { granted: false };
        if (existing[0].status === "granted") {
            if (String(existing[0].reward_type) === "stage_reward_x2") return grantStageRewardMultiplier(nk, userId, adSessionId, Number(existing[0].reward_amount), 0);
            return {
                granted: true,
                reward_type: String(existing[0].reward_type),
                reward_amount: Number(existing[0].reward_amount),
            };
        }
        // A previous attempt may have verified the callback but failed between
        // storageWrite and the final SQL update. Resume it idempotently.
        if (existing[0].status !== "verified") return { granted: false };
        rows.push(existing[0]);
    }

    const reward = rows[0];
    const placementId = String(reward.placement_id || "");
    const rewardDefinition = objectValue(rewardedAdsConfig(nk).placements)[canonicalRewardPlacement(placementId)];
    if (!rewardDefinition) return { granted: false, message: "Unknown rewarded placement" };
    if (rewardDefinition.enabled === false || rewardDefinition.daily_limit === 0 || rewardDefinition.run_limit === 0) return {granted: false, message: "Rewarded placement disabled"};
    if (placementId === "ruins_ticket_ad" && String(reward.reward_type) === "ruins_ticket")
        return grantRuinsAdTicket(nk, userId, adSessionId, logger);
    const limit = Number(rewardDefinition.daily_limit || 0);
    if (String(reward.reward_type) === "stage_reward_x2") {
        const granted = grantStageRewardMultiplier(nk, userId, adSessionId, Number(reward.reward_amount), limit);
        if (granted.granted) nk.sqlExec("UPDATE monetization_ad_rewards SET status='granted', granted_at=NOW() WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
        return granted;
    }
    const dailyClaim = limit > 0 ? reserveDailyRewardClaim(nk, userId, placementId, adSessionId, limit) : null;
    if (limit > 0 && !dailyClaim) {
        nk.sqlExec("UPDATE monetization_ad_rewards SET status='rejected' WHERE ad_session_id=$1 AND status='verified'", [adSessionId]);
        return { granted: false, message: "Daily reward quota reached" };
    }
    if (String(reward.reward_type) === "daily_fragment") return grantDailyMissionFragment(nk, userId, adSessionId, dailyClaim);
    if (String(reward.reward_type) === "card_reroll" || String(reward.reward_type) === "combat_revive") {
        nk.sqlExec(
            "UPDATE monetization_ad_rewards SET status = 'granted', granted_at = NOW() WHERE ad_session_id = $1 AND status = 'verified'",
            [adSessionId]
        );
        return { granted: true, reward_type: String(reward.reward_type), reward_amount: 1 };
    }
    if (String(reward.reward_type) === "item") {
        const itemId = String(rewardDefinition.item_id || "");
        if (!itemId) return { granted: false, message: "Reward item is missing" };
        const inventoryObjects = nk.storageRead([{ collection: "player_inventory", key: "items", userId }]);
        if (inventoryObjects.length === 0) return { granted: false, message: "Player inventory does not exist" };
        const inventoryValue = inventoryObjects[0].value || {};
        const grantIds: string[] = Array.isArray(inventoryValue._monetization_reward_ids)
            ? inventoryValue._monetization_reward_ids.map((value: any) => String(value)) : [];
        const inventory: any[] = Array.isArray(inventoryValue.items) ? inventoryValue.items : [];
        if (grantIds.indexOf(adSessionId) < 0) {
            addStoreInventoryItem(nk, inventory, itemId, Number(reward.reward_amount || 0));
            inventoryValue.items = inventory;
            grantIds.push(adSessionId);
            inventoryValue._monetization_reward_ids = grantIds.slice(-200);
            nk.storageWrite([{
                collection: "player_inventory", key: "items", userId, value: inventoryValue,
                permissionRead: 1, permissionWrite: 0, version: inventoryObjects[0].version,
            }]);
        }
        nk.sqlExec(
            "UPDATE monetization_ad_rewards SET status = 'granted', granted_at = NOW() WHERE ad_session_id = $1 AND status = 'verified'",
            [adSessionId]
        );
        return { granted: true, reward_type: "item", reward_id: itemId,
            reward_amount: Number(reward.reward_amount || 0), inventory };
    }
    const profiles = nk.storageRead([{ collection: "player_profiles", key: "main", userId }]);
    if (profiles.length === 0) return { granted: false };
    const profile = profiles[0].value || {};
    const rewardIds: string[] = Array.isArray(profile._monetization_reward_ids)
        ? profile._monetization_reward_ids.map((value: any) => String(value))
        : [];
    if (rewardIds.indexOf(adSessionId) < 0) {
        if (String(reward.reward_type) === "stamina") {
            const configuredAmount = Math.max(0, Math.floor(Number(getRemoteConfigValue(nk, "system", "stamina_ad_reward"))));
            profile.stamina = staminaClamp(nk, Number(profile.stamina || 0) + configuredAmount);
        } else {
            const resources = profile.resources || {};
            resources[String(reward.reward_type)] = Math.max(0, Number(resources[String(reward.reward_type)] || 0)) + Number(reward.reward_amount || 0);
            profile.resources = resources;
        }
        rewardIds.push(adSessionId);
        profile._monetization_reward_ids = rewardIds.slice(-100);
        nk.storageWrite([{
            collection: "player_profiles", key: "main", userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: profiles[0].version,
        }]);
    }
    nk.sqlExec(
        "UPDATE monetization_ad_rewards SET status = 'granted', granted_at = NOW() WHERE ad_session_id = $1 AND status = 'verified'",
        [adSessionId]
    );
    return {
        granted: true,
        reward_type: String(reward.reward_type),
        reward_amount: Number(reward.reward_amount),
        stamina: Number(profile.stamina || 0),
        resources: profile.resources || {},
    };
}

const confirmRewardedAd: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const adSessionId = String(req.ad_session_id || "");
    if (!adSessionId) return monetizationError(400, "ad_session_id is required");
    const mode = monetizationMode(ctx);
    const delivery = nk.sqlQuery("SELECT delivery_source, placement_id FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2", [adSessionId, ctx.userId]);
    const noAdsDelivery = delivery.length && String(delivery[0].delivery_source) === "no_ads";
    if (noAdsDelivery || mode === "mock" || mode === "sandbox") {
        const reward = grantPreparedReward(nk, ctx.userId, adSessionId, noAdsDelivery ? "" : `${mode}:${adSessionId}`, logger);
        if (reward.granted && typeof recordTelemetryEvent === "function") {
            recordTelemetryEvent(nk, logger, {
                eventName: "ad_complete",
                userId: ctx.userId,
                eventKey: "ad_complete:" + adSessionId,
                props: { placement: String(delivery.length ? delivery[0].placement_id : reward.placement_id || ""), ad_type: "rewarded", reward_amount: Number(reward.reward_amount || 0) },
            });
        }
        return JSON.stringify({ status: reward.granted ? "success" : "error", data: reward, code: reward.granted ? undefined : 409 });
    }
    const rows = nk.sqlQuery(
        `SELECT status, placement_id, reward_type, reward_amount, EXTRACT(EPOCH FROM created_at)::BIGINT AS created_at
         FROM monetization_ad_rewards WHERE ad_session_id = $1 AND user_id = $2`,
        [adSessionId, ctx.userId]
    );
    if (rows.length === 0) return monetizationError(404, "Reward session not found");
    if (["stage_reward_x2", "ruins_ticket"].includes(String(rows[0].reward_type)) && ["verified", "granted"].includes(String(rows[0].status))) {
        const reward = grantPreparedReward(nk, ctx.userId, adSessionId, "", logger);
        if (reward.granted && typeof recordTelemetryEvent === "function") {
            recordTelemetryEvent(nk, logger, {
                eventName: "ad_complete",
                userId: ctx.userId,
                eventKey: "ad_complete:" + adSessionId,
                props: { placement: String(rows[0].placement_id || ""), ad_type: "rewarded", reward_amount: Number(reward.reward_amount || rows[0].reward_amount || 0) },
            });
        }
        return JSON.stringify({status: reward.granted ? "success" : "error", data: reward, code: reward.granted ? undefined : 409});
    }
    if (String(rows[0].status) === "granted" && typeof recordTelemetryEvent === "function") {
        recordTelemetryEvent(nk, logger, {
            eventName: "ad_complete",
            userId: ctx.userId,
            eventKey: "ad_complete:" + adSessionId,
            props: { placement: String(rows[0].placement_id || ""), ad_type: "rewarded", reward_amount: Number(rows[0].reward_amount || 0) },
        });
    }
    return JSON.stringify({ status: "success", data: rows[0] });
};

const consumeAdGameplayReward: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return monetizationError(401, "Authentication required");
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const adSessionId = String(req.ad_session_id || "");
    const runId = String(req.run_id || "");
    const rewardType = String(req.reward_type || "");
    if (!adSessionId || !runId || (rewardType !== "card_reroll" && rewardType !== "combat_revive")) {
        return monetizationError(400, "Invalid gameplay reward request");
    }
    const rows = nk.sqlQuery(
        `SELECT placement_id, reward_type, status, consumed_at, context
         FROM monetization_ad_rewards WHERE ad_session_id = $1 AND user_id = $2`,
        [adSessionId, ctx.userId]
    );
    if (rows.length === 0) return monetizationError(404, "Reward session not found");
    const ledger = rows[0];
    const storedContext = objectValue(parseJsonb(ledger.context));
    if (rewardType === "combat_revive") {
        if (String(ledger.placement_id) !== "combat_revive_ad" || String(ledger.reward_type) !== "combat_revive"
            || String(ledger.status) !== "granted" || ledger.consumed_at
            || String(storedContext.run_id || "") !== runId) {
            return monetizationError(409, "Combat revive credit is invalid or already used");
        }
        const activeRun = readActiveRun(nk, ctx.userId, runId);
        if (!activeRun) return monetizationError(409, "Run is not active");
        if (Math.max(0, Math.floor(Number(activeRun.run.item_revives || 0))) >= rewardedRunLimit(nk, "combat_revive_ad")) {
            return monetizationError(409, "Revive already used for this run");
        }
        const definitions = nk.sqlQuery("SELECT attributes FROM game_items WHERE id='revive_talisman'", []);
        const effect = definitions.length ? objectValue(objectValue(parseJsonb(definitions[0].attributes)).effect) : {};
        if (String(effect.kind || "") !== "revive" || !Number.isFinite(Number(effect.value)) || Number(effect.value) <= 0) {
            return monetizationError(409, "Revive effect configuration is unavailable");
        }
        activeRun.run.item_revives = Math.max(0, Math.floor(Number(activeRun.run.item_revives || 0))) + 1;
        nk.storageWrite([{
            collection: "player_stage_runs", key: "active", userId: ctx.userId, value: activeRun.run,
            permissionRead: 1, permissionWrite: 0, version: activeRun.object.version,
        }]);
        const consumed = nk.sqlQuery(
            `UPDATE monetization_ad_rewards SET consumed_at = NOW()
             WHERE ad_session_id = $1 AND user_id = $2 AND status = 'granted' AND consumed_at IS NULL
             RETURNING ad_session_id`,
            [adSessionId, ctx.userId]
        );
        if (consumed.length === 0) return monetizationError(409, "Combat revive credit is already used");
        return JSON.stringify({ status: "success", data: {
            consumed: true, run_id: runId, reward_type: "combat_revive", effect,
        }});
    }
    const offerSeq = Math.floor(Number(req.offer_seq || 0));
    if (String(ledger.placement_id) !== "card_reroll_ad" || String(ledger.reward_type) !== "card_reroll"
        || String(ledger.status) !== "granted" || ledger.consumed_at
        || String(storedContext.run_id || "") !== runId
        || Number(storedContext.offer_seq || 0) !== offerSeq) {
        return monetizationError(409, "Card reroll credit is invalid or already used");
    }
    const activeRun = readActiveRun(nk, ctx.userId, runId);
    if (!activeRun) return monetizationError(409, "Run is not active");
    const used = Math.max(0, Math.floor(Number(activeRun.run.ad_card_rerolls_used || 0)));
    const maxRerolls = rewardedRunLimit(nk, "card_reroll_ad");
    if (used >= maxRerolls) return monetizationError(409, "Card reroll quota reached");
    activeRun.run.ad_card_rerolls_used = used + 1;
    nk.storageWrite([{
        collection: "player_stage_runs", key: "active", userId: ctx.userId, value: activeRun.run,
        permissionRead: 1, permissionWrite: 0, version: activeRun.object.version,
    }]);
    const consumed = nk.sqlQuery(
        `UPDATE monetization_ad_rewards SET consumed_at = NOW()
         WHERE ad_session_id = $1 AND user_id = $2 AND status = 'granted' AND consumed_at IS NULL
         RETURNING ad_session_id`,
        [adSessionId, ctx.userId]
    );
    if (consumed.length === 0) return monetizationError(409, "Card reroll credit is already used");
    return JSON.stringify({ status: "success", data: {
        consumed: true, run_id: runId, offer_seq: offerSeq,
        rerolls_used: used + 1, rerolls_remaining: maxRerolls - used - 1,
    }});
};

const admobSsvConfirm: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const expectedSecret = String(ctx.env.MONETIZATION_VERIFIER_SECRET || "");
    if (!expectedSecret || String(req.verifier_secret || "") !== expectedSecret) return monetizationError(403, "Verifier authorization failed");
    const adSessionId = String(req.ad_session_id || "");
    const userId = String(req.user_id || "");
    const transactionId = String(req.transaction_id || "");
    const adUnit = String(req.ad_unit || "");
    const expectedAdUnit = environmentValue(ctx, "ADMOB_REWARDED_UNIT_ID");
    const expectedAdUnitNumericId = expectedAdUnit.indexOf("/") >= 0
        ? expectedAdUnit.substring(expectedAdUnit.lastIndexOf("/") + 1)
        : expectedAdUnit;
    if (!adSessionId || !userId || !transactionId || !adUnit) return monetizationError(400, "Missing SSV fields");
    if (!expectedAdUnit || (adUnit !== expectedAdUnit && adUnit !== expectedAdUnitNumericId)) {
        return monetizationError(403, "Unexpected AdMob ad unit");
    }
    let reward:any;
    if(ctx.env.MULTI_SERVER_ENABLED==='true') {
        const sessions=nk.sqlQuery('SELECT target_server_id,target_generation,status,expires_at<=NOW() AS expired FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2',[adSessionId,userId]);
        if(!sessions.length)return monetizationError(404,'Ad session not found');
        if(sessions[0].status==='granted')return JSON.stringify({status:'success',data:{granted:true,idempotent:true}});
        if(sessions[0].status==='rejected')return JSON.stringify({status:'success',data:{granted:false,rejected:true}});
        const scope:GameServerContext={accountId:userId,serverId:String(sessions[0].target_server_id),generation:Number(sessions[0].target_generation)};
        const server=validatedServer(nk,{server_id:scope.serverId,generation:scope.generation});
        if(server.error||sessions[0].status==='expired'||(sessions[0].status==='prepared'&&sessions[0].expired)) {
            nk.sqlExec(`INSERT INTO server_financial_inbox(event_id,event_type,user_id,target_server_id,target_generation,payload,reason)
              VALUES($1,'admob_ssv',$2,$3,$4,$5::JSONB,$6) ON CONFLICT DO NOTHING`,['admob:'+transactionId,userId,scope.serverId,scope.generation,
                JSON.stringify({ad_session_id:adSessionId,user_id:userId,transaction_id:transactionId,ad_unit:adUnit}),server.error?JSON.parse(server.error).reason:'DELIVERY_EXPIRED']);
            return JSON.stringify({status:'success',data:{queued:true,granted:false,reconciliation_required:true}});
        }
        try{reward=withServerRequest(nk,scope,()=>grantPreparedReward(characterRuntime(nk,scope),userId,adSessionId,transactionId,logger));}
        catch(_e){return monetizationError(503,'Server fenced; retry callback');}
    } else reward=grantPreparedReward(nk,userId,adSessionId,transactionId,logger);
    return JSON.stringify({ status: reward.granted ? "success" : "error", data: reward });
};

const googlePlayRtdnConfirm: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return monetizationError(400, "Invalid JSON"); }
    const expectedSecret = String(ctx.env.MONETIZATION_VERIFIER_SECRET || "");
    if (!expectedSecret || String(req.verifier_secret || "") !== expectedSecret) return monetizationError(403, "Verifier authorization failed");
    const tokenHash = String(req.purchase_token_hash || "");
    if (!tokenHash) return monetizationError(400, "purchase_token_hash is required");
    const revoked=nk.sqlQuery('SELECT void_store_purchase($1) AS purchase',[tokenHash]);
    const row=revoked.length?parseJsonb(revoked[0].purchase):null;
    if (typeof refundProcessOrderRevocation === 'function') {
        try {
            refundProcessOrderRevocation(nk, {
                eventKey: 'rtdn_confirm:' + tokenHash,
                source: 'rtdn_void',
                tokenHash,
            });
        } catch (_rfErr) { /* Existing void tombstone remains durable */ }
    }
    if(!row)return JSON.stringify({status:'success',data:{changed:false,recorded:true}});
    if(ctx.env.MULTI_SERVER_ENABLED==='true') {
        const scoped=row.target_server_id
            ? characterRuntime(nk,{accountId:String(row.user_id),serverId:String(row.target_server_id),generation:Number(row.target_generation||0)})
            : nk;
        const entitlement=readEntitlementRow(scoped,String(row.user_id));
        mirrorEntitlementStorage(scoped,String(row.user_id),{no_ads_expires_at:Number(entitlement.no_ads_expires_at||0),source:entitlement.source,last_product_id:entitlement.last_product_id,updated_at:Number(entitlement.server_time||0)});
        return JSON.stringify({status:'success',data:{changed:true}});
    }
    const response = buildMonetizationResponse(nk, String(row.user_id), "production");
    mirrorEntitlementStorage(nk, String(row.user_id), {
        no_ads_expires_at: response.no_ads.expires_at,
        source: response.no_ads.source,
        last_product_id: response.no_ads.last_product_id,
        updated_at: response.server_time,
    });
    return JSON.stringify({ status: "success", data: { changed: true, monetization: response } });
};
