// Run via test_c271_refund_matrix.cjs --audit-currency. No access to dev data.
const assert = require('node:assert/strict');
module.exports = async ({sql,makeUser,seedChar,createOrderAndGrant,sha256})=>{
  const {uid,call}=await makeUser('currency-audit');
  seedChar(uid);
  const order=createOrderAndGrant({uid,orderId:'mixed-grant',productId:'daily_deal',gems:50});
  const card=createOrderAndGrant({uid,orderId:'card',productId:'growth_fund',gems:200});
  const rows=[];
  for(const [type,src,gems,gold] of [
    ['purchase','purchase:'+order.tokenHash,50,25000],
    ['gift_code','gift_code:fixture',40,100],
    ['daily_pack','growth_fund:'+card.tokenHash+':1',100,0],
    ['daily_pack','growth_fund:'+card.tokenHash+':2',100,0],
    ['admin_mail_send','admin:fixture',10,200],
    ['weekly','weekly:fixture',0,500],
    ['purchase','purchase:'+sha256('unbound'),12,0],
  ]){
    const id='m_'+sha256(src).slice(0,48);
    const attachments=Object.entries({gems,gold}).filter(([,amount])=>amount).map(([id,amount])=>({id,amount,type:'resource'}));
    const mail={id,category:'system',title:'audit',body:'',sender_name:'audit',source_id:src,source_type:type,
      attachments,version:1,weekly:null,created_at_ms:Date.now(),read_at_ms:null,claimed_at_ms:null,deleted_at_ms:null,expires_at_ms:null,purge_at_ms:null};
    sql(`INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_mail','s001:g1:${id}','${uid}','${JSON.stringify(mail)}','v1',0,0)`);
    const claim=()=>call('mail_claim',{server_id:'s001',generation:1,id});
    const first=await claim();
    if(src==='purchase:'+sha256('unbound')){
      assert.equal(first.success,false);
      assert.equal(first.code||first.reason,'PURCHASE_REVIEW_REQUIRED',JSON.stringify(first));
      assert.equal(sql(`SELECT value->>'claimed_at_ms' IS NULL FROM storage WHERE user_id='${uid}' AND collection='player_mail' AND key='s001:g1:${id}'`),'t');
      continue;
    }
    assert.equal(first.success,true,JSON.stringify(first).slice(0,400));
    const replay=await claim();
    assert.equal(replay.already_claimed,true);
    const state=JSON.parse(sql(`SELECT json_build_object('profile',(SELECT value->'resources' FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s001:g1:main'),
      'wallet',(SELECT json_build_array(paid_gems,free_gems) FROM wallet_state WHERE user_id='${uid}' AND target_server_id='s001'),
      'lots',(SELECT json_agg(json_build_array(lot_kind,source,purchase_order_id,period_index,gross_qty) ORDER BY lot_id) FROM gem_lots WHERE user_id='${uid}'))`));
    assert.equal(state.profile.gems,(rows.at(-1)?.profile.gems||0)+gems);
    assert.equal(state.profile.gold,(rows.at(-1)?.profile.gold||0)+gold);
    rows.push({type,gems,gold,...state});
  }
  assert.deepEqual(rows[5].wallet,[250,50]);
  const scoped={server_id:'s001',generation:1};
  // A write failure on line two must undo line one and both lot mutations.
  sql(`BEGIN;
    CREATE FUNCTION pg_temp.break_spend() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation_id='audit-rollback' AND NEW.line_no=2 THEN RAISE EXCEPTION 'injected'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER audit_break BEFORE INSERT ON gem_ledger FOR EACH ROW EXECUTE FUNCTION pg_temp.break_spend();
    DO $$ BEGIN
      PERFORM c271_spend_gems('${uid}','s001',1,'audit-rollback',60,'audit','player','observe',1);
      RAISE EXCEPTION 'missing injected failure';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'injected' THEN RAISE; END IF; END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM gem_ledger WHERE operation_id='audit-rollback')
        OR (SELECT sum(remaining_qty) FROM gem_lots WHERE user_id='${uid}')<>300
        OR (SELECT paid_gems+free_gems FROM wallet_state WHERE user_id='${uid}')<>300
        THEN RAISE EXCEPTION 'partial commit'; END IF;
    END $$;
    UPDATE gem_lots SET remaining_qty=remaining_qty-1,spent_qty=spent_qty+1 WHERE user_id='${uid}' AND lot_kind='free' AND remaining_qty>0;
    DO $$ BEGIN
      IF (c271_reconcile_integrity_report()->>'lot_wallet_mismatches')::integer<>1
        OR (c271_reconcile_integrity_report()->>'clean')::boolean THEN RAISE EXCEPTION 'undetected drift'; END IF;
    END $$;
    ROLLBACK;`);
  const spends=[];
  for (const [resource_id,amount] of [['gems',60],['gold',1000]]) {
    const result=await call('spend_resource',{...scoped,request_id:'audit_'+resource_id,resource_id,amount});
    spends.push({resource_id,success:result.success,code:result.code,remaining:result.remaining});
  }
  const replay=sql(`SELECT c271_spend_gems('${uid}','s001',1,operation_id,60,'audit','player','observe',1)->>'duplicated'
    FROM gem_ledger WHERE user_id='${uid}' AND entry_type='spend' AND line_no=1`);
  assert.equal(replay,'true');
  const wallet=sql(`SELECT paid_gems,free_gems FROM wallet_state WHERE user_id='${uid}'`);
  sql(`UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,payment_enabled}','true');
       UPDATE game_store_products SET active=true,unique_purchase=true WHERE product_id='remove_ads_permanent';`);
  const status=async()=> {
    const response=await call('get_monetization_status',scoped);
    assert.equal(response.status,'success',JSON.stringify(response).slice(0,240));
    const {active,permanent,remaining_seconds}=response.data.no_ads;
    return {active,permanent,remaining_seconds};
  };
  const product_id='remove_ads_permanent';
  const timed=createOrderAndGrant({uid,orderId:'timed',productId:'remove_ads_30d',gems:0});
  const perm=createOrderAndGrant({uid,orderId:'perm-refund',productId:product_id,gems:0});
  sql(`UPDATE monetization_purchases SET granted_seconds=2592000,consumed_at=now()-interval '12 days' WHERE purchase_order_id='${timed.orderId}';
       UPDATE monetization_purchases SET granted_seconds=3153600000 WHERE purchase_order_id='perm-refund';
       INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id)
       VALUES('${uid}','s001',1,now()+interval '3153600000 seconds'+interval '18 days','google_play','remove_ads_permanent');`);
  sql(`UPDATE storage SET value=jsonb_set(value,'{owned_iap_products}','["remove_ads_permanent","other"]')
      WHERE user_id='${uid}' AND collection='player_profiles'`);
  const beforeVoid=await status();
  const timedCheckout=await call('create_purchase_order',{...scoped,platform:'android',product_id:'remove_ads_30d'});
  sql(`
       SELECT void_store_purchase('${perm.tokenHash}');`);
  const afterVoid=await status();
  assert.deepEqual(JSON.parse(sql(`SELECT value->'owned_iap_products' FROM storage WHERE user_id='${uid}' AND collection='player_profiles'`)),['other']);
  assert.ok(beforeVoid.permanent && !afterVoid.permanent && afterVoid.active);
  assert.ok(Math.abs(afterVoid.remaining_seconds-18*86400)<=10);
  const checkout=await call('create_purchase_order',{...scoped,platform:'android',product_id});
  const afterSpend=JSON.parse(sql(`SELECT json_build_object(
    'profile',(SELECT value->'resources' FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s001:g1:main'),
    'lotRemaining',(SELECT sum(remaining_qty) FROM gem_lots WHERE user_id='${uid}'),
    'spendLines',(SELECT count(*) FROM gem_ledger WHERE user_id='${uid}' AND entry_type='spend'),
    'integrity',c271_reconcile_integrity_report())`));
  assert.equal(afterSpend.profile.gems,240);
  assert.equal(afterSpend.profile.gold,24800);
  assert.equal(wallet,'240|0');
  assert.equal(afterSpend.spendLines,3);
  assert.equal(afterSpend.integrity.clean,true,JSON.stringify(afterSpend));
  assert.equal(checkout.status,'success',JSON.stringify(checkout));
  assert.ok(checkout.data.purchase_order_id && checkout.data.purchase_order_id!=='perm-refund');
  const problems=[];
  if(rows.at(-1).lots.some(([kind,,orderId])=>kind==='paid'&&!orderId))problems.push('UNBOUND_PAID_LOT');
  if(wallet.split('|').map(Number).reduce((a,b)=>a+b,0)!==afterSpend.profile.gems)problems.push('WALLET_PROFILE_DRIFT');
  if(afterSpend.lotRemaining!==afterSpend.profile.gems)problems.push('LOTS_PROFILE_DRIFT');
  if(checkout.data?.already_fulfilled)problems.push('VOIDED_ORDER_BLOCKS_REPURCHASE');
  if(problems.length)process.exitCode=1;
  console.log(JSON.stringify({beforeVoid,afterVoid,blockedTimed:timedCheckout.message,problems,rows,spends,wallet,afterSpend,checkout:{status:checkout.status,already_fulfilled:checkout.data?.already_fulfilled}}));
};
