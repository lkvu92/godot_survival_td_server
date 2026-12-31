// C271: durable receipt jobs; every entry point reuses verified fulfillment.
function pdError(code:number,reason:string):string {
    const messages:any={FORBIDDEN:'Không có quyền thực hiện.',ORDER_NOT_FOUND:'Không tìm thấy đơn.',REASON_REQUIRED:'Vui lòng nhập lý do từ 5 đến 500 ký tự.',
      NO_RECOVERABLE_RECEIPT:'Chưa có receipt có thể phục hồi. Người chơi cần đồng bộ giao dịch từ Google Play.',
      DELIVERY_IN_PROGRESS:'Đơn đang được worker xử lý.',INCONSISTENT_DELIVERY:'Dấu giao và ledger chưa khớp; cần đối soát.',NOT_RETRYABLE:'Đơn chưa đủ điều kiện chạy lại.',
      JOB_NOT_FOUND:'Không tìm thấy hồ sơ đối soát.',VERIFIER_UNAVAILABLE:'Không thể kết nối dịch vụ xác minh Google Play.'};
    return JSON.stringify({success:false,code,reason,error_code:reason||'DELIVERY_STATE_CHANGED',message:messages[reason]||'Trạng thái xử lý đã thay đổi hoặc cần đối soát. Vui lòng tải lại đơn.'});
}
function pdNewReviewCaseId(nk:nkruntime.Nakama):string {
    return 'REV-'+nk.uuidv4().replace(/-/g,'').slice(0,10).toUpperCase();
}
function pdProof(nk:nkruntime.Nakama,order:any,hash:string):any {
    const scope={accountId:String(order.user_id),serverId:String(order.target_server_id),generation:Number(order.target_generation)};
    const scoped=characterRuntime(nk,scope),userId=scope.accountId;
    const marker=scoped.storageRead([{collection:'player_purchase_grants',key:hash,userId}])[0];
    const ledger=nk.sqlQuery('SELECT id,user_id,product_id,status,granted_seconds,target_server_id,target_generation,COALESCE(NULLIF(purchase_order_id,\'\'),request_id) AS original_order_id FROM monetization_purchases WHERE purchase_token_hash=$1',[hash])[0];
    const vip=ledger&&Number(order.vip_exp)>0?nk.sqlQuery('SELECT user_id,environment,exp FROM player_vip_credits WHERE purchase_id=$1',[ledger.id])[0]:null;
    const mailed=(parseJsonb(order.reward_snapshot)||[]).some((r:any)=>['currency','item','hero'].includes(r.reward_type)&&!(DAILY_PACK_IDS.includes(order.product_id)&&r.metadata&&Number(r.metadata.daily_pack_days)>0));
    const mail=mailed?scoped.storageRead([{collection:'player_mail_deliveries',key:mailId(nk,'purchase:'+hash),userId}])[0]:null;
    const needsNoAds=(parseJsonb(order.reward_snapshot)||[]).filter((r:any)=>r.reward_type==='entitlement'&&r.reward_id==='no_ads_seconds').reduce((n:number,r:any)=>n+Number(r.quantity),0);
    const entitlement=needsNoAds>0?nk.sqlQuery('SELECT 1 FROM player_monetization_entitlements WHERE user_id=$1 AND target_server_id=$2 AND target_generation=$3',[userId,scope.serverId,scope.generation])[0]:null;
    const inconsistent=!!ledger&&(!marker||ledger.user_id!==userId||ledger.product_id!==order.product_id||Number(ledger.granted_seconds)!==needsNoAds
      ||ledger.original_order_id!==order.id||ledger.target_server_id!==scope.serverId||Number(ledger.target_generation)!==scope.generation)
      ||!!vip&&(vip.user_id!==userId||vip.environment!==order.vip_environment||Number(vip.exp)!==Number(order.vip_exp))||!!marker&&mailed&&!mail;
    return {complete:!!marker&&!!ledger&&ledger.status!=='voided'&&!inconsistent&&(!(Number(order.vip_exp)>0)||!!vip)&&(needsNoAds<=0||!!entitlement),inconsistent,marker:!!marker,claimed:!!(mail&&mail.value.claimed_at_ms),mail:!!mail};
}
function pdSummary(nk:nkruntime.Nakama,order:any):any {
    const checkoutState=String(order.checkout_state||(order.status==='fulfilled'||order.status==='superseded'?'CLOSED':order.status==='expired'?'EXPIRED':'OPEN'));
    const job=nk.sqlQuery(`SELECT token_hash,payment_state,status,attempts,last_error,review_code,review_case_id,delivery_completed_at,finalized_at,last_verified_at::text,
      lease_until>NOW() AS leased FROM payment_delivery_jobs WHERE purchase_order_id=$1 OR expected_order_id=$1 ORDER BY updated_at DESC LIMIT 1`,[order.id])[0];
    if(!job)return {checkout_state:checkoutState,payment_state:'UNKNOWN',delivery_state:order.status==='fulfilled'?'DELIVERED_LEGACY':'NOT_STARTED',finalization_state:'UNKNOWN',can_retry:false,reason:'NO_RECOVERABLE_RECEIPT',job_status:'none',attempts:0,last_error:'',review_code:'',review_case_id:'',last_verified_at:null};
    const proof=pdProof(nk,order,job.token_hash);
    const blocked=job.last_error==='PARTIAL_REFUND_REVIEW'||['blocked','complete'].includes(job.status)||['CANCELED','VOIDED','PENDING'].includes(job.payment_state)||proof.inconsistent;
    return {checkout_state:checkoutState,payment_state:job.payment_state,delivery_state:proof.inconsistent?'REVIEW_REQUIRED':proof.complete?(proof.mail&&!proof.claimed?'DELIVERED_AWAITING_CLAIM':'DELIVERED'):proof.marker?'REPAIR_COMPLETION':'NOT_STARTED',
      finalization_state:job.finalized_at?'FINALIZED':job.delivery_completed_at?'ACK_PENDING':'NOT_STARTED',can_retry:!blocked&&!job.leased,
      reason:proof.inconsistent?'INCONSISTENT_DELIVERY':job.leased?'DELIVERY_IN_PROGRESS':blocked?'NOT_RETRYABLE':'VERIFY_AND_CONTINUE',job_status:job.status,attempts:Number(job.attempts),last_error:job.last_error,
      review_code:String(job.review_code||''),review_case_id:String(job.review_case_id||''),last_verified_at:job.last_verified_at||null};
}
function pdFinish(nk:nkruntime.Nakama,job:any,status:string,reason:string,state?:string,reviewCode?:string):void {
    const caseId=status==='review'?pdNewReviewCaseId(nk):'';
    const nextReviewCode=status==='review'?(reviewCode||reason):'';
    const rows=nk.sqlQuery(`UPDATE payment_delivery_jobs SET status=$3,last_error=$4,payment_state=COALESCE($5,payment_state),
      review_code=CASE WHEN $3='review' THEN $6 ELSE review_code END,
      review_case_id=CASE WHEN $3='review' AND review_case_id='' THEN $7 ELSE review_case_id END,
      last_verified_at=CASE WHEN $5 IS NOT NULL THEN NOW() ELSE last_verified_at END,
      lease_until=NULL,lease_id='',next_attempt_at=NOW()+make_interval(secs=>LEAST(3600,30*(1+attempts))),revision=revision+1,updated_at=NOW()
      WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW() RETURNING token_hash`,[job.token_hash,job.lease_id,status,reason,state||null,nextReviewCode,caseId]);
    if(!rows.length)throw Error('STALE_DELIVERY_LEASE');
}
function pdCancelPurchaseOrder(nk:nkruntime.Nakama,job:any,reason:string):void {
    const orderId=String(job.purchase_order_id||job.expected_order_id||'');
    if(!orderId)return;
    nk.sqlExec(
        `UPDATE monetization_purchase_orders
         SET status='cancelled',
             checkout_state='CLOSED',
             checkout_closed_at=COALESCE(checkout_closed_at,NOW()),
             checkout_close_reason=CASE WHEN checkout_close_reason='' THEN $2 ELSE checkout_close_reason END,
             updated_at=NOW()
         WHERE id=$1 AND status='pending'`,
        [orderId,reason]
    );
}
function pdApply(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,job:any,v:any):any {
    if(!v||!['PENDING','PURCHASED','CANCELED','VOIDED'].includes(v.state)||v.package_name!==job.package_name)throw Error('INVALID_PROVIDER_STATE');
    // Only Google evidence bound to this checkout can mark an unpaid order as a test.
    if(v.state!=='PURCHASED' && v.test_purchase===true && v.order_id && v.user_id && v.product_id
        && (!job.expected_order_id || job.expected_order_id===v.order_id)
        && (!job.purchase_order_id || job.purchase_order_id===v.order_id)
        && (!job.expected_user_id || job.expected_user_id===v.user_id)){
        nk.sqlExec(`UPDATE monetization_purchase_orders SET is_test_purchase=TRUE, accounting_class='sandbox_test', updated_at=NOW()
            WHERE id=$1 AND user_id=$2 AND store_product_id=$3 AND platform='android'
              AND status='pending' AND NOT is_test_purchase`,[v.order_id,v.user_id,v.product_id]);
    }
    if(v.state==='PENDING'){
        if(typeof v.order_id==='string'&&v.order_id&&typeof v.user_id==='string'&&v.user_id){
            const matched=nk.sqlQuery(`SELECT id FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2 AND platform='android' AND status='pending'`,[v.order_id,v.user_id]);
            if(matched.length){
                nk.sqlExec(`UPDATE payment_delivery_jobs SET purchase_order_id=COALESCE(purchase_order_id,$3),updated_at=NOW()
                  WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW()`,[job.token_hash,job.lease_id,matched[0].id]);
            }
        }
        pdFinish(nk,job,'retry','WAITING_PAYMENT','PENDING');
        return {delivered:false};
    }
    if(v.state==='CANCELED'||v.state==='VOIDED'){
        nk.sqlQuery('SELECT void_store_purchase($1)',[job.token_hash]);
        if(typeof refundProcessOrderRevocation==='function'){
            try{
                refundProcessOrderRevocation(nk,{
                    eventKey:'delivery_void:'+job.token_hash+':'+v.state,
                    source:'delivery_void',
                    tokenHash:job.token_hash,
                    googleOrderId:String(v.transaction_id||''),
                });
            }catch(_rfErr){/* Tombstone still fences delivery */}
        }
        pdCancelPurchaseOrder(nk,job,'payment_revoked');pdFinish(nk,job,'blocked','PAYMENT_REVOKED',v.state);return {delivered:false};
    }
    if(typeof v.order_id!=='string'||typeof v.user_id!=='string'||typeof v.product_id!=='string'||typeof v.transaction_id!=='string'||!v.transaction_id||v.quantity!==1)throw Error('UNSUPPORTED_PROVIDER_BINDING');
    const rows=nk.sqlQuery('SELECT * FROM monetization_purchase_orders WHERE id=$1',[v.order_id]);
    const order=rows[0];
    if(!order)throw Error('ORIGINAL_ORDER_NOT_FOUND');
    const mode=monetizationMode(ctx);
    if(mode==='mock'||order.vip_environment!==mode||(mode==='sandbox'&&v.test_purchase!==true))
        throw Error('PURCHASE_ENVIRONMENT_REVIEW_REQUIRED');
    if(order.user_id!==v.user_id){
        let sameCanonicalOwner=false;
        try{
            const resolved=nk.sqlQuery('SELECT public.c271_resolve_current_owner($1) AS o, public.c271_resolve_current_owner($2) AS u',[String(order.user_id),String(v.user_id)])[0];
            sameCanonicalOwner=Boolean(resolved&&resolved.o&&resolved.o===resolved.u);
        }catch(_e){sameCanonicalOwner=false;}
        if(!sameCanonicalOwner)throw Error('ORDER_USER_MISMATCH');
    }
    if(order.platform!=='android')throw Error('ORDER_PLATFORM_MISMATCH');
    if(String(order.store_product_id||order.product_id)!==v.product_id)throw Error('ORDER_PRODUCT_MISMATCH');
    if(job.product_id&&job.product_id!==v.product_id)throw Error('JOB_PRODUCT_MISMATCH');
    if(job.expected_order_id&&job.expected_order_id!==order.id)throw Error('JOB_EXPECTED_ORDER_MISMATCH');
    if(job.expected_user_id&&job.expected_user_id!==order.user_id)throw Error('JOB_EXPECTED_USER_MISMATCH');
    if(job.purchase_order_id&&job.purchase_order_id!==order.id)throw Error('JOB_BOUND_ORDER_MISMATCH');
    // Orders with checkout_state='EXPIRED' and status='pending' remain deliverable on late Google PURCHASED.
    // Legacy status='expired' orders still require explicit reviewed recovery.
    if(!['pending','fulfilled'].includes(order.status))throw Error('ORDER_STATUS_NOT_DELIVERABLE');
    if(nk.sqlQuery('SELECT 1 FROM store_purchase_voids WHERE token_hash=$1',[job.token_hash]).length){pdFinish(nk,job,'blocked','PAYMENT_REVOKED','VOIDED');return {delivered:false};}
    const workerCtx:any={userId:order.user_id,env:ctx.env};
    if(!isProductionTestPurchaseAllowed(workerCtx,nk,{environment:v.test_purchase?'sandbox':'production'} as any))throw Error('TEST_PURCHASE_NOT_ALLOWED');
    const scope={accountId:order.user_id,serverId:order.target_server_id,generation:Number(order.target_generation)};
    const bound=nk.sqlQuery(`UPDATE payment_delivery_jobs SET purchase_order_id=$3,payment_state='PURCHASED',last_verified_at=NOW(),updated_at=NOW()
      WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW() RETURNING token_hash`,[job.token_hash,job.lease_id,order.id]);
    if(!bound.length)throw Error('STALE_DELIVERY_LEASE');
    const isTestPurchase=Boolean(v.test_purchase);
    nk.sqlExec(`UPDATE monetization_purchase_orders SET is_test_purchase=$2, accounting_class=$3, verified_quantity=COALESCE(verified_quantity,$4), updated_at=NOW() WHERE id=$1`,
      [order.id, isTestPurchase, isTestPurchase ? 'sandbox_test' : 'commercial', v.quantity]);
    const proof=pdProof(nk,order,job.token_hash);if(proof.inconsistent)throw Error('INCONSISTENT_DELIVERY');
    // A previously delivered order can finish Google's acknowledgement during maintenance.
    // Admission is required only when repairing or creating delivery effects.
    if(!proof.complete||order.status!=='fulfilled') {
    if(identityRestoreBlocked(nk)||identityGameplayGate(workerCtx,nk))throw Error('ACCOUNT_ADMISSION_REVIEW_REQUIRED');
    const server=validatedServer(nk,{server_id:scope.serverId,generation:scope.generation});
    if(server.error)throw Error('ORIGINAL_SERVER_UNAVAILABLE');
    if(!nk.sqlQuery("SELECT 1 FROM player_characters WHERE account_id=$1::UUID AND server_id=$2 AND generation=$3 AND status='ready'",[scope.accountId,scope.serverId,scope.generation]).length)throw Error('ORIGINAL_CHARACTER_REVIEW_REQUIRED');
    const result=JSON.parse(withActiveAccount(nk,order.user_id,()=>withServerRequest(nk,scope,()=>fulfillVerifiedStoreOrder(workerCtx,logger,characterRuntime(nk,scope),order,
      {platform:'android',productId:order.product_id,storeProductId:v.product_id,transactionId:v.transaction_id,tokenHash:job.token_hash,seenBefore:false,receiptOwner:order.user_id,mode,verifiedQuantity:v.quantity}))));
    if(result.status!=='success'){
        if(typeof recordTelemetryEvent==='function'){
            recordTelemetryEvent(nk,logger,{
                eventName:'iap_fail',
                userId:order.user_id,
                props:{product_id:String(order.product_id||''),platform:'android',reason:String(result.reason||'DELIVERY_FAILED')},
            });
        }
        if(result.reason==='DUPLICATE_UNIQUE_PURCHASE_PAID')throw Error('DUPLICATE_UNIQUE_PURCHASE_PAID');
        throw Error('DELIVERY_RETRY_REQUIRED');
    }
    }
    if(!pdProof(nk,order,job.token_hash).complete)throw Error('INCONSISTENT_DELIVERY');
    if(nk.sqlQuery('SELECT 1 FROM store_purchase_voids WHERE token_hash=$1',[job.token_hash]).length){pdFinish(nk,job,'blocked','PAYMENT_REVOKED','VOIDED');return {delivered:false};}
    const saved=nk.sqlQuery(`UPDATE payment_delivery_jobs SET status='delivered',delivery_completed_at=COALESCE(delivery_completed_at,NOW()),last_error='',review_code='',last_verified_at=NOW(),revision=revision+1,updated_at=NOW()
      WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW() RETURNING token_hash`,[job.token_hash,job.lease_id]);
    if(!saved.length)throw Error('STALE_DELIVERY_LEASE');
    return {delivered:true,fulfillment_type:order.fulfillment_type};
}
const googlePlayDelivery:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    if(ctx.userId||!ctx.env||!ctx.env.MONETIZATION_VERIFIER_SECRET)return pdError(403,'FORBIDDEN');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return pdError(400,'INVALID_REQUEST');}
    if((payload||'').length>20000||req.verifier_secret!==ctx.env.MONETIZATION_VERIFIER_SECRET)return pdError(403,'FORBIDDEN');
    const hash=String(req.token_hash||'');
    try {
        if(req.action==='health'){
            const stats=nk.sqlQuery(`SELECT count(*) FILTER(WHERE status='review')::int AS review_count,
              count(*) FILTER(WHERE status<>'review')::int AS outstanding,
              COALESCE(EXTRACT(EPOCH FROM NOW()-MIN(created_at) FILTER(WHERE payment_state='PURCHASED')),0)::bigint AS oldest_paid_seconds
              FROM payment_delivery_jobs WHERE status IN ('queued','processing','retry','delivered','review')`)[0];
            return JSON.stringify({success:true,stats});
        }
        if(req.action==='lease'){
            const limit=Math.min(20,Math.max(1,Number(req.limit)||5)),lease=nk.uuidv4();
            const jobs=nk.sqlQuery(`WITH due AS (SELECT token_hash FROM payment_delivery_jobs WHERE status IN ('queued','retry','processing','delivered')
              AND next_attempt_at<=NOW() AND (lease_until IS NULL OR lease_until<NOW()) ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
              UPDATE payment_delivery_jobs j SET status='processing',lease_id=$2,lease_until=NOW()+INTERVAL '120 seconds',attempts=attempts+1,revision=revision+1,updated_at=NOW()
              FROM due WHERE j.token_hash=due.token_hash RETURNING j.token_hash,j.encrypted_token,j.package_name,j.product_id,j.expected_order_id,j.expected_user_id,j.lease_id`,[Math.floor(limit),lease]);
            return JSON.stringify({success:true,jobs});
        }
        if(req.action==='expire_checkouts'){
            const limit=Math.min(200,Math.max(1,Number(req.limit)||100));
            const expired=nk.sqlQuery(`WITH stale AS (
              SELECT o.id FROM monetization_purchase_orders o
              WHERE o.status='pending' AND o.checkout_state='OPEN' AND o.expires_at<=NOW() AND o.validated_at IS NULL
                AND NOT EXISTS(SELECT 1 FROM store_receipt_reservations r WHERE r.order_id=o.id)
                AND NOT EXISTS(SELECT 1 FROM monetization_purchases mp WHERE COALESCE(NULLIF(mp.purchase_order_id,''),mp.request_id)=o.id)
                AND NOT EXISTS(SELECT 1 FROM payment_delivery_jobs j WHERE (j.purchase_order_id=o.id OR j.expected_order_id=o.id) AND j.status IN ('queued','processing','retry','delivered'))
              ORDER BY o.expires_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED
            ) UPDATE monetization_purchase_orders o SET checkout_state='EXPIRED',checkout_closed_at=NOW(),checkout_close_reason='sweep_timeout',updated_at=NOW()
              FROM stale WHERE o.id=stale.id RETURNING o.id`,[Math.floor(limit)]);
            return JSON.stringify({success:true,expired_count:expired.length});
        }
        if(!/^[a-f0-9]{64}$/.test(hash))return pdError(400,'INVALID_TOKEN_HASH');
        if(req.action==='enqueue'){
            if(typeof req.encrypted_token!=='string'||!/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(req.encrypted_token)||req.encrypted_token.length>16000
              ||typeof req.package_name!=='string'||!/^[a-zA-Z0-9_.]{3,200}$/.test(req.package_name))return pdError(400,'INVALID_ENCRYPTED_RECEIPT');
            const initialState=req.initial_payment_state==='PENDING'?'PENDING':'UNKNOWN';
            const initialStatus=initialState==='PENDING'?'retry':'queued';
            let boundOrderId:string|null=null;
            if(typeof req.purchase_order_id==='string'&&req.purchase_order_id.length>0&&req.purchase_order_id.length<=180){
                const found=nk.sqlQuery('SELECT id FROM monetization_purchase_orders WHERE id=$1',[req.purchase_order_id]);
                if(found.length)boundOrderId=String(found[0].id);
            }
            const args=[hash,req.encrypted_token,req.package_name,String(req.product_id||'').slice(0,200),String(req.expected_order_id||'').slice(0,180),String(req.expected_user_id||'').slice(0,80),boundOrderId,initialState,initialStatus];
            const inserted=nk.sqlQuery(`INSERT INTO payment_delivery_jobs(token_hash,encrypted_token,package_name,product_id,expected_order_id,expected_user_id,purchase_order_id,payment_state,status,last_verified_at)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $8='PENDING' THEN NOW() ELSE NULL END) ON CONFLICT DO NOTHING RETURNING token_hash`,args);
            const old=nk.sqlQuery('SELECT package_name,product_id,expected_order_id,expected_user_id,purchase_order_id,status,payment_state,last_error,review_code,review_case_id FROM payment_delivery_jobs WHERE token_hash=$1',[hash])[0];
            if(!old)return pdError(409,'DELIVERY_OPERATION_RETRY');
            const bindingMismatch=old.package_name!==args[2]||old.product_id&&args[3]&&old.product_id!==args[3]||old.expected_order_id&&args[4]&&old.expected_order_id!==args[4]||old.expected_user_id&&args[5]&&old.expected_user_id!==args[5];
            if(bindingMismatch&&req.review!==true)return pdError(409,'RECEIPT_BINDING_CONFLICT');
            if(boundOrderId&&!old.purchase_order_id&&['queued','retry'].includes(old.status)){
                nk.sqlExec(`UPDATE payment_delivery_jobs SET purchase_order_id=$2,payment_state=CASE WHEN payment_state='UNKNOWN' AND $3='PENDING' THEN 'PENDING' ELSE payment_state END,updated_at=NOW() WHERE token_hash=$1 AND purchase_order_id IS NULL`,[hash,boundOrderId,initialState]);
            }
            // A fresh provider notification can arrive during a long PENDING backoff.
            // Wake only idle jobs. The worker still has to verify Google's current state.
            if(old.status==='retry' && initialState!=='PENDING' && !req.review && !req.revoked){
                nk.sqlExec(`UPDATE payment_delivery_jobs SET next_attempt_at=NOW(),updated_at=NOW()
                  WHERE token_hash=$1 AND status='retry' AND next_attempt_at>NOW()
                    AND (lease_until IS NULL OR lease_until<NOW())`,[hash]);
            }
            if(req.revoked===true){
                nk.sqlQuery('SELECT void_store_purchase($1)',[hash]);
                if(typeof refundProcessOrderRevocation==='function'){
                    try{
                        refundProcessOrderRevocation(nk,{
                            eventKey:'enqueue_void:'+hash,
                            source:'delivery_void',
                            tokenHash:hash,
                        });
                    }catch(_rfErr){/* Tombstone remains durable */}
                }
                nk.sqlExec("UPDATE payment_delivery_jobs SET status='blocked',payment_state='VOIDED',last_error='PAYMENT_REVOKED',lease_id='',lease_until=NULL,revision=revision+1,updated_at=NOW() WHERE token_hash=$1",[hash]);
            }else if(req.review===true){
                const caseId=pdNewReviewCaseId(nk);
                const rawReviewCode=String(req.review_code||'');
                const reviewCode=/^[A-Z_]{3,100}$/.test(rawReviewCode)?rawReviewCode:'PARTIAL_REFUND_REVIEW';
                nk.sqlExec("UPDATE payment_delivery_jobs SET status='review',last_error=$2,review_code=CASE WHEN review_code='' THEN $2 ELSE review_code END,review_case_id=CASE WHEN review_case_id='' THEN $3 ELSE review_case_id END,lease_id='',lease_until=NULL,revision=revision+1,updated_at=NOW() WHERE token_hash=$1 AND status NOT IN ('blocked','complete')",[hash,reviewCode,caseId]);
            }
            const cur=nk.sqlQuery('SELECT status,payment_state,last_error,review_code,review_case_id FROM payment_delivery_jobs WHERE token_hash=$1',[hash])[0];
            const isQueued=['queued','retry','processing','delivered'].includes(cur.status);
            return JSON.stringify({
                success:true,
                queued:isQueued,
                created:inserted.length>0,
                job_status:cur.status,
                payment_state:cur.payment_state,
                already_complete:cur.status==='complete',
                review:cur.status==='review',
                blocked:cur.status==='blocked',
                reason:String(cur.last_error||''),
                review_code:String(cur.review_code||''),
                review_case_id:String(cur.review_case_id||''),
            });
        }
        const job=nk.sqlQuery('SELECT * FROM payment_delivery_jobs WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW()',[hash,String(req.lease_id||'')])[0];
        if(!job)return pdError(409,'STALE_DELIVERY_LEASE');
        if(req.action==='apply'){
            try{return JSON.stringify({success:true,...pdPreparedResult(nk,job,req,pdApply(ctx,logger,nk,job,req.verified))});}
            catch(error){const reason=String(error).replace(/^Error: /,'');const transient=['DELIVERY_RETRY_REQUIRED','ORIGINAL_SERVER_UNAVAILABLE','SERVER_REQUEST_FENCED'].includes(reason);
              const bounded=/^[A-Z_]{3,100}$/.test(reason)?reason:'DELIVERY_REVIEW_REQUIRED';
              pdFinish(nk,job,transient?'retry':'review',bounded,undefined,transient?'':bounded);
              const after=nk.sqlQuery('SELECT review_code,review_case_id FROM payment_delivery_jobs WHERE token_hash=$1',[hash])[0];
              return JSON.stringify({success:true,delivered:false,review:!transient,reason:bounded,review_code:after?String(after.review_code||''):'',review_case_id:after?String(after.review_case_id||''):''});}
        }
        if(req.action==='finalized'){
            if(!job.delivery_completed_at||job.status!=='delivered')return pdError(409,'DELIVERY_NOT_COMPLETE');
            const done=nk.sqlQuery(`UPDATE payment_delivery_jobs SET status='complete',finalized_at=NOW(),lease_id='',lease_until=NULL,last_error='',review_code='',revision=revision+1,updated_at=NOW()
              WHERE token_hash=$1 AND lease_id=$2 AND lease_until>NOW() AND NOT EXISTS(SELECT 1 FROM store_purchase_voids WHERE token_hash=$1) RETURNING token_hash`,[hash,job.lease_id]);
            return done.length?JSON.stringify({success:true}):pdError(409,'STALE_OR_REVOKED_DELIVERY');
        }
        if(req.action==='retry'){
            const reason=String(req.reason||'PROVIDER_RETRY');const bounded=/^[A-Z_]{3,100}$/.test(reason)?reason:'PROVIDER_RETRY';
            pdFinish(nk,job,req.review===true?'review':'retry',bounded,undefined,req.review===true?bounded:'');
            return JSON.stringify({success:true});
        }
        return pdError(400,'INVALID_ACTION');
    }catch(_error){logger.warn('Payment recovery operation failed; retry with durable identity');return pdError(409,'DELIVERY_OPERATION_RETRY');}
};
function pdAdmin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,retry:boolean):string {
    if(!ctx.userId||!isConfigAdmin(ctx))return pdError(403,'FORBIDDEN');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return pdError(400,'INVALID_REQUEST');}
    const order=nk.sqlQuery('SELECT * FROM monetization_purchase_orders WHERE id=$1',[String(req.order_id||'')])[0];
    if(!order)return pdError(404,'ORDER_NOT_FOUND');
    const summary=pdSummary(nk,order);if(!retry)return JSON.stringify({success:true,data:summary});
    if(typeof req.reason!=='string'||req.reason.trim().length<5||req.reason.length>500)return pdError(400,'REASON_REQUIRED');
    if(!summary.can_retry)return pdError(409,summary.reason);
    const rows=nk.sqlQuery(`WITH queued AS (UPDATE payment_delivery_jobs SET status='queued',next_attempt_at=NOW(),last_error='',review_code='',revision=revision+1,updated_at=NOW()
      WHERE (purchase_order_id=$1 OR expected_order_id=$1) AND status IN ('queued','retry','review','delivered') AND last_error<>'PARTIAL_REFUND_REVIEW' AND payment_state NOT IN ('CANCELED','VOIDED','PENDING')
      AND (lease_until IS NULL OR lease_until<NOW()) AND NOT EXISTS(SELECT 1 FROM store_purchase_voids v WHERE v.token_hash=payment_delivery_jobs.token_hash)
      RETURNING token_hash,revision)
      INSERT INTO payment_delivery_audit(actor,action,order_id,token_hash,reason,job_revision) SELECT $2,'admin_retry',$1,token_hash,$3,revision FROM queued RETURNING id`,[order.id,ctx.userId,req.reason.trim()]);
    return rows.length?JSON.stringify({success:true,data:{success:true,message:'Đã xếp hàng kiểm tra và tiếp tục đơn gốc; không tạo thêm phần thưởng.'}}):pdError(409,'DELIVERY_STATE_CHANGED');
}
function rpcAdminOrderRecovery(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return pdAdmin(c,n,p,false);}
function rpcAdminOrderFulfill(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return pdAdmin(c,n,p,true);}

function rpcAdminRecoveryJobsList(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    if(!ctx.userId||!isConfigAdmin(ctx))return pdError(403,'FORBIDDEN');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return pdError(400,'INVALID_REQUEST');}
    const limit=Math.min(100,Math.max(1,Number(req.limit)||30));
    const offset=Math.max(0,Math.floor(Number(req.offset)||0));
    const where:string[]=['TRUE'];const params:any[]=[];
    const add=(sql:string,val:any)=>{params.push(val);where.push(sql.replace(/\?/g,'$'+params.length));};
    const status=String(req.status||'all').trim();
    if(status&&status!=='all'){
        if(!['queued','processing','retry','delivered','complete','blocked','review'].includes(status))return pdError(400,'INVALID_REQUEST');
        add('j.status=?',status);
    }
    const pstate=String(req.payment_state||'all').trim();
    if(pstate&&pstate!=='all'){
        if(!['UNKNOWN','PENDING','PURCHASED','CANCELED','VOIDED'].includes(pstate))return pdError(400,'INVALID_REQUEST');
        add('j.payment_state=?',pstate);
    }
    const reviewCode=String(req.review_code||'').trim();
    if(reviewCode)add('(j.review_code=? OR j.last_error=?)',reviewCode);
    const productId=String(req.product_id||'').trim();
    if(productId)add('j.product_id=?',productId);
    const search=String(req.search||'').trim();
    if(search){
        const like='%'+search+'%';
        params.push(like);const idx='$'+params.length;
        where.push(`(j.review_case_id ILIKE ${idx} OR COALESCE(j.purchase_order_id,'') ILIKE ${idx} OR j.expected_order_id ILIKE ${idx} OR j.expected_user_id ILIKE ${idx} OR j.product_id ILIKE ${idx} OR j.token_hash ILIKE ${idx})`);
    }
    const filter=where.join(' AND ');
    const countRows=nk.sqlQuery(`SELECT COUNT(*)::INT AS total FROM payment_delivery_jobs j WHERE ${filter}`,params);
    const summaryRows=nk.sqlQuery(`SELECT status,COUNT(*)::INT AS count FROM payment_delivery_jobs GROUP BY status`,[]);
    const reviewBreakdown=nk.sqlQuery(`SELECT COALESCE(NULLIF(review_code,''),NULLIF(last_error,''),'UNKNOWN') AS code,COUNT(*)::INT AS count FROM payment_delivery_jobs WHERE status='review' GROUP BY 1 ORDER BY 2 DESC`,[]);
    params.push(limit,offset);
    const rows=nk.sqlQuery(`SELECT j.token_hash,j.package_name,j.product_id,j.expected_order_id,j.expected_user_id,j.purchase_order_id,
      j.payment_state,j.status,j.attempts,j.revision,j.last_error,j.review_code,j.review_case_id,
      (j.lease_until>NOW()) AS leased,j.delivery_completed_at::text,j.finalized_at::text,j.last_verified_at::text,
      j.next_attempt_at::text,j.created_at::text,j.updated_at::text,
      (o.id IS NOT NULL) AS has_original_order,COALESCE(o.status,'') AS original_order_status,
      COALESCE(o.checkout_state,'') AS original_checkout_state,
      (mp.id IS NOT NULL) AS has_ledger,COALESCE(mp.status,'') AS ledger_status,
      EXISTS(SELECT 1 FROM store_purchase_voids v WHERE v.token_hash=j.token_hash) AS is_voided
      FROM payment_delivery_jobs j
      LEFT JOIN monetization_purchase_orders o ON o.id=COALESCE(NULLIF(j.purchase_order_id,''),NULLIF(j.expected_order_id,''))
      LEFT JOIN monetization_purchases mp ON mp.purchase_token_hash=j.token_hash
      WHERE ${filter}
      ORDER BY CASE WHEN j.status='review' THEN 0 WHEN j.status IN ('delivered','retry','queued','processing') THEN 1 ELSE 2 END, j.updated_at DESC
      LIMIT $${params.length-1} OFFSET $${params.length}`,params);
    const statusCounts:any={};
    for(const r of summaryRows)statusCounts[String(r.status)]=Number(r.count||0);
    return JSON.stringify({
        success:true,
        data:{
            jobs:rows.map((r:any)=>({
                token_hash:String(r.token_hash),package_name:String(r.package_name),product_id:String(r.product_id||''),
                expected_order_id:String(r.expected_order_id||''),expected_user_id:String(r.expected_user_id||''),
                purchase_order_id:r.purchase_order_id?String(r.purchase_order_id):null,
                payment_state:String(r.payment_state||'UNKNOWN'),status:String(r.status),attempts:Number(r.attempts||0),
                revision:Number(r.revision||1),last_error:String(r.last_error||''),review_code:String(r.review_code||''),
                review_case_id:String(r.review_case_id||''),leased:r.leased===true,
                delivery_completed_at:r.delivery_completed_at||null,finalized_at:r.finalized_at||null,
                last_verified_at:r.last_verified_at||null,next_attempt_at:r.next_attempt_at||null,
                created_at:r.created_at,updated_at:r.updated_at,
                has_original_order:r.has_original_order===true,original_order_status:String(r.original_order_status||''),
                original_checkout_state:String(r.original_checkout_state||''),
                has_ledger:r.has_ledger===true,ledger_status:String(r.ledger_status||''),is_voided:r.is_voided===true,
            })),
            total:Number(countRows[0]?.total||0),
            status_counts:statusCounts,
            review_breakdown:reviewBreakdown.map((r:any)=>({code:String(r.code),count:Number(r.count||0)})),
        },
    });
}

function rpcAdminRecoveryJobReverify(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    if(!ctx.userId||!isConfigAdmin(ctx))return pdError(403,'FORBIDDEN');
    let req:any;try{req=JSON.parse(payload||'{}');}catch(_e){return pdError(400,'INVALID_REQUEST');}
    if(typeof req.reason!=='string'||req.reason.trim().length<5||req.reason.length>500)return pdError(400,'REASON_REQUIRED');
    const caseId=String(req.review_case_id||'').trim();
    const tokenHash=String(req.token_hash||'').trim();
    if(!caseId&&!/^[a-f0-9]{64}$/.test(tokenHash))return pdError(400,'INVALID_REQUEST');
    const jobs=caseId
        ?nk.sqlQuery('SELECT * FROM payment_delivery_jobs WHERE review_case_id=$1',[caseId])
        :nk.sqlQuery('SELECT * FROM payment_delivery_jobs WHERE token_hash=$1',[tokenHash]);
    if(!jobs.length)return pdError(404,'JOB_NOT_FOUND');
    const job=jobs[0];
    const secret=String(ctx.env&&ctx.env.MONETIZATION_VERIFIER_SECRET||'');
    if(!secret)return pdError(503,'VERIFIER_UNAVAILABLE');
    const inspectUrl=String(ctx.env.MONETIZATION_VERIFIER_INSPECT_URL||String(ctx.env.MONETIZATION_VERIFIER_URL||'http://monetization-verifier:8080/google-play/verify').replace(/\/google-play\/verify$/,'/google-play/inspect'));
    let inspection:any;
    try{
        const res=nk.httpRequest(inspectUrl,'post',{'Authorization':'Bearer '+secret,'Content-Type':'application/json'},JSON.stringify({
            token_hash:String(job.token_hash),encrypted_token:String(job.encrypted_token),
            package_name:String(job.package_name),product_id:String(job.product_id||''),
        }),10000);
        if(res.code!==200)return pdError(502,'VERIFIER_UNAVAILABLE');
        inspection=JSON.parse(res.body||'{}');
        if(!inspection||inspection.ok!==true)return pdError(502,'VERIFIER_UNAVAILABLE');
    }catch(_e){return pdError(502,'VERIFIER_UNAVAILABLE');}
    const pstate=['UNKNOWN','PENDING','PURCHASED','CANCELED','VOIDED'].includes(String(inspection.state||''))?String(inspection.state):null;
    const updated=nk.sqlQuery(`UPDATE payment_delivery_jobs SET payment_state=COALESCE($2,payment_state),last_verified_at=NOW(),revision=revision+1,updated_at=NOW()
      WHERE token_hash=$1 RETURNING revision`,[job.token_hash,pstate]);
    const rev=updated.length?Number(updated[0].revision):Number(job.revision);
    nk.sqlExec(`INSERT INTO payment_delivery_audit(actor,action,order_id,token_hash,reason,job_revision) VALUES($1,'admin_reverify',$2,$3,$4,$5)`,
      [ctx.userId,String(inspection.order_id||job.purchase_order_id||job.expected_order_id||''),String(job.token_hash),req.reason.trim(),rev]);
    const originalOrder=inspection.order_id?nk.sqlQuery('SELECT id,user_id,product_id,store_product_id,status,checkout_state,vip_environment,target_server_id,target_generation FROM monetization_purchase_orders WHERE id=$1',[String(inspection.order_id)])[0]:null;
    const ledger=nk.sqlQuery('SELECT id,user_id,product_id,status,purchase_order_id FROM monetization_purchases WHERE purchase_token_hash=$1',[job.token_hash])[0];
    return JSON.stringify({
        success:true,
        data:{
            token_hash:String(job.token_hash),
            review_case_id:String(job.review_case_id||''),
            job_status:String(job.status),
            provider:{
                state:String(inspection.state||'UNKNOWN'),
                product_id:String(inspection.product_id||''),
                order_id:String(inspection.order_id||''),
                user_id:String(inspection.user_id||''),
                transaction_id:String(inspection.transaction_id||''),
                quantity:Number(inspection.quantity||0),
                test_purchase:Boolean(inspection.test_purchase),
                acknowledgement_state:inspection.acknowledgement_state??null,
                consumption_state:inspection.consumption_state??null,
                refundable_quantity:inspection.refundable_quantity??null,
            },
            original_order:originalOrder?{
                id:String(originalOrder.id),user_id:String(originalOrder.user_id),product_id:String(originalOrder.product_id),
                status:String(originalOrder.status),checkout_state:String(originalOrder.checkout_state||'OPEN'),
                vip_environment:String(originalOrder.vip_environment||''),
                target_server_id:String(originalOrder.target_server_id||''),target_generation:Number(originalOrder.target_generation||0),
            }:null,
            ledger:ledger?{id:Number(ledger.id),user_id:String(ledger.user_id),product_id:String(ledger.product_id),status:String(ledger.status),purchase_order_id:String(ledger.purchase_order_id||'')}:null,
            owner_matches_expected:Boolean(inspection.user_id&&job.expected_user_id&&String(inspection.user_id)===String(job.expected_user_id)),
            owner_matches_order:Boolean(originalOrder&&inspection.user_id&&String(originalOrder.user_id)===String(inspection.user_id)),
            proof:originalOrder?pdProof(nk,originalOrder,String(job.token_hash)):null,
        },
    });
}

// Internal delivery bridge only. Never export mutable settlement fields or token envelopes.
function pdPreparedResult(nk:nkruntime.Nakama,job:any,req:any,result:any):any {
    if(!result.delivered || req.include_order!==true)return result;
    const rows=nk.sqlQuery(`SELECT row_to_json(original)::text AS snapshot FROM (
      SELECT id,user_id,product_id,reward_snapshot,fulfillment_type,platform,store_product_id,
             target_server_id,target_generation,vip_exp::text AS vip_exp,vip_environment,
             created_at AT TIME ZONE 'UTC' AS created_utc,expires_at AT TIME ZONE 'UTC' AS expires_utc
      FROM monetization_purchase_orders WHERE id=$1 AND user_id=$2 AND status='fulfilled'
        AND purchase_token_hash=$3 AND transaction_id=$4
    ) original`,[req.verified.order_id,req.verified.user_id,job.token_hash,req.verified.transaction_id]);
    if(rows.length!==1)throw Error('DELIVERY_RETRY_REQUIRED');
    result.original_order=JSON.parse(rows[0].snapshot);
    return result;
}

function pdTryFallbackRecoverOrder(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,orderId:string):{attempted:boolean;delivered?:boolean;revoked?:boolean;review?:boolean;reason?:string;review_case_id?:string;payment_state?:string} {
    const job=nk.sqlQuery(`SELECT *,(lease_until IS NOT NULL AND lease_until>NOW()) AS leased FROM payment_delivery_jobs
      WHERE purchase_order_id=$1 OR expected_order_id=$1 ORDER BY updated_at DESC LIMIT 1`,[orderId])[0];
    if(!job||['complete','blocked','review'].includes(String(job.status))||job.leased===true||!job.encrypted_token)return {attempted:false};
    const secret=String(ctx.env&&ctx.env.MONETIZATION_VERIFIER_SECRET||'');
    if(!secret)return {attempted:false};
    const inspectUrl=String(ctx.env.MONETIZATION_VERIFIER_INSPECT_URL||String(ctx.env.MONETIZATION_VERIFIER_URL||'http://monetization-verifier:8080/google-play/verify').replace(/\/google-play\/verify$/,'/google-play/inspect'));
    let inspection:any;
    try{
        const res=nk.httpRequest(inspectUrl,'post',{'Authorization':'Bearer '+secret,'Content-Type':'application/json'},JSON.stringify({
            token_hash:String(job.token_hash),encrypted_token:String(job.encrypted_token),
            package_name:String(job.package_name),product_id:String(job.product_id||''),
        }),6000);
        if(res.code!==200)return {attempted:false};
        inspection=JSON.parse(res.body||'{}');
        if(!inspection||inspection.ok!==true)return {attempted:false};
    }catch(_e){return {attempted:false};}
    if(inspection.state==='PENDING'){
        nk.sqlExec("UPDATE payment_delivery_jobs SET payment_state='PENDING',last_verified_at=NOW(),updated_at=NOW() WHERE token_hash=$1 AND revision=$2 AND status IN ('queued','retry')",[job.token_hash,job.revision]);
        return {attempted:true,delivered:false,payment_state:'PENDING'};
    }
    if(inspection.state==='CANCELED'||inspection.state==='VOIDED'){
        nk.sqlQuery('SELECT void_store_purchase($1)',[job.token_hash]);
        pdCancelPurchaseOrder(nk,job,'payment_revoked');
        nk.sqlExec("UPDATE payment_delivery_jobs SET status='blocked',payment_state=$2,last_error='PAYMENT_REVOKED',lease_id='',lease_until=NULL,revision=revision+1,updated_at=NOW() WHERE token_hash=$1",[job.token_hash,String(inspection.state)]);
        return {attempted:true,delivered:false,revoked:true,payment_state:String(inspection.state)};
    }
    if(inspection.state!=='PURCHASED')return {attempted:false};
    const lease=nk.uuidv4();
    const leased=nk.sqlQuery(`UPDATE payment_delivery_jobs SET status='processing',lease_id=$2,lease_until=NOW()+INTERVAL '60 seconds',attempts=attempts+1,revision=revision+1,updated_at=NOW()
      WHERE token_hash=$1 AND revision=$3 AND (lease_until IS NULL OR lease_until<NOW()) AND status IN ('queued','retry','delivered') RETURNING *`,[job.token_hash,lease,job.revision]);
    if(!leased.length)return {attempted:false};
    try{
        const applied=pdApply(ctx,logger,nk,leased[0],inspection);
        return {attempted:true,delivered:Boolean(applied&&applied.delivered)};
    }catch(error){
        const reason=String(error).replace(/^Error: /,'');
        const transient=['DELIVERY_RETRY_REQUIRED','ORIGINAL_SERVER_UNAVAILABLE','SERVER_REQUEST_FENCED'].includes(reason);
        const bounded=/^[A-Z_]{3,100}$/.test(reason)?reason:'DELIVERY_REVIEW_REQUIRED';
        pdFinish(nk,leased[0],transient?'retry':'review',bounded,undefined,transient?'':bounded);
        const after=nk.sqlQuery('SELECT review_case_id FROM payment_delivery_jobs WHERE token_hash=$1',[job.token_hash])[0];
        return {attempted:true,delivered:false,review:!transient,reason:bounded,review_case_id:after?String(after.review_case_id||''):''};
    }
}

function pdRecordReviewFromReceipt(ctx:nkruntime.Context,nk:nkruntime.Nakama,args:{token:string;packageName:string;productId:string;expectedOrderId?:string;expectedUserId:string;reviewCode:string}):void {
    const secret=String(ctx.env&&ctx.env.MONETIZATION_VERIFIER_SECRET||'');
    if(!secret||!args.token)return;
    const url=String(ctx.env.MONETIZATION_VERIFIER_REVIEW_URL||String(ctx.env.MONETIZATION_VERIFIER_URL||'http://monetization-verifier:8080/google-play/verify').replace(/\/google-play\/verify$/,'/google-play/record-review'));
    try{
        nk.httpRequest(url,'post',{'Authorization':'Bearer '+secret,'Content-Type':'application/json'},JSON.stringify({
            purchase_token:args.token,
            package_name:args.packageName,
            product_id:args.productId,
            expected_order_id:args.expectedOrderId||'',
            expected_user_id:args.expectedUserId,
            review_code:args.reviewCode,
        }),4000);
    }catch(_e){/* Best-effort audit enqueue; preserve 409 response. */}
}
