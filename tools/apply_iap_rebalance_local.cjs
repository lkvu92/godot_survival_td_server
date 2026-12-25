#!/usr/bin/env node
/**
 * Targeted, backup-first PostgreSQL migration for IAP rebalance, VIP curve v4,
 * growth_fund (30d mailbox), privilege_card (30d boost), and system.bonus_pct.
 *
 * Strictly touches ONLY:
 *   - game_store_products
 *   - game_store_product_rewards
 *   - game_content_configs (id = 'vip')
 *   - remote_config_settings (module = 'system', key = 'bonus_pct', INSERT DO NOTHING)
 *
 * Usage:
 *   node server/tools/apply_iap_rebalance_local.cjs --dry-run
 *   node server/tools/apply_iap_rebalance_local.cjs
 *   node server/tools/apply_iap_rebalance_local.cjs --container <pg_container>
 */

"use strict";

const assert = require("assert");
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const SERVER_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(SERVER_DIR, "data");
const BACKUP_DIR = path.join(SERVER_DIR, "backups");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const containerIdx = args.indexOf("--container");
const CONTAINER = containerIdx >= 0 && args[containerIdx + 1] ? args[containerIdx + 1] : "ttl-data-dev-postgres-1";

function runSql(sql) {
  return cp.execFileSync(
    "docker",
    ["exec", "-i", CONTAINER, "sh", "-c", 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    { input: sql, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
}

function queryJson(sql) {
  const out = runSql(`SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${sql}) t;`).trim();
  return out ? JSON.parse(out) : [];
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (typeof val === "number") return String(val);
  return "'" + String(val).replace(/'/g, "''") + "'";
}

function sqlJsonb(obj) {
  return `${sqlLiteral(JSON.stringify(obj))}::jsonb`;
}

function readJson(filename) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), "utf8"));
}

function buildStoreRows() {
  const packsJson = readJson("packs.json");
  const rows = [];
  for (const [tabId, products] of Object.entries(packsJson.packs_by_tab || {})) {
    for (const product of products) {
      rows.push({ ...product, tab_id: tabId });
    }
  }
  const first = readJson("first_topup.json");
  rows.push({
    ...first,
    id: "first_topup_pack",
    name: first.title || "First Top-up",
    desc: first.subtitle || "",
    tab_id: "first_topup",
    icon_type: "pack",
    icon_key: "first_purchase_pack",
    price: first.display_price || "",
    presentation_rewards: first.rewards || [],
    rewards: first.grant_lines || [],
  });
  return rows;
}

function getUntouchedCounts() {
  const tables = ["game_heroes", "game_items", "game_stages", "game_stage_levels"];
  const counts = {};
  for (const t of tables) {
    const r = queryJson(`SELECT count(*)::int AS c FROM ${t}`);
    counts[t] = r[0] ? r[0].c : -1;
  }
  return counts;
}

function main() {
  const rows = buildStoreRows();
  const vipPayload = readJson("vip_config.json");
  const firstTopupJson = readJson("first_topup.json");

  assert.strictEqual(rows.length, 17, `Expected 17 store products, got ${rows.length}`);
  assert.strictEqual(vipPayload.version, 4, "Expected vip_config.json version 4");

  const beforeCounts = getUntouchedCounts();
  const backup = {
    created_at: new Date().toISOString(),
    container: CONTAINER,
    untouched_counts: beforeCounts,
    game_store_products: queryJson("SELECT * FROM game_store_products ORDER BY product_id"),
    game_store_product_rewards: queryJson("SELECT * FROM game_store_product_rewards ORDER BY product_id, line_no"),
    game_content_configs_vip: queryJson("SELECT * FROM game_content_configs WHERE id = 'vip'"),
    remote_config_bonus_pct: queryJson("SELECT * FROM remote_config_settings WHERE module = 'system' AND key = 'bonus_pct'"),
  };

  console.log(`Target container: ${CONTAINER}`);
  console.log(`Prepared ${rows.length} store products, VIP v${vipPayload.version} (${vipPayload.levels.length} levels), system.bonus_pct default=0`);
  console.log(`Current DB snapshot: ${backup.game_store_products.length} products, ${backup.game_store_product_rewards.length} reward lines, bonus_pct rows=${backup.remote_config_bonus_pct.length}`);
  console.log(`Gameplay table counts (before): ${JSON.stringify(beforeCounts)}`);

  const stmts = ["BEGIN;"];

  for (const row of rows) {
    const rewards = Array.isArray(row.rewards) ? row.rewards : [];
    assert(row.product_id && row.id && rewards.length > 0, `Invalid store product: ${row.product_id}`);
    stmts.push(`
INSERT INTO game_store_products (
  product_id, pack_id, tab_id, display_name, description, badge,
  icon_type, icon_key, fallback_price, google_product_type,
  fulfillment_type, active, unique_purchase, purchase_limit,
  purchase_limit_period, ui
) VALUES (
  ${sqlLiteral(row.product_id)},
  ${sqlLiteral(row.id)},
  ${sqlLiteral(row.tab_id || "")},
  ${sqlLiteral(row.name || row.title || row.id)},
  ${sqlLiteral(row.desc || row.subtitle || "")},
  ${sqlLiteral(row.badge || "")},
  ${sqlLiteral(row.icon_type || "pack")},
  ${sqlLiteral(row.icon_key || "")},
  ${sqlLiteral(row.price || row.display_price || "")},
  'inapp',
  ${sqlLiteral(row.fulfillment_type || "consumable")},
  ${sqlLiteral(row.active === true)},
  ${sqlLiteral(row.unique_purchase === true)},
  ${sqlLiteral(Number(row.purchase_limit ?? 0))},
  ${sqlLiteral(row.purchase_limit_period || "")},
  ${sqlJsonb(row)}
)
ON CONFLICT (product_id) DO UPDATE SET
  pack_id = EXCLUDED.pack_id,
  tab_id = EXCLUDED.tab_id,
  display_name = EXCLUDED.display_name,
  description = EXCLUDED.description,
  badge = EXCLUDED.badge,
  icon_type = EXCLUDED.icon_type,
  icon_key = EXCLUDED.icon_key,
  fallback_price = EXCLUDED.fallback_price,
  google_product_type = EXCLUDED.google_product_type,
  fulfillment_type = EXCLUDED.fulfillment_type,
  active = EXCLUDED.active,
  unique_purchase = EXCLUDED.unique_purchase,
  purchase_limit = EXCLUDED.purchase_limit,
  purchase_limit_period = EXCLUDED.purchase_limit_period,
  ui = EXCLUDED.ui,
  updated_at = NOW();`);

    stmts.push(`DELETE FROM game_store_product_rewards WHERE product_id = ${sqlLiteral(row.product_id)};`);
    rewards.forEach((reward, idx) => {
      stmts.push(`
INSERT INTO game_store_product_rewards (product_id, line_no, reward_type, reward_id, quantity, metadata)
VALUES (
  ${sqlLiteral(row.product_id)},
  ${sqlLiteral(idx + 1)},
  ${sqlLiteral(reward.reward_type)},
  ${sqlLiteral(reward.reward_id)},
  ${sqlLiteral(Number(reward.quantity))},
  ${sqlJsonb(reward.metadata || {})}
);`);
    });
  }

  stmts.push(`
INSERT INTO game_content_configs (id, payload, active, updated_at)
VALUES ('vip', ${sqlJsonb(vipPayload)}, TRUE, NOW())
ON CONFLICT (id) DO UPDATE SET
  payload = EXCLUDED.payload,
  active = EXCLUDED.active,
  updated_at = NOW();`);

  stmts.push(`
INSERT INTO remote_config_settings (module, key, value_type, value, description, is_active, updated_at, updated_by)
VALUES (
  'system',
  'bonus_pct',
  'int',
  '0',
  ${sqlLiteral("Phần trăm thưởng thêm Gem và Vàng cho các gói nạp IAP (0 = tắt, số nguyên 0–500%; làm tròn nguyên không chữ số thập phân; áp dụng cả dòng thưởng lần đầu; không nhân vật phẩm, thẻ hay VIP EXP)")},
  TRUE,
  NOW(),
  'migration:iap_rebalance'
)
ON CONFLICT (module, key) DO NOTHING;`);

  stmts.push("COMMIT;");

  if (dryRun) {
    console.log(`\n[DRY-RUN] Generated ${stmts.length} SQL statements. No DB changes or backup file written.`);
    return;
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(BACKUP_DIR, `iap-rebalance-${stamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2) + "\n", "utf8");
  console.log(`Saved backup: ${backupPath}`);

  runSql(stmts.join("\n"));
  console.log("Transaction committed.");

  // Verify readback
  const afterProducts = queryJson("SELECT product_id, tab_id, fallback_price, active, unique_purchase, fulfillment_type, purchase_limit, purchase_limit_period FROM game_store_products ORDER BY tab_id, product_id");
  const prodMap = Object.fromEntries(afterProducts.map((p) => [p.product_id, p]));
  assert.strictEqual(afterProducts.length, 17, `Readback product count mismatch: ${afterProducts.length}`);

  assert.strictEqual(prodMap.first_topup_pack.fallback_price, "$4.99");
  assert.strictEqual(prodMap.remove_ads_3d.active, false);
  assert.strictEqual(prodMap.remove_ads_30d.fallback_price, "$9.99");
  assert.strictEqual(prodMap.weekly_card.active, false);
  assert.strictEqual(prodMap.monthly_card.active, false);
  assert.strictEqual(prodMap.growth_fund.active, true);
  assert.strictEqual(prodMap.growth_fund.fallback_price, "$9.99");
  assert.strictEqual(prodMap.growth_fund.fulfillment_type, "consumable");
  assert.strictEqual(prodMap.growth_fund.unique_purchase, true);
  assert.strictEqual(prodMap.privilege_card.active, true);
  assert.strictEqual(prodMap.privilege_card.fulfillment_type, "consumable");
  assert.strictEqual(prodMap.privilege_card.purchase_limit, 1);
  assert.strictEqual(prodMap.privilege_card.purchase_limit_period, "month");
  assert.strictEqual(prodMap.gem_pack_50.fallback_price, "$49.99");
  assert.strictEqual(prodMap.gem_pack_100.fallback_price, "$99.99");

  const rewardRows = queryJson("SELECT product_id, line_no, reward_type, reward_id, quantity, metadata FROM game_store_product_rewards ORDER BY product_id, line_no");
  const byProd = {};
  for (const r of rewardRows) (byProd[r.product_id] = byProd[r.product_id] || []).push(r);
  assert.deepStrictEqual(byProd.gem_sack.map((r) => Number(r.quantity)), [2000, 200]);
  assert.deepStrictEqual(byProd.gem_chest.map((r) => Number(r.quantity)), [9000, 1000]);
  assert.deepStrictEqual(byProd.gem_pack_50.map((r) => Number(r.quantity)), [25000, 2500]);
  assert.deepStrictEqual(byProd.gem_pack_100.map((r) => Number(r.quantity)), [55000, 5500]);
  assert.strictEqual(byProd.daily_deal.every((r) => Number((r.metadata || {}).daily_pack_days) === 7), true);
  assert.strictEqual(byProd.flash_sale.every((r) => Number((r.metadata || {}).daily_pack_days) === 7), true);
  assert.strictEqual(Number(byProd.growth_fund[0].quantity), 500);
  assert.strictEqual(Number((byProd.growth_fund[0].metadata || {}).daily_pack_days), 30);
  assert.strictEqual(byProd.privilege_card[0].reward_id, "privilege_card_seconds");
  assert.strictEqual(Number(byProd.privilege_card[0].quantity), 2592000);

  const vipAfter = queryJson("SELECT payload FROM game_content_configs WHERE id = 'vip'")[0].payload;
  assert.strictEqual(vipAfter.version, 4);
  assert.strictEqual(vipAfter.levels[0].min_exp, 200);
  assert.strictEqual(vipAfter.levels[11].min_exp, 260000);
  assert.strictEqual(Object.keys(vipAfter.product_exp).length, 17);
  assert.strictEqual(vipAfter.product_exp.first_topup_pack, 500);
  assert.strictEqual(vipAfter.product_exp.gem_pack_50, 5000);
  assert.strictEqual(vipAfter.product_exp.gem_pack_100, 10000);

  const bonusSetting = queryJson("SELECT value_type, value, is_active FROM remote_config_settings WHERE module = 'system' AND key = 'bonus_pct'");
  assert.strictEqual(bonusSetting.length, 1);

  const afterCounts = getUntouchedCounts();
  assert.deepStrictEqual(afterCounts, beforeCounts, "Unrelated gameplay tables must remain untouched");

  // Also ensure first_topup_pack presentation price matches first_topup.json
  const ftUi = queryJson("SELECT ui->>'display_price' AS dp, (ui->>'price_usd')::numeric AS pu FROM game_store_products WHERE product_id = 'first_topup_pack'")[0];
  assert.strictEqual(ftUi.dp, firstTopupJson.display_price);
  assert.strictEqual(Number(ftUi.pu), firstTopupJson.price_usd);

  console.log("\n[VERIFY PASS] All 17 store products, rewards, VIP v4, and system.bonus_pct verified via readback.");
  console.log(`Gameplay table counts (after, unchanged): ${JSON.stringify(afterCounts)}`);
  console.log(`system.bonus_pct = ${bonusSetting[0].value} (${bonusSetting[0].value_type}, active=${bonusSetting[0].is_active})`);
  console.log("\nStore catalog readback:");
  for (const p of afterProducts) {
    console.log(`  - ${p.product_id.padEnd(22)} ${String(p.tab_id).padEnd(13)} ${String(p.fallback_price).padEnd(7)} active=${p.active} unique=${p.unique_purchase} ${p.fulfillment_type}`);
  }
}

main();
