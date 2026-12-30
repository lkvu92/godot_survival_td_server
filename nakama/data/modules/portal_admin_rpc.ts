// C270: Admin-only read models & audited character operations; no filesystem, direct SQL proxy or payment mutations.
function createPortalAdminTables(nk:nkruntime.Nakama):void {
 nk.sqlExec(`CREATE TABLE IF NOT EXISTS admin_character_audit (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID NOT NULL,
  user_id UUID NOT NULL,
  server_id TEXT NOT NULL,
  generation INT NOT NULL,
  action TEXT NOT NULL,
  before_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  after_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS admin_character_audit_scope_idx
  ON admin_character_audit(user_id, server_id, generation, created_at DESC);`,[]);
}
function portalError(code:number,message:string):string { return JSON.stringify({success:false,code,message}); }
function portalText(value:any):string { if(value===undefined||value===null)return ''; if(typeof value!=='string'||value.length>160)throw Error('Invalid text filter');return value; }
function portalInt(value:any,fallback:number,min:number,max:number):number { const n=value===undefined?fallback:Number(value);if(!Number.isInteger(n)||n<min||n>max)throw Error('Invalid pagination');return n; }
function portalChoice(value:any,choices:string[],fallback:string):string { if(value===undefined||value==='')return fallback;if(typeof value!=='string'||choices.indexOf(value)<0)throw Error('Invalid filter');return value; }
function portalUuid(value:any):string {
 const s=portalText(value).trim();
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))throw Error('Invalid user ID');
 return s;
}
function portalServerId(value:any):string {
 const s=portalText(value).trim();
 if(!/^[a-z][a-z0-9_]{0,31}$/.test(s))throw Error('Invalid server ID');
 return s;
}
function portalOptionalGeneration(value:any):number|null {
 if(value===undefined||value===null||value==='')return null;
 return portalInt(value,1,1,1000000);
}
function portalHasTable(nk:nkruntime.Nakama,regclassName:string):boolean {
 const rows=nk.sqlQuery('SELECT to_regclass($1) IS NOT NULL AS ok',[regclassName]);
 return Boolean(rows&&rows[0]&&(rows[0].ok===true||rows[0].ok==='t'));
}
function portalHasColumn(nk:nkruntime.Nakama,schemaName:string,tableName:string,columnName:string):boolean {
 const rows=nk.sqlQuery(
  `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_name=$3 LIMIT 1`,
  [schemaName,tableName,columnName],
 );
 return Boolean(rows&&rows.length>0);
}
function portalResolveCharacter(nk:nkruntime.Nakama,userId:string,serverId:string,requestedGen:number|null):any {
 const rows=nk.sqlQuery(
  `SELECT c.account_id::text AS user_id,c.server_id,COALESCE(s.display_name,c.server_id) AS server_name,
          COALESCE(s.status,'unknown') AS server_status,c.generation,c.status,
          c.created_at::text,c.last_entered_at::text
   FROM player_characters c
   LEFT JOIN game_servers s ON s.server_id=c.server_id
   WHERE c.account_id=$1::uuid AND c.server_id=$2`,
  [userId,serverId],
 );
 if(!rows||!rows.length)throw Error('Character not found');
 const row=rows[0],currentGen=Number(row.generation||1);
 return {
  user_id:String(row.user_id||userId),
  server_id:String(row.server_id||serverId),
  server_name:String(row.server_name||serverId),
  server_status:String(row.server_status||'unknown'),
  current_generation:currentGen,
  generation:requestedGen!==null?requestedGen:currentGen,
  status:String(row.status||'ready'),
  created_at:row.created_at?String(row.created_at):'',
  last_entered_at:row.last_entered_at?String(row.last_entered_at):null,
 };
}
// The client joins the hidden announcement stream after selecting a character.
function portalPresence(nk: nkruntime.Nakama) {
    const servers = nk.sqlQuery("SELECT server_id, generation FROM game_servers WHERE status <> 'deleted'", []);
    const candidates: {server: string; id: string; login: string}[] = [];
    const ids = new Set<string>();
    for (const server of servers) {
        const stream = thienDaoAnnouncementStream(server.server_id, Number(server.generation));
        for (const p of nk.streamUserList(stream, true, false)) {
            if (!p.userId || p.userId === "00000000-0000-0000-0000-000000000000") continue;
            candidates.push({server: server.server_id, id: p.userId, login: p.status});
            ids.add(p.userId);
        }
    }
    // Fence out replaced sessions without reading accounts that have no presence.
    const current: Record<string, string> = {};
    const connected = Array.from(ids);
    for (let i = 0; i < connected.length; i += 500) {
        const rows = nk.sqlQuery("SELECT user_id::text AS id, generation::text AS login FROM player_login_sessions WHERE user_id = ANY($1::uuid[])", [connected.slice(i, i + 500)]);
        for (const row of rows) current[row.id] = row.login;
    }
    const online: Record<string, string[]> = {};
    for (const p of candidates) {
        if (!p.login || current[p.id] !== p.login) continue;
        const serversForUser = online[p.id] || (online[p.id] = []);
        if (serversForUser.indexOf(p.server) === -1) serversForUser.push(p.server);
    }
    return online;
}

function portalUserList(nk:nkruntime.Nakama,req:any):any {
 const search=portalText(req.search),server_id=portalText(req.server_id),email=portalText(req.email),phone=portalText(req.phone),guardian_phone=portalText(req.guardian_phone),name=portalText(req.name),id=portalText(req.id);
 const status=portalChoice(req.status,['all','active','deactivated','soft_deleted','pending_restore','archived'],'all'),profile_status=portalChoice(req.profile_status,['all','has_profile','no_profile'],'all'),verify_status=portalChoice(req.verify_status,['all','verified','unverified'],'all');
 const page=portalInt(req.page,1,1,100000),limit=portalInt(req.limit,20,5,100),sort_by=portalChoice(req.sort_by,['create_time','level','username','email'],'create_time'),sort_order=portalChoice(req.sort_order,['asc','desc'],'desc');
 const queryDb=(sql:string,params:any[]=[])=>({rows:nk.sqlQuery(sql,params)});
    const serversRes = queryDb(
      "SELECT server_id, display_name FROM game_servers ORDER BY server_id ASC",
    );
    const servers: any = serversRes.rows.map((r) => ({
      server_id: r.server_id,
      display_name: r.display_name,
    }));

    // 2. Xây dựng điều kiện WHERE động
    const conditions: string[] = ["u.id <> '00000000-0000-0000-0000-000000000000'"];
    const params: any[] = [];
    let paramIndex = 1;
    let filterServerParamIndex = 0;

    const presence = portalChoice(req.presence, ["all", "online", "offline"], "all");
    if (presence !== "all") {
      if (!Array.isArray(req.online_ids) || req.online_ids.length > 50000) throw Error("Invalid presence filter");
      const ids = req.online_ids.map(portalUuid);
      if (ids.length) {
        conditions.push(`u.id ${presence === "online" ? "= ANY" : "<> ALL"}($${paramIndex++}::uuid[])`);
        params.push(ids);
      } else if (presence === "online") {
        conditions.push("FALSE");
      }
    }

    // Search tổng quát: tìm trên username, display_name, email, id, phone, guardian_phone, guardian_name
    if (search.trim()) {
      const term = `%${search.trim().toLowerCase()}%`;
      conditions.push(`(
        LOWER(u.username) LIKE $${paramIndex} OR
        LOWER(COALESCE(u.display_name, '')) LIKE $${paramIndex} OR
        LOWER(COALESCE(u.email, '')) LIKE $${paramIndex} OR
        u.id::text LIKE $${paramIndex} OR
        LOWER(COALESCE(comp.value->>'phone_number', '')) LIKE $${paramIndex} OR
        LOWER(COALESCE(comp.value->>'guardian_phone', '')) LIKE $${paramIndex} OR
        LOWER(COALESCE(comp.value->>'guardian_name', '')) LIKE $${paramIndex} OR
        LOWER(COALESCE(comp.value->>'full_name', '')) LIKE $${paramIndex}
      )`);
      params.push(term);
      paramIndex++;
    }

    // Lọc theo Server (dựa trên nhân vật thực tế của user ở máy chủ đó)
    if (server_id && server_id !== "all") {
      const validServerId = portalServerId(server_id);
      filterServerParamIndex = paramIndex;
      conditions.push(`EXISTS (SELECT 1 FROM player_characters pc_filter WHERE pc_filter.account_id = u.id AND pc_filter.server_id = $${paramIndex})`);
      params.push(validServerId);
      paramIndex++;
    }

    // Lọc theo Email
    if (email.trim()) {
      conditions.push(`LOWER(COALESCE(u.email, '')) LIKE $${paramIndex}`);
      params.push(`%${email.trim().toLowerCase()}%`);
      paramIndex++;
    }

    // Lọc theo Phone
    if (phone.trim()) {
      conditions.push(`COALESCE(comp.value->>'phone_number', '') LIKE $${paramIndex}`);
      params.push(`%${phone.trim()}%`);
      paramIndex++;
    }

    // Lọc theo SĐT Người bảo hộ
    if (guardian_phone.trim()) {
      conditions.push(`COALESCE(comp.value->>'guardian_phone', '') LIKE $${paramIndex}`);
      params.push(`%${guardian_phone.trim()}%`);
      paramIndex++;
    }

    // Lọc theo Name (username hoặc display_name)
    if (name.trim()) {
      conditions.push(`(
        LOWER(u.username) LIKE $${paramIndex} OR
        LOWER(COALESCE(u.display_name, '')) LIKE $${paramIndex}
      )`);
      params.push(`%${name.trim().toLowerCase()}%`);
      paramIndex++;
    }

    // Lọc theo ID
    if (id.trim()) {
      conditions.push(`u.id::text LIKE $${paramIndex}`);
      params.push(`%${id.trim().toLowerCase()}%`);
      paramIndex++;
    }

    // Lọc theo Trạng thái tài khoản (C232 Archive Lifecycle)
    const statusSql = `CASE
      WHEN req.id IS NOT NULL THEN 'pending_restore'
      WHEN del.status IN ('soft_deleted', 'archived') THEN del.status
      WHEN u.disable_time > 'epoch'::timestamptz THEN 'deactivated'
      ELSE 'active' END`;
    if (status !== "all") {
      conditions.push(`(${statusSql}) = $${paramIndex++}`);
      params.push(status);
    }

    // Lọc theo Trạng thái Hồ sơ
    if (profile_status === "has_profile") {
      conditions.push(`prof.value IS NOT NULL`);
    } else if (profile_status === "no_profile") {
      conditions.push(`prof.value IS NULL`);
    }

    // Lọc theo Trạng thái Xác thực
    const verifiedSql = `(COALESCE((comp.value->>'is_phone_verified')::boolean, false)
      OR u.verify_time > 'epoch'::timestamptz)`;
    if (verify_status !== "all") conditions.push(verify_status === "verified" ? verifiedSql : `NOT ${verifiedSql}`);

    // Sắp xếp
    let orderSql = "u.create_time DESC";
    if (sort_by === "level") {
      orderSql = `COALESCE((prof.value->>'level')::int, 0) ${sort_order.toUpperCase()}, u.create_time DESC`;
    } else if (sort_by === "username") {
      orderSql = `u.username ${sort_order.toUpperCase()}`;
    } else if (sort_by === "email") {
      orderSql = `u.email ${sort_order.toUpperCase()} NULLS LAST`;
    } else {
      orderSql = `u.create_time ${sort_order.toUpperCase()}`;
    }

    const offset = (page - 1) * limit;

    const serverExpr = filterServerParamIndex > 0 ? "COALESCE(c.server_id, pref.last_server_id)" : "COALESCE(pref.last_server_id, c.server_id)";
    const charOrderExpr = filterServerParamIndex > 0
      ? `(pc.server_id = $${filterServerParamIndex}) DESC, pc.last_entered_at DESC NULLS LAST, pc.created_at DESC`
      : `(pc.server_id = pref.last_server_id) DESC NULLS LAST, pc.last_entered_at DESC NULLS LAST, pc.created_at DESC`;

    const totalsSql = (window: string) => `
        COUNT(*) ${window} AS total_count,
        COUNT(*) FILTER (WHERE (${statusSql}) = 'active') ${window} AS active_count,
        COUNT(*) FILTER (WHERE ${verifiedSql}) ${window} AS verified_count,
        COUNT(*) FILTER (WHERE prof.value IS NOT NULL) ${window} AS profile_count`;
    const baseSql = `
      SELECT
        u.id,
        u.username,
        u.display_name,
        u.avatar_url,
        u.email,
        u.lang_tag,
        u.location,
        u.timezone,
        u.create_time::text,
        u.update_time::text,
        u.verify_time::text,
        u.disable_time::text,
        u.custom_id,
        ${serverExpr} AS server_id,
        s.display_name AS server_name,
        (SELECT COUNT(*)::INT FROM player_characters pc_cnt WHERE pc_cnt.account_id = u.id) AS character_count,
        prof.value::text AS profile_raw,
        comp.value::text AS compliance_raw,
        del.status AS deletion_status,
        del.soft_deleted_at::text,
        del.restore_until::text,
        req.id::text AS restore_request_id,
        req.status AS restore_request_status,
        ${statusSql} AS account_status,
        ${verifiedSql} AS verified,
        ${totalsSql("OVER()")}
      FROM users u
      LEFT JOIN player_server_preferences pref ON pref.account_id = u.id
      LEFT JOIN LATERAL (
        SELECT pc.server_id, pc.generation FROM player_characters pc
        WHERE pc.account_id = u.id
        ORDER BY ${charOrderExpr}
        LIMIT 1
      ) c ON true
      LEFT JOIN game_servers s ON s.server_id = ${serverExpr}
      LEFT JOIN LATERAL (
        SELECT value FROM storage
        WHERE user_id = u.id AND collection = 'player_profiles'
        ORDER BY
          (CASE WHEN c.server_id IS NOT NULL AND c.generation IS NOT NULL
                THEN key = (c.server_id || ':g' || c.generation || ':main')
                ELSE FALSE END) DESC,
          (CASE WHEN ${serverExpr} IS NOT NULL
                THEN left(key, length(${serverExpr} || ':')) = (${serverExpr} || ':')
                ELSE FALSE END) DESC,
          create_time DESC
        LIMIT 1
      ) prof ON true
      LEFT JOIN LATERAL (
        SELECT value FROM storage
        WHERE user_id = u.id AND collection = 'compliance_activation' AND key = 'profile'
        LIMIT 1
      ) comp ON true
      LEFT JOIN LATERAL (
        SELECT status, soft_deleted_at, restore_until FROM account_identity_deletions
        WHERE user_id = u.id AND status <> 'cancelled'
        ORDER BY created_at DESC
        LIMIT 1
      ) del ON true
      LEFT JOIN LATERAL (
        SELECT id, status FROM account_restoration_requests
        WHERE user_id = u.id AND status = 'pending'
        ORDER BY created_at DESC
        LIMIT 1
      ) req ON true
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${orderSql}, u.id
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    params.push(limit, offset);

    const queryResult = queryDb(baseSql, params);

    const totals = queryResult.rows[0] || (offset ? queryDb(
      "SELECT " + totalsSql("") + baseSql.slice(baseSql.indexOf("      FROM users u"), baseSql.lastIndexOf("      ORDER BY")),
      params.slice(0, -2),
    ).rows[0] : {});
    const totalCount = Number(totals.total_count || 0);
    const totalPages = Math.ceil(totalCount / limit) || 1;

    const users: any = queryResult.rows.map((row) => {
      let profile = null;
      if (row.profile_raw) {
        try {
          profile = JSON.parse(row.profile_raw);
        } catch {
          profile = null;
        }
      }

      let compliance = null;
      if (row.compliance_raw) {
        try {
          compliance = JSON.parse(row.compliance_raw);
        } catch {
          compliance = null;
        }
      }

      const isDisableTimeSet = row.disable_time && !row.disable_time.startsWith("1970");
      const isVerifyTimeSet = row.verify_time && !row.verify_time.startsWith("1970");
      return {
        id: row.id,
        username: row.username,
        display_name: row.display_name || "",
        avatar_url: row.avatar_url || "",
        email: row.email,
        lang_tag: row.lang_tag || "vi",
        location: row.location || "",
        timezone: row.timezone || "",
        online: null,
        create_time: row.create_time,
        update_time: row.update_time,
        verify_time: isVerifyTimeSet ? row.verify_time : null,
        disable_time: isDisableTimeSet ? row.disable_time : null,
        server_id: row.server_id,
        server_name: row.server_name,
        character_count: Number(row.character_count || 0),
        has_profile: Boolean(profile),
        profile,
        compliance,
        status: row.account_status,
        deletion_status: row.deletion_status,
        soft_deleted_at: row.soft_deleted_at,
        restore_until: row.restore_until,
        is_verified: row.verified,
        custom_id: row.custom_id || undefined,
        has_restore_request: Boolean(row.restore_request_id),
        restore_request_id: row.restore_request_id,
        restore_request_status: row.restore_request_status,
      };
    });

    const responseData: any = {
      users,
      pagination: {
        page,
        limit,
        total_count: totalCount,
        active_count: Number(totals.active_count || 0),
        verified_count: Number(totals.verified_count || 0),
        profile_count: Number(totals.profile_count || 0),
        total_pages: totalPages,
      },
      servers,
    };


 return responseData;
}

function portalValidatePolicy(p){
  if(!p||p.schema_version!==1||!Number.isSafeInteger(p.revision)||p.revision<1)throw Error('CONFIG_REQUIRED');
  for(const [key,min,max] of [['lookback_days',1,365],['pending_grace_seconds',60,604800],['delivery_grace_seconds',60,604800]])if(!Number.isSafeInteger(p[key])||p[key]<min||p[key]>max)throw Error('CONFIG_REQUIRED');
  return p;
}
function portalReportSql(policy){
 const p=portalValidatePolicy(policy);
 return `WITH orders AS (SELECT * FROM monetization_purchase_orders WHERE created_at>=NOW()-INTERVAL '${p.lookback_days} days'),
 purchases AS (SELECT * FROM monetization_purchases WHERE created_at>=NOW()-INTERVAL '${p.lookback_days} days')
 SELECT json_build_object(
 'config_version',(SELECT config_version FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),
 'counts',json_build_object(
 'orders_in_window',(SELECT COUNT(*) FROM orders),
 'purchases_in_window',(SELECT COUNT(*) FROM purchases)),
 'financial_totals_by_currency',(SELECT COALESCE(json_agg(t),'[]'::json) FROM (
 SELECT f.currency,SUM(f.original_amount)::text AS original_amount,SUM(COALESCE(s.refunded_amount,0))::text AS refunded_amount
 FROM orders o JOIN payment_financial_records f ON f.purchase_order_id=o.id
 LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=o.id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) s ON TRUE
 GROUP BY f.currency ORDER BY f.currency) t),
 'anomalies',json_build_object(
 'pending_overdue',(SELECT COUNT(*) FROM orders WHERE status='pending' AND COALESCE(checkout_state,'OPEN')='OPEN' AND created_at<NOW()-INTERVAL '${p.pending_grace_seconds} seconds'),
 'checkout_expired_unclosed',(SELECT COUNT(*) FROM orders WHERE status='pending' AND COALESCE(checkout_state,'OPEN')='OPEN' AND expires_at<=NOW()),
 'google_pending_jobs',(SELECT COUNT(*) FROM payment_delivery_jobs WHERE payment_state='PENDING' AND status IN ('queued','retry','processing')),
 'purchased_undelivered_jobs',(SELECT COUNT(*) FROM payment_delivery_jobs WHERE payment_state='PURCHASED' AND status IN ('queued','retry','processing') AND delivery_completed_at IS NULL),
 'delivered_unfinalized_jobs',(SELECT COUNT(*) FROM payment_delivery_jobs WHERE status='delivered' AND delivery_completed_at IS NOT NULL AND finalized_at IS NULL),
 'review_jobs',(SELECT COUNT(*) FROM payment_delivery_jobs WHERE status='review'),
 'validated_delivery_overdue',(SELECT COUNT(*) FROM orders WHERE status='validated' AND COALESCE(validated_at,updated_at)<NOW()-INTERVAL '${p.delivery_grace_seconds} seconds'),
 'fulfilled_without_purchase',(SELECT COUNT(*) FROM orders o WHERE o.status='fulfilled' AND NOT EXISTS(SELECT 1 FROM monetization_purchases p WHERE COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id)),
 'purchase_without_order',(SELECT COUNT(*) FROM purchases p WHERE NOT EXISTS(SELECT 1 FROM monetization_purchase_orders o WHERE o.id=COALESCE(NULLIF(p.purchase_order_id,''),p.request_id))),
 'duplicate_purchase_token_groups',(SELECT COUNT(*) FROM (SELECT purchase_token_hash FROM purchases WHERE purchase_token_hash<>'' GROUP BY purchase_token_hash HAVING COUNT(*)>1) d),
 'void_not_applied',(SELECT COUNT(*) FROM purchases p JOIN store_purchase_voids v ON v.token_hash=p.purchase_token_hash WHERE p.status<>'voided'),
 'financial_metadata_missing',(SELECT COUNT(*) FROM orders o WHERE o.platform='android' AND o.status='fulfilled' AND COALESCE(o.vip_environment,'')<>'mock' AND o.transaction_id<>'' AND NOT EXISTS(SELECT 1 FROM payment_financial_records f WHERE f.purchase_order_id=o.id))));`;
}
function portalMakeReport(data,policy,configVersion){
 portalValidatePolicy(policy);
 if(!data||data.config_version!==configVersion)throw Error('CONFIG_CHANGED_RETRY');
 return {schema_version:1,generated_at:new Date().toISOString(),scope:'local PostgreSQL ledger; not external provider settlement',config_version:configVersion,policy_revision:policy.revision,status:Object.values(data.anomalies).some(n=>Number(n)>0)?'REVIEW_REQUIRED':'CLEAN',counts:data.counts,anomalies:data.anomalies,financial_totals_by_currency:data.financial_totals_by_currency||[]};
}

const PORTAL_ORDER_SELECT = `SELECT o.id,o.user_id,o.product_id,o.status,COALESCE(o.checkout_state,'OPEN') AS checkout_state,o.checkout_closed_at::text,o.checkout_close_reason,o.expires_at::text,o.platform,o.store_product_id,o.transaction_id,
 o.purchase_token_hash,o.failure_reason,o.target_server_id,o.target_generation,o.reward_snapshot,o.vip_exp,o.vip_environment,
 COALESCE(o.is_test_purchase, COALESCE(o.vip_environment,'')='mock') AS is_test_purchase,
 CASE WHEN COALESCE(o.is_test_purchase, FALSE) OR COALESCE(o.vip_environment,'')='mock' OR o.transaction_id LIKE 'mock%' OR o.transaction_id LIKE 'test%' THEN 'sandbox_test' ELSE COALESCE(NULLIF(o.accounting_class,''),'commercial') END AS accounting_class,
 o.created_at::text,o.validated_at::text,o.fulfilled_at::text,
 COALESCE(p.display_name,o.product_id) AS product_name,f.currency,f.original_amount::text,f.tax_amount::text,
 CASE WHEN f.currency IS NOT NULL THEN GREATEST(0, f.original_amount - COALESCE(f.tax_amount, 0))::text ELSE NULL END AS base_price_amount,
 CASE WHEN f.currency IS NOT NULL THEN GREATEST(0, f.original_amount - COALESCE(f.tax_amount, 0) - COALESCE(refund.refunded_amount, 0))::text ELSE NULL END AS net_base_revenue,
 CASE WHEN f.currency IS NOT NULL THEN ROUND(GREATEST(0, f.original_amount - COALESCE(f.tax_amount, 0) - COALESCE(refund.refunded_amount, 0)) * 0.15, 9)::text ELSE NULL END AS platform_fee_amount,
 CASE WHEN f.currency IS NOT NULL THEN GREATEST(0, GREATEST(0, f.original_amount - COALESCE(f.tax_amount, 0) - COALESCE(refund.refunded_amount, 0)) - ROUND(GREATEST(0, f.original_amount - COALESCE(f.tax_amount, 0) - COALESCE(refund.refunded_amount, 0)) * 0.15, 9))::text ELSE NULL END AS estimated_payout_amount,
 f.google_order_id,f.last_synced_at::text,COALESCE(refund.refunded_amount,0)::text AS refunded_amount
 FROM monetization_purchase_orders o LEFT JOIN game_store_products p ON p.product_id=o.product_id
 LEFT JOIN payment_financial_records f ON f.purchase_order_id=o.id
 LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=o.id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) refund ON TRUE`;
function portalOrder(row:any):any {
 const currency=row.currency||'',amount=row.original_amount||'';
 const isTest=Boolean(row.is_test_purchase);
 const accountingClass=String(row.accounting_class||(isTest?'sandbox_test':'commercial'));
 return {id:String(row.id),user_id:String(row.user_id),product_id:String(row.product_id),product_name:row.product_name,status:row.status,
 checkout_state:String(row.checkout_state||'OPEN'),checkout_closed_at:row.checkout_closed_at||null,checkout_close_reason:String(row.checkout_close_reason||''),expires_at:row.expires_at||null,
 platform:row.platform,store_product_id:row.store_product_id,transaction_id:row.transaction_id,purchase_token_hash:row.purchase_token_hash,
 failure_reason:row.failure_reason,target_server_id:row.target_server_id,target_generation:Number(row.target_generation),
 is_test_purchase:isTest,accounting_class:accountingClass,
 created_at:row.created_at,validated_at:row.validated_at,fulfilled_at:row.fulfilled_at,
 currency,amount,price_display:currency?amount+' '+currency:'',reward_snapshot:parseJsonb(row.reward_snapshot)||[],
 financial:currency?{google_order_id:row.google_order_id,currency,original_amount:amount,tax_amount:row.tax_amount,base_price_amount:row.base_price_amount,refunded_amount:row.refunded_amount,net_base_revenue:row.net_base_revenue,platform_fee_amount:row.platform_fee_amount,estimated_payout_amount:row.estimated_payout_amount,last_synced_at:row.last_synced_at}:null,
 timeline:[{action:'created',time:row.created_at},...(row.validated_at?[{action:'validated',time:row.validated_at}]:[]),...(row.fulfilled_at?[{action:'fulfilled',time:row.fulfilled_at}]:[])]};
}
function portalOrderList(nk:nkruntime.Nakama,req:any):any {
 const limit=portalInt(req.limit,20,1,100),params:any[]=[],where:string[]=['TRUE'];
 const add=(sql:string,value:any)=>{params.push(value);where.push(sql.replace(/\?/g,'$'+params.length));};
 const userId=portalText(req.user_id).trim();if(userId)add('o.user_id=?',portalUuid(userId));
 const serverId=portalText(req.server_id).trim();if(serverId&&serverId!=='all')add('o.target_server_id=?',portalServerId(serverId));
 const generation=portalOptionalGeneration(req.generation);if(generation!==null)add('o.target_generation=?',generation);
 const search=portalText(req.search);if(search)add('(o.id ILIKE ? OR o.user_id ILIKE ? OR o.transaction_id ILIKE ? OR p.display_name ILIKE ?)','%'+search+'%');
 const status=portalText(req.status);if(status&&status!=='all')add('o.status=?',status);
 const platform=portalChoice(req.platform,['all','android','ios','web'],'all');if(platform!=='all')add('o.platform=?',platform);
 const accountingFilter=portalChoice(req.accounting_class,['all','commercial','sandbox_test'],'all');
 const testPredicate="(COALESCE(o.is_test_purchase, FALSE) OR COALESCE(o.vip_environment,'')='mock' OR o.transaction_id LIKE 'mock%' OR o.transaction_id LIKE 'test%' OR COALESCE(o.accounting_class,'')='sandbox_test')";
 if(accountingFilter==='commercial')where.push(`NOT ${testPredicate}`);
 else if(accountingFilter==='sandbox_test')where.push(testPredicate);
 for(const key of ['date_from','date_to'])if(req[key]){const value=portalText(req[key]);if(!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)||!isFinite(Date.parse(value)))throw Error('Invalid date');add(key==='date_from'?'o.created_at>=?::timestamptz':'o.created_at<=?::timestamptz',value);}
 const filter=where.join(' AND '),from=PORTAL_ORDER_SELECT.slice(PORTAL_ORDER_SELECT.indexOf(' FROM '));
 const totals=nk.sqlQuery(`SELECT COUNT(*)::INT AS total_orders,COUNT(*) FILTER(WHERE o.status='fulfilled')::INT AS fulfilled_orders,COUNT(*) FILTER(WHERE o.status IN ('pending','validated'))::INT AS pending_orders ${from} WHERE ${filter}`,params)[0];
 const revenue=nk.sqlQuery(`SELECT f.currency,SUM(f.original_amount)::text AS total_amount,SUM(COALESCE(f.tax_amount,0))::text AS tax_amount,SUM(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)))::text AS base_price_amount,SUM(COALESCE(refund.refunded_amount,0))::text AS refunded_amount,SUM(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0)))::text AS net_base_revenue,SUM(ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*0.15,9))::text AS platform_fee_amount,SUM(GREATEST(0,GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))-ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*0.15,9)))::text AS estimated_payout_amount ${from} WHERE ${filter} AND f.currency IS NOT NULL AND NOT ${testPredicate} GROUP BY f.currency ORDER BY f.currency`,params);
 const cursor=portalText(req.cursor);if(cursor){const pivot=nk.sqlQuery('SELECT created_at::text,id FROM monetization_purchase_orders WHERE id=$1',[cursor])[0];if(!pivot)throw Error('Invalid cursor');params.push(pivot.created_at,pivot.id);where.push(`(o.created_at,o.id)<($${params.length-1}::timestamptz,$${params.length})`);}
 params.push(limit+1);const rows=nk.sqlQuery(`${PORTAL_ORDER_SELECT} WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC,o.id DESC LIMIT $${params.length}`,params);
 const more=rows.length>limit;rows.splice(limit);
 return {orders:rows.map((row:any)=>Object.assign(portalOrder(row),{recovery:typeof pdSummary==='function'?pdSummary(nk,row):undefined})),total_count:Number(totals.total_orders),next_cursor:more?String(rows[rows.length-1].id):null,stats:{total_orders:Number(totals.total_orders),fulfilled_orders:Number(totals.fulfilled_orders),pending_orders:Number(totals.pending_orders),revenue_by_currency:revenue}};
}
function portalPad2(n:number):string { return n<10?'0'+n:String(n); }
function portalAccountingSettlement(nk:nkruntime.Nakama,req:any):any {
 const vnNow=new Date(Date.now()+7*3600*1000);
 const defYear=vnNow.getUTCFullYear(),defMonth=vnNow.getUTCMonth()+1,defQuarter=Math.floor((defMonth-1)/3)+1;
 const periodType=portalChoice(req.period_type,['quarter','month','year','custom'],'quarter');
 const year=portalInt(req.year,defYear,2020,2100);
 const quarter=portalInt(req.quarter,defQuarter,1,4);
 const month=portalInt(req.month,defMonth,1,12);
 const feeRaw=req.fee_rate_percent===undefined?15:Number(req.fee_rate_percent);
 if(feeRaw!==15&&feeRaw!==30)throw Error('Invalid fee rate');
 const feeRatePercent=feeRaw;
 const includeTestOrders=Boolean(req.include_test_orders);
 let startAt='',endAt='',label='';
 if(periodType==='quarter'){
  const startMonth=(quarter-1)*3+1;
  const endYear=quarter===4?year+1:year;
  const endMonth=quarter===4?1:startMonth+3;
  startAt=`${year}-${portalPad2(startMonth)}-01T00:00:00+07:00`;
  endAt=`${endYear}-${portalPad2(endMonth)}-01T00:00:00+07:00`;
  label=`Quý ${quarter}/${year}`;
 }else if(periodType==='month'){
  const endYear=month===12?year+1:year;
  const endMonth=month===12?1:month+1;
  startAt=`${year}-${portalPad2(month)}-01T00:00:00+07:00`;
  endAt=`${endYear}-${portalPad2(endMonth)}-01T00:00:00+07:00`;
  label=`Tháng ${portalPad2(month)}/${year}`;
 }else if(periodType==='year'){
  startAt=`${year}-01-01T00:00:00+07:00`;
  endAt=`${year+1}-01-01T00:00:00+07:00`;
  label=`Năm ${year}`;
 }else{
  const rawFrom=portalText(req.date_from),rawTo=portalText(req.date_to);
  if(!rawFrom||!rawTo)throw Error('Invalid date range');
  const dateOnly=/^\d{4}-\d{2}-\d{2}$/;
  if(dateOnly.test(rawFrom)){
   if(!isFinite(Date.parse(rawFrom+'T00:00:00+07:00')))throw Error('Invalid date');
   startAt=rawFrom+'T00:00:00+07:00';
  }else if(/^\d{4}-\d{2}-\d{2}T/.test(rawFrom)&&isFinite(Date.parse(rawFrom))){
   startAt=rawFrom;
  }else throw Error('Invalid date');
  if(dateOnly.test(rawTo)){
   const toMs=Date.parse(rawTo+'T00:00:00Z');
   if(!isFinite(toMs))throw Error('Invalid date');
   const nextDay=new Date(toMs+86400000);
   endAt=`${nextDay.getUTCFullYear()}-${portalPad2(nextDay.getUTCMonth()+1)}-${portalPad2(nextDay.getUTCDate())}T00:00:00+07:00`;
  }else if(/^\d{4}-\d{2}-\d{2}T/.test(rawTo)&&isFinite(Date.parse(rawTo))){
   endAt=rawTo;
  }else throw Error('Invalid date');
  if(Date.parse(startAt)>=Date.parse(endAt))throw Error('Invalid date range');
  label=`${rawFrom.slice(0,10)} đến ${rawTo.slice(0,10)}`;
 }
 const isTestExpr="(COALESCE(o.is_test_purchase, FALSE) OR COALESCE(o.vip_environment,'')='mock' OR o.transaction_id LIKE 'mock%' OR o.transaction_id LIKE 'test%' OR COALESCE(o.accounting_class,'')='sandbox_test')";
 const countsRow=nk.sqlQuery(`SELECT
  COUNT(*)::INT AS total_orders,
  COUNT(*) FILTER(WHERE NOT ${isTestExpr} AND o.status='fulfilled')::INT AS commercial_fulfilled_orders,
  COUNT(*) FILTER(WHERE NOT ${isTestExpr} AND f.purchase_order_id IS NOT NULL)::INT AS commercial_verified_financial_orders,
  COUNT(*) FILTER(WHERE NOT ${isTestExpr} AND o.status='fulfilled' AND f.purchase_order_id IS NULL)::INT AS commercial_unverified_orders,
  COUNT(*) FILTER(WHERE ${isTestExpr})::INT AS sandbox_test_orders,
  COUNT(*) FILTER(WHERE NOT ${isTestExpr} AND (o.status='voided' OR COALESCE(refund.refunded_amount,0)>0 OR EXISTS(SELECT 1 FROM monetization_purchases mp WHERE COALESCE(NULLIF(mp.purchase_order_id,''),mp.request_id)=o.id AND mp.status='voided')))::INT AS refunded_or_voided_orders,
  COUNT(*) FILTER(WHERE NOT ${isTestExpr} AND o.status IN ('pending','validated','failed','expired'))::INT AS pending_or_failed_orders
  FROM monetization_purchase_orders o
  LEFT JOIN payment_financial_records f ON f.purchase_order_id=o.id
  LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=o.id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) refund ON TRUE
  WHERE o.created_at>=$1::timestamptz AND o.created_at<$2::timestamptz`,[startAt,endAt])[0]||{};
 const iapSettlement=nk.sqlQuery(`SELECT
  f.currency,
  COUNT(*)::INT AS order_count,
  SUM(f.original_amount)::text AS buyer_total_amount,
  SUM(COALESCE(f.tax_amount,0))::text AS buyer_tax_amount,
  SUM(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)))::text AS base_price_amount,
  SUM(COALESCE(refund.refunded_amount,0))::text AS refunded_amount,
  SUM(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0)))::text AS net_base_revenue,
  $3::INT AS platform_fee_rate_percent,
  SUM(ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*($3::numeric/100.0),9))::text AS platform_fee_amount,
  SUM(GREATEST(0,GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))-ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*($3::numeric/100.0),9)))::text AS estimated_payout_amount
  FROM monetization_purchase_orders o
  JOIN payment_financial_records f ON f.purchase_order_id=o.id
  LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=o.id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) refund ON TRUE
  WHERE o.created_at>=$1::timestamptz AND o.created_at<$2::timestamptz AND NOT ${isTestExpr}
  GROUP BY f.currency ORDER BY f.currency`,[startAt,endAt,feeRatePercent]);
 const adCounts=nk.sqlQuery(`SELECT
  COUNT(*)::INT AS total_sessions,
  COUNT(*) FILTER(WHERE status IN ('granted','consumed'))::INT AS granted_sessions
  FROM monetization_ad_rewards
  WHERE created_at>=$1::timestamptz AND created_at<$2::timestamptz`,[startAt,endAt])[0]||{};
 const adPlacements=nk.sqlQuery(`SELECT
  placement_id,reward_type,COUNT(*)::INT AS granted_count,COALESCE(SUM(reward_amount),0)::text AS total_reward_granted
  FROM monetization_ad_rewards
  WHERE created_at>=$1::timestamptz AND created_at<$2::timestamptz AND status IN ('granted','consumed')
  GROUP BY placement_id,reward_type ORDER BY granted_count DESC,placement_id ASC`,[startAt,endAt]);
 const paidGrants=nk.sqlQuery(`SELECT
  COALESCE(elem->>'reward_type','unknown') AS asset_type,
  COALESCE(elem->>'reward_id','unknown') AS asset_id,
  COUNT(DISTINCT o.id)::INT AS order_count,
  SUM(CASE WHEN (elem->>'quantity') ~ '^\\d+(\\.\\d+)?$' THEN (elem->>'quantity')::numeric ELSE 0 END)::text AS total_quantity
  FROM monetization_purchase_orders o
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.reward_snapshot)='array' THEN o.reward_snapshot ELSE '[]'::jsonb END) AS elem
  WHERE o.created_at>=$1::timestamptz AND o.created_at<$2::timestamptz AND o.status='fulfilled' AND NOT ${isTestExpr}
  GROUP BY 1,2 ORDER BY asset_type ASC,asset_id ASC`,[startAt,endAt]);
 const testGrants=nk.sqlQuery(`SELECT
  COALESCE(elem->>'reward_type','unknown') AS asset_type,
  COALESCE(elem->>'reward_id','unknown') AS asset_id,
  COUNT(DISTINCT o.id)::INT AS order_count,
  SUM(CASE WHEN (elem->>'quantity') ~ '^\\d+(\\.\\d+)?$' THEN (elem->>'quantity')::numeric ELSE 0 END)::text AS total_quantity
  FROM monetization_purchase_orders o
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.reward_snapshot)='array' THEN o.reward_snapshot ELSE '[]'::jsonb END) AS elem
  WHERE o.created_at>=$1::timestamptz AND o.created_at<$2::timestamptz AND o.status='fulfilled' AND ${isTestExpr}
  GROUP BY 1,2 ORDER BY asset_type ASC,asset_id ASC`,[startAt,endAt]);
 const adGrants=nk.sqlQuery(`SELECT
  'ad_reward'::text AS asset_type,
  reward_type AS asset_id,
  COUNT(*)::INT AS order_count,
  COALESCE(SUM(reward_amount),0)::text AS total_quantity
  FROM monetization_ad_rewards
  WHERE created_at>=$1::timestamptz AND created_at<$2::timestamptz AND status IN ('granted','consumed')
  GROUP BY reward_type ORDER BY reward_type ASC`,[startAt,endAt]);
 const ledgerWhere=includeTestOrders?'TRUE':`NOT ${isTestExpr}`;
 const ledgerRaw=nk.sqlQuery(`SELECT
  o.id,o.user_id,o.product_id,COALESCE(p.display_name,o.product_id) AS product_name,
  o.store_product_id,o.platform,o.status,o.transaction_id,o.target_server_id,o.target_generation,o.reward_snapshot,
  ${isTestExpr} AS is_test_purchase,
  CASE WHEN ${isTestExpr} THEN 'sandbox_test' ELSE COALESCE(NULLIF(o.accounting_class,''),'commercial') END AS accounting_class,
  EXISTS(SELECT 1 FROM monetization_purchases mp WHERE COALESCE(NULLIF(mp.purchase_order_id,''),mp.request_id)=o.id AND mp.status='voided') AS is_voided,
  o.created_at::text,to_char(o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS') AS created_at_vn,
  o.fulfilled_at::text,CASE WHEN o.fulfilled_at IS NOT NULL THEN to_char(o.fulfilled_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS') ELSE NULL END AS fulfilled_at_vn,
  f.google_order_id,f.currency,
  f.original_amount::text AS buyer_total_amount,
  CASE WHEN f.currency IS NOT NULL THEN COALESCE(f.tax_amount,0)::text ELSE NULL END AS buyer_tax_amount,
  CASE WHEN f.currency IS NOT NULL THEN GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0))::text ELSE NULL END AS base_price_amount,
  CASE WHEN f.currency IS NOT NULL THEN COALESCE(refund.refunded_amount,0)::text ELSE NULL END AS refunded_amount,
  CASE WHEN f.currency IS NOT NULL THEN GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))::text ELSE NULL END AS net_base_revenue,
  CASE WHEN f.currency IS NOT NULL THEN ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*($3::numeric/100.0),9)::text ELSE NULL END AS platform_fee_amount,
  CASE WHEN f.currency IS NOT NULL THEN GREATEST(0,GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))-ROUND(GREATEST(0,f.original_amount-COALESCE(f.tax_amount,0)-COALESCE(refund.refunded_amount,0))*($3::numeric/100.0),9))::text ELSE NULL END AS estimated_payout_amount
  FROM monetization_purchase_orders o
  LEFT JOIN game_store_products p ON p.product_id=o.product_id
  LEFT JOIN payment_financial_records f ON f.purchase_order_id=o.id
  LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=o.id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) refund ON TRUE
  WHERE o.created_at>=$1::timestamptz AND o.created_at<$2::timestamptz AND ${ledgerWhere}
  ORDER BY o.created_at ASC,o.id ASC LIMIT 5000`,[startAt,endAt,feeRatePercent]);
 const ledgerRows=ledgerRaw.map((row:any)=>{
  const rewards=parseJsonb(row.reward_snapshot)||[];
  const rewardSummary=Array.isArray(rewards)?rewards.map((r:any)=>`${String(r.reward_id||r.reward_type||'')} x${String(r.quantity??0)}`).join('; '):'';
  return {
   order_id:String(row.id),google_order_id:String(row.google_order_id||row.transaction_id||''),user_id:String(row.user_id),
   product_id:String(row.product_id),product_name:String(row.product_name||row.product_id),store_product_id:String(row.store_product_id||''),
   platform:String(row.platform||'android'),status:String(row.status),is_test_purchase:Boolean(row.is_test_purchase),
   accounting_class:String(row.accounting_class||'commercial'),is_voided:Boolean(row.is_voided),
   target_server_id:String(row.target_server_id||''),target_generation:Number(row.target_generation||0),
   created_at:String(row.created_at),created_at_vn:String(row.created_at_vn||''),
   fulfilled_at:row.fulfilled_at?String(row.fulfilled_at):null,fulfilled_at_vn:row.fulfilled_at_vn?String(row.fulfilled_at_vn):null,
   reward_summary:rewardSummary,has_financial_record:Boolean(row.currency),currency:String(row.currency||''),
   buyer_total_amount:row.buyer_total_amount!=null?String(row.buyer_total_amount):null,
   buyer_tax_amount:row.buyer_tax_amount!=null?String(row.buyer_tax_amount):null,
   base_price_amount:row.base_price_amount!=null?String(row.base_price_amount):null,
   refunded_amount:row.refunded_amount!=null?String(row.refunded_amount):null,
   net_base_revenue:row.net_base_revenue!=null?String(row.net_base_revenue):null,
   platform_fee_rate_percent:feeRatePercent,
   platform_fee_amount:row.platform_fee_amount!=null?String(row.platform_fee_amount):null,
   estimated_payout_amount:row.estimated_payout_amount!=null?String(row.estimated_payout_amount):null,
  };
 });
 return {
  period_info:{period_type:periodType,year,quarter,month,label,timezone:'Asia/Ho_Chi_Minh (UTC+7)',start_at:startAt,end_at:endAt,fee_rate_percent:feeRatePercent,generated_at:new Date().toISOString()},
  order_counts:{
   total_orders:Number(countsRow.total_orders||0),
   commercial_fulfilled_orders:Number(countsRow.commercial_fulfilled_orders||0),
   commercial_verified_financial_orders:Number(countsRow.commercial_verified_financial_orders||0),
   commercial_unverified_orders:Number(countsRow.commercial_unverified_orders||0),
   sandbox_test_orders:Number(countsRow.sandbox_test_orders||0),
   refunded_or_voided_orders:Number(countsRow.refunded_or_voided_orders||0),
   pending_or_failed_orders:Number(countsRow.pending_or_failed_orders||0),
  },
  iap_settlement_by_currency:iapSettlement.map((r:any)=>({
   currency:String(r.currency),order_count:Number(r.order_count||0),
   buyer_total_amount:String(r.buyer_total_amount||'0'),buyer_tax_amount:String(r.buyer_tax_amount||'0'),
   base_price_amount:String(r.base_price_amount||'0'),refunded_amount:String(r.refunded_amount||'0'),
   net_base_revenue:String(r.net_base_revenue||'0'),platform_fee_rate_percent:Number(r.platform_fee_rate_percent||feeRatePercent),
   platform_fee_amount:String(r.platform_fee_amount||'0'),estimated_payout_amount:String(r.estimated_payout_amount||'0'),
  })),
  admob_summary:{
   total_sessions:Number(adCounts.total_sessions||0),
   granted_sessions:Number(adCounts.granted_sessions||0),
   by_placement:adPlacements.map((r:any)=>({placement_id:String(r.placement_id),reward_type:String(r.reward_type),granted_count:Number(r.granted_count||0),total_reward_granted:String(r.total_reward_granted||'0')})),
  },
  virtual_currency_reconciliation:{
   paid_grants:paidGrants.map((r:any)=>({asset_type:String(r.asset_type),asset_id:String(r.asset_id),order_count:Number(r.order_count||0),total_quantity:String(r.total_quantity||'0')})),
   test_grants:testGrants.map((r:any)=>({asset_type:String(r.asset_type),asset_id:String(r.asset_id),order_count:Number(r.order_count||0),total_quantity:String(r.total_quantity||'0')})),
   ad_grants:adGrants.map((r:any)=>({asset_type:String(r.asset_type),asset_id:String(r.asset_id),order_count:Number(r.order_count||0),total_quantity:String(r.total_quantity||'0')})),
  },
  ledger_rows:ledgerRows,
 };
}
function portalAdList(nk:nkruntime.Nakama,req:any):any {
 const limit=portalInt(req.limit,50,1,100),cursor=portalText(req.cursor),params:any[]=[];let where='';
 if(cursor){const pivot=nk.sqlQuery('SELECT created_at::text,ad_session_id FROM monetization_ad_rewards WHERE ad_session_id=$1',[cursor])[0];if(!pivot)throw Error('Invalid cursor');params.push(pivot.created_at,pivot.ad_session_id);where='WHERE (created_at,ad_session_id)<($1::timestamptz,$2)';}
 params.push(limit+1);const rows=nk.sqlQuery(`SELECT ad_session_id,COALESCE(admob_transaction_id,'') AS admob_transaction_id,user_id,placement_id,reward_type,reward_amount,status,created_at::text,granted_at::text,COALESCE(context->>'delivery_source','ad') AS delivery_source FROM monetization_ad_rewards ${where} ORDER BY created_at DESC,ad_session_id DESC LIMIT $${params.length}`,params);const more=rows.length>limit;rows.splice(limit);
 return {sessions:rows,total_count:Number(nk.sqlQuery('SELECT COUNT(*)::INT AS count FROM monetization_ad_rewards',[])[0].count),next_cursor:more?rows[rows.length-1].ad_session_id:null};
}
function portalAdminRead(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string,action:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any;try {if(payload.length>(action==='users_list'?2100000:8192))throw Error();req=JSON.parse(payload||'{}');if(!req||Array.isArray(req)||typeof req!=='object')throw Error();}catch(_){return portalError(400,'Invalid JSON request');}
 try {
 let data:any;
 if(action==='presence')data=portalPresence(nk);
 else if(action==='users_list')data=portalUserList(nk,req);
 else if(action==='user_get')data=portalUserGet(nk,req);
 else if(action==='catalog_get')data={heroes:nk.sqlQuery('SELECT * FROM game_heroes ORDER BY id',[]).map(processHero),enemies:nk.sqlQuery('SELECT * FROM game_enemies ORDER BY id',[]).map(processEnemy),skills:nk.sqlQuery('SELECT * FROM game_skills ORDER BY id',[]).map(processSkill)};
 else if(action==='orders_list')data=portalOrderList(nk,req);
 else if(action==='order_get'){const id=portalText(req.order_id);if(!id)return portalError(400,'order_id required');const row=nk.sqlQuery(PORTAL_ORDER_SELECT+' WHERE o.id=$1',[id])[0];if(!row)return portalError(404,'Order not found');data=Object.assign(portalOrder(row),{recovery:typeof pdSummary==='function'?pdSummary(nk,row):undefined});}
 else if(action==='ads_list')data=portalAdList(nk,req);
 else if(action==='reconciliation'){
 const release=nk.sqlQuery('SELECT config_version,snapshot FROM remote_config_releases ORDER BY config_version DESC LIMIT 1',[])[0];
 if(!release)return portalError(503,'CONFIG_REQUIRED');const snapshot=parseJsonb(release.snapshot),policy=portalValidatePolicy(snapshot&&snapshot.system&&snapshot.system.payment_reconciliation);
 const row=nk.sqlQuery(portalReportSql(policy),[])[0];const value=parseJsonb(row&&row.json_build_object);data=portalMakeReport(value,policy,Number(release.config_version));
 } else if(action==='accounting_settlement')data=portalAccountingSettlement(nk,req);
 else if(action==='character_get')data=portalCharacterGet(nk,req);
 else if(action==='inventory_get')data=portalInventoryGet(nk,req);
 else if(action==='character_logs_list')data=portalCharacterLogsList(nk,req);
 else return portalError(404,'Unknown operation');
 return JSON.stringify({success:true,data});
 }catch(error){const message=String(error&&error.message||error);if(message==='User not found'||message==='Character not found')return portalError(404,message);if(message.indexOf('Invalid')===0)return portalError(400,message);if(message.indexOf('CONFIG_')>=0)return portalError(503,'CONFIG_REQUIRED');logger.error('C270 admin read failed: %s',action);return portalError(503,'Admin data unavailable');}
}
function rpcPortalPresence(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'presence');}
function rpcPortalUsersList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'users_list');}
function rpcPortalCatalogGet(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'catalog_get');}
function rpcPortalOrderList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'orders_list');}
function rpcPortalOrderGet(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'order_get');}
function rpcPortalAdList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'ads_list');}
function rpcPortalReconciliation(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'reconciliation');}
function rpcPortalAccountingSettlement(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'accounting_settlement');}
function rpcPortalCharacterGet(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'character_get');}
function rpcPortalInventoryGet(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'inventory_get');}
function rpcPortalCharacterLogsList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'character_logs_list');}

function portalUserGet(nk:nkruntime.Nakama,req:any):any {
 const id=portalText(req.id);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw Error('Invalid user ID');
 const queryDb=(sql:string,params:any[]=[])=>({rows:nk.sqlQuery(sql,params)});
    const userRes = queryDb(
      `SELECT
        u.id, u.username, u.display_name, u.avatar_url, u.email, u.lang_tag,
        u.location, u.timezone, u.wallet::text, u.metadata::text,
        u.create_time::text, u.update_time::text, u.verify_time::text, u.disable_time::text,
        u.custom_id,
        COALESCE(pref.last_server_id, c.server_id) AS server_id,
        s.display_name AS server_name,
        c.generation AS char_generation,
        del.status AS deletion_status,
        del.soft_deleted_at::text,
        del.restore_until::text
      FROM users u
      LEFT JOIN player_server_preferences pref ON pref.account_id = u.id
      LEFT JOIN LATERAL (
        SELECT pc.server_id, pc.generation FROM player_characters pc
        WHERE pc.account_id = u.id
        ORDER BY pc.last_entered_at DESC NULLS LAST, pc.created_at DESC
        LIMIT 1
      ) c ON true
      LEFT JOIN game_servers s ON s.server_id = COALESCE(pref.last_server_id, c.server_id)
      LEFT JOIN LATERAL (
        SELECT status, soft_deleted_at, restore_until FROM account_identity_deletions
        WHERE user_id = u.id AND status <> 'cancelled'
        ORDER BY created_at DESC
        LIMIT 1
      ) del ON true
      WHERE u.id = $1::uuid`,
      [id],
    );

    if (userRes.rows.length === 0) {
      throw Error('User not found');
    }

    const row = userRes.rows[0];
    const activeServerPrefix = row.server_id ? `${String(row.server_id)}:` : "";

    // 2. Lấy hồ sơ game (player_profiles) theo máy chủ ưu tiên (tương thích ngược caller cũ)
    const profileRes = queryDb(
      `SELECT key, value::text FROM storage
       WHERE user_id = $1::uuid AND collection = 'player_profiles'
       ORDER BY (CASE WHEN $2 <> '' THEN left(key, length($2)) = $2 ELSE FALSE END) DESC, create_time DESC LIMIT 1`,
      [id, activeServerPrefix],
    );
    let profileData: any | null = null;
    if (profileRes.rows.length > 0) {
      try {
        profileData = JSON.parse(profileRes.rows[0].value);
      } catch {
        profileData = null;
      }
    }

    // 3. Lấy kho đồ (player_inventory) theo máy chủ ưu tiên (tương thích ngược caller cũ)
    const invRes = queryDb(
      `SELECT value::text FROM storage
       WHERE user_id = $1::uuid AND collection = 'player_inventory'
       ORDER BY (CASE WHEN $2 <> '' THEN left(key, length($2)) = $2 ELSE FALSE END) DESC, create_time DESC LIMIT 1`,
      [id, activeServerPrefix],
    );
    let inventoryData: any | null = null;
    if (invRes.rows.length > 0) {
      try {
        inventoryData = JSON.parse(invRes.rows[0].value);
      } catch {
        inventoryData = null;
      }
    }

    // 4. Lấy thông tin compliance/xác thực (compliance_activation)
    const compRes = queryDb(
      `SELECT value::text FROM storage
       WHERE user_id = $1::uuid AND collection = 'compliance_activation' AND key = 'profile'
       LIMIT 1`,
      [id],
    );
    let complianceData = null;
    if (compRes.rows.length > 0) {
      try {
        complianceData = JSON.parse(compRes.rows[0].value);
      } catch {
        complianceData = null;
      }
    }

    // 5. Lấy danh sách nhân vật và máy chủ (kèm tóm tắt tên, level, vip, số ô kho đồ)
    const charRes = queryDb(
      `SELECT
        c.server_id,
        COALESCE(s.display_name, c.server_id) AS server_name,
        COALESCE(s.status, 'unknown') AS server_status,
        c.generation,
        c.status,
        c.created_at::text,
        c.last_entered_at::text,
        COALESCE(NULLIF(p.value->>'display_name', ''), NULLIF(ident.value->>'display_name', '')) AS character_name,
        CASE WHEN p.value IS NOT NULL AND (p.value->>'level') ~ '^\\d+$' THEN (p.value->>'level')::INT ELSE NULL END AS level,
        CASE WHEN p.value IS NOT NULL AND (p.value->>'vip') ~ '^\\d+$' THEN (p.value->>'vip')::INT ELSE NULL END AS vip,
        CASE WHEN inv.value IS NOT NULL AND jsonb_typeof(inv.value->'items') = 'array' THEN jsonb_array_length(inv.value->'items') ELSE 0 END AS inventory_count
      FROM player_characters c
      LEFT JOIN game_servers s ON s.server_id = c.server_id
      LEFT JOIN storage p ON p.user_id = c.account_id
        AND p.collection = 'player_profiles'
        AND p.key = (c.server_id || ':g' || c.generation || ':main')
      LEFT JOIN storage ident ON ident.user_id = c.account_id
        AND ident.collection = 'player_identity'
        AND ident.key = (c.server_id || ':g' || c.generation || ':name')
      LEFT JOIN storage inv ON inv.user_id = c.account_id
        AND inv.collection = 'player_inventory'
        AND inv.key = (c.server_id || ':g' || c.generation || ':items')
      WHERE c.account_id = $1::uuid
      ORDER BY c.last_entered_at DESC NULLS LAST, c.created_at ASC`,
      [id],
    );
    const characters: any = charRes.rows.map((c) => ({
      server_id: c.server_id,
      server_name: c.server_name || c.server_id,
      server_status: c.server_status || 'unknown',
      generation: Number(c.generation || 1),
      status: c.status,
      created_at: c.created_at,
      last_entered_at: c.last_entered_at,
      character_name: c.character_name || null,
      level: c.level !== null && c.level !== undefined ? Number(c.level) : null,
      vip: c.vip !== null && c.vip !== undefined ? Number(c.vip) : null,
      inventory_count: Number(c.inventory_count || 0),
    }));

    const serversRes = queryDb(
      `SELECT server_id, display_name, status, generation
       FROM game_servers
       WHERE status <> 'deleted'
       ORDER BY server_id ASC`,
    );
    const servers = serversRes.rows.map((s) => ({
      server_id: String(s.server_id),
      display_name: String(s.display_name || s.server_id),
      status: String(s.status || 'disabled'),
      generation: Number(s.generation || 1),
    }));

    // 6. Lấy ví tiền (wallet)
    let wallet = {};
    if (row.wallet) {
      try {
        wallet = JSON.parse(row.wallet);
      } catch {
        wallet = {};
      }
    }

    // 7. Lấy danh sách thiết bị
    const devRes = queryDb(
      "SELECT id FROM user_device WHERE user_id = $1::uuid",
      [id],
    );
    const devices = devRes.rows;

    const isDisableTimeSet = row.disable_time && !row.disable_time.startsWith("1970");
    const isVerifyTimeSet = row.verify_time && !row.verify_time.startsWith("1970");
    const isPhoneVerified = Boolean(complianceData?.is_phone_verified);

    let userStatus: any = "active";
    if (row.deletion_status === "soft_deleted") {
      userStatus = "soft_deleted";
    } else if (row.deletion_status === "archived") {
      userStatus = "archived";
    } else if (isDisableTimeSet) {
      userStatus = "deactivated";
    }

    const user: any = {
      id: row.id,
      username: row.username,
      display_name: row.display_name || "",
      avatar_url: row.avatar_url || "",
      email: row.email,
      lang_tag: row.lang_tag || "vi",
      location: row.location || "",
      timezone: row.timezone || "",
      online: null,
      create_time: row.create_time,
      update_time: row.update_time,
      verify_time: isVerifyTimeSet ? row.verify_time : null,
      disable_time: isDisableTimeSet ? row.disable_time : null,
      server_id: row.server_id,
      server_name: row.server_name,
      has_profile: Boolean(profileData),
      profile: profileData,
      compliance: complianceData,
      status: userStatus,
      deletion_status: row.deletion_status,
      soft_deleted_at: row.soft_deleted_at,
      restore_until: row.restore_until,
      is_verified: isVerifyTimeSet || isPhoneVerified,
      custom_id: row.custom_id || undefined,
    };

    const detailData: any = {
      user,
      wallet,
      devices,
      profile: profileData,
      inventory: inventoryData,
      characters,
      servers,
    };


 return detailData;
}
function rpcPortalUserGet(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return portalAdminRead(c,l,n,p,'user_get');}

function portalCharacterGet(nk:nkruntime.Nakama,req:any):any {
 const userId=portalUuid(req.user_id),serverId=portalServerId(req.server_id),requestedGen=portalOptionalGeneration(req.generation);
 const character=portalResolveCharacter(nk,userId,serverId,requestedGen);
 const scope=`${character.server_id}:g${character.generation}`;
 const rows=nk.sqlQuery(
  `SELECT collection,key,value::text,version,to_char(update_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS update_time
   FROM storage
   WHERE user_id=$1::uuid
     AND ((collection='player_profiles' AND key=$2)
       OR (collection='player_heroes' AND key=$3)
       OR (collection='player_identity' AND key=$4))`,
  [userId,`${scope}:main`,`${scope}:states`,`${scope}:name`],
 );
 const profileRow=rows.find((r:any)=>r.collection==='player_profiles');
 const heroesRow=rows.find((r:any)=>r.collection==='player_heroes');
 const identityRow=rows.find((r:any)=>r.collection==='player_identity');
 const profile=profileRow?parseJsonb(profileRow.value):null;
 const heroesObj=heroesRow?parseJsonb(heroesRow.value):null;
 const identity=identityRow?parseJsonb(identityRow.value):null;
 let heroes:any[]=heroesObj&&Array.isArray(heroesObj.heroes)?heroesObj.heroes:[];
 if(heroes.length>0){
  const catalogRows=nk.sqlQuery('SELECT id,display_name,element FROM game_heroes',[]);
  const heroCatalog:Record<string,any>={};
  for(const hr of catalogRows)heroCatalog[String(hr.id)]={display_name:String(hr.display_name||hr.id),element:String(hr.element||'')};
  heroes=heroes.map((entry:any)=>{
   const hid=String(entry&&entry.hero_id||'');
   const meta=heroCatalog[hid];
   return Object.assign({},entry,{
    display_name:meta?meta.display_name:(entry.display_name||hid),
    element:meta?meta.element:(entry.element||''),
   });
  });
 }
 let hasEconomyLedger=false;
 if(portalHasTable(nk,'log_economy.resource_balance')){
  const bal=nk.sqlQuery('SELECT 1 FROM log_economy.resource_balance WHERE user_id=$1::uuid AND scope=$2 LIMIT 1',[userId,scope]);
  hasEconomyLedger=Boolean(bal&&bal.length>0);
 }
 return {
  character,
  profile,
  heroes,
  identity,
  storage_version:profileRow?String(profileRow.version||''):'',
  updated_at:profileRow&&profileRow.update_time?String(profileRow.update_time):null,
  has_economy_ledger:hasEconomyLedger,
 };
}

function rpcPortalCharacterUpdate(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any;
 try{if(payload.length>8192)throw Error();req=JSON.parse(payload||'{}');if(!req||Array.isArray(req)||typeof req!=='object')throw Error();}
 catch(_e){return portalError(400,'Invalid JSON request');}
 try{
  const userId=portalUuid(req.user_id);
  const serverId=portalServerId(req.server_id);
  if(req.generation===undefined||req.generation===null||req.generation==='')return portalError(400,'Invalid generation');
  const generation=portalInt(req.generation,-1,1,1000000);
  if(typeof req.reason!=='string'||req.reason.trim().length<3||req.reason.trim().length>500)return portalError(400,'Lý do chỉnh sửa phải từ 3 đến 500 ký tự');
  const reason=req.reason.trim();
  const hasDisplayName=req.display_name!==undefined;
  const hasLevel=req.level!==undefined;
  const hasExp=req.exp!==undefined;
  const hasVip=req.vip!==undefined;
  const hasStamina=req.stamina!==undefined;
  if(!hasDisplayName&&!hasLevel&&!hasExp&&!hasVip&&!hasStamina)return portalError(400,'Cần ít nhất một trường cần cập nhật');
  let nextDisplayName='';
  if(hasDisplayName){
   if(typeof req.display_name!=='string')return portalError(400,'Tên nhân vật không hợp lệ');
   nextDisplayName=req.display_name.trim();
   if(nextDisplayName.length<1||nextDisplayName.length>60)return portalError(400,'Tên nhân vật phải từ 1 đến 60 ký tự');
  }
  if(hasLevel&&(!Number.isSafeInteger(req.level)||req.level<1||req.level>200))return portalError(400,'Cấp độ phải từ 1 đến 200');
  if(hasExp&&(!Number.isSafeInteger(req.exp)||req.exp<0||req.exp>9007199254740991))return portalError(400,'Tu vi (EXP) không hợp lệ');
  if(hasVip&&(!Number.isSafeInteger(req.vip)||req.vip<0||req.vip>20))return portalError(400,'Cấp VIP phải từ 0 đến 20');
  if(hasStamina&&(!Number.isSafeInteger(req.stamina)||req.stamina<0||req.stamina>9999))return portalError(400,'Thể lực phải từ 0 đến 9999');

  const character=portalResolveCharacter(nk,userId,serverId,null);
  if(character.current_generation!==generation)return portalError(409,'Thế hệ máy chủ của nhân vật không khớp; vui lòng tải lại.');
  const scope=`${character.server_id}:g${generation}`;

  if((hasLevel||hasExp||hasStamina)&&portalHasTable(nk,'log_economy.resource_balance')){
   const bal=nk.sqlQuery('SELECT 1 FROM log_economy.resource_balance WHERE user_id=$1::uuid AND scope=$2 LIMIT 1',[userId,scope]);
   if(bal&&bal.length>0)return portalError(409,'Nhân vật đang gắn sổ cái kinh tế C277; không thể chỉnh trực tiếp level/exp/stamina vào Storage.');
  }

  if(typeof req.expected_version!=='string'||!req.expected_version||req.expected_version.length>128)
   return portalError(400,'expected_version is required');
  let requestId:string|null=null;
  if(req.request_id!==undefined&&req.request_id!==null&&req.request_id!==''){
   if(typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(req.request_id))
    return portalError(400,'Invalid request_id');
   requestId=req.request_id;
  }
  const patch:Record<string,unknown>={};
  if(hasDisplayName)patch.display_name=nextDisplayName;
  if(hasLevel)patch.level=req.level;
  if(hasExp)patch.exp=req.exp;
  if(hasVip)patch.vip=req.vip;
  if(hasStamina)patch.stamina=req.stamina;
  const rows=nk.sqlQuery('SELECT log_economy.admin_character_update($1::uuid,$2::uuid,$3,$4,$5,$6::jsonb,$7,$8) AS result',
   [ctx.userId,userId,character.server_id,generation,req.expected_version,JSON.stringify(patch),reason,requestId]);
  const committed=parseJsonb(rows[0]?.result);
  if(!committed||committed.success!==true||!committed.data)throw Error('ADMIN_COMMIT_UNAVAILABLE');
  return JSON.stringify({success:true,data:Object.assign({},committed.data,{character:Object.assign({},character,{generation})})});

 }catch(error){
  const message=String(error&&error.message||error);
  if(/PROFILE_VERSION_CONFLICT|CHARACTER_NOT_READY|ACCOUNT_NOT_ACTIVE|ADMIN_FINANCIAL_CHANGE_FORBIDDEN/.test(message))return portalError(409,'Profile changed or target unavailable; reload before retrying.');
  if(message==='Character not found')return portalError(404,message);
  if(message.indexOf('Invalid')===0)return portalError(400,message);
  return portalError(503,'Không thể cập nhật hồ sơ nhân vật');
 }
}

function portalInventoryGet(nk:nkruntime.Nakama,req:any):any {
 const userId=portalUuid(req.user_id),serverId=portalServerId(req.server_id),requestedGen=portalOptionalGeneration(req.generation);
 const search=portalText(req.search).trim().toLowerCase(),categoryFilter=portalText(req.category).trim(),rarityFilter=portalText(req.rarity).trim();
 const page=portalInt(req.page,1,1,100000),limit=portalInt(req.limit,20,1,100);
 const character=portalResolveCharacter(nk,userId,serverId,requestedGen);
 const storageKey=`${character.server_id}:g${character.generation}:items`;
 const invRows=nk.sqlQuery(
  `SELECT value::text,to_char(update_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS update_time
   FROM storage
   WHERE user_id=$1::uuid AND collection='player_inventory' AND key=$2
   LIMIT 1`,
  [userId,storageKey],
 );
 const invRow=invRows[0]||null;
 const invVal=invRow?parseJsonb(invRow.value):null;
 const rawItems:any[]=invVal&&Array.isArray(invVal.items)?invVal.items:[];
 const uniqueIds:string[]=[];
 for(const entry of rawItems){
  const itemId=entry&&typeof entry.item_id==='string'?entry.item_id:'';
  if(itemId&&uniqueIds.indexOf(itemId)<0)uniqueIds.push(itemId);
 }
 const catalogById:Record<string,any>={};
 if(uniqueIds.length>0){
  const itemRows=nk.sqlQuery(
   `SELECT id,display_name,category,rarity,icon_id,stackable,max_stack,tags,active
    FROM game_items WHERE id = ANY($1)`,
   [uniqueIds],
  );
  for(const r of itemRows){
   catalogById[String(r.id)]={
    display_name:String(r.display_name||r.id),
    category:String(r.category||''),
    rarity:String(r.rarity||'common'),
    icon_id:String(r.icon_id||''),
    stackable:Boolean(r.stackable),
    max_stack:Number(r.max_stack||1),
    tags:parseJsonb(r.tags)||[],
    active:Boolean(r.active),
   };
  }
 }
 const enriched=rawItems.map((entry:any)=>{
  const itemId=String(entry&&entry.item_id||'');
  const def=catalogById[itemId];
  const qty=Math.max(0,Number(entry&&entry.quantity!==undefined?entry.quantity:1));
  return {
   item_id:itemId,
   instance_id:entry&&entry.instance_id?String(entry.instance_id):null,
   quantity:qty,
   level:entry&&entry.level!==undefined&&entry.level!==null?Number(entry.level):null,
   durability:entry&&entry.durability!==undefined&&entry.durability!==null?Number(entry.durability):null,
   is_equipped:Boolean(entry&&entry.is_equipped===true),
   skill_id:entry&&entry.skill_id?String(entry.skill_id):null,
   acquired_at:entry&&entry.acquired_at?String(entry.acquired_at):null,
   display_name:def?def.display_name:itemId,
   category:def?def.category:String(entry&&entry.category||''),
   rarity:def?def.rarity:String(entry&&entry.rarity||'common'),
   icon_id:def?def.icon_id:'',
   stackable:def?def.stackable:true,
   max_stack:def?def.max_stack:999,
   tags:def?def.tags:[],
   active:def?def.active:true,
  };
 });
 const totalSlots=enriched.length;
 const totalQuantity=enriched.reduce((acc:number,item:any)=>acc+Number(item.quantity||0),0);
 const filtered=enriched.filter((item:any)=>{
  if(categoryFilter&&categoryFilter!=='all'&&item.category!==categoryFilter)return false;
  if(rarityFilter&&rarityFilter!=='all'&&item.rarity!==rarityFilter)return false;
  if(search){
   const hay=`${item.item_id} ${item.display_name} ${item.instance_id||''}`.toLowerCase();
   if(hay.indexOf(search)<0)return false;
  }
  return true;
 });
 const filteredCount=filtered.length;
 const totalPages=Math.max(1,Math.ceil(filteredCount/limit));
 const currentPage=Math.min(page,totalPages);
 const offset=(currentPage-1)*limit;
 const pagedItems=filtered.slice(offset,offset+limit);
 return {
  user_id:userId,
  server_id:character.server_id,
  generation:character.generation,
  storage_key:storageKey,
  updated_at:invRow&&invRow.update_time?String(invRow.update_time):null,
  total_slots:totalSlots,
  total_quantity:totalQuantity,
  filtered_count:filteredCount,
  pagination:{
   page:currentPage,
   limit,
   total_count:filteredCount,
   total_pages:totalPages,
  },
  items:pagedItems,
 };
}

function portalNormalizeChanges(raw:any):any[] {
 const parsed=parseJsonb(raw);
 if(!Array.isArray(parsed))return [];
 return parsed.map((c:any)=>({
  type:String(c&&c.type||'asset'),
  id:String(c&&c.id||''),
  delta:Number(c&&c.delta||0),
  balance_after:c&&c.balance_after!==undefined&&c.balance_after!==null?Number(c.balance_after):undefined,
 }));
}

function portalEpochIso(msVal:any,fallbackIso:string):string {
 const n=Number(msVal);
 if(Number.isFinite(n)&&n>0)return new Date(n).toISOString();
 return fallbackIso;
}

function portalCharacterLogsList(nk:nkruntime.Nakama,req:any):any {
 const userId=portalUuid(req.user_id),serverId=portalServerId(req.server_id),requestedGen=portalOptionalGeneration(req.generation);
 const sourceFilter=portalChoice(req.source,['all','item_request','mail_claim','economy_ledger','match_session','ad_reward','gift_code','admin_audit'],'all');
 const limit=portalInt(req.limit,30,1,50),offset=portalInt(req.offset,0,0,500);
 const character=portalResolveCharacter(nk,userId,serverId,requestedGen);
 const scope=`${character.server_id}:g${character.generation}`,prefix=`${scope}:`;

 const hasEconomyLedger=portalHasTable(nk,'log_economy.resource_operation')&&portalHasTable(nk,'log_economy.resource_ledger');
 const hasMatchSession=portalHasTable(nk,'log_economy.match_session');
 const hasAdminAudit=portalHasTable(nk,'admin_character_audit');
 const sourcesAvailable={
  item_request:true,
  mail_claim:true,
  economy_ledger:hasEconomyLedger,
  match_session:hasMatchSession,
  ad_reward:true,
  gift_code:true,
  admin_audit:hasAdminAudit,
 };

 const want=(src:string)=>sourceFilter==='all'||sourceFilter===src;
 const logs:any[]=[];

 if(want('item_request')){
  const rows=nk.sqlQuery(
   `SELECT key,value::text,to_char(create_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso
    FROM storage
    WHERE user_id=$1::uuid AND collection='player_item_requests' AND left(key,length($2))=$2
    ORDER BY create_time DESC LIMIT 150`,
   [userId,prefix],
  );
  for(const r of rows){
   const v=parseJsonb(r.value)||{};
   const fp=typeof v.fingerprint==='string'?parseJsonb(v.fingerprint):v.fingerprint;
   const actionName=Array.isArray(fp)&&fp.length>0?String(fp[0]):'item_request';
   const targetId=Array.isArray(fp)&&fp.length>1?String(fp[1]||''):'';
   const ref=String(r.key).slice(prefix.length);
   logs.push({
    id:`item_request:${r.key}`,
    source:'item_request',
    action:actionName,
    status:'committed',
    summary:targetId?`${actionName} (${targetId})`:`Thao tác vật phẩm (${actionName})`,
    reference:ref,
    at:portalEpochIso(v.created_at,String(r.created_iso||'')),
    asset_changes:portalNormalizeChanges(v.asset_changes),
    metadata:{operation:actionName,target_id:targetId||null},
   });
  }
 }

 if(want('mail_claim')){
  const rows=nk.sqlQuery(
   `SELECT key,value::text,to_char(update_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_iso
    FROM storage
    WHERE user_id=$1::uuid AND collection='player_mail_deliveries' AND left(key,length($2))=$2
    ORDER BY update_time DESC LIMIT 150`,
   [userId,prefix],
  );
  for(const r of rows){
   const v=parseJsonb(r.value)||{};
   const ref=String(r.key).slice(prefix.length);
   const srcType=String(v.source_type||'mail');
   const isClaimed=Boolean(v.claimed_at_ms);
   const status=isClaimed?'claimed':(v.already_claimed?'already_claimed':'delivered');
   logs.push({
    id:`mail_claim:${r.key}`,
    source:'mail_claim',
    action:isClaimed?'mail_claim':'mail_deliver',
    status,
    summary:`Thư (${srcType}) — ${isClaimed?'Đã nhận quà':(v.already_claimed?'Đã nhận trước đó':'Đã phát vào hộp thư')}`,
    reference:String(v.source_id||ref),
    at:portalEpochIso(v.claimed_at_ms||v.created_at_ms,String(r.updated_iso||'')),
    asset_changes:portalNormalizeChanges(v.asset_changes),
    metadata:{source_type:srcType,mail_id:ref},
   });
  }
 }

 if(want('economy_ledger')&&hasEconomyLedger){
  const hasCommandHash=portalHasColumn(nk,'log_economy','resource_operation','command_hash');
  const hasProfileReceipt=portalHasTable(nk,'log_economy.profile_command_receipt');
  const commandHashSelect=hasCommandHash?'o.command_hash,':'';
  const receiptSelect=hasProfileReceipt
   ?',EXISTS(SELECT 1 FROM log_economy.profile_command_receipt r WHERE r.operation_id=o.operation_id) AS has_hot_receipt'
   :'';
  const rows=nk.sqlQuery(
   `SELECT o.operation_id,o.source,o.ref_id,${commandHashSelect}
      to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso,
      COALESCE((
        SELECT json_agg(json_build_object(
          'type',l.asset_type,'id',l.asset_id,'delta',l.delta,'balance_after',l.balance_after
        ) ORDER BY l.entry_no)
        FROM log_economy.resource_ledger l
        WHERE l.operation_id=o.operation_id AND l.op_date=o.op_date
      ),'[]'::json)::text AS entries_raw${receiptSelect}
    FROM log_economy.resource_operation o
    WHERE o.user_id=$1::uuid AND o.scope=$2
    ORDER BY o.created_at DESC LIMIT 150`,
   [userId,scope],
  );
  for(const r of rows){
   const changes=portalNormalizeChanges(r.entries_raw);
   const src=String(r.source||'economy');
   const meta:Record<string,unknown>={ref_id:String(r.ref_id||'')};
   if(r.command_hash)meta.command_hash=String(r.command_hash);
   if(hasProfileReceipt)meta.has_hot_receipt=Boolean(r.has_hot_receipt===true||r.has_hot_receipt==='t');
   logs.push({
    id:`economy_ledger:${r.operation_id}`,
    source:'economy_ledger',
    action:src,
    status:'committed',
    summary:`Sổ cái ${src} (${changes.length} biến động)`,
    reference:String(r.operation_id),
    at:String(r.created_iso||''),
    asset_changes:changes,
    metadata:meta,
   });
  }
 }

 if(want('match_session')&&hasMatchSession){
  const rows=nk.sqlQuery(
   `SELECT match_id::text,request_id,mode,rule_version,status,verdict,
      to_char(COALESCE(settled_at,started_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS event_iso,
      to_char(started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_iso
    FROM log_economy.match_session
    WHERE user_id=$1::uuid AND scope=$2
    ORDER BY started_at DESC LIMIT 150`,
   [userId,scope],
  );
  for(const r of rows){
   const mode=String(r.mode||'campaign');
   const st=String(r.status||'started');
   const verdict=r.verdict?String(r.verdict):'';
   logs.push({
    id:`match_session:${r.match_id}`,
    source:'match_session',
    action:mode,
    status:verdict?`${st}:${verdict}`:st,
    summary:`Phiên ${mode} (${st}${verdict?' · '+verdict:''})`,
    reference:String(r.match_id),
    at:String(r.event_iso||r.started_iso||''),
    asset_changes:[],
    metadata:{request_id:String(r.request_id||''),rule_version:String(r.rule_version||'')},
   });
  }
 }

 if(want('ad_reward')){
  const rows=nk.sqlQuery(
   `SELECT ad_session_id,placement_id,reward_type,reward_amount,status,delivery_source,
      to_char(COALESCE(consumed_at,granted_at,created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS event_iso
    FROM monetization_ad_rewards
    WHERE user_id=$1 AND target_server_id=$2 AND target_generation=$3
    ORDER BY created_at DESC LIMIT 150`,
   [userId,character.server_id,character.generation],
  );
  for(const r of rows){
   const amt=Number(r.reward_amount||0);
   const rType=String(r.reward_type||'');
   const status=String(r.status||'prepared');
   logs.push({
    id:`ad_reward:${r.ad_session_id}`,
    source:'ad_reward',
    action:String(r.placement_id||'ad_reward'),
    status,
    summary:`Quảng cáo ${String(r.placement_id||'')} (+${amt} ${rType})`,
    reference:String(r.ad_session_id),
    at:String(r.event_iso||''),
    asset_changes:(status==='granted'||status==='consumed')&&amt>0?[{type:'ad_reward',id:rType,delta:amt}]:[],
    metadata:{delivery_source:String(r.delivery_source||'ad'),placement_id:String(r.placement_id||'')},
   });
  }
 }

 if(want('gift_code')){
  const rows=nk.sqlQuery(
   `SELECT key AS code,value::text,
      to_char(create_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso
    FROM storage
    WHERE user_id=$1::uuid AND collection='gift_code_redemptions'
      AND value->>'server_id'=$2 AND COALESCE((value->>'generation')::INT,0)=$3
    ORDER BY create_time DESC LIMIT 150`,
   [userId,character.server_id,character.generation],
  );
  for(const r of rows){
   const v=parseJsonb(r.value)||{};
   const code=String(r.code||'');
   logs.push({
    id:`gift_code:${code}`,
    source:'gift_code',
    action:'redeem_gift_code',
    status:'redeemed',
    summary:`Đổi Gift Code ${code}`,
    reference:code,
    at:portalEpochIso(v.redeemed_at_ms,String(r.created_iso||'')),
    asset_changes:[],
    metadata:{mail_count:Array.isArray(v.mail_ids)?v.mail_ids.length:0,request_id:String(v.request_id||'')},
   });
  }
 }

 if(want('admin_audit')&&hasAdminAudit){
  const rows=nk.sqlQuery(
   `SELECT id::text,actor_id::text,action,before_data::text,after_data::text,reason,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso
    FROM admin_character_audit
    WHERE user_id=$1::uuid AND server_id=$2 AND generation=$3
    ORDER BY created_at DESC LIMIT 150`,
   [userId,character.server_id,character.generation],
  );
  for(const r of rows){
   logs.push({
    id:`admin_audit:${r.id}`,
    source:'admin_audit',
    action:String(r.action||'admin_update'),
    status:'audited',
    summary:`Quản trị viên chỉnh sửa: ${String(r.reason||'')}`,
    reference:`audit:${r.id}`,
    at:String(r.created_iso||''),
    asset_changes:[],
    metadata:{
     actor_id:String(r.actor_id||''),
     before:parseJsonb(r.before_data)||{},
     after:parseJsonb(r.after_data)||{},
    },
   });
  }
 }

 logs.sort((a:any,b:any)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0)||String(b.id).localeCompare(String(a.id)));
 const totalCount=logs.length;
 const paged=logs.slice(offset,offset+limit);
 const nextOffset=offset+paged.length<totalCount?offset+paged.length:null;
 return {
  user_id:userId,
  server_id:character.server_id,
  generation:character.generation,
  scope,
  sources_available:sourcesAvailable,
  total_count:totalCount,
  next_offset:nextOffset,
  logs:paged,
 };
}

function portalValidUuid(value:any):string {
 const v=portalText(value);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))throw Error('Invalid UUID');
 return v;
}
function portalOptionalDate(value:any):string|null {
 if(value===undefined||value===null||String(value).trim()==='')return null;
 const v=String(value).trim();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v))throw Error('Invalid date format');
 return v;
}
function portalOptionalInstant(value:any):string|null {
 if(value===undefined||value===null||String(value).trim()==='')return null;
 const v=String(value).trim();
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)||!Number.isFinite(Date.parse(v)))throw Error('Invalid timestamp format');
 return new Date(v).toISOString();
}
function rpcPortalUserLogsQuery(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any;try{if(payload.length>8192)throw Error();req=JSON.parse(payload||'{}');}catch(_){return portalError(400,'Invalid JSON request');}
 try {
  const userId=portalValidUuid(req.user_id);
  const dataset=String(req.dataset||'ledger');
  if(['ledger','matches','operations','audit'].indexOf(dataset)<0)return portalError(400,'Invalid dataset');
  const fromDate=portalOptionalDate(req.from_date);
  const toDate=portalOptionalDate(req.to_date);
  const limit=Math.min(100,Math.max(1,Math.floor(Number(req.limit||50))));
  const offset=Math.max(0,Math.floor(Number(req.offset||0)));
  let rows:any[]=[]; let total=0;
  if(dataset==='ledger'){
   const params:any[]=[userId]; let cond='user_id=$1::uuid';
   if(fromDate){params.push(fromDate);cond+=` AND op_date >= $${params.length}::date`;}
   if(toDate){params.push(toDate);cond+=` AND op_date <= $${params.length}::date`;}
   total=Number(nk.sqlQuery(`SELECT count(*)::int AS c FROM log_economy.resource_ledger WHERE ${cond}`,params)[0]?.c||0);
   params.push(limit,offset);
   rows=nk.sqlQuery(`SELECT operation_id,entry_no,op_date::text,scope,asset_type,asset_id,delta::text,balance_after::text,COALESCE(rule_version,'') AS rule_version,(exported_at IS NOT NULL) AS exported,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso FROM log_economy.resource_ledger WHERE ${cond} ORDER BY op_date DESC,ledger_id DESC LIMIT $${params.length-1} OFFSET $${params.length}`,params);
  }else if(dataset==='matches'){
   const params:any[]=[userId]; let cond='m.user_id=$1::uuid';
   if(fromDate){params.push(fromDate);cond+=` AND (m.started_at AT TIME ZONE 'UTC')::date >= $${params.length}::date`;}
   if(toDate){params.push(toDate);cond+=` AND (m.started_at AT TIME ZONE 'UTC')::date <= $${params.length}::date`;}
   total=Number(nk.sqlQuery(`SELECT count(*)::int AS c FROM log_economy.match_session m WHERE ${cond}`,params)[0]?.c||0);
   params.push(limit,offset);
   rows=nk.sqlQuery(`SELECT m.match_id::text,m.scope,m.mode,m.rule_version,m.status,COALESCE(m.verdict,'') AS verdict,COALESCE(w.observed_verdict,'') AS observed_verdict,COALESCE(w.enforcement_decision,'') AS enforcement_decision,(m.pack_sha256 IS NOT NULL) AS has_pack,to_char(m.started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso FROM log_economy.match_session m LEFT JOIN log_economy.campaign_wave_observation w ON w.match_id=m.match_id WHERE ${cond} ORDER BY m.started_at DESC,m.match_id DESC LIMIT $${params.length-1} OFFSET $${params.length}`,params);
  }else if(dataset==='operations'){
   const params:any[]=[userId]; let cond='user_id=$1::uuid';
   if(fromDate){params.push(fromDate);cond+=` AND op_date >= $${params.length}::date`;}
   if(toDate){params.push(toDate);cond+=` AND op_date <= $${params.length}::date`;}
   total=Number(nk.sqlQuery(`SELECT count(*)::int AS c FROM log_economy.resource_operation WHERE ${cond}`,params)[0]?.c||0);
   params.push(limit,offset);
   rows=nk.sqlQuery(`SELECT operation_id,scope,source,COALESCE(ref_id,'') AS ref_id,op_date::text,ledger_entry_count,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso FROM log_economy.resource_operation WHERE ${cond} ORDER BY op_date DESC,created_at DESC LIMIT $${params.length-1} OFFSET $${params.length}`,params);
  }else{
   const params:any[]=[userId]; let cond='target_id=$1';
   if(fromDate){params.push(fromDate);cond+=` AND (created_at AT TIME ZONE 'UTC')::date >= $${params.length}::date`;}
   if(toDate){params.push(toDate);cond+=` AND (created_at AT TIME ZONE 'UTC')::date <= $${params.length}::date`;}
   total=Number(nk.sqlQuery(`SELECT count(*)::int AS c FROM log_economy.admin_audit_event WHERE ${cond}`,params)[0]?.c||0);
   params.push(limit,offset);
   rows=nk.sqlQuery(`SELECT audit_id,actor_id,scope,action,reason,payload_sha256,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_iso FROM log_economy.admin_audit_event WHERE ${cond} ORDER BY created_at DESC,audit_id DESC LIMIT $${params.length-1} OFFSET $${params.length}`,params);
  }
  const coldParams:any[]=[]; let coldCond='1=1';
  if(fromDate){coldParams.push(fromDate);coldCond+=` AND op_date >= $${coldParams.length}::date`;}
  if(toDate){coldParams.push(toDate);coldCond+=` AND op_date <= $${coldParams.length}::date`;}
  const coldRows=nk.sqlQuery(`SELECT DISTINCT op_date::text FROM log_economy.cold_archive_export WHERE ${coldCond} ORDER BY 1 DESC LIMIT 60`,coldParams);
  return JSON.stringify({success:true,data:{user_id:userId,dataset,from_date:fromDate,to_date:toDate,total,rows,cold_archive_dates:coldRows.map((r:any)=>String(r.op_date))}});
 }catch(error){
  const message=String(error&&error.message||error);
  if(message.indexOf('Invalid')===0)return portalError(400,message);
  logger.error('admin_user_logs_query failed: %s',message);
  return portalError(503,'Log query unavailable');
 }
}
function rpcPortalRegulatoryExportCreate(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any;try{if(payload.length>8192)throw Error();req=JSON.parse(payload||'{}');}catch(_){return portalError(400,'Invalid JSON request');}
 try {
  const targetUserId=portalValidUuid(req.user_id);
  const fromDate=portalOptionalDate(req.from_date);const toDate=portalOptionalDate(req.to_date);
  const fromAt=portalOptionalInstant(req.from_at)|| (fromDate?fromDate+'T00:00:00.000Z':null);
  const toAt=portalOptionalInstant(req.to_at)|| (toDate?new Date(Date.parse(toDate+'T00:00:00.000Z')+86400000).toISOString():null);
  if(!fromAt||!toAt)return portalError(400,'from_at/to_at or from_date/to_date are required');
  const scope=String(req.scope||'all').trim()||'all';
  const datasets=Array.isArray(req.datasets)?req.datasets.map((d:any)=>String(d)):[];
  const legalBasis=String(req.legal_basis||'');
  const refDocNo=String(req.reference_doc_no||'').trim();
  const reason=String(req.reason||'').trim();
  const format=String(req.export_format||'json');
  const res=nk.sqlQuery('SELECT log_economy.create_regulatory_export_job_v2($1::uuid,$2::uuid,$3,$4::timestamptz,$5::timestamptz,$6::text[],$7,$8,$9,$10) AS job',
   [ctx.userId,targetUserId,scope,fromAt,toAt,datasets,format,legalBasis,refDocNo,reason]);
  return JSON.stringify({success:true,data:parseJsonb(res[0]?.job)});
 }catch(error){
  const message=String(error&&error.message||error);
  if(message.indexOf('USER_NOT_FOUND')>=0)return portalError(404,'User not found');
  if(message.indexOf('INVALID_')>=0||message.indexOf('Invalid')===0)return portalError(400,message);
  logger.error('admin_regulatory_export_create failed: %s',message);
  return portalError(503,'Regulatory export unavailable');
 }
}
function rpcPortalRegulatoryExportList(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any={};try{if(payload)req=JSON.parse(payload);}catch(_){return portalError(400,'Invalid JSON request');}
 try {
  const targetUserId=req.user_id?portalValidUuid(req.user_id):null;
  const limit=Math.min(100,Math.max(1,Math.floor(Number(req.limit||30))));
  const res=nk.sqlQuery('SELECT log_economy.list_regulatory_export_jobs($1::uuid,$2) AS jobs',[targetUserId,limit]);
  return JSON.stringify({success:true,data:{jobs:parseJsonb(res[0]?.jobs)||[]}});
 }catch(error){
  const message=String(error&&error.message||error);
  if(message.indexOf('Invalid')===0)return portalError(400,message);
  logger.error('admin_regulatory_export_list failed: %s',message);
  return portalError(503,'Regulatory export list unavailable');
 }
}
function rpcPortalRegulatoryExportDownload(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 let req:any;try{req=JSON.parse(payload||'{}');}catch(_){return portalError(400,'Invalid JSON request');}
 try {
  const jobId=portalValidUuid(req.job_id);
  const reason=String(req.reason||'Tải gói hồ sơ pháp lý').trim();
  const res=nk.sqlQuery('SELECT log_economy.download_regulatory_export_job($1::uuid,$2::uuid,$3) AS artifact',[ctx.userId,jobId,reason]);
  return JSON.stringify({success:true,data:parseJsonb(res[0]?.artifact)});
 }catch(error){
  const message=String(error&&error.message||error);
  if(message.indexOf('REGULATORY_EXPORT_NOT_FOUND')>=0)return portalError(404,'Export job not found');
  if(message.indexOf('REGULATORY_EXPORT_')>=0)return portalError(409,message);
  if(message.indexOf('Invalid')===0)return portalError(400,message);
  logger.error('admin_regulatory_export_download failed: %s',message);
  return portalError(503,'Regulatory export download unavailable');
 }
}
function rpcPortalLogHealthSummary(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,_payload:string):string {
 if(!ctx.userId||!isConfigAdmin(ctx))return portalError(403,'Forbidden');
 try {
  const res=nk.sqlQuery('SELECT log_economy.admin_log_health_summary() AS summary',[]);
  return JSON.stringify({success:true,data:parseJsonb(res[0]?.summary)});
 }catch(error){
  logger.error('admin_log_health_summary failed: %s',String(error));
  return portalError(503,'Log health summary unavailable');
 }
}

function rpcAdminHeroBalanceSave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!ctx.userId || !isConfigAdmin(ctx)) return portalError(403, "Forbidden");
    let req;
    try { req = JSON.parse(payload); } catch (_) { return portalError(400, "Invalid JSON request"); }
    if (!req || typeof req.hero_id !== "string" || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(req.hero_id) ||
        !validStatBalance(req.balance_x) || !validStatBalance(req.expected_balance_x)) return portalError(400, "Invalid Balance X ranges");
    try {
        const rows = nk.sqlQuery("SELECT public.save_hero_balance_x($1,$2::jsonb,$3::jsonb,$4) AS balance_x",
            [req.hero_id, JSON.stringify(req.balance_x), JSON.stringify(req.expected_balance_x), ctx.userId]);
        if (!rows.length || rows[0].balance_x == null) return portalError(409, "Hero balance changed. Reload before saving.");
        return JSON.stringify({success:true,data:{balance_x:parseJsonb(rows[0].balance_x)}});
    } catch (_) {
        logger.error("Hero Balance X update failed");
        return portalError(503, "Hero balance unavailable");
    }
}

function rpcAdminHeroUpdate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!ctx.userId || !isConfigAdmin(ctx)) return portalError(403, "Forbidden");
    let req: any;
    try {
        if (!payload || payload.length > 40000) throw Error();
        req = JSON.parse(payload);
    } catch (_) {
        return portalError(400, "Yêu cầu không hợp lệ.");
    }
    if (!req || typeof req.hero_id !== "string" || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(req.hero_id)) {
        return portalError(400, "hero_id không hợp lệ.");
    }
    const existingRows = nk.sqlQuery("SELECT * FROM game_heroes WHERE id = $1", [req.hero_id]);
    if (!existingRows.length) return portalError(404, "Không tìm thấy anh hùng.");
    const existing = processHero(existingRows[0]);

    let nextAttributes = Object.assign({}, existing.attributes || {});
    if (req.attributes !== undefined) {
        if (!req.attributes || typeof req.attributes !== "object" || Array.isArray(req.attributes)) {
            return portalError(422, "Thuộc tính cơ bản không hợp lệ.");
        }
        const cleaned: Record<string, number> = {};
        for (const key of Object.keys(req.attributes)) {
            const val = req.attributes[key];
            if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > 1e12) {
                return portalError(422, "Giá trị thuộc tính không hợp lệ: " + key);
            }
            cleaned[key] = val;
        }
        if (typeof cleaned.hp !== "number" || cleaned.hp <= 0 || typeof cleaned.atk !== "number" || cleaned.atk <= 0) {
            return portalError(422, "HP và ATK cơ bản phải lớn hơn 0.");
        }
        if (cleaned.move_speed !== undefined && cleaned.move_speed <= 0) {
            return portalError(422, "Tốc độ di chuyển phải lớn hơn 0.");
        }
        if (cleaned.attack_speed !== undefined && cleaned.attack_speed <= 0) {
            return portalError(422, "Tốc độ đánh phải lớn hơn 0.");
        }
        if (cleaned.crit_rate !== undefined && (cleaned.crit_rate < 0 || cleaned.crit_rate > 1)) {
            return portalError(422, "Tỷ lệ bạo kích phải từ 0 đến 1.");
        }
        if (cleaned.crit_damage !== undefined && (cleaned.crit_damage < 1 || cleaned.crit_damage > 10)) {
            return portalError(422, "Sát thương bạo kích phải từ 1 đến 10.");
        }
        if (cleaned.luck !== undefined && (cleaned.luck < 0 || cleaned.luck > 70)) {
            return portalError(422, "May mắn phải từ 0 đến 70.");
        }
        nextAttributes = Object.assign(nextAttributes, cleaned);
    }

    let nextGrowth = Object.assign({}, existing.level_up_stats || {});
    if (req.level_up_stats !== undefined) {
        if (!req.level_up_stats || typeof req.level_up_stats !== "object" || Array.isArray(req.level_up_stats)) {
            return portalError(422, "Thuộc tính tăng trưởng không hợp lệ.");
        }
        const cleaned: Record<string, number> = {};
        for (const key of Object.keys(req.level_up_stats)) {
            const val = req.level_up_stats[key];
            if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > 1e12) {
                return portalError(422, "Giá trị tăng trưởng không hợp lệ: " + key);
            }
            cleaned[key] = val;
        }
        nextGrowth = Object.assign(nextGrowth, cleaned);
    }

    let nextBalance = Array.isArray(existing.balance_x) ? existing.balance_x : [];
    if (req.balance_x !== undefined) {
        if (!validStatBalance(req.balance_x)) {
            return portalError(422, "Khoảng Balance X không hợp lệ.");
        }
        nextBalance = req.balance_x;
    }

    let nextBalanceStats = existing.balance_stats && typeof existing.balance_stats === "object" && !Array.isArray(existing.balance_stats)
        ? Object.assign({}, existing.balance_stats)
        : {};
    if (req.balance_stats !== undefined) {
        if (!req.balance_stats || typeof req.balance_stats !== "object" || Array.isArray(req.balance_stats)) {
            return portalError(422, "Cấu hình balance_stats không hợp lệ.");
        }
        for (const k of Object.keys(req.balance_stats)) {
            if (!validStatBalance(req.balance_stats[k])) {
                return portalError(422, "Khoảng balance_stats không hợp lệ cho chỉ số: " + k);
            }
        }
        nextBalanceStats = req.balance_stats;
    }

    let nextCombatRates = existing.combat_rates && typeof existing.combat_rates === "object" && !Array.isArray(existing.combat_rates)
        ? Object.assign({}, existing.combat_rates)
        : {};
    if (req.combat_rates !== undefined) {
        if (!req.combat_rates || typeof req.combat_rates !== "object" || Array.isArray(req.combat_rates)) {
            return portalError(422, "Cấu hình combat_rates không hợp lệ.");
        }
        for (const k of ["hp", "atk", "def"]) {
            const arr = req.combat_rates[k];
            if (!Array.isArray(arr) || arr.length < 1 || arr.length > 1000 || arr.some((v: unknown) => typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
                return portalError(422, "Tỷ lệ tăng cấp trong trận không hợp lệ cho: " + k);
            }
        }
        nextCombatRates = { hp: req.combat_rates.hp, atk: req.combat_rates.atk, def: req.combat_rates.def };
    }

    let nextVisualScale = typeof existing.visual_scale === "number" && Number.isFinite(existing.visual_scale) ? existing.visual_scale : 1.0;
    if (req.visual_scale !== undefined) {
        if (typeof req.visual_scale !== "number" || !Number.isFinite(req.visual_scale) || req.visual_scale < 0.1 || req.visual_scale > 5.0) {
            return portalError(422, "Tỷ lệ scale phải nằm trong khoảng 0.1 đến 5.0.");
        }
        nextVisualScale = req.visual_scale;
    }

    let nextDisplayName = String(existing.display_name || req.hero_id);
    if (req.display_name !== undefined) {
        if (typeof req.display_name !== "string" || !req.display_name.trim() || req.display_name.trim().length > 120) {
            return portalError(422, "Tên hiển thị không hợp lệ.");
        }
        nextDisplayName = req.display_name.trim();
    }

    let nextRole = String(existing.role || "");
    if (req.role !== undefined) {
        if (typeof req.role !== "string" || req.role.length > 120) return portalError(422, "Vai trò không hợp lệ.");
        nextRole = req.role.trim();
    }

    let nextDescription = String(existing.description || "");
    if (req.description !== undefined) {
        if (typeof req.description !== "string" || req.description.length > 2000) return portalError(422, "Mô tả không hợp lệ.");
        nextDescription = req.description.trim();
    }

    let nextAutoBasic = existing.auto_basic_attack !== false;
    if (req.auto_basic_attack !== undefined) {
        if (typeof req.auto_basic_attack !== "boolean") return portalError(422, "auto_basic_attack không hợp lệ.");
        nextAutoBasic = req.auto_basic_attack;
    }

    const v2Catalog = typeof v2ReadCatalog === "function" ? v2ReadCatalog(nk) : null;
    let nextProfessionId: string | null = existing.profession_id ? String(existing.profession_id) : null;
    let professionChanged = false;
    if (req.profession_id !== undefined && req.profession_id !== null && String(req.profession_id).trim() !== "") {
        const pid = String(req.profession_id).trim();
        if (v2Catalog && !isProfessionAllowedForRoleC366(v2Catalog, pid, "hero")) {
            return portalError(422, `Nghề "${pid}" không hợp lệ cho Anh hùng (từ chối nghề Creep hoặc không tồn tại).`);
        }
        professionChanged = nextProfessionId !== pid;
        nextProfessionId = pid;
    }

    let nextScalingOverride: Record<string, any> =
        existing.scaling_override && typeof existing.scaling_override === "object" && !Array.isArray(existing.scaling_override)
            ? Object.assign({}, existing.scaling_override)
            : {};
    if (professionChanged && req.scaling_override === undefined) {
        nextScalingOverride = {};
    } else if (req.scaling_override !== undefined) {
        if (req.scaling_override === null || (typeof req.scaling_override === "object" && !Array.isArray(req.scaling_override) && Object.keys(req.scaling_override).length === 0)) {
            nextScalingOverride = {};
        } else if (typeof req.scaling_override === "object" && !Array.isArray(req.scaling_override)) {
            const ov: any = Object.assign({}, req.scaling_override);
            if (ov.mode !== undefined && ov.mode !== "weighted" && ov.mode !== "atk_only") {
                return portalError(422, "scaling_override.mode phải là 'weighted' hoặc 'atk_only'.");
            }
            if (ov.weights !== undefined) {
                const wc = validateWeightsC366(ov.weights, nextProfessionId || "");
                if (!wc.ok || !wc.normalized) return portalError(422, "Trọng số ghi đè không hợp lệ: " + wc.error);
                ov.weights = wc.normalized;
            }
            if (nextProfessionId) ov.profession_id = nextProfessionId;
            nextScalingOverride = ov;
        } else {
            return portalError(422, "scaling_override không hợp lệ.");
        }
    }

    try {
        const updatedRows = nk.sqlQuery(
            `UPDATE game_heroes
             SET display_name = $2,
                 role = $3,
                 description = $4,
                 auto_basic_attack = $5,
                 visual_scale = $6,
                 attributes = $7::jsonb,
                 level_up_stats = $8::jsonb,
                 balance_x = $9::jsonb,
                 balance_stats = $10::jsonb,
                 combat_rates = $11::jsonb,
                 profession_id = $12,
                 scaling_override = $13::jsonb,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                req.hero_id,
                nextDisplayName,
                nextRole,
                nextDescription,
                nextAutoBasic,
                nextVisualScale,
                JSON.stringify(nextAttributes),
                JSON.stringify(nextGrowth),
                JSON.stringify(nextBalance),
                JSON.stringify(nextBalanceStats),
                JSON.stringify(nextCombatRates),
                nextProfessionId,
                JSON.stringify(nextScalingOverride),
            ],
        );
        if (!updatedRows.length) return portalError(404, "Không tìm thấy anh hùng.");
        logger.info(JSON.stringify({ event: "hero.admin.draft_saved", actor: ctx.userId, hero_id: req.hero_id }));
        return JSON.stringify({ success: true, data: processHero(updatedRows[0]) });
    } catch (e) {
        logger.error("admin_hero_update failed: %s", String(e));
        return portalError(503, "Không thể lưu thông số anh hùng.");
    }
}

function rpcAdminSkillPolicySave(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    if (!ctx.userId || !isConfigAdmin(ctx)) return portalError(403, "Forbidden");
    let req:any;
    try { req = JSON.parse(payload); } catch (_) { return portalError(400,"Invalid JSON"); }
    if (!req || !/^hero_[0-9]+_skill_[1-4]$/.test(req.id) || !Number.isInteger(req.level)) return portalError(400,"Invalid skill");
    const rows = nk.sqlQuery("SELECT id,levels,description,metadata FROM game_skills WHERE id=$1",[req.id]);
    if (!rows.length) return portalError(404,"Unknown skill");
    const row = rows[0], levels = parseJsonb(row.levels), meta = parseJsonb(row.metadata);
    const previous = JSON.stringify(levels);
    const tier = levels.filter((x:any)=>x.level===req.level)[0];
    if (!tier || !tier.policy_note || tier.policy_note.vi!==req.expected_note) return portalError(409,"Dữ liệu đã đổi. Vui lòng tải lại.");
    const labels:{[key:string]:string[]} = {
        impact_stun_duration:["Choáng khi sen nở","Bloom stun"],
        shatter_freeze_duration:["Đóng băng khi kính vỡ","Shatter freeze"],
        mark_first_stun:["Choáng quyền 4","Punch 4 stun"], mark_last_stun:["Choáng quyền 20","Punch 20 stun"],
        union_stun:["Choáng hợp trận","Union stun"], quake_stun:["Choáng địa chấn","Quake stun"]
    };
    const vi:string[]=[], en:string[]=[];
    if (tier.pierce_policy && !tier.shield_note) {
        if (req.pierce_policy!=="normal" && req.pierce_policy!=="unblockable") return portalError(400,"Invalid pierce policy");
        tier.pierce_policy=req.pierce_policy;
        vi.push(tier.pierce_policy==="normal"?"Có thể bị khiên chặn.":"Xuyên khiên chặn đòn.");
        en.push(tier.pierce_policy==="normal"?"Blockable.":"Bypasses projectile shields.");
    }
    for (const key of Object.keys(tier.effect_policies||{})) {
        const e=req.effect_policies && req.effect_policies[key];
        if (!labels[key] || !e || typeof e.chance!=="number" || !(e.chance>=0 && e.chance<=1) ||
            typeof e.uncleansable!=="boolean" || ["normal","unresistable"].indexOf(e.resistance_policy)<0) return portalError(400,"Invalid policy");
        const policy={chance:e.chance,uncleansable:e.uncleansable,resistance_policy:e.resistance_policy};
        tier.effect_policies[key]=policy;
        if (key==="impact_stun_duration") for (const effect of tier.effects||[]) if (effect.id==="holy_stun") Object.assign(effect,policy);
        const pct=" "+Number((e.chance*100).toFixed(4))+"%";
        vi.push(labels[key][0]+pct+(e.resistance_policy==="normal"?", có thể kháng":", không thể kháng")+(e.uncleansable?", không thể thanh tẩy.":"."));
        en.push(labels[key][1]+pct+(e.resistance_policy==="normal"?", resistible":", irresistible")+(e.uncleansable?", cannot be cleansed.":"."));
    }
    const old=tier.policy_note;
    const next={vi:vi.join(" "),en:en.join(" ")};
    const strip=(text:string)=>String(text||"").replace(old.vi,"").replace(old.en,"").trim();
    tier.ui_description_rows=tier.ui_description_rows.filter((x:string)=>x!==old.vi).concat(next.vi);
    tier.description_rows=tier.description_rows.filter((x:string)=>x!==old.en).concat(next.en);
    tier.policy_note=next;
    const result=nk.sqlQuery(`UPDATE game_skills SET levels=$2::jsonb,description=$3,metadata=jsonb_set(metadata,'{ui_description}',to_jsonb($4::text)),updated_at=now()
        WHERE id=$1 AND levels=$5::jsonb AND description=$6 AND metadata=$7::jsonb RETURNING id`,
        [req.id,JSON.stringify(levels),strip(row.description),strip(meta.ui_description),previous,row.description,JSON.stringify(meta)]);
    if (!result.length) return portalError(409,"Dữ liệu đã đổi. Vui lòng tải lại.");
    logger.info("C378 draft %s level %s by %s",req.id,String(req.level),ctx.userId);
    return JSON.stringify({success:true,note:next.vi});
}
