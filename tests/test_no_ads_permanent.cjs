const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({Date, Math, JSON});
const source = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/monetization_rpc.js'), 'utf8');
vm.runInContext(source, context);
const get = name => vm.runInContext(name, context);
context.isRemoteFlagEnabled = () => true;
context.readVipProgress = () => ({});
context.vipEnsureMilestoneMails = () => [];
context.buildDailyRewardStatus = () => ({});
context.parseJsonb = value => value || {};

const permanent = get('buildMonetizationResponse')({
  sqlQuery(sql) {
    if (sql.includes('AS no_ads_permanent')) return [{server_time: 1000, no_ads_expires_at: 0, no_ads_permanent: true, revision: 1}];
    throw Error('Unexpected entitlement query');
  }
}, 'account-1', 'production');
assert.equal(permanent.no_ads.active, true);
assert.equal(permanent.no_ads.permanent, true);
assert.equal(permanent.no_ads.remaining_seconds, 0);

for (const productId of ['remove_ads_1d', 'remove_ads_30d']) {
  const result = JSON.parse(get('createPurchaseOrder')({userId: 'account-1', env: {}}, {}, {
    sqlQuery(sql) {
      if (sql.includes('FROM game_store_products')) return [{product_id: productId, active: true}];
      if (sql.includes("product_id='remove_ads_permanent'")) return [{owned: 1}];
      throw Error('Checkout advanced after permanent ownership');
    }
  }, JSON.stringify({product_id: productId, platform: 'android'})));
  assert.equal(result.code, 409);
}
let permanentLookup = false;
const bundle = JSON.parse(get('createPurchaseOrder')({userId: 'account-1', env: {}}, {}, {
  sqlQuery(sql) {
    if (sql.includes('FROM game_store_products')) return [{product_id: 'first_topup_bundle', active: true, fulfillment_type: 'consumable'}];
    if (sql.includes("product_id='remove_ads_permanent'")) permanentLookup = true;
    return [];
  },
  storageRead() { return []; }
}, JSON.stringify({product_id: 'first_topup_bundle', platform: 'android'})));
assert.equal(permanentLookup, false, 'Bundle checkout is not subject to the direct No Ads guard');
assert.equal(bundle.message, 'Product has no fulfillment lines');
console.log('PASS permanent No Ads status and direct timed purchase guards');
