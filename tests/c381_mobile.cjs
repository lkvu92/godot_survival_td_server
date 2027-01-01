const assert = require('node:assert/strict');
module.exports = async ({sql, makeUser, seedChar, base, suffix, createOrderAndGrant, insertWalletAndLot, setActivePolicy, defaultEnforce}) => {
  const {uid, call} = await makeUser('mobile');
  const scope = {server_id:'s001', generation:1, platform:'ios'};
  const product_id = 'remove_ads_permanent';
  seedChar(uid);
  seedChar(uid,'s002');
  sql(`UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system}', (snapshot->'system') ||
      '{"ios_min_app_version":"3.0.0","ios_latest_app_version":"4.0.0","store_urls":{"ios":"https://apps.apple.com/app/id123","android":"https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd"}}'::jsonb)`);
  for (const [platform, app_version, expected] of [
    ['android','2.0.0','ok'], ['ios','2.0.0','force_update'], ['ios','3.0.0','soft_update'],
    ['ios','4.0.0','ok'], ['ios','bad','force_update'], ['android','0.0.0','force_update']
  ]) {
    const res = await call('get_config_bootstrap',{...scope,platform,app_version});
    assert.equal(res.status,expected, JSON.stringify(res).slice(0,320));
    assert.ok(res.store_url.startsWith(platform === 'ios' ? 'https://apps.apple.com/' : 'https://play.google.com/'));
  }
  console.log('PASS platform policy and URLs');
  sql("UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,payment_enabled}','true'); UPDATE game_store_products SET active=true, unique_purchase=true WHERE product_id='remove_ads_permanent'");
  const ad = await call("prepare_rewarded_ad", {...scope,placement_id:"stamina_dialog_ad",request_id:"c381-reward"});
  assert.ok(ad.data?.ad_session_id,JSON.stringify(ad));
  const confirm = () => call("confirm_rewarded_ad",{...scope,ad_session_id:ad.data.ad_session_id});
  const granted = await confirm();
  assert.equal(granted.data?.granted,true,JSON.stringify(granted));
  const stamina = () => sql("SELECT value->>'stamina' FROM storage WHERE user_id='"+uid+"' AND collection='player_profiles' AND key='s001:g1:main'");
  const afterAd = Number(stamina());
  assert.ok(afterAd > 0);
  await confirm();
  assert.equal(Number(stamina()),afterAd);
  console.log("PASS server-confirmed ad and duplicate callback");
  const order = await call('create_purchase_order', {...scope,product_id});
  assert.ok(order.data?.purchase_order_id, JSON.stringify(order));
  const purchase_order_id = order.data.purchase_order_id;
  const claim = (overrides = {}) => call('iap_claim', {...scope,purchase_order_id,receipt:'c381:purchased',...overrides});
  for (const args of [{platform:'android'}, {receipt:'unverified'}, {generation:2}]) {
    assert.notEqual((await claim(args)).status, 'success');
  }
  const other = {...scope,server_id:'s002'};
  assert.notEqual((await claim(other)).status, 'success');
  const paid = await claim();
  assert.equal(paid.status, 'success', JSON.stringify(paid));
  assert.equal((await claim()).status, 'success');
  const count = () => sql("SELECT count(*) FROM monetization_purchases WHERE user_id='"+uid+"' AND status <> 'voided'");
  assert.equal(count(),'1');
  const repeat = await call('create_purchase_order', {...scope,platform:'android',product_id});
  assert.ok(repeat.status !== 'success' || repeat.data?.already_fulfilled, JSON.stringify(repeat));
  const active = async target => (await call('get_monetization_status',target)).data.no_ads.active;
  assert.equal(await active({...scope,platform:'android'}),true);
  assert.equal(await active(other),false);
  const order2 = await call('create_purchase_order',{...other,product_id});
  assert.ok(order2.data?.purchase_order_id, JSON.stringify(order2));
  assert.equal((await claim({...other,purchase_order_id:order2.data.purchase_order_id})).status,'success');
  assert.equal(await active(other),true);
  const token = sql("SELECT purchase_token_hash FROM monetization_purchases WHERE target_server_id='s001' AND user_id='"+uid+"'");
  assert.equal(token, 'mock:c381:ios:' + purchase_order_id);
  for (const receipt of ['c381:refunded','c381:revoked']) {
    const result = await claim({receipt});
    assert.equal(result.status,'success',JSON.stringify(result));
  }
  assert.equal(count(),'1');
  assert.equal(await active(scope),false);
  assert.equal(await active(other),true);
  for (const product_id of ['weekly_card','monthly_card']) {
    const blocked = await call('create_purchase_order',{...scope,product_id});
    assert.match(blocked.message,/CARD_ENTITLEMENT_UNSUPPORTED/);
  }
  assert.notEqual((await claim()).status,'success');
  for (const product of ['growth_fund','privilege_card','gem_pack_50','first_topup_pack']) {
    const buyer = await makeUser("pack-"+product);
    seedChar(buyer.uid);
    const checkout = await buyer.call('create_purchase_order',{...scope,product_id:product});
    assert.ok(checkout.data?.purchase_order_id,product+' '+JSON.stringify(checkout));
    const request = {...scope,purchase_order_id:checkout.data.purchase_order_id,receipt:'c381:purchased'};
    const once = await buyer.call('iap_claim',request);
    assert.equal(once.status,'success',product+' '+JSON.stringify(once).slice(0,250));
    assert.equal((await buyer.call('iap_claim',request)).status,'success');
    assert.equal(sql("SELECT count(*) FROM monetization_purchases WHERE user_id='"+buyer.uid+"'"),'1');
    console.log('PASS pack',product);
  }
  // Commercial accounting is tested only inside the ephemeral database.
  // A real mock/sandbox order must never manufacture commercial debt.
  const policyVer = await setActivePolicy(defaultEnforce);
  for (const spent of [0,400,1000]) {
    const {uid: buyer} = await makeUser("debt"+spent);
    seedChar(buyer,'s001',1,1000-spent);
    const orderId = "mobile-debt-"+spent;
    const fixture = createOrderAndGrant({uid:buyer,orderId,gems:1000,gpa:"apple-"+spent});
    sql("UPDATE monetization_purchase_orders SET platform='ios' WHERE id='"+orderId+"'; UPDATE monetization_purchases SET platform='ios' WHERE purchase_order_id='"+orderId+"'");
    insertWalletAndLot({uid:buyer,paid:1000-spent,grantId:"lot-"+spent,orderId,tokenHash:fixture.tokenHash,
      gross:1000,remaining:1000-spent,spent,policyVer});
    const params = JSON.stringify({event_key:'apple-test-'+spent,source:'app_store',purchase_order_id:orderId,revoked_qty:1});
    for (let i=0; i<2; i++) {
      const result = sql("SELECT c271_apply_order_revocation('"+params+"'::jsonb)::text");
      assert.equal(sql("SELECT paid_gems||':'||refund_debt_gems FROM wallet_state WHERE asset_id='gems' AND user_id='"+buyer+"'"),"0:"+spent,result);
    }
  }
  console.log('PASS C271 iOS unspent / partially spent / exhausted balances and replay');
  if (process.env.C381_GODOT) {
    const path = require('node:path');
    if (process.argv.includes("--preview")) {
      const platform = process.argv.includes("--android") ? "android" : "ios";
      console.log("C381 disposable preview. F9 for local controls. Close the game to clean up.");
      require("node:child_process").execFileSync(process.env.C381_GODOT,
        ["--path",path.resolve(__dirname,"../../client"),"res://scenes/ui/Login.tscn",
         "--","--mock-native","--platform="+platform,"--app-version=4.0.0"],
        {stdio:"inherit",env:{...process.env,C381_PORT:new URL(base).port}});
      return;
    }
    for (const platform of ['ios','android']) {
      const tag = 'runtime-' + platform;
      const runtime = await makeUser(tag);
      seedChar(runtime.uid);
      const log = require('node:child_process').execFileSync(process.env.C381_GODOT,
        ['--headless','--path',path.resolve(__dirname,'../../client'),'res://tests/mobile/Online.tscn',
         '--','--mock-native','--platform='+platform,'--app-version=4.0.0'],
        {timeout:90000,encoding:'utf8',env:{...process.env,C381_PORT:new URL(base).port,
          C381_SUBJECT:'c381:c271mx-'+tag+'-'+suffix,C381_VERSION:sql('SELECT max(config_version) FROM remote_config_releases')}});
      assert.doesNotMatch(log,/SCRIPT ERROR|ERROR: /);
      assert.ok(log.includes('C381 ONLINE PASS ' +platform),log.slice(-800));
      assert.equal(sql("SELECT count(*) FROM monetization_purchases WHERE user_id='"+runtime.uid+"' AND status='voided'"),'1');
      assert.equal(sql("SELECT count(*) FROM monetization_purchases WHERE user_id='"+runtime.uid+"' AND product_id='gem_pack_50' AND status <> 'voided'"),'2');
      console.log('PASS Godot online checkout, pending, unfinished recovery, duplicate and refund',platform);
    }
  }
  console.log('PASS C381 isolated iOS order, validation, delivery, replay, Android ownership and refund');
};
