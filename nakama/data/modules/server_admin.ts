// C263: bounded single-user extraction; SQL selects only public account fields.
const adminPlayerDataExport:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
 const denied=requireServerAdmin(ctx);if(denied)return denied;
 let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
 if(!req||typeof req.user_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.user_id))return serverFailure('INVALID_USER_ID',400,'User ID không hợp lệ');
 const account=nk.sqlQuery('SELECT id,username,display_name,create_time,update_time,disable_time FROM users WHERE id=$1::uuid',[req.user_id]);
 if(!account.length)return serverFailure('USER_NOT_FOUND',404,'Không tìm thấy người chơi');
 const playtime=nk.sqlQuery('SELECT game_id,day,seconds::text AS recorded_seconds FROM compliance_playtime WHERE user_id=$1::uuid ORDER BY day,game_id LIMIT 10001',[req.user_id]);
 if(playtime.length>10000)return serverFailure('EXPORT_TOO_LARGE',413,'Dữ liệu vượt giới hạn xuất');
 const characters=nk.sqlQuery('SELECT server_id,generation,status,created_at,last_entered_at FROM player_characters WHERE account_id=$1::uuid ORDER BY server_id',[req.user_id]);
 const identity=nk.sqlQuery(`SELECT collection,key,jsonb_build_object('full_name',value->'full_name','birth_date',value->'birth_date','phone_number',value->'phone_number','guardian_name',value->'guardian_name','guardian_birth_date',value->'guardian_birth_date','phone_owner',value->'phone_owner','is_phone_verified',value->'is_phone_verified','verified_at',value->'verified_at','email',value->'email')::text AS profile FROM storage WHERE user_id=$1::uuid AND ((collection='compliance_activation' AND key='profile') OR (collection='player_compliance_profiles' AND key='profile')) ORDER BY collection`,[req.user_id]);
 const inventory=nk.sqlQuery(`SELECT key,(value->'items')::text AS items,update_time FROM storage WHERE user_id=$1::uuid AND collection='player_inventory' ORDER BY key LIMIT 10001`,[req.user_id]);
 const resources=nk.sqlQuery(`SELECT key,(value->'resources')::text AS resources,update_time FROM storage WHERE user_id=$1::uuid AND collection='player_profiles' ORDER BY key LIMIT 10001`,[req.user_id]);
 const payments=nk.sqlQuery(accountHistoryQuery(),[req.user_id,'','','',10001]);
 for(const row of identity)if(typeof row.profile==='string')row.profile=JSON.parse(row.profile);
 for(const row of inventory)if(typeof row.items==='string')row.items=JSON.parse(row.items);
 for(const row of resources)if(typeof row.resources==='string')row.resources=JSON.parse(row.resources);
 const archiveResponse=nk.httpRequest('http://account-identity:8080/account/internal/player-export','POST',{'Content-Type':'application/json','Authorization':'Bearer '+ctx.env.ACCOUNT_IDENTITY_SECRET},JSON.stringify({user_id:req.user_id}),10000);
 if(archiveResponse.code!==200)return serverFailure('ARCHIVE_UNAVAILABLE',503,'Không thể đọc danh tính lưu trữ; chưa tạo file xuất.');
 const archived=JSON.parse(archiveResponse.body);
 if(archived.success!==true||!Array.isArray(archived.records))return serverFailure('ARCHIVE_UNAVAILABLE',503,'Phản hồi danh tính lưu trữ không hợp lệ');
 if(inventory.length>10000||resources.length>10000||payments.length>10000)return serverFailure('EXPORT_TOO_LARGE',413,'Dữ liệu vượt giới hạn xuất');
 const exportRequestId=typeof req.request_id==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(req.request_id)?req.request_id:nk.uuidv4();
 const exportReason=typeof req.reason==='string'&&req.reason.trim()?req.reason.trim().slice(0,500):'player_data_export';
 nk.sqlQuery(`WITH ins AS (
   INSERT INTO player_data_export_audit(actor_id,subject_id,reason,request_id)
   VALUES($1::uuid,$2::uuid,$3,$4) RETURNING id
  ) SELECT log_economy.record_admin_audit($1,'account',$2,'account','player_data_export',$3,$4,'{}'::jsonb,jsonb_build_object('export_audit_id',id)) FROM ins`,
  [ctx.userId,req.user_id,exportReason,exportRequestId]);
 return JSON.stringify({success:true,schema_version:3,generated_at:new Date().toISOString(),user_id:req.user_id,account:account[0],characters,playtime,identity,archived_identity:archived.records,inventory,resources,payments,warnings:['Thời gian là số giây đã ghi nhận; chưa bao gồm lease đang chạy.','Túi đồ và số dư là trạng thái hiện tại; chưa phải lịch sử mọi biến động.','Số tiền thanh toán chưa xác minh được giữ null; không suy từ giá catalog.'].concat(archived.warnings||[])});
};
// C143: registry administration and explicitly planned, generation-scoped lifecycle.
const adminAssetTrace:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(!req||typeof req!=='object'||Array.isArray(req)||typeof req.user_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.user_id)
        ||typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)||!Number.isSafeInteger(req.generation)||req.generation<1
        ||['item_request','mail_claim'].indexOf(req.source)<0)return serverFailure('INVALID_REQUEST',400,'Invalid trace scope');
    const prefix=req.server_id+':g'+req.generation+':',cursor=req.cursor===undefined?'':req.cursor,limit=req.limit===undefined?20:req.limit;
    if(typeof cursor!=='string'||cursor.length>240||(cursor!==''&&cursor.indexOf(prefix)!==0)||!Number.isSafeInteger(limit)||limit<1||limit>30)return serverFailure('INVALID_REQUEST',400,'Invalid pagination');
    const collection=req.source==='item_request'?'player_item_requests':'player_mail_deliveries';
    const rows=nk.sqlQuery(`SELECT key,value->'created_at' AS created_at,value->'claimed_at_ms' AS claimed_at_ms,
      value->>'fingerprint' AS fingerprint,value->>'source_type' AS source_type,value->'asset_changes' AS asset_changes
      FROM storage WHERE user_id=$1::uuid AND collection=$2 AND key LIKE $3 AND key>$4 ORDER BY key LIMIT $5`,
      [req.user_id,collection,prefix.replace(/_/g,'\\_')+'%',cursor,limit+1]);
    const more=rows.length>limit;if(more)rows.pop();
    return JSON.stringify({success:true,records:rows.map((r:any)=>({reference:r.key,at:r.claimed_at_ms||r.created_at||null,
      fingerprint:r.fingerprint||null,source_type:r.source_type||null,asset_changes:r.asset_changes||null})),next_cursor:more?rows[rows.length-1].key:''});
};
// Single source of truth for admin authorization. CONFIG_ADMIN_USER_ID accepts one UUID or a comma-separated list.
// Fail closed: empty/missing config, anonymous or non-listed callers are never admins.
function isConfigAdmin(ctx: nkruntime.Context): boolean {
    const uid=String(ctx.userId||'').trim().toLowerCase();
    if(!uid)return false;
    const allowed=String(ctx.env && ctx.env.CONFIG_ADMIN_USER_ID || '').split(',').map(s=>s.trim().toLowerCase()).filter(s=>s.length>0);
    return allowed.indexOf(uid)>=0;
}
function requireServerAdmin(ctx: nkruntime.Context): string|null {
    return isConfigAdmin(ctx) ? null : serverFailure('FORBIDDEN',403,'Forbidden');
}

// C308: read-only, generation-fenced boss and effective benefit inspection.
const THIEN_DAO_EXTENDED_DEFAULTS: Record<string, { defVal: number; min: number; max: number }> = {
    move_speed: { defVal: 370.44, min: 0, max: 1e6 },
    attack_speed: { defVal: 326.79, min: 0, max: 1e6 },
    attack_range: { defVal: 380, min: 0, max: 1e6 },
    crit_rate: { defVal: 0.05, min: 0, max: 1 },
    crit_damage: { defVal: 1.5, min: 1, max: 10 },
    regen_percent_per_10s: { defVal: 0, min: 0, max: 1 },
    element_resist_pct: { defVal: 0, min: 0, max: 100 },
};
function roundTd4(v: number): number { return Math.round(v * 10000) / 10000; }

const adminThienDaoCharacterGet:nkruntime.RpcFunction=(ctx,_logger,nk,_payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    const rows=nk.sqlQuery("SELECT payload->'boss_character' AS character, payload->'boss_combat' AS boss_combat, payload->'boss_level' AS boss_level, md5(payload::text) AS revision FROM game_content_configs WHERE id='thien_dao' AND active",[]);
    if(!rows.length||!rows[0].character)return serverFailure('BOSS_CHARACTER_UNAVAILABLE',503,'Boss character is not installed');
    return JSON.stringify({
        success:true,
        character:parseJsonb(rows[0].character),
        ...(rows[0].boss_combat ? { boss_combat: parseJsonb(rows[0].boss_combat) } : {}),
        ...(rows[0].boss_level !== undefined && rows[0].boss_level !== null ? { boss_level: Number(parseJsonb(rows[0].boss_level)) } : { boss_level: 100 }),
        revision:rows[0].revision,
    });
};
const adminThienDaoCharacterSave:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const character=req?.character,base=character?.base_attributes,growth=character?.growth_per_level;
    const balanceValid=validStatBalance(character?.balance_x);
    const version=character?.formula_version ?? 1;
    const rawPerStat=character?.balance_stats;
    let perStatValid=true;
    const cleanPerStat: Record<string, StatBalanceBand[]> = {};
    if(rawPerStat!==undefined){
        if(!rawPerStat||typeof rawPerStat!=='object'||Array.isArray(rawPerStat))perStatValid=false;
        else for(const k of Object.keys(rawPerStat)){
            const sb=rawPerStat[k];
            if(!validStatBalance(sb)){perStatValid=false;break;}
            if(version===2&&cumulativeV2(sb,100,sb.slice(-1)[0]?.to_level)<0){perStatValid=false;break;}
            cleanPerStat[k]=sb;
        }
    }
    const levelFactorFor=(k:string)=>{
        if(version===2 && balanceValid){
            const sb=cleanPerStat[k] ?? character.balance_x;
            return cumulativeV2(sb,100,sb.slice(-1)[0]?.to_level);
        }
        return balanceValid&&character.balance_x.length ? statBalanceLevelFactor(character.balance_x,100) : 99;
    };
    const levelFactor=levelFactorFor('hp');
    const cleanBase: Record<string, number> = {};
    const cleanGrowth: Record<string, number> = {};
    let statsValid = !!character && character.id==='thien_dao_ha_gioi' && character.display_name==='Thiên Đạo Hạ Giới'
        && balanceValid && perStatValid && !!base && !!growth && levelFactor>=0 && (version===1||version===2)
        && ['hp','atk','def'].every(k=>{
            const lf=levelFactorFor(k);
            const ok = lf>=0&&Number.isFinite(base[k])&&base[k]>=0&&base[k]<=1e12
                &&Number.isFinite(growth[k])&&growth[k]>=0&&growth[k]<=1e12
                &&Number.isSafeInteger(Math.round(base[k]+lf*growth[k]))
                &&base[k]+lf*growth[k]<=1e12;
            if(ok){ cleanBase[k]=roundTd4(base[k]); cleanGrowth[k]=roundTd4(growth[k]); }
            return ok;
        }) && base?.hp>=1 && base?.atk>=1;
    if(statsValid){
        for(const k of Object.keys(THIEN_DAO_EXTENDED_DEFAULTS)){
            const spec=THIEN_DAO_EXTENDED_DEFAULTS[k];
            const bv=base[k]!==undefined?base[k]:spec.defVal;
            const gv=growth[k]!==undefined?growth[k]:0;
            const lf=levelFactorFor(k);
            if(lf<0||typeof bv!=='number'||!Number.isFinite(bv)||bv<spec.min||bv>spec.max
               ||typeof gv!=='number'||!Number.isFinite(gv)||gv<0||gv>1e12
               ||bv+lf*gv<0||bv+lf*gv>1e12){
                statsValid=false;
                break;
            }
            cleanBase[k]=roundTd4(bv);
            cleanGrowth[k]=roundTd4(gv);
        }
    }
    if(!statsValid
       ||typeof req.expected_revision!=='string'||!/^[0-9a-f]{32}$/.test(req.expected_revision)
       ||typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500
       ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_:.-]{8,100}$/.test(req.request_id))
       return serverFailure('INVALID_REQUEST',400,'Invalid boss character');
    try{
        const rows=nk.sqlQuery('SELECT public.save_thien_dao_character($1::jsonb,$2,$3,$4,$5) AS result',
          [JSON.stringify({id:character.id,display_name:character.display_name,base_attributes:cleanBase,growth_per_level:cleanGrowth,balance_x:character.balance_x,...(Object.keys(cleanPerStat).length?{balance_stats:cleanPerStat}:{}),...(version===2?{formula_version:2}:{})}),
           req.expected_revision,ctx.userId,req.reason.trim(),req.request_id]);
        const result=rows.length?parseJsonb(rows[0].result):null;
        if(!result)return serverFailure('CONFLICT',409,'Boss character changed; reload before saving');
        (nk as any).__c308Rules=undefined;
        c308RulesCache=null;
        return JSON.stringify({success:true,character:result.character,revision:result.revision});
    }catch(_e){return serverFailure('BOSS_CHARACTER_SAVE_FAILED',500,'Boss character save failed');}
};
const adminThienDaoInspect: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
        ||!Number.isSafeInteger(req.generation)||req.generation<1)
        return serverFailure('INVALID_SCOPE',400,'Server and generation are required');
    const servers=nk.sqlQuery(`SELECT server_id,display_name,status,generation,revision,
        exp_multiplier_bps,level_cap,season_unlocks,config_version
        FROM game_servers WHERE server_id=$1`,[req.server_id]);
    if(!servers.length)return serverFailure('SERVER_NOT_FOUND',404,'Server not found');
    const server=servers[0];
    if(Number(server.generation)!==req.generation)
        return serverFailure('GENERATION_MISMATCH',409,'Server generation changed');
    const installed=nk.sqlQuery("SELECT to_regclass('public.thien_dao_boss_instances')::TEXT AS table_name",[]);
    if(!installed.length||!installed[0].table_name)
        return serverFailure('BOSS_SCHEMA_UNAVAILABLE',503,'Boss schema is not installed');
    const bosses=nk.sqlQuery(`SELECT season_id,boss_id,status,hp::TEXT AS hp,max_hp::TEXT AS max_hp,
        regen_hp_per_second::TEXT AS regen_hp_per_second,hp_version::TEXT AS hp_version,
        config_version::TEXT AS config_version,last_regen_at,passed_at,finisher_id,updated_at
        FROM thien_dao_boss_instances WHERE server_id=$1 AND generation=$2
        ORDER BY season_id DESC LIMIT 20`,[req.server_id,req.generation]);
    const streamInstalled=nk.sqlQuery("SELECT to_regclass('log_economy.thien_dao_stream_delivery')::TEXT AS table_name",[]);
    let realtime:any=null;
    if(streamInstalled.length&&streamInstalled[0].table_name){
        const rows=nk.sqlQuery(`SELECT d.season_id,d.has_pending,d.last_sent_version::TEXT AS last_sent_version,
          d.last_sent_at,d.lease_until,
          (SELECT count(*)::INT FROM log_economy.thien_dao_outbox o
            WHERE o.server_id=d.server_id AND o.generation=d.generation
              AND o.season_id=d.season_id AND o.dispatched_at IS NULL) AS pending_events,
          (SELECT GREATEST(0,EXTRACT(EPOCH FROM (clock_timestamp()-min(o.created_at)))::INT)
            FROM log_economy.thien_dao_outbox o WHERE o.server_id=d.server_id
              AND o.generation=d.generation AND o.season_id=d.season_id
              AND o.dispatched_at IS NULL) AS oldest_pending_seconds
          FROM log_economy.thien_dao_stream_delivery d
          WHERE d.server_id=$1 AND d.generation=$2 ORDER BY d.season_id DESC LIMIT 20`,
          [req.server_id,req.generation]);
        realtime={enabled:ctx.env?.THIEN_DAO_REALTIME_ENABLED==='true',scopes:rows};
    }
    const sanity=nk.sqlQuery(`SELECT f.season_id,
      count(*) FILTER (WHERE f.status='started')::INT AS active_fights,
      count(*) FILTER (WHERE f.status='settled')::INT AS settled_fights,
      count(*) FILTER (WHERE f.verdict='accepted')::INT AS accepted_reports,
      count(*) FILTER (WHERE f.verdict='flagged')::INT AS flagged_reports,
      count(*) FILTER (WHERE f.verdict='flagged' AND q.fight_id IS NULL)::INT AS pending_reviews,
      count(*) FILTER (WHERE q.decision='rejected')::INT AS rejected_reviews,
      count(*) FILTER (WHERE f.verdict='rejected')::INT AS rejected_reports,
      count(*) FILTER (WHERE f.status='started' AND f.expires_at<clock_timestamp())::INT AS overdue_fights,
      max(f.settled_at) AS last_report_at
      FROM log_economy.thien_dao_fight f
      LEFT JOIN log_economy.thien_dao_report_review q ON q.fight_id=f.fight_id
      WHERE f.server_id=$1 AND f.generation=$2 AND f.started_at>=clock_timestamp()-interval '7 days'
      GROUP BY f.season_id ORDER BY f.season_id DESC LIMIT 20`,[req.server_id,req.generation]);
    return JSON.stringify({success:true,combat_ready:ctx.env?.THIEN_DAO_COMBAT_READY!=='false',server:{server_id:server.server_id,display_name:server.display_name,
        status:server.status,generation:Number(server.generation),revision:String(server.revision),
        exp_multiplier_bps:Number(server.exp_multiplier_bps),level_cap:Number(server.level_cap),
        season_unlocks:server.season_unlocks,config_version:server.config_version===null?null:String(server.config_version)},
        bosses:bosses.map((boss:any)=>Object.assign({},boss,{finisher_id:boss.finisher_id||null})),realtime,sanity});
};
// Read-only review evidence. No admin endpoint may turn a client report into
// accepted global damage without an independent verifier.
const adminThienDaoReports:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1
      ||typeof req.season_id!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(req.season_id)
      ||(req.review_state!==undefined&&req.review_state!=='open'&&req.review_state!=='rejected')
      ||(req.fight_id!==undefined&&(typeof req.fight_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.fight_id))))
        return serverFailure('INVALID_SCOPE',400,'Boss report scope invalid');
    const servers=nk.sqlQuery('SELECT generation FROM game_servers WHERE server_id=$1',[req.server_id]);
    if(!servers.length)return serverFailure('SERVER_NOT_FOUND',404,'Server not found');
    if(Number(servers[0].generation)!==req.generation)
        return serverFailure('GENERATION_MISMATCH',409,'Server generation changed');
    if(req.fight_id!==undefined){
        const rows=nk.sqlQuery(`SELECT f.fight_id::text AS fight_id,f.character_id::text AS character_id,
          f.season_id,f.started_at,f.settled_at,r.report_hash,r.claimed_damage::text AS claimed_damage,
          r.validated_damage::text AS validated_damage,r.applied_global_damage::text AS applied_global_damage,
          array_to_json(r.reason_codes)::text AS reason_codes,r.report,
          q.decision AS review_decision,q.reason AS review_reason,q.decided_at AS reviewed_at,
          q.actor_id::text AS review_actor_id
          FROM log_economy.thien_dao_fight f JOIN log_economy.thien_dao_damage_receipt r
            ON r.fight_id=f.fight_id AND r.sequence=1
          LEFT JOIN log_economy.thien_dao_report_review q ON q.fight_id=f.fight_id
          WHERE f.server_id=$1 AND f.generation=$2 AND f.season_id=$3
            AND f.verdict='flagged' AND f.fight_id=$4::uuid AND r.report IS NOT NULL`,
          [req.server_id,req.generation,req.season_id,req.fight_id]);
        if(!rows.length)return serverFailure('REPORT_NOT_FOUND',404,'Flagged report not found');
        return JSON.stringify({success:true,report:Object.assign({},rows[0],{
          report:parseJsonb(rows[0].report),reason_codes:parseJsonb(rows[0].reason_codes)})});
    }
    const rows=nk.sqlQuery(`SELECT f.fight_id::text AS fight_id,f.character_id::text AS character_id,
      f.season_id,f.started_at,f.settled_at,r.report_hash,
      r.claimed_damage::text AS claimed_damage,array_to_json(r.reason_codes)::text AS reason_codes,
      octet_length(r.report::text) AS report_bytes,
      q.decision AS review_decision,q.reason AS review_reason,q.decided_at AS reviewed_at
      FROM log_economy.thien_dao_fight f JOIN log_economy.thien_dao_damage_receipt r
        ON r.fight_id=f.fight_id AND r.sequence=1
      LEFT JOIN log_economy.thien_dao_report_review q ON q.fight_id=f.fight_id
      WHERE f.server_id=$1 AND f.generation=$2 AND f.season_id=$3
        AND f.verdict='flagged' AND r.report IS NOT NULL
        AND (($4='open' AND q.fight_id IS NULL) OR ($4='rejected' AND q.decision='rejected'))
      ORDER BY f.settled_at DESC,f.fight_id DESC LIMIT 20`,
      [req.server_id,req.generation,req.season_id,req.review_state||'open']);
    return JSON.stringify({success:true,reports:rows.map((row:any)=>Object.assign({},row,
      {reason_codes:parseJsonb(row.reason_codes)}))});
};
const adminThienDaoRejectReport:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1||req.season_id!=='season_1'
      ||typeof req.fight_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.fight_id)
      ||typeof req.expected_revision!=='string'||!/^[1-9][0-9]{0,18}$/.test(req.expected_revision)
      ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(req.request_id)
      ||typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500)
      return serverFailure('INVALID_REQUEST',400,'Invalid report review');
    const rows=nk.sqlQuery(`SELECT public.thien_dao_admin_reject_report($1::uuid,$2,$3,$4,$5::uuid,$6::bigint,$7,$8)::text AS result`,
      [ctx.userId,req.server_id,req.generation,req.season_id,req.fight_id,
        req.expected_revision,req.request_id,req.reason.trim()]);
    if(!rows.length||typeof rows[0].result!=='string')return serverFailure('REVIEW_FAILED',503,'Review receipt unavailable');
    return rows[0].result;
};
// C308: create a server-scoped locked instance. Activation is a separate release gate.
const adminThienDaoProvision: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1
      ||typeof req.expected_revision!=='string'||!/^[1-9][0-9]{0,18}$/.test(req.expected_revision)
      ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(req.request_id)
      ||typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500)
      return serverFailure('INVALID_REQUEST',400,'Invalid provision request');
    const rows=nk.sqlQuery(`SELECT public.thien_dao_admin_provision($1::uuid,$2,$3,$4::bigint,$5,$6)::text AS result`,
      [ctx.userId,req.server_id,req.generation,req.expected_revision,req.request_id,req.reason.trim()]);
    if(!rows.length||typeof rows[0].result!=='string')return serverFailure('PROVISION_FAILED',503,'Provision receipt unavailable');
    return rows[0].result;
};
const adminThienDaoTransition: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1
      ||typeof req.season_id!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(req.season_id)
      ||typeof req.expected_revision!=='string'||!/^[1-9][0-9]{0,18}$/.test(req.expected_revision)
      ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(req.request_id)
      ||typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500
      ||['activate','pause','resume'].indexOf(req.action)<0)
      return serverFailure('INVALID_REQUEST',400,'Invalid boss transition');
    const combatReady=ctx.env?.THIEN_DAO_COMBAT_READY!=='false';
    if((req.action==='activate'||req.action==='resume')&&!combatReady)
      return serverFailure('COMBAT_NOT_READY',409,'Boss combat settlement is not enabled');
    const rows=nk.sqlQuery(`SELECT public.thien_dao_admin_transition($1::uuid,$2,$3,$4,$5::bigint,$6,$7,$8,$9)::text AS result`,
      [ctx.userId,req.server_id,req.generation,req.season_id,req.expected_revision,
        req.request_id,req.reason.trim(),req.action,combatReady]);
    if(!rows.length||typeof rows[0].result!=='string')return serverFailure('TRANSITION_FAILED',503,'Boss transition receipt unavailable');
    return rows[0].result;
};
const adminThienDaoSetExpBenefit:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    const denied=requireServerAdmin(ctx);if(denied)return denied;
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1
      ||req.season_id!=='season_1'
      ||typeof req.expected_revision!=='string'||!/^[1-9][0-9]{0,18}$/.test(req.expected_revision)
      ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(req.request_id)
      ||typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500
      ||!Number.isSafeInteger(req.exp_multiplier_bps)||req.exp_multiplier_bps<10001||req.exp_multiplier_bps>100000)
      return serverFailure('INVALID_REQUEST',400,'Invalid EXP benefit request');
    const rows=nk.sqlQuery(`SELECT public.thien_dao_admin_set_exp_benefit($1::uuid,$2,$3,$4,$5::bigint,$6,$7,$8)::text AS result`,
      [ctx.userId,req.server_id,req.generation,req.season_id,req.expected_revision,
        req.request_id,req.reason.trim(),req.exp_multiplier_bps]);
    if(!rows.length||typeof rows[0].result!=='string')return serverFailure('BENEFIT_UPDATE_FAILED',503,'Benefit receipt unavailable');
    return rows[0].result;
};
// Role probe for the admin web. Non-admins get a real HTTP 403 (PERMISSION_DENIED), never a 200 body.
function rpcAdminWhoami(ctx: nkruntime.Context, _l: nkruntime.Logger, _n: nkruntime.Nakama, _p: string): string {
    if(!ctx.userId)throw {message:'Authentication required',code:16};
    if(!isConfigAdmin(ctx))throw {message:'Forbidden',code:7};
    return JSON.stringify({success:true,user_id:ctx.userId,role:'admin'});
}

const SERVER_ADMIN_PUBLIC_FIELDS = "server_id,display_name,status,generation,revision,opens_at,allow_new_characters,placement_id,config_version";

function serverAdminHandler(action: string): nkruntime.RpcFunction {
    return (ctx,_logger,nk,payload)=>{
        const denied=requireServerAdmin(ctx);if(denied)return denied;
        let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
        if(action==='list') {
            const limit=Number.isSafeInteger(req.limit)?Math.min(100,Math.max(1,req.limit)):50;
            const after=typeof req.after==='string'?req.after:'';
            const rows=nk.sqlQuery(`SELECT server_id,display_name,status,generation,revision,opens_at,
                allow_new_characters,placement_id,config_version FROM game_servers
                WHERE server_id>$1 ORDER BY server_id LIMIT $2`,[after,limit+1]);
            const more=rows.length>limit;if(more)rows.pop();
            return JSON.stringify({success:true,servers:rows,next_cursor:more?rows[rows.length-1].server_id:''});
        }
        if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id))return serverFailure('INVALID_SERVER_ID',400,'Invalid server ID');
        if(action==='inspect') {
            const rows=nk.sqlQuery(`SELECT s.server_id,s.display_name,s.status,s.generation,s.revision,s.opens_at,
                s.allow_new_characters,s.placement_id,s.config_version,
                (SELECT COUNT(*)::INT FROM player_characters c WHERE c.server_id=s.server_id) AS character_count,
                EXTRACT(EPOCH FROM NOW())*1000 AS snapshot_at_ms FROM game_servers s WHERE s.server_id=$1`,[req.server_id]);
            return rows.length?JSON.stringify({success:true,server:rows[0]}):serverFailure('SERVER_NOT_FOUND',404,'Server not found');
        }
        if(typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500)return serverFailure('REASON_REQUIRED',400,'A reason is required');
        if(action==='create') {
            if(typeof req.request_id!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(req.request_id))return serverFailure('REQUEST_ID_REQUIRED',400,'Invalid request ID');
            if(typeof req.display_name!=='string'||!req.display_name.trim()||req.display_name.length>100)return serverFailure('INVALID_NAME',400,'Invalid display name');
            if(!Number.isSafeInteger(req.config_version)||req.config_version<1)return serverFailure('CONFIG_REQUIRED',400,'Published config version required');
            if(typeof req.opens_at!=='string'||!Number.isFinite(Date.parse(req.opens_at)))return serverFailure('INVALID_OPEN_TIME',400,'ISO opening time required');
            const canonical=JSON.stringify({server_id:req.server_id,display_name:req.display_name.trim(),config_version:req.config_version,
                opens_at:new Date(req.opens_at).toISOString(),allow_new_characters:req.allow_new_characters===true,reason:req.reason.trim()});
            const previous=nk.sqlQuery(`SELECT ${SERVER_ADMIN_PUBLIC_FIELDS},create_payload=$2::JSONB AS same FROM game_servers WHERE create_request_id=$1`,[req.request_id,canonical]);
            if(previous.length) {
                if(!previous[0].same)return serverFailure('REQUEST_ID_CONFLICT',409,'Request ID already used with another payload');
                const {same,...server}=previous[0];
                return JSON.stringify({success:true,server_id:server.server_id,server,replayed:true});
            }
            const release=nk.sqlQuery('SELECT 1 FROM remote_config_releases WHERE config_version=$1',[req.config_version]);
            if(!release.length)return serverFailure('CONFIG_NOT_FOUND',409,'Published config release not found');
            const rows=nk.sqlQuery(`WITH created AS (
                INSERT INTO game_servers(server_id,display_name,status,opens_at,allow_new_characters,config_version,create_request_id,create_payload)
                VALUES($1,$2,'disabled',$3::TIMESTAMPTZ,$4,$5,$6,$7::JSONB) ON CONFLICT DO NOTHING RETURNING *
            ), audited AS (
                INSERT INTO server_operation_audit(server_id,actor_id,action,reason,after_revision,request_id,target_id,before_data,after_data)
                SELECT server_id,$8::UUID,'create',$9,revision,$6,server_id,'{}'::jsonb,to_jsonb(created) FROM created RETURNING id
            ), economy_audit AS (
                SELECT log_economy.record_admin_audit($8::text,'server',server_id,server_id,'server_create',$9,$6,'{}'::jsonb,to_jsonb(created))
                FROM created
            ) SELECT ${SERVER_ADMIN_PUBLIC_FIELDS} FROM created`,[req.server_id,req.display_name.trim(),req.opens_at,
                req.allow_new_characters===true,req.config_version,req.request_id,canonical,ctx.userId,req.reason.trim()]);
            if(!rows.length) {
                const raced=nk.sqlQuery(`SELECT ${SERVER_ADMIN_PUBLIC_FIELDS},create_payload=$2::JSONB AS same FROM game_servers WHERE create_request_id=$1`,[req.request_id,canonical]);
                if(raced.length&&raced[0].same) {
                    const {same,...server}=raced[0];
                    return JSON.stringify({success:true,server_id:server.server_id,server,replayed:true});
                }
                return serverFailure('SERVER_EXISTS',409,'Server ID or request ID already exists');
            }
            return JSON.stringify({success:true,server:rows[0],replayed:false,bootstrap:(() => {
                try {
                    const b = nk.sqlQuery('SELECT public.bootstrap_game_server($1,1,$2::TIMESTAMPTZ) AS result',[req.server_id,req.opens_at]);
                    return b.length ? parseJsonb(b[0].result) : null;
                } catch (err) {
                    _logger.warn('bootstrap_game_server failed during create for %s: %s', req.server_id, String(err));
                    return null;
                }
            })()});
        }
        if(!Number.isSafeInteger(req.expected_revision)||req.expected_revision<1)return serverFailure('REVISION_REQUIRED',400,'Expected revision required');
        const opRequestId=typeof req.request_id==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(req.request_id)?req.request_id:`${action}:${req.server_id}:rev${req.expected_revision}`;
        if(action==='expire_pending') {
            const rows=nk.sqlQuery(`WITH fenced AS (
              UPDATE game_servers SET revision=revision+1,updated_at=NOW() WHERE server_id=$1 AND revision=$2 AND status='disabled' AND active_requests=0 AND NOW()>=drain_until
              RETURNING server_id,generation,revision
            ), orders AS (
              UPDATE monetization_purchase_orders o SET status='expired',checkout_state='EXPIRED',checkout_closed_at=COALESCE(o.checkout_closed_at,NOW()),checkout_close_reason=CASE WHEN o.checkout_close_reason='' THEN 'server_expire_pending' ELSE o.checkout_close_reason END,updated_at=NOW() FROM fenced f
              WHERE o.target_server_id=f.server_id AND o.target_generation=f.generation AND o.status='pending' AND o.expires_at<=NOW()
                AND o.validated_at IS NULL AND NOT EXISTS(SELECT 1 FROM store_receipt_reservations r WHERE r.order_id=o.id)
                AND NOT EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id=o.id OR j.expected_order_id=o.id) AND j.status IN ('queued','processing','retry','delivered')) RETURNING o.id
            ), ads AS (
              UPDATE monetization_ad_rewards a SET status='expired' FROM fenced f WHERE a.target_server_id=f.server_id AND a.target_generation=f.generation
                AND a.status='prepared' AND a.expires_at<=NOW() RETURNING a.ad_session_id
            ), audit AS (
              INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision,request_id,target_id,before_data,after_data)
              SELECT server_id,$3::UUID,'expire_pending',$4,$2,revision,$5,server_id,jsonb_build_object('revision',$2),jsonb_build_object('revision',revision) FROM fenced
            ), economy_audit AS (
              SELECT log_economy.record_admin_audit($3::text,'server',server_id,server_id,'server_expire_pending',$4,$5,
                jsonb_build_object('revision',$2),jsonb_build_object('revision',revision,'expired_orders',(SELECT COUNT(*) FROM orders),'expired_ads',(SELECT COUNT(*) FROM ads)))
              FROM fenced
            ) SELECT f.*,(SELECT COUNT(*) FROM orders) AS expired_orders,(SELECT COUNT(*) FROM ads) AS expired_ads FROM fenced f`,[req.server_id,req.expected_revision,ctx.userId,req.reason.trim(),opRequestId]);
            return rows.length?JSON.stringify({success:true,server:rows[0]}):serverFailure('SERVER_NOT_DRAINED',409,'Disable/drain and refresh revision first');
        }
        if(action==='disable') {
            const rows=nk.sqlQuery(`WITH prev AS (
                SELECT status,revision FROM game_servers WHERE server_id=$1 AND revision=$2
            ), changed AS (
                UPDATE game_servers SET status='disabled',drain_until=CASE WHEN status='disabled' THEN drain_until ELSE NOW()+INTERVAL '10 seconds' END,revision=revision+1,updated_at=NOW()
                WHERE server_id=$1 AND revision=$2 AND status IN ('open','scheduled','maintenance','disabled')
                RETURNING ${SERVER_ADMIN_PUBLIC_FIELDS},active_requests,(active_requests=0 AND NOW()>=drain_until) AS is_drained
            ), audited AS (
                INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision,request_id,target_id,before_data,after_data)
                SELECT c.server_id,$3::UUID,'disable',$4,$2,c.revision,$5,c.server_id,
                  (SELECT to_jsonb(p) FROM prev p),to_jsonb(c) FROM changed c RETURNING id
            ), economy_audit AS (
                SELECT log_economy.record_admin_audit($3::text,'server',c.server_id,c.server_id,'server_disable',$4,$5,
                  (SELECT to_jsonb(p) FROM prev p),to_jsonb(c)) FROM changed c
            ) SELECT * FROM changed`,[req.server_id,req.expected_revision,ctx.userId,req.reason.trim(),opRequestId]);
            return rows.length?JSON.stringify({success:true,server:rows[0],drained:rows[0].is_drained===true}):serverFailure('REVISION_OR_STATE_CONFLICT',409,'Server revision or state changed');
        }
        if(action==='enable') {
            if(!ctx.env || ctx.env.MULTI_SERVER_ENABLED!=='true')return serverFailure('FEATURE_DISABLED',409,'Enable multi-server only after migration and acceptance');
            const rows=nk.sqlQuery(`WITH prev AS (
              SELECT status,revision FROM game_servers WHERE server_id=$1 AND revision=$2
            ), changed AS (
              UPDATE game_servers s SET status='open',drain_until='-infinity',revision=revision+1,updated_at=NOW()
              WHERE s.server_id=$1 AND s.revision=$2 AND s.status IN ('disabled','maintenance','scheduled') AND s.active_requests=0 AND NOW()>=s.drain_until
                AND NOT EXISTS(SELECT 1 FROM server_lifecycle_jobs j WHERE j.server_id=s.server_id AND j.status<>'succeeded')
                AND EXISTS(SELECT 1 FROM remote_config_releases r WHERE r.config_version=s.config_version)
              RETURNING ${SERVER_ADMIN_PUBLIC_FIELDS}
            ), audited AS (
              INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision,request_id,target_id,before_data,after_data)
              SELECT c.server_id,$3::UUID,'enable',$4,$2,c.revision,$5,c.server_id,
                (SELECT to_jsonb(p) FROM prev p),to_jsonb(c) FROM changed c RETURNING id
            ), economy_audit AS (
              SELECT log_economy.record_admin_audit($3::text,'server',c.server_id,c.server_id,'server_enable',$4,$5,
                (SELECT to_jsonb(p) FROM prev p),to_jsonb(c)) FROM changed c
            ) SELECT * FROM changed`,[req.server_id,req.expected_revision,ctx.userId,req.reason.trim(),opRequestId]);
            if(!rows.length)return serverFailure('REVISION_OR_STATE_CONFLICT',409,'Server state, config or drain check failed');
            let bootstrap:any=null;
            try {
                const b=nk.sqlQuery('SELECT public.bootstrap_game_server($1,$2::INT,NOW()) AS result',[req.server_id,Number(rows[0].generation||1)]);
                bootstrap=b.length?parseJsonb(b[0].result):null;
            } catch (err) {
                _logger.warn('bootstrap_game_server failed during enable for %s: %s', req.server_id, String(err));
            }
            return JSON.stringify({success:true,server:rows[0],bootstrap});
        }
        if(action==='update') {
            if(typeof req.display_name!=='string'||!req.display_name.trim()||req.display_name.length>100||typeof req.allow_new_characters!=='boolean'
              ||typeof req.opens_at!=='string'||!Number.isFinite(Date.parse(req.opens_at)))return serverFailure('INVALID_UPDATE',400,'Name, opening time and admission flag required');
            const rows=nk.sqlQuery(`WITH prev AS (
              SELECT display_name,opens_at,allow_new_characters,revision FROM game_servers WHERE server_id=$1 AND revision=$2
            ), changed AS (
              UPDATE game_servers SET display_name=$3,opens_at=$4::TIMESTAMPTZ,allow_new_characters=$5,
                revision=revision+1,updated_at=NOW() WHERE server_id=$1 AND revision=$2 AND status IN ('disabled','maintenance','scheduled','open')
              RETURNING ${SERVER_ADMIN_PUBLIC_FIELDS}
            ), audited AS (
              INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision,request_id,target_id,before_data,after_data)
              SELECT c.server_id,$6::UUID,'update',$7,$2,c.revision,$8,c.server_id,
                (SELECT to_jsonb(p) FROM prev p),to_jsonb(c) FROM changed c RETURNING id
            ), economy_audit AS (
              SELECT log_economy.record_admin_audit($6::text,'server',c.server_id,c.server_id,'server_update',$7,$8,
                (SELECT to_jsonb(p) FROM prev p),to_jsonb(c)) FROM changed c
            ) SELECT * FROM changed`,[req.server_id,req.expected_revision,req.display_name.trim(),req.opens_at,req.allow_new_characters,ctx.userId,req.reason.trim(),opRequestId]);
            return rows.length?JSON.stringify({success:true,server:rows[0]}):serverFailure('REVISION_OR_STATE_CONFLICT',409,'Server revision or state changed');
        }
        return serverFailure('UNSUPPORTED_ACTION',400,'Unsupported action');
    };
}

function rpcAdminServerList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_list',serverAdminHandler('list'))(c,l,n,p);}
function rpcAdminServerInspect(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_inspect',serverAdminHandler('inspect'))(c,l,n,p);}
function rpcAdminServerCreate(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_create',serverAdminHandler('create'))(c,l,n,p);}
function rpcAdminServerDisable(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_disable',serverAdminHandler('disable'))(c,l,n,p);}
function rpcAdminServerEnable(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_enable',serverAdminHandler('enable'))(c,l,n,p);}
function rpcAdminServerUpdate(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_update',serverAdminHandler('update'))(c,l,n,p);}
function rpcAdminServerExpirePending(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_expire_pending',serverAdminHandler('expire_pending'))(c,l,n,p);}

function createServerLifecycleTables(nk:nkruntime.Nakama):void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS server_operation_plans (
      id UUID PRIMARY KEY,server_id TEXT NOT NULL REFERENCES game_servers(server_id),action TEXT NOT NULL,
      generation INT NOT NULL,revision BIGINT NOT NULL,actor_id UUID NOT NULL,reason TEXT NOT NULL,
      manifest JSONB NOT NULL,manifest_hash TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '15 minutes');
    CREATE TABLE IF NOT EXISTS server_lifecycle_jobs (
      id UUID PRIMARY KEY,plan_id UUID NOT NULL UNIQUE REFERENCES server_operation_plans(id),
      server_id TEXT NOT NULL REFERENCES game_servers(server_id),request_id TEXT NOT NULL UNIQUE,
      request_payload JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'queued',phase TEXT NOT NULL DEFAULT 'storage',
      cursor INT NOT NULL DEFAULT 0,lease_token UUID,lease_until TIMESTAMPTZ,heartbeat TIMESTAMPTZ,
      error TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),finished_at TIMESTAMPTZ);
    CREATE UNIQUE INDEX IF NOT EXISTS server_lifecycle_active_uq ON server_lifecycle_jobs(server_id) WHERE status<>'succeeded';
    CREATE TABLE IF NOT EXISTS server_generation_snapshots (
      server_id TEXT NOT NULL REFERENCES game_servers(server_id),generation INT NOT NULL,
      plan_id UUID NOT NULL REFERENCES server_operation_plans(id),retired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      retain_until TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '7 days',PRIMARY KEY(server_id,generation));
    CREATE OR REPLACE FUNCTION server_lifecycle_begin(pid UUID,jid UUID,rid TEXT,body JSONB,actor UUID)
    RETURNS JSONB LANGUAGE plpgsql AS $life$
    DECLARE p server_operation_plans%ROWTYPE;s game_servers%ROWTYPE;j server_lifecycle_jobs%ROWTYPE; current_manifest JSONB;
    BEGIN
      SELECT * INTO p FROM server_operation_plans WHERE id=pid FOR UPDATE;
      IF NOT FOUND OR p.actor_id<>actor THEN RAISE EXCEPTION 'PLAN_NOT_FOUND'; END IF;
      SELECT * INTO j FROM server_lifecycle_jobs WHERE request_id=rid;
      IF FOUND THEN
        IF j.request_payload<>body THEN RAISE EXCEPTION 'REQUEST_ID_CONFLICT'; END IF;
        RETURN to_jsonb(j);
      END IF;
      IF p.expires_at<=NOW() THEN RAISE EXCEPTION 'PLAN_EXPIRED'; END IF;
      SELECT * INTO s FROM game_servers WHERE server_id=p.server_id FOR UPDATE;
      IF s.status NOT IN ('disabled','deleted') OR s.active_requests<>0 OR NOW()<s.drain_until THEN RAISE EXCEPTION 'SERVER_NOT_DRAINED'; END IF;
      IF s.revision<>p.revision OR (p.action<>'cleanup' AND s.generation<>p.generation)
        OR p.manifest_hash<>body->>'manifest_hash' OR p.server_id<>body->>'server_id'
        OR p.action<>body->>'action' OR p.generation<>(body->>'expected_generation')::INT
        OR p.revision<>(body->>'expected_revision')::BIGINT THEN RAISE EXCEPTION 'PLAN_STALE'; END IF;
      IF p.action='cleanup' AND NOT EXISTS(SELECT 1 FROM server_generation_snapshots
        WHERE server_id=p.server_id AND generation=p.generation AND retain_until<=NOW()) THEN RAISE EXCEPTION 'RETENTION_BLOCKED'; END IF;
      current_manifest:=server_lifecycle_manifest(p.server_id,p.generation);
      IF current_manifest<>p.manifest THEN RAISE EXCEPTION 'PLAN_STALE'; END IF;
      IF jsonb_array_length(current_manifest->'unknown')>0 THEN RAISE EXCEPTION 'UNKNOWN_OWNERSHIP'; END IF;
      IF (current_manifest->>'pending_financial')::INT>0 THEN RAISE EXCEPTION 'PENDING_FINANCIAL_DELIVERY'; END IF;
      IF p.action='reset' AND (current_manifest->>'real_purchases')::INT>0 THEN RAISE EXCEPTION 'PAID_RESET_POLICY_REQUIRED'; END IF;
      INSERT INTO server_lifecycle_jobs(id,plan_id,server_id,request_id,request_payload) VALUES(jid,pid,p.server_id,rid,body);
      INSERT INTO server_generation_snapshots(server_id,generation,plan_id) VALUES(p.server_id,p.generation,pid) ON CONFLICT DO NOTHING;
      IF p.action='reset' THEN
        UPDATE player_characters SET status='retired' WHERE server_id=p.server_id AND generation=p.generation;
        UPDATE game_servers SET generation=generation+1,revision=revision+1,
          exp_multiplier_bps=10000,level_cap=99,season_unlocks='{}'::jsonb,updated_at=NOW()
          WHERE server_id=p.server_id;
        UPDATE server_lifecycle_jobs SET status='succeeded',phase='complete',finished_at=NOW() WHERE id=jid;
      ELSE
        IF p.action='delete' THEN UPDATE game_servers SET status='deleting',revision=revision+1,updated_at=NOW() WHERE server_id=p.server_id; END IF;
      END IF;
      INSERT INTO server_operation_audit(server_id,actor_id,action,reason,before_revision,after_revision,request_id,target_id,before_data,after_data)
        SELECT p.server_id,actor,p.action,p.reason,p.revision,revision,rid,p.server_id,
          jsonb_build_object('generation',p.generation,'revision',p.revision),
          jsonb_build_object('generation',generation,'revision',revision,'job_id',jid)
        FROM game_servers WHERE server_id=p.server_id;
      PERFORM log_economy.record_admin_audit(actor::text,'server',p.server_id,p.server_id||':g'||p.generation,
        'server_lifecycle_'||p.action,p.reason,rid,
        jsonb_build_object('generation',p.generation,'revision',p.revision),
        jsonb_build_object('generation',generation,'revision',revision,'job_id',jid))
        FROM game_servers WHERE server_id=p.server_id;
      RETURN (SELECT to_jsonb(x) FROM server_lifecycle_jobs x WHERE x.id=jid);
    END $life$;`,[]);
    // Exact, registered ownership only. Unknown collections are reported, never deleted.
    nk.sqlExec(`CREATE OR REPLACE FUNCTION server_lifecycle_manifest(sid TEXT,gen INT) RETURNS JSONB LANGUAGE plpgsql AS $manifest$
      BEGIN RETURN (SELECT jsonb_build_object(
        'storage',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY collection,key,user_id) FROM
          (SELECT collection,key,user_id::TEXT,version,value,read,write FROM storage
           WHERE left(key,length(sid||':g'||gen||':'))=sid||':g'||gen||':'
           AND NOT account_identity_erasure_pending(user_id)
           AND collection=ANY($1$COLLECTIONS$1$::TEXT[])) o),'[]'::JSONB),
        'unknown',COALESCE((SELECT jsonb_agg(jsonb_build_object('collection',collection,'key',key)) FROM storage
          WHERE left(key,length(sid||':g'||gen||':'))=sid||':g'||gen||':'
          AND NOT account_identity_erasure_pending(user_id)
          AND NOT(collection=ANY($1$COLLECTIONS$1$::TEXT[]))),'[]'::JSONB),
        'characters',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY account_id) FROM player_characters c WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(account_id)),'[]'::JSONB),
        'pending_financial',(SELECT COUNT(*) FROM monetization_purchase_orders o WHERE o.target_server_id=sid AND o.target_generation=gen AND o.status='pending'
            AND (COALESCE(o.checkout_state,'OPEN')='OPEN' OR o.validated_at IS NOT NULL
              OR EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id=o.id OR j.expected_order_id=o.id) AND j.status IN ('queued','processing','retry','delivered'))))+
          (SELECT COUNT(*) FROM monetization_ad_rewards WHERE target_server_id=sid AND target_generation=gen AND status IN ('prepared','verified')),
        'real_purchases',(SELECT COUNT(*) FROM monetization_purchases WHERE target_server_id=sid AND target_generation=gen AND purchase_token_hash NOT LIKE 'mock:%'),
        'weekly_periods',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id) FROM server_weekly_periods p WHERE server_id=sid AND generation=gen),'[]'::JSONB),
        'weekly_scores',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id,board_id,user_id) FROM server_weekly_scores p WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(user_id)),'[]'::JSONB),
        'weekly_awards',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY period_id,board_id,user_id) FROM server_weekly_awards p WHERE server_id=sid AND generation=gen AND NOT account_identity_erasure_pending(user_id)),'[]'::JSONB))); END;
    $manifest$;`.replace(/\$1\$COLLECTIONS\$1\$/g,"'{"+CHARACTER_COLLECTIONS.join(',')+"}'"),[]);
}

function serverLifecycleHandler(action:string):nkruntime.RpcFunction {
    return (ctx,_logger,nk,payload)=>{
        const denied=requireServerAdmin(ctx);if(denied)return denied;
        let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
        try {
            if(action==='job'||action==='step') {
                const jobs=nk.sqlQuery(`SELECT j.*,p.action,p.generation,p.manifest FROM server_lifecycle_jobs j
                  JOIN server_operation_plans p ON p.id=j.plan_id WHERE j.id=$1::UUID`,[String(req.job_id||'')]);
                if(!jobs.length)return serverFailure('JOB_NOT_FOUND',404,'Job not found');
                let job=jobs[0];
                if(action==='step'&&job.status!=='succeeded') {
                    const token=nk.uuidv4();
                    const locked=nk.sqlQuery(`UPDATE server_lifecycle_jobs SET lease_token=$2::UUID,lease_until=NOW()+INTERVAL '5 minutes',
                      status='running',heartbeat=NOW(),error='' WHERE id=$1::UUID AND lease_token IS NULL RETURNING id`,[job.id,token]);
                    if(!locked.length)return serverFailure('OPERATION_IN_PROGRESS',409,'Another step holds the lease');
                    try {
                        const manifest=parseJsonb(job.manifest);
                        const end=Math.min(Number(job.cursor)+100,manifest.storage.length);
                        for(let i=Number(job.cursor);i<end;i++) {
                            const row=manifest.storage[i];
                            const existing=nk.storageRead([{collection:row.collection,key:row.key,userId:row.user_id}]);
                            if(existing.length) {
                                if(existing[0].version!==row.version)throw new Error('INTEGRITY_CHECK_FAILED');
                                nk.storageDelete([{collection:row.collection,key:row.key,userId:row.user_id,version:row.version}]);
                            }
                        }
                        nk.sqlExec(`UPDATE server_lifecycle_jobs SET cursor=$3,heartbeat=NOW() WHERE id=$1::UUID AND lease_token=$2::UUID`,[job.id,token,end]);
                        if(end===manifest.storage.length) {
                            for(const board of ['cultivation_realm','campaign_stage','enlightenment','combat_power','combat_power_v2','best_wave','most_kills','total_wins']) {
                                // Nakama delete is idempotent; IDs use the same encoder as the repository.
                                nk.leaderboardDelete(job.server_id+':g'+job.generation+':'+board);
                            }
                            nk.sqlQuery(`WITH locked AS (
                              SELECT j.* FROM server_lifecycle_jobs j JOIN game_servers s ON s.server_id=j.server_id
                              WHERE j.id=$1::UUID AND j.lease_token=$2::UUID AND s.active_requests=0 AND NOW()>=s.drain_until
                                AND s.status IN ('disabled','deleting','deleted') FOR UPDATE OF j,s
                            ), reward_lists AS (DELETE FROM leaderboard_reward_lists WHERE server_id=$3 AND $5='delete' AND EXISTS(SELECT 1 FROM locked)),
                            awards AS (DELETE FROM server_weekly_awards WHERE server_id=$3 AND generation=$4 AND EXISTS(SELECT 1 FROM locked)),
                            scores AS (DELETE FROM server_weekly_scores WHERE server_id=$3 AND generation=$4 AND EXISTS(SELECT 1 FROM locked)),
                            periods AS (DELETE FROM server_weekly_periods WHERE server_id=$3 AND generation=$4 AND EXISTS(SELECT 1 FROM locked)),
                            characters AS (DELETE FROM player_characters WHERE server_id=$3 AND generation=$4 AND EXISTS(SELECT 1 FROM locked)),
                            prefs AS (UPDATE player_server_preferences SET last_server_id=NULL WHERE last_server_id=$3 AND $5='delete' AND EXISTS(SELECT 1 FROM locked)),
                            registry AS (UPDATE game_servers SET status='deleted',revision=revision+1,updated_at=NOW() WHERE server_id=$3 AND $5='delete' AND EXISTS(SELECT 1 FROM locked))
                            , done_job AS (
                              UPDATE server_lifecycle_jobs SET status='succeeded',phase='complete',finished_at=NOW(),lease_until=NULL
                                WHERE id IN(SELECT id FROM locked) RETURNING id,server_id,generation,action
                            ) SELECT log_economy.record_admin_audit($6::text,'server',server_id,server_id||':g'||generation,
                                'server_lifecycle_complete','lifecycle job step completed',id::text,
                                jsonb_build_object('cursor',$7::int),jsonb_build_object('status','succeeded','cursor',$8::int))
                              FROM done_job`,[job.id,token,job.server_id,job.generation,job.action,ctx.userId,Number(job.cursor),end]);
                        } else nk.sqlExec('UPDATE server_lifecycle_jobs SET lease_until=NULL,lease_token=NULL WHERE id=$1::UUID AND lease_token=$2::UUID',[job.id,token]);
                    } catch(error) {
                        nk.sqlQuery(`WITH blocked AS (
                          UPDATE server_lifecycle_jobs SET status='blocked',error=$3,lease_until=NULL,lease_token=NULL
                          WHERE id=$1::UUID AND lease_token=$2::UUID RETURNING id,server_id,generation
                        ) SELECT log_economy.record_admin_audit($4::text,'server',server_id,server_id||':g'||generation,
                          'server_lifecycle_blocked','lifecycle job step blocked',id::text||':blocked','{}'::jsonb,jsonb_build_object('error',$3))
                          FROM blocked`,[job.id,token,String(error),ctx.userId]);
                        throw error;
                    }
                }
                const report=nk.sqlQuery('SELECT id,server_id,status,phase,cursor,error,created_at,finished_at FROM server_lifecycle_jobs WHERE id=$1::UUID',[job.id]);
                return JSON.stringify({success:true,job:report[0]});
            }
            if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)||!Number.isSafeInteger(req.expected_generation)
              ||!Number.isSafeInteger(req.expected_revision)||['reset','delete','cleanup'].indexOf(req.action)<0)return serverFailure('INVALID_SCOPE',400,'Explicit action, server, generation and revision required');
            if(action==='execute') {
                if(typeof req.request_id!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(req.request_id))return serverFailure('REQUEST_ID_REQUIRED',400,'Invalid request ID');
                const body=JSON.stringify({server_id:req.server_id,action:req.action,expected_generation:req.expected_generation,
                  expected_revision:req.expected_revision,plan_id:req.plan_id,manifest_hash:req.manifest_hash});
                const rows=nk.sqlQuery('SELECT server_lifecycle_begin($1::UUID,$2::UUID,$3,$4::JSONB,$5::UUID) AS job',[req.plan_id,nk.uuidv4(),req.request_id,body,ctx.userId]);
                return JSON.stringify({success:true,job:parseJsonb(rows[0].job)});
            }
            if(typeof req.reason!=='string'||!req.reason.trim()||req.reason.length>500)return serverFailure('REASON_REQUIRED',400,'Reason required');
            const servers=nk.sqlQuery('SELECT *, (NOW()>=drain_until) AS is_drained FROM game_servers WHERE server_id=$1',[req.server_id]);
            if(!servers.length)return serverFailure('SERVER_NOT_FOUND',404,'Server not found');
            const server=servers[0];
            if(['disabled','deleted'].indexOf(server.status)<0||Number(server.active_requests)!==0||server.is_drained!==true)return serverFailure('SERVER_NOT_DRAINED',409,'Disable and drain first');
            if(Number(server.revision)!==req.expected_revision||(req.action!=='cleanup'&&Number(server.generation)!==req.expected_generation)
              ||(req.action==='cleanup'&&req.expected_generation>=Number(server.generation)&&server.status!=='deleted'))return serverFailure('PLAN_STALE',409,'Scope changed');
            if(server.status==='deleted'&&req.action!=='cleanup')return serverFailure('SERVER_DELETED',409,'Tombstone cannot be reused');
            const id=nk.uuidv4();
            const rows=nk.sqlQuery(`WITH guard AS MATERIALIZED (SELECT server_id FROM game_servers WHERE server_id=$2 FOR UPDATE),
              m AS (SELECT server_lifecycle_manifest($2,$4) AS manifest FROM guard)
              INSERT INTO server_operation_plans(id,server_id,action,generation,revision,actor_id,reason,manifest,manifest_hash)
              SELECT $1::UUID,$2,$3,$4,$5,$6::UUID,$7,manifest,encode(sha256(convert_to(manifest::TEXT,'UTF8')),'hex') FROM m
              RETURNING id AS plan_id,manifest_hash,expires_at,manifest`,[id,req.server_id,req.action,req.expected_generation,req.expected_revision,ctx.userId,req.reason.trim()]);
            const m=parseJsonb(rows[0].manifest);
            return JSON.stringify({success:true,plan_id:id,manifest_hash:rows[0].manifest_hash,expires_at:rows[0].expires_at,
              counts:{storage:m.storage.length,unknown:m.unknown.length,characters:m.characters.length,pending_financial:m.pending_financial,real_purchases:m.real_purchases},
              retained:['account','entitlement','financial_ledger','receipt_dedupe','config_release','generation_snapshot']});
        } catch(error) {
            const message=String(error);
            const known=['PLAN_EXPIRED','PLAN_STALE','OPERATION_IN_PROGRESS','SERVER_NOT_DRAINED','PENDING_FINANCIAL_DELIVERY',
              'GENERATION_MISMATCH','INTEGRITY_CHECK_FAILED','RETENTION_BLOCKED','UNKNOWN_OWNERSHIP','PAID_RESET_POLICY_REQUIRED','REQUEST_ID_CONFLICT'];
            return serverFailure(known.find(code=>message.indexOf(code)>=0)||'LIFECYCLE_CONFLICT',409,message);
        }
    };
}

function rpcAdminServerPlan(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_plan',serverLifecycleHandler('plan'))(c,l,n,p);}
function rpcAdminServerExecute(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_execute',serverLifecycleHandler('execute'))(c,l,n,p);}
function rpcAdminServerJob(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_job',serverLifecycleHandler('job'))(c,l,n,p);}
function rpcAdminServerJobStep(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_job_step',serverLifecycleHandler('step'))(c,l,n,p);}

function serverFinancialHandler(retry:boolean):nkruntime.RpcFunction {
    return (ctx,logger,nk,payload)=>{
        const denied=requireServerAdmin(ctx);if(denied)return denied;
        let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
        if(!retry)return JSON.stringify({success:true,events:nk.sqlQuery(`SELECT event_id,event_type,user_id,target_server_id,target_generation,status,reason,created_at
          FROM server_financial_inbox WHERE status='pending' AND event_id>$1 ORDER BY event_id LIMIT 100`,[String(req.after||'')])});
        const rows=nk.sqlQuery("SELECT * FROM server_financial_inbox WHERE event_id=$1 AND status='pending'",[String(req.event_id||'')]);
        if(!rows.length)return serverFailure('EVENT_NOT_PENDING',404,'Pending event not found');
        const event=rows[0],body=parseJsonb(event.payload);
        if(event.event_type!=='admob_ssv')return serverFailure('RECONCILIATION_POLICY_REQUIRED',409,'This financial event requires reviewed compensation/revocation, not reward replay');
        const retryReason=typeof req.reason==='string'&&req.reason.trim()?req.reason.trim().slice(0,500):'admin_financial_retry';
        const retryRequestId=typeof req.request_id==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(req.request_id)?req.request_id:String(event.event_id);
        body.verifier_secret=String(ctx.env.MONETIZATION_VERIFIER_SECRET||'');
        // The recipient's account and original server admission guards still apply.
        const result=JSON.parse(withActiveAccount(nk,String(event.user_id),()=>admobSsvConfirm(ctx,logger,nk,JSON.stringify(body))));
        if(result.status==='success'&&result.data&&result.data.granted===true){
            nk.sqlQuery(`WITH resolved AS (
              UPDATE server_financial_inbox SET status='resolved' WHERE event_id=$1 AND status='pending' RETURNING event_id,user_id,target_server_id,target_generation
            ) SELECT log_economy.record_admin_audit($2::text,'financial_event',event_id::text,target_server_id||':g'||target_generation,
              'admin_financial_retry',$3,$4,jsonb_build_object('status','pending'),jsonb_build_object('status','resolved','user_id',user_id))
              FROM resolved`,[event.event_id,ctx.userId,retryReason,retryRequestId]);
        }
        return JSON.stringify({success:result.status==='success',result});
    };
}
function rpcAdminServerFinancialList(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_financial_list',serverFinancialHandler(false))(c,l,n,p);}
function rpcAdminServerFinancialRetry(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('admin_server_financial_retry',serverFinancialHandler(true))(c,l,n,p);}
