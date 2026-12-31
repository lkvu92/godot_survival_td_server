// C135: weekly reward standings are independent of mutable lifetime boards.
const WEEKLY_BOARDS = typeof LBR_BOARD_IDS !== "undefined"
    ? LBR_BOARD_IDS
    : ["cultivation_realm", "campaign_stage", "enlightenment", "combat_power", "best_wave", "most_kills", "total_wins"];

function validWeeklyLeaderboardConfig(cfg: any): boolean {
    if (!cfg || (cfg.schema_version !== 1 && cfg.schema_version !== 2) || typeof cfg.enabled !== "boolean"
        || !Number.isSafeInteger(cfg.claim_days) || cfg.claim_days < 1 || cfg.claim_days > 90
        || !cfg.boards || typeof cfg.boards !== "object" || Array.isArray(cfg.boards)) return false;
    const boardKeys = Object.keys(cfg.boards);
    if (!boardKeys.length || boardKeys.some((id) => WEEKLY_BOARDS.indexOf(id) < 0)) return false;
    for (const id of boardKeys) {
        const board = cfg.boards[id];
        if (!board || typeof board.enabled !== "boolean") return false;
        if (board.claim_days !== undefined && (!Number.isSafeInteger(board.claim_days) || board.claim_days < 1 || board.claim_days > 90)) return false;
        if (typeof lbrNormalizeAndValidateTiers === "function") {
            const checked = lbrNormalizeAndValidateTiers(board.tiers);
            if (!checked.tiers) return false;
        } else {
            if (!Array.isArray(board.tiers) || !board.tiers.length || board.tiers.length > 50) return false;
            const sorted = board.tiers.slice().sort((a: any, b: any) => (Number(a.from) - Number(b.from)) || (Number(a.to) - Number(b.to)));
            for (let i = 0; i < sorted.length; i++) {
                const tier = sorted[i];
                if (!tier || !Number.isSafeInteger(tier.from) || !Number.isSafeInteger(tier.to)
                    || tier.from < 1 || tier.to < tier.from || tier.to > 100000
                    || (i > 0 && tier.from <= sorted[i - 1].to)
                    || !Array.isArray(tier.rewards) || !tier.rewards.length || tier.rewards.length > 12) return false;
                for (const reward of tier.rewards) {
                    if (!reward || !Number.isSafeInteger(reward.amount) || reward.amount <= 0 || reward.amount > 10000000) return false;
                    if (reward.type === "resource") {
                        if (["gold", "gems"].indexOf(reward.id) < 0) return false;
                    } else if (reward.type === "item") {
                        if (typeof reward.id !== "string" || !/^[a-z0-9_]{1,100}$/.test(reward.id) || reward.amount > 1000) return false;
                    } else if (reward.type === "random_item") {
                        if (!Array.isArray(reward.pool) || !reward.pool.length || reward.pool.length > 128 || reward.amount > 1000
                            || reward.pool.some((item: any) => typeof item !== "string" || !/^[a-z0-9_]{1,100}$/.test(item))) return false;
                    } else return false;
                }
            }
        }
    }
    return true;
}

function weeklyConfigItemsExist(nk: nkruntime.Nakama, config: any): boolean {
    const ids: string[] = [];
    for (const id of Object.keys(config && config.boards ? config.boards : {})) {
        const board = config.boards[id];
        if (!board || !Array.isArray(board.tiers)) continue;
        for (const tier of board.tiers) for (const reward of tier.rewards) {
            for (const item of reward.type === "item" ? [reward.id] : reward.type === "random_item" ? reward.pool : []) {
                if (ids.indexOf(item) < 0) ids.push(item);
            }
        }
    }
    if (!ids.length) return true;
    const found = nk.sqlQuery("SELECT id FROM game_items WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))", [JSON.stringify(ids)]);
    return found.length === ids.length;
}

function createWeeklyLeaderboardTables(nk: nkruntime.Nakama): void {
    nk.sqlExec(`
CREATE TABLE IF NOT EXISTS weekly_leaderboard_periods (
    period_id BIGINT PRIMARY KEY, starts_at TIMESTAMPTZ NOT NULL, closes_at TIMESTAMPTZ NOT NULL,
    config_version BIGINT NOT NULL, config JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'open', finalized_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS weekly_leaderboard_scores (
    period_id BIGINT NOT NULL REFERENCES weekly_leaderboard_periods(period_id), board_id TEXT NOT NULL,
    user_id UUID NOT NULL, score BIGINT NOT NULL CHECK(score >= 0), achieved_at TIMESTAMPTZ NOT NULL,
    display_name TEXT NOT NULL, baseline_score BIGINT, PRIMARY KEY(period_id,board_id,user_id)
);
ALTER TABLE weekly_leaderboard_scores ADD COLUMN IF NOT EXISTS baseline_score BIGINT;
CREATE INDEX IF NOT EXISTS weekly_leaderboard_rank_idx ON weekly_leaderboard_scores(period_id,board_id,score DESC,achieved_at,user_id);
CREATE TABLE IF NOT EXISTS weekly_leaderboard_awards (
    period_id BIGINT NOT NULL REFERENCES weekly_leaderboard_periods(period_id), board_id TEXT NOT NULL,
    user_id UUID NOT NULL, rank INT NOT NULL, score BIGINT NOT NULL, rewards JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL, PRIMARY KEY(period_id,board_id,user_id)
);
CREATE INDEX IF NOT EXISTS weekly_leaderboard_awards_user_idx ON weekly_leaderboard_awards(user_id,board_id,period_id DESC);
CREATE OR REPLACE FUNCTION weekly_leaderboard_tick(cfg JSONB, release_version BIGINT) RETURNS BIGINT
LANGUAGE plpgsql AS $weekly$
DECLARE p RECORD; ts TIMESTAMPTZ; start_at TIMESTAMPTZ; active_id BIGINT;
BEGIN
    -- Shared by recording and finalization. Commands after this lock get fresh
    -- snapshots: a score committed before the cutoff cannot disappear in a race.
    PERFORM pg_advisory_xact_lock(135,1);
    ts := clock_timestamp();
    FOR p IN SELECT * FROM weekly_leaderboard_periods WHERE status='open' AND closes_at<=ts ORDER BY period_id LOOP
        INSERT INTO weekly_leaderboard_awards(period_id,board_id,user_id,rank,score,rewards,expires_at)
        SELECT p.period_id, ranked.board_id, ranked.user_id, ranked.position, ranked.score,
            (SELECT jsonb_agg(CASE WHEN reward->>'type'='random_item' THEN
                jsonb_build_object('type','item','id',(reward->'pool')->>(get_byte(decode(md5(p.period_id::TEXT||ranked.board_id||ranked.user_id::TEXT||ordinality::TEXT),'hex'),0) % jsonb_array_length(reward->'pool')),
                    'amount',reward->'amount') ELSE reward END ORDER BY ordinality)
             FROM jsonb_array_elements(tier->'rewards') WITH ORDINALITY r(reward,ordinality)),
            p.closes_at + make_interval(days => COALESCE((p.config->'boards'->ranked.board_id->>'claim_days')::INT, (p.config->>'claim_days')::INT, 30))
        FROM (
            SELECT s.*, ROW_NUMBER() OVER(PARTITION BY board_id ORDER BY score DESC,achieved_at,user_id) AS position
            FROM weekly_leaderboard_scores s JOIN users u ON u.id=s.user_id
            WHERE s.period_id=p.period_id AND (s.board_id<>'enlightenment' OR s.score>0)
                AND COALESCE(u.disable_time,to_timestamp(0))<=to_timestamp(0)
                AND NOT EXISTS(SELECT 1 FROM account_link_state a WHERE a.user_id=s.user_id AND a.status IN('archived','deleting'))
        ) ranked
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.config->'boards'->ranked.board_id->'tiers', '[]'::JSONB)) tier
        WHERE ranked.position BETWEEN (tier->>'from')::INT AND (tier->>'to')::INT
            AND COALESCE((p.config->'boards'->ranked.board_id->>'enabled')::BOOL, FALSE)
        ON CONFLICT DO NOTHING;
        UPDATE weekly_leaderboard_periods SET status='finalized',finalized_at=ts WHERE period_id=p.period_id;
    END LOOP;
    IF cfg IS NULL THEN RETURN NULL; END IF;
    start_at := date_trunc('week',ts AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    active_id := EXTRACT(EPOCH FROM start_at)::BIGINT;
    -- Settings edits apply next week; an existing period keeps its rules.
    IF EXISTS(SELECT 1 FROM weekly_leaderboard_periods WHERE period_id=active_id AND status='open') THEN RETURN active_id; END IF;
    IF NOT COALESCE((cfg->>'enabled')::BOOL,FALSE) THEN RETURN NULL; END IF;
    INSERT INTO weekly_leaderboard_periods(period_id,starts_at,closes_at,config_version,config)
        VALUES(active_id,start_at,start_at+INTERVAL '7 days',release_version,cfg) ON CONFLICT DO NOTHING;
    RETURN active_id;
END $weekly$;
CREATE OR REPLACE FUNCTION weekly_leaderboard_record(uid UUID, points JSONB, player_name TEXT, cfg JSONB, release_version BIGINT) RETURNS BIGINT
LANGUAGE plpgsql AS $weekly$
DECLARE active_id BIGINT; entry RECORD; frozen JSONB; ts TIMESTAMPTZ; total BIGINT; prior BIGINT;
BEGIN
    active_id := weekly_leaderboard_tick(cfg,release_version);
    IF active_id IS NULL THEN RETURN NULL; END IF;
    SELECT config INTO frozen FROM weekly_leaderboard_periods WHERE period_id=active_id AND status='open';
    IF frozen IS NULL THEN RETURN NULL; END IF;
    ts := clock_timestamp();
    FOR entry IN SELECT key,value FROM jsonb_each(points) LOOP
        IF NOT COALESCE((frozen->'boards'->entry.key->>'enabled')::BOOL,FALSE) THEN CONTINUE; END IF;
        IF entry.key='enlightenment' THEN
            total:=(entry.value->>'total')::BIGINT;prior:=(entry.value->>'previous')::BIGINT;
            IF total<0 OR prior<0 THEN CONTINUE; END IF;
            INSERT INTO weekly_leaderboard_scores(period_id,board_id,user_id,score,achieved_at,display_name,baseline_score)
            VALUES(active_id,entry.key,uid,GREATEST(0,total-prior),ts,player_name,prior)
            ON CONFLICT(period_id,board_id,user_id) DO UPDATE SET
                score=GREATEST(0,total-COALESCE(weekly_leaderboard_scores.baseline_score,prior)),
                achieved_at=CASE WHEN weekly_leaderboard_scores.score=GREATEST(0,total-COALESCE(weekly_leaderboard_scores.baseline_score,prior))
                    THEN weekly_leaderboard_scores.achieved_at ELSE EXCLUDED.achieved_at END,
                display_name=EXCLUDED.display_name,
                baseline_score=COALESCE(weekly_leaderboard_scores.baseline_score,prior);
        ELSIF (entry.value #>> '{}')::BIGINT>=0 THEN
            INSERT INTO weekly_leaderboard_scores(period_id,board_id,user_id,score,achieved_at,display_name)
            VALUES(active_id,entry.key,uid,(entry.value #>> '{}')::BIGINT,ts,player_name)
            ON CONFLICT(period_id,board_id,user_id) DO UPDATE SET score=EXCLUDED.score,
                achieved_at=CASE WHEN weekly_leaderboard_scores.score=EXCLUDED.score THEN weekly_leaderboard_scores.achieved_at ELSE EXCLUDED.achieved_at END,
                display_name=EXCLUDED.display_name;
        END IF;
    END LOOP;
    RETURN active_id;
END $weekly$;`, []);
}

function weeklyPublishedConfig(nk: nkruntime.Nakama, serverId?: string): any {
    if (typeof resolveLeaderboardRewardsConfig === "function") {
        return resolveLeaderboardRewardsConfig(nk, serverId);
    }
    const release = getActiveRemoteConfig(nk);
    const cfg = release.config && release.config.system && release.config.system.leaderboard_rewards;
    return { config: validWeeklyLeaderboardConfig(cfg) ? cfg : null, version: release.version };
}

function recordWeeklyLeaderboardScores(nk: nkruntime.Nakama, userId: string, name: string, scores: any): void {
    const keys = scores && typeof scores === "object" && !Array.isArray(scores) ? Object.keys(scores) : [];
    if (!keys.length) throw new Error("Invalid weekly score");
    for (const board of keys) {
        const value = scores[board];
        const valid = board === "enlightenment"
            ? value && Number.isSafeInteger(value.total) && value.total >= 0 && Number.isSafeInteger(value.previous) && value.previous >= 0
            : Number.isSafeInteger(value) && value >= 0;
        if (WEEKLY_BOARDS.indexOf(board) < 0 || !valid) {
            throw new Error("Invalid weekly score");
        }
    }
    if((nk as any).__characterContext){recordServerWeekly(nk,(nk as any).__characterContext,userId,name,scores);return;}
    const settings = weeklyPublishedConfig(nk);
    nk.sqlQuery("SELECT weekly_leaderboard_record($1::UUID,$2::JSONB,$3,$4::JSONB,$5::BIGINT) AS period_id",
        [userId, JSON.stringify(scores), name, settings.config ? JSON.stringify(settings.config) : null, settings.version]);
}

function tickWeeklyLeaderboards(nk: nkruntime.Nakama): any {
    const settings = weeklyPublishedConfig(nk);
    return nk.sqlQuery("SELECT weekly_leaderboard_tick($1::JSONB,$2::BIGINT) AS period_id, EXTRACT(EPOCH FROM clock_timestamp())*1000 AS server_time_ms",
        [settings.config ? JSON.stringify(settings.config) : null, settings.version])[0];
}

function weeklyClaimKey(period: any, board: string): string { return String(period) + "_" + board; }

const readWeeklyLeaderboardRewards: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({success:false,code:401,message:"Authentication required"});
    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({success:false,code:400,message:"Invalid JSON"}); }
    const board = String(req.board_id || "");
    if (WEEKLY_BOARDS.indexOf(board) < 0) return JSON.stringify({success:false,code:400,message:"Unknown category"});
    const tick = tickWeeklyLeaderboards(nk);
    const periods = tick.period_id ? nk.sqlQuery("SELECT period_id,EXTRACT(EPOCH FROM starts_at)*1000 AS starts_at_ms,EXTRACT(EPOCH FROM closes_at)*1000 AS closes_at_ms,config_version,config FROM weekly_leaderboard_periods WHERE period_id=$1", [tick.period_id]) : [];
    const period = periods[0];
    if (period) period.config = parseJsonb(period.config);
    const boardConfig = period && period.config.boards[board];
    const ranks = period ? nk.sqlQuery(`SELECT * FROM (
        SELECT s.user_id::TEXT,s.display_name,s.score,ROW_NUMBER() OVER(ORDER BY s.score DESC,s.achieved_at,s.user_id) AS rank
        FROM weekly_leaderboard_scores s JOIN users u ON u.id=s.user_id
        WHERE s.period_id=$1 AND s.board_id=$2 AND (s.board_id<>'enlightenment' OR s.score>0)
            AND COALESCE(u.disable_time,to_timestamp(0))<=to_timestamp(0)
            AND NOT EXISTS(SELECT 1 FROM account_link_state a WHERE a.user_id=s.user_id AND a.status IN('archived','deleting'))
        ) ranked WHERE rank<=50 OR user_id=$3 ORDER BY rank`, [period.period_id,board,ctx.userId]) : [];
    const awards = nk.sqlQuery(`SELECT period_id,board_id,rank,score,rewards,EXTRACT(EPOCH FROM expires_at)*1000 AS expires_at_ms,
        expires_at<=clock_timestamp() AS expired FROM weekly_leaderboard_awards WHERE user_id=$1::UUID AND board_id=$2 ORDER BY period_id DESC LIMIT 14`, [ctx.userId,board]);
    const markers = awards.length ? nk.storageRead(awards.map((a:any)=>({collection:"weekly_leaderboard_claims",key:weeklyClaimKey(a.period_id,board),userId:ctx.userId}))) : [];
    for (const award of awards) {
        award.rewards = parseJsonb(award.rewards);
        award.claimed = markers.some((o:any)=>o.key===weeklyClaimKey(award.period_id,board));
    }
    return JSON.stringify({success:true,server_time_ms:Number(tick.server_time_ms),enabled:!!(boardConfig && boardConfig.enabled),
        period:period ? {period_id:period.period_id,starts_at_ms:Number(period.starts_at_ms),closes_at_ms:Number(period.closes_at_ms),config_version:period.config_version} : null,
        claim_days:period ? (boardConfig && boardConfig.claim_days ? Number(boardConfig.claim_days) : period.config.claim_days) : null,tiers:boardConfig ? boardConfig.tiers : [],records:ranks.filter((r:any)=>Number(r.rank)<=50),my_record:ranks.find((r:any)=>r.user_id===ctx.userId)||null,awards});
};

const getWeeklyLeaderboardRewards: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    try { return (nk as any).__characterContext ? readServerWeekly(ctx,logger,nk,payload) : readWeeklyLeaderboardRewards(ctx,logger,nk,payload); }
    catch (error) {
        return JSON.stringify({success:false,code:503,message:"Chưa tải được thưởng tuần. Vui lòng thử lại."});
    }
};

const claimWeeklyLeaderboardRewardInternal: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if(ctx.env&&ctx.env.LOG_ECONOMY_ENABLED==='true')return economyClaimWeeklyMail(ctx,nk,payload);
    const fail = (code:number,message:string)=>JSON.stringify({success:false,code,message});
    if (!ctx.userId) return fail(401,"Authentication required");
    let req:any;
    try {req=JSON.parse(payload||"{}");} catch (_) {return fail(400,"Invalid JSON");}
    const board=String(req.board_id||""),period=String(req.period_id||"");
    if (WEEKLY_BOARDS.indexOf(board)<0 || !/^[0-9]{1,12}$/.test(period)) return fail(400,"Invalid weekly reward");
    const awards=nk.sqlQuery(`SELECT rewards,expires_at>clock_timestamp() AS available FROM weekly_leaderboard_awards
        WHERE period_id=$1::BIGINT AND board_id=$2 AND user_id=$3::UUID`,[period,board,ctx.userId]);
    if (!awards.length) return JSON.stringify({success:false,code:404,error_code:"WEEKLY_NO_REWARD",message:"Không có phần thưởng tuần này."});
    awards[0].rewards = parseJsonb(awards[0].rewards);
    const key=weeklyClaimKey(period,board);
    const reads=nk.storageRead([{collection:"weekly_leaderboard_claims",key,userId:ctx.userId},
        {collection:"player_profiles",key:"main",userId:ctx.userId},{collection:"player_inventory",key:"items",userId:ctx.userId}]);
    const claimed=reads.find((o:any)=>o.collection==="weekly_leaderboard_claims");
    const profileObject=reads.find((o:any)=>o.collection==="player_profiles"),inventoryObject=reads.find((o:any)=>o.collection==="player_inventory");
    if (!profileObject || !inventoryObject) return fail(409,"Player data is incomplete");
    if (claimed) return JSON.stringify({success:true,already_claimed:true,rewards:awards[0].rewards,profile:profileObject.value,inventory:inventoryObject.value.items});
    if (!awards[0].available) return JSON.stringify({success:false,code:410,error_code:"WEEKLY_REWARD_EXPIRED",message:"Phần thưởng đã hết hạn nhận."});
    const profile=profileObject.value,inventory=inventoryObject.value;
    if (!Array.isArray(inventory.items)) return fail(409,"Invalid inventory");
    profile.resources=profile.resources||{};
    for (const reward of awards[0].rewards) {
        if (reward.type==="resource" && ["gold","gems"].indexOf(reward.id)>=0) {
            const total=Number(profile.resources[reward.id]||0)+Number(reward.amount);
            if (!Number.isSafeInteger(total)) return fail(409,"Resource limit reached");
            profile.resources[reward.id]=total;
        } else if (reward.type==="item") addStoreInventoryItem(nk,inventory.items,reward.id,reward.amount);
        else return fail(409,"Invalid stored reward");
    }
    try {
        nk.storageWrite([
            {collection:"player_profiles",key:"main",userId:ctx.userId,value:profile,version:profileObject.version,permissionRead:1,permissionWrite:0},
            {collection:"player_inventory",key:"items",userId:ctx.userId,value:inventory,version:inventoryObject.version,permissionRead:1,permissionWrite:0},
            {collection:"weekly_leaderboard_claims",key,userId:ctx.userId,value:{period_id:period,board_id:board,rewards:awards[0].rewards},version:"*",permissionRead:1,permissionWrite:0}
        ]);
    } catch (_) {return JSON.stringify({success:false,code:409,error_code:"DATA_CONFLICT_RELOAD",message:"Dữ liệu vừa thay đổi. Vui lòng tải lại và thử nhận thưởng."});}
    return JSON.stringify({success:true,already_claimed:false,rewards:awards[0].rewards,profile,inventory:inventory.items});
};

// Both weekly entry points and mailbox claims share one operation identity.
function economyClaimWeeklyMail(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):string {
    if(!ctx.userId)return JSON.stringify({success:false,code:401,message:'Authentication required'});
    let req:any;
    try{req=JSON.parse(payload||'{}');}catch(_){return JSON.stringify({success:false,code:400,message:'Invalid JSON'});}
    if(!req||typeof req!=='object')return JSON.stringify({success:false,code:400,message:'Invalid weekly reward'});
    const board=String(req.board_id||''),rawPeriod=String(req.period_id||'');
    if(WEEKLY_BOARDS.indexOf(board)<0||!/^\d{1,12}$/.test(rawPeriod))return JSON.stringify({success:false,code:400,message:'Invalid weekly reward'});
    const period=String(Number(rawPeriod));
    try {
        const source='weekly:'+period+':'+board,id=mailId(nk,source);
        const operation=economyProfileBegin(ctx,nk,'mail_claim',JSON.stringify({request_id:id}),{mail_id:id});
        if(!operation)throw Error('ECONOMY_UNAVAILABLE');
        let result:any;
        if(operation.prior!==null)result=JSON.parse(operation.prior);
        else {
            const marker=nk.storageRead([{collection:'weekly_leaderboard_claims',key:weeklyClaimKey(period,board),userId:ctx.userId}])[0];
            if(marker) {
                const replay=economyProfileBegin(ctx,nk,'mail_claim',JSON.stringify({request_id:id}),{mail_id:id});
                if(replay&&replay.prior!==null)result=JSON.parse(replay.prior);
                else {
                    const state=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
                        {collection:'player_inventory',key:'items',userId:ctx.userId}]);
                    const p=state.find(row=>row.collection==='player_profiles'),i=state.find(row=>row.collection==='player_inventory');
                    if(!p||!i||!Array.isArray(i.value.items))throw Error('ECONOMY_UNAVAILABLE');
                    return JSON.stringify({success:true,already_claimed:true,rewards:marker.value.rewards,profile:p.value,inventory:i.value.items});
                }
            }
            if(!result) {
            if(!mailRead(nk,ctx.userId,id)) {
                const scope=characterContext(nk);
                const table=scope?'server_weekly_awards':'weekly_leaderboard_awards';
                const args:any[]=scope?[scope.serverId,scope.generation,period,board,ctx.userId]:[period,board,ctx.userId];
                const filter=scope?'server_id=$1 AND generation=$2 AND period_id=$3::BIGINT AND board_id=$4 AND user_id=$5::UUID':
                    'period_id=$1::BIGINT AND board_id=$2 AND user_id=$3::UUID';
                const awards=nk.sqlQuery('SELECT rewards,expires_at>clock_timestamp() AS available,EXTRACT(EPOCH FROM expires_at)*1000 AS expires_at_ms FROM '+table+' WHERE '+filter,args);
                if(!awards.length)return JSON.stringify({success:false,code:404,error_code:'WEEKLY_NO_REWARD',message:'Không có phần thưởng tuần này.'});
                if(!awards[0].available)return JSON.stringify({success:false,code:410,error_code:'WEEKLY_REWARD_EXPIRED',message:'Phần thưởng đã hết hạn nhận.'});
                try {
                    deliverMail(nk,ctx.userId,{source_id:source,source_type:'weekly',category:'system',
                        title:'Phần thưởng xếp hạng tuần',body:'Bảng '+(typeof mailWeeklyBoardName==='function'?mailWeeklyBoardName(board):board)+'.',attachments:parseJsonb(awards[0].rewards),
                        expires_at_ms:Math.floor(Number(awards[0].expires_at_ms)),weekly:{period_id:period,board_id:board}});
                }catch(error){if(!mailRead(nk,ctx.userId,id))throw error;}
            }
            result=mailClaimOne(nk,ctx.userId,id,ctx);
            }
        }
        if(!result.success)return JSON.stringify(result);
        return JSON.stringify({success:true,already_claimed:result.already_claimed,rewards:result.mail.attachments,
            profile:result.profile,inventory:result.inventory});
    }catch(error){return economyProfileError(error);}
}

const claimWeeklyLeaderboardReward: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    try { return (nk as any).__characterContext ? claimServerWeekly(ctx,logger,nk,payload) : claimWeeklyLeaderboardRewardInternal(ctx,logger,nk,payload); }
    catch (error) {
        return JSON.stringify({success:false,code:503,message:"Chưa thể nhận thưởng tuần. Vui lòng tải lại và thử lại."});
    }
};

const weeklyLeaderboardTickRpc: nkruntime.RpcFunction = (ctx, logger, nk, _payload) => {
    // Userless RPCs require Nakama's existing runtime HTTP key at the gateway.
    if (ctx.userId && !isConfigAdmin(ctx)) return JSON.stringify({success:false,code:403,message:"Forbidden"});
    if(ctx.env && ctx.env.MULTI_SERVER_ENABLED==='true') {
        const servers=nk.sqlQuery("SELECT server_id,generation FROM game_servers WHERE status='open' ORDER BY server_id",[]);
        const results=[];
        for(const server of servers) {
            const scope={accountId:ctx.userId||'scheduler',serverId:server.server_id,generation:Number(server.generation)};
            try{results.push(withServerRequest(nk,scope,()=>{
                const period=tickServerWeekly(nk,scope);
                const power=refreshMissingServerCombatPowerRecords(nk,logger,scope);
                return Object.assign({server_id:scope.serverId,generation:scope.generation,combat_power_refresh:power},period);
            }));}
            catch(error){results.push({server_id:scope.serverId,error:String(error)});}
        }
        return JSON.stringify({success:!results.some((r:any)=>r.error),servers:results});
    }
    const result=tickWeeklyLeaderboards(nk);
    return JSON.stringify({success:true,...result});
};
