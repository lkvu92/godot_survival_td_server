import { createHash } from 'node:crypto';
import { openToken, sealToken, tokenHash } from './purchase_recovery.js';

export const CHARGEBACK_REFUND_REASON = 7;
export const REVIEW_PREFERENCES = ['DECLINE', 'APPROVE', 'NEUTRAL'];
export const VOIDED_MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const VOIDED_OVERLAP_MS = 24 * 60 * 60 * 1000;
export const REVIEW_DEADLINE_WINDOW_MS = 24 * 60 * 60 * 1000;

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function computeBackoffWithJitter(attempt, baseMs = 2000, maxMs = 300000, rng = Math.random) {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, Number(attempt) || 0)));
  const jitter = Math.floor(exp * 0.25 * rng());
  return Math.min(maxMs, exp + jitter);
}

export function classifyProviderError(error) {
  const status = Number(error?.code || error?.status || error?.response?.status || 0);
  const message = String(error?.message || '');
  if (status === 401 || status === 403 || /PERMISSION_DENIED|UNAUTHENTICATED|forbidden/i.test(message)) {
    return { kind: 'permission', retryable: false, status };
  }
  if (status === 429 || /RATE_LIMIT|QUOTA|RESOURCE_EXHAUSTED/i.test(message)) {
    return { kind: 'quota_429', retryable: true, status: status || 429 };
  }
  if (status >= 500 && status <= 599) {
    return { kind: 'server_5xx', retryable: true, status };
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|UND_ERR|socket hang up|timeout|aborted/i.test(message)) {
    return { kind: 'transport_ambiguous', retryable: true, ambiguousPost: true, status };
  }
  if (status >= 400 && status < 500) {
    return { kind: 'client_4xx', retryable: false, status };
  }
  return { kind: 'unknown_error', retryable: true, ambiguousPost: true, status };
}

export function parsePendingRefundReviewNotification({
  notification,
  packageName,
  environment = 'develop',
  key,
  receivedAtMs = Date.now(),
}) {
  if (!packageName || notification?.packageName !== packageName) {
    throw new Error('RTDN_PACKAGE_REJECTED');
  }
  const review = notification?.pendingRefundReviewNotification;
  if (!review || typeof review !== 'object') return null;

  const rawToken = String(review.pendingRefundToken || '');
  const googleOrderId = String(review.orderId || '').trim();
  if (!rawToken || rawToken.length < 8 || rawToken.length > 8000) {
    throw new Error('INVALID_PENDING_REFUND_TOKEN');
  }
  if (!googleOrderId || googleOrderId.length > 200) {
    throw new Error('INVALID_PENDING_REFUND_ORDER_ID');
  }

  const rawReason = review.refundReason;
  const numericReason = Number(rawReason);
  const isChargeback = numericReason === CHARGEBACK_REFUND_REASON || String(rawReason) === 'CHARGEBACK';
  const refundReasonCode = isChargeback ? CHARGEBACK_REFUND_REASON : (Number.isInteger(numericReason) ? numericReason : -1);
  const refundReasonLabel = isChargeback ? 'CHARGEBACK' : `UNKNOWN_REASON_${String(rawReason ?? 'UNSPECIFIED')}`;

  const rawEventTime = Number(notification.eventTimeMillis);
  const hasValidEventTime = Number.isFinite(rawEventTime) && rawEventTime > 946684800000;
  const skewMs = hasValidEventTime ? Math.abs(receivedAtMs - rawEventTime) : Number.POSITIVE_INFINITY;
  const timeAnomaly = !hasValidEventTime || rawEventTime > receivedAtMs + 10 * 60 * 1000 || receivedAtMs - rawEventTime > REVIEW_DEADLINE_WINDOW_MS;
  const baseEventMs = hasValidEventTime ? Math.min(rawEventTime, receivedAtMs + 60 * 1000) : receivedAtMs;
  const deadlineMs = baseEventMs + REVIEW_DEADLINE_WINDOW_MS;

  const sealed = sealToken(rawToken, key);
  return {
    package_name: packageName,
    environment: environment === 'production' ? 'production' : 'develop',
    pending_refund_token_hash: sealed.token_hash,
    encrypted_pending_token: sealed.encrypted_token,
    google_order_id: googleOrderId,
    refund_reason_code: refundReasonCode,
    refund_reason_label: refundReasonLabel,
    operator_escalation_required: !isChargeback || timeAnomaly,
    time_anomaly: timeAnomaly,
    skew_ms: Number.isFinite(skewMs) ? Math.round(skewMs) : null,
    event_time_ms: hasValidEventTime ? Math.trunc(rawEventTime) : null,
    first_received_at_ms: Math.trunc(receivedAtMs),
    deadline_at_ms: Math.trunc(deadlineMs),
    obfuscated_account_id: String(review.obfuscatedAccountId || ''),
    obfuscated_profile_id: String(review.obfuscatedProfileId || ''),
    notification_version: String(review.version || notification.version || '1.0'),
  };
}

export function evaluateReviewCaseSla(reviewCase, nowMs = Date.now()) {
  const status = String(reviewCase?.status || '');
  const deadlineMs = Number(reviewCase?.deadline_at_ms || Date.parse(reviewCase?.deadline_at || '') || 0);
  const remainingMs = deadlineMs - nowMs;
  if (['acknowledged', 'unknown'].includes(status)) {
    return { alert: status === 'unknown' ? 'unknown_outcome' : 'none', remaining_ms: remainingMs, expired: remainingMs <= 0 };
  }
  if (status === 'missed' || remainingMs <= 0) {
    return { alert: 'missed', remaining_ms: remainingMs, expired: true };
  }
  if (remainingMs <= 60 * 60 * 1000) {
    return { alert: 'urgent_1h', remaining_ms: remainingMs, expired: false };
  }
  if (remainingMs <= 6 * 60 * 60 * 1000) {
    return { alert: 'warning_6h', remaining_ms: remainingMs, expired: false };
  }
  if (remainingMs <= 12 * 60 * 60 * 1000) {
    return { alert: 'target_12h', remaining_ms: remainingMs, expired: false };
  }
  return { alert: 'normal', remaining_ms: remainingMs, expired: false };
}

export function buildReviewRefundSubmission({
  pendingRefundTokenHash,
  packageName,
  googleOrderId,
  refundPreference,
  sampleContentProvided,
  sampleEvidenceRef = '',
  hasVerifiedLotLedger = false,
  shareOptionalConsumption = false,
  consumptionPercentageMilliunits,
  consumptionUsageEvents,
}) {
  if (!/^[a-f0-9]{64}$/.test(String(pendingRefundTokenHash || ''))) {
    throw new Error('INVALID_PENDING_TOKEN_HASH');
  }
  if (!packageName || !googleOrderId) {
    throw new Error('MISSING_ORDER_BINDING');
  }
  if (!REVIEW_PREFERENCES.includes(String(refundPreference || ''))) {
    throw new Error('INVALID_REFUND_PREFERENCE');
  }
  if (typeof sampleContentProvided !== 'boolean') {
    throw new Error('SAMPLE_CONTENT_DECISION_REQUIRED');
  }
  if (!String(sampleEvidenceRef || '').trim() || String(sampleEvidenceRef).trim().length < 3) {
    throw new Error('SAMPLE_CONTENT_EVIDENCE_REQUIRED');
  }

  const frozenPayload = {
    refundPreference: String(refundPreference),
    sampleContentProvided,
  };

  if (consumptionPercentageMilliunits !== undefined && consumptionPercentageMilliunits !== null) {
    if (!hasVerifiedLotLedger || !shareOptionalConsumption) {
      throw new Error('UNVERIFIED_CONSUMPTION_PERCENTAGE_FORBIDDEN');
    }
    const milli = Number(consumptionPercentageMilliunits);
    if (!Number.isInteger(milli) || milli < 0 || milli > 100000) {
      throw new Error('INVALID_CONSUMPTION_PERCENTAGE_MILLIUNITS');
    }
    frozenPayload.consumptionPercentageMilliunits = milli;
  }

  if (consumptionUsageEvents !== undefined && consumptionUsageEvents !== null) {
    if (!hasVerifiedLotLedger || !shareOptionalConsumption) {
      throw new Error('UNVERIFIED_CONSUMPTION_EVENTS_FORBIDDEN');
    }
    if (!Array.isArray(consumptionUsageEvents) || consumptionUsageEvents.length === 0 || consumptionUsageEvents.length > 1000) {
      throw new Error('INVALID_CONSUMPTION_USAGE_EVENTS');
    }
    frozenPayload.consumptionUsageEvents = consumptionUsageEvents.map(ev => {
      if (!ev || typeof ev.consumptionTime !== 'string' || !Number.isFinite(Date.parse(ev.consumptionTime))) {
        throw new Error('INVALID_CONSUMPTION_EVENT_TIME');
      }
      const clean = { consumptionTime: ev.consumptionTime };
      if (ev.obfuscatedAccountId) clean.obfuscatedAccountId = String(ev.obfuscatedAccountId).slice(0, 128);
      if (ev.obfuscatedProfileId) clean.obfuscatedProfileId = String(ev.obfuscatedProfileId).slice(0, 128);
      if (ev.consumptionItemDescription) clean.consumptionItemDescription = String(ev.consumptionItemDescription).slice(0, 5000);
      return clean;
    });
  }

  const payloadSha256 = sha256Hex(canonicalJson({
    package_name: packageName,
    google_order_id: googleOrderId,
    pending_refund_token_hash: pendingRefundTokenHash,
    payload: frozenPayload,
  }));

  return {
    frozen_payload: frozenPayload,
    payload_sha256: payloadSha256,
    sample_evidence_ref: String(sampleEvidenceRef).trim(),
  };
}

export async function sendReviewRefundOutboxCase({
  caseId,
  actor = 'verifier-outbox',
  workerId = 'verifier-cli-outbox',
  reviewSendEnabled = false,
  mockMode = false,
  key,
  packageName,
  publisher,
  refundBridge,
  nowMs = Date.now(),
}) {
  if (!caseId) throw new Error('CASE_ID_REQUIRED');
  if (!mockMode && reviewSendEnabled !== true) {
    return {
      ok: false,
      sent: false,
      blocked_by_flag: true,
      reason: 'REVIEW_SEND_DISABLED',
      message: 'review_send_enabled=false prohibits real Google orders.reviewrefund POST calls.',
    };
  }

  if (mockMode) {
    const detail = await refundBridge({ action: 'inspect_review_case', case_id: caseId });
    if (!detail?.success || !detail?.case_record) throw new Error(detail?.reason || 'CASE_NOT_FOUND');
    const rec = detail.case_record;
    if (rec.status !== 'approved') throw new Error('CASE_NOT_APPROVED');
    const recomputed = sha256Hex(canonicalJson({
      package_name: rec.package_name,
      google_order_id: rec.google_order_id,
      pending_refund_token_hash: rec.pending_refund_token_hash,
      payload: rec.frozen_payload,
    }));
    if (recomputed !== rec.payload_sha256) throw new Error('FROZEN_PAYLOAD_HASH_MISMATCH');
    const token = openToken({ token_hash: rec.pending_refund_token_hash, encrypted_token: rec.encrypted_pending_token }, key);
    if (!token) throw new Error('TOKEN_OPEN_FAILED');
    return {
      ok: true,
      sent: false,
      mock: true,
      case_id: caseId,
      google_order_id: rec.google_order_id,
      payload_sha256: rec.payload_sha256,
      preview_body_without_token: rec.frozen_payload,
    };
  }

  const leasedRes = await refundBridge({
    action: 'lease_review_outbox',
    case_id: caseId,
    worker_id: workerId,
    actor,
    now_ms: nowMs,
  });
  if (!leasedRes?.success || !leasedRes?.leased) {
    return {
      ok: false,
      sent: false,
      reason: String(leasedRes?.reason || 'OUTBOX_LEASE_REJECTED'),
      status: String(leasedRes?.status || ''),
    };
  }

  const leased = leasedRes.case_record;
  if (leased.package_name !== packageName) {
    await refundBridge({
      action: 'complete_review_outbox',
      case_id: caseId,
      lease_id: leased.lease_id,
      outcome: 'retry_approved',
      error_code: 'PACKAGE_MISMATCH',
      actor,
    });
    throw new Error('RECOVERY_PACKAGE_MISMATCH');
  }

  let pendingRefundToken;
  try {
    const recomputed = sha256Hex(canonicalJson({
      package_name: leased.package_name,
      google_order_id: leased.google_order_id,
      pending_refund_token_hash: leased.pending_refund_token_hash,
      payload: leased.frozen_payload,
    }));
    if (recomputed !== leased.payload_sha256) throw new Error('FROZEN_PAYLOAD_HASH_MISMATCH');
    pendingRefundToken = openToken({
      token_hash: leased.pending_refund_token_hash,
      encrypted_token: leased.encrypted_pending_token,
    }, key);
  } catch (preSendErr) {
    await refundBridge({
      action: 'complete_review_outbox',
      case_id: caseId,
      lease_id: leased.lease_id,
      outcome: 'retry_approved',
      error_code: String(preSendErr?.message || 'PRE_SEND_VALIDATION_FAILED').slice(0, 80),
      actor,
    });
    throw preSendErr;
  }

  if (nowMs >= Number(leased.deadline_at_ms)) {
    await refundBridge({
      action: 'complete_review_outbox',
      case_id: caseId,
      lease_id: leased.lease_id,
      outcome: 'missed',
      error_code: 'DEADLINE_EXPIRED_BEFORE_POST',
      actor,
    });
    return { ok: false, sent: false, reason: 'DEADLINE_EXPIRED', status: 'missed' };
  }

  try {
    await publisher.orders.reviewrefund({
      packageName,
      orderId: leased.google_order_id,
      requestBody: {
        pendingRefundToken,
        ...leased.frozen_payload,
      },
    }, { timeout: 10000, retry: false });

    await refundBridge({
      action: 'complete_review_outbox',
      case_id: caseId,
      lease_id: leased.lease_id,
      outcome: 'acknowledged',
      actor,
    });
    return { ok: true, sent: true, status: 'acknowledged', case_id: caseId, payload_sha256: leased.payload_sha256 };
  } catch (postError) {
    const cls = classifyProviderError(postError);
    // Google records ONLY the first orders.reviewrefund call and returns 200 OK on later calls
    // while ignoring updates. Any timeout/5xx/ambiguous transport failure after POST initiation
    // MUST transition to 'unknown' and alert operators instead of blindly re-POSTing.
    const deterministicallyUnsent = cls.kind === 'permission' || cls.status === 400 || cls.status === 404 || cls.status === 429;
    const outcome = deterministicallyUnsent ? 'retry_approved' : 'unknown';
    await refundBridge({
      action: 'complete_review_outbox',
      case_id: caseId,
      lease_id: leased.lease_id,
      outcome,
      error_code: `${cls.kind.toUpperCase()}_${cls.status || 0}`,
      actor,
    });
    return {
      ok: false,
      sent: false,
      status: outcome === 'unknown' ? 'unknown' : 'approved',
      reason: outcome === 'unknown' ? 'POST_OUTCOME_UNKNOWN_ALERT' : cls.kind.toUpperCase(),
    };
  }
}

export async function pollVoidedPurchases({
  packageName,
  environment = 'develop',
  key,
  publisher,
  refundBridge,
  nowMs = Date.now(),
  maxPages = 50,
  devStartMs = 0,
}) {
  if (!packageName) throw new Error('PACKAGE_REQUIRED');
  const cpRes = await refundBridge({
    action: 'checkpoint_get',
    source: 'google_voided_purchases',
    package_name: packageName,
    environment,
  });
  const existingCheckpointMs = Number(cpRes?.checkpoint_ms || 0);
  const earliestAllowedMs = nowMs - VOIDED_MAX_WINDOW_MS + 60 * 1000;

  let startTimeMs;
  let windowGap = null;
  if (existingCheckpointMs <= 0) {
    startTimeMs = earliestAllowedMs;
  } else if (existingCheckpointMs - VOIDED_OVERLAP_MS < earliestAllowedMs) {
    startTimeMs = earliestAllowedMs;
    if (existingCheckpointMs < earliestAllowedMs) {
      windowGap = {
        gap_from_ms: existingCheckpointMs,
        gap_to_ms: earliestAllowedMs,
      };
    }
  } else {
    startTimeMs = existingCheckpointMs - VOIDED_OVERLAP_MS;
  }

  // A local sandbox can share a Play package with earlier, unrelated test sessions.
  // Clamp every overlapping window, never the production feed.
  if (environment === 'develop') {
    if (!Number.isSafeInteger(devStartMs) || devStartMs < 0 || devStartMs >= nowMs) {
      throw new Error('INVALID_DEV_VOIDED_START');
    }
    startTimeMs = Math.max(startTimeMs, devStartMs);
  }
  const endTimeMs = nowMs;
  let pageToken = undefined;
  let pagesFetched = 0;
  let itemsRecorded = 0;

  do {
    pagesFetched++;
    if (pagesFetched > maxPages) throw new Error('VOIDED_PAGINATION_LIMIT_EXCEEDED');
    const resp = await publisher.purchases.voidedpurchases.list({
      packageName,
      startTime: String(Math.trunc(startTimeMs)),
      endTime: String(Math.trunc(endTimeMs)),
      includeQuantityBasedPartialRefund: true,
      maxResults: 1000,
      ...(pageToken ? { token: pageToken } : {}),
    }, { timeout: 15000, retry: false });

    const data = resp?.data || {};
    const list = Array.isArray(data.voidedPurchases) ? data.voidedPurchases : [];
    if (list.length > 0) {
      const normalized = list.map(entry => {
        const rawPurchaseToken = String(entry.purchaseToken || '');
        if (!rawPurchaseToken) throw new Error('VOIDED_ENTRY_MISSING_TOKEN');
        const sealed = sealToken(rawPurchaseToken, key);
        const voidedQty = entry.voidedQuantity === undefined || entry.voidedQuantity === null
          ? null
          : Number(entry.voidedQuantity);
        return {
          token_hash: sealed.token_hash,
          encrypted_token: sealed.encrypted_token,
          google_order_id: String(entry.orderId || ''),
          purchase_time_ms: entry.purchaseTimeMillis ? Number(entry.purchaseTimeMillis) : null,
          voided_time_ms: entry.voidedTimeMillis ? Number(entry.voidedTimeMillis) : nowMs,
          voided_source: entry.voidedSource === undefined ? null : Number(entry.voidedSource),
          voided_reason: entry.voidedReason === undefined ? null : Number(entry.voidedReason),
          voided_quantity: Number.isInteger(voidedQty) && voidedQty > 0 ? voidedQty : null,
          is_partial_quantity: Number.isInteger(voidedQty) && voidedQty > 0,
        };
      });

      const batchSave = await refundBridge({
        action: 'record_voided_batch',
        package_name: packageName,
        environment,
        entries: normalized,
      });
      if (!batchSave?.success) throw new Error('VOIDED_BATCH_PERSIST_FAILED');
      itemsRecorded += normalized.length;
    }
    pageToken = data?.tokenPagination?.nextPageToken || undefined;
  } while (pageToken);

  // Advance checkpoint ONLY after every page in [startTimeMs, endTimeMs] has been durably saved.
  const savedCp = await refundBridge({
    action: 'checkpoint_save',
    source: 'google_voided_purchases',
    package_name: packageName,
    environment,
    checkpoint_ms: endTimeMs,
    window_start_ms: startTimeMs,
    pages_fetched: pagesFetched,
    items_recorded: itemsRecorded,
    window_gap: windowGap,
  });
  if (!savedCp?.success) throw new Error('VOIDED_CHECKPOINT_SAVE_FAILED');

  return {
    ok: true,
    start_time_ms: startTimeMs,
    checkpoint_ms: endTimeMs,
    pages_fetched: pagesFetched,
    items_recorded: itemsRecorded,
    window_gap: windowGap,
  };
}
