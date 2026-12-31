import { createServer } from "node:http";
import { google } from "googleapis";
import { readFileSync } from "node:fs";
import { buildVerifier, integrityVerifier } from "./integrity.js";
import { syncFinancialBatch } from "./play_financials.js";
import { processAdmobCallback, ssvErrorReason, ssvErrorStatus } from "./admob_ssv.js";
import { verifyDirectPurchase, recoveryKey, enqueueReceipt, validatePushIdentity, enqueueNotification, recoverBatch, trackPendingPurchase, inspectJob, expireCheckouts } from "./purchase_recovery.js";
import { pollVoidedPurchases, computeBackoffWithJitter, classifyProviderError } from "./refund_reconciliation.js";

import { preparedStore } from './prepared_store.js';

const workerStatus = { lastBatch: 0, lastSweep: 0, lastPush: 0, lastVoidedPoll: 0, voidedPollFailures: 0, lastReviewSlaCheck: 0 };
const reviewSendEnabled = String(process.env.REVIEW_SEND_ENABLED || "false").toLowerCase() === "true";
const prepareDelivery=preparedStore(process.env);
const port = Number(process.env.PORT || 8080);
const appEnvironment = String(process.env.APP_ENVIRONMENT || "develop").toLowerCase() === "production"
  ? "production"
  : "develop";
const verifierSecret = process.env.MONETIZATION_VERIFIER_SECRET || "";
let integrityAuth;
const decodeIntegrity=async (packageName,token)=>{
  integrityAuth ??= new google.auth.GoogleAuth({scopes:["https://www.googleapis.com/auth/playintegrity"]});
  const client=await integrityAuth.getClient();
  const response=await client.request({
    url:"https://playintegrity.googleapis.com/v1/"+packageName+":decodeIntegrityToken",
    method:"POST",data:{integrity_token:token},timeout:2000,retry:false,
  });
  return response.data.tokenPayloadExternal;
};
const checkOrderIntegrity=integrityVerifier(process.env,decodeIntegrity);
const checkBuild=buildVerifier(process.env,decodeIntegrity,
  JSON.parse(readFileSync(new URL("./android-builds.json",import.meta.url),"utf8")));
const selectedNakamaUrl = appEnvironment === "production"
  ? process.env.NAKAMA_PRODUCTION_URL
  : process.env.NAKAMA_DEVELOP_URL;
const nakamaUrl = (selectedNakamaUrl || process.env.NAKAMA_URL || "http://localhost:7350").replace(/\/$/, "");
const nakamaHttpKey = process.env.NAKAMA_HTTP_KEY || "";
const admobRewardedUnitId = appEnvironment === "production"
  ? process.env.ADMOB_REWARDED_UNIT_ID_PRODUCTION || ""
  : process.env.ADMOB_REWARDED_UNIT_ID_DEVELOP || "";
const admobKeysUrl = "https://www.gstatic.com/admob/reward/verifier-keys.json";

let keyCache = { expiresAt: 0, keys: new Map() };

function json(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) });
  response.end(data);
}

async function readJson(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 131072) throw new Error('REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function authorize(request) {
  return Boolean(verifierSecret) && request.headers.authorization === `Bearer ${verifierSecret}`;
}

async function verifyPlayPurchase(body) {
  const expectedPackage = String(process.env.GOOGLE_PLAY_PACKAGE_NAME || "");
  if ((body.purchase_order_id || body.verification_only === true) && (!expectedPackage || String(body.package_name || "") !== expectedPackage)) return { verified: false };
  const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/androidpublisher"] });
  const publisher = google.androidpublisher({ version: "v3", auth });
  return verifyDirectPurchase({body,expectedPackage,publisher,
    key:recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY),
    bridge:payload=>callNakamaVerifierRpc('google_play_delivery',payload,6000)});
}

async function getAdmobKeys() {
  if (Date.now() < keyCache.expiresAt && keyCache.keys.size > 0) return keyCache.keys;
  const response = await fetch(admobKeysUrl, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Could not fetch AdMob verifier keys: ${response.status}`);
  const body = await response.json();
  const keys = new Map();
  for (const entry of body.keys || []) keys.set(String(entry.keyId), String(entry.pem || ""));
  keyCache = { expiresAt: Date.now() + 60 * 60 * 1000, keys };
  return keys;
}

async function confirmWithNakama(verified) {
  if (!nakamaHttpKey || !verifierSecret) throw new Error("Nakama verifier bridge is not configured");
  const response = await fetch(
    `${nakamaUrl}/v2/rpc/admob_ssv_confirm?http_key=${encodeURIComponent(nakamaHttpKey)}&unwrap=true`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...verified, verifier_secret: verifierSecret }),
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) throw new Error(`Nakama confirmation failed: ${response.status}`);
  const result = await response.json();
  if (result.success === false || result.status === "error") throw new Error("Nakama callback rejected; retry required");
  return result;
}

async function callNakamaVerifierRpc(rpcId, payload, timeoutMs=20000) {
  if (!nakamaHttpKey || !verifierSecret) throw new Error("Nakama verifier bridge is not configured");
  const response = await fetch(
    `${nakamaUrl}/v2/rpc/${encodeURIComponent(rpcId)}?http_key=${encodeURIComponent(nakamaHttpKey)}&unwrap=true`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, verifier_secret: verifierSecret }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!response.ok) throw new Error(`Nakama ${rpcId} failed: ${response.status}`);
  const result = await response.json();
  if (result.success === false || result.status === "error") throw new Error("Nakama callback rejected; retry required");
  return result;
}

async function processRtdn(request) {
  const audience = process.env.GOOGLE_PUBSUB_AUDIENCE || "";
  if (!audience) throw new Error("GOOGLE_PUBSUB_AUDIENCE is required");
  const authorization = request.headers.authorization || "";
  const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!idToken) throw new Error("Missing Pub/Sub OIDC token");
  const oauth = new google.auth.OAuth2();
  const ticket=await oauth.verifyIdToken({ idToken, audience });
  validatePushIdentity(ticket.getPayload(),process.env.GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL);

  const envelope = await readJson(request);
  const encoded = String(envelope?.message?.data || "");
  const notification = JSON.parse(Buffer.from(encoded, "base64").toString("utf8") || "{}");
  const result=await enqueueNotification({
    notification,
    packageName:String(process.env.GOOGLE_PLAY_PACKAGE_NAME||''),
    environment:appEnvironment,
    key:recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY),
    bridge:payload=>callNakamaVerifierRpc('google_play_delivery',payload),
    refundBridge:payload=>callNakamaVerifierRpc('google_play_refund_sync',payload),
  });
  workerStatus.lastPush = Date.now();
  const notifKind = notification.testNotification
    ? 'test'
    : notification.pendingRefundReviewNotification
      ? 'pending_refund_review'
      : notification.oneTimeProductNotification
        ? 'one_time'
        : notification.voidedPurchaseNotification
          ? 'voided'
          : 'other';
  console.log(JSON.stringify({event:'google_play_rtdn_accepted',notification_type:notifKind,queued:Boolean(result?.queued||result?.recorded)}));
  return result;
}

const server = createServer(async (request, response) => {
  let route = "";
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    route = url.pathname;
    if (request.method === "GET" && url.pathname === "/health/payments") {
      if (!authorize(request)) return json(response, 403, {ok:false});
      const now = Date.now();
      const recovery = process.env.PURCHASE_RECOVERY_ENABLED === 'true' && now - workerStatus.lastBatch < 150000;
      const expiry = process.env.CHECKOUT_EXPIRY_SWEEP_ENABLED === 'true' && now - workerStatus.lastSweep < 360000;
      const pushConfigured = Boolean(process.env.GOOGLE_PUBSUB_AUDIENCE && process.env.GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL);
      const {stats} = await callNakamaVerifierRpc('google_play_delivery', {action:'health'}, 6000);
      let refundHealth = null;
      try {
        const rh = await callNakamaVerifierRpc('google_play_refund_sync', {action:'health'}, 6000);
        if (rh?.success) refundHealth = rh.health || null;
      } catch (_e) { /* Backward-compatible while Nakama upgrades */ }
      const ok = recovery && expiry && pushConfigured && Number(stats.oldest_paid_seconds) < 600 && !Number(stats.review_count);
      return json(response, ok ? 200 : 503, {
        ok,
        recovery,
        expiry,
        pushConfigured,
        review_send_enabled: reviewSendEnabled,
        refund_health: refundHealth,
        ...workerStatus,
        ...stats,
      });
    }
    if (request.method === "GET" && url.pathname === "/health") return json(response, 200, { ok: true });

    if (request.method === "POST" && route === "/internal/build-integrity") {
      if (!authorize(request)) return json(response,403,{error:"forbidden"});
      return json(response,200,await checkBuild(await readJson(request)));
    }
    if (request.method === "POST" && route === "/internal/order-integrity" && checkOrderIntegrity) {
      if (!authorize(request)) return json(response,403,{error:"forbidden"});
      const decision=await checkOrderIntegrity(await readJson(request));
      return json(response,200,{decision});
    }
    if (request.method === "POST" && url.pathname === "/google-play/verify") {
      if (!authorize(request)) return json(response, 403, { verified: false, error: "forbidden" });
      return json(response, 200, await verifyPlayPurchase(await readJson(request)));
    }

    if (request.method === "POST" && url.pathname === "/google-play/track-pending") {
      if (!authorize(request)) return json(response, 403, { verified: false, error: "forbidden" });
      const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/androidpublisher"] });
      const result = await trackPendingPurchase({
        body: await readJson(request),
        key: recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY),
        packageName: String(process.env.GOOGLE_PLAY_PACKAGE_NAME || ""),
        publisher: google.androidpublisher({ version: "v3", auth }),
        bridge: payload => callNakamaVerifierRpc("google_play_delivery", payload, 6000),
      });
      return json(response, 200, result);
    }

    if (request.method === "POST" && url.pathname === "/google-play/inspect") {
      if (!authorize(request)) return json(response, 403, { ok: false, error: "forbidden" });
      const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/androidpublisher"] });
      const result = await inspectJob({
        job: await readJson(request),
        key: recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY),
        packageName: String(process.env.GOOGLE_PLAY_PACKAGE_NAME || ""),
        publisher: google.androidpublisher({ version: "v3", auth }),
      });
      return json(response, 200, result);
    }

    if (request.method === "POST" && url.pathname === "/google-play/record-review") {
      if (!authorize(request)) return json(response, 403, { ok: false, error: "forbidden" });
      const body = await readJson(request);
      const token = String(body.purchase_token || "");
      const packageName = String(body.package_name || process.env.GOOGLE_PLAY_PACKAGE_NAME || "");
      if (!token || !packageName) return json(response, 400, { ok: false, error: "invalid_request" });
      const result = await enqueueReceipt({
        token,
        packageName,
        productId: String(body.product_id || ""),
        expectedOrderId: String(body.expected_order_id || ""),
        expectedUserId: String(body.expected_user_id || ""),
        key: recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY),
        bridge: payload => callNakamaVerifierRpc("google_play_delivery", payload),
        review: true,
        reviewCode: String(body.review_code || ""),
      });
      return json(response, 200, { ok: true, ...result });
    }

    if (request.method === "GET" && url.pathname === "/admob/ssv") {
      const result = await processAdmobCallback(request.url || "", {
        getKeys: getAdmobKeys,
        expectedAdUnit: admobRewardedUnitId,
        confirm: confirmWithNakama,
        onEvent: event => console.log(JSON.stringify({ event })),
      });
      return json(response, 200, result);
    }

    if (request.method === "POST" && url.pathname === "/google-play/rtdn") {
      await processRtdn(request);
      return json(response, 204, {});
    }

    return json(response, 404, { error: "not_found" });
  } catch (error) {
    if (route === "/admob/ssv") {
      const reason = ssvErrorReason(error);
      console.warn(JSON.stringify({ event: "admob_ssv_rejected", reason }));
      return json(response, ssvErrorStatus(error), { error: reason });
    }
    console.warn(JSON.stringify({event:'payment_bridge_request_failed',route}));
    return json(response, 503, { error: 'provider_or_bridge_unavailable' });
  }
});

async function runFinancialSync() {
  let retry = 300;
  try {
    const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/androidpublisher"] });
    const result = await syncFinancialBatch({
      publisher: google.androidpublisher({version:"v3",auth}),
      packageName: String(process.env.GOOGLE_PLAY_PACKAGE_NAME || ""),
      bridge: payload => callNakamaVerifierRpc("google_play_financial_sync", payload),
    });
    retry = Math.max(30, Math.min(86400, Number(result.retry_seconds) || 300));
    if (result.failed) console.warn("Financial sync has pending retries; no entitlement changed.");
  } catch (_error) { console.warn("Financial sync unavailable; retry scheduled."); }
  setTimeout(runFinancialSync, retry * 1000).unref();
}
server.listen(port, () => {
  console.log(`Monetization verifier listening on :${port} (review_send_enabled=${reviewSendEnabled})`);
  setTimeout(runFinancialSync, 5000).unref();
  setTimeout(runRecovery, 1000).unref();
  setTimeout(runCheckoutExpirySweep, 15000).unref();
  setTimeout(runVoidedPurchasesPoll, 20000).unref();
  setTimeout(runReviewSlaMonitor, 30000).unref();
});

async function runVoidedPurchasesPoll() {
  let nextDelayMs = 15 * 60 * 1000;
  try {
    if (process.env.VOIDED_PURCHASES_POLL_ENABLED !== 'true') return;
    const key = recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY);
    const packageName = String(process.env.GOOGLE_PLAY_PACKAGE_NAME || '');
    if (!packageName) return;
    const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
    const result = await pollVoidedPurchases({
      devStartMs: Number(process.env.DEV_VOIDED_START_MS || 0),
      packageName,
      environment: appEnvironment,
      key,
      publisher: google.androidpublisher({ version: 'v3', auth }),
      refundBridge: payload => callNakamaVerifierRpc('google_play_refund_sync', payload, 20000),
    });
    workerStatus.lastVoidedPoll = Date.now();
    workerStatus.voidedPollFailures = 0;
    if (result.window_gap) {
      console.warn(JSON.stringify({ event: 'voided_purchases_window_gap_alert', gap: result.window_gap }));
    }
  } catch (err) {
    workerStatus.voidedPollFailures += 1;
    const cls = classifyProviderError(err);
    console.warn(JSON.stringify({
      event: cls.kind === 'permission' ? 'voided_purchases_permission_alert' : 'voided_purchases_poll_retry',
      error_class: cls.kind,
      failures: workerStatus.voidedPollFailures,
    }));
    nextDelayMs = cls.kind === 'permission'
      ? 15 * 60 * 1000
      : computeBackoffWithJitter(workerStatus.voidedPollFailures, 15000, 15 * 60 * 1000);
  } finally {
    setTimeout(runVoidedPurchasesPoll, nextDelayMs).unref();
  }
}

async function runReviewSlaMonitor() {
  try {
    const res = await callNakamaVerifierRpc('google_play_refund_sync', {
      action: 'evaluate_review_sla',
      environment: appEnvironment,
      now_ms: Date.now(),
    }, 8000);
    workerStatus.lastReviewSlaCheck = Date.now();
    if (res?.alerts && (res.alerts.urgent_1h > 0 || res.alerts.warning_6h > 0 || res.alerts.missed_new > 0 || res.alerts.unknown > 0)) {
      console.warn(JSON.stringify({
        event: 'chargeback_review_sla_alert',
        review_send_enabled: reviewSendEnabled,
        alerts: res.alerts,
      }));
    }
  } catch (_e) {
    /* Non-fatal monitor tick */
  } finally {
    setTimeout(runReviewSlaMonitor, 60000).unref();
  }
}

async function runRecovery(){
  let delay = 10000;
  try{
    if(process.env.PURCHASE_RECOVERY_ENABLED!=='true')return;
    const key=recoveryKey(process.env.PURCHASE_RECOVERY_ENCRYPTION_KEY);
    const auth=new google.auth.GoogleAuth({scopes:['https://www.googleapis.com/auth/androidpublisher']});
    const batch = await recoverBatch({key,prepareDelivery,packageName:String(process.env.GOOGLE_PLAY_PACKAGE_NAME||''),publisher:google.androidpublisher({version:'v3',auth}),bridge:payload=>callNakamaVerifierRpc('google_play_delivery',payload)});
    workerStatus.lastBatch = Date.now();
    if (batch.jobs === 5) delay = 1000;
  }catch(err){console.warn('Payment recovery unavailable; durable jobs retained for retry:', err?.message || 'unknown');}
  finally{setTimeout(runRecovery,delay).unref();}
}

async function runCheckoutExpirySweep(){
  try{
    if(process.env.CHECKOUT_EXPIRY_SWEEP_ENABLED!=='true')return;
    await expireCheckouts({limit:100,bridge:payload=>callNakamaVerifierRpc('google_play_delivery',payload)});
    workerStatus.lastSweep = Date.now();
  }catch(_e){console.warn('Checkout expiry sweep unavailable; retry scheduled.');}
  finally{setTimeout(runCheckoutExpirySweep,300000).unref();}
}
