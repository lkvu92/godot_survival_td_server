const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SERVER_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(SERVER_DIR, "data");
const BUNDLE_PATH = path.join(SERVER_DIR, "nakama", "data", "build", "index.js");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
}

function flattenPacks(packsJson) {
  const map = {};
  for (const tab of Object.values(packsJson.packs_by_tab || {})) {
    for (const p of tab) map[p.product_id || p.id] = p;
  }
  return map;
}

// ---------------------------------------------------------------------------
// 1. JSON Config Integrity Tests
// ---------------------------------------------------------------------------
const firstTopup = readJson("first_topup.json");
const packsJson = readJson("packs.json");
const vipJson = readJson("vip_config.json");
const packs = flattenPacks(packsJson);

assert.strictEqual(firstTopup.price_usd, 4.99, "first_topup_pack price must be 4.99");
assert.strictEqual(firstTopup.display_price, "$4.99", "first_topup_pack display_price must be $4.99");
assert.strictEqual(firstTopup.gems, 500, "first_topup_pack gems must be 500");
assert.strictEqual(firstTopup.gold, 100000, "first_topup_pack gold must be 100000");
assert.strictEqual(firstTopup.no_ads_days, 3, "first_topup_pack no_ads_days must be 3");

assert.strictEqual(packs.remove_ads_3d.active, false, "remove_ads_3d must be inactive");
assert.strictEqual(packs.remove_ads_7d.price, "$3.99", "remove_ads_7d must stay $3.99");
assert.strictEqual(packs.remove_ads_30d.price, "$9.99", "remove_ads_30d must be $9.99");
assert.strictEqual(packs.remove_ads_permanent.price, "$29.99", "remove_ads_permanent must stay $29.99");

assert.strictEqual(packs.weekly_card.active, false, "weekly_card must remain inactive");
assert.strictEqual(packs.monthly_card.active, false, "monthly_card must remain inactive");

for (const id of ["daily_deal", "flash_sale"]) {
  const p = packs[id];
  assert.strictEqual(p.active, true, `${id} must be active`);
  assert.strictEqual(p.duration_days, 7, `${id} duration_days must be 7`);
  assert.strictEqual(p.pricing_version, 250003, `${id} pricing_version must be 250003`);
  for (const r of p.rewards) {
    assert.strictEqual(r.metadata.daily_pack_days, 7, `${id} reward ${r.reward_id} daily_pack_days must be 7`);
    assert.strictEqual(r.metadata.pricing_version, 250003, `${id} reward ${r.reward_id} pricing_version must be 250003`);
  }
}

function checkGemPack(id, expectedPrice, baseGems, firstBonus) {
  const p = packs[id];
  assert(p, `${id} must exist`);
  assert.strictEqual(p.active, true, `${id} must be active`);
  assert.strictEqual(p.price, expectedPrice, `${id} price must be ${expectedPrice}`);
  const base = p.rewards.find((r) => !r.metadata || r.metadata.condition !== "first_purchase");
  const bonus = p.rewards.find((r) => r.metadata && r.metadata.condition === "first_purchase");
  assert.strictEqual(base.quantity, baseGems, `${id} base gems must be ${baseGems}`);
  assert.strictEqual(bonus.quantity, firstBonus, `${id} first_purchase bonus must be ${firstBonus}`);
}
checkGemPack("gem_sack", "$4.99", 2000, 200);
checkGemPack("gem_chest", "$19.99", 9000, 1000);
checkGemPack("gem_pack_50", "$49.99", 25000, 2500);
checkGemPack("gem_pack_100", "$99.99", 55000, 5500);

assert.strictEqual(packs.gold_vault.price, "$9.99", "gold_vault must stay $9.99");
assert.strictEqual(packs.growth_fund.active, true, "growth_fund must be active");
assert.strictEqual(packs.growth_fund.price, "$9.99", "growth_fund must be $9.99");
assert.strictEqual(packs.growth_fund.unique_purchase, true, "growth_fund must be unique_purchase per server");
assert.strictEqual(packs.growth_fund.fulfillment_type, "consumable", "growth_fund must be consumable on Play");
assert.strictEqual(packs.growth_fund.duration_days, 30, "growth_fund must be 30 days");
assert.strictEqual(packs.growth_fund.rewards[0].quantity * packs.growth_fund.duration_days, 15000, "growth_fund must total 15,000 gems");

assert.strictEqual(packs.privilege_card.active, true, "privilege_card must be active");
assert.strictEqual(packs.privilege_card.price, "$9.99", "privilege_card must be $9.99");
assert.strictEqual(packs.privilege_card.fulfillment_type, "consumable", "privilege_card must be consumable on Play");
assert.strictEqual(packs.privilege_card.unique_purchase, false, "privilege_card must allow monthly renewal");
assert.strictEqual(packs.privilege_card.purchase_limit, 1, "privilege_card must limit 1/month");
assert.strictEqual(packs.privilege_card.purchase_limit_period, "month", "privilege_card period must be month");

assert.strictEqual(vipJson.levels.length, 12, "VIP must have 12 levels");
assert.strictEqual(vipJson.levels[0].min_exp, 200, "VIP 1 must be 200 EXP");
assert(vipJson.levels[11].min_exp >= 200000 && vipJson.levels[11].min_exp <= 300000, "VIP 12 must be in [200k, 300k]");
for (let i = 1; i < vipJson.levels.length; i++) {
  assert(vipJson.levels[i].min_exp > vipJson.levels[i - 1].min_exp, `VIP ${i + 1} must exceed VIP ${i}`);
}
const expectedVipExp = {
  remove_ads_1d: 100, remove_ads_3d: 200, remove_ads_7d: 400, remove_ads_30d: 1000, remove_ads_permanent: 3000,
  first_topup_pack: 500, daily_deal: 100, flash_sale: 300,
  gem_sack: 500, gem_chest: 2000, gem_pack_50: 5000, gem_pack_100: 10000,
  gold_vault: 1000, growth_fund: 1000, privilege_card: 1000,
  weekly_card: 200, monthly_card: 500,
};
for (const [sku, exp] of Object.entries(expectedVipExp)) {
  assert.strictEqual(vipJson.product_exp[sku], exp, `VIP EXP mismatch for ${sku}`);
}
console.log("[PASS] 1. JSON config integrity (17 SKUs, prices, active flags, VIP 1..12)");

// ---------------------------------------------------------------------------
// 2. Load compiled Nakama module bundle & test runtime logic directly
// ---------------------------------------------------------------------------
const bundleCode = fs.readFileSync(BUNDLE_PATH, "utf8");
const sandbox = {
  console,
  Math,
  Date,
  JSON,
  Object,
  Array,
  String,
  Number,
  Boolean,
  Error,
  RegExp,
  Set,
  Map,
  Promise,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
  encodeURIComponent,
  decodeURIComponent,
  InitModule: null,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
// Execute bundle without calling InitModule; exposes all top-level helpers in sandbox.
vm.runInContext(bundleCode, sandbox, { filename: BUNDLE_PATH });

const DAY = 86400000;
const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);

// 2a. dailyPackState: 7-day new cycle AND 30-day legacy cycle
const testProfile = {
  daily_packs: {
    daily_deal: {
      grant_id: "g_7d",
      started_at_ms: t0,
      expires_at_ms: t0 + 7 * DAY,
      duration_days: 7,
      last_claim_day: -1,
      rewards: [{ reward_type: "currency", reward_id: "gems", quantity: 50 }],
    },
    flash_sale: {
      // Legacy 30-day order (no explicit duration_days field)
      grant_id: "g_legacy_30d",
      started_at_ms: t0,
      expires_at_ms: t0 + 30 * DAY,
      last_claim_day: 0,
      rewards: [{ reward_type: "currency", reward_id: "gems", quantity: 100 }],
    },
  },
};
const sDay1 = sandbox.dailyPackState(testProfile, t0 + 1000);
assert.strictEqual(sDay1.daily_deal.active, true);
assert.strictEqual(sDay1.daily_deal.duration_days, 7);
assert.strictEqual(sDay1.daily_deal.day, 1);
assert.strictEqual(sDay1.daily_deal.days_remaining, 7);
assert.strictEqual(sDay1.daily_deal.claimable, true);
assert.strictEqual(sDay1.flash_sale.active, true, "Legacy 30-day flash_sale must remain active");
assert.strictEqual(sDay1.flash_sale.duration_days, 30);
assert.strictEqual(sDay1.flash_sale.days_remaining, 30);
assert.strictEqual(sDay1.flash_sale.claimable, false);

const sDay7 = sandbox.dailyPackState(testProfile, t0 + 6 * DAY + 1000);
assert.strictEqual(sDay7.daily_deal.day, 7);
assert.strictEqual(sDay7.daily_deal.days_remaining, 1);
assert.strictEqual(sDay7.flash_sale.active, true);
assert.strictEqual(sDay7.flash_sale.days_remaining, 24);

const sDay8 = sandbox.dailyPackState(testProfile, t0 + 7 * DAY + 1000);
assert.strictEqual(sDay8.daily_deal.active, false, "7-day daily_deal must expire after day 7");
assert.strictEqual(sDay8.flash_sale.active, true, "Legacy 30-day flash_sale must still be active on day 8");
console.log("[PASS] 2. dailyPackState: 7-day new cycle + legacy 30-day compatibility");

// 2b. growth_fund: 30-day mailbox dispatch (idempotent, capped at 30 mails = 15,000 gems)
const storage = new Map();
const mailPushes = [];
const sk = (c, k, u) => `${c}|${k}|${u}`;
let uuidCounter = 0;
const mockNk = {
  uuidv4: () => `uuid-${++uuidCounter}`,
  md5Hash: (s) => `md5_${s}`,
  sha256Hash: (s) => `sha_${s}`,
  storageRead: (reqs) => {
    const out = [];
    for (const r of reqs) {
      const hit = storage.get(sk(r.collection, r.key, r.userId));
      if (hit) out.push({ ...hit });
    }
    return out;
  },
  storageWrite: (writes) => {
    for (const w of writes) {
      storage.set(sk(w.collection, w.key, w.userId), {
        collection: w.collection,
        key: w.key,
        userId: w.userId,
        value: JSON.parse(JSON.stringify(w.value)),
        version: `v${storage.size + 1}`,
      });
    }
    return [];
  },
  notificationSend: (u, subject, content, code) => mailPushes.push({ u, subject, content, code }),
  sqlQuery: (q, args) => {
    if (String(q).includes("sha256(convert_to(")) {
      return [{ hash: crypto.createHash("sha256").update(String(args[0] || "")).digest("hex") }];
    }
    return [];
  },
  sqlExec: () => {},
};
const origDateNow = Date.now;
try {
  Date.now = () => t0;
  const uid = "user_gf_1";
  storage.set(sk("player_profiles", "main", uid), {
    collection: "player_profiles", key: "main", userId: uid,
    value: { resources: { gems: 0, gold: 0 } }, version: "v1",
  });
  sandbox.applyPurchaseStorageRewards(mockNk, uid, "grant_gf_1", "growth_fund", "consumable", packs.growth_fund.rewards);

  const pAfterBuy = storage.get(sk("player_profiles", "main", uid)).value;
  assert.strictEqual(pAfterBuy.daily_packs.growth_fund.duration_days, 30);
  assert.strictEqual(pAfterBuy.daily_packs.growth_fund.last_claim_day, 0);

  const gfMailsDay1 = [...storage.values()].filter((x) => x.collection === "player_mail");
  assert.strictEqual(gfMailsDay1.length, 1, "Day 1 mail must be sent immediately on purchase");
  assert.strictEqual(gfMailsDay1[0].value.attachments[0].amount, 500);

  // Re-calling dispatch on same day must be idempotent (0 new mails)
  const sentDup = sandbox.dispatchGrowthFundDueMails(mockNk, uid, pAfterBuy, "v2", t0 + 10000);
  assert.strictEqual(sentDup, 0, "Duplicate dispatch same day must send 0 mails");

  // Jump to day 5 (dayIdx = 4): should deliver days 2, 3, 4, 5 (4 mails)
  const sent4 = sandbox.dispatchGrowthFundDueMails(mockNk, uid, pAfterBuy, "v2", t0 + 4 * DAY + 5000);
  assert.strictEqual(sent4, 4, "Should deliver 4 catch-up mails for days 2..5");

  // Jump to day 40 (past expiration): should cap at 30 total mails (days 6..30 = 25 mails)
  const sent25 = sandbox.dispatchGrowthFundDueMails(mockNk, uid, pAfterBuy, "v3", t0 + 40 * DAY);
  assert.strictEqual(sent25, 25, "Should cap growth_fund at 30 mails total");
  const allGfMails = [...storage.values()].filter((x) => x.collection === "player_mail");
  assert.strictEqual(allGfMails.length, 30, "Total growth_fund mails must equal 30");
  const totalGems = allGfMails.reduce((acc, m) => acc + m.value.attachments[0].amount, 0);
  assert.strictEqual(totalGems, 15000, "Total growth_fund gems must equal 15,000");
  assert.strictEqual(sandbox.dispatchGrowthFundDueMails(mockNk, uid, pAfterBuy, "v4", t0 + 60 * DAY), 0);
  const bonusUid = "growth_fund_bonus";
  storage.set(sk("player_profiles", "main", bonusUid), {
    collection: "player_profiles", key: "main", userId: bonusUid, value: {}, version: "v1",
  });
  const bonus = sandbox.applyPackCurrencyBonus(packs.growth_fund.rewards, 10);
  for (let attempt=0; attempt<2; attempt++) {
    sandbox.applyPurchaseStorageRewards(mockNk, bonusUid, "grant_bonus", "growth_fund", "consumable", bonus, true);
  }
  const saved = storage.get(sk("player_profiles", "main", bonusUid));
  assert.deepStrictEqual(saved.value.owned_iap_products, ["growth_fund"]);
  assert.deepStrictEqual(saved.value.first_purchased_iap_products, ["growth_fund"]);
  assert.deepStrictEqual(saved.value._iap_reward_ids, ["grant_bonus"]);
  sandbox.dispatchGrowthFundDueMails(mockNk, bonusUid, saved.value, saved.version, saved.value.daily_packs.growth_fund.started_at_ms + 86400000);
  const mails = [...storage.values()].filter(x=>x.userId===bonusUid && x.collection==="player_mail");
  assert.strictEqual(mails.length,2);
  for (const mail of mails) {
    assert.strictEqual(mail.value.attachments[0].amount,550);
    assert(mail.value.body.includes("550"));
  }
  console.log("[PASS] 3. growth_fund: Day 1 instant mail, catch-up, idempotent, capped at 30 mails = 15,000 Gems");

  // 2c. privilege_card: activation, stacking with exp_boost_card, expiry, boost input schema
  const uidPriv = "user_priv_1";
  storage.set(sk("player_profiles", "main", uidPriv), {
    collection: "player_profiles", key: "main", userId: uidPriv,
    value: {
      resources: { gems: 0, gold: 0 },
      gameplay_boosts: { exp: { multiplier: 1.25, expires_at_ms: t0 + 2 * DAY } },
    },
    version: "v1",
  });
  sandbox.applyPurchaseStorageRewards(mockNk, uidPriv, "grant_priv_1", "privilege_card", "consumable", packs.privilege_card.rewards);
  const pPriv = storage.get(sk("player_profiles", "main", uidPriv)).value;
  assert.strictEqual(pPriv.gameplay_boosts.privilege_card.expires_at_ms, t0 + 30 * DAY);
  assert.strictEqual(pPriv.iap_entitlements.privilege_card_expires_at, Math.floor((t0 + 30 * DAY) / 1000));

  // Stacks additively with exp_boost_card (1.25 + 0.10 = 1.35) and gives +20% gold (1.20)
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "exp", t0 + 1000), 1.35);
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "gold", t0 + 1000), 1.2);
  // After exp card expires (day 3), privilege card still gives 1.10 EXP and 1.20 Gold
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "exp", t0 + 3 * DAY), 1.1);
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "gold", t0 + 3 * DAY), 1.2);
  // After privilege card expires (day 31), both revert to 1.0
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "exp", t0 + 31 * DAY), 1);
  assert.strictEqual(sandbox.progressionGameplayBoostMultiplier(pPriv, "gold", t0 + 31 * DAY), 1);

  // economyCampaignBoostInputs: accepts privilege_card AND stays compatible with legacy snapshots
  const legacyIn = sandbox.economyCampaignBoostInputs({ exp: { multiplier: 1.1, expires_at_ms: t0 + DAY } });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(legacyIn, "privilege_card"), false);
  const privIn = sandbox.economyCampaignBoostInputs(pPriv.gameplay_boosts);
  assert.strictEqual(privIn.privilege_card.gold_bonus, 0.2);
  assert.strictEqual(privIn.privilege_card.exp_bonus, 0.1);
  console.log("[PASS] 4. privilege_card: 30d activation, additive stacking with EXP card, expiry, boost schema");
} finally {
  Date.now = origDateNow;
}

// 2d. Verify createPurchaseOrder guards (growth_fund unique/server, privilege_card active block, first_purchase per server)
const moduleSrc = fs.readFileSync(path.join(SERVER_DIR, "nakama", "data", "modules", "monetization_rpc.ts"), "utf8");
assert(moduleSrc.includes("target_server_id=$3 AND target_generation=$4"), "previousQuery must scope by user + server + generation");
assert(moduleSrc.includes('line.metadata.condition !== "first_purchase" || fulfilled.length === 0'), "first_purchase must depend on scoped fulfilled count");
assert(moduleSrc.includes("productId === PRIVILEGE_CARD_ID"), "createPurchaseOrder must block active privilege_card renewal");
assert(moduleSrc.includes("daily_pack_days || 0) === catalogDurationDays"), "createPurchaseOrder must validate dynamic duration_days");
console.log("[PASS] 5. Server purchase-order scoping & renewal guards verified");

// 2e. system.bonus_pct currency bonus math & validation
const unchanged = sandbox.applyPackCurrencyBonus(packs.gem_sack.rewards, 0);
assert.strictEqual(unchanged[0].quantity, 2000);
assert.strictEqual(unchanged[1].quantity, 200);

const gemSack20 = sandbox.applyPackCurrencyBonus(packs.gem_sack.rewards, 20);
assert.strictEqual(gemSack20[0].quantity, 2400);
assert.strictEqual(gemSack20[0].metadata.base_quantity, 2000);
assert.strictEqual(gemSack20[0].metadata.bonus_pct, 20);
assert.strictEqual(gemSack20[1].quantity, 240, "first_purchase bonus line must also receive bonus_pct");

const gemChest20 = sandbox.applyPackCurrencyBonus(packs.gem_chest.rewards, 20);
assert.strictEqual(gemChest20[0].quantity, 10800);
assert.strictEqual(gemChest20[1].quantity, 1200);

const goldVault20 = sandbox.applyPackCurrencyBonus(packs.gold_vault.rewards, 20);
assert.strictEqual(goldVault20[0].quantity, 3000000);

const daily20 = sandbox.applyPackCurrencyBonus(packs.daily_deal.rewards, 20);
const byId = Object.fromEntries(daily20.map((r) => [r.reward_id, r.quantity]));
assert.strictEqual(byId.gems, 60, "daily_deal gems should get +20%");
assert.strictEqual(byId.gold, 30000, "daily_deal gold should get +20%");
assert.strictEqual(byId.campaign_sweep_ticket, 5, "items must NOT get bonus_pct");
assert.strictEqual(byId.stamina, 15, "stamina must NOT get bonus_pct");

const priv20 = sandbox.applyPackCurrencyBonus(packs.privilege_card.rewards, 20);
assert.strictEqual(priv20[0].quantity, 2592000, "entitlement must NOT get bonus_pct");

// Rounding check (no decimals)
const round15 = sandbox.applyPackCurrencyBonus(
  [{ reward_type: "currency", reward_id: "gems", quantity: 33, metadata: {} }],
  15
);
assert.strictEqual(round15[0].quantity, 38, "round(33 * 1.15) = 38");
const roundHalf = sandbox.applyPackCurrencyBonus(
  [{ reward_type: "currency", reward_id: "gems", quantity: 50, metadata: {} }],
  15
);
assert.strictEqual(roundHalf[0].quantity, 58, "round(50 * 1.15 = 57.5) = 58");

const cfgSrc = fs.readFileSync(path.join(SERVER_DIR, "nakama", "data", "modules", "config_rpc.ts"), "utf8");
assert(cfgSrc.includes("Invalid system.bonus_pct"), "config_rpc must validate system.bonus_pct range");

// Ensure already-purchased daily packs / growth_fund keep their frozen pre-bonus amounts
const prePromoProfile = {
  daily_packs: {
    daily_deal: {
      grant_id: "g_pre_promo",
      started_at_ms: t0,
      expires_at_ms: t0 + 7 * DAY,
      duration_days: 7,
      last_claim_day: -1,
      rewards: [{ reward_type: "currency", reward_id: "gems", quantity: 50 }],
    },
    growth_fund: {
      grant_id: "gf_pre_promo",
      started_at_ms: t0,
      expires_at_ms: t0 + 30 * DAY,
      duration_days: 30,
      last_claim_day: 0,
      rewards: [{ reward_type: "currency", reward_id: "gems", quantity: 500 }],
    },
  },
};
const preState = sandbox.dailyPackState(prePromoProfile, t0 + DAY + 1000);
assert.strictEqual(preState.daily_deal.rewards[0].quantity, 50, "Active pre-promo daily_deal must keep 50 gems/day");
assert.strictEqual(preState.growth_fund.rewards[0].quantity, 500, "Active pre-promo growth_fund must keep 500 gems/day");
const newGfRewards = sandbox.applyPackCurrencyBonus(packs.growth_fund.rewards, 20);
assert.strictEqual(newGfRewards[0].quantity, 600, "New growth_fund bought during 20% bonus freezes 600 gems/day");
console.log("[PASS] 6. system.bonus_pct: rounding, base + first_purchase bonus, non-currency untouched, pre-promo active packs excluded");

// 2f. first_purchased_iap_products recorded on consumable purchase & exposed via collectPurchasedProductIds
const uidFirst = "user_first_1";
storage.set(sk("player_profiles", "main", uidFirst), {
  collection: "player_profiles", key: "main", userId: uidFirst,
  value: { resources: { gems: 0, gold: 0 } }, version: "v1",
});
sandbox.applyPurchaseStorageRewards(mockNk, uidFirst, "grant_gem_chest_1", "gem_chest", "consumable", packs.gem_chest.rewards);
const pFirst = storage.get(sk("player_profiles", "main", uidFirst)).value;
assert(Array.isArray(pFirst.first_purchased_iap_products) && pFirst.first_purchased_iap_products.includes("gem_chest"), "gem_chest must be recorded in first_purchased_iap_products");
const collected = sandbox.collectPurchasedProductIds(mockNk, uidFirst, pFirst);
assert(collected.includes("gem_chest"), "collectPurchasedProductIds must return purchased consumable gem_chest");
console.log("[PASS] 7. first_purchased_iap_products tracking & collectPurchasedProductIds verified");

console.log("\nALL IAP REBALANCE TESTS PASSED.");
