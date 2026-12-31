// C131: signed per-login generation, never accepted from an RPC payload.
const LOGIN_REPLACED_MESSAGE = "Tài khoản đã được đăng nhập ở thiết bị khác";

function createSingleLoginTable(nk: nkruntime.Nakama): void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS player_login_sessions (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        generation TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`, []);
    nk.sqlExec(`ALTER TABLE player_login_sessions
  ADD COLUMN IF NOT EXISTS build_challenge text,
  ADD COLUMN IF NOT EXISTS challenge_until timestamptz,
  ADD COLUMN IF NOT EXISTS verified_build text,
  ADD COLUMN IF NOT EXISTS verified_until timestamptz;`, []);
}

function gameRate(ctx:nkruntime.Context,nk:nkruntime.Nakama,kind:string,id:string,request?:any):number {
    const mode=ctx.env && ctx.env.GAME_RATE_MODE;
    if(mode!=="observe" && mode!=="enforce")return 0;
    const account=request && request.account || {};
    const vars=kind==="rpc"?ctx.vars:account.vars;
    let wait=-1;
    try {
        const reply=nk.httpRequest("http://account-identity:8080/account/internal/game-rate","POST",
            {"Content-Type":"application/json","Authorization":"Bearer "+ctx.env.ACCOUNT_IDENTITY_SECRET},
            JSON.stringify({kind,id,transport:ctx.sessionId?"ws":"http",user:ctx.userId,ip:ctx.clientIp,device:vars && vars.installation_id,
                email:account.email}),250);
        if(reply.code===200){
            const result=JSON.parse(reply.body);
            if(result.decision==="allow"||result.decision==="local")wait=0;
            if(result.decision==="limit")wait=Math.max(1,Number(result.retry_after)||1);
        }
    } catch(_error) { /* Never log authorization or identifiers. */ }
    return mode==="enforce"?wait:0;
}

function loginRate(ctx:nkruntime.Context,nk:nkruntime.Nakama,kind:string,request:any):void {
    const wait=gameRate(ctx,nk,kind,"",request);
    if(wait>0)throw {code:8,message:"RATE_LIMIT "+wait};
    if(wait<0)throw {code:14,message:"OVERLOADED"};
}

function beforeDeviceRate(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,request:any):any {
    loginRate(ctx,nk,"device",request);
    return beforeSingleLogin(ctx,logger,nk,request);
}

function beforeSingleLogin(_ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, request: any): any {
    if(identityRestoreBlocked(nk))throw Error('SERVER_RECOVERY_RECONCILING');
    if (request && request.account) {
        request.account.vars = Object.assign({}, request.account.vars || {}, {login_generation:nk.uuidv4()});
    }
    return request;
}

function beforeSingleLoginEmail(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, request: any): any {
    loginRate(ctx,nk,"email",request);
    return beforeSingleLogin(ctx, logger, nk, beforeEmailPasswordSetup(ctx, logger, nk, identityBeforeEmail(ctx,logger,nk,request)));
}

function afterSingleLogin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, _session: any, request: any): void {
    if(request && request.account && request.account.email)gameRate(ctx,nk,"success","",request);
    const generation = String((ctx.vars || {}).login_generation || ((request.account || {}).vars || {}).login_generation || "");
    if (!ctx.userId || !generation) throw Error("Missing server login generation");
    nk.sqlExec(`INSERT INTO player_login_sessions(user_id,generation) VALUES($1::UUID,$2)
        ON CONFLICT(user_id) DO UPDATE SET generation=EXCLUDED.generation,updated_at=NOW(),
        build_challenge=NULL,challenge_until=NULL,verified_build=NULL,verified_until=NULL`, [ctx.userId,generation]);
    // Broadcast an invalidation hint, not the secret generation. Receivers check
    // ownership once; self/reordered notifications cannot evict the new owner.
    try {
        nk.notificationSend(ctx.userId, "Session changed", {type:"session_changed"}, 131, undefined, false);
    } catch (error) {
        logger.warn("Login change push failed; reconnect/RPC guards remain authoritative");
    }
    if (typeof recordTelemetryEvent === "function") {
        const acct = (request && request.account) || {};
        const method = acct.google_id || (acct.vars && acct.vars.c232_google_email) ? "google"
            : acct.email ? "email"
            : acct.id ? "device" : "custom";
        const isNewUser = Boolean(_session && _session.created === true);
        if (isNewUser) {
            recordTelemetryEvent(nk, logger, {
                eventName: "auth_register",
                userId: ctx.userId,
                eventKey: "auth_register:" + ctx.userId,
                props: { method, is_new_user: true },
            });
        }
        recordTelemetryEvent(nk, logger, {
            eventName: "auth_login",
            userId: ctx.userId,
            props: { method, is_new_user: isNewUser },
        });
    }
}

function requireCurrentLogin(ctx: nkruntime.Context, nk: nkruntime.Nakama, buildRequest?: string): string | null {
    if (!ctx.userId) return null; // Internal HTTP-key callbacks retain existing guards.
    const generation = String((ctx.vars || {}).login_generation || "");
    const enforce = buildRequest !== undefined && ctx.env?.APP_ENVIRONMENT === "production";
    const rows = generation ? nk.sqlQuery(enforce ? `SELECT generation,verified_build,
        COALESCE(verified_until>now(),false) AS fresh,
        (SELECT min_app_version FROM remote_config_releases ORDER BY config_version DESC LIMIT 1) AS minimum
        FROM player_login_sessions WHERE user_id=$1::UUID` :
        "SELECT generation FROM player_login_sessions WHERE user_id=$1::UUID", [ctx.userId]) : [];
    if (!generation || !rows.length || String(rows[0].generation) !== generation) {
        return JSON.stringify({success:false,status:"error",code:401,reason:"SESSION_REPLACED",message:LOGIN_REPLACED_MESSAGE});
    }
    if (enforce) {
        const row=rows[0];
        let request;
        try { request=JSON.parse(buildRequest || "{}"); } catch { return buildFailure("BAD_REQUEST",400); }
        if (!/^\d+\.\d+\.\d+$/.test(row.minimum || "")) return buildFailure("CONFIG_UNAVAILABLE",503);
        if (!row.verified_build || compareVersions(row.verified_build,row.minimum)<0)
            return JSON.stringify({success:false,status:"force_update",error:"force_update",code:426,
                min_app_version:row.minimum,store_url:"https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd"});
        if (!row.fresh) return buildFailure("BUILD_EXPIRED",403);
        if (request?.app_version!==row.verified_build) return buildFailure("BUILD_MISMATCH",403);
    }
    return null;
}

function buildFailure(reason:string,code:number):string {
    return JSON.stringify({success:false,status:"error",reason,error_code:"BUILD_VERIFY_FAILED",code,message:"Không xác minh được phiên bản. Vui lòng thử lại."});
}

const sessionStatus: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    let req;
    try { req=JSON.parse(payload || "{}"); } catch { return buildFailure("BAD_REQUEST",400); }
    if (!req?.build_action) return JSON.stringify({success:true});
    const generation=ctx.vars?.login_generation;
    if (!ctx.userId || !generation || ctx.env?.APP_ENVIRONMENT!=="production")
        return buildFailure("INVALID_SESSION",403);
    if (req.build_action==="challenge") {
        const digest=(nk.uuidv4()+nk.uuidv4()).replace(/-/g,"");
        const issued=nk.sqlQuery(`UPDATE player_login_sessions SET build_challenge=$3,
            challenge_until=now()+interval '2 minutes' WHERE user_id=$1::uuid AND generation=$2 RETURNING generation`,
            [ctx.userId,generation,digest]);
        return issued.length ? JSON.stringify({success:true,digest}) : buildFailure("INVALID_SESSION",403);
    }
    if (req.build_action!=="verify" || typeof req.token!=="string" || !req.token || req.token.length>32768)
        return buildFailure("INVALID_PROOF",400);
    const pending=nk.sqlQuery(`SELECT build_challenge FROM player_login_sessions WHERE user_id=$1::uuid
        AND generation=$2 AND challenge_until>now() AND build_challenge IS NOT NULL`,[ctx.userId,generation]);
    if (!pending.length) return buildFailure("INVALID_CHALLENGE",403);
    const digest=pending[0].build_challenge;
    const consumed=nk.sqlQuery(`UPDATE player_login_sessions SET build_challenge=NULL,challenge_until=NULL
        WHERE user_id=$1::uuid AND generation=$2 AND build_challenge=$3 AND challenge_until>now() RETURNING generation`,
        [ctx.userId,generation,digest]);
    if (!consumed.length) return buildFailure("INVALID_CHALLENGE",403);
    if (!ctx.env.MONETIZATION_VERIFIER_SECRET) return buildFailure("BUILD_UNAVAILABLE",503);
    try {
        const reply=nk.httpRequest("http://monetization-verifier:8080/internal/build-integrity","POST",
            {"Content-Type":"application/json","Authorization":"Bearer "+ctx.env.MONETIZATION_VERIFIER_SECRET},
            JSON.stringify({digest,token:req.token}),3500);
        const result=reply.code===200 ? JSON.parse(reply.body) : null;
        if (!result || result.decision==="unavailable") return buildFailure("BUILD_UNAVAILABLE",503);
        if (result.decision!=="pass" || !/^\d+\.\d+\.\d+$/.test(result.version || ""))
            return buildFailure("INVALID_BUILD",403);
        const granted=nk.sqlQuery(`UPDATE player_login_sessions SET verified_build=$3,
            verified_until=now()+interval '30 minutes' WHERE user_id=$1::uuid AND generation=$2 RETURNING generation`,
            [ctx.userId,generation,result.version]);
        if (!granted.length) return buildFailure("INVALID_SESSION",403);
        return JSON.stringify({success:true,app_version:result.version});
    } catch { return buildFailure("BUILD_UNAVAILABLE",503); }
};

// C117: Google proof stays in memory; account conflict commit is one SQL transaction.
function createAccountLinkTables(nk: nkruntime.Nakama): void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS account_link_state (
        user_id UUID PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active',
        active_requests INT NOT NULL DEFAULT 0 CHECK(active_requests>=0), merged_into UUID
    );
    CREATE TABLE IF NOT EXISTS account_link_intents (
        id UUID PRIMARY KEY, initiator UUID NOT NULL, other_id UUID NOT NULL, google_id TEXT NOT NULL,
        identity_snapshot JSONB NOT NULL, versions JSONB NOT NULL, finance_snapshot JSONB NOT NULL DEFAULT '{}',
        expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '5 minutes',
        status TEXT NOT NULL DEFAULT 'prepared', winner_id UUID
    );
    CREATE TABLE IF NOT EXISTS account_link_archives (
        loser_id UUID PRIMARY KEY, winner_id UUID NOT NULL, intent_id UUID NOT NULL UNIQUE,
        snapshot JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE account_link_intents ADD COLUMN IF NOT EXISTS finance_snapshot JSONB NOT NULL DEFAULT '{}'`, []);
    nk.sqlExec(`CREATE OR REPLACE FUNCTION account_link_finance_snapshot(p_a UUID,p_b UUID)
    RETURNS JSONB LANGUAGE SQL STABLE AS $$ SELECT jsonb_build_object(
        'entitlements',(SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY user_id,target_server_id,target_generation),'[]'::JSONB) FROM player_monetization_entitlements e WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
        'purchases',(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id),'[]'::JSONB) FROM monetization_purchases p WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
        'orders',(SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY id),'[]'::JSONB) FROM monetization_purchase_orders o WHERE user_id IN(p_a::TEXT,p_b::TEXT)),
        'vip',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY purchase_id),'[]'::JSONB) FROM player_vip_credits c WHERE user_id IN(p_a::TEXT,p_b::TEXT))
    ) $$`, []);
    nk.sqlExec(`CREATE OR REPLACE FUNCTION require_account_link_economy_transfer(p_a UUID,p_b UUID)
    RETURNS VOID LANGUAGE plpgsql SET search_path=pg_catalog AS $economy$
    DECLARE relation REGCLASS; has_state BOOLEAN;
    BEGIN
        FOREACH relation IN ARRAY ARRAY[
            to_regclass('log_economy.resource_operation'),
            to_regclass('log_economy.resource_balance'),
            to_regclass('log_economy.match_session')
        ] LOOP
            IF relation IS NULL THEN CONTINUE; END IF;
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE user_id IN ($1,$2))',relation)
                INTO has_state USING p_a,p_b;
            IF has_state THEN RAISE EXCEPTION 'ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED'; END IF;
        END LOOP;
    END $economy$;
    REVOKE ALL ON FUNCTION require_account_link_economy_transfer(UUID,UUID) FROM PUBLIC`, []);
    nk.sqlExec(`CREATE OR REPLACE FUNCTION commit_google_account_link(p_ticket UUID,p_actor UUID,p_keep UUID)
    RETURNS JSONB LANGUAGE plpgsql AS $$
    DECLARE t account_link_intents%ROWTYPE; a users%ROWTYPE; b users%ROWTYPE;
        w users%ROWTYPE; l users%ROWTYPE; versions_now JSONB; identities_now JSONB;
        remaining_seconds DOUBLE PRECISION; profile_value JSONB; heroes_value JSONB;
        reward RECORD; uid UUID;
    BEGIN
        SELECT * INTO t FROM account_link_intents WHERE id=p_ticket FOR UPDATE;
        IF NOT FOUND OR t.initiator<>p_actor THEN RAISE EXCEPTION 'Invalid link ticket'; END IF;
        IF t.status='completed' THEN
            IF t.winner_id<>p_keep THEN RAISE EXCEPTION 'Ticket already used for another choice'; END IF;
            RETURN jsonb_build_object('winner_id',t.winner_id,'replayed',TRUE);
        END IF;
        IF t.expires_at<=NOW() OR p_keep NOT IN (t.initiator,t.other_id) THEN RAISE EXCEPTION 'Link preview expired or invalid choice'; END IF;
        FOR uid IN SELECT v FROM unnest(ARRAY[t.initiator,t.other_id]) v ORDER BY v LOOP
            INSERT INTO account_link_state(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
            PERFORM 1 FROM account_link_state WHERE user_id=uid FOR UPDATE;
        END LOOP;
        IF EXISTS(SELECT 1 FROM account_link_state WHERE user_id IN(t.initiator,t.other_id)
            AND (status<>'active' OR active_requests<>0)) THEN RAISE EXCEPTION 'Account is busy or archived; retry'; END IF;
        PERFORM public.require_account_link_economy_transfer(t.initiator,t.other_id);
        PERFORM 1 FROM users WHERE id IN(t.initiator,t.other_id) ORDER BY id FOR UPDATE;
        SELECT * INTO a FROM users WHERE id=t.initiator;
        SELECT * INTO b FROM users WHERE id=t.other_id;
        IF a.id IS NULL OR b.id IS NULL OR COALESCE(EXTRACT(EPOCH FROM a.disable_time),0)>0
            OR COALESCE(EXTRACT(EPOCH FROM b.disable_time),0)>0 OR b.google_id IS DISTINCT FROM t.google_id THEN
            RAISE EXCEPTION 'Account identity changed'; END IF;
        IF to_regclass('public.account_identity_deletions') IS NOT NULL AND EXISTS(
            SELECT 1 FROM public.account_identity_deletions WHERE user_id IN(t.initiator,t.other_id) AND status<>'cancelled'
        ) THEN RAISE EXCEPTION 'ACCOUNT_DELETING'; END IF;
        SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time))
            INTO identities_now FROM users WHERE id IN(t.initiator,t.other_id);
        IF identities_now IS DISTINCT FROM t.identity_snapshot THEN RAISE EXCEPTION 'Account identity changed; refresh preview'; END IF;
        IF p_keep=a.id THEN w:=a; l:=b; ELSE w:=b; l:=a; END IF;
        IF COALESCE(a.email,'')<>'' AND COALESCE(b.email,'')<>'' AND LOWER(a.email)<>LOWER(b.email) THEN RAISE EXCEPTION 'Different email credentials require support'; END IF;
        IF COALESCE(a.google_id,'')<>'' AND COALESCE(b.google_id,'')<>'' AND a.google_id<>b.google_id THEN RAISE EXCEPTION 'Different Google identities require support'; END IF;
        IF EXISTS(SELECT 1 FROM unnest(ARRAY['custom_id','apple_id','facebook_id','facebook_instant_game_id','gamecenter_id','steam_id']) k
            WHERE COALESCE(to_jsonb(l)->>k,'')<>'') THEN RAISE EXCEPTION 'Other linked identities require support'; END IF;
        IF EXISTS(SELECT 1 FROM monetization_purchase_orders WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status='pending' AND (expires_at>NOW() OR validated_at IS NOT NULL))
            OR EXISTS(SELECT 1 FROM monetization_ad_rewards WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND (status='verified' OR (status='prepared' AND expires_at>NOW())))
            OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_profiles' AND value->'sweep'->>'status' IN ('running','cancelling','blocked'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_combat_items' AND COALESCE((value->>'closed')::BOOLEAN,FALSE)=FALSE)
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_stage_runs' AND key='active'
                AND value->>'status'='active' AND COALESCE((value->>'expires_at_ms')::BIGINT,0)>EXTRACT(EPOCH FROM NOW())*1000) THEN
            RAISE EXCEPTION 'Finish active run, ad or purchase before linking'; END IF;
        PERFORM 1 FROM storage WHERE user_id IN(a.id,b.id) ORDER BY user_id,collection,key FOR UPDATE;
        SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version),'{}'::JSONB)
            INTO versions_now FROM storage WHERE user_id IN(a.id,b.id);
        IF versions_now IS DISTINCT FROM t.versions THEN RAISE EXCEPTION 'Progress changed; refresh preview'; END IF;
        IF account_link_finance_snapshot(a.id,b.id) IS DISTINCT FROM t.finance_snapshot THEN RAISE EXCEPTION 'Progress changed after purchase/refund; refresh preview'; END IF;
        IF NOT EXISTS(SELECT 1 FROM storage WHERE user_id=w.id AND collection='player_profiles' AND key='main') THEN RAISE EXCEPTION 'Selected profile unavailable'; END IF;
        IF NOT EXISTS(SELECT 1 FROM storage WHERE user_id=w.id AND collection='player_heroes' AND key='states') THEN RAISE EXCEPTION 'Selected hero profile unavailable'; END IF;
        INSERT INTO account_link_archives(loser_id,winner_id,intent_id,snapshot)
        SELECT l.id,w.id,t.id,jsonb_build_object('identity',to_jsonb(l),'winner_identity',to_jsonb(w),'finance',t.finance_snapshot,
            'storage',(SELECT COALESCE(jsonb_agg(to_jsonb(s)),'[]'::JSONB) FROM storage s WHERE user_id IN(a.id,b.id)),
            'entitlements',(SELECT COALESCE(jsonb_agg(to_jsonb(e)),'[]'::JSONB) FROM player_monetization_entitlements e WHERE user_id IN(a.id::TEXT,b.id::TEXT)));
        -- Preserve verified purchased hero ownership, never transfer hero levels or consumable balances.
        SELECT COALESCE(value,'{}'::JSONB) INTO heroes_value FROM storage WHERE user_id=w.id AND collection='player_heroes' AND key='states';
        heroes_value:=COALESCE(heroes_value,'{}'::JSONB);
        FOR reward IN SELECT DISTINCT r->>'reward_id' AS hero_id FROM monetization_purchase_orders o,
            LATERAL jsonb_array_elements(o.reward_snapshot) r WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND r->>'reward_type'='hero'
            AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed')) LOOP
            IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(heroes_value->'heroes','[]'::JSONB)) h WHERE h->>'hero_id'=reward.hero_id) THEN
                heroes_value:=jsonb_set(heroes_value,'{heroes}',(SELECT jsonb_agg(CASE WHEN h->>'hero_id'=reward.hero_id THEN h||'{"owned":true}'::JSONB ELSE h END)
                    FROM jsonb_array_elements(heroes_value->'heroes') h));
            ELSE
                heroes_value:=jsonb_set(heroes_value,'{heroes}',COALESCE(heroes_value->'heroes','[]'::JSONB)||jsonb_build_array(jsonb_build_object(
                    'hero_id',reward.hero_id,'owned',TRUE,'level',1,'exp',0,'next_level_exp',0,
                    'current_attribute',COALESCE((SELECT attributes FROM game_heroes WHERE id=reward.hero_id),'{}'::JSONB))));
            END IF;
        END LOOP;
        UPDATE storage SET value=heroes_value,version=md5(random()::TEXT||clock_timestamp()::TEXT),update_time=NOW()
            WHERE user_id=w.id AND collection='player_heroes' AND key='states' AND value IS DISTINCT FROM heroes_value;
        SELECT value INTO profile_value FROM storage WHERE user_id=w.id AND collection='player_profiles' AND key='main';
        profile_value:=jsonb_set(profile_value,'{display_name}',to_jsonb(COALESCE(NULLIF(profile_value->>'display_name',''),
            CASE WHEN COALESCE(w.google_id,'')<>'' THEN 'Tu Giả '||UPPER(LEFT(REPLACE(w.id::TEXT,'-',''),6)) ELSE w.username END)));
        profile_value:=jsonb_set(profile_value,'{name_changes_used}',to_jsonb(GREATEST(
            COALESCE((profile_value->>'name_changes_used')::INT,0),
            COALESCE((SELECT (value->>'name_changes_used')::INT FROM storage WHERE user_id=l.id AND collection='player_profiles' AND key='main'),0),
            COALESCE((SELECT MAX((value->>'name_changes_used')::INT) FROM storage WHERE user_id IN(w.id,l.id) AND collection='player_identity' AND key='name'),0))));
        INSERT INTO storage(collection,key,user_id,value,version,read,write,create_time,update_time)
        VALUES('player_identity','name',w.id,jsonb_build_object('display_name',profile_value->>'display_name','name_changes_used',profile_value->'name_changes_used'),
            md5(random()::TEXT||clock_timestamp()::TEXT),1,0,NOW(),NOW())
        ON CONFLICT(collection,key,user_id) DO UPDATE SET value=EXCLUDED.value,version=EXCLUDED.version,update_time=NOW();
        FOR reward IN SELECT r->>'reward_id' AS item_id,SUM((r->>'quantity')::BIGINT) AS quantity FROM monetization_purchase_orders o,
            LATERAL jsonb_array_elements(o.reward_snapshot) r WHERE o.user_id=l.id::TEXT AND o.status='fulfilled'
                AND r->>'reward_type'='entitlement' AND r->>'reward_id'<>'no_ads_seconds'
                AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed')) GROUP BY r->>'reward_id' LOOP
            profile_value:=jsonb_set(profile_value,'{iap_entitlements}',COALESCE(profile_value->'iap_entitlements','{}'::JSONB)||
                jsonb_build_object(reward.item_id,GREATEST(COALESCE((profile_value->'iap_entitlements'->>reward.item_id)::BIGINT,0),reward.quantity)));
        END LOOP;
        profile_value:=jsonb_set(profile_value,'{owned_iap_products}',(SELECT COALESCE(jsonb_agg(DISTINCT product),'[]'::JSONB) FROM (
            SELECT jsonb_array_elements_text(COALESCE(profile_value->'owned_iap_products','[]'::JSONB)) AS product
            UNION SELECT o.product_id FROM monetization_purchase_orders o
                LEFT JOIN game_store_products g ON g.product_id=o.product_id
                WHERE o.user_id=l.id::TEXT AND o.status='fulfilled' AND (g.unique_purchase=TRUE OR o.fulfillment_type='non_consumable')
                AND EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status IN('verified','consumed'))
        ) products));
        UPDATE storage SET value=profile_value,version=md5(random()::TEXT||clock_timestamp()::TEXT),update_time=NOW()
            WHERE user_id=w.id AND collection='player_profiles' AND key='main' AND value IS DISTINCT FROM profile_value;
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
            SELECT w.id::TEXT,e.target_server_id,e.target_generation,
                NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                'account_link',e.last_product_id,NOW()
            FROM player_monetization_entitlements e
            WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
            ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
                no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
                source='account_link',updated_at=NOW();
        UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
        UPDATE monetization_purchase_orders SET status='expired',checkout_state='EXPIRED',checkout_closed_at=COALESCE(checkout_closed_at,NOW()),checkout_close_reason=CASE WHEN checkout_close_reason='' THEN 'account_link_expired' ELSE checkout_close_reason END,updated_at=NOW() WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status='pending' AND expires_at<=NOW();
        UPDATE monetization_purchase_orders SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        UPDATE monetization_purchases SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        UPDATE player_vip_credits SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
        IF EXISTS(SELECT 1 FROM monetization_daily_reward_claims c WHERE c.user_id IN(a.id::TEXT,b.id::TEXT)
            AND c.reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
            AND COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->(CASE WHEN c.placement_id='main_menu_stamina' THEN 'stamina_dialog_ad' ELSE c.placement_id END)->>'daily_limit')::INT
                FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)<=0) THEN RAISE EXCEPTION 'Reward quota config unavailable; retry after server config update'; END IF;
        -- Conservative spent quota is reserved under fresh marker sessions; do not grant any reward.
        INSERT INTO monetization_daily_reward_claims(user_id,placement_id,reward_date,claim_slot,ad_session_id)
        SELECT w.id::TEXT,p.placement_id,(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,s.slot,'merge:'||t.id::TEXT||':'||p.placement_id||':'||s.slot
        FROM (SELECT DISTINCT CASE WHEN placement_id='main_menu_stamina' THEN 'stamina_dialog_ad' ELSE placement_id END AS placement_id FROM monetization_daily_reward_claims WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE) p
        CROSS JOIN LATERAL generate_series(1,COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->p.placement_id->>'daily_limit')::INT FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)) s(slot)
        ON CONFLICT DO NOTHING;
        -- Clear loser credentials before assigning unique provider/email columns to winner.
        UPDATE users SET email=NULL,password=NULL,google_id=NULL,custom_id=NULL,disable_time=NOW(),update_time=NOW() WHERE id=l.id;
        UPDATE users SET email=COALESCE(NULLIF(w.email,''),l.email),password=COALESCE(w.password,l.password),google_id=t.google_id,update_time=NOW() WHERE id=w.id;
        UPDATE user_device SET user_id=w.id WHERE user_id=l.id;
        UPDATE account_link_archives SET winner_id=w.id WHERE winner_id=l.id;
        UPDATE account_link_state SET merged_into=w.id WHERE merged_into=l.id;
        UPDATE account_link_state SET status='archived',merged_into=w.id WHERE user_id=l.id;
        UPDATE account_link_intents SET status='completed',winner_id=w.id WHERE id=t.id;
        RETURN jsonb_build_object('winner_id',w.id,'loser_id',l.id,'replayed',FALSE);
    END $$`, []);
}

function withActiveAccount<T>(nk: nkruntime.Nakama, userId: string, action: (checkSession: boolean) => T): T {
    if(userId==='00000000-0000-0000-0000-000000000000')throw new Error('Account archived or deleted; sign in again');
    const lease = nk.sqlQuery(`INSERT INTO account_link_state(user_id,active_requests)
        SELECT $1::UUID,1 WHERE EXISTS(SELECT 1 FROM users WHERE id=$1::UUID)
          AND NOT EXISTS(SELECT 1 FROM account_identity_deletions WHERE user_id=$1::UUID AND status<>'cancelled')
        ON CONFLICT(user_id) DO UPDATE SET active_requests=account_link_state.active_requests+1
        WHERE account_link_state.status='active' RETURNING user_id,
        (to_jsonb(account_link_state)->>'c379_epoch') IS NOT NULL AS recheck_session`, [userId]);
    if (!lease.length) throw new Error("Account archived after linking; sign in again");
    try { return action(lease[0].recheck_session === true); }
    finally { nk.sqlExec("UPDATE account_link_state SET active_requests=GREATEST(0,active_requests-1) WHERE user_id=$1::UUID", [userId]); }
}

const guardedRpcValidationWindow: {[id: string]: {minute: number, count: number}} = Object.create(null);

function guardedRpcDiagnostic(id: string, logger: nkruntime.Logger, nk: nkruntime.Nakama, code: number, exception: boolean, reason: string = ''): void {
    if (!exception && code < 500) {
        const minute = Math.floor(Date.now() / 60000);
        let bucket = guardedRpcValidationWindow[id];
        if (!bucket || bucket.minute !== minute) {
            bucket = {minute, count: 0};
            guardedRpcValidationWindow[id] = bucket;
        }
        if (bucket.count >= 3) return;
        bucket.count++;
    }
    try {
        const correlation = nk.uuidv4();
        if (exception || code >= 500) logger.error("rpc_failure route=%s code=%d correlation=%s", id, code, correlation);
        else if(/^[A-Z][A-Z0-9_]{2,79}$/.test(reason))logger.warn("rpc_failure route=%s code=%d correlation=%s reason=%s", id, code, correlation,reason);
        else logger.warn("rpc_failure route=%s code=%d correlation=%s", id, code, correlation);
    } catch (_diagnosticError) {
        // Diagnostics must preserve business responses and exception behavior.
    }
}

function settlementPoolTimeout(error: unknown): void {
    if (/\bquery_wait_timeout\b/.test(String(error)))
        throw {code:14, message:"Service temporarily unavailable"};
}

function accountGuardedRpc(id: string, handler: nkruntime.RpcFunction, preflight: boolean | typeof c277WithStaticCatalog = false): nkruntime.RpcFunction {
    handler = serverAdmissionRpc(id, typeof featureGuardedRpc === "function" ? featureGuardedRpc(id, handler) : handler);
    const guarded: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
        let blocked: boolean;
        try { blocked = identityRestoreBlocked(nk); }
        catch (error) {
            if (preflight === true) settlementPoolTimeout(error);
            throw error;
        }
        if(blocked)return JSON.stringify({success:false,code:503,reason:'ARCHIVE_RESTORE_BLOCKED',error_code:'SERVER_RECOVERY_RECONCILING',message:'Máy chủ đang đối soát dữ liệu khôi phục. Đạo hữu vui lòng thử lại sau.'});
        if (preflight === true) nk = c277WithStaticCatalog(nk, undefined, true);
        else if (typeof preflight === 'function') nk = preflight(nk, logger);
        if (!(nk as any).__c277Catalog && (nk as any).__requestScopedConfigCache !== true) {
            const reqNk: any = Object.create(nk);
            reqNk.__requestScopedConfigCache = true;
            nk = reqNk;
        }
        const checkBuild = !isAppVersionExemptRpc(id) ||
            ["get_config_bootstrap","create_character","enter_server","health_heartbeat"].indexOf(id)>=0;
        const rejected = requireCurrentLogin(ctx, nk, checkBuild ? (payload || "{}") : undefined);
        if (rejected) return rejected;
        if (ctx.userId && !isAppVersionExemptRpc(id)) {
            const versionRejected = requireCurrentAppVersion(nk, payload);
            if (versionRejected) return versionRejected;
            (nk as any).__requestAppVersionChecked = payload;
        }
        const identityRejected=id==='session_status'?null:identityGameplayGate(ctx,nk);
        if(identityRejected)return identityRejected;
        const complianceRejected = typeof complianceCombatGate === 'function' ? complianceCombatGate(id, ctx, nk) : null;
        if (complianceRejected) return complianceRejected;
        if (id === "confirm_google_link") return handler(ctx, logger, nk, payload);
        let owner = ctx.userId;
        if (!owner && (id === "admob_ssv_confirm" || id === "google_play_rtdn_confirm")) {
            let req: any; try {req=JSON.parse(payload || "{}");} catch(_e){return JSON.stringify({success:false,code:400});}
            if (!req || typeof req!=="object") return JSON.stringify({success:false,code:400});
            if (String(req.verifier_secret || "") !== String(ctx.env.MONETIZATION_VERIFIER_SECRET || "") || !ctx.env.MONETIZATION_VERIFIER_SECRET) return JSON.stringify({success:false,code:403});
            if (id === "admob_ssv_confirm") owner = String(req.user_id || "");
            else {
                const rows = nk.sqlQuery("SELECT user_id FROM monetization_purchases WHERE purchase_token_hash=$1 LIMIT 1", [String(req.purchase_token_hash || "")]);
                owner = rows.length ? String(rows[0].user_id) : "";
            }
        }
        if (!owner) return handler(ctx, logger, nk, payload);
        try { return withActiveAccount(nk, owner, (checkSession) => {
            // Apply can replace the login after preflight but before the account lease is admitted.
            if (checkSession && ctx.userId) {
                const expired = requireCurrentLogin(ctx, nk);
                if (expired) return expired;
            }
            if(!ctx.userId){
                const callbackRuntime:any=Object.create(nk);
                callbackRuntime.__economyCallbackContext=Object.assign({},ctx,{userId:owner});
                return handler(ctx,logger,callbackRuntime,payload);
            }
            return handler(ctx,logger,nk,payload);
        }); }
        catch (error) {
            if (String(error).indexOf("Account archived") >= 0) {
                if(id==='admob_ssv_confirm') {
                    const req=serverRequest(payload);
                    const rows=nk.sqlQuery("SELECT 1 FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2 AND status='granted'",[String(req.ad_session_id||''),owner]);
                    if(rows.length)return JSON.stringify({status:'success',data:{granted:true,idempotent:true}});
                }
                return JSON.stringify({success:false,status:"error",code:401,message:"Account archived after linking; sign in again"});
            }
            const configError=String(error instanceof Error?error.message:error);
            if(/^(CONFIG_INVALID|CONFIG_UNAVAILABLE|STATE_INVALID):/.test(configError))
                return JSON.stringify({success:false,status:'error',code:503,reason:configError.split(':')[0],message:configError});
            throw error;
        }
    };
    return withRpcDiagnostics(id, guarded);
}

function publicReadDecision(ctx:nkruntime.Context, nk:nkruntime.Nakama):string {
    try {
        const reply = nk.httpRequest("http://account-identity:8080/account/internal/read-budget", "POST",
            {"Content-Type":"application/json", "Authorization":"Bearer "+ctx.env.ACCOUNT_IDENTITY_SECRET},
            JSON.stringify({user_id:ctx.userId}), 100);
        if (reply.code === 200) {
            const decision = JSON.parse(reply.body).decision;
            if (decision === "allow" || decision === "local" || decision === "limit") return decision;
        }
    } catch (_unavailable) { /* Do not log internal authorization or response data. */ }
    return "unavailable";
}

function rpcWindow(ctx:nkruntime.Context,nk:nkruntime.Nakama,id:string,started:number) {
    const env=ctx.env, key=env.C309_WINDOW_KEY, node=env.C309_WINDOW_NODE;
    if (!ctx.userId || !key || !/^[a-f0-9]{64}$/.test(key) || !node || !/^[A-Za-z0-9_-]{1,16}$/.test(node)
        || (env.APP_ENVIRONMENT!=="develop" && env.APP_ENVIRONMENT!=="test")) return undefined;
    const digest=(input:string)=>nk.base64Encode(nk.hmacSha256Hash(input,key)).slice(0,24);
    return {node,run:digest("run:"+env.APP_ENVIRONMENT),
        bucket:digest(JSON.stringify([env.APP_ENVIRONMENT,id,Math.floor(started/60000),ctx.userId]))};
}

function withRpcDiagnostics(id: string, handler: nkruntime.RpcFunction): nkruntime.RpcFunction {
    return (ctx, logger, nk, payload) => {
        const observe = ctx.env && ctx.env.RPC_INGRESS_METRICS === "true";
        const started = observe ? Date.now() : 0;
        let outcome = 500;
        let budget = "off";
        try {
            // Access probes return allowed=false so ordinary clients can hide test controls.
            const probe = id === "admin_test_access" || id === "admin_exp_test_access";
            const serviceOnly = id === "account_identity_bridge" || id === "google_play_delivery" ||
                id === "google_play_financial_sync" || id === "google_play_refund_sync" || id === "admob_ssv_confirm" || id === "google_play_rtdn_confirm" ||
                id === "operator_gift_codes" || id === "operator_config_release";
            const maintenance = id === "seed_game_data" || id === "sync_all_leaderboards" ||
                id === "mail_tick" || id === "sweep_tick" || id === "weekly_leaderboard_tick";
            if (ctx.userId && (serviceOnly || (maintenance && !isConfigAdmin(ctx)))) {
                outcome = 403;
                throw {message: "Forbidden", code: 7};
            }
            const admin = id === "publish_config_release" || id.indexOf("admin_") === 0 || id.indexOf("mail_admin_") === 0 || id === "gift_code_admin";
            if (admin && !probe && !isConfigAdmin(ctx)) {
                outcome = ctx.userId ? 403 : 401;
                throw {message: ctx.userId ? "Forbidden" : "Authentication required", code: ctx.userId ? 7 : 16};
            }
            if(ctx.userId){
                const wait=gameRate(ctx,nk,"rpc",id);
                if(wait!==0){
                    outcome=wait>0?429:503;
                    budget=wait>0?"limit":"unavailable";
                    return JSON.stringify({success:false,code:outcome,reason:wait>0?"RATE_LIMIT":"OVERLOADED",
                        error_code:"RATE_LIMIT_RETRY_AFTER",error_params:{seconds:wait>0?wait:5},
                        retry_after:wait>0?wait:5,message:"Vui lòng thử lại sau "+(wait>0?wait:5)+" giây."});
                }
            }
            const mode = ctx.env && ctx.env.C309_READ_MODE;
            if (ctx.userId && (mode === "observe" || mode === "enforce") &&
                (id === "get_leaderboard_records" || id === "get_player_avatars")) {
                budget = publicReadDecision(ctx,nk);
                if (mode === "enforce" && budget !== "allow" && budget !== "local") {
                    outcome = budget === "limit" ? 429 : 503;
                    return JSON.stringify({success:false,code:outcome,reason:outcome===429?"RATE_LIMIT":"OVERLOADED",
                        retry_after:outcome===429?10:5,message:"Vui lòng thử lại sau."});
                }
            }
            let response: string;
            try {
                response = handler(ctx, logger, nk, payload);
            } catch (error) {
                const grpc = Number((error as any)?.code);
                outcome = grpc === 7 ? 403 : grpc === 16 ? 401 : grpc === 8 ? 429 : grpc === 14 ? 503 : 500;
                guardedRpcDiagnostic(id, logger, nk, outcome, true);
                throw error;
            }
            outcome = 200;
            let result: any;
            try { result = JSON.parse(response); } catch (_parseError) { return response; }
            if (result && (result.success === false || result.status === "error" ||
                           (result.success !== true && result.status !== "success" && typeof result.error === "string"))) {
                const code = result.code === "MAIL_UNAVAILABLE" ? 503 :
                    Number.isInteger(result.code) && result.code >= 400 && result.code <= 599 ? result.code : 400;
                outcome = code;
                guardedRpcDiagnostic(id, logger, nk, code, false, typeof result.code==='string'?result.code:'');
            }
            return response;
        } finally {
            if (observe) {
                try {
                    logger.info(JSON.stringify({event:"rpc_ingress", id:nk.uuidv4(), route:id, budget,
                        transport:ctx.sessionId ? "ws" : "http",
                        window:rpcWindow(ctx,nk,id,started),
                        utc:new Date(started).toISOString(), status:outcome, ms:Math.max(0, Date.now()-started)}));
                } catch (_ignored) {
                    // Telemetry must never change the result of a committed command.
                }
            }
        }
    };
}

function isLinkedReceiptOwner(nk: nkruntime.Nakama, receiptOwner: string, userId: string): boolean {
    if (receiptOwner === userId) return true;
    return nk.sqlQuery("SELECT 1 FROM account_link_archives WHERE loser_id=$1::UUID AND winner_id=$2::UUID", [receiptOwner,userId]).length > 0;
}

function beforeEmailPasswordSetup(_ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, request: any): any {
    const email=request && request.account && request.account.email;
    const password=request && request.account && request.account.password;
    // Preserve Nakama validation and username authentication for all other requests.
    if (typeof email!=="string" || typeof password!=="string" || password.length<8 || email.length>255) return request;
    const rows=nk.sqlQuery(`SELECT 1 FROM users WHERE email=$1
        AND COALESCE(google_id,'')<>'' AND COALESCE(octet_length(password),0)=0
        AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0 LIMIT 1`,[email.toLowerCase()]);
    if (rows.length) throw {code:9,message:"PASSWORD_SETUP_REQUIRED: Tài khoản này đã đăng nhập bằng Google nhưng chưa cài đặt mật khẩu email. Hãy xác nhận Google để cài đặt mật khẩu."};
    return request;
}

const accountPasswordStatus: nkruntime.RpcFunction = (ctx, _logger, nk) => {
    if (!ctx.userId) return JSON.stringify({success:false,code:401,message:"Cần đăng nhập lại."});
    const rows = nk.sqlQuery(`SELECT email, COALESCE(octet_length(password),0)>0 AS has_password,
        COALESCE(google_id,'')<>'' AS google_linked FROM users
        WHERE id=$1::UUID AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0`, [ctx.userId]);
    if (!rows.length) return JSON.stringify({success:false,code:403,message:"Tài khoản không khả dụng."});
    const row=rows[0];
    return JSON.stringify({success:true,email:String(row.email||""),has_password:!!row.has_password,
        can_setup:!!row.google_linked && !!row.email && !row.has_password});
};

const setupAccountPassword: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    const fail=(code:number,message:string)=>JSON.stringify({success:false,code,message});
    if (!ctx.userId) return fail(401,"Cần đăng nhập lại.");
    if (!payload || payload.length>20000) return fail(400,"Thông tin cài đặt không hợp lệ.");
    let req:any;
    try { req=JSON.parse(payload); } catch (_e) { return fail(400,"Thông tin cài đặt không hợp lệ."); }
    if (!req || typeof req!=="object" || Array.isArray(req) || typeof req.password!=="string"
        || typeof req.id_token!=="string") return fail(400,"Thông tin cài đặt không hợp lệ.");
    const password=req.password,token=req.id_token;
    // bcrypt accepts at most 72 UTF-8 bytes. Reject invalid surrogate sequences too.
    let bytes=0;
    try { bytes=encodeURIComponent(password).replace(/%[0-9A-F]{2}|./g,"x").length; }
    catch (_e) { return fail(400,"Mật khẩu chứa ký tự không hợp lệ."); }
    if (Array.from(password).length<8 || bytes>72) return fail(400,"Mật khẩu cần ít nhất 8 ký tự và tối đa 72 byte UTF-8.");
    if (!token || token.length>16384) return fail(400,"Hãy xác nhận lại tài khoản Google.");
    const rows=nk.sqlQuery(`SELECT email,google_id,COALESCE(octet_length(password),0)>0 AS has_password
        FROM users WHERE id=$1::UUID AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0`,[ctx.userId]);
    if (!rows.length) return fail(403,"Tài khoản không khả dụng.");
    const row=rows[0];
    if (row.has_password) return fail(409,"Tài khoản đã có mật khẩu. Hãy đăng nhập bằng mật khẩu đã tạo.");
    if (!row.email || !row.google_id) return fail(409,"Tài khoản cần có email và liên kết Google trước khi cài đặt mật khẩu.");
    let google:any;
    try { google=nk.authenticateGoogle(token,"",false); }
    catch (_e) { return fail(403,"Không thể xác thực Google. Hãy chọn lại tài khoản Google."); }
    if (google.userId!==ctx.userId) return fail(403,"Hãy chọn đúng Google đã liên kết với tài khoản hiện tại.");
    if(identityEnabled(ctx)) {
        try {
            const proof=nk.httpRequest('http://account-identity:8080/account/internal/google-email-proof','POST',
              {'Content-Type':'application/json','Authorization':'Bearer '+ctx.env.ACCOUNT_IDENTITY_SECRET},
              JSON.stringify({id_token:token,user_id:ctx.userId}),10000);
            const verified=JSON.parse(proof.body);
            if(proof.code!==200||!verified.success||verified.email!==row.email)return fail(403,'Email chưa có bằng chứng xác minh phù hợp. Vui lòng liên hệ admin@lkvustudio.com.');
            nk.sqlExec(`INSERT INTO account_identity_verifications(user_id,email,source) VALUES($1::UUID,$2,'google_authoritative_email')
              ON CONFLICT(user_id) DO UPDATE SET email=EXCLUDED.email,verified_at=NOW(),source=EXCLUDED.source`,[ctx.userId,row.email]);
        } catch(_e) {return fail(503,'Chưa xác minh được email Google. Vui lòng thử lại.');}
    }
    try {
        const hash=nk.bcryptHash(password);
        const updated=nk.sqlQuery(`UPDATE users SET password=convert_to($4,'UTF8'),update_time=NOW()
            WHERE id=$1::UUID AND email=$2 AND google_id=$3 AND COALESCE(octet_length(password),0)=0
            AND COALESCE(EXTRACT(EPOCH FROM disable_time),0)=0 RETURNING id`,[ctx.userId,row.email,row.google_id,hash]);
        if (!updated.length) return fail(409,"Thông tin tài khoản đã thay đổi. Hãy mở lại cài đặt mật khẩu.");
    } catch (_e) { return fail(500,"Chưa thể lưu mật khẩu. Hãy kiểm tra trạng thái tài khoản rồi thử lại."); }
    return JSON.stringify({success:true,message:"Đã cài đặt mật khẩu. Bạn có thể đăng nhập bằng email hoặc Google vào cùng tài khoản."});
};

const googleLinkStatus: nkruntime.RpcFunction = (ctx, _logger, nk) => {
    if (!ctx.userId) return JSON.stringify({success:false,code:401});
    return JSON.stringify({success:true,linked:!!nk.accountGetId(ctx.userId).user.googleId});
};

function accountLinkSummary(nk: nkruntime.Nakama, userId: string): any {
    const objects = nk.storageRead([
        {collection:"player_profiles",key:"main",userId}, {collection:"player_heroes",key:"states",userId},
        {collection:"player_inventory",key:"items",userId}
    ]);
    const profile = objects.find(o=>o.collection==="player_profiles");
    if (!profile) throw new Error("Account profile unavailable; sign in to both accounts once");
    const p = profile.value || {};
    const heroes = objects.find(o=>o.collection==="player_heroes");
    const inventory = objects.find(o=>o.collection==="player_inventory");
    const entitlement = readEntitlementRow(nk,userId);
    return {user_id:userId,name:String(p.display_name || nk.accountGetId(userId).user.username),avatar_url:String(p.avatar_url||"hero_1"),
        level:Number(p.level||1),vip:readVipProgress(nk,userId,vipRuntimeMode),resources:p.resources||{},
        heroes:canonicalHeroStates(nk,heroes?heroes.value:null).filter(h=>h.owned).map(h=>({hero_id:h.hero_id,level:h.level})),
        completed_stages:Array.isArray(p.completed_stage_levels)?p.completed_stage_levels.length:0,
        inventory_count:inventory&&Array.isArray(inventory.value.items)?inventory.value.items.length:0,
        no_ads_expires_at:Number(entitlement.no_ads_expires_at||0),server_time:Number(entitlement.server_time||0)};
}

function multiAccountLinkSummary(nk:nkruntime.Nakama,userId:string):any {
    const characters=nk.sqlQuery(`SELECT c.server_id,c.generation,c.status,s.display_name,
      COALESCE(p.value->>'display_name','') AS name,COALESCE((p.value->>'level')::INT,1) AS level
      FROM player_characters c JOIN game_servers s ON s.server_id=c.server_id
      LEFT JOIN storage p ON p.user_id=c.account_id AND p.collection='player_profiles' AND p.key=c.server_id||':g'||c.generation||':main'
      WHERE c.account_id=$1::UUID ORDER BY c.server_id`,[userId]);
    const entitlement=readEntitlementRow(nk,userId,true);
    const account=nk.accountGetId(userId);
    return {user_id:userId,name:account.user.username,email:String(account.email||''),vip:readVipProgress(nk,userId,vipRuntimeMode),
      level:1,heroes:[],resources:{},characters,
      no_ads_expires_at:Number(entitlement.no_ads_expires_at||0),server_time:Number(entitlement.server_time||0)};
}

function multiLinkSnapshot(nk:nkruntime.Nakama,a:string,b:string):any {
    return parseJsonb(nk.sqlQuery('SELECT multi_account_link_snapshot($1::UUID,$2::UUID) AS value',[a,b])[0].value);
}

function createMultiAccountLinkFunctions(nk:nkruntime.Nakama):void {
    nk.sqlExec(`ALTER TABLE account_link_intents ADD COLUMN IF NOT EXISTS multi_snapshot JSONB;
    CREATE TABLE IF NOT EXISTS account_link_server_tasks(
      intent_id UUID NOT NULL,server_id TEXT NOT NULL,generation INT NOT NULL,loser_id UUID NOT NULL,winner_id UUID NOT NULL,
      copy_records BOOL NOT NULL,done BOOL NOT NULL DEFAULT FALSE,PRIMARY KEY(intent_id,server_id,generation));
    CREATE OR REPLACE FUNCTION multi_account_link_snapshot(a UUID,b UUID) RETURNS JSONB LANGUAGE plpgsql AS $snap$
    BEGIN RETURN jsonb_build_object(
      'characters',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY server_id,account_id),'[]'::JSONB) FROM player_characters c WHERE account_id IN(a,b)),
      'servers',(SELECT COALESCE(jsonb_agg(jsonb_build_object('server_id',s.server_id,'generation',s.generation,'revision',s.revision,'status',s.status) ORDER BY s.server_id),'[]'::JSONB)
        FROM game_servers s WHERE EXISTS(SELECT 1 FROM player_characters c WHERE c.server_id=s.server_id AND c.account_id IN(a,b))),
      'ads',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY ad_session_id),'[]'::JSONB) FROM monetization_ad_rewards c WHERE user_id IN(a::TEXT,b::TEXT)),
      'quotas',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY target_server_id,target_generation,user_id,placement_id,reward_date,claim_slot),'[]'::JSONB)
        FROM monetization_daily_reward_claims c WHERE user_id IN(a::TEXT,b::TEXT)),
      'fragments',(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY target_server_id,target_generation,user_id,reward_date),'[]'::JSONB)
        FROM monetization_daily_fragment_rewards c WHERE user_id IN(a::TEXT,b::TEXT))); END $snap$;
    CREATE OR REPLACE FUNCTION commit_multi_google_account_link(ticket UUID,actor UUID,keep UUID) RETURNS JSONB LANGUAGE plpgsql AS $merge$
    DECLARE t account_link_intents%ROWTYPE;a users%ROWTYPE;b users%ROWTYPE;w users%ROWTYPE;l users%ROWTYPE;
      uid UUID;sid TEXT;versions_now JSONB;identities_now JSONB;seconds_left DOUBLE PRECISION;
    BEGIN
      SELECT * INTO t FROM account_link_intents WHERE id=ticket FOR UPDATE;
      IF NOT FOUND OR t.initiator<>actor OR t.multi_snapshot IS NULL THEN RAISE EXCEPTION 'INVALID_MULTI_LINK_TICKET'; END IF;
      IF t.status='completed' THEN
        IF t.winner_id<>keep THEN RAISE EXCEPTION 'TICKET_CHOICE_CONFLICT'; END IF;
        RETURN jsonb_build_object('winner_id',keep,'replayed',TRUE);
      END IF;
      IF t.expires_at<=NOW() OR keep NOT IN(t.initiator,t.other_id) THEN RAISE EXCEPTION 'LINK_PREVIEW_EXPIRED'; END IF;
      FOR uid IN SELECT v FROM unnest(ARRAY[t.initiator,t.other_id]) v ORDER BY v LOOP
        INSERT INTO account_link_state(user_id) VALUES(uid) ON CONFLICT DO NOTHING;
        PERFORM 1 FROM account_link_state WHERE user_id=uid FOR UPDATE;
      END LOOP;
      IF EXISTS(SELECT 1 FROM account_link_state WHERE user_id IN(t.initiator,t.other_id) AND (status<>'active' OR active_requests<>0)) THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
      FOR sid IN SELECT DISTINCT c.server_id FROM player_characters c WHERE account_id IN(t.initiator,t.other_id) ORDER BY c.server_id LOOP
        PERFORM 1 FROM game_servers WHERE server_id=sid FOR UPDATE;
        IF EXISTS(SELECT 1 FROM game_servers WHERE server_id=sid AND (active_requests<>0 OR NOW()<drain_until OR status NOT IN('open','disabled','maintenance','scheduled')))
          OR EXISTS(SELECT 1 FROM server_lifecycle_jobs WHERE server_id=sid AND status<>'succeeded') THEN RAISE EXCEPTION 'SERVER_BUSY'; END IF;
      END LOOP;
      PERFORM 1 FROM users WHERE id IN(t.initiator,t.other_id) ORDER BY id FOR UPDATE;
      SELECT * INTO a FROM users WHERE id=t.initiator;SELECT * INTO b FROM users WHERE id=t.other_id;
      SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time))
        INTO identities_now FROM users WHERE id IN(t.initiator,t.other_id);
      IF a.id IS NULL OR b.id IS NULL OR identities_now IS DISTINCT FROM t.identity_snapshot
        OR b.google_id IS DISTINCT FROM t.google_id OR COALESCE(EXTRACT(EPOCH FROM a.disable_time),0)>0
        OR COALESCE(EXTRACT(EPOCH FROM b.disable_time),0)>0 THEN RAISE EXCEPTION 'IDENTITY_CHANGED'; END IF;
      IF to_regclass('public.account_identity_deletions') IS NOT NULL AND EXISTS(
        SELECT 1 FROM public.account_identity_deletions WHERE user_id IN(t.initiator,t.other_id) AND status<>'cancelled'
      ) THEN RAISE EXCEPTION 'ACCOUNT_DELETING'; END IF;
      IF keep=a.id THEN w:=a;l:=b;ELSE w:=b;l:=a;END IF;
      IF COALESCE(a.email,'')<>'' AND COALESCE(b.email,'')<>'' AND LOWER(a.email)<>LOWER(b.email) THEN RAISE EXCEPTION 'EMAIL_CONFLICT'; END IF;
      IF COALESCE(a.google_id,'')<>'' AND COALESCE(b.google_id,'')<>'' AND a.google_id<>b.google_id THEN RAISE EXCEPTION 'GOOGLE_CONFLICT'; END IF;
      IF EXISTS(SELECT 1 FROM unnest(ARRAY['custom_id','apple_id','facebook_id','facebook_instant_game_id','gamecenter_id','steam_id']) k
        WHERE COALESCE(to_jsonb(l)->>k,'')<>'') THEN RAISE EXCEPTION 'OTHER_PROVIDER_REQUIRES_SUPPORT'; END IF;
      IF EXISTS(SELECT 1 FROM monetization_purchase_orders o WHERE o.user_id IN(a.id::TEXT,b.id::TEXT) AND o.status='pending'
          AND ((COALESCE(o.checkout_state,'OPEN')='OPEN' AND o.expires_at>NOW()) OR o.validated_at IS NOT NULL
            OR EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id=o.id OR j.expected_order_id=o.id) AND j.status IN ('queued','processing','retry','delivered'))))
        OR EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE j.expected_user_id IN(a.id::TEXT,b.id::TEXT) AND (j.status IN ('queued','processing','retry','delivered') OR (j.status='review' AND j.payment_state='PURCHASED' AND NOT EXISTS(SELECT 1 FROM monetization_purchases mp WHERE mp.purchase_token_hash=j.token_hash))))
        OR EXISTS(SELECT 1 FROM monetization_ad_rewards WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND status IN('prepared','verified'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_profiles' AND value->'sweep'->>'status' IN ('running','cancelling','blocked'))
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_combat_items' AND COALESCE((value->>'closed')::BOOLEAN,FALSE)=FALSE)
        OR EXISTS(SELECT 1 FROM storage WHERE user_id IN(a.id,b.id) AND collection='player_stage_runs'
          AND value->>'status'='active' AND COALESCE((value->>'expires_at_ms')::BIGINT,0)>EXTRACT(EPOCH FROM NOW())*1000)
        OR EXISTS(SELECT 1 FROM log_economy.match_session WHERE user_id IN(a.id,b.id) AND status='started')
        THEN RAISE EXCEPTION 'FINISH_ACTIVE_DELIVERIES_OR_RUN'; END IF;
      PERFORM 1 FROM storage WHERE user_id IN(a.id,b.id) ORDER BY user_id,collection,key FOR UPDATE;
      SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version),'{}'::JSONB) INTO versions_now FROM storage WHERE user_id IN(a.id,b.id);
      IF versions_now IS DISTINCT FROM t.versions OR account_link_finance_snapshot(a.id,b.id) IS DISTINCT FROM t.finance_snapshot
        OR multi_account_link_snapshot(a.id,b.id) IS DISTINCT FROM t.multi_snapshot THEN RAISE EXCEPTION 'PREVIEW_STALE'; END IF;
      -- Reject any overlapping progressed character on the same server (R1 policy: keep both accounts intact).
      IF EXISTS(SELECT 1 FROM player_characters x JOIN player_characters y ON y.server_id=x.server_id
        WHERE x.account_id=w.id AND y.account_id=l.id)
        THEN RAISE EXCEPTION 'CHARACTER_SERVER_CONFLICT_REJECTED'; END IF;
      INSERT INTO account_link_archives(loser_id,winner_id,intent_id,snapshot)
        SELECT l.id,w.id,t.id,jsonb_build_object('identity',to_jsonb(l),'winner_identity',to_jsonb(w),'finance',t.finance_snapshot,'multi',t.multi_snapshot,
          'storage',(SELECT COALESCE(jsonb_agg(to_jsonb(s)),'[]'::JSONB) FROM storage s WHERE user_id IN(a.id,b.id)));
      INSERT INTO account_link_server_tasks(intent_id,server_id,generation,loser_id,winner_id,copy_records)
        SELECT t.id,c.server_id,c.generation,l.id,w.id,NOT EXISTS(SELECT 1 FROM player_characters x WHERE x.account_id=w.id AND x.server_id=c.server_id)
        FROM player_characters c WHERE c.account_id=l.id;
      -- Pre-seed ruins ledger/usage before copying storage so c285_ruins_weekly_receipt treats copied receipts as already counted.
      IF to_regclass('public.ruins_entry_ledger') IS NOT NULL THEN
        INSERT INTO public.ruins_entry_ledger(account_id,receipt_key,week_start_ms,quantity)
          SELECT w.id,receipt_key,week_start_ms,quantity FROM public.ruins_entry_ledger WHERE account_id=l.id
          ON CONFLICT (account_id,receipt_key) DO NOTHING;
      END IF;
      IF to_regclass('public.ruins_weekly_usage') IS NOT NULL THEN
        INSERT INTO public.ruins_weekly_usage(account_id,week_start_ms,attempts)
          SELECT w.id,week_start_ms,attempts FROM public.ruins_weekly_usage WHERE account_id=l.id
          ON CONFLICT (account_id,week_start_ms) DO UPDATE
            SET attempts=LEAST(10,public.ruins_weekly_usage.attempts+EXCLUDED.attempts);
      END IF;
      -- Only non-overlapping characters transfer. Exact keys and versions are preserved.
      INSERT INTO storage(collection,key,user_id,value,version,read,write,create_time,update_time)
        SELECT o.collection,o.key,w.id,o.value,o.version,0,0,o.create_time,NOW() FROM storage o JOIN player_characters c
          ON c.account_id=o.user_id AND left(o.key,length(c.server_id||':g'||c.generation||':'))=c.server_id||':g'||c.generation||':'
        WHERE o.user_id=l.id AND o.collection=ANY('{player_trial_tower,player_profiles,player_inventory,player_heroes,player_stage_runs,player_identity,player_event_progress,player_daily_checkin,weekly_leaderboard_claims,player_purchase_grants,player_combat_items,player_item_requests,player_mail,player_mail_deliveries,player_v2_roster}'::TEXT[])
          AND NOT EXISTS(SELECT 1 FROM player_characters other WHERE other.account_id=w.id AND other.server_id=c.server_id);
      UPDATE server_weekly_scores s SET user_id=w.id WHERE user_id=l.id AND NOT EXISTS(SELECT 1 FROM player_characters c WHERE c.account_id=w.id AND c.server_id=s.server_id);
      UPDATE server_weekly_awards s SET user_id=w.id WHERE user_id=l.id AND NOT EXISTS(SELECT 1 FROM player_characters c WHERE c.account_id=w.id AND c.server_id=s.server_id);
      INSERT INTO player_characters(account_id,server_id,generation,status,created_at,last_entered_at)
        SELECT w.id,c.server_id,c.generation,c.status,c.created_at,c.last_entered_at FROM player_characters c WHERE c.account_id=l.id
          AND NOT EXISTS(SELECT 1 FROM player_characters other WHERE other.account_id=w.id AND other.server_id=c.server_id);
      UPDATE player_characters SET status='retired' WHERE account_id=l.id;
      PERFORM log_economy.transfer_account_economy(t.id,w.id,l.id);
      IF to_regclass('public.wallet_state') IS NOT NULL THEN
        PERFORM public.c271_transfer_account_refund_state(t.id,w.id::TEXT,l.id::TEXT);
      END IF;
      IF to_regclass('public.c310_season_boss_contribution') IS NOT NULL THEN
        INSERT INTO public.c310_season_boss_contribution(season_id,user_id,total_damage,attempts,updated_at)
          SELECT season_id,w.id,total_damage,attempts,updated_at
          FROM public.c310_season_boss_contribution WHERE user_id=l.id
          ON CONFLICT (season_id,user_id) DO UPDATE SET
            total_damage=public.c310_season_boss_contribution.total_damage+EXCLUDED.total_damage,
            attempts=public.c310_season_boss_contribution.attempts+EXCLUDED.attempts,
            updated_at=GREATEST(public.c310_season_boss_contribution.updated_at,EXCLUDED.updated_at);
        DELETE FROM public.c310_season_boss_contribution WHERE user_id=l.id;
      END IF;
      IF to_regclass('public.c310_season_boss_receipt') IS NOT NULL THEN
        UPDATE public.c310_season_boss_receipt SET user_id=w.id WHERE user_id=l.id;
      END IF;
      IF to_regclass('log_economy.thien_dao_pass_mail_awards') IS NOT NULL THEN
        INSERT INTO log_economy.thien_dao_pass_mail_awards(server_id,generation,season_id,user_id,user_level,required_exp,reward_exp,reward_gold,reward_gems,created_at)
          SELECT server_id,generation,season_id,w.id,user_level,required_exp,reward_exp,reward_gold,reward_gems,created_at
          FROM log_economy.thien_dao_pass_mail_awards WHERE user_id=l.id
          ON CONFLICT (server_id,generation,season_id,user_id) DO NOTHING;
      END IF;
      IF to_regclass('public.account_identity_verifications') IS NOT NULL
        AND COALESCE(NULLIF(w.email,''),l.email,'')<>'' THEN
        INSERT INTO public.account_identity_verifications(user_id,email,verified_at,source,creation_intent)
          SELECT w.id,COALESCE(NULLIF(w.email,''),l.email),v.verified_at,v.source,NULL
          FROM public.account_identity_verifications v
          WHERE v.user_id=l.id AND LOWER(v.email)=LOWER(COALESCE(NULLIF(w.email,''),l.email))
          ON CONFLICT (user_id) DO NOTHING;
      END IF;
      IF to_regclass('public.compliance_playtime') IS NOT NULL THEN
        INSERT INTO public.compliance_playtime(user_id,game_id,day,seconds,last_at,lease_until)
          SELECT w.id,game_id,day,seconds,last_at,lease_until
          FROM public.compliance_playtime WHERE user_id=l.id
          ON CONFLICT (user_id,game_id,day) DO UPDATE SET
            seconds=public.compliance_playtime.seconds+EXCLUDED.seconds,
            last_at=GREATEST(public.compliance_playtime.last_at,EXCLUDED.last_at),
            lease_until=GREATEST(public.compliance_playtime.lease_until,EXCLUDED.lease_until);
      END IF;
      INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id,updated_at)
        SELECT w.id::TEXT,e.target_server_id,e.target_generation,
          NOW()+(GREATEST(0,EXTRACT(EPOCH FROM e.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          'account_link',e.last_product_id,NOW()
        FROM player_monetization_entitlements e
        WHERE e.user_id=l.id::TEXT AND e.no_ads_expires_at>NOW()
        ON CONFLICT(user_id,target_server_id,target_generation) DO UPDATE SET
          no_ads_expires_at=GREATEST(NOW(),COALESCE(player_monetization_entitlements.no_ads_expires_at,NOW()))+(GREATEST(0,EXTRACT(EPOCH FROM EXCLUDED.no_ads_expires_at-NOW()))*INTERVAL '1 second'),
          source='account_link',updated_at=NOW();
      UPDATE player_monetization_entitlements SET no_ads_expires_at=NOW(),updated_at=NOW() WHERE user_id=l.id::TEXT;
      UPDATE monetization_purchase_orders SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE monetization_purchases SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE player_vip_credits SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      UPDATE store_receipt_reservations SET user_id=w.id::TEXT WHERE user_id=l.id::TEXT;
      IF EXISTS(SELECT 1 FROM monetization_daily_reward_claims c WHERE user_id IN(a.id::TEXT,b.id::TEXT)
        AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE AND COALESCE((SELECT (snapshot->'system'->'rewarded_ads'->'placements'->c.placement_id->>'daily_limit')::INT
          FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),0)<=0) THEN RAISE EXCEPTION 'REWARD_QUOTA_CONFIG_UNAVAILABLE'; END IF;
      INSERT INTO monetization_daily_reward_claims(user_id,target_server_id,target_generation,placement_id,reward_date,claim_slot,ad_session_id)
        SELECT w.id::TEXT,q.target_server_id,q.target_generation,q.placement_id,(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE,slot,
          'merge:'||t.id||':'||md5(q.target_server_id||':'||q.target_generation||':'||q.placement_id)||':'||slot
        FROM (SELECT DISTINCT target_server_id,target_generation,placement_id FROM monetization_daily_reward_claims
          WHERE user_id IN(a.id::TEXT,b.id::TEXT) AND reward_date=(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE) q
        CROSS JOIN LATERAL generate_series(1,(SELECT (snapshot->'system'->'rewarded_ads'->'placements'->q.placement_id->>'daily_limit')::INT
          FROM remote_config_releases ORDER BY config_version DESC LIMIT 1)) slot ON CONFLICT DO NOTHING;
      INSERT INTO monetization_daily_fragment_rewards(user_id,target_server_id,target_generation,reward_date,item_id,granted_at)
        SELECT w.id::TEXT,target_server_id,target_generation,reward_date,item_id,granted_at FROM monetization_daily_fragment_rewards WHERE user_id=l.id::TEXT
        ON CONFLICT DO NOTHING;
      UPDATE users SET email=NULL,password=NULL,google_id=NULL,custom_id=NULL,disable_time=NOW(),update_time=NOW() WHERE id=l.id;
      UPDATE users SET email=COALESCE(NULLIF(w.email,''),l.email),password=COALESCE(w.password,l.password),google_id=t.google_id,update_time=NOW() WHERE id=w.id;
      UPDATE user_device SET user_id=w.id WHERE user_id=l.id;
      UPDATE account_link_archives SET winner_id=w.id WHERE winner_id=l.id;
      UPDATE account_link_state SET merged_into=w.id WHERE merged_into=l.id;
      UPDATE account_link_state SET status='archived',merged_into=w.id WHERE user_id=l.id;
      UPDATE account_link_intents SET status='completed',winner_id=w.id WHERE id=t.id;
      RETURN jsonb_build_object('winner_id',w.id,'loser_id',l.id,'replayed',FALSE);
    END $merge$;`,[]);
}

function repairMultiLinkBoards(nk:nkruntime.Nakama,winner:string,server:string,generation:number):void {
    const tasks=nk.sqlQuery('SELECT * FROM account_link_server_tasks WHERE winner_id=$1::UUID AND server_id=$2 AND generation=$3 AND done=FALSE ORDER BY intent_id',[winner,server,generation]);
    if(!tasks.length)return;
    withServerRequest(nk,{accountId:winner,serverId:server,generation},()=>{
        for(const task of tasks) {
            for(const board of ['best_wave','most_kills','total_wins','cultivation_realm','campaign_stage','enlightenment','combat_power_v2']) {
                const id=server+':g'+generation+':'+board;
                let records:any;
                try{records=nk.leaderboardRecordsList(id,[String(task.loser_id)],1,'',0);}
                catch(error){if(/not found|not exist/i.test(String(error)))continue;throw error;}
                const record=(records.ownerRecords||[]).find((r:any)=>r.ownerId===String(task.loser_id));
                if(!record)continue;
                if(task.copy_records)nk.leaderboardRecordWrite(id,winner,record.username,record.score,record.subscore,record.metadata,'best' as any);
                nk.leaderboardRecordDelete(id,String(task.loser_id));
            }
            nk.sqlExec('UPDATE account_link_server_tasks SET done=TRUE WHERE intent_id=$1::UUID AND server_id=$2 AND generation=$3',[task.intent_id,server,generation]);
        }
    });
}

function readAccountLinkSnapshot(nk: nkruntime.Nakama, a: string, b: string): any {
    const rows=nk.sqlQuery(`SELECT
        (SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time)) FROM users WHERE id IN($1::UUID,$2::UUID)) AS identities,
        (SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version),'{}'::JSONB) FROM storage WHERE user_id IN($1::UUID,$2::UUID)) AS versions,
        account_link_finance_snapshot($1::UUID,$2::UUID) AS finance`,[a,b]);
    if (!rows.length) throw new Error("Account snapshot unavailable");
    return {identities:parseJsonb(rows[0].identities),versions:parseJsonb(rows[0].versions),finance:parseJsonb(rows[0].finance)};
}

function canonicalLinkSnapshot(value: any): string {
    function sorted(v: any): any {
        if (Array.isArray(v)) return v.map(sorted);
        if (!v||typeof v!=="object") return v;
        const result: any={};for(const key of Object.keys(v).sort())result[key]=sorted(v[key]);return result;
    }
    return JSON.stringify(sorted(value));
}

const prepareGoogleLink: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({success:false,code:401});
    let req: any; try {req=JSON.parse(payload||"{}");} catch(_e){return JSON.stringify({success:false,code:400});}
    const token=String(req&&req.id_token||"");
    if (!token || token.length>16384) return JSON.stringify({success:false,code:400,message:"Missing Google ID token"});
    let google: any;
    try {google=nk.authenticateGoogle(token,"",false);}
    catch(error) {
        if (String(error).toLowerCase().indexOf("user account not found")<0) return JSON.stringify({success:false,code:401,message:"Google verification failed"});
        const current=nk.accountGetId(ctx.userId);
        if (current && current.user && current.user.googleId) {
            return JSON.stringify({success:false,code:409,message:"GOOGLE_CONFLICT"});
        }
        try { nk.linkGoogle(ctx.userId,token); return JSON.stringify({success:true,linked:true}); }
        catch(_e){return JSON.stringify({success:false,code:409,message:"Google identity changed; retry sign-in"});}
    }
    if (google.userId===ctx.userId) return JSON.stringify({success:true,linked:true,already_linked:true});
    try {
        const multi=!!(ctx.env && ctx.env.MULTI_SERVER_ENABLED==='true');
        const a=nk.accountGetId(ctx.userId),b=nk.accountGetId(google.userId);
        if (a.disableTime||b.disableTime) throw new Error("Account is disabled");
        if (typeof identityEnabled==='function' && identityEnabled(ctx) &&
            nk.sqlQuery("SELECT 1 FROM public.account_identity_deletions WHERE user_id IN($1::UUID,$2::UUID) AND status<>'cancelled' LIMIT 1", [ctx.userId, google.userId]).length)
            throw new Error("ACCOUNT_DELETING");
        if (a.email&&b.email&&a.email.toLowerCase()!==b.email.toLowerCase()) throw new Error("Different email credentials require support");
        if (a.user.googleId&&a.user.googleId!==b.user.googleId) throw new Error("Different Google identities require support");
        if (multi && nk.sqlQuery('SELECT 1 FROM player_characters x JOIN player_characters y ON y.server_id=x.server_id WHERE x.account_id=$1::UUID AND y.account_id=$2::UUID LIMIT 1', [ctx.userId, google.userId]).length)
            throw new Error("CHARACTER_SERVER_CONFLICT_REJECTED");
        // Reconcile legacy VIP credits before capturing the review snapshot.
        if(!multi){readVipProgress(nk,ctx.userId,vipRuntimeMode);readVipProgress(nk,google.userId,vipRuntimeMode);}
        const snapshot=readAccountLinkSnapshot(nk,ctx.userId,google.userId);
        const accounts=multi?[multiAccountLinkSummary(nk,ctx.userId),multiAccountLinkSummary(nk,google.userId)]:[accountLinkSummary(nk,ctx.userId),accountLinkSummary(nk,google.userId)];
        const multiSnapshot=multi?multiLinkSnapshot(nk,ctx.userId,google.userId):null;
        if(canonicalLinkSnapshot(snapshot)!==canonicalLinkSnapshot(readAccountLinkSnapshot(nk,ctx.userId,google.userId)))throw new Error("Progress changed; refresh preview");
        const ticket=nk.uuidv4();
        const rows=nk.sqlQuery(`INSERT INTO account_link_intents(id,initiator,other_id,google_id,identity_snapshot,versions,finance_snapshot,multi_snapshot)
            VALUES($1::UUID,$2::UUID,$3::UUID,$4,$5::JSONB,$6::JSONB,$7::JSONB,$8::JSONB)
            RETURNING EXTRACT(EPOCH FROM expires_at)::BIGINT AS expires_at`,[ticket,ctx.userId,google.userId,b.user.googleId,
                JSON.stringify(snapshot.identities),JSON.stringify(snapshot.versions),JSON.stringify(snapshot.finance),multiSnapshot?JSON.stringify(multiSnapshot):null]);
        return JSON.stringify({success:true,conflict:true,ticket,accounts,server_mode:multi?'multi':'legacy',expires_at:Number(rows[0].expires_at)});
    } catch(error){return JSON.stringify({success:false,code:409,message:String(error)});}
};

const confirmGoogleLink: nkruntime.RpcFunction = (ctx, logger, nk, payload) => {
    if (!ctx.userId) return JSON.stringify({success:false,code:401});
    let req: any;try{req=JSON.parse(payload||"{}");}catch(_e){return JSON.stringify({success:false,code:400});}
    if (!req||req.confirmed!==true||!req.ticket||!req.keep_user_id) return JSON.stringify({success:false,code:400,message:"Explicit confirmation required"});
    try {
        const multi=!!(ctx.env&&ctx.env.MULTI_SERVER_ENABLED==='true');
        const rows=nk.sqlQuery('SELECT '+(multi?'commit_multi_google_account_link':'commit_google_account_link')+'($1::UUID,$2::UUID,$3::UUID) AS result',[String(req.ticket),ctx.userId,String(req.keep_user_id)]);
        const result=parseJsonb(rows[0].result);
        // Cleanup is repeatable, including after a network drop following commit.
        const archives=nk.sqlQuery("SELECT loser_id::TEXT FROM account_link_archives WHERE intent_id=$1::UUID",[String(req.ticket)]);
        for(const archive of archives){
            const loser=String(archive.loser_id);
            nk.usersBanId([loser]); nk.sessionLogout(loser);
            for(const board of ["cultivation_realm","campaign_stage","enlightenment","combat_power","combat_power_v2","best_wave","most_kills","total_wins"]){
                try{nk.leaderboardRecordDelete(board,loser);}catch(_e){/* Missing legacy board is harmless. */}
            }
        }
        if(multi) {
            const tasks=nk.sqlQuery('SELECT DISTINCT server_id,generation FROM account_link_server_tasks WHERE winner_id=$1::UUID AND done=FALSE ORDER BY server_id',[String(result.winner_id)]);
            for(const task of tasks){try{withActiveAccount(nk,String(result.winner_id),()=>repairMultiLinkBoards(nk,String(result.winner_id),String(task.server_id),Number(task.generation)));}catch(_error){logger.warn('Link board repair remains queued');}}
        }
        return JSON.stringify({success:true,winner_id:String(result.winner_id),reauthenticate:true});
    }catch(error){return JSON.stringify({success:false,code:409,message:String(error)});}
};
