#!/usr/bin/env node
import { recoveryKey } from './purchase_recovery.js';
import {
  buildReviewRefundSubmission,
  evaluateReviewCaseSla,
  sendReviewRefundOutboxCase,
} from './refund_reconciliation.js';

const FORBIDDEN_FLAGS = ['--token', '--pending-token', '--purchase-token', '--receipt'];

export function parseCliArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith('--') ? args[0] : 'help';
  const flags = {};
  for (const arg of args.slice(command === 'help' ? 0 : 1)) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const name = (eq >= 0 ? arg.slice(0, eq) : arg).toLowerCase();
    if (FORBIDDEN_FLAGS.includes(name)) {
      throw new Error('CLI_RAW_TOKEN_ARGUMENT_FORBIDDEN');
    }
    const val = eq >= 0 ? arg.slice(eq + 1) : 'true';
    flags[name.slice(2)] = val;
  }
  return { command, flags };
}

export async function runReviewCli(argv, deps = {}) {
  const { command, flags } = parseCliArgs(argv);
  const env = deps.env || process.env;
  const appEnvironment = String(env.APP_ENVIRONMENT || 'develop').toLowerCase() === 'production' ? 'production' : 'develop';
  const selectedNakamaUrl = appEnvironment === 'production' ? env.NAKAMA_PRODUCTION_URL : env.NAKAMA_DEVELOP_URL;
  const nakamaUrl = String(selectedNakamaUrl || env.NAKAMA_URL || 'http://localhost:7350').replace(/\/$/, '');
  const nakamaHttpKey = String(env.NAKAMA_HTTP_KEY || '');
  const verifierSecret = String(env.MONETIZATION_VERIFIER_SECRET || '');
  const packageName = String(env.GOOGLE_PLAY_PACKAGE_NAME || '');
  const reviewSendEnabled = String(env.REVIEW_SEND_ENABLED || 'false').toLowerCase() === 'true';

  const refundBridge = deps.refundBridge || (async (payload) => {
    if (!nakamaHttpKey || !verifierSecret) throw new Error('VERIFIER_BRIDGE_NOT_CONFIGURED');
    const res = await fetch(
      `${nakamaUrl}/v2/rpc/google_play_refund_sync?http_key=${encodeURIComponent(nakamaHttpKey)}&unwrap=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, verifier_secret: verifierSecret }),
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!res.ok) throw new Error(`BRIDGE_HTTP_${res.status}`);
    return res.json();
  });

  if (command === 'list') {
    const status = String(flags.status || 'all');
    const limit = Math.min(100, Math.max(1, Number(flags.limit || 25)));
    const out = await refundBridge({ action: 'list_review_cases', status, limit, environment: appEnvironment });
    const now = deps.nowMs || Date.now();
    const cases = (out.cases || []).map(c => ({
      case_id: c.case_id,
      status: c.status,
      google_order_id: c.google_order_id,
      purchase_order_id: c.purchase_order_id || null,
      refund_reason_label: c.refund_reason_label,
      deadline_at: c.deadline_at,
      sla: evaluateReviewCaseSla(c, now),
      prepared_by: c.prepared_by || null,
      approved_by: c.approved_by || null,
      payload_sha256: c.payload_sha256 || null,
    }));
    return { ok: true, command: 'list', review_send_enabled: reviewSendEnabled, cases };
  }

  const caseId = String(flags.case || flags.case_id || '').trim();
  if (!caseId) throw new Error('CASE_ID_REQUIRED');

  if (command === 'inspect') {
    const out = await refundBridge({ action: 'inspect_review_case', case_id: caseId });
    if (!out?.success || !out.case_record) throw new Error(out?.reason || 'CASE_NOT_FOUND');
    const redacted = { ...out.case_record };
    delete redacted.encrypted_pending_token;
    return {
      ok: true,
      command: 'inspect',
      review_send_enabled: reviewSendEnabled,
      sla: evaluateReviewCaseSla(redacted, deps.nowMs || Date.now()),
      case_record: redacted,
      evidence: out.evidence || null,
    };
  }

  if (command === 'prepare') {
    const actor = String(flags.actor || '').trim();
    const preference = String(flags.preference || '').trim().toUpperCase();
    const note = String(flags.note || '').trim();
    const sampleRaw = flags['sample-provided'];
    if (!actor || actor.length < 2) throw new Error('OPERATOR_ACTOR_REQUIRED');
    if (note.length < 5) throw new Error('PREPARE_NOTE_REQUIRED');
    if (sampleRaw !== 'true' && sampleRaw !== 'false') {
      throw new Error('EXPLICIT_SAMPLE_PROVIDED_BOOLEAN_REQUIRED');
    }
    const sampleContentProvided = sampleRaw === 'true';
    const sampleEvidenceRef = String(flags['sample-evidence'] || '').trim();

    const inspected = await refundBridge({ action: 'inspect_review_case', case_id: caseId });
    if (!inspected?.success || !inspected.case_record) throw new Error(inspected?.reason || 'CASE_NOT_FOUND');
    const rec = inspected.case_record;
    const ev = inspected.evidence || {};

    const shareOptionalConsumption = flags['include-verified-consumption'] === 'true';
    const submission = buildReviewRefundSubmission({
      pendingRefundTokenHash: rec.pending_refund_token_hash,
      packageName: rec.package_name,
      googleOrderId: rec.google_order_id,
      refundPreference: preference,
      sampleContentProvided,
      sampleEvidenceRef,
      hasVerifiedLotLedger: ev.has_verified_lot_ledger === true,
      shareOptionalConsumption,
      consumptionPercentageMilliunits: shareOptionalConsumption ? ev.verified_consumption_milliunits : undefined,
      consumptionUsageEvents: undefined,
    });

    const saved = await refundBridge({
      action: 'prepare_review_case',
      case_id: caseId,
      actor,
      note,
      frozen_payload: submission.frozen_payload,
      payload_sha256: submission.payload_sha256,
      sample_evidence_ref: submission.sample_evidence_ref,
    });
    if (!saved?.success) throw new Error(saved?.reason || 'PREPARE_REJECTED');
    return {
      ok: true,
      command: 'prepare',
      case_id: caseId,
      status: saved.status,
      payload_sha256: submission.payload_sha256,
      frozen_payload: submission.frozen_payload,
    };
  }

  if (command === 'approve') {
    const actor = String(flags.actor || '').trim();
    const expectedHash = String(flags.hash || '').trim().toLowerCase();
    const note = String(flags.note || '').trim();
    if (!actor || actor.length < 2) throw new Error('APPROVER_ACTOR_REQUIRED');
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error('VALID_PAYLOAD_SHA256_REQUIRED');
    if (note.length < 5) throw new Error('APPROVE_NOTE_REQUIRED');

    const approved = await refundBridge({
      action: 'approve_review_case',
      case_id: caseId,
      actor,
      payload_sha256: expectedHash,
      note,
    });
    if (!approved?.success) throw new Error(approved?.reason || 'APPROVE_REJECTED');
    return {
      ok: true,
      command: 'approve',
      case_id: caseId,
      status: approved.status,
      approved_by: actor,
      payload_sha256: expectedHash,
    };
  }

  if (command === 'send') {
    const actor = String(flags.actor || '').trim();
    if (!actor || actor.length < 2) throw new Error('SENDER_ACTOR_REQUIRED');
    const mockMode = flags.mock === 'true';
    const key = recoveryKey(env.PURCHASE_RECOVERY_ENCRYPTION_KEY);
    const publisher = deps.publisher || (!mockMode && reviewSendEnabled ? await (async () => {
      const { google } = await import('googleapis');
      const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
      return google.androidpublisher({ version: 'v3', auth });
    })() : null);
    return sendReviewRefundOutboxCase({
      caseId,
      actor,
      workerId: `cli:${actor}`,
      reviewSendEnabled,
      mockMode,
      key,
      packageName,
      publisher,
      refundBridge,
      nowMs: deps.nowMs || Date.now(),
    });
  }

  throw new Error(`UNKNOWN_COMMAND_${command}`);
}

const isMain = import.meta.url && process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  runReviewCli(process.argv)
    .then(out => {
      process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      process.exit(out.ok === false ? 2 : 0);
    })
    .catch(err => {
      process.stderr.write(JSON.stringify({ ok: false, error: String(err?.message || err) }) + '\n');
      process.exit(1);
    });
}
