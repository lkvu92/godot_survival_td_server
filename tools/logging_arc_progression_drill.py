"""Run 11 test accounts (Lv 1 -> Lv 99) across unlocked Arcs on local dev and reconcile PostgreSQL/Stream logs."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import struct
import sys
import time
import urllib.error
import urllib.request
import uuid

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))

from logging_cold_archive_task import _develop_db_config
from logging_minimization_snapshot import collect_pg_metrics, collect_s3_usage
from logging_verify_cold_archive import load_local_s3_credentials
from logging_virtual_user_sim import VirtualUserMetrics, _extract_waves, _http_post_json, _wave_counts_sum, _wave_kill_count

import boto3

TEST_ACCOUNTS = [
    (1, 'test.lv1@lkvustudio.com'),
    (10, 'test.lv10@lkvustudio.com'),
    (20, 'test.lv20@lkvustudio.com'),
    (30, 'test.lv30@lkvustudio.com'),
    (40, 'test.lv40@lkvustudio.com'),
    (50, 'test.lv50@lkvustudio.com'),
    (60, 'test.lv60@lkvustudio.com'),
    (70, 'test.lv70@lkvustudio.com'),
    (80, 'test.lv80@lkvustudio.com'),
    (90, 'test.lv90@lkvustudio.com'),
    (99, 'test.lv99@lkvustudio.com'),
]


def _resolve_server_key(explicit: str) -> str:
    if explicit:
        return explicit
    secret_path = ROOT / 'nakama/runtime.sv1.secret.yml'
    if secret_path.exists():
        try:
            data = json.loads(secret_path.read_text(encoding='utf-8'))
            key = (data.get('socket') or {}).get('server_key')
            if key:
                return str(key)
        except Exception:
            pass
    return 'defaultkey'


def _build_valid_wave_counters(encounter_plan, skill_slots: int, min_win_ms: int):
    waves = _extract_waves(encounter_plan)
    if not waves:
        return {'version': 1, 'wave_count': 0, 'skill_slots': skill_slots, 'rows_b64': ''}
    stride_fmt = f'<{9 + skill_slots}I'
    step_ms = max(2000, math.ceil((min_win_ms + 2500) / len(waves)))
    buf = bytearray()
    for w_idx, wave in enumerate(waves):
        kills = _wave_kill_count(wave)
        spawns = kills
        dmg_total = max(100, kills * 100)
        dmg_max_hit = 100
        start_ms = w_idx * step_ms
        end_ms = start_ms + max(1800, step_ms - 200)
        casts = [1 if (w_idx == 0 and s == 0) else 0 for s in range(skill_slots)]
        buf.extend(struct.pack(stride_fmt, kills, spawns, dmg_total, dmg_max_hit, 0, 0, 0, start_ms, end_ms, *casts))
    return {
        'version': 1,
        'wave_count': len(waves),
        'skill_slots': skill_slots,
        'rows_b64': base64.b64encode(bytes(buf)).decode('ascii'),
    }


def _jwt_sub(token: str) -> str:
    payload_b64 = token.split('.')[1]
    payload_b64 += '=' * (-len(payload_b64) % 4)
    return str(json.loads(base64.urlsafe_b64decode(payload_b64)).get('uid') or '')


def run_account_arc_drill(idx: int, expected_level: int, email: str, password: str,
                          nakama_urls, server_key: str, matches_per_user: int,
                          metrics: VirtualUserMetrics, stale_runs: dict):
    basic_auth = 'Basic ' + base64.b64encode(f'{server_key}:'.encode()).decode()
    base_url = nakama_urls[idx % len(nakama_urls)]

    lat, st, auth_body, err = _http_post_json(
        f'{base_url}/v2/account/authenticate/email?create=false',
        {'Content-Type': 'application/json', 'Authorization': basic_auth},
        {'email': email, 'password': password},
    )
    metrics.record('authenticate_email', lat, st, auth_body, err)
    if err or not isinstance(auth_body, dict) or not auth_body.get('token'):
        return {
            'expected_level': expected_level,
            'email': email,
            'status': 'AUTH_FAILED',
            'http_status': st,
            'error': err or auth_body,
            'matches': [],
        }
    token = auth_body['token']
    user_id = _jwt_sub(token)

    def rpc(node_idx: int, step_name: str, rpc_name: str, payload: dict, allow_codes=()):
        url = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
        lat_ms, status, body, t_err = _http_post_json(
            url,
            {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
            payload,
            timeout_s=60.0,
        )
        metrics.record(step_name, lat_ms, status, body, t_err, allow_codes=allow_codes)
        return body

    servers_resp = rpc(idx, 'list_servers', 'list_servers', {})
    open_servers = [s for s in (servers_resp or {}).get('servers', []) if s.get('status') == 'open']
    chosen = open_servers[0] if open_servers else ((servers_resp or {}).get('servers') or [{'server_id': 's0000', 'generation': 1}])[0]
    server_id = str(chosen.get('server_id') or 's0000')
    generation = int(chosen.get('generation') or 1)

    rpc(idx, 'enter_server', 'enter_server', {'server_id': server_id, 'generation': generation})
    boot = rpc(idx, 'get_config_bootstrap', 'get_config_bootstrap', {
        'server_id': server_id, 'generation': generation, 'platform': 'android', 'app_version': '99.0.0',
    })
    app_version = str((boot or {}).get('latest_app_version') or (boot or {}).get('min_app_version') or '1.0.0')
    config_version = int((boot or {}).get('config_version') or 1)
    enemy_catalog_ver = str((((boot or {}).get('config') or {}).get('system') or {}).get('enemy_catalog_version') or '0')
    ctx_base = {'server_id': server_id, 'generation': generation, 'app_version': app_version, 'config_version': config_version}

    prof_resp = rpc(idx, 'load_player_profile', 'load_player_profile', {**ctx_base, 'fresh_login': True})
    profile = (prof_resp or {}).get('profile') if isinstance(prof_resp, dict) else {}
    heroes_list = ((prof_resp or {}).get('heroes') or {}).get('heroes') if isinstance(prof_resp, dict) else []
    owned_heroes = [str(h['hero_id']) for h in (heroes_list or []) if isinstance(h, dict) and h.get('owned') and h.get('hero_id')]
    hero_id = owned_heroes[0] if owned_heroes else 'hero_1'

    # Close any pre-existing open combat item pouch before abandoning stale runs or starting stages.
    rpc(idx, 'forfeit_combat_items', 'forfeit_combat_items', {**ctx_base}, allow_codes=('POUCH_IDENTITY_MISMATCH',))
    active_session = (prof_resp or {}).get('active_match_session') if isinstance(prof_resp, dict) else None
    if isinstance(active_session, dict) and active_session.get('run_id'):
        rpc(idx, 'abandon_run', 'abandon_run', {**ctx_base, 'run_id': active_session['run_id']})
    if user_id in stale_runs:
        rpc(idx, 'abandon_run', 'abandon_run', {**ctx_base, 'run_id': stale_runs[user_id]})

    level_before = int(profile.get('level', expected_level))
    stamina_before = int(profile.get('stamina', 0))
    unlocked = list(profile.get('unlocked_stages') or [])
    candidate_stages = []
    for entry in unlocked:
        if not isinstance(entry, dict):
            continue
        sid = str(entry.get('stage_id') or '')
        levels_avail = entry.get('unlocked_levels') or []
        if sid and not sid.startswith('stage_0_') and 'normal' in levels_avail:
            candidate_stages.append(sid)
    if not candidate_stages:
        candidate_stages = ['stage_flame_frontier']

    # Select distinct Arcs/stages stepping down from highest unlocked so high-level accounts cover later Arcs.
    selected_stages = list(reversed(candidate_stages))
    matches = []
    blocked_stages = set()
    stop_reason = None

    for m_idx in range(matches_per_user):
        node_idx = idx + m_idx
        started = None
        chosen_stage = None
        t_match_start = time.monotonic()

        for sid in selected_stages:
            if sid in blocked_stages:
                continue
            t_match_start = time.monotonic()
            start_payload = {
                **ctx_base,
                'stage_id': sid,
                'level_id': 'normal',
                'combat_items_protocol': 1,
                'stage_plan_version': 1,
                'hero_id': hero_id,
                'request_id': f'drill_lv{expected_level}_m{m_idx}_{uuid.uuid4().hex[:8]}',
            }
            if enemy_catalog_ver and enemy_catalog_ver != '0':
                start_payload['enemy_catalog_version'] = enemy_catalog_ver
            resp = rpc(
                node_idx, 'start_stage', 'start_stage', start_payload,
                allow_codes=('STAGE_LEVEL_REQUIRED', 'INSUFFICIENT_STAMINA', 'STAMINA_INSUFFICIENT'),
            )
            if isinstance(resp, dict) and resp.get('code') == 'STAGE_LEVEL_REQUIRED':
                blocked_stages.add(sid)
                continue
            if isinstance(resp, dict) and resp.get('code') in ('INSUFFICIENT_STAMINA', 'STAMINA_INSUFFICIENT'):
                stop_reason = resp.get('code')
                break
            if isinstance(resp, dict) and resp.get('success') is True and resp.get('run_id'):
                started = resp
                chosen_stage = sid
                # Rotate next match to another unlocked stage if available so consecutive stages vary.
                selected_stages = [s for s in selected_stages if s != sid] + [sid]
                break
            stop_reason = (resp or {}).get('code') or (resp or {}).get('message') or 'START_STAGE_FAILED'
            break

        if not started:
            break

        run_id = str(started['run_id'])
        match_id = str(started.get('match_session_id') or run_id)
        encounter_plan = started.get('encounter_plan') or {}
        if not encounter_plan and started.get('wave_pack_ref'):
            plan_resp = rpc(node_idx, 'get_stage_plan', 'get_stage_plan', {**ctx_base, 'run_id': run_id})
            encounter_plan = (plan_resp or {}).get('encounter_plan') or {}
        wave_skill_ids = list(started.get('wave_skill_ids') or [])
        waves_list = _extract_waves(encounter_plan)
        killed = _wave_counts_sum(encounter_plan) or int(encounter_plan.get('total_count') or 0)
        base_exp = int(encounter_plan.get('total_exp') or 0)
        min_win_ms = int(started.get('min_win_duration_ms') or encounter_plan.get('min_win_duration_ms') or min(120000, max(3000, len(waves_list) * 1500)))

        prep = rpc(node_idx, 'prepare_combat_items', 'prepare_combat_items', {
            **ctx_base, 'run_id': run_id, 'mode': 'campaign',
        })
        current_items = ((prep or {}).get('pouch') or {}).get('current') or {}

        # Respect actual min_win_duration_ms from start_stage completion (+2.0s buffer for clock/RPC skew).
        remain_s = (min_win_ms / 1000.0) + 2.0 - (time.monotonic() - t_match_start)
        if remain_s > 0:
            time.sleep(remain_s)

        rpc(node_idx, 'settle_combat_items', 'settle_combat_items', {
            **ctx_base, 'run_id': run_id,
            'mode': 'campaign', 'close': True, 'current': current_items, 'events': [],
        })

        settled = rpc(node_idx, 'award_stage_progression', 'award_stage_progression', {
            **ctx_base,
            'run_id': run_id,
            'stage_id': chosen_stage,
            'difficulty_id': 'normal',
            'hero_id': hero_id,
            'won': True,
            'base_exp': base_exp,
            'killed_enemies': killed,
            'objective_hp_ratio': 1.0,
            'wave_reached': len(waves_list),
            'wave_counters': _build_valid_wave_counters(encounter_plan, len(wave_skill_ids), min_win_ms),
            'wave_skill_ids': wave_skill_ids,
        })
        p_after = (settled or {}).get('profile') if isinstance(settled, dict) else {}
        matches.append({
            'match_index': m_idx + 1,
            'stage_id': chosen_stage,
            'run_id': run_id,
            'match_session_id': match_id,
            'waves': len(waves_list),
            'min_win_duration_ms': min_win_ms,
            'success': bool(isinstance(settled, dict) and settled.get('success') is True),
            'verdict': (settled or {}).get('verdict') if isinstance(settled, dict) else None,
            'exp_awarded': (settled or {}).get('exp_awarded') if isinstance(settled, dict) else None,
            'level_after': p_after.get('level') if isinstance(p_after, dict) else None,
            'error': None if (isinstance(settled, dict) and settled.get('success')) else settled,
        })

    return {
        'expected_level': expected_level,
        'email': email,
        'user_id': user_id,
        'status': 'OK' if (matches and all(m['success'] for m in matches)) else ('PARTIAL' if matches else 'FAILED'),
        'stop_reason': stop_reason,
        'level_before': level_before,
        'stamina_before': stamina_before,
        'unlocked_stage_count': len(candidate_stages),
        'matches_played': len(matches),
        'matches': matches,
    }


def _count_user_mismatches(conn, user_ids):
    if not user_ids:
        return 0
    row = conn.execute(
        """
        WITH ledger_sum AS (
            SELECT user_id, scope, asset_type, asset_id, COALESCE(sum(delta), 0) AS led
            FROM log_economy.resource_ledger
            WHERE user_id = ANY(%s::uuid[])
            GROUP BY 1,2,3,4
        ), bal AS (
            SELECT user_id, scope, asset_type, asset_id, balance AS bal
            FROM log_economy.resource_balance
            WHERE user_id = ANY(%s::uuid[])
        )
        SELECT count(*) FILTER (WHERE COALESCE(bal.bal,0) <> COALESCE(ledger_sum.led,0)) AS mismatches
        FROM bal FULL OUTER JOIN ledger_sum USING (user_id, scope, asset_type, asset_id)
        """,
        (user_ids, user_ids),
    ).fetchone()
    return int(row['mismatches'])


def reconcile_postgres_logs(conn, outcomes, pre_existing_mismatches: int):
    user_ids = [o['user_id'] for o in outcomes if o.get('user_id')]
    match_ids = [m['match_session_id'] for o in outcomes for m in o.get('matches', []) if m.get('match_session_id')]

    session_rows = []
    if match_ids:
        session_rows = conn.execute(
            """
            SELECT m.match_id::text, m.user_id::text, m.scope, m.mode, m.status, m.verdict,
                   m.request_id, m.request_hash, m.report_hash, m.decision_hash,
                   (m.result IS NOT NULL) AS has_result,
                   (m.snapshot IS NOT NULL) AS has_snapshot,
                   (m.submitted_report IS NOT NULL) AS has_report,
                   pg_column_size(m.*) AS row_bytes,
                   w.observed_verdict, w.enforcement_decision, w.wave_sample_percent,
                   (log_economy.campaign_shadow_stream_envelope(m.match_id) IS NOT NULL) AS stream_emitted
            FROM log_economy.match_session m
            LEFT JOIN log_economy.campaign_wave_observation w ON w.match_id = m.match_id
            WHERE m.match_id = ANY(%s::uuid[])
            ORDER BY m.started_at
            """,
            (match_ids,),
        ).fetchall()

    after_mismatches = _count_user_mismatches(conn, user_ids)
    op_counts = {'operation_rows': 0, 'ledger_rows': 0}
    if user_ids:
        op_counts = conn.execute(
            """
            SELECT (SELECT count(*) FROM log_economy.resource_operation WHERE user_id = ANY(%s::uuid[])) AS operation_rows,
                   (SELECT count(*) FROM log_economy.resource_ledger WHERE user_id = ANY(%s::uuid[])) AS ledger_rows
            """,
            (user_ids, user_ids),
        ).fetchone()

    v2_complete = sum(
        1 for sr in session_rows
        if sr['request_id'] and sr['request_hash'] and sr['report_hash'] and sr['decision_hash'] and sr['has_result']
    )
    settled_rows = sum(1 for sr in session_rows if sr['status'] == 'settled')
    accepted_obs = sum(1 for sr in session_rows if sr['observed_verdict'] == 'accepted')
    flagged_obs = sum(1 for sr in session_rows if sr['observed_verdict'] == 'flagged')
    stream_emitted = sum(1 for sr in session_rows if sr['stream_emitted'])
    avg_row_bytes = round(sum(int(sr['row_bytes']) for sr in session_rows) / max(1, len(session_rows)), 1)

    return {
        'matched_session_rows': len(session_rows),
        'settled_session_rows': settled_rows,
        'v2_evidence_complete_rows': v2_complete,
        'accepted_observations': accepted_obs,
        'flagged_observations': flagged_obs,
        'stream_emitted_count': stream_emitted,
        'avg_match_session_row_bytes': avg_row_bytes,
        'total_user_operations': int(op_counts['operation_rows']),
        'total_user_ledger_rows': int(op_counts['ledger_rows']),
        'pre_existing_ledger_mismatches': pre_existing_mismatches,
        'after_ledger_mismatches': after_mismatches,
        'drill_introduced_ledger_mismatches': after_mismatches - pre_existing_mismatches,
        'sessions': session_rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--password', required=True)
    parser.add_argument('--matches-per-user', type=int, default=3)
    parser.add_argument('--nakama-urls', default='http://127.0.0.1:7350,http://127.0.0.1:8350')
    parser.add_argument('--server-key', default='')
    parser.add_argument('--bucket', default='c277-local-archive')
    parser.add_argument('--s3-endpoint', default='http://127.0.0.1:18333')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()

    urls = [u.strip().rstrip('/') for u in args.nakama_urls.split(',') if u.strip()]
    server_key = _resolve_server_key(args.server_key)
    load_local_s3_credentials()
    s3_client = boto3.client('s3', endpoint_url=args.s3_endpoint, region_name='us-east-1')

    emails = [e for _, e in TEST_ACCOUNTS]
    with psycopg.connect(**_develop_db_config(), autocommit=True, row_factory=dict_row) as conn:
        before_pg = collect_pg_metrics(conn)
        acct_rows = conn.execute(
            "SELECT id::text AS user_id FROM public.users WHERE email = ANY(%s)",
            (emails,),
        ).fetchall()
        acct_ids = [r['user_id'] for r in acct_rows]
        pre_existing_mismatches = _count_user_mismatches(conn, acct_ids)
        stale_rows = conn.execute(
            """
            SELECT user_id::text AS user_id, value->>'run_id' AS run_id
            FROM public.storage
            WHERE user_id = ANY(%s::uuid[])
              AND collection = 'player_stage_runs'
              AND value->>'status' = 'active'
            """,
            (acct_ids,),
        ).fetchall()
        stale_runs = {r['user_id']: r['run_id'] for r in stale_rows if r.get('run_id')}
    before_s3 = collect_s3_usage(s3_client, args.bucket)

    metrics = VirtualUserMetrics()
    t0 = time.monotonic()
    outcomes = []
    with ThreadPoolExecutor(max_workers=len(TEST_ACCOUNTS)) as pool:
        futs = {
            pool.submit(
                run_account_arc_drill,
                idx, lv, email, args.password, urls, server_key, args.matches_per_user, metrics, stale_runs,
            ): (lv, email)
            for idx, (lv, email) in enumerate(TEST_ACCOUNTS)
        }
        for fut in as_completed(futs):
            outcomes.append(fut.result())
    outcomes.sort(key=lambda x: x['expected_level'])
    elapsed = round(time.monotonic() - t0, 3)

    with psycopg.connect(**_develop_db_config(), autocommit=True, row_factory=dict_row) as conn:
        after_pg = collect_pg_metrics(conn)
        reconciliation = reconcile_postgres_logs(conn, outcomes, pre_existing_mismatches)
    after_s3 = collect_s3_usage(s3_client, args.bucket)

    # Measure physical bytes deltas in PG across the drill window.
    table_deltas = {}
    for tbl, after_tbl in after_pg['postgres_tables'].items():
        before_tbl = before_pg['postgres_tables'].get(tbl, {})
        if after_tbl.get('exists') and before_tbl.get('exists'):
            table_deltas[tbl] = {
                'row_delta': after_tbl['row_count'] - before_tbl['row_count'],
                'total_bytes_delta': after_tbl['total_bytes'] - before_tbl['total_bytes'],
            }

    total_matches = sum(o['matches_played'] for o in outcomes)
    succeeded_matches = sum(1 for o in outcomes for m in o.get('matches', []) if m.get('success'))
    report = {
        'status': 'PASS' if (
            metrics.infra_errors == 0
            and reconciliation['drill_introduced_ledger_mismatches'] == 0
            and succeeded_matches == total_matches
            and total_matches >= 22
            and reconciliation['matched_session_rows'] == total_matches
            and reconciliation['settled_session_rows'] == total_matches
            and reconciliation['v2_evidence_complete_rows'] == total_matches
        ) else 'FAIL',
        'observed_at_utc': datetime.now(timezone.utc).isoformat(),
        'environment': 'develop_local',
        'accounts_count': len(TEST_ACCOUNTS),
        'matches_per_user_requested': args.matches_per_user,
        'total_matches_completed': total_matches,
        'succeeded_matches': succeeded_matches,
        'elapsed_seconds': elapsed,
        'total_requests': metrics.total_requests,
        'infra_errors': metrics.infra_errors,
        'business_rejections': metrics.business_rejections,
        'rejection_codes': metrics.rejection_codes,
        'routes': metrics.summary(),
        'pg_table_deltas': table_deltas,
        'pg_db_bytes_delta': after_pg['postgres_db_bytes'] - before_pg['postgres_db_bytes'],
        'reconciliation': reconciliation,
        'accounts': outcomes,
        'before_s3': before_s3,
        'after_s3': after_s3,
    }
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2, default=str, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps({
        'status': report['status'],
        'total_matches_completed': total_matches,
        'succeeded_matches': succeeded_matches,
        'matched_session_rows': reconciliation['matched_session_rows'],
        'settled_session_rows': reconciliation['settled_session_rows'],
        'v2_evidence_complete_rows': reconciliation['v2_evidence_complete_rows'],
        'accepted_observations': reconciliation['accepted_observations'],
        'flagged_observations': reconciliation['flagged_observations'],
        'stream_emitted_count': reconciliation['stream_emitted_count'],
        'pre_existing_ledger_mismatches': reconciliation['pre_existing_ledger_mismatches'],
        'drill_introduced_ledger_mismatches': reconciliation['drill_introduced_ledger_mismatches'],
        'elapsed_seconds': elapsed,
    }, indent=2))
    return 0 if report['status'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
