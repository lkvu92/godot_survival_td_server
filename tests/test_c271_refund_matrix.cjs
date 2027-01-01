// C271 refund matrix. Optional isolated diagnostics: --audit-currency or --audit-no-ads.
// Runs against isolated ephemeral PostgreSQL 16 + Nakama 3.24.2 + verifier modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

const mobile = process.argv.includes('--mobile');
const root = path.resolve(__dirname, '..');
const suffix = Date.now() + '-' + process.pid;
const network = `c271mx-${suffix}`;
const pg = `c271mx-pg-${suffix}`;
const app = `c271mx-nk-${suffix}`;
const created = { network: false, pg: false, app: false };

const docker = (args, options = {}) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (text) =>
  docker(['exec', '-i', pg, 'psql', '-X', '-q', '-A', '-t', '-U', 'postgres', '-d', 'nakama', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: text });
const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex');

let base = '';
const ADMIN_ID = '00000000-0000-0000-0000-000000000143';
const HTTP_KEY = 'c271mx-http-key';
const VERIFIER_SECRET = 'c271mx-verifier-secret';

const results = [];
async function runCase(id, group, fn) {
  try {
    await fn();
    results.push({ id, group, pass: true });
  } catch (err) {
    const msg = String(err?.message || err);
    results.push({ id, group, pass: false, error: msg });
    console.error(`FAIL [${id}] (${group}): ${msg}`);
  }
}

async function restartNakama(signal = 'SIGTERM') {
  if (signal === 'SIGKILL') {
    docker(['kill', '--signal', 'KILL', app]);
    docker(['start', app]);
  } else {
    docker(['restart', app]);
  }
  const newPort = docker(['inspect', '-f', '{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}', app]);
  base = `http://127.0.0.1:${newPort}`;
  let ok = false;
  for (let i = 0; i < 60; i++) {
    try { await http('/healthcheck'); ok = true; break; } catch { await sleep(300); }
  }
  assert(ok, `Nakama ready after ${signal}`);
}

async function http(route, body, authorization) {
  const res = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${route}: ${text}`);
  return text ? JSON.parse(text) : {};
}

const refundBridge = (body) =>
  http(`/v2/rpc/google_play_refund_sync?http_key=${HTTP_KEY}&unwrap=true`, { verifier_secret: VERIFIER_SECRET, ...body });

const deliveryBridge = (body) =>
  http(`/v2/rpc/google_play_delivery?http_key=${HTTP_KEY}&unwrap=true`, { verifier_secret: VERIFIER_SECRET, ...body });

const financialBridge = (body) =>
  http(`/v2/rpc/google_play_financial_sync?http_key=${HTTP_KEY}&unwrap=true`, { verifier_secret: VERIFIER_SECRET, ...body });

async function makeUser(tag) {
  const auth = await http(
    '/v2/account/authenticate/custom?create=true',
    { id: (mobile ? "c381:" : "") + `c271mx-${tag}-${suffix}` },
    'Basic ' + Buffer.from('defaultkey:').toString('base64')
  );
  const claims = JSON.parse(Buffer.from(auth.token.split('.')[1], 'base64url').toString());
  const uid = claims.uid;
  const call = async (rpc, body) => {
    const r = await http('/v2/rpc/' + rpc, JSON.stringify({ app_version: '999.0.0', config_version: 1, ...body }), 'Bearer ' + auth.token);
    return JSON.parse(r.payload);
  };
  return { uid, token: auth.token, call };
}

function seedChar(uid, serverId = 's001', gen = 1, gems = 0) {
  sql(`
    INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${uid}','${serverId}',${gen},'ready') ON CONFLICT DO NOTHING;
    INSERT INTO storage(collection,key,user_id,value,version,read,write)
      VALUES('player_profiles','${serverId}:g${gen}:main','${uid}','{"resources":{"gems":${gems},"gold":0}}','v1',0,0)
      ON CONFLICT (collection,key,user_id) DO UPDATE SET value='{"resources":{"gems":${gems},"gold":0}}'::jsonb;
    INSERT INTO storage(collection,key,user_id,value,version,read,write)
      VALUES('player_inventory','${serverId}:g${gen}:items','${uid}','{"items":[]}','v1',0,0),
            ('player_heroes','${serverId}:g${gen}:states','${uid}','{"heroes":[]}','v1',0,0)
      ON CONFLICT DO NOTHING;
  `);
}

function createOrderAndGrant({ orderId, uid, serverId = 's001', gen = 1, productId = 'gem_test_pack', gems = 1000, isTest = false, status = 'fulfilled', gpa = '', tokenHash = '', qty = 1, dailyPackDays = 0, vipEnv = 'production' }) {
  const th = tokenHash || sha256(`tok-${orderId}`);
  const gpaVal = gpa || `GPA.${String(Math.floor(Math.random() * 9000 + 1000))}-${String(Math.floor(Math.random() * 9000 + 1000))}-${String(Math.floor(Math.random() * 9000 + 1000))}-${String(Math.floor(Math.random() * 90000 + 10000))}`;
  const rewards = dailyPackDays > 0
    ? [{ reward_type: 'currency', reward_id: 'gems', quantity: gems, metadata: { daily_pack_days: dailyPackDays } }]
    : [{ reward_type: 'currency', reward_id: 'gems', quantity: gems }];
  const verifiedQtySql = qty === null || qty === undefined ? 'NULL' : String(Number(qty));
  sql(`
    INSERT INTO game_store_products(product_id,pack_id,display_name,active) VALUES('${productId}','${productId}','${productId}',TRUE) ON CONFLICT DO NOTHING;
    INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,transaction_id,purchase_token_hash,target_server_id,target_generation,is_test_purchase,accounting_class,fulfilled_at,verified_quantity)
    VALUES('${orderId}','${uid}','${productId}','${status}','${status === 'fulfilled' ? 'CLOSED' : 'OPEN'}','${JSON.stringify(rewards)}'::jsonb,'consumable',100,'${vipEnv}','android','${productId}','${gpaVal}','${th}','${serverId}',${gen},${isTest},'${isTest ? 'sandbox_test' : 'commercial'}',${status === 'fulfilled' ? 'NOW()' : 'NULL'},${verifiedQtySql});
  `);
  if (status === 'fulfilled') {
    sql(`
      INSERT INTO monetization_purchases(request_id,user_id,platform,product_id,purchase_token_hash,order_id,status,granted_seconds,purchased_at,verified_at,purchase_order_id,target_server_id,target_generation)
      VALUES('${orderId}','${uid}','android','${productId}','${th}','${gpaVal}','verified',0,NOW(),NOW(),'${orderId}','${serverId}',${gen})
      ON CONFLICT DO NOTHING;
    `);
  }
  return { orderId, tokenHash: th, gpa: gpaVal, qty };
}

function insertWalletAndLot({ uid, serverId = 's001', gen = 1, paid = 0, free = 0, debt = 0, floor = 'none', tier = 'none', grantId, lotKind = 'paid', orderId = '', tokenHash = '', gross = 0, remaining = 0, spent = 0, offsetUsed = 0, isTest = false, entitledAtMs = Date.now(), policyVer = 1, skipLedger = false, skipAutoCase = false }) {
  sql(`
    INSERT INTO public.wallet_state(user_id,target_server_id,target_generation,asset_id,paid_gems,free_gems,refund_debt_gems,risk_tier,risk_floor,policy_version,debt_opened_at_ms)
    VALUES('${uid}','${serverId}',${gen},'gems',${paid},${free},${debt},'${tier}','${floor}',${policyVer},${debt > 0 ? entitledAtMs : 'NULL'})
    ON CONFLICT (user_id,target_server_id,target_generation,asset_id) DO UPDATE
      SET paid_gems=EXCLUDED.paid_gems, free_gems=EXCLUDED.free_gems, refund_debt_gems=EXCLUDED.refund_debt_gems, risk_tier=EXCLUDED.risk_tier, risk_floor=EXCLUDED.risk_floor, policy_version=EXCLUDED.policy_version;
  `);
  if (!skipLedger) {
    const opId = `opening_fixture:${uid}:${serverId}:g${gen}`;
    sql(`
      DELETE FROM public.gem_ledger WHERE operation_id='${opId}';
      INSERT INTO public.gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,asset_id,entry_type,delta_paid,delta_free,delta_debt,gross_amount,offset_amount,net_wallet_amount,paid_after,free_after,debt_after,mode,policy_version,actor)
      VALUES('${opId}',1,'${uid}','${serverId}',${gen},'gems','opening_fixture',${paid},${free},${debt},${paid + free},0,${paid + free},${paid},${free},${debt},'observe',${policyVer},'fixture');
    `);
  }
  if (debt > 0 && !orderId && !skipAutoCase) {
    const synthOrder = `syn-${grantId || uid}-${serverId}-g${gen}`;
    const synthCase = `RFC-SYN-${String(sha256(synthOrder)).slice(0, 10).toUpperCase()}`;
    sql(`
      INSERT INTO game_store_products(product_id,pack_id,display_name,active) VALUES('gem_test_pack','gem_test_pack','gem_test_pack',TRUE) ON CONFLICT DO NOTHING;
      INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,transaction_id,purchase_token_hash,target_server_id,target_generation,verified_quantity)
      VALUES('${synthOrder}','${uid}','gem_test_pack','fulfilled','CLOSED','[]'::jsonb,'consumable',0,'production','android','gem_test_pack','GPA.9999-${Math.floor(Math.random()*8999+1000)}-${Math.floor(Math.random()*8999+1000)}-${Math.floor(Math.random()*89999+10000)}','${sha256(synthOrder)}','${serverId}',${gen},1)
      ON CONFLICT DO NOTHING;
      INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,product_id,debt_created_gems,unpaid_debt_gems,status,mode_applied,policy_version)
      VALUES('${synthCase}','${uid}','${uid}','${serverId}',${gen},'${synthOrder}','gem_test_pack',${debt},${debt},'observed','observe',${policyVer})
      ON CONFLICT (purchase_order_id, line_key) DO NOTHING;
    `);
  }
  if (grantId) {
    const lotId = sql(`
      INSERT INTO public.gem_lots(user_id,original_user_id,target_server_id,target_generation,asset_id,grant_id,lot_kind,source,purchase_order_id,token_hash,period_index,gross_qty,offset_used_qty,remaining_qty,spent_qty,revoked_qty,entitled_at_ms,is_test_purchase)
      VALUES('${uid}','${uid}','${serverId}',${gen},'gems','${grantId}','${lotKind}','${lotKind === 'paid' ? 'purchase' : 'quest'}','${orderId}','${tokenHash}',0,${gross},${offsetUsed},${remaining},${spent},0,${entitledAtMs},${isTest})
      RETURNING lot_id;
    `);
    return Number(lotId);
  }
  return 0;
}

function getWallet(uid, serverId = 's001', gen = 1) {
  const row = sql(`SELECT row_to_json(w)::text FROM public.wallet_state w WHERE user_id='${uid}' AND target_server_id='${serverId}' AND target_generation=${gen} AND asset_id='gems';`);
  return row ? JSON.parse(row) : null;
}

function getCaseByOrder(orderId) {
  const row = sql(`SELECT row_to_json(c)::text FROM public.refund_cases c WHERE purchase_order_id='${orderId}' AND line_key='main';`);
  return row ? JSON.parse(row) : null;
}

async function setActivePolicy(policyObj, version) {
  const maxVer = Number(sql(`SELECT COALESCE(MAX(version), 0) FROM public.refund_policy_versions;`)) || 0;
  const targetVer = version && version > maxVer ? version : maxVer + 1;
  sql(`
    INSERT INTO public.refund_policy_versions(version,status,policy,effective_at,created_by,approved_by,published_by,reason)
    VALUES(${targetVer},'published','${JSON.stringify({ ...policyObj, version: targetVer })}'::jsonb,NOW(),'test','test','test','matrix fixture')
    ON CONFLICT (version) DO UPDATE SET status='published', policy=EXCLUDED.policy, effective_at=NOW();
  `);
  return targetVer;
}

// Keep the runner alive until fetch completes and the isolated Docker fixtures are removed.
const matrixKeepAlive = setInterval(() => {}, 30000);
(async () => {
  const verifierMod = await import('../services/monetization-verifier/src/refund_reconciliation.js');
  const recoveryMod = await import('../services/monetization-verifier/src/purchase_recovery.js');
  const cliMod = await import('../services/monetization-verifier/src/refund_review_cli.js');
  const encKey = Buffer.alloc(32, 19);
  const pkg = 'vn.lkvu92.survivaltd';

  try {
    console.log('C271 Matrix: provisioning isolated PostgreSQL 16 + Nakama 3.24.2');
    docker(['network', 'create', network]);
    created.network = true;
    docker(['run', '-d', '--name', pg, '--network', network, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=nakama', 'postgres:16-alpine']);
    created.pg = true;

    let ready = false;
    for (let i = 0; i < 30; i++) {
      try { docker(['exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'nakama']); ready = true; break; } catch { await sleep(500); }
    }
    assert(ready, 'PostgreSQL ready');

    docker(['run', '--rm', '--network', network, '--entrypoint', '/nakama/nakama', 'heroiclabs/nakama:3.24.2', 'migrate', 'up', '--database.address', `postgres@${pg}:5432/nakama`]);
    docker([
      'run', '-d', '--name', app, '--network', network, '-p', '127.0.0.1::7350',
      '--mount', `type=bind,src=${path.join(root, 'nakama/data')},dst=/nakama/data,readonly`,
      '--entrypoint', '/nakama/nakama', 'heroiclabs/nakama:3.24.2',
      '--name', 'c271mx', '--database.address', `postgres@${pg}:5432/nakama`,
      '--socket.max_request_size_bytes', '33554432', ...(mobile || process.argv.includes('--audit-currency') ? ['--socket.write_timeout_ms', '120000'] : []), '--runtime.path', '/nakama/data', '--runtime.js_entrypoint', 'build/index.js',
      '--runtime.env', 'MULTI_SERVER_ENABLED=true',
      '--runtime.env', `CONFIG_ADMIN_USER_ID=${ADMIN_ID}`,
      ...(mobile ? ['--runtime.env', 'APP_ENVIRONMENT=develop', '--runtime.env', 'MONETIZATION_MODE=mock',
        '--runtime.env', 'C381_LOCAL_SIMULATOR=true'] : ['--runtime.env', 'MONETIZATION_MODE=production']),
      '--session.encryption_key', 'c271mx-session-key',
      '--session.refresh_encryption_key', 'c271mx-refresh-key',
      '--session.token_expiry_sec', '3600',
      '--runtime.http_key', HTTP_KEY,
      '--runtime.env', `MONETIZATION_VERIFIER_SECRET=${VERIFIER_SECRET}`,
      '--logger.level', 'WARN',
    ]);
    created.app = true;
    const port = docker(['inspect', '-f', '{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}', app]);
    base = `http://127.0.0.1:${port}`;
    ready = false;
    for (let i = 0; i < 40; i++) {
      try { await http('/healthcheck'); ready = true; break; } catch { await sleep(500); }
    }
    assert(ready, 'Nakama ready');

    // Bootstrap servers & admin user
    sql(`
      INSERT INTO users(id,username,custom_id) VALUES('${ADMIN_ID}','c271admin','c271mx-admin-${suffix}') ON CONFLICT DO NOTHING;
      INSERT INTO game_servers(server_id,display_name,status,allow_new_characters) VALUES('s001','SV1','open',TRUE),('s002','SV2','open',TRUE) ON CONFLICT DO NOTHING;
    `);
    // Install migrations 422 & 425 explicitly on top of runtime-initialized schema
    sql(fs.readFileSync(path.join(root, 'migrations/422_c271_refund_debt_engine.sql'), 'utf8'));
    sql(fs.readFileSync(path.join(root, 'migrations/425_c271_multi_asset_debt.sql'), 'utf8'));
    sql(fs.readFileSync(path.join(root, 'migrations/277_economy.sql'), 'utf8'));
    sql(fs.readFileSync(path.join(root, 'migrations/427_c271_refund_projection.sql'), 'utf8'));

    const adminAuth = await http('/v2/account/authenticate/custom?create=false', { id: `c271mx-admin-${suffix}` }, 'Basic ' + Buffer.from('defaultkey:').toString('base64'));
    const adminCall = async (rpc, body) => {
      const r = await http('/v2/rpc/' + rpc, JSON.stringify({ app_version: '999.0.0', config_version: 1, ...body }), 'Bearer ' + adminAuth.token);
      return JSON.parse(r.payload);
    };

    const defaultEnforce = {
      mode: 'enforce', window_days: 30, repeat_orders: 2, review_orders: 3, large_debt_gems: 10000,
      first_reward_bps: 5000, repeat_reward_bps: 5000, iap_bps: 10000,
      eligible_rewards: ['quest', 'event', 'checkin', 'stage', 'sweep', 'tribulation', 'trial_tower', 'weekly', 'thien_dao_pass'],
      lock_repeat_gem_spend: false, legal_spend_lock_approved: false, block_repeat_gifts: false, checkout_mode: 'ALLOW_ALL', auto_suspend: false,
    };

    if (mobile || process.argv.includes('--audit-currency')) {
      sql(fs.readFileSync(path.join(root,'migrations/378_c366_profession_skill_scaling.sql'),'utf8'));
      execFileSync('python',['-B',path.join(root,'nakama/seed_all.py')],{
        timeout:120000,env:{...process.env,NAKAMA_URL:base,NAKAMA_SEED_URL:'',NAKAMA_HTTP_KEY:HTTP_KEY,NAKAMA_SEED_TIMEOUT:'90'}});
      sql('UPDATE game_servers SET config_version=(SELECT MAX(config_version) FROM remote_config_releases)');
      await setActivePolicy({...defaultEnforce,mode:'observe'});
      if (mobile) return await require('./c381_mobile.cjs')({sql,makeUser,seedChar,base,suffix,createOrderAndGrant,insertWalletAndLot,setActivePolicy,defaultEnforce});
      await require('./c271_currency_audit.cjs')({sql, makeUser, seedChar, createOrderAndGrant, sha256});
      return;
    }
    if (process.argv.includes('--audit-no-ads')) {
      await setActivePolicy(defaultEnforce);
      return await require('./c271_no_ads_audit.cjs')({sql, makeUser, seedChar, createOrderAndGrant});
    }

    // ===================== G01: Mất RTDN (10 distinct scenarios) =====================
    await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, 1);
    const runG01Poll = async (envKey, ord, now, listFn, extra = {}) => {
      let savedCp = 0;
      const bridge = async (req) => {
        if (req.action === 'record_voided_batch') {
          return refundBridge({ ...req, entries: req.entries.map((e) => ({ ...e, token_hash: extra.overrideTokenHash !== undefined ? extra.overrideTokenHash : ord.tokenHash })) });
        }
        const r = await refundBridge({ ...req, environment: envKey });
        if (req.action === 'checkpoint_save' && r.success) savedCp = req.checkpoint_ms;
        return r;
      };
      const publisher = { purchases: { voidedpurchases: { list: listFn } } };
      const out = await verifierMod.pollVoidedPurchases({ packageName: pkg, environment: envKey, key: encKey, publisher, refundBridge: bridge, nowMs: now });
      return { out, savedCp };
    };

    await runCase('RF-G01-01', 'G01_LOST_RTDN', async () => {
      // Single-page observe recovery recovers order with ZERO legacy void mutations
      const u = await makeUser('g01-01'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-01', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g01-lot-01', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      const now = 1798700010000;
      const { out } = await runG01Poll('g01_e01', ord, now, async (p) => {
        assert.equal(p.includeQuantityBasedPartialRefund, true);
        return { data: { voidedPurchases: [{ purchaseToken: 'g01-tok-01-' + 'a'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 600000) }] } };
      });
      assert.equal(out.ok, true);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 1);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
    });

    await runCase('RF-G01-02', 'G01_LOST_RTDN', async () => {
      // 3-page pagination with includeQuantityBasedPartialRefund=true
      const u = await makeUser('g01-02'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-02', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g01-lot-02', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      const now = 1798700020000; let pages = 0;
      const { out } = await runG01Poll('g01_e02', ord, now, async (p) => {
        pages++;
        assert.equal(p.includeQuantityBasedPartialRefund, true);
        if (!p.token) return { data: { voidedPurchases: [], tokenPagination: { nextPageToken: 'pg2' } } };
        if (p.token === 'pg2') return { data: { voidedPurchases: [], tokenPagination: { nextPageToken: 'pg3' } } };
        return { data: { voidedPurchases: [{ purchaseToken: 'g01-tok-02-' + 'b'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 1200000) }] } };
      });
      assert.equal(out.ok, true); assert.equal(pages, 3);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 1);
    });

    await runCase('RF-G01-03', 'G01_LOST_RTDN', async () => {
      // Page-2 timeout aborts poll and MUST NOT advance checkpoint
      const u = await makeUser('g01-03'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-03', uid: u.uid, gems: 1000 });
      const now = 1798700030000; let savedCp = 0;
      const bridge = async (req) => {
        const r = await refundBridge({ ...req, environment: 'g01_e03' });
        if (req.action === 'checkpoint_save' && r.success) savedCp = req.checkpoint_ms;
        return r;
      };
      const publisher = { purchases: { voidedpurchases: { list: async (p) => {
        if (!p.token) return { data: { voidedPurchases: [], tokenPagination: { nextPageToken: 'fail-p2' } } };
        throw new Error('API_PAGE_TIMEOUT');
      } } } };
      await assert.rejects(verifierMod.pollVoidedPurchases({ packageName: pkg, environment: 'g01_e03', key: encKey, publisher, refundBridge: bridge, nowMs: now }));
      assert.equal(savedCp, 0);
    });

    await runCase('RF-G01-04', 'G01_LOST_RTDN', async () => {
      // 24h overlap re-fetch produces single idempotent ledger effect
      const u = await makeUser('g01-04'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-04', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g01-lot-04', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 0, spent: 1000 });
      const now = 1798700040000;
      const listFn = async () => ({ data: { voidedPurchases: [{ purchaseToken: 'g01-tok-04-' + 'c'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 3600000) }] } });
      await runG01Poll('g01_e04', ord, now, listFn);
      await runG01Poll('g01_e04', ord, now + 900000, listFn);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 1000);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.gem_ledger WHERE user_id='${u.uid}' AND entry_type <> 'opening_fixture';`)), 1);
    });

    await runCase('RF-G01-05', 'G01_LOST_RTDN', async () => {
      // >30d stale checkpoint triggers window_gap alert while still recovering within 30d window
      const u = await makeUser('g01-05'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-05', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g01-lot-05', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      const now = 1798700050000;
      await refundBridge({ action: 'checkpoint_save', source: 'google_voided_purchases', package_name: pkg, environment: 'g01_e05', checkpoint_ms: now - 45 * 86400000, window_start_ms: now - 46 * 86400000, pages_fetched: 1, items_recorded: 0 });
      const { out } = await runG01Poll('g01_e05', ord, now, async () => ({ data: { voidedPurchases: [{ purchaseToken: 'g01-tok-05-' + 'd'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 3600000) }] } }));
      assert.equal(out.ok, true); assert.ok(out.window_gap !== null);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 1);
    });

    await runCase('RF-G01-06', 'G01_LOST_RTDN', async () => {
      // Sandbox test purchase recovered via Voided Purchases sets is_test_purchase=true & risk_counted=false
      const u = await makeUser('g01-06'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-06', uid: u.uid, gems: 500, isTest: true, vipEnv: 'sandbox' });
      insertWalletAndLot({ uid: u.uid, grantId: 'g01-lot-06', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 500, remaining: 0, spent: 500, isTest: true });
      const now = 1798700060000;
      await runG01Poll('g01_e06', ord, now, async () => ({ data: { voidedPurchases: [{ purchaseToken: 'g01-tok-06-' + 'e'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 1000) }] } }));
      const c = getCaseByOrder(ord.orderId);
      assert.equal(c.is_test_purchase, true); assert.equal(c.risk_counted, false);
    });

    await runCase('RF-G01-07', 'G01_LOST_RTDN', async () => {
      // Multi-quantity partial voidedQuantity=2/4 recovered via Voided Purchases API (NO pre-inserted refund_cases!)
      const u = await makeUser('g01-07'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-07', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g01-lot-07', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const now = 1798700070000;
      await runG01Poll('g01_e07', ord, now, async () => ({ data: { voidedPurchases: [{ purchaseToken: 'g01-tok-07-' + 'f'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 1000), voidedQuantity: 2 }] } }));
      assert.equal(getCaseByOrder(ord.orderId).original_order_qty, 4);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 2);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 2000);
    });

    await runCase('RF-G01-08', 'G01_LOST_RTDN', async () => {
      // Match strictly by google_order_id via payment_financial_records when token_hash is absent
      const u = await makeUser('g01-08'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g01-ord-08', uid: u.uid, gems: 700 });
      sql(`UPDATE monetization_purchase_orders SET transaction_id='raw-legacy-tok-g0108', purchase_token_hash='${sha256('other-g0108')}' WHERE id='${ord.orderId}';
           INSERT INTO payment_financial_records(purchase_order_id,google_order_id,currency,original_amount) VALUES('${ord.orderId}','${ord.gpa}','VND',25000);`);
      insertWalletAndLot({ uid: u.uid, grantId: 'g01-lot-08', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 700, remaining: 0, spent: 700 });
      const now = 1798700080000;
      await runG01Poll('g01_e08', ord, now, async () => ({ data: { voidedPurchases: [{ purchaseToken: 'unmatched-tok-' + 'g'.repeat(16), orderId: ord.gpa, voidedTimeMillis: String(now - 1000) }] } }), { overrideTokenHash: '' });
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 700);
    });

    await runCase('RF-G01-09', 'G01_LOST_RTDN', async () => {
      // Orphan token in observe mode creates NO store_purchase_voids tombstone; in enforce mode DOES create tombstone
      const orphanTh = sha256('g01-orphan-token-09');
      const rObs = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: orphanTh, google_order_id: 'GPA.1009-0000-0000-00009', refund_type: 1 });
      assert.equal(rObs.result.pre_grant_blocked, false);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${orphanTh}';`)), 0);
      const pv = await setActivePolicy(defaultEnforce);
      const rEnf = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: orphanTh, google_order_id: 'GPA.1009-0000-0000-00009', refund_type: 1 });
      assert.equal(rEnf.result.pre_grant_blocked, true);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${orphanTh}';`)), 1);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G01-10', 'G01_LOST_RTDN', async () => {
      // Quota HTTP 429 classified as retryable with bounded jitter backoff & checkpoint preserved
      const err429 = Object.assign(new Error('RESOURCE_EXHAUSTED'), { code: 429 });
      const cls = verifierMod.classifyProviderError(err429);
      assert.equal(cls.kind, 'quota_429'); assert.equal(cls.retryable, true);
      const backoff = verifierMod.computeBackoffWithJitter(2, 1000, 60000);
      assert.ok(backoff >= 4000 && backoff <= 60000);
      let savedCp = 0;
      const bridge = async (req) => {
        const r = await refundBridge({ ...req, environment: 'g01_e10' });
        if (req.action === 'checkpoint_save' && r.success) savedCp = req.checkpoint_ms;
        return r;
      };
      await assert.rejects(verifierMod.pollVoidedPurchases({
        packageName: pkg, environment: 'g01_e10', key: encKey, refundBridge: bridge, nowMs: 1798700100000,
        publisher: { purchases: { voidedpurchases: { list: async () => { throw err429; } } } },
      }));
      assert.equal(savedCp, 0);
    });

    // ===================== G02: Trùng / sai thứ tự (10 distinct scenarios) =====================
    await runCase('RF-G02-01', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Pre-grant void in observe mode does NOT cancel order or write tombstone
      const u = await makeUser('g02-01'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-01', uid: u.uid, gems: 500, status: 'pending' });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.pre_grant_blocked, false); assert.equal(r.result.observed_pre_grant, true);
      assert.equal(sql(`SELECT status FROM monetization_purchase_orders WHERE id='${ord.orderId}';`), 'pending');
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
    });

    await runCase('RF-G02-02', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Pre-grant void in enforce mode sets tombstone & cancels pending order
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g02-02'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-02', uid: u.uid, gems: 500, status: 'pending' });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.pre_grant_blocked, true);
      assert.equal(sql(`SELECT status FROM monetization_purchase_orders WHERE id='${ord.orderId}';`), 'cancelled');
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 1);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G02-03', 'G02_DUP_OUT_OF_ORDER', async () => {
      // 3x identical RTDN void replay causes single effect only
      const u = await makeUser('g02-03'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-03', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 500, grantId: 'g02-lot-03', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 500, spent: 500 });
      const a = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const b = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const c = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(a.result.applied_delta_qty, 1); assert.equal(b.result.idempotent, true); assert.equal(c.result.idempotent, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 500);
    });

    await runCase('RF-G02-04', 'G02_DUP_OUT_OF_ORDER', async () => {
      // RTDN void first, then Voided Purchases batch -> single effect
      const u = await makeUser('g02-04'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-04', uid: u.uid, gems: 600 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g02-lot-04', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 600, remaining: 0, spent: 600 });
      const a = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const b = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(a.result.applied_delta_qty, 1); assert.equal(b.results[0].idempotent, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 600);
    });

    await runCase('RF-G02-05', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Voided Purchases batch first, then RTDN void -> single effect
      const u = await makeUser('g02-05'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-05', uid: u.uid, gems: 750 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g02-lot-05', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 750, remaining: 0, spent: 750 });
      const a = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      const b = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(a.results[0].applied_delta_qty, 1); assert.equal(b.result.idempotent, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 750);
    });

    await runCase('RF-G02-06', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Financial-only awaiting_revoke arrives before RTDN void -> 0 debt until revoke arrives
      const u = await makeUser('g02-06'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-06', uid: u.uid, gems: 800 });
      insertWalletAndLot({ uid: u.uid, paid: 300, grantId: 'g02-lot-06', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 800, remaining: 300, spent: 500 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,status) VALUES('RFC-G02-06','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack','awaiting_revoke')`);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 500);
    });

    await runCase('RF-G02-07', 'G02_DUP_OUT_OF_ORDER', async () => {
      // RTDN void first, then delayed financial_only event -> does not clear debt
      const u = await makeUser('g02-07'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-07', uid: u.uid, gems: 900 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g02-lot-07', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 900, remaining: 0, spent: 900 });
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const res = JSON.parse(sql(`SELECT public.c271_apply_order_revocation('{"event_key":"fin_late_g0207","source":"orders_financial","purchase_order_id":"${ord.orderId}","financial_only_no_revoke":true}'::jsonb)::text;`));
      assert.equal(res.financial_only, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 900);
    });

    await runCase('RF-G02-08', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Out-of-order partial quantities: 3/4 arrives -> stale 1/4 ignored -> 4/4 applies delta 1 (auto-creates case qty=4)
      const u = await makeUser('g02-08'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-08', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g02-lot-08', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const r3 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 3 }] });
      const r1 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      const r4 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      assert.equal(r3.results[0].applied_delta_qty, 3); assert.equal(r1.results[0].idempotent, true); assert.equal(r4.results[0].applied_delta_qty, 1);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 4000);
    });

    await runCase('RF-G02-09', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Full 4/4 arrives before stale partial 2/4 -> stale partial ignored (auto-creates case qty=4)
      const u = await makeUser('g02-09'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-09', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g02-lot-09', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const r4 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      const r2 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 2 }] });
      assert.equal(r4.results[0].applied_delta_qty, 4); assert.equal(r2.results[0].idempotent, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 4000);
    });

    await runCase('RF-G02-10', 'G02_DUP_OUT_OF_ORDER', async () => {
      // Duplicate void arriving after waived_system_fault never re-creates debt
      const u = await makeUser('g02-10'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g02-ord-10', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, debt: 0, grantId: 'g02-lot-10', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 0, spent: 1000 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,debt_waived_gems,unpaid_debt_gems,is_system_fault,status,mode_applied) VALUES('RFC-G02-10','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack',1000,1000,0,TRUE,'waived_system_fault','observe');`);
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.idempotent, true); assert.equal(r.result.status, 'waived_system_fault');
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    // ===================== G03: Hoàn một phần rồi toàn phần (10 distinct scenarios) =====================
    await runCase('RF-G03-01', 'G03_PARTIAL_THEN_FULL', async () => {
      // Multi-qty 4 all spent: progressive 1 -> 3 -> 4 applies delta 1, 2, 1 (auto-creates case from verified_quantity=4)
      const u = await makeUser('g03-01'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-01', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g03-lot-01', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const r1 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      const r2 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 3 }] });
      const r3 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      assert.equal(r1.results[0].applied_delta_qty, 1); assert.equal(r2.results[0].applied_delta_qty, 2); assert.equal(r3.results[0].applied_delta_qty, 1);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 4000);
    });

    await runCase('RF-G03-02', 'G03_PARTIAL_THEN_FULL', async () => {
      // Multi-qty 4 in enforce mode: 2000 remaining + 2000 spent -> 1/4 reclaims 1000, 3/4 reclaims 1000 + debt 1000, 4/4 debt 1000
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g03-02'); seedChar(u.uid, 's001', 1, 2000);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-02', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, paid: 2000, grantId: 'g03-lot-02', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 2000, spent: 2000, policyVer: pv });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 3 }] });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      assert.equal(Number(getWallet(u.uid).paid_gems), 0);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 2000);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 0);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G03-03', 'G03_PARTIAL_THEN_FULL', async () => {
      // voided_quantity > original_order_qty routes to review_required
      const u = await makeUser('g03-03'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-03', uid: u.uid, gems: 4000, qty: 4 });
      const r = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 5 }] });
      assert.equal(r.results[0].review_required, true);
      assert.equal(getCaseByOrder(ord.orderId).status, 'review_required');
    });

    await runCase('RF-G03-04', 'G03_PARTIAL_THEN_FULL', async () => {
      // Value-based partial refund (refundType=2) routes to review_required with 0 debt
      const u = await makeUser('g03-04'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-04', uid: u.uid, gems: 1000 });
      const res = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 2 });
      assert.equal(res.result.review_required, true);
      assert.equal(getCaseByOrder(ord.orderId).status, 'review_required');
      assert.equal(getWallet(u.uid), null);
    });

    await runCase('RF-G03-05', 'G03_PARTIAL_THEN_FULL', async () => {
      // Value-based partial refund followed later by verified full refund (refundType=1) proceeds cleanly
      const u = await makeUser('g03-05'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-05', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g03-lot-05', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 0, spent: 1000 });
      const vp = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 2 });
      assert.equal(vp.result.review_required, true);
      const full = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(full.result.applied_delta_qty, 1);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 1000);
    });

    await runCase('RF-G03-06', 'G03_PARTIAL_THEN_FULL', async () => {
      // Indivisible bonus 1001 on partial 1/3 -> review_required
      const u = await makeUser('g03-06'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-06', uid: u.uid, gems: 1001, qty: 3 });
      const res = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(res.results[0].review_required, true);
    });

    await runCase('RF-G03-07', 'G03_PARTIAL_THEN_FULL', async () => {
      // Indivisible bonus 1001 on FULL 3/3 succeeds cleanly with exact 1001 debt
      const u = await makeUser('g03-07'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-07', uid: u.uid, gems: 1001, qty: 3 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g03-lot-07', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1001, remaining: 0, spent: 1001 });
      const res = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 3 }] });
      assert.equal(res.results[0].applied_delta_qty, 3);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 1001);
    });

    await runCase('RF-G03-08', 'G03_PARTIAL_THEN_FULL', async () => {
      // Invalid voided_quantity=0 and -1 -> review_required
      const u = await makeUser('g03-08'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-08', uid: u.uid, gems: 2000, qty: 2 });
      const z = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 0 }] });
      const neg = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: -1 }] });
      assert.equal(z.results[0].review_required, true); assert.equal(neg.results[0].review_required, true);
    });

    await runCase('RF-G03-09', 'G03_PARTIAL_THEN_FULL', async () => {
      // Multi-qty 2 in observe mode leaves legacy tables bit-for-bit untouched
      const u = await makeUser('g03-09'); seedChar(u.uid, 's001', 1, 2000);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-09', uid: u.uid, gems: 2000, qty: 2 });
      insertWalletAndLot({ uid: u.uid, paid: 2000, grantId: 'g03-lot-09', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 2000, remaining: 2000 });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 2 }] });
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 2000);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
      assert.equal(sql(`SELECT status FROM monetization_purchases WHERE purchase_order_id='${ord.orderId}';`), 'verified');
    });

    await runCase('RF-G03-10', 'G03_PARTIAL_THEN_FULL', async () => {
      // Partial 1/4 repaid (unpaid=0), then full 4/4 -> only remaining 3/4 (3000) becomes debt
      const u = await makeUser('g03-10'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g03-ord-10', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g03-lot-10', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      const cid = getCaseByOrder(ord.orderId).case_id;
      // Simulate repayment of the 1000 debt before full 4/4 arrives
      sql(`UPDATE public.refund_cases SET debt_repaid_gems=1000, unpaid_debt_gems=0, status='settled' WHERE case_id='${cid}';
           UPDATE public.wallet_state SET refund_debt_gems=0 WHERE user_id='${u.uid}';
           INSERT INTO public.gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,asset_id,entry_type,case_id,delta_debt,paid_after,free_after,debt_after,mode,policy_version,actor)
           VALUES('repay_g0310',1,'${u.uid}','s001',1,'gems','debt_offset','${cid}',-1000,0,0,0,'observe',1,'test');`);
      const full = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      assert.equal(full.results[0].applied_delta_qty, 3);
      assert.equal(Number(getCaseByOrder(ord.orderId).unpaid_debt_gems), 3000);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 3000);
    });

    // ===================== G04: Refund không revoke (10 distinct scenarios) =====================
    sql(`
      INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,published_by)
      SELECT COALESCE(MAX(config_version), 0) + 1,
             '{"system":{"min_app_version":"0.0.1","latest_app_version":"999.0.0","payment_financials":{"schema_version":1,"revision":1,"enabled":true,"batch_size":10,"retry_seconds":300,"resync_seconds":86400,"lookback_days":365}}}'::jsonb,
             '0.0.1','999.0.0','test'
      FROM remote_config_releases;
    `);
    const sendFinancial = (ord, opts = {}) => financialBridge({
      action: 'record',
      purchase_order_id: ord.orderId,
      financial: {
        schema_version: 1, source: 'google_orders_api', google_order_id: ord.gpa, currency: 'VND',
        paid_amount: opts.paid || '49000.000000000', tax_amount: '4000.000000000',
        refunded_amount: opts.refunded || '49000.000000000',
        provider_state: opts.state || 'REFUNDED', provider_event_at: new Date().toISOString(),
        events: [{ type: opts.eventType || 'full_refund', time: new Date().toISOString(), state: 'PROCESSED_SUCCESSFULLY', amount: opts.refunded || '49000.000000000', currency: 'VND' }],
      },
    });

    await runCase('RF-G04-01', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED in observe mode -> awaiting_revoke, 0 debt, paid_gems intact
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, 1);
      const u = await makeUser('g04-01'); seedChar(u.uid, 's001', 1, 2420);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-01', uid: u.uid, productId: 'gem_sack', gems: 2420 });
      insertWalletAndLot({ uid: u.uid, paid: 2420, grantId: 'g04-lot-01', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 2420, remaining: 2420 });
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      const c = getCaseByOrder(ord.orderId);
      assert.equal(c.status, 'awaiting_revoke'); assert.equal(c.risk_counted, false);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0); assert.equal(Number(getWallet(u.uid).paid_gems), 2420);
    });

    await runCase('RF-G04-02', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED in enforce mode -> STILL awaiting_revoke, 0 debt, real profile gems untouched
      const ver = Number(sql(`SELECT MAX(version) FROM public.refund_policy_versions;`)) + 1;
      await setActivePolicy(defaultEnforce, ver);
      const u = await makeUser('g04-02'); seedChar(u.uid, 's001', 1, 3000);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-02', uid: u.uid, productId: 'gem_sack', gems: 3000 });
      insertWalletAndLot({ uid: u.uid, paid: 3000, grantId: 'g04-lot-02', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 3000, remaining: 3000, policyVer: ver });
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      assert.equal(getCaseByOrder(ord.orderId).status, 'awaiting_revoke');
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
      const realGems = Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`));
      assert.equal(realGems, 3000);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, ver + 1);
    });

    await runCase('RF-G04-03', 'G04_REFUND_NO_REVOKE', async () => {
      // PARTIALLY_REFUNDED (50% VND) -> awaiting_revoke, 0 debt, risk_counted=false
      const u = await makeUser('g04-03'); seedChar(u.uid, 's001', 1, 2000);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-03', uid: u.uid, productId: 'gem_sack', gems: 2000 });
      insertWalletAndLot({ uid: u.uid, paid: 2000, grantId: 'g04-lot-03', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 2000, remaining: 2000 });
      const rec = await sendFinancial(ord, { state: 'PARTIALLY_REFUNDED', refunded: '24500.000000000', eventType: 'partial_refund' });
      assert.equal(rec.success, true);
      const c = getCaseByOrder(ord.orderId);
      assert.equal(c.status, 'awaiting_revoke'); assert.equal(c.risk_counted, false);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    await runCase('RF-G04-04', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED on order whose gems were 100% spent -> STILL 0 debt (no revoke evidence)
      const u = await makeUser('g04-04'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-04', uid: u.uid, productId: 'gem_sack', gems: 2420 });
      insertWalletAndLot({ uid: u.uid, paid: 0, grantId: 'g04-lot-04', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 2420, remaining: 0, spent: 2420 });
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      assert.equal(getCaseByOrder(ord.orderId).status, 'awaiting_revoke');
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    await runCase('RF-G04-05', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED on multi-day growth_fund -> unclaimed mail NOT expired & daily_packs NOT closed
      const u = await makeUser('g04-05'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-05', uid: u.uid, productId: 'growth_fund', gems: 200, dailyPackDays: 30 });
      const futureMs = Date.now() + 86400000 * 20;
      const mailKey = `s001:g1:m_${'c'.repeat(48)}`;
      sql(`
        UPDATE storage SET value = jsonb_set(value, '{daily_packs}', '{"growth_fund":{"grant_id":"${ord.tokenHash}","expires_at_ms":${futureMs}}}'::jsonb)
          WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';
        INSERT INTO storage(collection,key,user_id,value,version,read,write)
          VALUES('player_mail','${mailKey}','${u.uid}','{"source_id":"growth_fund:${ord.tokenHash}:1","attachments":[{"type":"resource","id":"gems","amount":200}],"expires_at_ms":${futureMs}}','v1',0,0);
      `);
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      assert.equal(Number(sql(`SELECT (value->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_mail' AND key='${mailKey}';`)), futureMs);
      assert.equal(Number(sql(`SELECT (value->'daily_packs'->'growth_fund'->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), futureMs);
    });

    await runCase('RF-G04-06', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED on no_ads_30d -> No-Ads entitlement NOT revoked without revoke evidence
      const u = await makeUser('g04-06'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-06', uid: u.uid, productId: 'remove_ads_30d', gems: 0 });
      sql(`
        UPDATE monetization_purchases SET granted_seconds=2592000 WHERE purchase_order_id='${ord.orderId}';
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id)
        VALUES('${u.uid}','s001',1,NOW()+INTERVAL '30 days','google_play','remove_ads_30d')
        ON CONFLICT (user_id,target_server_id,target_generation) DO UPDATE SET no_ads_expires_at=NOW()+INTERVAL '30 days';
      `);
      const beforeExp = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s001' AND target_generation=1;`));
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      const afterExp = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s001' AND target_generation=1;`));
      assert.equal(afterExp, beforeExp);
    });

    await runCase('RF-G04-07', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED on sandbox_test order -> awaiting_revoke, is_test_purchase=true, risk_counted=false
      const u = await makeUser('g04-07'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-07', uid: u.uid, productId: 'gem_sack', gems: 1000, isTest: true, vipEnv: 'sandbox' });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g04-lot-07', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000, isTest: true });
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      const c = getCaseByOrder(ord.orderId);
      assert.equal(c.status, 'awaiting_revoke'); assert.equal(c.is_test_purchase, true); assert.equal(c.risk_counted, false);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    await runCase('RF-G04-08', 'G04_REFUND_NO_REVOKE', async () => {
      // Duplicate REFUNDED financial sync twice -> single idempotent refund_cases row, 0 debt
      const u = await makeUser('g04-08'); seedChar(u.uid, 's001', 1, 1200);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-08', uid: u.uid, productId: 'gem_sack', gems: 1200 });
      insertWalletAndLot({ uid: u.uid, paid: 1200, grantId: 'g04-lot-08', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1200, remaining: 1200 });
      const r1 = await sendFinancial(ord);
      const r2 = await sendFinancial(ord);
      assert.equal(r1.success, true); assert.equal(r2.success, true);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.refund_cases WHERE purchase_order_id='${ord.orderId}';`)), 1);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    await runCase('RF-G04-09', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED arriving on order ALREADY in open_debt -> preserves open_debt and unpaid_debt_gems
      const u = await makeUser('g04-09'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-09', uid: u.uid, productId: 'gem_sack', gems: 1500 });
      insertWalletAndLot({ uid: u.uid, debt: 1500, tier: 'first', floor: 'first', grantId: 'g04-lot-09', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1500, remaining: 0, spent: 1500 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,status,mode_applied) VALUES('RFC-G04-09','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_sack',1500,1500,'open_debt','enforce');`);
      const rec = await sendFinancial(ord);
      assert.equal(rec.success, true);
      const c = getCaseByOrder(ord.orderId);
      assert.equal(c.status, 'open_debt');
      assert.equal(Number(c.unpaid_debt_gems), 1500);
    });

    await runCase('RF-G04-10', 'G04_REFUND_NO_REVOKE', async () => {
      // REFUNDED followed by player get_refund_status -> 0 debt, risk_tier=none, checkout/spend unlocked
      const u = await makeUser('g04-10'); seedChar(u.uid, 's001', 1, 2420);
      const ord = createOrderAndGrant({ orderId: 'g04-ord-10', uid: u.uid, productId: 'gem_sack', gems: 2420 });
      insertWalletAndLot({ uid: u.uid, paid: 2420, grantId: 'g04-lot-10', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 2420, remaining: 2420 });
      await sendFinancial(ord);
      const st = await u.call('get_refund_status', { server_id: 's001', generation: 1 });
      assert.equal(st.success, true);
      assert.equal(Number(st.data.wallet.refund_debt_gems), 0);
      assert.equal(st.data.wallet.risk_tier, 'none');
      assert.equal(Boolean(st.data.restrictions.checkout_blocked), false);
      assert.equal(Boolean(st.data.restrictions.gem_spend_locked), false);
    });

    // ===================== G05: Chargeback thiếu phân bổ (10 distinct scenarios) =====================
    const g05Specs = [
      { id: 'RF-G05-01', fn: () => { const s = recoveryMod.sealToken('g05-01-zero', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00001', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:a@v1', hasVerifiedLotLedger: false, consumptionPercentageMilliunits: 0 }), /UNVERIFIED_CONSUMPTION_PERCENTAGE_FORBIDDEN/); } },
      { id: 'RF-G05-02', fn: () => { const s = recoveryMod.sealToken('g05-02-pos', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00002', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:b@v1', hasVerifiedLotLedger: false, consumptionPercentageMilliunits: 50000 }), /UNVERIFIED_CONSUMPTION_PERCENTAGE_FORBIDDEN/); } },
      { id: 'RF-G05-03', fn: () => { const s = recoveryMod.sealToken('g05-03-ev', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00003', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:c@v1', hasVerifiedLotLedger: false, consumptionUsageEvents: [{ event: 'spend' }] }), /UNVERIFIED_CONSUMPTION_EVENTS_FORBIDDEN/); } },
      { id: 'RF-G05-04', fn: () => { const s = recoveryMod.sealToken('g05-04-undef', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00004', refundPreference: 'NEUTRAL', sampleContentProvided: undefined, sampleEvidenceRef: 'sku:d@v1' }), /SAMPLE_CONTENT_DECISION_REQUIRED/); } },
      { id: 'RF-G05-05', fn: () => { const s = recoveryMod.sealToken('g05-05-str', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00005', refundPreference: 'DECLINE', sampleContentProvided: 'true', sampleEvidenceRef: 'sku:e@v1' }), /SAMPLE_CONTENT_DECISION_REQUIRED/); } },
      { id: 'RF-G05-06', fn: () => { const s = recoveryMod.sealToken('g05-06-noev', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00006', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: '' }), /SAMPLE_CONTENT_EVIDENCE_REQUIRED/); } },
      { id: 'RF-G05-07', fn: () => { const s = recoveryMod.sealToken('g05-07-pref', encKey); assert.throws(() => verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00007', refundPreference: 'BAD_PREF', sampleContentProvided: false, sampleEvidenceRef: 'none' }), /INVALID_REFUND_PREFERENCE/); } },
      { id: 'RF-G05-08', fn: () => { const s = recoveryMod.sealToken('g05-08-dec', encKey); const sub = verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00008', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:preview_h@v1', hasVerifiedLotLedger: false }); assert.equal('consumptionPercentageMilliunits' in sub.frozen_payload, false); assert.match(sub.payload_sha256, /^[a-f0-9]{64}$/); } },
      { id: 'RF-G05-09', fn: () => { const s = recoveryMod.sealToken('g05-09-app', encKey); const sub = verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00009', refundPreference: 'APPROVE', sampleContentProvided: false, sampleEvidenceRef: 'sku:none_i@v1', hasVerifiedLotLedger: false }); assert.equal('consumptionUsageEvents' in sub.frozen_payload, false); assert.match(sub.payload_sha256, /^[a-f0-9]{64}$/); } },
      { id: 'RF-G05-10', fn: () => { const s = recoveryMod.sealToken('g05-10-ver', encKey); const sub = verifierMod.buildReviewRefundSubmission({ pendingRefundTokenHash: s.token_hash, packageName: pkg, googleOrderId: 'GPA.5000-0000-0000-00010', refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:ver_j@v1', hasVerifiedLotLedger: true, shareOptionalConsumption: true, consumptionPercentageMilliunits: 75000 }); assert.equal(sub.frozen_payload.consumptionPercentageMilliunits, 75000); assert.match(sub.payload_sha256, /^[a-f0-9]{64}$/); } },
    ];
    for (const g of g05Specs) {
      await runCase(g.id, 'G05_CB_NO_ALLOC', async () => { g.fn(); });
    }

    // ===================== G06: Chargeback sát / quá hạn (10 distinct boundary scenarios) =====================
    const g06Base = 1798710000000;
    const g06Specs = [
      { id: 'RF-G06-01', offset: -(24 * 3600000 + 1), expectAlert: 'missed', anomaly: true },
      { id: 'RF-G06-02', offset: -(24 * 3600000), expectAlert: 'missed', anomaly: false },
      { id: 'RF-G06-03', offset: -(23 * 3600000 + 59 * 60000), expectAlert: 'urgent_1h', anomaly: false },
      { id: 'RF-G06-04', offset: -(23 * 3600000), expectAlert: 'urgent_1h', anomaly: false },
      { id: 'RF-G06-05', offset: -(22 * 3600000 + 59 * 60000), expectAlert: 'warning_6h', anomaly: false },
      { id: 'RF-G06-06', offset: -(18 * 3600000), expectAlert: 'warning_6h', anomaly: false },
      { id: 'RF-G06-07', offset: -(17 * 3600000 + 59 * 60000), expectAlert: 'target_12h', anomaly: false },
      { id: 'RF-G06-08', offset: -(1 * 3600000), expectAlert: 'normal', replayDelayMs: 5 * 3600000 },
      { id: 'RF-G06-09', offset: 10 * 60000, expectAlert: 'normal', futureSkew: true },
      { id: 'RF-G06-10', offset: -(5 * 3600000), expectAlert: 'normal', reasonCode: 99, reasonLabel: 'UNKNOWN_99', escalate: true },
    ];
    for (const sp of g06Specs) {
      await runCase(sp.id, 'G06_CB_DEADLINE', async () => {
        const sealed = recoveryMod.sealToken(`cb-dl-${sp.id}`, encKey);
        const eventMs = g06Base + sp.offset;
        const deadlineMs = sp.futureSkew ? g06Base + 86400000 : eventMs + 86400000;
        const timeAnomaly = Boolean(sp.anomaly || sp.futureSkew);
        if (sp.futureSkew) {
          const parsed = verifierMod.parsePendingRefundReviewNotification({
            notification: {
              packageName: pkg,
              pendingRefundReviewNotification: { pendingRefundToken: `cb-dl-${sp.id}`, orderId: 'GPA.6000-0000-0000-00009', refundReason: 7 },
              eventTimeMillis: String(eventMs + 60000),
            },
            packageName: pkg,
            environment: 'production',
            key: encKey,
            receivedAtMs: g06Base,
          });
          assert.equal(parsed.time_anomaly, true);
          assert.ok(parsed.deadline_at_ms <= g06Base + 86400000 + 60000);
        }
        const r1 = await refundBridge({
          action: 'record_review_notification', package_name: pkg, environment: 'production',
          pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
          google_order_id: `GPA.6000-0000-0000-${sp.id.slice(-2).padStart(5, '0')}`,
          refund_reason_code: sp.reasonCode ?? 7,
          refund_reason_label: sp.reasonLabel ?? 'CHARGEBACK',
          operator_escalation_required: Boolean(sp.escalate),
          time_anomaly: timeAnomaly,
          event_time_ms: eventMs, first_received_at_ms: g06Base, deadline_at_ms: deadlineMs,
        });
        const replayShift = sp.replayDelayMs || 9999999;
        const r2 = await refundBridge({
          action: 'record_review_notification', package_name: pkg, environment: 'production',
          pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
          google_order_id: `GPA.6000-0000-0000-${sp.id.slice(-2).padStart(5, '0')}`,
          refund_reason_code: 7,
          first_received_at_ms: g06Base + replayShift, deadline_at_ms: g06Base + replayShift + 86400000,
        });
        assert.equal(r1.case_id, r2.case_id);
        assert.equal(r1.deadline_at_ms, r2.deadline_at_ms);
        const sla = verifierMod.evaluateReviewCaseSla({ status: 'received', deadline_at_ms: deadlineMs }, g06Base);
        assert.equal(sla.alert, sp.expectAlert);
        if (sp.escalate) {
          const row = sql(`SELECT operator_escalation_required::text || '|' || refund_reason_label FROM public.refund_review_cases WHERE case_id='${r1.case_id}';`);
          assert.equal(row, 'true|UNKNOWN_99');
        }
        if (timeAnomaly) {
          assert.equal(sql(`SELECT time_anomaly::text FROM public.refund_review_cases WHERE case_id='${r1.case_id}';`), 'true');
        }
      });
    }

    // ===================== G07: Timeout sau POST & outbox outcomes (10 distinct scenarios) =====================
    const prepApprovedReview = async (tag, gpa, deadlineOffsetMs = 36000000) => {
      const now = Date.now();
      const sealed = recoveryMod.sealToken(tag, encKey);
      const rec = await refundBridge({
        action: 'record_review_notification', package_name: pkg, environment: 'production',
        pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
        google_order_id: gpa, refund_reason_code: 7, first_received_at_ms: now, deadline_at_ms: now + deadlineOffsetMs,
      });
      const sub = verifierMod.buildReviewRefundSubmission({
        pendingRefundTokenHash: sealed.token_hash, packageName: pkg, googleOrderId: gpa,
        refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: `sku:${tag}@v1`,
      });
      await refundBridge({ action: 'prepare_review_case', case_id: rec.case_id, actor: 'op1', note: 'prep g07', frozen_payload: sub.frozen_payload, payload_sha256: sub.payload_sha256, sample_evidence_ref: sub.sample_evidence_ref });
      await refundBridge({ action: 'approve_review_case', case_id: rec.case_id, actor: 'lead2', payload_sha256: sub.payload_sha256, note: 'approve g07' });
      return rec;
    };
    const g07Specs = [
      { id: 'RF-G07-01', mode: 'throw', code: 'ETIMEDOUT', msg: 'ETIMEDOUT', expectStatus: 'unknown', blockResend: true },
      { id: 'RF-G07-02', mode: 'throw', code: 'ECONNRESET', msg: 'socket hang up', expectStatus: 'unknown', blockResend: true },
      { id: 'RF-G07-03', mode: 'throw', code: 503, msg: 'SERVICE_UNAVAILABLE', expectStatus: 'unknown', blockResend: true },
      { id: 'RF-G07-04', mode: 'throw', code: 500, msg: 'INTERNAL', expectStatus: 'unknown', blockResend: true },
      { id: 'RF-G07-05', mode: 'throw', code: 504, msg: 'GATEWAY_TIMEOUT', expectStatus: 'unknown', blockResend: true },
      { id: 'RF-G07-06', mode: 'flag_off' },
      { id: 'RF-G07-07', mode: 'throw', code: 429, msg: 'RATE_LIMIT', expectStatus: 'approved', blockResend: false },
      { id: 'RF-G07-08', mode: 'perm403' },
      { id: 'RF-G07-09', mode: 'ok200' },
      { id: 'RF-G07-10', mode: 'expired' },
    ];
    for (const sp of g07Specs) {
      await runCase(sp.id, 'G07_POST_TIMEOUT', async () => {
        const rec = await prepApprovedReview(`cb-g07-${sp.id}`, `GPA.7000-0000-0000-${sp.id.slice(-2).padStart(5, '0')}`, sp.mode === 'expired' ? -60000 : 36000000);
        if (sp.mode === 'flag_off') {
          const out = await verifierMod.sendReviewRefundOutboxCase({ caseId: rec.case_id, reviewSendEnabled: false, key: encKey, packageName: pkg, refundBridge, publisher: { orders: { reviewrefund: async () => { throw new Error('MUST_NOT_CALL'); } } } });
          assert.equal(out.blocked_by_flag, true);
        } else if (sp.mode === 'perm403') {
          const cls = verifierMod.classifyProviderError(Object.assign(new Error('PERMISSION_DENIED'), { code: 403 }));
          assert.equal(cls.kind, 'permission'); assert.equal(cls.retryable, false);
        } else if (sp.mode === 'ok200') {
          const out = await verifierMod.sendReviewRefundOutboxCase({ caseId: rec.case_id, reviewSendEnabled: true, key: encKey, packageName: pkg, refundBridge, publisher: { orders: { reviewrefund: async () => ({ data: {} }) } } });
          assert.equal(out.status, 'acknowledged');
          assert.ok(sql(`SELECT sent_at FROM public.refund_review_cases WHERE case_id='${rec.case_id}';`).length > 0);
          const replay = await verifierMod.sendReviewRefundOutboxCase({ caseId: rec.case_id, reviewSendEnabled: true, key: encKey, packageName: pkg, refundBridge, publisher: { orders: { reviewrefund: async () => { throw new Error('MUST_NOT_RESEND'); } } } });
          assert.equal(replay.ok, false);
        } else if (sp.mode === 'expired') {
          let called = false;
          const out = await verifierMod.sendReviewRefundOutboxCase({ caseId: rec.case_id, reviewSendEnabled: true, key: encKey, packageName: pkg, refundBridge, publisher: { orders: { reviewrefund: async () => { called = true; } } } });
          assert.equal(called, false); assert.equal(out.ok, false);
          assert.equal(sql(`SELECT status FROM public.refund_review_cases WHERE case_id='${rec.case_id}';`), 'missed');
        } else {
          const out = await verifierMod.sendReviewRefundOutboxCase({
            caseId: rec.case_id, reviewSendEnabled: true, key: encKey, packageName: pkg, refundBridge,
            publisher: { orders: { reviewrefund: async () => { const e = new Error(sp.msg); e.code = sp.code; throw e; } } },
          });
          assert.equal(out.status, sp.expectStatus);
          if (sp.blockResend) {
            const retry = await verifierMod.sendReviewRefundOutboxCase({ caseId: rec.case_id, reviewSendEnabled: true, key: encKey, packageName: pkg, refundBridge, publisher: { orders: { reviewrefund: async () => { throw new Error('MUST_NOT_RESEND'); } } } });
            assert.equal(retry.ok, false);
          }
        }
      });
    }

    // ===================== G08: Restart / SIGKILL / hai worker (10 distinct scenarios) =====================
    await runCase('RF-G08-01', 'G08_RESTART_TWO_WORKERS', async () => {
      // P0-03: Maker-checker + dual-worker Promise.all lease + stale lease_id complete_review_outbox rejected (0 stale audits)
      const now = Date.now();
      const sealed = recoveryMod.sealToken('cb-race-tok-01', encKey);
      const rec = await refundBridge({
        action: 'record_review_notification', package_name: pkg, environment: 'production',
        pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
        google_order_id: 'GPA.8000-0000-0000-00001', refund_reason_code: 7,
        first_received_at_ms: now, deadline_at_ms: now + 36000000,
      });
      const sub = verifierMod.buildReviewRefundSubmission({
        pendingRefundTokenHash: sealed.token_hash, packageName: pkg, googleOrderId: 'GPA.8000-0000-0000-00001',
        refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:pack@v1',
      });
      await refundBridge({ action: 'prepare_review_case', case_id: rec.case_id, actor: 'op1', note: 'prep race', frozen_payload: sub.frozen_payload, payload_sha256: sub.payload_sha256, sample_evidence_ref: sub.sample_evidence_ref });
      assert.equal((await refundBridge({ action: 'approve_review_case', case_id: rec.case_id, actor: 'op1', payload_sha256: sub.payload_sha256, note: 'self approve' })).reason, 'MAKER_CHECKER_VIOLATION');
      await refundBridge({ action: 'approve_review_case', case_id: rec.case_id, actor: 'lead2', payload_sha256: sub.payload_sha256, note: 'ok approve' });
      const [l1, l2] = await Promise.all([
        refundBridge({ action: 'lease_review_outbox', case_id: rec.case_id, worker_id: 'w1' }),
        refundBridge({ action: 'lease_review_outbox', case_id: rec.case_id, worker_id: 'w2' }),
      ]);
      assert.equal((l1.leased ? 1 : 0) + (l2.leased ? 1 : 0), 1);
      const winner = l1.leased ? l1 : l2;
      const stale = await refundBridge({ action: 'complete_review_outbox', case_id: rec.case_id, lease_id: 'stale-lease', outcome: 'acknowledged' });
      assert.equal(stale.success, false); assert.equal(stale.reason, 'STALE_OUTBOX_LEASE');
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.refund_audit_outbox WHERE target_id='${rec.case_id}' AND action='review_case_send_result';`)), 0);
      const done = await refundBridge({ action: 'complete_review_outbox', case_id: rec.case_id, lease_id: winner.case_record.lease_id, outcome: 'acknowledged' });
      assert.equal(done.success, true);
    });

    await runCase('RF-G08-02', 'G08_RESTART_TWO_WORKERS', async () => {
      // P0-03: Expired sending lease marked unknown; late worker complete_review_outbox with old lease_id rejected
      const now = Date.now();
      const sealed = recoveryMod.sealToken('cb-race-tok-02', encKey);
      const rec = await refundBridge({
        action: 'record_review_notification', package_name: pkg, environment: 'production',
        pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
        google_order_id: 'GPA.8000-0000-0000-00002', refund_reason_code: 7,
        first_received_at_ms: now, deadline_at_ms: now + 36000000,
      });
      const sub = verifierMod.buildReviewRefundSubmission({
        pendingRefundTokenHash: sealed.token_hash, packageName: pkg, googleOrderId: 'GPA.8000-0000-0000-00002',
        refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:pack@v2',
      });
      await refundBridge({ action: 'prepare_review_case', case_id: rec.case_id, actor: 'op1', note: 'prep crash', frozen_payload: sub.frozen_payload, payload_sha256: sub.payload_sha256, sample_evidence_ref: sub.sample_evidence_ref });
      await refundBridge({ action: 'approve_review_case', case_id: rec.case_id, actor: 'lead2', payload_sha256: sub.payload_sha256, note: 'approve crash' });
      const leased = await refundBridge({ action: 'lease_review_outbox', case_id: rec.case_id, worker_id: 'w-crash' });
      assert.equal(leased.leased, true);
      const oldLeaseId = leased.case_record.lease_id;
      sql(`UPDATE public.refund_review_cases SET lease_until=NOW()-INTERVAL '5 seconds' WHERE case_id='${rec.case_id}';`);
      await refundBridge({ action: 'evaluate_review_sla', environment: 'production' });
      assert.equal(sql(`SELECT status FROM public.refund_review_cases WHERE case_id='${rec.case_id}';`), 'unknown');
      const late = await refundBridge({ action: 'complete_review_outbox', case_id: rec.case_id, lease_id: oldLeaseId, outcome: 'acknowledged' });
      assert.equal(late.success, false); assert.equal(late.reason, 'STALE_OUTBOX_LEASE');
      assert.equal(sql(`SELECT status FROM public.refund_review_cases WHERE case_id='${rec.case_id}';`), 'unknown');
    });

    await runCase('RF-G08-03', 'G08_RESTART_TWO_WORKERS', async () => {
      // P0-01 ACID mid-write crash #1: trigger fails BEFORE INSERT ON gem_ledger -> full rollback, replay succeeds once
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' });
      const u = await makeUser('g08-03'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-03', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g08-lot-03', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      sql(`CREATE FUNCTION c271_fail_ledger() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id='${u.uid}' THEN RAISE EXCEPTION 'SIMULATED_MID_LEDGER_CRASH'; END IF; RETURN NEW; END $$;
           CREATE TRIGGER trg_fail_ledger BEFORE INSERT ON public.gem_ledger FOR EACH ROW EXECUTE FUNCTION c271_fail_ledger();`);
      try {
        await assert.rejects(refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 }));
        assert.equal(getCaseByOrder(ord.orderId), null);
        assert.equal(Number(getWallet(u.uid).paid_gems), 1000);
        assert.equal(Number(sql(`SELECT remaining_qty FROM public.gem_lots WHERE purchase_order_id='${ord.orderId}';`)), 1000);
      } finally {
        sql(`DROP TRIGGER IF EXISTS trg_fail_ledger ON public.gem_ledger; DROP FUNCTION IF EXISTS c271_fail_ledger();`);
      }
      const ok = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(ok.result.applied_delta_qty, 1);
      assert.equal(Number(getWallet(u.uid).paid_gems), 0);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.gem_ledger WHERE user_id='${u.uid}' AND entry_type <> 'opening_fixture';`)), 1);
    });

    await runCase('RF-G08-04', 'G08_RESTART_TWO_WORKERS', async () => {
      // P0-01 ACID mid-write crash #2 (enforce): trigger fails BEFORE UPDATE ON storage -> full rollback incl. store_purchase_voids
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g08-04'); seedChar(u.uid, 's001', 1, 1200);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-04', uid: u.uid, gems: 1200 });
      insertWalletAndLot({ uid: u.uid, paid: 1200, grantId: 'g08-lot-04', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1200, remaining: 1200, policyVer: pv });
      sql(`CREATE FUNCTION c271_fail_storage() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN IF NEW.collection='player_profiles' AND NEW.user_id='${u.uid}'::uuid THEN RAISE EXCEPTION 'SIMULATED_STORAGE_CRASH'; END IF; RETURN NEW; END $$;
           CREATE TRIGGER trg_fail_storage BEFORE UPDATE ON public.storage FOR EACH ROW EXECUTE FUNCTION c271_fail_storage();`);
      try {
        await assert.rejects(refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 }));
        assert.equal(getCaseByOrder(ord.orderId), null);
        assert.equal(Number(sql(`SELECT COUNT(*) FROM public.gem_ledger WHERE user_id='${u.uid}' AND entry_type <> 'opening_fixture';`)), 0);
        assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
        assert.equal(Number(getWallet(u.uid).paid_gems), 1200);
      } finally {
        sql(`DROP TRIGGER IF EXISTS trg_fail_storage ON public.storage; DROP FUNCTION IF EXISTS c271_fail_storage();`);
      }
      const ok = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(ok.result.applied_delta_qty, 1);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 0);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 1);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G08-05', 'G08_RESTART_TWO_WORKERS', async () => {
      // P0-02: True concurrent partial 1/4 + full 4/4 race (auto-creates case from verified_quantity=4!)
      const u = await makeUser('g08-05'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-05', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g08-lot-05', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const [p1, p4] = await Promise.all([
        refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] }),
        refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] }),
      ]);
      assert.equal((p1.results[0].applied_delta_qty || 0) + (p4.results[0].applied_delta_qty || 0), 4);
      assert.equal(getCaseByOrder(ord.orderId).original_order_qty, 4);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 4);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 4000);
      assert.equal(Number(sql(`SELECT COALESCE(SUM(delta_debt),0) FROM public.gem_ledger WHERE user_id='${u.uid}';`)), 4000);
    });

    await runCase('RF-G08-06', 'G08_RESTART_TWO_WORKERS', async () => {
      // Real docker restart (SIGTERM) after record_rtdn_void commit -> replay idempotent, single ledger
      const u = await makeUser('g08-06'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-06', uid: u.uid, gems: 1200 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g08-lot-06', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1200, remaining: 0, spent: 1200 });
      const first = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(first.result.applied_delta_qty, 1);
      await restartNakama('SIGTERM');
      const replay = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(replay.result.idempotent, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 1200);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.gem_ledger WHERE user_id='${u.uid}' AND entry_type <> 'opening_fixture';`)), 1);
    });

    await runCase('RF-G08-07', 'G08_RESTART_TWO_WORKERS', async () => {
      // Real SIGKILL + docker start after lease_review_outbox -> active sending lease survives, worker 2 blocked
      const now = Date.now();
      const sealed = recoveryMod.sealToken('cb-sigkill-tok-07', encKey);
      const rec = await refundBridge({
        action: 'record_review_notification', package_name: pkg, environment: 'production',
        pending_refund_token_hash: sealed.token_hash, encrypted_pending_token: sealed.encrypted_token,
        google_order_id: 'GPA.8000-0000-0000-00007', refund_reason_code: 7,
        first_received_at_ms: now, deadline_at_ms: now + 36000000,
      });
      const sub = verifierMod.buildReviewRefundSubmission({
        pendingRefundTokenHash: sealed.token_hash, packageName: pkg, googleOrderId: 'GPA.8000-0000-0000-00007',
        refundPreference: 'DECLINE', sampleContentProvided: true, sampleEvidenceRef: 'sku:pack@v7',
      });
      await refundBridge({ action: 'prepare_review_case', case_id: rec.case_id, actor: 'op1', note: 'prep sigkill', frozen_payload: sub.frozen_payload, payload_sha256: sub.payload_sha256, sample_evidence_ref: sub.sample_evidence_ref });
      await refundBridge({ action: 'approve_review_case', case_id: rec.case_id, actor: 'lead2', payload_sha256: sub.payload_sha256, note: 'approve sigkill' });
      const l1 = await refundBridge({ action: 'lease_review_outbox', case_id: rec.case_id, worker_id: 'w-sigkill' });
      assert.equal(l1.leased, true);
      await restartNakama('SIGKILL');
      const l2 = await refundBridge({ action: 'lease_review_outbox', case_id: rec.case_id, worker_id: 'w-hijack' });
      assert.equal(l2.leased, false); assert.equal(l2.reason, 'ALREADY_SENDING');
      assert.equal(sql(`SELECT status FROM public.refund_review_cases WHERE case_id='${rec.case_id}';`), 'sending');
    });

    await runCase('RF-G08-08', 'G08_RESTART_TWO_WORKERS', async () => {
      // Real SIGKILL + docker start after partial 1/3 committed -> replay 1/3 idempotent, then 3/3 delta 2 (auto-creates case qty=3)
      const u = await makeUser('g08-08'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-08', uid: u.uid, gems: 3000, qty: 3 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g08-lot-08', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 3000, remaining: 0, spent: 3000 });
      const p1 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(p1.results[0].applied_delta_qty, 1);
      await restartNakama('SIGKILL');
      const p1Replay = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(p1Replay.results[0].idempotent, true);
      const p3 = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 3 }] });
      assert.equal(p3.results[0].applied_delta_qty, 2);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 3000);
    });

    await runCase('RF-G08-09', 'G08_RESTART_TWO_WORKERS', async () => {
      // Concurrent Promise.all of record_rtdn_void + record_voided_batch on same order -> single wallet deduction
      const u = await makeUser('g08-09'); seedChar(u.uid, 's001', 1, 900);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-09', uid: u.uid, gems: 900 });
      insertWalletAndLot({ uid: u.uid, paid: 900, grantId: 'g08-lot-09', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 900, remaining: 900 });
      const [r1, r2] = await Promise.all([
        refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 }),
        refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] }),
      ]);
      assert.equal((r1.result.applied_delta_qty || 0) + (r2.results[0].applied_delta_qty || 0), 1);
      assert.equal(Number(getWallet(u.uid).paid_gems), 0);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.gem_ledger WHERE user_id='${u.uid}' AND entry_type <> 'opening_fixture';`)), 1);
    });

    await runCase('RF-G08-10', 'G08_RESTART_TWO_WORKERS', async () => {
      // Concurrent admin_refund_decide revision race + idempotent replay + concurrent duplicate submit_refund_appeal
      const u = await makeUser('g08-10'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g08-ord-10', uid: u.uid, gems: 1100 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g08-lot-10', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1100, remaining: 0, spent: 1100 });
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const c = getCaseByOrder(ord.orderId);
      const [a1, a2] = await Promise.all([
        u.call('submit_refund_appeal', { server_id: 's001', generation: 1, case_id: c.case_id, reason: 'Concurrent duplicate appeal', request_id: 'apl_dup_g08_10' }),
        u.call('submit_refund_appeal', { server_id: 's001', generation: 1, case_id: c.case_id, reason: 'Concurrent duplicate appeal', request_id: 'apl_dup_g08_10' }),
      ]);
      assert.ok(a1.success || a2.success);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.refund_appeals WHERE case_id='${c.case_id}';`)), 1);
      const c2 = getCaseByOrder(ord.orderId);
      const [d1, d2] = await Promise.all([
        adminCall('admin_refund_decide', { case_id: c2.case_id, action: 'assign_appeal', reason: 'Concurrent op A', revision: c2.revision, request_id: 'adm_conc_a_10' }),
        adminCall('admin_refund_decide', { case_id: c2.case_id, action: 'verify_appeal', reason: 'Concurrent op B', revision: c2.revision, request_id: 'adm_conc_b_10' }),
      ]);
      assert.equal((d1.success ? 1 : 0) + (d2.success ? 1 : 0), 1);
      assert.equal((d1.reason === 'REVISION_CONFLICT' ? 1 : 0) + (d2.reason === 'REVISION_CONFLICT' ? 1 : 0), 1);
      const winnerReq = d1.success ? 'adm_conc_a_10' : 'adm_conc_b_10';
      const winnerAct = d1.success ? 'assign_appeal' : 'verify_appeal';
      const replay = await adminCall('admin_refund_decide', { case_id: c2.case_id, action: winnerAct, reason: 'Idempotent replay', revision: c2.revision, request_id: winnerReq });
      assert.equal(replay.idempotent, true);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM public.refund_audit_outbox WHERE request_id='${winnerReq}';`)), 1);
    });

    // ===================== G09: Phân bổ tiêu và bù Gem (13 distinct scenarios) =====================
    await setActivePolicy(defaultEnforce);

    await runCase('RF-G09-01', 'G09_GEM_LEDGER_MATH', async () => {
      // Example 1: A=10000, spend 5000, revoke A -> debt 5000; real profile gems deducted to 0 in enforce mode
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g09-ex1'); seedChar(u.uid, 's001', 1, 5000);
      const ordA = createOrderAndGrant({ orderId: 'g09-ex1-A', uid: u.uid, gems: 10000 });
      insertWalletAndLot({ uid: u.uid, paid: 5000, free: 0, grantId: 'g09-ex1-lotA', orderId: ordA.orderId, tokenHash: ordA.tokenHash, gross: 10000, remaining: 5000, spent: 5000, policyVer: pv });
      const rvA = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordA.tokenHash, google_order_id: ordA.gpa, refund_type: 1 });
      assert.equal(rvA.result.reclaimed_wallet_gems, 5000);
      assert.equal(rvA.result.wallet_debt_after, 5000);
      // Verify real profile gems also deducted to 0 in enforce mode
      const realAfter = Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`));
      assert.equal(realAfter, 0);
    });

    await runCase('RF-G09-02', 'G09_GEM_LEDGER_MATH', async () => {
      // Example 2: 1000 free before A=10000; spend 5000 uses 1000 free + 4000 A; revoke A -> reclaim 6000, debt 4000
      const u = await makeUser('g09-ex2'); seedChar(u.uid, 's001', 1, 6000);
      const ordA = createOrderAndGrant({ orderId: 'g09-ex2-A', uid: u.uid, gems: 10000 });
      insertWalletAndLot({ uid: u.uid, paid: 6000, free: 0, grantId: 'g09-ex2-lotA', orderId: ordA.orderId, tokenHash: ordA.tokenHash, gross: 10000, remaining: 6000, spent: 4000, policyVer: 2 });
      const rv = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordA.tokenHash, google_order_id: ordA.gpa, refund_type: 1 });
      assert.equal(rv.result.reclaimed_wallet_gems, 6000);
      assert.equal(rv.result.debt_created_gems, 4000);
    });

    await runCase('RF-G09-03', 'G09_GEM_LEDGER_MATH', async () => {
      // Example 3: Cascading revocation B after B paid off 2200 of debt A -> reopens 2200 debt on A, 0 double-debt on B!
      const u = await makeUser('g09-ex3'); seedChar(u.uid, 's001', 1, 0);
      const ordA = createOrderAndGrant({ orderId: 'g09-ex3-A', uid: u.uid, gems: 5000 });
      const ordB = createOrderAndGrant({ orderId: 'g09-ex3-B', uid: u.uid, gems: 2200 });
      insertWalletAndLot({ uid: u.uid, paid: 0, debt: 5000, grantId: 'g09-ex3-lotA', orderId: ordA.orderId, tokenHash: ordA.tokenHash, gross: 5000, remaining: 0, spent: 5000, policyVer: 2 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,debt_repaid_gems,unpaid_debt_gems,status,mode_applied,policy_version) VALUES('RFC-EX3-A','${u.uid}','${u.uid}','s001',1,'${ordA.orderId}','${ordA.gpa}','${ordA.tokenHash}','gem_test_pack',5000,2200,2800,'open_debt','enforce',2);`);
      const lotB = insertWalletAndLot({ uid: u.uid, paid: 0, debt: 2800, grantId: 'g09-ex3-lotB', orderId: ordB.orderId, tokenHash: ordB.tokenHash, gross: 2200, offsetUsed: 2200, remaining: 0, spent: 0, policyVer: 2 });
      sql(`INSERT INTO public.debt_allocations(user_id,target_server_id,target_generation,case_id,source_lot_id,source_operation_id,source_kind,allocated_gems) VALUES('${u.uid}','s001',1,'RFC-EX3-A',${lotB},'opB','iap',2200);`);
      const rvB = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordB.tokenHash, google_order_id: ordB.gpa, refund_type: 1 });
      assert.equal(rvB.result.reversed_offset_gems, 2200);
      assert.equal(rvB.result.reopened_prior_debt_gems, 2200);
      assert.equal(rvB.result.debt_created_gems, 0);
      assert.equal(Number(getCaseByOrder(ordA.orderId).unpaid_debt_gems), 5000);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 5000);
    });

    await runCase('RF-G09-04', 'G09_GEM_LEDGER_MATH', async () => {
      // Cascading revocation B when A was already waived_system_fault -> route to review_required, do NOT revive A!
      const u = await makeUser('g09-ex3w'); seedChar(u.uid, 's001', 1, 0);
      const ordA = createOrderAndGrant({ orderId: 'g09-ex3w-A', uid: u.uid, gems: 2000 });
      const ordB = createOrderAndGrant({ orderId: 'g09-ex3w-B', uid: u.uid, gems: 1000 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,is_system_fault,status,mode_applied,policy_version) VALUES('RFC-EX3W-A','${u.uid}','${u.uid}','s001',1,'${ordA.orderId}','${ordA.gpa}','${ordA.tokenHash}','gem_test_pack',2000,0,TRUE,'waived_system_fault','enforce',2);`);
      const lotB = insertWalletAndLot({ uid: u.uid, paid: 0, debt: 0, grantId: 'g09-ex3w-lotB', orderId: ordB.orderId, tokenHash: ordB.tokenHash, gross: 1000, offsetUsed: 1000, remaining: 0, spent: 0, policyVer: 2 });
      sql(`INSERT INTO public.debt_allocations(user_id,target_server_id,target_generation,case_id,source_lot_id,source_operation_id,source_kind,allocated_gems) VALUES('${u.uid}','s001',1,'RFC-EX3W-A',${lotB},'opBw','iap',1000);`);
      const rvB = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordB.tokenHash, google_order_id: ordB.gpa, refund_type: 1 });
      assert.equal(rvB.result.status, 'review_required');
      assert.equal(Number(getCaseByOrder(ordA.orderId).unpaid_debt_gems), 0);
    });

    await runCase('RF-G09-05', 'G09_GEM_LEDGER_MATH', async () => {
      // Policy invariant: reject 0/5000 when unlocked
      const bad = await adminCall('admin_refund_policy', {
        action: 'save_draft', reason: 'Try invalid 0 repeat bps',
        draft: { ...defaultEnforce, first_reward_bps: 5000, repeat_reward_bps: 0, lock_repeat_gem_spend: false, legal_spend_lock_approved: false },
      });
      assert.equal(bad.reason, 'REPEAT_BPS_BELOW_FIRST_WHEN_UNLOCKED');
    });

    await runCase('RF-G09-06', 'G09_GEM_LEDGER_MATH', async () => {
      // Policy invariant: accept 0/5000 ONLY when enforce + lock_repeat_gem_spend + legal_spend_lock_approved
      const ok = await adminCall('admin_refund_policy', {
        action: 'save_draft', reason: 'Legal approved repeat lock 0%',
        draft: { ...defaultEnforce, first_reward_bps: 5000, repeat_reward_bps: 0, lock_repeat_gem_spend: true, legal_spend_lock_approved: true },
      });
      assert.equal(ok.success, true);
      // Verify emergency_unlock automatically raises repeat_reward_bps >= first_reward_bps!
      await adminCall('admin_refund_policy', { action: 'approve', version: ok.data.version, reason: 'Approve for test' });
      await adminCall('admin_refund_policy', { action: 'publish', version: ok.data.version, reason: 'Publish for test' });
      const unlocked = await adminCall('admin_refund_policy', { action: 'emergency_unlock', reason: 'Emergency unlock test' });
      assert.equal(unlocked.success, true);
      assert.equal(unlocked.data.policy.lock_repeat_gem_spend, false);
      assert.ok(unlocked.data.policy.repeat_reward_bps >= unlocked.data.policy.first_reward_bps);
      await setActivePolicy(defaultEnforce, unlocked.data.version + 1);
    });

    await runCase('RF-G09-07', 'G09_GEM_LEDGER_MATH', async () => {
      // Enforce repeat spend lock blocks spend_resource RPC
      const ver = Number(sql(`SELECT MAX(version) FROM public.refund_policy_versions;`)) + 1;
      await setActivePolicy({ ...defaultEnforce, first_reward_bps: 5000, repeat_reward_bps: 0, lock_repeat_gem_spend: true, legal_spend_lock_approved: true }, ver);
      const u = await makeUser('g09-lock'); seedChar(u.uid, 's001', 1, 2000);
      insertWalletAndLot({ uid: u.uid, paid: 0, free: 2000, debt: 5000, tier: 'repeat', floor: 'repeat', grantId: 'g09-lk-lot', lotKind: 'free', gross: 2000, remaining: 2000, policyVer: ver });
      const sp = await u.call('spend_resource', { server_id: 's001', generation: 1, resource_id: 'gems', amount: 100 });
      assert.equal(sp.reason, 'REFUND_DEBT_SPEND_LOCKED');
      await setActivePolicy(defaultEnforce, ver + 1);
    });

    await runCase('RF-G09-08', 'G09_GEM_LEDGER_MATH', async () => {
      // Sticky risk_floor does NOT downgrade after 31 days while debt remains unpaid!
      const u = await makeUser('g09-floor'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g09-fl-1', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, debt: 1000, tier: 'repeat', floor: 'repeat', grantId: 'g09-fl-lot', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 0, spent: 1000 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,risk_counted,occurred_at,status,mode_applied) VALUES('RFC-FL-1','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack',1000,1000,TRUE,NOW()-INTERVAL '35 days','open_debt','enforce');`);
      const ord2 = createOrderAndGrant({ orderId: 'g09-fl-2', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, debt: 1000, tier: 'repeat', floor: 'repeat', grantId: 'g09-fl-lot2', orderId: ord2.orderId, tokenHash: ord2.tokenHash, gross: 500, remaining: 0, spent: 500 });
      const rv = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord2.tokenHash, google_order_id: ord2.gpa, refund_type: 1 });
      assert.equal(rv.result.risk_floor, 'repeat');
    });

    await runCase('RF-G09-09', 'G09_GEM_LEDGER_MATH', async () => {
      // Multi-day pack revocation cancels unclaimed daily_pack:<hash>:<day> & growth_fund:<hash>:<day> mails and closes ONLY matching grant_id!
      const u = await makeUser('g09-daily'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g09-dp-1', uid: u.uid, productId: 'growth_fund', gems: 200, dailyPackDays: 30 });
      const otherHash = sha256('other-repurchase-hash');
      sql(`
        UPDATE storage SET value = jsonb_set(value, '{daily_packs}', '{"growth_fund":{"grant_id":"${ord.tokenHash}","expires_at_ms":${Date.now() + 86400000 * 20}}}'::jsonb)
          WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';
        INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
          ('player_mail','s001:g1:m_${'a'.repeat(48)}','${u.uid}','{"source_id":"growth_fund:${ord.tokenHash}:1","attachments":[{"type":"resource","id":"gems","amount":200}],"expires_at_ms":${Date.now() + 86400000}}','v1',0,0),
          ('player_mail','s001:g1:m_${'b'.repeat(48)}','${u.uid}','{"source_id":"growth_fund:${otherHash}:1","attachments":[{"type":"resource","id":"gems","amount":200}],"expires_at_ms":${Date.now() + 86400000}}','v1',0,0);
      `);
      const rv = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(rv.result.unclaimed_cancelled_gems, 200);
      const otherAlive = Number(sql(`SELECT CASE WHEN (value->>'expires_at_ms')::BIGINT > ${Date.now() + 10000} THEN 1 ELSE 0 END FROM storage WHERE collection='player_mail' AND key='s001:g1:m_${'b'.repeat(48)}';`));
      assert.equal(otherAlive, 1);
      const closedExp = Number(sql(`SELECT (value->'daily_packs'->'growth_fund'->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`));
      assert.ok(closedExp <= Date.now() + 5000);
    });

    await runCase('RF-G09-10', 'G09_GEM_LEDGER_MATH', async () => {
      // Player appeal pauses collection without clearing sticky risk_floor; waive_system_fault restores & clears
      const u = await makeUser('g09-apl'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g09-apl-1', uid: u.uid, gems: 1500 });
      insertWalletAndLot({ uid: u.uid, debt: 1500, tier: 'repeat', floor: 'repeat', grantId: 'g09-apl-lot', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1500, remaining: 0, spent: 1500 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,risk_counted,status,mode_applied) VALUES('RFC-APL-1','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack',1500,1500,TRUE,'open_debt','enforce');`);
      const sub = await u.call('submit_refund_appeal', { server_id: 's001', generation: 1, case_id: 'RFC-APL-1', reason: 'Delivery duplicated error', request_id: 'apl_req_g09_10' });
      assert.equal(sub.success, true);
      assert.equal(getWallet(u.uid).risk_floor, 'repeat');
      assert.equal(Number(getWallet(u.uid).disputed_debt_gems), 1500);
      const c = getCaseByOrder(ord.orderId);
      const w = await adminCall('admin_refund_decide', { case_id: c.case_id, action: 'waive_system_fault', reason: 'Confirmed delivery bug', revision: c.revision, request_id: 'adm_waive_g09_10' });
      assert.equal(w.success, true);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
      assert.equal(getWallet(u.uid).risk_floor, 'none');
    });

    await runCase('RF-G09-11', 'G09_GEM_LEDGER_MATH', async () => {
      // Mistaken revoke reversal restores wallet gems & clears void tombstone without double-mailing
      const u = await makeUser('g09-rev'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g09-rev-1', uid: u.uid, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g09-rev-lot', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const c = getCaseByOrder(ord.orderId);
      const rev = await adminCall('admin_refund_decide', { case_id: c.case_id, action: 'reverse_mistaken_revoke', reason: 'Provider confirmed valid order', revision: c.revision, request_id: 'adm_rev_g09_11' });
      assert.equal(rev.success, true);
      assert.equal(Number(getWallet(u.uid).paid_gems), 1000);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
    });

    await runCase('RF-G09-12', 'G09_GEM_LEDGER_MATH', async () => {
      // Large debt waive requires second approver != actor
      const u = await makeUser('g09-2app'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g09-2app-1', uid: u.uid, gems: 15000 });
      insertWalletAndLot({ uid: u.uid, debt: 15000, tier: 'large_first', floor: 'large_first', grantId: 'g09-2a-lot', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 15000, remaining: 0, spent: 15000 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,status,mode_applied) VALUES('RFC-2APP-1','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack',15000,15000,'open_debt','enforce');`);
      const c = getCaseByOrder(ord.orderId);
      const fail1 = await adminCall('admin_refund_decide', { case_id: c.case_id, action: 'waive_system_fault', reason: 'Large waive no 2nd approver', revision: c.revision, request_id: 'adm_2a_f1' });
      assert.equal(fail1.reason, 'SECOND_APPROVER_REQUIRED');
      const ok2 = await adminCall('admin_refund_decide', { case_id: c.case_id, action: 'waive_system_fault', reason: 'Large waive approved by 2', revision: c.revision, request_id: 'adm_2a_ok', second_approver_id: '00000000-0000-0000-0000-000000000999' });
      assert.equal(ok2.success, true);
    });

    await runCase('RF-G09-13', 'G09_GEM_LEDGER_MATH', async () => {
      // P0-04 proof: in mode='observe', full revoke records shadow ledger/case ONLY with ZERO mutation to legacy tables!
      const pv = await setActivePolicy({ ...defaultEnforce, mode: 'observe' });
      const u = await makeUser('g09-obs-zero'); seedChar(u.uid, 's001', 1, 2000);
      const ord = createOrderAndGrant({ orderId: 'g09-obs-13', uid: u.uid, productId: 'growth_fund', gems: 200, dailyPackDays: 30 });
      const futureMs = Date.now() + 86400000 * 20;
      const mailKey = `s001:g1:m_${'f'.repeat(48)}`;
      sql(`
        UPDATE monetization_purchases SET granted_seconds=2592000 WHERE purchase_order_id='${ord.orderId}';
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id)
          VALUES('${u.uid}','s001',1,NOW()+INTERVAL '30 days','google_play','growth_fund');
        UPDATE storage SET value = jsonb_set(value, '{daily_packs}', '{"growth_fund":{"grant_id":"${ord.tokenHash}","expires_at_ms":${futureMs}}}'::jsonb)
          WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';
        INSERT INTO storage(collection,key,user_id,value,version,read,write)
          VALUES('player_mail','${mailKey}','${u.uid}','{"source_id":"growth_fund:${ord.tokenHash}:1","attachments":[{"type":"resource","id":"gems","amount":200}],"expires_at_ms":${futureMs}}','v1',0,0);
      `);
      const beforeNoAds = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s001' AND target_generation=1;`));
      const rv = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(rv.result.mode, 'observe');
      assert.equal(rv.result.unclaimed_cancelled_gems, 200);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
      assert.equal(sql(`SELECT status FROM monetization_purchases WHERE purchase_order_id='${ord.orderId}';`), 'verified');
      assert.equal(Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s001' AND target_generation=1;`)), beforeNoAds);
      assert.equal(Number(sql(`SELECT (value->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_mail' AND key='${mailKey}';`)), futureMs);
      assert.equal(Number(sql(`SELECT (value->'daily_packs'->'growth_fund'->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), futureMs);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 2000);
      await setActivePolicy(defaultEnforce, pv + 1);
    });

    // ===================== G10: Sai server / generation / liên kết tài khoản (10 distinct scenarios) =====================
    await runCase('RF-G10-01', 'G10_SCOPE_AND_LINK', async () => {
      // Debt on s001:g1 does NOT spill to s002:g1
      const u = await makeUser('g10-01');
      seedChar(u.uid, 's001', 1, 0); seedChar(u.uid, 's002', 1, 500);
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 1, debt: 3000, tier: 'repeat', floor: 'repeat', grantId: 'g10-01-s1', gross: 3000, remaining: 0, spent: 3000 });
      const st2 = await u.call('get_refund_status', { server_id: 's002', generation: 1 });
      assert.equal(st2.success, true); assert.equal(Number(st2.data.wallet.refund_debt_gems), 0);
    });

    await runCase('RF-G10-02', 'G10_SCOPE_AND_LINK', async () => {
      // Debt on s001:g1 does NOT spill to s001:g2 (same server, different generation)
      const u = await makeUser('g10-02');
      seedChar(u.uid, 's001', 1, 0); seedChar(u.uid, 's001', 2, 700);
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 1, debt: 2500, tier: 'repeat', floor: 'repeat', grantId: 'g10-02-g1', gross: 2500, remaining: 0, spent: 2500 });
      sql(`UPDATE game_servers SET generation=2 WHERE server_id='s001'; UPDATE player_characters SET generation=2 WHERE account_id='${u.uid}' AND server_id='s001';`);
      try {
        const stG2 = await u.call('get_refund_status', { server_id: 's001', generation: 2 });
        assert.equal(stG2.success, true, JSON.stringify(stG2)); assert.equal(Number(stG2.data.wallet.refund_debt_gems), 0);
      } finally {
        sql(`UPDATE game_servers SET generation=1 WHERE server_id='s001';`);
      }
    });

    await runCase('RF-G10-03', 'G10_SCOPE_AND_LINK', async () => {
      // Repeat spend-lock on s001:g1 blocks s001:g1 while s002:g1 remains unlocked
      const ver = Number(sql(`SELECT MAX(version) FROM public.refund_policy_versions;`)) + 1;
      await setActivePolicy({ ...defaultEnforce, first_reward_bps: 5000, repeat_reward_bps: 0, lock_repeat_gem_spend: true, legal_spend_lock_approved: true }, ver);
      const u = await makeUser('g10-03');
      seedChar(u.uid, 's001', 1, 1000); seedChar(u.uid, 's002', 1, 1000);
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 1, free: 1000, debt: 4000, tier: 'repeat', floor: 'repeat', grantId: 'g10-03-s1', lotKind: 'free', gross: 1000, remaining: 1000, policyVer: ver });
      insertWalletAndLot({ uid: u.uid, serverId: 's002', gen: 1, free: 1000, debt: 0, tier: 'none', floor: 'none', grantId: 'g10-03-s2', lotKind: 'free', gross: 1000, remaining: 1000, policyVer: ver });
      const sp1 = await u.call('spend_resource', { server_id: 's001', generation: 1, resource_id: 'gems', amount: 100 });
      const sp2 = await u.call('spend_resource', { server_id: 's002', generation: 1, resource_id: 'gems', amount: 100 });
      const st2 = await u.call('get_refund_status', { server_id: 's002', generation: 1 });
      assert.equal(sp1.reason, 'REFUND_DEBT_SPEND_LOCKED', JSON.stringify(sp1));
      assert.notEqual(sp2.reason, 'REFUND_DEBT_SPEND_LOCKED', JSON.stringify(sp2));
      assert.equal(st2.success, true, JSON.stringify(st2));
      assert.equal(Boolean(st2.data.restrictions.gem_spend_locked), false);
      await setActivePolicy(defaultEnforce, ver + 1);
    });

    await runCase('RF-G10-04', 'G10_SCOPE_AND_LINK', async () => {
      // Repeat spend-lock on s001:g1 does NOT block spend_resource on s001:g2
      const ver = Number(sql(`SELECT MAX(version) FROM public.refund_policy_versions;`)) + 1;
      await setActivePolicy({ ...defaultEnforce, first_reward_bps: 5000, repeat_reward_bps: 0, lock_repeat_gem_spend: true, legal_spend_lock_approved: true }, ver);
      const u = await makeUser('g10-04');
      seedChar(u.uid, 's001', 1, 1000); seedChar(u.uid, 's001', 2, 1000);
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 1, free: 1000, debt: 4000, tier: 'repeat', floor: 'repeat', grantId: 'g10-04-g1', lotKind: 'free', gross: 1000, remaining: 1000, policyVer: ver });
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 2, free: 1000, debt: 0, tier: 'none', floor: 'none', grantId: 'g10-04-g2', lotKind: 'free', gross: 1000, remaining: 1000, policyVer: ver });
      sql(`UPDATE game_servers SET generation=2 WHERE server_id='s001'; UPDATE player_characters SET generation=2 WHERE account_id='${u.uid}' AND server_id='s001';`);
      try {
        const spG2 = await u.call('spend_resource', { server_id: 's001', generation: 2, resource_id: 'gems', amount: 100 });
        const stG2 = await u.call('get_refund_status', { server_id: 's001', generation: 2 });
        assert.notEqual(spG2.reason, 'REFUND_DEBT_SPEND_LOCKED', JSON.stringify(spG2));
        assert.equal(stG2.success, true, JSON.stringify(stG2));
        assert.equal(Boolean(stG2.data.restrictions.gem_spend_locked), false);
      } finally {
        sql(`UPDATE game_servers SET generation=1 WHERE server_id='s001';`);
      }
      await setActivePolicy(defaultEnforce, ver + 1);
    });

    await runCase('RF-G10-05', 'G10_SCOPE_AND_LINK', async () => {
      // In enforce mode, revoking an order on s002:g1 cancels ONLY s002:g1 mail and leaves s001:g1 mail intact
      await setActivePolicy(defaultEnforce);
      const u = await makeUser('g10-05');
      seedChar(u.uid, 's001', 1, 0); seedChar(u.uid, 's002', 1, 0);
      const ordS2 = createOrderAndGrant({ orderId: 'g10-ord-s2', uid: u.uid, serverId: 's002', gen: 1, gems: 300 });
      const futureMs = Date.now() + 86400000 * 10;
      const kS1 = `s001:g1:m_${'d'.repeat(48)}`;
      const kS2 = `s002:g1:m_${'e'.repeat(48)}`;
      sql(`
        INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
          ('player_mail','${kS1}','${u.uid}','{"source_id":"purchase:${ordS2.tokenHash}","attachments":[{"type":"resource","id":"gems","amount":300}],"expires_at_ms":${futureMs}}','v1',0,0),
          ('player_mail','${kS2}','${u.uid}','{"source_id":"purchase:${ordS2.tokenHash}","attachments":[{"type":"resource","id":"gems","amount":300}],"expires_at_ms":${futureMs}}','v1',0,0);
      `);
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordS2.tokenHash, google_order_id: ordS2.gpa, refund_type: 1 });
      const s1Exp = Number(sql(`SELECT (value->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_mail' AND key='${kS1}';`));
      const s2Exp = Number(sql(`SELECT (value->>'expires_at_ms')::BIGINT FROM storage WHERE collection='player_mail' AND key='${kS2}';`));
      assert.equal(s1Exp, futureMs);
      assert.ok(s2Exp < futureMs);
    });

    await runCase('RF-G10-06', 'G10_SCOPE_AND_LINK', async () => {
      // In enforce mode, revoking No-Ads on s001:g1 leaves s002:g1 No-Ads untouched
      await setActivePolicy(defaultEnforce);
      const u = await makeUser('g10-06');
      seedChar(u.uid, 's001', 1, 0); seedChar(u.uid, 's002', 1, 0);
      const ordS1 = createOrderAndGrant({ orderId: 'g10-na-s1', uid: u.uid, serverId: 's001', gen: 1, productId: 'remove_ads_30d', gems: 0 });
      sql(`
        UPDATE monetization_purchases SET granted_seconds=2592000 WHERE purchase_order_id='${ordS1.orderId}';
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id) VALUES
          ('${u.uid}','s001',1,NOW()+INTERVAL '30 days','google_play','remove_ads_30d'),
          ('${u.uid}','s002',1,NOW()+INTERVAL '30 days','google_play','remove_ads_30d');
      `);
      const s2Before = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s002' AND target_generation=1;`));
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordS1.tokenHash, google_order_id: ordS1.gpa, refund_type: 1 });
      const s1After = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s001' AND target_generation=1;`));
      const s2After = Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${u.uid}' AND target_server_id='s002' AND target_generation=1;`));
      assert.ok(s1After < s2Before - 86400);
      assert.equal(s2After, s2Before);
    });

    await runCase('RF-G10-07', 'G10_SCOPE_AND_LINK', async () => {
      // Missing/invalid server_id or generation=0 returns SERVER_REQUIRED / SERVER_SCOPE_REQUIRED
      const u = await makeUser('g10-07');
      const r = await u.call('get_refund_status', { server_id: '', generation: 0 });
      assert.equal(r.success, false);
      assert.ok(r.reason === 'SERVER_REQUIRED' || r.reason === 'SERVER_SCOPE_REQUIRED', JSON.stringify(r));
    });

    await runCase('RF-G10-08', 'G10_SCOPE_AND_LINK', async () => {
      // submit_refund_appeal from s002:g1 targeting s001:g1 case rejected with SERVER_SCOPE_REQUIRED
      const u = await makeUser('g10-08');
      seedChar(u.uid, 's001', 1, 0); seedChar(u.uid, 's002', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g10-apl-s1', uid: u.uid, serverId: 's001', gen: 1, gems: 1000 });
      insertWalletAndLot({ uid: u.uid, serverId: 's001', gen: 1, debt: 1000, grantId: 'g10-08-lot', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 0, spent: 1000 });
      sql(`INSERT INTO public.refund_cases(case_id,user_id,original_user_id,target_server_id,target_generation,purchase_order_id,google_order_id,token_hash,product_id,debt_created_gems,unpaid_debt_gems,status,mode_applied) VALUES('RFC-G10-08','${u.uid}','${u.uid}','s001',1,'${ord.orderId}','${ord.gpa}','${ord.tokenHash}','gem_test_pack',1000,1000,'open_debt','enforce');`);
      const r = await u.call('submit_refund_appeal', { server_id: 's002', generation: 1, case_id: 'RFC-G10-08', reason: 'Cross server appeal attempt', request_id: 'apl_cross_g10_08' });
      assert.equal(r.success, false);
      assert.ok(r.reason === 'SERVER_SCOPE_REQUIRED' || r.reason === 'CASE_NOT_FOUND', `unexpected reason: ${r.reason}`);
    });

    await runCase('RF-G10-09', 'G10_SCOPE_AND_LINK', async () => {
      // Non-overlapping account link transfer preserves debt/lots on winner without losing scope (leaves historic gem_ledger immutable)
      const loser = await makeUser('g10-09-l'); const winner = await makeUser('g10-09-w');
      seedChar(loser.uid, 's002', 1, 0);
      insertWalletAndLot({ uid: loser.uid, serverId: 's002', gen: 1, debt: 1200, tier: 'first', floor: 'first', grantId: 'g10-09-tr', gross: 1200, remaining: 0, spent: 1200, skipLedger: true });
      sql(`
        INSERT INTO account_link_state(user_id,status,merged_into) VALUES('${loser.uid}','archived','${winner.uid}') ON CONFLICT (user_id) DO UPDATE SET merged_into='${winner.uid}';
        SELECT public.c271_transfer_account_refund_state('${randomUUID()}'::uuid,'${winner.uid}','${loser.uid}');
      `);
      assert.equal(Number(getWallet(winner.uid, 's002', 1).refund_debt_gems), 1200);
      assert.equal(sql(`SELECT public.c271_resolve_current_owner('${loser.uid}');`), winner.uid);
      // Seed matching ledger for transferred winner row so global integrity check covers it cleanly
      sql(`INSERT INTO public.gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,asset_id,entry_type,delta_paid,delta_free,delta_debt,paid_after,free_after,debt_after,mode,policy_version,actor)
           VALUES('opening_fixture:${winner.uid}:s002:g1',1,'${winner.uid}','s002',1,'gems','opening_fixture',0,0,1200,0,0,1200,'observe',1,'fixture');`);
    });

    await runCase('RF-G10-10', 'G10_SCOPE_AND_LINK', async () => {
      // Overlapping account link transfer MUST reject with REFUND_WALLET_SERVER_CONFLICT
      const loser = await makeUser('g10-10-l'); const winner = await makeUser('g10-10-w');
      seedChar(loser.uid, 's001', 1, 0); seedChar(winner.uid, 's001', 1, 0);
      insertWalletAndLot({ uid: loser.uid, serverId: 's001', gen: 1, debt: 500, tier: 'first', floor: 'first', grantId: 'g10-10-l', gross: 500, remaining: 0, spent: 500 });
      insertWalletAndLot({ uid: winner.uid, serverId: 's001', gen: 1, debt: 200, tier: 'first', floor: 'first', grantId: 'g10-10-w', gross: 200, remaining: 0, spent: 200 });
      assert.throws(() => sql(`SELECT public.c271_transfer_account_refund_state('${randomUUID()}'::uuid,'${winner.uid}','${loser.uid}');`), /REFUND_WALLET_SERVER_CONFLICT/);
    });

    // ===================== Bonus: GPA Backfill Verification (2 cases) =====================
    await runCase('RF-GPA-01', 'GPA_BACKFILL', async () => {
      const u = await makeUser('gpa-01'); seedChar(u.uid, 's001', 1, 0);
      const rawTok = `raw-gpa-tok-01-${'z'.repeat(16)}`;
      const validGpa = 'GPA.9100-0000-0000-00001';
      sql(`
        INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,transaction_id,purchase_token_hash,target_server_id,target_generation)
        VALUES('gpa-ord-01','${u.uid}','gem_test_pack','fulfilled','CLOSED','[]'::jsonb,'consumable',100,'production','android','gem_test_pack','${rawTok}','${sha256(rawTok)}','s001',1);
        INSERT INTO payment_financial_records(purchase_order_id,google_order_id,currency,original_amount)
        VALUES('gpa-ord-01','${validGpa}','VND',49000);
      `);
      const dry = JSON.parse(sql(`SELECT public.c271_reconcile_verified_gpa_ids(true,'test')::text;`));
      assert.ok(dry.candidates >= 1);
      const appRes = JSON.parse(sql(`SELECT public.c271_reconcile_verified_gpa_ids(false,'test')::text;`));
      assert.ok(appRes.updated_orders >= 1);
      assert.equal(sql(`SELECT transaction_id FROM monetization_purchase_orders WHERE id='gpa-ord-01';`), validGpa);
    });

    await runCase('RF-GPA-02', 'GPA_BACKFILL', async () => {
      // Duplicate GPA conflict between two raw token orders via purchase.raw_response is skipped safely
      const u = await makeUser('gpa-02'); seedChar(u.uid, 's001', 1, 0);
      const dupGpa = 'GPA.9100-0000-0000-99999';
      for (const k of ['a', 'b']) {
        const tok = `raw-gpa-dup-${k}-${'q'.repeat(16)}`;
        sql(`
          INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,transaction_id,purchase_token_hash,target_server_id,target_generation)
          VALUES('gpa-dup-${k}','${u.uid}','gem_test_pack','fulfilled','CLOSED','[]'::jsonb,'consumable',100,'production','android','gem_test_pack','${tok}','${sha256(tok)}','s001',1);
          INSERT INTO purchase(user_id,store,product_id,transaction_id,raw_response,environment)
          VALUES('${u.uid}',1,'gem_test_pack','${tok}','{"orderId":"${dupGpa}"}'::jsonb,1);
        `);
      }
      const dry = JSON.parse(sql(`SELECT public.c271_reconcile_verified_gpa_ids(true,'test')::text;`));
      assert.equal(dry.candidates, 0);
    });

    // ===================== G11: P0-05 / P0-06 / P0-07 Asset Integrity Regressions (10 distinct cases) =====================
    await runCase('RF-G11-01', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-05: Order with verified_quantity=4 and NO pre-existing refund_cases; revoke 1 -> original_order_qty=4, debt=1000
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' });
      const u = await makeUser('g11-01'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-01', uid: u.uid, gems: 4000, qty: 4 });
      insertWalletAndLot({ uid: u.uid, grantId: 'g11-lot-01', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      assert.equal(getCaseByOrder(ord.orderId), null);
      const r = await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(r.results[0].applied_delta_qty, 1);
      assert.equal(getCaseByOrder(ord.orderId).original_order_qty, 4);
      assert.equal(getCaseByOrder(ord.orderId).applied_revoked_qty, 1);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 1000);
    });

    await runCase('RF-G11-02', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-05: verified_quantity=NULL, quantity=4 resolved from purchase.raw_response; full revoke -> debt=4000
      const u = await makeUser('g11-02'); seedChar(u.uid, 's001', 1, 0);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-02', uid: u.uid, gems: 4000, qty: null });
      sql(`INSERT INTO purchase(user_id,store,product_id,transaction_id,raw_response,environment) VALUES('${u.uid}',1,'gem_test_pack','${ord.gpa}','{"orderId":"${ord.gpa}","quantity":4}'::jsonb,1);`);
      insertWalletAndLot({ uid: u.uid, grantId: 'g11-lot-02', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 4000, remaining: 0, spent: 4000 });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.applied_delta_qty, 4);
      assert.equal(getCaseByOrder(ord.orderId).original_order_qty, 4);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 4000);
    });

    await runCase('RF-G11-03', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-05: Unknown original quantity -> review_required (UNKNOWN_ORIGINAL_QTY_REVIEW), 0 wallet/debt change
      const u = await makeUser('g11-03'); seedChar(u.uid, 's001', 1, 1000);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-03', uid: u.uid, gems: 1000, qty: null });
      insertWalletAndLot({ uid: u.uid, paid: 1000, grantId: 'g11-lot-03', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 1000, remaining: 1000 });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.review_required, true);
      assert.equal(r.result.reason, 'UNKNOWN_ORIGINAL_QTY_REVIEW');
      assert.equal(Number(getWallet(u.uid).paid_gems), 1000);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 0);
    });

    for (const [id, mode, partial] of [['11','observe',false],['12','enforce',false],['13','enforce',true]]) {
      await runCase('RF-G11-' + id, 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
        await setActivePolicy({ ...defaultEnforce, mode });
        const u = await makeUser('pending-null-' + id);
        const ord = createOrderAndGrant({orderId:'pending-null-' + id, uid:u.uid, status:'pending', qty:null});
        const r = await refundBridge({action:'record_rtdn_void', environment:'production', token_hash:ord.tokenHash, google_order_id:ord.gpa, refund_type:partial ? 2 : 1});
        const blocked = mode === 'enforce' && !partial;
        if (partial) assert.equal(r.result.review_required, true);
        else assert.equal(r.result.pre_grant_blocked, blocked);
        assert.equal(sql(`SELECT status FROM monetization_purchase_orders WHERE id='${ord.orderId}'`), blocked ? 'cancelled' : 'pending');
        assert.equal(Number(sql(`SELECT count(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}'`)), Number(blocked));
      });
    }
    for (const matched of [true,false]) {
      await runCase(matched ? 'RF-G11-14' : 'RF-G11-15', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
        await setActivePolicy({ ...defaultEnforce, mode:'observe' });
        const u = await makeUser('legacy-bind-' + matched);
        seedChar(u.uid,'s001',1,0);
        const ord = createOrderAndGrant({orderId:'legacy-bind-' + matched,uid:u.uid,qty:null,gems:500});
        insertWalletAndLot({uid:u.uid,grantId:'lot-'+ord.orderId,orderId:ord.orderId,tokenHash:ord.tokenHash,gross:500,remaining:0,spent:500});
        sql(`INSERT INTO purchase(user_id,store,product_id,transaction_id,raw_response,environment) VALUES('${u.uid}',1,'gem_test_pack','${ord.gpa}','{"kind":"androidpublisher#productPurchase","orderId":"${ord.gpa}","obfuscatedExternalProfileId":"${matched ? ord.orderId : 'wrong'}"}'::jsonb,1)`);
        const r = await refundBridge({action:'record_rtdn_void',environment:'production',token_hash:ord.tokenHash,google_order_id:ord.gpa,refund_type:1});
        assert.equal(r.result.applied_delta_qty, matched ? 1 : 0);
        if (!matched) assert.equal(r.result.reason,'UNKNOWN_ORIGINAL_QTY_REVIEW');
        assert.equal(Number(getWallet(u.uid).refund_debt_gems),matched ? 500 : 0);
      });
    }

    await runCase('RF-G11-04', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-06: enforce mode with wallet (500) > profile (100) -> WALLET_PROFILE_DRIFT_REVIEW, 0 mutations
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g11-04'); seedChar(u.uid, 's001', 1, 100);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-04', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, paid: 500, grantId: 'g11-lot-04', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 500, remaining: 500, policyVer: pv });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.review_required, true); assert.equal(r.result.reason, 'WALLET_PROFILE_DRIFT_REVIEW');
      assert.equal(Number(getWallet(u.uid).paid_gems), 500);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 100);
      // Align fixture profile before global enforce integrity gate
      sql(`UPDATE storage SET value=jsonb_set(value,'{resources,gems}','500'::jsonb) WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G11-05', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-06: enforce mode with wallet (500) < profile (900) -> WALLET_PROFILE_DRIFT_REVIEW, 0 mutations
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g11-05'); seedChar(u.uid, 's001', 1, 900);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-05', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, paid: 500, grantId: 'g11-lot-05', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 500, remaining: 500, policyVer: pv });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.review_required, true); assert.equal(r.result.reason, 'WALLET_PROFILE_DRIFT_REVIEW');
      assert.equal(Number(getWallet(u.uid).paid_gems), 500);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G11-06', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-06: enforce mode when player_profiles row does NOT exist -> PROFILE_MISSING_REVIEW, 0 mutations
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g11-06');
      sql(`INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${u.uid}','s001',1,'ready') ON CONFLICT DO NOTHING;`);
      const ord = createOrderAndGrant({ orderId: 'g11-ord-06', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, paid: 500, grantId: 'g11-lot-06', orderId: ord.orderId, tokenHash: ord.tokenHash, gross: 500, remaining: 500, policyVer: pv });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.review_required, true); assert.equal(r.result.reason, 'PROFILE_MISSING_REVIEW');
      assert.equal(Number(getWallet(u.uid).paid_gems), 500);
      assert.equal(Number(sql(`SELECT COUNT(*) FROM store_purchase_voids WHERE token_hash='${ord.tokenHash}';`)), 0);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G11-07', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-07: Legacy backfill when wallet ONLY has tracked paid_gems=1000 (0 legacy lots) -> 0 carved, debt=500, wallet=profile=1000
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g11-07'); seedChar(u.uid, 's001', 1, 1000);
      const ordX = createOrderAndGrant({ orderId: 'g11-ord-07x', uid: u.uid, gems: 1000 });
      const ordY = createOrderAndGrant({ orderId: 'g11-ord-07y', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, free: 0, grantId: 'g11-lot-07x', orderId: ordX.orderId, tokenHash: ordX.tokenHash, gross: 1000, remaining: 1000, policyVer: pv });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordY.tokenHash, google_order_id: ordY.gpa, refund_type: 1 });
      assert.equal(r.result.reclaimed_wallet_gems, 0);
      assert.equal(r.result.debt_created_gems, 500);
      assert.equal(Number(getWallet(u.uid).paid_gems), 1000);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 500);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 1000);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G11-08', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // P0-07: Legacy backfill with paid=1000 + legacy free=300 (profile=1300) -> carves ONLY 300 legacy, debt=200, wallet=profile=1000
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g11-08'); seedChar(u.uid, 's001', 1, 1300);
      const ordX = createOrderAndGrant({ orderId: 'g11-ord-08x', uid: u.uid, gems: 1000 });
      const ordY = createOrderAndGrant({ orderId: 'g11-ord-08y', uid: u.uid, gems: 500 });
      insertWalletAndLot({ uid: u.uid, paid: 1000, free: 300, grantId: 'g11-lot-08x', orderId: ordX.orderId, tokenHash: ordX.tokenHash, gross: 1000, remaining: 1000, policyVer: pv });
      sql(`INSERT INTO public.gem_lots(user_id,original_user_id,target_server_id,target_generation,asset_id,grant_id,lot_kind,source,gross_qty,remaining_qty,entitled_at_ms) VALUES('${u.uid}','${u.uid}','s001',1,'gems','g11-leg-08','legacy','opening',300,300,${Date.now()});`);
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ordY.tokenHash, google_order_id: ordY.gpa, refund_type: 1 });
      assert.equal(r.result.reclaimed_wallet_gems, 300);
      assert.equal(r.result.debt_created_gems, 200);
      assert.equal(Number(getWallet(u.uid).paid_gems), 1000);
      assert.equal(Number(getWallet(u.uid).free_gems), 0);
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 200);
      assert.equal(Number(sql(`SELECT (value->'resources'->>'gems')::BIGINT FROM storage WHERE collection='player_profiles' AND user_id='${u.uid}' AND key='s001:g1:main';`)), 1000);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G11-09', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // Integrity report catches wallet_state with balance > 0 and 0 gem_ledger rows (proves LEFT JOIN gate!)
      const u = await makeUser('g11-09'); seedChar(u.uid, 's001', 1, 500);
      insertWalletAndLot({ uid: u.uid, paid: 500, skipLedger: true });
      const rep = JSON.parse(sql(`SELECT public.c271_reconcile_integrity_report()::text;`));
      assert.ok(rep.wallets_missing_ledger >= 1);
      assert.equal(rep.clean, false);
      sql(`DELETE FROM public.wallet_state WHERE user_id='${u.uid}';`);
    });

    await runCase('RF-G11-10', 'G11_ASSET_INTEGRITY_REGRESSION', async () => {
      // Integrity report catches wallet_state with refund_debt_gems > 0 and 0 refund_cases rows (proves FULL OUTER JOIN gate!)
      const u = await makeUser('g11-10'); seedChar(u.uid, 's001', 1, 0);
      insertWalletAndLot({ uid: u.uid, debt: 700, skipAutoCase: true });
      const rep = JSON.parse(sql(`SELECT public.c271_reconcile_integrity_report()::text;`));
      assert.ok(rep.wallets_debt_missing_case >= 1);
      assert.equal(rep.clean, false);
      sql(`DELETE FROM public.gem_ledger WHERE user_id='${u.uid}'; DELETE FROM public.wallet_state WHERE user_id='${u.uid}';`);
    });

    // ===================== G13: Multi-Asset Debt (Gold & Stackable Items) =====================
    const seedMultiChar = (uid, sid, gen, gems, gold, items = []) => {
      seedChar(uid, sid, gen, gems);
      const pKey = `${sid}:g${gen}:main`;
      const iKey = `${sid}:g${gen}:items`;
      sql(`
        UPDATE storage SET value = jsonb_set(value, '{resources,gold}', to_jsonb(${Math.max(0, gold)}::bigint), true)
         WHERE collection='player_profiles' AND user_id='${uid}' AND key='${pKey}';
        UPDATE storage SET value = '${JSON.stringify({ items }).replace(/'/g, "''")}'::jsonb
         WHERE collection='player_inventory' AND user_id='${uid}' AND key='${iKey}';
      `);
    };
    const createMultiOrder = ({ orderId, uid, sid = 's001', gen = 1, rewards, qty = 1 }) => {
      const tokenHash = sha256('tok:' + orderId);
      const gpa = `GPA.3350-${Math.floor(1000 + Math.random() * 8999)}-${Math.floor(1000 + Math.random() * 8999)}-${Math.floor(10000 + Math.random() * 89999)}`;
      sql(`
        INSERT INTO game_store_products(product_id,pack_id,display_name,active)
        VALUES('starter_pack','starter_pack','starter_pack',TRUE) ON CONFLICT DO NOTHING;
        INSERT INTO monetization_purchase_orders
          (id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,
           platform,store_product_id,transaction_id,purchase_token_hash,target_server_id,target_generation,
           is_test_purchase,accounting_class,fulfilled_at,verified_quantity)
        VALUES
          ('${orderId}','${uid}','starter_pack','fulfilled','CLOSED','${JSON.stringify(rewards).replace(/'/g, "''")}'::jsonb,
           'consumable',100,'production','android','starter_pack','${gpa}','${tokenHash}','${sid}',${gen},
           FALSE,'commercial',NOW(),${qty});
        INSERT INTO monetization_purchases
          (request_id,user_id,platform,product_id,purchase_token_hash,order_id,status,granted_seconds,
           purchased_at,verified_at,purchase_order_id,target_server_id,target_generation)
        VALUES
          ('${orderId}','${uid}','android','starter_pack','${tokenHash}','${gpa}','verified',0,
           NOW(),NOW(),'${orderId}','${sid}',${gen})
        ON CONFLICT DO NOTHING;
      `);
      return { orderId, tokenHash, gpa };
    };
    const readGold = (uid, sid = 's001', gen = 1) => Number(sql(`SELECT COALESCE((value->'resources'->>'gold')::BIGINT, 0) FROM storage WHERE collection='player_profiles' AND user_id='${uid}' AND key='${sid}:g${gen}:main';`));
    const readItemQty = (uid, itemId, sid = 's001', gen = 1) => Number(sql(`SELECT COALESCE(SUM((e->>'quantity')::BIGINT), 0) FROM storage, jsonb_array_elements(COALESCE(value->'items','[]'::jsonb)) e WHERE collection='player_inventory' AND user_id='${uid}' AND key='${sid}:g${gen}:items' AND e->>'item_id'='${itemId}';`));
    const readAssetDebt = (uid, assetType, assetId, sid = 's001', gen = 1) => Number(sql(`SELECT COALESCE((SELECT debt_qty FROM public.asset_debt_state WHERE user_id='${uid}' AND target_server_id='${sid}' AND target_generation=${gen} AND asset_type='${assetType}' AND asset_id='${assetId}'), 0);`));
    const ensureTestItem = (id, displayName, stackable = true) => {
      sql(`INSERT INTO public.game_items(id, display_name, category, rarity, stackable, max_stack) VALUES('${id}', '${displayName}', 'material', 'rare', ${stackable}, 999) ON CONFLICT (id) DO NOTHING;`);
    };

    ensureTestItem('talisman_enhance_charm', 'Bùa Cường Hóa Pháp Bảo', true);
    ensureTestItem('campaign_sweep_ticket', 'Vé Càn Quét', true);

    await runCase('RF-G13-01', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-01');
      // Player spent ALL gold (0 left) and 3 of 5 charms (2 left); gems has 400 of 1000 left
      seedMultiChar(u.uid, 's001', 1, 400, 0, [{ item_id: 'talisman_enhance_charm', quantity: 2 }]);
      const ord = createMultiOrder({
        orderId: 'g13-ord-01', uid: u.uid, qty: 1,
        rewards: [
          { reward_type: 'currency', reward_id: 'gems', quantity: 1000 },
          { reward_type: 'currency', reward_id: 'gold', quantity: 50000 },
          { reward_type: 'item', reward_id: 'talisman_enhance_charm', quantity: 5 },
        ],
      });
      insertWalletAndLot({ uid: u.uid, paid: 0, free: 400, grantId: 'g13-leg-01', gross: 400, remaining: 400, policyVer: pv, lotKind: 'legacy' });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.status, 'open_debt');
      assert.equal(readGold(u.uid), 0, 'gold never negative');
      assert.equal(readItemQty(u.uid, 'talisman_enhance_charm'), 0, 'item reclaimed down to 0 floor');
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 50000, 'full gold shortfall becomes debt');
      assert.equal(readAssetDebt(u.uid, 'item', 'talisman_enhance_charm'), 3, 'exact 5-2=3 item shortfall becomes debt');
      assert.equal(Number(getWallet(u.uid).refund_debt_gems), 600);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-02', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-02');
      seedMultiChar(u.uid, 's001', 1, 0, 0, [{ item_id: 'talisman_enhance_charm', quantity: 1 }]);
      const ord = createMultiOrder({
        orderId: 'g13-ord-02', uid: u.uid, qty: 1,
        rewards: [{ reward_type: 'item', reward_id: 'talisman_enhance_charm', quantity: 4 }],
      });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.status, 'open_debt');
      assert.equal(readAssetDebt(u.uid, 'item', 'talisman_enhance_charm'), 3);
      // Future IAP grant of 5 charms -> 100% auto-offset repays 3 debt, net=2, case settles!
      const off = JSON.parse(sql(`SELECT public.c271_offset_asset_grant('${JSON.stringify({
        operation_id: 'g13-off-02', user_id: u.uid, server_id: 's001', generation: 1,
        asset_type: 'item', asset_id: 'talisman_enhance_charm', amount: 5, is_paid: true, source: 'purchase', actor: 'test',
      })}'::jsonb)::text;`));
      assert.equal(off.offset_amount, 3);
      assert.equal(off.net_amount, 2);
      assert.equal(off.enforce_deduct, 3);
      assert.equal(readAssetDebt(u.uid, 'item', 'talisman_enhance_charm'), 0);
      assert.equal(sql(`SELECT status FROM public.refund_cases WHERE case_id='${r.result.case_id}';`), 'settled');
      // Replay is idempotent
      const replay = JSON.parse(sql(`SELECT public.c271_offset_asset_grant('${JSON.stringify({
        operation_id: 'g13-off-02', user_id: u.uid, server_id: 's001', generation: 1,
        asset_type: 'item', asset_id: 'talisman_enhance_charm', amount: 5, is_paid: true, source: 'purchase', actor: 'test',
      })}'::jsonb)::text;`));
      assert.equal(replay.duplicated, true);
      assert.equal(replay.offset_amount, 3);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-03', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-03');
      seedMultiChar(u.uid, 's001', 1, 0, 10000);
      const ord = createMultiOrder({
        orderId: 'g13-ord-03', uid: u.uid, qty: 1,
        rewards: [{ reward_type: 'currency', reward_id: 'gold', quantity: 50000 }],
      });
      await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 40000);
      // Eligible quest reward 20000 gold -> 50% (10000) offset
      const qOff = JSON.parse(sql(`SELECT public.c271_offset_asset_grant('${JSON.stringify({
        operation_id: 'g13-off-03-q', user_id: u.uid, server_id: 's001', generation: 1,
        asset_type: 'currency', asset_id: 'gold', amount: 20000, is_paid: false, source: 'quest', actor: 'test',
      })}'::jsonb)::text;`));
      assert.equal(qOff.offset_amount, 10000);
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 30000);
      // Non-eligible admin_mail -> 0% offset
      const aOff = JSON.parse(sql(`SELECT public.c271_offset_asset_grant('${JSON.stringify({
        operation_id: 'g13-off-03-a', user_id: u.uid, server_id: 's001', generation: 1,
        asset_type: 'currency', asset_id: 'gold', amount: 20000, is_paid: false, source: 'admin_mail', actor: 'test',
      })}'::jsonb)::text;`));
      assert.equal(aOff.offset_amount, 0);
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 30000);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-04', 'G13_MULTI_ASSET_DEBT', async () => {
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' });
      const u = await makeUser('g13-04');
      seedMultiChar(u.uid, 's001', 1, 500, 12000, [{ item_id: 'campaign_sweep_ticket', quantity: 3 }]);
      const ord = createMultiOrder({
        orderId: 'g13-ord-04', uid: u.uid, qty: 1,
        rewards: [
          { reward_type: 'currency', reward_id: 'gold', quantity: 20000 },
          { reward_type: 'item', reward_id: 'campaign_sweep_ticket', quantity: 5 },
        ],
      });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.status, 'observed');
      // ZERO mutations to real profile or inventory in observe mode!
      assert.equal(readGold(u.uid), 12000, 'observe must NOT mutate gold');
      assert.equal(readItemQty(u.uid, 'campaign_sweep_ticket'), 3, 'observe must NOT mutate items');
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 8000, 'shadow debt tracked');
      assert.equal(readAssetDebt(u.uid, 'item', 'campaign_sweep_ticket'), 2, 'shadow item debt tracked');
    });

    await runCase('RF-G13-05', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-05');
      seedMultiChar(u.uid, 's001', 1, 0, 0, []);
      const ord = createMultiOrder({
        orderId: 'g13-ord-05', uid: u.uid, qty: 1,
        rewards: [
          { reward_type: 'currency', reward_id: 'gold', quantity: 30000 },
          { reward_type: 'item', reward_id: 'campaign_sweep_ticket', quantity: 10 },
        ],
      });
      const mailKey = `s001:g1:m_${sha256('purchase:' + ord.tokenHash).slice(0, 48)}`;
      const mailVal = {
        id: mailKey.split(':').pop(), source_id: 'purchase:' + ord.tokenHash, source_type: 'purchase',
        attachments: [
          { type: 'resource', id: 'gold', amount: 30000 },
          { type: 'item', id: 'campaign_sweep_ticket', amount: 10 },
        ],
        created_at_ms: Date.now(), expires_at_ms: Date.now() + 86400000, version: 1,
      };
      sql(`INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_mail','${mailKey}','${u.uid}','${JSON.stringify(mailVal)}'::jsonb,'v1',1,0);`);
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      assert.equal(r.result.status, 'settled');
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 0, 'unclaimed gold mail creates 0 debt');
      assert.equal(readAssetDebt(u.uid, 'item', 'campaign_sweep_ticket'), 0, 'unclaimed item mail creates 0 debt');
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-06', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-06');
      seedMultiChar(u.uid, 's001', 1, 0, 5000, [{ item_id: 'campaign_sweep_ticket', quantity: 3 }]);
      const ord = createMultiOrder({
        orderId: 'g13-ord-06', uid: u.uid, qty: 4,
        rewards: [
          { reward_type: 'currency', reward_id: 'gold', quantity: 40000 },
          { reward_type: 'item', reward_id: 'campaign_sweep_ticket', quantity: 8 },
        ],
      });
      // Revoke 1 of 4 (10000 gold, 2 tickets)
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 1 }] });
      assert.equal(readGold(u.uid), 0);
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 5000);
      assert.equal(readItemQty(u.uid, 'campaign_sweep_ticket'), 1);
      assert.equal(readAssetDebt(u.uid, 'item', 'campaign_sweep_ticket'), 0);
      // Now revoke full 4 of 4 (delta 3 -> 30000 gold, 6 tickets)
      await refundBridge({ action: 'record_voided_batch', environment: 'production', entries: [{ token_hash: ord.tokenHash, google_order_id: ord.gpa, voided_quantity: 4 }] });
      assert.equal(readGold(u.uid), 0);
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 35000);
      assert.equal(readItemQty(u.uid, 'campaign_sweep_ticket'), 0);
      assert.equal(readAssetDebt(u.uid, 'item', 'campaign_sweep_ticket'), 5);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-07', 'G13_MULTI_ASSET_DEBT', async () => {
      const pv = await setActivePolicy(defaultEnforce);
      const u = await makeUser('g13-07');
      seedMultiChar(u.uid, 's001', 1, 0, 2000, [{ item_id: 'talisman_enhance_charm', quantity: 2 }]);
      const ord = createMultiOrder({
        orderId: 'g13-ord-07', uid: u.uid, qty: 1,
        rewards: [
          { reward_type: 'currency', reward_id: 'gold', quantity: 10000 },
          { reward_type: 'item', reward_id: 'talisman_enhance_charm', quantity: 5 },
        ],
      });
      const r = await refundBridge({ action: 'record_rtdn_void', environment: 'production', token_hash: ord.tokenHash, google_order_id: ord.gpa, refund_type: 1 });
      const cid = r.result.case_id;
      const rev = Number(sql(`SELECT revision FROM public.refund_cases WHERE case_id='${cid}';`));
      assert.equal(readGold(u.uid), 0);
      assert.equal(readItemQty(u.uid, 'talisman_enhance_charm'), 0);
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 8000);
      assert.equal(readAssetDebt(u.uid, 'item', 'talisman_enhance_charm'), 3);
      // Admin reverses mistaken revoke -> restores reclaimed 2000 gold + 2 charms and zeroes debts!
      const dec = await adminCall('admin_refund_decide', {
        case_id: cid, action: 'reverse_mistaken_revoke', reason: 'Google reversed erroneous refund',
        revision: rev, request_id: 'req_g13_rev_07',
      });
      assert.equal(dec.success, true, JSON.stringify(dec));
      assert.equal(readGold(u.uid), 2000, 'reclaimed gold restored');
      assert.equal(readItemQty(u.uid, 'talisman_enhance_charm'), 2, 'reclaimed items restored');
      assert.equal(readAssetDebt(u.uid, 'currency', 'gold'), 0);
      assert.equal(readAssetDebt(u.uid, 'item', 'talisman_enhance_charm'), 0);
      await setActivePolicy({ ...defaultEnforce, mode: 'observe' }, pv + 1);
    });

    await runCase('RF-G13-08', 'G13_MULTI_ASSET_DEBT', async () => {
      const repClean = JSON.parse(sql(`SELECT public.c271_reconcile_integrity_report()::text;`));
      assert.equal(repClean.clean, true, JSON.stringify(repClean));
      assert.equal(repClean.negative_asset_debts, 0);
      assert.equal(repClean.asset_ledger_state_mismatches, 0);
      assert.equal(repClean.asset_debt_case_line_mismatches, 0);
      assert.equal(repClean.asset_case_line_conservation_violations, 0);
      // Inject orphan debt row to prove integrity report catches multi-asset drift!
      sql(`INSERT INTO public.asset_debt_state(user_id,target_server_id,target_generation,asset_type,asset_id,debt_qty) VALUES('orphan-u','s001',1,'currency','gold',999);`);
      const repBad = JSON.parse(sql(`SELECT public.c271_reconcile_integrity_report()::text;`));
      assert.equal(repBad.clean, false);
      assert.ok(repBad.asset_ledger_state_mismatches >= 1);
      assert.ok(repBad.asset_debt_case_line_mismatches >= 1);
      sql(`DELETE FROM public.asset_debt_state WHERE user_id='orphan-u';`);
    });

    // ===================== Full Integrity Reconciliation Gate (NO INNER JOIN blind spots) =====================
    const integrity = JSON.parse(sql(`SELECT public.c271_reconcile_integrity_report()::text;`));
    const mandatoryGroups = ['G01_LOST_RTDN', 'G02_DUP_OUT_OF_ORDER', 'G03_PARTIAL_THEN_FULL', 'G04_REFUND_NO_REVOKE', 'G05_CB_NO_ALLOC', 'G06_CB_DEADLINE', 'G07_POST_TIMEOUT', 'G08_RESTART_TWO_WORKERS', 'G09_GEM_LEDGER_MATH', 'G10_SCOPE_AND_LINK', 'G11_ASSET_INTEGRITY_REGRESSION'];
    const passed = results.filter((r) => r.pass).length;
    const failedList = results.filter((r) => !r.pass);
    const byGroup = {};
    for (const r of results) {
      if (!byGroup[r.group]) byGroup[r.group] = { pass: 0, fail: 0 };
      if (r.pass) byGroup[r.group].pass++;
      else byGroup[r.group].fail++;
    }
    const groupCoverageOk = mandatoryGroups.every((g) => byGroup[g] && byGroup[g].pass >= 10 && byGroup[g].fail === 0)
      && byGroup['G13_MULTI_ASSET_DEBT'] && byGroup['G13_MULTI_ASSET_DEBT'].pass === 8 && byGroup['G13_MULTI_ASSET_DEBT'].fail === 0;
    console.log(JSON.stringify({
      status: failedList.length === 0 && groupCoverageOk && integrity.clean === true ? 'PASS' : 'FAIL',
      total: results.length,
      passed,
      failed: failedList.length,
      by_group: byGroup,
      groupCoverageOk,
      integrity,
      failures: failedList,
    }, null, 2));
    assert.equal(groupCoverageOk, true, 'every mandatory group G01..G11 must have >= 10 passing cases');
    assert.equal(integrity.clean, true, `integrity violations detected: ${JSON.stringify(integrity)}`);
    assert.equal(failedList.length, 0, `${failedList.length} matrix case(s) failed`);
    assert.ok(results.length >= 120, 'matrix must have >= 120 cases');
  } finally {
    clearInterval(matrixKeepAlive);
    if (created.app) try { docker(['rm', '-f', app]); } catch {}
    if (created.pg) try { docker(['rm', '-f', pg]); } catch {}
    if (created.network) try { docker(['network', 'rm', network]); } catch {}
  }
})().catch((err) => {
  console.error('C271 MATRIX FAILED:', err);
  process.exit(1);
});
