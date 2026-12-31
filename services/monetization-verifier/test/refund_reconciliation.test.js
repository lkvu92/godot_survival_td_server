import test from 'node:test';
import assert from 'node:assert/strict';
import { enqueueNotification, openToken, sealToken } from '../src/purchase_recovery.js';
import {
  buildReviewRefundSubmission,
  classifyProviderError,
  computeBackoffWithJitter,
  evaluateReviewCaseSla,
  parsePendingRefundReviewNotification,
  pollVoidedPurchases,
  sendReviewRefundOutboxCase,
} from '../src/refund_reconciliation.js';
import { parseCliArgs, runReviewCli } from '../src/refund_review_cli.js';

const key = Buffer.alloc(32, 7);
const pkg = 'vn.lkvu92.survivaltd';

test('PendingRefundReviewNotification seals token, fixes conservative 24h deadline and escalates unknown reason or clock skew', async () => {
  const now = 1798675200000;
  const eventTime = now - 60000;
  const calls = [];
  const res = await enqueueNotification({
    notification: {
      packageName: pkg,
      eventTimeMillis: eventTime,
      pendingRefundReviewNotification: {
        version: '1.0',
        pendingRefundToken: 'pending-refund-secret-token-01',
        orderId: 'GPA.3311-4422-5533-66440',
        refundReason: 7,
        obfuscatedAccountId: 'acc-1',
        obfuscatedProfileId: 'ord-1',
      },
    },
    packageName: pkg,
    environment: 'production',
    receivedAtMs: now,
    key,
    bridge: async () => { throw new Error('delivery bridge must not be called for review notification'); },
    refundBridge: async (payload) => { calls.push(payload); return { success: true, recorded: true, case_id: 'CBR-001' }; },
  });

  assert.equal(res.recorded, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'record_review_notification');
  assert.equal(calls[0].refund_reason_code, 7);
  assert.equal(calls[0].refund_reason_label, 'CHARGEBACK');
  assert.equal(calls[0].operator_escalation_required, false);
  assert.equal(calls[0].deadline_at_ms, eventTime + 86400000);
  assert(!JSON.stringify(calls[0]).includes('pending-refund-secret-token-01'));
  assert.equal(
    openToken({ token_hash: calls[0].pending_refund_token_hash, encrypted_token: calls[0].encrypted_pending_token }, key),
    'pending-refund-secret-token-01'
  );

  // Unknown reason or missing eventTimeMillis triggers operator escalation
  const anomaly = parsePendingRefundReviewNotification({
    notification: {
      packageName: pkg,
      pendingRefundReviewNotification: {
        pendingRefundToken: 'pending-refund-secret-token-02',
        orderId: 'GPA.3311-4422-5533-66441',
        refundReason: 99,
      },
    },
    packageName: pkg,
    environment: 'develop',
    key,
    receivedAtMs: now,
  });
  assert.equal(anomaly.operator_escalation_required, true);
  assert.equal(anomaly.time_anomaly, true);
  assert.equal(anomaly.refund_reason_label, 'UNKNOWN_REASON_99');
  assert.equal(anomaly.deadline_at_ms, now + 86400000);
});

test('buildReviewRefundSubmission forbids defaulting sampleContentProvided or sending 0 consumption without verified lot ledger', () => {
  const sealed = sealToken('pending-token-abc', key);
  assert.throws(() => buildReviewRefundSubmission({
    pendingRefundTokenHash: sealed.token_hash,
    packageName: pkg,
    googleOrderId: 'GPA.1111-2222-3333-44444',
    refundPreference: 'DECLINE',
    sampleContentProvided: undefined,
    sampleEvidenceRef: 'sku:gem_sack@v1',
  }), /SAMPLE_CONTENT_DECISION_REQUIRED/);

  assert.throws(() => buildReviewRefundSubmission({
    pendingRefundTokenHash: sealed.token_hash,
    packageName: pkg,
    googleOrderId: 'GPA.1111-2222-3333-44444',
    refundPreference: 'DECLINE',
    sampleContentProvided: true,
    sampleEvidenceRef: '',
  }), /SAMPLE_CONTENT_EVIDENCE_REQUIRED/);

  // Passing 0 consumptionPercentageMilliunits without verified lot ledger MUST throw
  assert.throws(() => buildReviewRefundSubmission({
    pendingRefundTokenHash: sealed.token_hash,
    packageName: pkg,
    googleOrderId: 'GPA.1111-2222-3333-44444',
    refundPreference: 'DECLINE',
    sampleContentProvided: true,
    sampleEvidenceRef: 'sku:gem_sack@v1',
    hasVerifiedLotLedger: false,
    shareOptionalConsumption: false,
    consumptionPercentageMilliunits: 0,
  }), /UNVERIFIED_CONSUMPTION_PERCENTAGE_FORBIDDEN/);

  // Valid Phase 1 payload omits optional consumption fields completely
  const built = buildReviewRefundSubmission({
    pendingRefundTokenHash: sealed.token_hash,
    packageName: pkg,
    googleOrderId: 'GPA.1111-2222-3333-44444',
    refundPreference: 'DECLINE',
    sampleContentProvided: true,
    sampleEvidenceRef: 'sku:gem_sack:shop_preview_v1',
    hasVerifiedLotLedger: false,
  });
  assert.deepEqual(built.frozen_payload, {
    refundPreference: 'DECLINE',
    sampleContentProvided: true,
  });
  assert(!('consumptionPercentageMilliunits' in built.frozen_payload));
  assert(!('consumptionUsageEvents' in built.frozen_payload));
  assert.match(built.payload_sha256, /^[a-f0-9]{64}$/);
});

test('CLI maker-checker workflow, review_send_enabled=false hard gate, single-worker outbox and post-POST timeout -> unknown', async () => {
  assert.throws(() => parseCliArgs(['node', 'cli', 'send', '--case=CBR-1', '--token=raw']), /CLI_RAW_TOKEN_ARGUMENT_FORBIDDEN/);

  const now = 1798675200000;
  const sealed = sealToken('pending-token-cli-01', key);
  const state = {
    case_id: 'CBR-101',
    status: 'received',
    package_name: pkg,
    google_order_id: 'GPA.9999-8888-7777-66666',
    pending_refund_token_hash: sealed.token_hash,
    encrypted_pending_token: sealed.encrypted_token,
    refund_reason_label: 'CHARGEBACK',
    deadline_at: new Date(now + 18000000).toISOString(),
    deadline_at_ms: now + 18000000,
    prepared_by: '',
    approved_by: '',
    frozen_payload: null,
    payload_sha256: '',
    lease_id: '',
  };

  const refundBridge = async (req) => {
    if (req.action === 'list_review_cases') return { success: true, cases: [state] };
    if (req.action === 'inspect_review_case') return { success: true, case_record: { ...state }, evidence: { has_verified_lot_ledger: false } };
    if (req.action === 'prepare_review_case') {
      state.status = 'ready';
      state.prepared_by = req.actor;
      state.approved_by = '';
      state.frozen_payload = req.frozen_payload;
      state.payload_sha256 = req.payload_sha256;
      return { success: true, status: state.status };
    }
    if (req.action === 'approve_review_case') {
      if (state.status !== 'ready') return { success: false, reason: 'CASE_NOT_READY' };
      if (req.actor === state.prepared_by) return { success: false, reason: 'MAKER_CHECKER_VIOLATION' };
      if (req.payload_sha256 !== state.payload_sha256) return { success: false, reason: 'PAYLOAD_HASH_MISMATCH' };
      state.status = 'approved';
      state.approved_by = req.actor;
      return { success: true, status: state.status };
    }
    if (req.action === 'lease_review_outbox') {
      if (state.status !== 'approved') return { success: true, leased: false, reason: 'NOT_APPROVED', status: state.status };
      state.status = 'sending';
      state.lease_id = 'lease-1';
      return { success: true, leased: true, case_record: { ...state } };
    }
    if (req.action === 'complete_review_outbox') {
      if (req.lease_id !== state.lease_id) return { success: false, reason: 'STALE_LEASE' };
      state.status = req.outcome === 'retry_approved' ? 'approved' : req.outcome;
      state.lease_id = '';
      return { success: true, status: state.status };
    }
    throw new Error('unexpected action: ' + req.action);
  };

  const baseEnv = {
    APP_ENVIRONMENT: 'production',
    GOOGLE_PLAY_PACKAGE_NAME: pkg,
    PURCHASE_RECOVERY_ENCRYPTION_KEY: key.toString('base64'),
    REVIEW_SEND_ENABLED: 'false',
  };

  const listed = await runReviewCli(['node', 'cli', 'list'], { env: baseEnv, refundBridge, nowMs: now });
  assert.equal(listed.cases.length, 1);
  assert.equal(listed.cases[0].sla.alert, 'warning_6h');

  const prepared = await runReviewCli([
    'node', 'cli', 'prepare',
    '--case=CBR-101', '--actor=op_shift_1', '--preference=DECLINE',
    '--sample-provided=true', '--sample-evidence=sku:gem_sack:preview_v1',
    '--note=Verified delivery and mail claim',
  ], { env: baseEnv, refundBridge, nowMs: now });
  assert.equal(prepared.status, 'ready');

  // Same actor cannot approve (maker != checker)
  await assert.rejects(runReviewCli([
    'node', 'cli', 'approve',
    '--case=CBR-101', '--actor=op_shift_1', `--hash=${prepared.payload_sha256}`,
    '--note=Self approve attempt',
  ], { env: baseEnv, refundBridge, nowMs: now }), /MAKER_CHECKER_VIOLATION/);

  // Lead approves matching hash
  const approved = await runReviewCli([
    'node', 'cli', 'approve',
    '--case=CBR-101', '--actor=lead_payment_2', `--hash=${prepared.payload_sha256}`,
    '--note=Approved exact payload hash',
  ], { env: baseEnv, refundBridge, nowMs: now });
  assert.equal(approved.status, 'approved');

  // REVIEW_SEND_ENABLED=false blocks real CLI send!
  let googleCalled = 0;
  const fakePublisher = {
    orders: {
      reviewrefund: async () => { googleCalled++; return { status: 200, data: {} }; },
    },
  };
  const blockedSend = await runReviewCli([
    'node', 'cli', 'send', '--case=CBR-101', '--actor=op_shift_1',
  ], { env: baseEnv, refundBridge, publisher: fakePublisher, nowMs: now });
  assert.equal(blockedSend.ok, false);
  assert.equal(blockedSend.blocked_by_flag, true);
  assert.equal(googleCalled, 0);

  // Mock send succeeds without calling Google
  const mockSend = await runReviewCli([
    'node', 'cli', 'send', '--case=CBR-101', '--actor=op_shift_1', '--mock',
  ], { env: baseEnv, refundBridge, publisher: fakePublisher, nowMs: now });
  assert.equal(mockSend.ok, true);
  assert.equal(mockSend.mock, true);
  assert.equal(googleCalled, 0);

  // Post-POST timeout transitions to 'unknown' and blocks second worker
  const timeoutPublisher = {
    orders: {
      reviewrefund: async () => {
        googleCalled++;
        const e = new Error('ETIMEDOUT after socket write');
        e.code = 'ETIMEDOUT';
        throw e;
      },
    },
  };
  const enabledEnv = { ...baseEnv, REVIEW_SEND_ENABLED: 'true' };
  const unknownOutcome = await runReviewCli([
    'node', 'cli', 'send', '--case=CBR-101', '--actor=op_shift_1',
  ], { env: enabledEnv, refundBridge, publisher: timeoutPublisher, nowMs: now });
  assert.equal(unknownOutcome.status, 'unknown');
  assert.equal(state.status, 'unknown');
  assert.equal(googleCalled, 1);

  // Second worker attempting to send 'unknown' case is rejected without calling Google again
  const secondAttempt = await sendReviewRefundOutboxCase({
    caseId: 'CBR-101',
    actor: 'worker-2',
    reviewSendEnabled: true,
    key,
    packageName: pkg,
    publisher: fakePublisher,
    refundBridge,
    nowMs: now,
  });
  assert.equal(secondAttempt.ok, false);
  assert.equal(googleCalled, 1);
});

test('dev poll respects the sandbox start across overlap and never clips production', async () => {
  const nowMs = 1798675200000;
  const devStartMs = nowMs - 120000;
  const calls = [];
  const options = {packageName:pkg, nowMs, devStartMs,
    publisher:{purchases:{voidedpurchases:{list:async req => { calls.push(Number(req.startTime)); return {data:{}}; }}}},
    refundBridge:async () => ({success:true,checkpoint_ms:nowMs-30000})};
  await pollVoidedPurchases(options);
  await pollVoidedPurchases({...options,environment:'production'});
  assert.deepEqual(calls,[devStartMs,nowMs-30000-86400000]);
  await assert.rejects(pollVoidedPurchases({...options,devStartMs:NaN}),/INVALID_DEV_VOIDED_START/);
});

test('pollVoidedPurchases paginates with includeQuantityBasedPartialRefund, overlaps 24h, detects >30d gap and saves checkpoint only after all pages', async () => {
  const now = 1798675200000;
  let savedCheckpoint = 0;
  const recordedBatches = [];
  const apiCalls = [];

  const publisher = {
    purchases: {
      voidedpurchases: {
        list: async (params) => {
          apiCalls.push(params);
          if (!params.token) {
            return {
              data: {
                voidedPurchases: [
                  { purchaseToken: 'tok-void-page-1', orderId: 'GPA.1000-0000-0000-00001', voidedTimeMillis: String(now - 5000), voidedQuantity: 1 },
                ],
                tokenPagination: { nextPageToken: 'page-2' },
              },
            };
          }
          return {
            data: {
              voidedPurchases: [
                { purchaseToken: 'tok-void-page-2', orderId: 'GPA.1000-0000-0000-00002', voidedTimeMillis: String(now - 2000) },
              ],
            },
          };
        },
      },
    },
  };

  // Old checkpoint 40 days ago triggers window_gap alert and clamps startTime to 30d window
  const oldCp = now - 40 * 86400000;
  const result = await pollVoidedPurchases({
    packageName: pkg,
    environment: 'production',
    key,
    publisher,
    nowMs: now,
    refundBridge: async (req) => {
      if (req.action === 'checkpoint_get') return { success: true, checkpoint_ms: oldCp };
      if (req.action === 'record_voided_batch') {
        recordedBatches.push(req.entries);
        return { success: true };
      }
      if (req.action === 'checkpoint_save') {
        savedCheckpoint = req.checkpoint_ms;
        return { success: true };
      }
      throw new Error('unexpected');
    },
  });

  assert.equal(apiCalls.length, 2);
  assert.equal(apiCalls[0].includeQuantityBasedPartialRefund, true);
  assert.equal(recordedBatches.length, 2);
  assert.equal(recordedBatches[0][0].is_partial_quantity, true);
  assert.equal(recordedBatches[0][0].voided_quantity, 1);
  assert.equal(recordedBatches[1][0].is_partial_quantity, false);
  assert.equal(savedCheckpoint, now);
  assert.ok(result.window_gap !== null);

  // Mid-pagination failure must NOT advance checkpoint
  savedCheckpoint = 0;
  await assert.rejects(pollVoidedPurchases({
    packageName: pkg,
    environment: 'production',
    key,
    nowMs: now,
    publisher: {
      purchases: {
        voidedpurchases: {
          list: async (params) => {
            if (!params.token) return { data: { voidedPurchases: [], tokenPagination: { nextPageToken: 'p2' } } };
            throw new Error('page 2 failed');
          },
        },
      },
    },
    refundBridge: async (req) => {
      if (req.action === 'checkpoint_get') return { success: true, checkpoint_ms: now - 3600000 };
      if (req.action === 'checkpoint_save') { savedCheckpoint = req.checkpoint_ms; return { success: true }; }
      return { success: true };
    },
  }));
  assert.equal(savedCheckpoint, 0);

  // Error classification & jitter backoff sanity
  assert.equal(classifyProviderError({ code: 403 }).kind, 'permission');
  assert.equal(classifyProviderError({ code: 429 }).kind, 'quota_429');
  assert.equal(classifyProviderError({ code: 503 }).kind, 'server_5xx');
  assert.ok(computeBackoffWithJitter(2, 1000, 60000, () => 0.5) >= 4000);
  assert.equal(evaluateReviewCaseSla({ status: 'ready', deadline_at_ms: now + 1800000 }, now).alert, 'urgent_1h');
});
