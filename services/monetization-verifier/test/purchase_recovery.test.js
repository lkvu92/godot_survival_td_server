import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyDirectPurchase,recoveryKey,sealToken,openToken,normalizePurchase,validatePushIdentity,enqueueNotification,recoverJob,trackPendingPurchase,inspectJob,expireCheckouts} from '../src/purchase_recovery.js';
const key=Buffer.alloc(32,9),token='synthetic-purchase-token',pkg='fixture.game';
const purchased={purchaseStateContext:{purchaseState:'PURCHASED'},productLineItem:[{productId:'sku',productOfferDetails:{quantity:1}}],orderId:'GPA.fixture',obfuscatedExternalAccountId:'buyer',obfuscatedExternalProfileId:'order'};
test('AES-GCM survives restart; tampering, swapped identity and missing key fail closed',()=>{
 const job=sealToken(token,key);assert.equal(openToken(JSON.parse(JSON.stringify(job)),key),token);
 assert(!JSON.stringify(job).includes(token));assert.throws(()=>openToken({...job,token_hash:'a'.repeat(64)},key));
 assert.throws(()=>openToken(job,Buffer.alloc(32,2)));assert.throws(()=>recoveryKey(''));assert.equal(recoveryKey(key.toString('base64')).length,32);
});
test('Pub/Sub requires exact verified email; notification package and refund type are checked',async()=>{
 assert.throws(()=>validatePushIdentity({email:'other',email_verified:true},'push@fixture'));
 assert.throws(()=>validatePushIdentity({email:'push@fixture',email_verified:false},'push@fixture'));
 validatePushIdentity({email:'push@fixture',email_verified:true},'push@fixture');
 const calls=[],bridge=async data=>{calls.push(data);return {success:true};};
 await assert.rejects(enqueueNotification({notification:{packageName:'other'},packageName:pkg,key,bridge}));
 await enqueueNotification({notification:{packageName:pkg,oneTimeProductNotification:{notificationType:1,purchaseToken:token,sku:'sku'}},packageName:pkg,key,bridge});
 assert.equal(calls[0].action,'enqueue');assert.equal(openToken(calls[0],key),token);
 await enqueueNotification({notification:{packageName:pkg,voidedPurchaseNotification:{productType:2,refundType:2,purchaseToken:token}},packageName:pkg,key,bridge});
 assert.equal(calls[1].review,true);assert.equal(calls[1].revoked,false);
});
test('Google pending/canceled are distinct; ambiguous and multi-quantity purchases require review',()=>{
 assert.equal(normalizePurchase({purchaseStateContext:{purchaseState:'PENDING'}},pkg).state,'PENDING');
 assert.equal(normalizePurchase({purchaseStateContext:{purchaseState:'CANCELLED'}},pkg).state,'CANCELED');
 assert.throws(()=>normalizePurchase({...purchased,productLineItem:[{productId:'sku',productOfferDetails:{quantity:2}}]},pkg));
 assert.throws(()=>normalizePurchase({...purchased,obfuscatedExternalProfileId:''},pkg));
});
for(const fulfillment of ['consumable','non_consumable'])test(`durable delivery precedes ${fulfillment} finalization; lost final response retries without another grant`,async()=>{
 const events=[],job={...sealToken(token,key),package_name:pkg,lease_id:'lease'},effects=new Set();let consumed=false,acked=false,lose=true;
 const publisher={purchases:{productsv2:{getproductpurchasev2:async()=>({data:purchased})},products:{get:async()=>({data:{purchaseState:0,consumptionState:consumed?1:0,acknowledgementState:acked?1:0}}),consume:async()=>{events.push('consume');consumed=true;},acknowledge:async()=>{events.push('ack');acked=true;}}}};
 const bridge=async data=>{events.push(data.action);if(data.action==='apply'){effects.add(job.token_hash);return {delivered:true,fulfillment_type:fulfillment};}if(data.action==='finalized'&&lose){lose=false;throw Error('lost response');}return {success:true};};
 await recoverJob({job,key,packageName:pkg,publisher,bridge});await recoverJob({job,key,packageName:pkg,publisher,bridge});
 assert.equal(effects.size,1);assert.equal(events.filter(e=>e===(fulfillment==='consumable'?'consume':'ack')).length,1);
 assert(events.indexOf('apply')<events.indexOf(fulfillment==='consumable'?'consume':'ack'));assert.equal(events.at(-1),'finalized');
});
test('pending never finalizes, and provider errors do not invent success or erase jobs',async()=>{
 const job={...sealToken(token,key),package_name:pkg,lease_id:'lease'},events=[];
 const bridge=async d=>{events.push(d);return {success:true,delivered:false};};
 await recoverJob({job,key,packageName:pkg,publisher:{purchases:{productsv2:{getproductpurchasev2:async()=>({data:{purchaseStateContext:{purchaseState:'PENDING'}}})}}},bridge});
 assert.deepEqual(events.map(e=>e.action),['apply']);assert.equal(events[0].verified.state,'PENDING');events.length=0;
 await recoverJob({job,key,packageName:pkg,publisher:{purchases:{productsv2:{getproductpurchasev2:async()=>{throw Error('private URL/token');}}}},bridge});
 assert.equal(events[0].action,'retry');assert.equal(events[0].reason,'PROVIDER_RETRY');assert(!JSON.stringify(events).includes('private'));
});

test('prepared evidence gates provider calls and is not proof of settlement',async()=>{
  const original_order={id:'order',user_id:'buyer',product_id:'sku',platform:'android',target_server_id:'s001',
    target_generation:1,fulfillment_type:'consumable',reward_snapshot:[{quantity:1}]};
  for(const prepare of ['throw',false,undefined,true]){
    const events=[];
    const job={...sealToken(token,key),package_name:pkg,lease_id:'lease'};
    const publisher={purchases:{productsv2:{getproductpurchasev2:async()=>({data:purchased})},products:{
      get:async()=>{events.push('recheck');return {data:{purchaseState:1}};},
      consume:async()=>events.push('consume'),acknowledge:async()=>events.push('ack')
    }}};
    let evidence;
    await recoverJob({job,key,packageName:pkg,publisher,
      prepareDelivery:async record=>{
        evidence=record;
        events.push('prepare');
        if(prepare==='throw')throw Error('write failed');
        return prepare;
      },
      bridge:async body=>{
        events.push(body.verified?.state||body.action);
        return {delivered:true,fulfillment_type:'consumable',original_order};
      }});
    assert.deepEqual(evidence,{token_hash:job.token_hash,verified:normalizePurchase(purchased,pkg),original_order});
    assert.deepEqual(events,prepare===true?['PURCHASED','prepare','recheck','CANCELED']:['PURCHASED','prepare','retry']);
  }
});
test('missing or mismatched original order cannot reach storage or provider finalization',async()=>{
  const job={...sealToken(token,key),package_name:pkg,lease_id:'lease'};
  const valid={id:'order',user_id:'buyer',product_id:'sku',platform:'android',target_server_id:'s001',
    target_generation:1,fulfillment_type:'consumable',reward_snapshot:[{quantity:1}]};
  for(const original_order of [undefined,{...valid,user_id:'other'},{...valid,id:'other'},
      {...valid,target_generation:0},{...valid,reward_snapshot:[]},{...valid,product_id:'other'}]){
    const events=[];
    await recoverJob({job,key,packageName:pkg,
      publisher:{purchases:{productsv2:{getproductpurchasev2:async()=>({data:purchased})},
        products:{get:async()=>events.push('provider')}}},
      prepareDelivery:async()=>events.push('store'),
      bridge:async body=>{
        events.push([body.action,body.include_order]);
        return {delivered:true,fulfillment_type:'consumable',original_order};
      }});
    assert.deepEqual(events,[['apply',true],['retry',undefined]]);
  }
});

test('PENDING purchase preserves authoritative bindings and trackPendingPurchase verifies owner before enqueueing',async()=>{
  const pendingPayload={
    purchaseStateContext:{purchaseState:'PENDING'},
    productLineItem:[{productId:'remove_ads_30d'}],
    obfuscatedExternalAccountId:'buyer-1',
    obfuscatedExternalProfileId:'order-pending-1',
  };
  const normalized=normalizePurchase(pendingPayload,pkg);
  for (const state of ['PENDING','CANCELLED']) {
    assert.deepEqual(normalizePurchase({...pendingPayload,testPurchaseContext:{},purchaseStateContext:{purchaseState:state}},pkg),
      {...normalized,state:state==='PENDING'?'PENDING':'CANCELED',test_purchase:true});
  }
  assert.deepEqual(normalized,{state:'PENDING',test_purchase:false,package_name:pkg,product_id:'remove_ads_30d',order_id:'order-pending-1',user_id:'buyer-1'});

  const bridgeCalls=[];
  const publisher={purchases:{productsv2:{getproductpurchasev2:async()=>({data:pendingPayload})}}};
  const bridge=async body=>{bridgeCalls.push(body);return {success:true,queued:true,job_status:'retry',payment_state:'PENDING'};};

  // Ownership mismatch must fail closed and never enqueue.
  const wrongOwner=await trackPendingPurchase({body:{user_id:'other-user',package_name:pkg,purchase_token:token,product_id:'remove_ads_30d'},key,packageName:pkg,publisher,bridge});
  assert.equal(wrongOwner.verified,false);
  assert.equal(wrongOwner.reason,'OWNERSHIP_MISMATCH');
  assert.equal(bridgeCalls.length,0);

  // Order mismatch must fail closed and never enqueue.
  const wrongOrder=await trackPendingPurchase({body:{user_id:'buyer-1',package_name:pkg,purchase_token:token,purchase_order_id:'other-order'},key,packageName:pkg,publisher,bridge});
  assert.equal(wrongOrder.verified,false);
  assert.equal(wrongOrder.reason,'ORDER_MISMATCH');
  assert.equal(bridgeCalls.length,0);

  // Valid PENDING receipt seals token and enqueues with initial_payment_state='PENDING' and bound purchase_order_id.
  const tracked=await trackPendingPurchase({body:{user_id:'buyer-1',package_name:pkg,purchase_token:token,purchase_order_id:'order-pending-1'},key,packageName:pkg,publisher,bridge});
  assert.equal(tracked.verified,true);
  assert.equal(tracked.state,'PENDING');
  assert.equal(tracked.purchase_order_id,'order-pending-1');
  assert.equal(bridgeCalls.length,1);
  assert.equal(bridgeCalls[0].action,'enqueue');
  assert.equal(bridgeCalls[0].initial_payment_state,'PENDING');
  assert.equal(bridgeCalls[0].purchase_order_id,'order-pending-1');
  assert.equal(openToken(bridgeCalls[0],key),token);

  // CANCELLED receipt must not enqueue a delivery job.
  bridgeCalls.length=0;
  const canceledPub={purchases:{productsv2:{getproductpurchasev2:async()=>({data:{...pendingPayload,purchaseStateContext:{purchaseState:'CANCELLED'}}})}}};
  const canceled=await trackPendingPurchase({body:{user_id:'buyer-1',package_name:pkg,purchase_token:token},key,packageName:pkg,publisher:canceledPub,bridge});
  assert.equal(canceled.verified,true);
  assert.equal(canceled.state,'CANCELED');
  assert.equal(bridgeCalls.length,0);
});

test('inspectJob returns redacted Google state without leaking plaintext token and expireCheckouts delegates to bridge',async()=>{
  const sealed=sealToken(token,key);
  const publisher={purchases:{
    productsv2:{getproductpurchasev2:async()=>({data:{...purchased,testPurchaseContext:{},productLineItem:[{productId:'sku',productOfferDetails:{quantity:1,refundableQuantity:1}}]}})},
    products:{get:async()=>({data:{purchaseState:0,acknowledgementState:1,consumptionState:0}})},
  }};
  const info=await inspectJob({job:{...sealed,package_name:pkg,product_id:'sku'},key,packageName:pkg,publisher});
  assert.equal(info.ok,true);
  assert.equal(info.state,'PURCHASED');
  assert.equal(info.order_id,'order');
  assert.equal(info.user_id,'buyer');
  assert.equal(info.acknowledgement_state,1);
  assert.equal(info.consumption_state,0);
  assert.equal(info.test_purchase,true);
  assert(!JSON.stringify(info).includes(token),'inspectJob must never leak raw token');

  let sweepReq=null;
  const res=await expireCheckouts({limit:50,bridge:async b=>{sweepReq=b;return {success:true,expired_count:2};}});
  assert.deepEqual(sweepReq,{action:'expire_checkouts',limit:50});
  assert.equal(res.expired_count,2);
});

test('direct verification waits for a durable, grantable receipt and bounds Google calls', async () => {
 const body={user_id:'buyer',purchase_order_id:'order',product_id:'sku',purchase_token:token};
 const data={...purchased,purchaseState:0,quantity:1};
 const publisher={purchases:{products:{get:async (request,options)=>{
   assert.equal(request.token,token);
   assert.deepEqual(options,{timeout:10000,retry:false});
   return {data};
 }}}};
 const verify=bridge=>verifyDirectPurchase({body,expectedPackage:pkg,publisher,key,bridge});
 const valid=await verify(async job=>{
   assert.equal(openToken(job,key),token);
   assert.equal(job.expected_order_id,'order');
   return {queued:true};
 });
 assert.equal(valid.verified,true);
 assert.equal(valid.quantity,1);
 delete data.quantity;
 assert.equal((await verify(async()=>({queued:true}))).quantity,1);
 data.quantity=2;
 assert.equal((await verify(async()=>assert.fail('multi-unit grant'))).verified,false);
 data.quantity=1;
 for(const hold of [{review:true},{blocked:true}])assert.equal((await verify(async()=>hold)).verified,false);
 await assert.rejects(verify(async()=>({})),/RECEIPT_NOT_DURABLE/);
 await assert.rejects(verify(async()=>{throw Error('timeout')}),/timeout/);
 data.obfuscatedExternalProfileId='other';
 assert.equal((await verify(async()=>assert.fail('must not enqueue wrong order'))).verified,false);
});
