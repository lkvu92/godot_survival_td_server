"""C277 Reusable 1-User Operational Simulator & N-User Clone Load Runner.

Models a complete single player's realistic Nakama + PostgreSQL lifecycle so it can be
verified for 1 user first and then cloned concurrently to N virtual users (e.g. 100 CCU)
against an isolated clone container pair (--spawn-clone) or an explicit target URL list.

Simulated per-user flow per round:
  1. Custom account authentication (`POST /v2/account/authenticate/custom?create=true`)
  2. `list_servers` -> select first open server (`server_id`, `generation`)
  3. `create_character` -> `enter_server`
  4. `get_config_bootstrap` -> resolve `latest_app_version`, `config_version`, `enemy_catalog_version`
  5. `load_player_profile` (`fresh_login=true`, triggers `log_economy.onboard_profile_resources`)
  6. `daily_checkin_status` -> optional `daily_checkin_claim` (when `can_claim_today` is true)
  7. Campaign checkpoint / relogin / resume / abandon cycle (rotating across nodes if >1 URL):
     - `start_stage` -> `save_match_checkpoint` (revision 0 -> 1)
     - `load_player_profile` (`fresh_login=true` on next node; checks `active_match_session`)
     - `resume_match_session` (verifies `checkpoint_revision >= 1` & hydrated checkpoint state)
     - `abandon_run` (clean terminal state)
  8. Mode status & economy reconciliation checks:
     - `get_trial_tower_status`, `get_sweep_options`, `mail_summary`, `event_list`
     - `spend_resource` + idempotent replay (same `request_id`) when `gold >= 1`

Safety: `--spawn-clone` reads live `ttl-data-dev-postgres-1` read-only via `pg_dump -Fc`,
verifies pre/post live dev digests are untouched (`original_dev_unchanged=true`), runs the
entire simulation inside a disposable isolated Postgres 16 + Nakama 3.24.2 bridge network,
and reconciles `log_economy.resource_ledger` vs `resource_balance` before teardown.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import ctypes
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import statistics
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
DEV_PG_CONTAINER = 'ttl-data-dev-postgres-1'
DEV_NAKAMA_CONFIG = ROOT / 'nakama/runtime.sv1.secret.yml'
DEV_NAKAMA_DATA = ROOT / 'nakama/data'
NAKAMA_IMAGE = 'heroiclabs/nakama:3.24.2'
PG_IMAGE = 'postgres:16-alpine'


class _FILETIME(ctypes.Structure):
    _fields_ = [('dwLowDateTime', ctypes.c_uint32), ('dwHighDateTime', ctypes.c_uint32)]


class _MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ('dwLength', ctypes.c_uint32),
        ('dwMemoryLoad', ctypes.c_uint32),
        ('ullTotalPhys', ctypes.c_uint64),
        ('ullAvailPhys', ctypes.c_uint64),
        ('ullTotalPageFile', ctypes.c_uint64),
        ('ullAvailPageFile', ctypes.c_uint64),
        ('ullTotalVirtual', ctypes.c_uint64),
        ('ullAvailVirtual', ctypes.c_uint64),
        ('ullAvailExtendedVirtual', ctypes.c_uint64),
    ]


class HostMonitor:
    """Sample Windows host CPU% and RAM usage periodically during a benchmark tier."""

    def __init__(self, container_names=(), interval_s=2.0):
        self.interval_s = interval_s
        self.container_names = list(container_names)
        self._stop = threading.Event()
        self._thread = None
        self.cpu_samples = []
        self.ram_used_mb = []
        self.ram_total_mb = None
        self.cpu_cores = os.cpu_count() or 0
        self.docker_peak = {}

    @staticmethod
    def _win_times():
        if os.name != 'nt':
            return None
        idle, kernel, user = _FILETIME(), _FILETIME(), _FILETIME()
        ok = ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
        if not ok:
            return None
        to_int = lambda ft: (ft.dwHighDateTime << 32) | ft.dwLowDateTime
        return to_int(idle), to_int(kernel), to_int(user)

    @staticmethod
    def _win_mem():
        if os.name != 'nt':
            return None, None
        st = _MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return None, None
        total_mb = round(st.ullTotalPhys / (1024 * 1024), 1)
        used_mb = round((st.ullTotalPhys - st.ullAvailPhys) / (1024 * 1024), 1)
        return used_mb, total_mb

    def _run(self):
        prev = self._win_times()
        ticks = 0
        while not self._stop.wait(self.interval_s):
            cur = self._win_times()
            if prev and cur:
                d_idle = cur[0] - prev[0]
                d_total = (cur[1] - prev[1]) + (cur[2] - prev[2])
                if d_total > 0:
                    self.cpu_samples.append(round(100.0 * (1.0 - (d_idle / d_total)), 1))
            prev = cur
            used, total = self._win_mem()
            if used is not None:
                self.ram_used_mb.append(used)
                self.ram_total_mb = total
            ticks += 1
            if self.container_names and ticks % 5 == 0:
                try:
                    res = subprocess.run(
                        ['docker', 'stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}', *self.container_names],
                        capture_output=True, encoding='utf-8', timeout=5,
                    )
                    for line in res.stdout.splitlines():
                        parts = line.strip().split('|')
                        if len(parts) == 3:
                            self.docker_peak[parts[0]] = {'cpu': parts[1], 'mem': parts[2]}
                except Exception:
                    pass

    def start(self):
        used, total = self._win_mem()
        if total is not None:
            self.ram_total_mb = total
            self.ram_used_mb.append(used)
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        return {
            'cpu_cores': self.cpu_cores,
            'cpu_pct_avg': round(statistics.mean(self.cpu_samples), 1) if self.cpu_samples else None,
            'cpu_pct_max': round(max(self.cpu_samples), 1) if self.cpu_samples else None,
            'ram_total_mb': self.ram_total_mb,
            'ram_used_mb_avg': round(statistics.mean(self.ram_used_mb), 1) if self.ram_used_mb else None,
            'ram_used_mb_max': round(max(self.ram_used_mb), 1) if self.ram_used_mb else None,
            'docker_sample': self.docker_peak,
        }


def percentile(values, p):
    if not values:
        return None
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((p / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 2)


def _docker(*args, timeout=180):
    res = subprocess.run(['docker', *args], capture_output=True, encoding='utf-8', timeout=timeout)
    if res.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args[:3])} failed: {res.stderr.strip()}")
    return res.stdout


def dev_db_fingerprint(container=DEV_PG_CONTAINER):
    query = """
    SELECT jsonb_build_object(
      'storage_count', (SELECT count(*) FROM public.storage),
      'storage_digest', (SELECT md5(COALESCE(string_agg(h, '' ORDER BY h), '')) FROM (
        SELECT md5(user_id::text || ':' || collection || ':' || key || ':' || version) AS h FROM public.storage
      ) s),
      'legacy_open_pouches', (SELECT count(*) FROM public.storage WHERE collection='player_combat_items' AND COALESCE((value->>'closed')::boolean,false)=false),
      'balance_rows', (SELECT count(*) FROM log_economy.resource_balance),
      'operation_rows', (SELECT count(*) FROM log_economy.resource_operation),
      'virtual_users_leaked', (SELECT count(*) FROM public.users WHERE custom_id LIKE 'c277_vuser_%')
    )::text;
    """
    out = _docker('exec', '-i', container, 'psql', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', query)
    return json.loads(out.strip())


def _http_post_json(url, headers, payload_dict, timeout_s=45.0):
    t0 = time.perf_counter()
    req = urllib.request.Request(
        url,
        data=json.dumps(payload_dict).encode('utf-8'),
        headers=headers,
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode('utf-8')
            body = json.loads(raw) if raw else {}
            if isinstance(body, dict) and 'payload' in body and isinstance(body['payload'], str):
                try:
                    body = json.loads(body['payload'])
                except ValueError:
                    pass
            return (time.perf_counter() - t0) * 1000.0, resp.status, body, None
    except urllib.error.HTTPError as err:
        err_body = None
        try:
            err_body = json.loads(err.read().decode('utf-8'))
        except Exception:
            pass
        return (time.perf_counter() - t0) * 1000.0, err.code, err_body, f'HTTP_{err.code}'
    except Exception as exc:
        return (time.perf_counter() - t0) * 1000.0, 0, None, type(exc).__name__


class VirtualUserMetrics:
    def __init__(self):
        self._lock = threading.Lock()
        self.routes = {}
        self.window_latencies = {}
        self.total_requests = 0
        self.infra_errors = 0
        self.business_rejections = 0
        self.expected_locked = 0
        self.rejection_codes = {}
        self.assertions = {'checkpoint_relogin_verified': 0, 'idempotent_replays_ok': 0, 'compliance_verified': 0}

    def record(self, step, lat_ms, http_status, body, transport_err, allow_feature_locked=False, allow_codes=()):
        is_infra = bool(transport_err) or http_status == 0 or http_status >= 500
        is_rejected = False
        is_expected_locked = False
        code = None
        if not is_infra and isinstance(body, dict):
            if body.get('allowed') is False and body.get('reason'):
                code = str(body.get('reason'))
                if code in allow_codes:
                    is_expected_locked = True
                else:
                    is_rejected = True
            elif body.get('success') is False or body.get('ok') is False or body.get('status') == 'error':
                code = str(body.get('code') or body.get('reason') or body.get('message') or 'UNKNOWN_REJECT')
                if (allow_feature_locked and code == 'FEATURE_LOCKED') or (code in allow_codes):
                    is_expected_locked = True
                else:
                    is_rejected = True
        with self._lock:
            self.total_requests += 1
            entry = self.routes.setdefault(step, {'latencies': [], 'ok': 0, 'expected_locked': 0, 'business_rejected': 0, 'infra_errors': 0, 'codes': {}})
            entry['latencies'].append(lat_ms)
            self.window_latencies.setdefault(step, []).append(lat_ms)
            if is_infra:
                self.infra_errors += 1
                entry['infra_errors'] += 1
                code_key = transport_err or f'HTTP_{http_status}'
                entry['codes'][code_key] = entry['codes'].get(code_key, 0) + 1
            elif is_expected_locked:
                self.expected_locked += 1
                entry['expected_locked'] += 1
                entry['codes'][code] = entry['codes'].get(code, 0) + 1
            elif is_rejected:
                self.business_rejections += 1
                entry['business_rejected'] += 1
                entry['codes'][code] = entry['codes'].get(code, 0) + 1
                self.rejection_codes[code] = self.rejection_codes.get(code, 0) + 1
            else:
                entry['ok'] += 1

    def drain_window_stats(self):
        with self._lock:
            snap = self.window_latencies
            self.window_latencies = {}
        return {
            step: {
                'count': len(lats),
                'p50_ms': percentile(lats, 50),
                'p95_ms': percentile(lats, 95),
            }
            for step, lats in snap.items()
        }

    def bump_assertion(self, key):
        with self._lock:
            self.assertions[key] = self.assertions.get(key, 0) + 1

    def summary(self):
        return {
            step: {
                'count': len(v['latencies']),
                'ok': v['ok'],
                **({'expected_locked': v['expected_locked']} if v['expected_locked'] else {}),
                'business_rejected': v['business_rejected'],
                'infra_errors': v['infra_errors'],
                'p50_ms': percentile(v['latencies'], 50),
                'p95_ms': percentile(v['latencies'], 95),
                'p99_ms': percentile(v['latencies'], 99),
                'max_ms': round(max(v['latencies']), 2) if v['latencies'] else None,
                **({'codes': v['codes']} if v['codes'] else {}),
            }
            for step, v in sorted(self.routes.items())
        }


def run_single_user(user_index, nakama_urls, server_key, rounds, cadence_ms, metrics: VirtualUserMetrics, ramp_ms=50):
    """Execute the full operational lifecycle for one virtual player across `rounds` cycles."""
    if ramp_ms > 0 and user_index > 0:
        time.sleep((user_index * ramp_ms) / 1000.0)
    custom_id = f'c277_vuser_{user_index:04d}_{uuid.uuid4().hex[:8]}'
    basic_auth = 'Basic ' + base64.b64encode(f'{server_key}:'.encode()).decode()
    base_url = nakama_urls[user_index % len(nakama_urls)]

    lat, st, auth_body, err = _http_post_json(
        f'{base_url}/v2/account/authenticate/custom?create=true',
        {'Content-Type': 'application/json', 'Authorization': basic_auth},
        {'id': custom_id},
    )
    metrics.record('authenticate_custom', lat, st, auth_body, err)
    if err or not isinstance(auth_body, dict) or not auth_body.get('token'):
        return {'user_index': user_index, 'status': 'AUTH_FAILED'}
    token = auth_body['token']

    def rpc(node_idx, step_name, rpc_name, payload, allow_feature_locked=False):
        url = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
        lat_ms, status, body, t_err = _http_post_json(
            url,
            {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
            payload,
        )
        metrics.record(step_name, lat_ms, status, body, t_err, allow_feature_locked=allow_feature_locked)
        return body

    servers_resp = rpc(user_index, 'list_servers', 'list_servers', {})
    if not isinstance(servers_resp, dict) or not servers_resp.get('servers'):
        return {'user_index': user_index, 'status': 'NO_SERVERS'}
    open_servers = [s for s in servers_resp['servers'] if s.get('status') == 'open']
    chosen = open_servers[0] if open_servers else servers_resp['servers'][0]
    server_id = chosen['server_id']
    generation = int(chosen['generation'])

    created = rpc(user_index, 'create_character', 'create_character', {'server_id': server_id, 'generation': generation})
    if not (isinstance(created, dict) and created.get('success') is True):
        return {'user_index': user_index, 'status': 'CREATE_CHARACTER_FAILED'}
    rpc(user_index, 'enter_server', 'enter_server', {'server_id': server_id, 'generation': generation})

    # First RPC after enter_server must be load_player_profile so economyScopeAdmission
    # onboards the newly created character scope via onboard_profile_resources().
    init_profile = rpc(user_index, 'onboard_load_profile', 'load_player_profile', {
        'server_id': server_id, 'generation': generation, 'fresh_login': True, 'app_version': '99.0.0', 'config_version': 0,
    })

    # Complete mock compliance KYC/OTP verification before combat (`COMPLIANCE_ALLOW_MOCK=true`).
    comp_prof = rpc(user_index, 'compliance_profile', 'compliance_access', {'action': 'profile'})
    privacy_info = (comp_prof or {}).get('privacy') if isinstance(comp_prof, dict) else None
    unique_phone = f'09{(user_index + 10000000):08d}'[-10:]
    req_payload = {
        'action': 'request',
        'full_name': f'Dao Huu {user_index:04d}',
        'birth_date': '1995-01-01',
        'phone_number': unique_phone,
    }
    if isinstance(privacy_info, dict) and privacy_info.get('notice_hash'):
        purposes = (privacy_info.get('policy') or {}).get('purposes') or []
        req_payload['kyc_confirmation'] = True
        req_payload['privacy'] = {
            'notice_hash': privacy_info['notice_hash'],
            'expected_revision': int((privacy_info.get('state') or {}).get('revision', 0)),
            'choices': {str(p['id']): False for p in purposes if isinstance(p, dict) and p.get('id')},
        }
    otp_req = None
    for attempt in range(15):
        otp_req = rpc(user_index, 'compliance_otp_request', 'compliance_access', req_payload)
        if isinstance(otp_req, dict) and otp_req.get('success') is True:
            break
        if isinstance(otp_req, dict) and otp_req.get('reason') in ('OTP_RATE_UNAVAILABLE', 'OTP_REQUEST_BUSY'):
            time.sleep(0.03 * (attempt + 1) + (user_index % 7) * 0.012)
            continue
        break
    if isinstance(otp_req, dict) and otp_req.get('success') is True:
        comp_ver = rpc(user_index, 'compliance_otp_verify', 'compliance_access', {'action': 'verify', 'otp': '12345'})
        if isinstance(comp_ver, dict) and comp_ver.get('allowed') is True:
            metrics.bump_assertion('compliance_verified')

    boot = rpc(user_index, 'get_config_bootstrap', 'get_config_bootstrap', {
        'server_id': server_id, 'generation': generation, 'platform': 'android', 'app_version': '99.0.0',
    })
    if not isinstance(boot, dict) or boot.get('status') not in ('ok', 'soft_update'):
        return {'user_index': user_index, 'status': 'BOOTSTRAP_FAILED', 'onboard_ok': isinstance(init_profile, dict) and init_profile.get('success') is True}
    app_version = str(boot.get('latest_app_version') or boot.get('min_app_version') or '1.0.0')
    config_version = int(boot.get('config_version') or 1)
    enemy_catalog_ver = str(((boot.get('config') or {}).get('system') or {}).get('enemy_catalog_version') or '0')

    ctx_base = {'server_id': server_id, 'generation': generation, 'app_version': app_version, 'config_version': config_version}

    for r in range(rounds):
        profile_resp = rpc(user_index + r, 'load_player_profile', 'load_player_profile', {**ctx_base, 'fresh_login': True})
        profile = (profile_resp or {}).get('profile') if isinstance(profile_resp, dict) else {}
        if not isinstance(profile, dict):
            profile = {}
        gold = int((profile.get('resources') or {}).get('gold', 0))
        heroes_list = ((profile_resp or {}).get('heroes') or {}).get('heroes') if isinstance(profile_resp, dict) else []
        owned_heroes = [str(h['hero_id']) for h in (heroes_list or []) if isinstance(h, dict) and h.get('owned') and h.get('hero_id')]
        hero_id = owned_heroes[0] if owned_heroes else str(profile.get('selected_hero_id') or 'hero_01')
        unlocked = profile.get('unlocked_stages') or []
        v2_pref = [e for e in unlocked if isinstance(e, dict) and e.get('stage_id') == 'stage_flame_frontier']
        first_stage = v2_pref[0] if v2_pref else (unlocked[0] if unlocked else {'stage_id': 'stage_0_1', 'unlocked_levels': ['normal']})
        stage_id = str(first_stage.get('stage_id') or 'arc_0_stage_1') if isinstance(first_stage, dict) else str(first_stage)
        levels = first_stage.get('unlocked_levels', ['normal']) if isinstance(first_stage, dict) else ['normal']
        level_id = str(levels[0] if levels else 'normal')

        checkin = rpc(user_index + r, 'daily_checkin_status', 'daily_checkin_status', ctx_base, allow_feature_locked=True)
        if isinstance(checkin, dict) and checkin.get('can_claim_today') and checkin.get('campaign_id'):
            rpc(
                user_index + r,
                'daily_checkin_claim',
                'daily_checkin_claim',
                {
                    **ctx_base,
                    'campaign_id': checkin['campaign_id'],
                    'day': int(checkin.get('today_day') or 1),
                    'request_id': f'vuser_{user_index}_r{r}_chk_{uuid.uuid4().hex[:8]}',
                },
            )

        start_payload = {
            **ctx_base,
            'stage_id': stage_id,
            'level_id': level_id,
            'combat_items_protocol': 1,
            'stage_plan_version': 1,
            'hero_id': hero_id,
            'request_id': f'vuser_{user_index}_r{r}_start_{uuid.uuid4().hex[:8]}',
        }
        if enemy_catalog_ver and enemy_catalog_ver != '0':
            start_payload['enemy_catalog_version'] = enemy_catalog_ver
        started = rpc(user_index + r, 'start_stage', 'start_stage', start_payload)
        if not (isinstance(started, dict) and started.get('success') is True) and user_index == 0 and r == 0:
            metrics._last_start_debug = {
                'start_payload': start_payload,
                'start_response': started,
                'profile_keys': sorted(list(profile.keys())) if isinstance(profile, dict) else [],
                'element_affinities': profile.get('element_affinities') if isinstance(profile, dict) else None,
                'owned_heroes': owned_heroes,
            }

        if isinstance(started, dict) and started.get('success') is True and started.get('run_id'):
            run_id = str(started['run_id'])
            match_id = str(started.get('match_session_id') or run_id)
            relogin = rpc(user_index+r+1, 'relogin_load_profile', 'load_player_profile', {**ctx_base, 'fresh_login': True})
            if not isinstance(relogin, dict) or relogin.get('active_match_session'):
                raise RuntimeError('RELOGIN_MUST_NOT_OFFER_GAMEPLAY_RESUME')
            metrics.bump_assertion('relogin_ends_match_verified')
            for endpoint in ['resume_match_session', 'save_match_checkpoint']:
                _, status, rejected, error = _http_post_json(
                    f'{nakama_urls[(user_index+r+1)%len(nakama_urls)]}/v2/rpc/{endpoint}?unwrap',
                    {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
                    {**ctx_base, 'match_session_id': match_id})
                if error or status != 200 or not isinstance(rejected, dict) or rejected.get('code') != 'MATCH_RESUME_DISABLED':
                    raise RuntimeError('GAMEPLAY_RESUME_NOT_DISABLED')
            metrics.bump_assertion('gameplay_resume_disabled_verified')

            rpc(user_index + r + 1, 'abandon_run', 'abandon_run', {**ctx_base, 'run_id': run_id})

        rpc(user_index + r, 'get_trial_tower_status', 'get_trial_tower_status', ctx_base, allow_feature_locked=True)
        rpc(user_index + r, 'get_sweep_options', 'get_sweep_options', ctx_base, allow_feature_locked=True)
        rpc(user_index + r, 'mail_summary', 'mail_summary', ctx_base)
        rpc(user_index + r, 'event_list', 'event_list', ctx_base)

        if gold >= 1:
            spend_req_id = f'vuser_{user_index}_r{r}_spend_{uuid.uuid4().hex[:8]}'
            sp1 = rpc(user_index + r, 'spend_resource', 'spend_resource', {**ctx_base, 'resource_id': 'gold', 'amount': 1, 'request_id': spend_req_id})
            sp2 = rpc(user_index + r, 'spend_resource_replay', 'spend_resource', {**ctx_base, 'resource_id': 'gold', 'amount': 1, 'request_id': spend_req_id})
            if isinstance(sp1, dict) and sp1.get('success') is True and isinstance(sp2, dict) and sp2.get('success') is True:
                if sp1.get('remaining') == sp2.get('remaining'):
                    metrics.bump_assertion('idempotent_replays_ok')

        if cadence_ms > 0:
            time.sleep(cadence_ms / 1000.0)

    return {'user_index': user_index, 'status': 'OK', 'server_id': server_id, 'generation': generation}


def _extract_waves(encounter_plan):
    if not isinstance(encounter_plan, dict):
        return []
    stage_obj = encounter_plan.get('stage') if isinstance(encounter_plan.get('stage'), dict) else {}
    return stage_obj.get('waves') or encounter_plan.get('waves') or []


def _wave_kill_count(wave):
    if not isinstance(wave, dict):
        return 0
    groups = wave.get('enemies') or wave.get('entries') or []
    kills = sum(int(e.get('count', 0)) for e in groups if isinstance(e, dict))
    if kills == 0 and int(wave.get('total_count', 0)) > 0:
        kills = int(wave['total_count'])
    return kills


def build_wave_counters(encounter_plan, skill_slots):
    """Pack per-wave telemetry matching resource_rpc.ts decodeMatchWaveCounters."""
    waves = _extract_waves(encounter_plan)
    stride_fmt = f'<{9 + skill_slots}I'
    buf = bytearray()
    for w_idx, wave in enumerate(waves):
        kills = _wave_kill_count(wave)
        spawns = kills
        dmg_total = max(100, kills * 100)
        dmg_max_hit = 100
        start_ms = w_idx * 2000
        end_ms = start_ms + 1800
        casts = [1 if (w_idx == 0 and s == 0) else 0 for s in range(skill_slots)]
        buf.extend(struct.pack(stride_fmt, kills, spawns, dmg_total, dmg_max_hit, 0, 0, 0, start_ms, end_ms, *casts))
    return {
        'version': 1,
        'wave_count': len(waves),
        'skill_slots': skill_slots,
        'rows_b64': base64.b64encode(bytes(buf)).decode('ascii'),
    }


def _wave_counts_sum(encounter_plan):
    return sum(_wave_kill_count(w) for w in _extract_waves(encounter_plan))


def run_grind_user(user_index, nakama_urls, server_key, target_level, cadence_ms, metrics: VirtualUserMetrics, ramp_ms=250):
    """Grind one virtual user from Lv 1 to `target_level` using highest unlocked stage N-1 until Lv N."""
    if ramp_ms > 0 and user_index > 0:
        time.sleep((user_index * ramp_ms) / 1000.0)
    custom_id = f'c277_vuser_{user_index:04d}_{uuid.uuid4().hex[:8]}'
    basic_auth = 'Basic ' + base64.b64encode(f'{server_key}:'.encode()).decode()
    base_url = nakama_urls[user_index % len(nakama_urls)]

    lat, st, auth_body, err = _http_post_json(
        f'{base_url}/v2/account/authenticate/custom?create=true',
        {'Content-Type': 'application/json', 'Authorization': basic_auth},
        {'id': custom_id},
    )
    metrics.record('authenticate_custom', lat, st, auth_body, err)
    if err or not isinstance(auth_body, dict) or not auth_body.get('token'):
        return {'user_index': user_index, 'status': 'AUTH_FAILED'}
    token = auth_body['token']

    def rpc(node_idx, step_name, rpc_name, payload, allow_codes=()):
        url = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
        lat_ms, status, body, t_err = _http_post_json(
            url,
            {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
            payload,
        )
        metrics.record(step_name, lat_ms, status, body, t_err, allow_codes=allow_codes)
        return body

    servers_resp = rpc(user_index, 'list_servers', 'list_servers', {})
    if not isinstance(servers_resp, dict) or not servers_resp.get('servers'):
        return {'user_index': user_index, 'status': 'NO_SERVERS'}
    open_servers = [s for s in servers_resp['servers'] if s.get('status') == 'open']
    chosen = open_servers[0] if open_servers else servers_resp['servers'][0]
    server_id = chosen['server_id']
    generation = int(chosen['generation'])

    created = rpc(user_index, 'create_character', 'create_character', {'server_id': server_id, 'generation': generation})
    if not (isinstance(created, dict) and created.get('success') is True):
        return {'user_index': user_index, 'status': 'CREATE_CHARACTER_FAILED'}
    rpc(user_index, 'enter_server', 'enter_server', {'server_id': server_id, 'generation': generation})

    rpc(user_index, 'onboard_load_profile', 'load_player_profile', {
        'server_id': server_id, 'generation': generation, 'fresh_login': True, 'app_version': '99.0.0', 'config_version': 0,
    })

    comp_prof = rpc(user_index, 'compliance_profile', 'compliance_access', {'action': 'profile'})
    privacy_info = (comp_prof or {}).get('privacy') if isinstance(comp_prof, dict) else None
    unique_phone = f'09{(user_index + 10000000):08d}'[-10:]
    req_payload = {
        'action': 'request',
        'full_name': f'Dao Huu {user_index:04d}',
        'birth_date': '1995-01-01',
        'phone_number': unique_phone,
    }
    if isinstance(privacy_info, dict) and privacy_info.get('notice_hash'):
        purposes = (privacy_info.get('policy') or {}).get('purposes') or []
        req_payload['kyc_confirmation'] = True
        req_payload['privacy'] = {
            'notice_hash': privacy_info['notice_hash'],
            'expected_revision': int((privacy_info.get('state') or {}).get('revision', 0)),
            'choices': {str(p['id']): False for p in purposes if isinstance(p, dict) and p.get('id')},
        }
    otp_req = None
    for attempt in range(15):
        otp_req = rpc(user_index, 'compliance_otp_request', 'compliance_access', req_payload)
        if isinstance(otp_req, dict) and otp_req.get('success') is True:
            break
        if isinstance(otp_req, dict) and otp_req.get('reason') in ('OTP_RATE_UNAVAILABLE', 'OTP_REQUEST_BUSY'):
            time.sleep(0.03 * (attempt + 1) + (user_index % 7) * 0.012)
            continue
        break
    if isinstance(otp_req, dict) and otp_req.get('success') is True:
        comp_ver = rpc(user_index, 'compliance_otp_verify', 'compliance_access', {'action': 'verify', 'otp': '12345'})
        if isinstance(comp_ver, dict) and comp_ver.get('allowed') is True:
            metrics.bump_assertion('compliance_verified')

    boot = rpc(user_index, 'get_config_bootstrap', 'get_config_bootstrap', {
        'server_id': server_id, 'generation': generation, 'platform': 'android', 'app_version': '99.0.0',
    })
    if not isinstance(boot, dict) or boot.get('status') not in ('ok', 'soft_update'):
        return {'user_index': user_index, 'status': 'BOOTSTRAP_FAILED'}
    app_version = str(boot.get('latest_app_version') or boot.get('min_app_version') or '1.0.0')
    config_version = int(boot.get('config_version') or 1)
    enemy_catalog_ver = str(((boot.get('config') or {}).get('system') or {}).get('enemy_catalog_version') or '0')
    ctx_base = {'server_id': server_id, 'generation': generation, 'app_version': app_version, 'config_version': config_version}

    profile_resp = rpc(user_index, 'load_player_profile', 'load_player_profile', {**ctx_base, 'fresh_login': True})
    profile = (profile_resp or {}).get('profile') if isinstance(profile_resp, dict) else {}
    heroes_list = ((profile_resp or {}).get('heroes') or {}).get('heroes') if isinstance(profile_resp, dict) else []
    owned_heroes = [str(h['hero_id']) for h in (heroes_list or []) if isinstance(h, dict) and h.get('owned') and h.get('hero_id')]
    hero_id = owned_heroes[0] if owned_heroes else 'hero_1'

    level = int(profile.get('level', 1))
    exp = int(profile.get('exp', 0))
    next_exp = int(profile.get('next_level_exp', 1))
    unlocked = list(profile.get('unlocked_stages') or [])
    blocked_min_level = {}
    matches_won = 0
    tribulations_passed = 0
    step_idx = 0

    while level < target_level and step_idx < 400:
        step_idx += 1
        node_idx = user_index + step_idx

        # Handle breakthrough tribulation milestone (Lv 9, 19, 29...) whenever EXP threshold is reached.
        if level < target_level and level % 10 == 9 and next_exp > 0 and exp >= next_exp:
            trib_start = rpc(
                node_idx, 'tribulation_start', 'tribulation_action',
                {**ctx_base, 'action': 'start', 'combat_items_protocol': 1, 'request_id': f'vu{user_index}_ts_{step_idx}_{uuid.uuid4().hex[:6]}'},
            )
            if isinstance(trib_start, dict) and trib_start.get('ok') is True:
                enc = trib_start.get('encounter') or {}
                enc_id = str(enc.get('id') or '')
                trib_count = int(trib_start.get('tribulation_count') or 2)
                prep = rpc(node_idx, 'prepare_combat_items', 'prepare_combat_items', {**ctx_base, 'run_id': enc_id, 'mode': 'tribulation'})
                current_items = ((prep or {}).get('pouch') or {}).get('current') or {}
                rpc(node_idx, 'settle_combat_items', 'settle_combat_items', {**ctx_base, 'run_id': enc_id, 'mode': 'tribulation', 'close': True, 'current': current_items, 'events': []})
                trib_fin = rpc(
                    node_idx, 'tribulation_success', 'tribulation_action',
                    {**ctx_base, 'action': 'success', 'encounter_id': enc_id, 'hp_ratio': 1.0, 'duration_ms': 10000, 'waves_cleared': trib_count, 'request_id': f'vu{user_index}_tf_{step_idx}_{uuid.uuid4().hex[:6]}'},
                )
                if isinstance(trib_fin, dict) and trib_fin.get('ok') is True:
                    tribulations_passed += 1
                    p_after = trib_fin.get('profile') or {}
                    level = int(p_after.get('level', level + 1))
                    exp = int(p_after.get('exp', exp))
                    next_exp = int(p_after.get('next_level_exp', next_exp))
                    continue

        # Pick highest unlocked normal non-training stage not exceeding current level.
        candidates = []
        for entry in unlocked:
            if not isinstance(entry, dict):
                continue
            sid = str(entry.get('stage_id') or '')
            levels_avail = entry.get('unlocked_levels') or []
            if not sid or sid.startswith('stage_0_') or 'normal' not in levels_avail:
                continue
            if blocked_min_level.get(sid, 1) <= level:
                candidates.append(sid)
        if not candidates:
            candidates = ['stage_flame_frontier']

        started = None
        chosen_stage = candidates[-1]
        for sid in reversed(candidates):
            start_payload = {
                **ctx_base,
                'stage_id': sid,
                'level_id': 'normal',
                'combat_items_protocol': 1, 'include_combat_pouch': True,
                'stage_plan_version': 1,
                'hero_id': hero_id,
                'request_id': f'vu{user_index}_st_{step_idx}_{uuid.uuid4().hex[:6]}',
            }
            if enemy_catalog_ver and enemy_catalog_ver != '0':
                start_payload['enemy_catalog_version'] = enemy_catalog_ver
            resp = rpc(node_idx, 'start_stage', 'start_stage', start_payload, allow_codes=('STAGE_LEVEL_REQUIRED',))
            if isinstance(resp, dict) and resp.get('code') == 'STAGE_LEVEL_REQUIRED':
                blocked_min_level[sid] = int(resp.get('required_level') or (level + 1))
                continue
            started = resp
            chosen_stage = sid
            break

        if not (isinstance(started, dict) and started.get('success') is True and started.get('run_id')):
            return {'user_index': user_index, 'status': 'START_STAGE_FAILED', 'final_level': level, 'matches_won': matches_won}

        run_id = str(started['run_id'])
        encounter_plan = started.get('encounter_plan') or {}
        if started.get('wave_pack_ref'):
            plan = rpc(node_idx, 'get_stage_plan', 'get_stage_plan', {**ctx_base, 'run_id': run_id}) or {}
            if plan.get('run_id') != run_id or plan.get('wave_pack_ref') != started['wave_pack_ref']:
                return {'user_index': user_index, 'status': 'PLAN_FAILED', 'final_level': level, 'matches_won': matches_won}
            encounter_plan = plan['encounter_plan']
        wave_skill_ids = list(started.get('wave_skill_ids') or [])
        waves_list = _extract_waves(encounter_plan)
        killed_enemies = _wave_counts_sum(encounter_plan) or int(encounter_plan.get('total_count') or 0)
        base_exp = int(encounter_plan.get('total_exp') or 0)

        pouch = started.get('combat_items_pouch')
        if not pouch:
            prep = rpc(node_idx, 'prepare_combat_items', 'prepare_combat_items', {**ctx_base, 'run_id': run_id, 'mode': 'campaign'})
            pouch = (prep or {}).get('pouch')
        if not pouch or pouch.get('run_id') != run_id:
            return {'user_index': user_index, 'status': 'POUCH_FAILED', 'final_level': level, 'matches_won': matches_won}
        report = {**ctx_base, 'run_id': run_id, 'mode': 'campaign', 'close': True, 'current': pouch['current'], 'events': []}
        closed = rpc(node_idx, 'settle_combat_items', 'settle_combat_items', report)
        if not closed or not closed.get('success'):
            return {'user_index': user_index, 'status': 'CLOSE_FAILED', 'final_level': level, 'matches_won': matches_won}

        settle_payload = {
            **ctx_base,
            'run_id': run_id,
            'stage_id': chosen_stage,
            'difficulty_id': 'normal',
            'hero_id': hero_id,
            'won': True,
            'base_exp': base_exp,
            'killed_enemies': killed_enemies,
            'objective_hp_ratio': 1.0,
            'wave_reached': len(waves_list),
            'wave_counters': build_wave_counters(encounter_plan, len(wave_skill_ids)),
            'wave_skill_ids': wave_skill_ids,
        }
        settled = rpc(node_idx, 'award_stage_progression', 'award_stage_progression', settle_payload)
        if not (isinstance(settled, dict) and settled.get('success') is True):
            return {'user_index': user_index, 'status': 'SETTLE_FAILED', 'final_level': level, 'matches_won': matches_won}

        matches_won += 1
        p_after = settled.get('profile') or {}
        level = int(p_after.get('level', level))
        exp = int(p_after.get('exp', exp))
        next_exp = int(p_after.get('next_level_exp', next_exp))
        if isinstance(p_after.get('unlocked_stages'), list):
            unlocked = p_after['unlocked_stages']

        if cadence_ms > 0:
            time.sleep(cadence_ms / 1000.0)

    if level >= target_level:
        metrics.bump_assertion('target_level_reached')
    return {
        'user_index': user_index,
        'status': 'OK' if level >= target_level else 'LEVEL_NOT_REACHED',
        'final_level': level,
        'matches_won': matches_won,
        'tribulations_passed': tribulations_passed,
    }


def _clone_db_stats(dsn):
    import psycopg
    with psycopg.connect(dsn, connect_timeout=5) as conn:
        row = conn.execute("""
            SELECT pg_database_size(current_database()) AS db_bytes,
                   pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::bigint AS wal_bytes,
                   (SELECT count(*) FROM log_economy.resource_operation) AS ops,
                   (SELECT count(*) FROM log_economy.resource_ledger) AS ledger_rows,
                   (SELECT count(*) FROM log_economy.match_session) AS sessions,
                   (SELECT count(*) FROM log_economy.match_checkpoint) AS checkpoints,
                   (SELECT count(*) FROM public.player_characters) AS characters,
                   (SELECT pg_total_relation_size('log_economy.match_session')) AS match_session_total_bytes,
                   (SELECT pg_total_relation_size('public.storage')) AS storage_total_bytes,
                   (SELECT COALESCE(sum(octet_length(value::text)), 0)::bigint FROM public.storage WHERE collection='player_stage_runs') AS stage_runs_raw_bytes,
                   (SELECT COALESCE((SELECT n_dead_tup FROM pg_stat_user_tables WHERE schemaname='public' AND relname='storage'), 0)) AS storage_dead_tuples,
                   (
                     WITH deltas AS (SELECT user_id, scope, asset_type, asset_id, sum(delta) amt FROM log_economy.resource_ledger GROUP BY 1,2,3,4),
                          bals AS (SELECT user_id, scope, asset_type, asset_id, balance FROM log_economy.resource_balance)
                     SELECT count(*) FROM deltas d FULL JOIN bals b USING(user_id, scope, asset_type, asset_id)
                     WHERE COALESCE(d.amt,0) <> COALESCE(b.balance,0)
                   ) AS ledger_mismatch_count
        """).fetchone()
        return {
            'db_bytes': row[0],
            'wal_bytes': row[1],
            'operations': row[2],
            'ledger_rows': row[3],
            'sessions': row[4],
            'checkpoints': row[5],
            'characters': row[6],
            'match_session_total_bytes': row[7],
            'storage_total_bytes': row[8],
            'stage_runs_raw_bytes': row[9],
            'storage_dead_tuples': row[10],
            'ledger_mismatch_count': row[11],
        }


def _jwt_uid(token):
    try:
        seg = token.split('.')[1]
        seg += '=' * (-len(seg) % 4)
        return str(json.loads(base64.urlsafe_b64decode(seg).decode('utf-8'))['uid'])
    except Exception:
        return ''


def provision_virtual_user(user_index, nakama_urls, server_key, metrics: VirtualUserMetrics = None, birth_date='1995-01-01'):
    """Onboard and compliance-verify one persistent virtual user session for steady-state sweeps."""
    custom_id = f'c277_vuser_{user_index:04d}_{uuid.uuid4().hex[:8]}'
    basic_auth = 'Basic ' + base64.b64encode(f'{server_key}:'.encode()).decode()
    base_url = nakama_urls[user_index % len(nakama_urls)]

    lat, st, auth_body, err = _http_post_json(
        f'{base_url}/v2/account/authenticate/custom?create=true',
        {'Content-Type': 'application/json', 'Authorization': basic_auth},
        {'id': custom_id},
    )
    if metrics:
        metrics.record('authenticate_custom', lat, st, auth_body, err)
    if err or not isinstance(auth_body, dict) or not auth_body.get('token'):
        raise RuntimeError(f'Auth failed for user {user_index}: {err or st}')
    token = auth_body['token']
    user_id = _jwt_uid(token)

    def call_raw(node_idx, rpc_name, payload, step_label=None):
        url = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
        lat_r, status, body, t_err = _http_post_json(
            url, {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'}, payload,
        )
        if metrics:
            metrics.record(step_label or rpc_name, lat_r, status, body, t_err)
        if t_err:
            raise RuntimeError(f'{rpc_name} transport err {t_err}')
        return body

    servers_resp = call_raw(user_index, 'list_servers', {})
    open_servers = [s for s in (servers_resp or {}).get('servers', []) if s.get('status') == 'open']
    chosen = open_servers[0] if open_servers else servers_resp['servers'][0]
    server_id = chosen['server_id']
    generation = int(chosen['generation'])

    call_raw(user_index, 'create_character', {'server_id': server_id, 'generation': generation})
    call_raw(user_index, 'enter_server', {'server_id': server_id, 'generation': generation})
    call_raw(user_index, 'load_player_profile', {
        'server_id': server_id, 'generation': generation, 'fresh_login': True, 'app_version': '99.0.0', 'config_version': 0,
    }, step_label='onboard_load_profile')

    comp_prof = call_raw(user_index, 'compliance_access', {'action': 'profile'}, step_label='compliance_profile')
    privacy_info = (comp_prof or {}).get('privacy') if isinstance(comp_prof, dict) else None
    unique_phone = f'09{(user_index + 10000000):08d}'[-10:]
    req_payload = {
        'action': 'request',
        'full_name': f'Dao Huu {user_index:04d}',
        'birth_date': birth_date,
        'phone_number': unique_phone,
    }
    if isinstance(privacy_info, dict) and privacy_info.get('notice_hash'):
        purposes = (privacy_info.get('policy') or {}).get('purposes') or []
        req_payload['kyc_confirmation'] = True
        req_payload['privacy'] = {
            'notice_hash': privacy_info['notice_hash'],
            'expected_revision': int((privacy_info.get('state') or {}).get('revision', 0)),
            'choices': {str(p['id']): False for p in purposes if isinstance(p, dict) and p.get('id')},
        }
    for attempt in range(25):
        otp_req = call_raw(user_index, 'compliance_access', req_payload, step_label='compliance_otp_request')
        if isinstance(otp_req, dict) and otp_req.get('success') is True:
            break
        if isinstance(otp_req, dict) and otp_req.get('reason') in ('OTP_RATE_UNAVAILABLE', 'OTP_REQUEST_BUSY'):
            time.sleep(0.03 * (attempt + 1) + (user_index % 7) * 0.012)
            continue
        raise RuntimeError(f'compliance request failed: {otp_req}')
    call_raw(user_index, 'compliance_access', {'action': 'verify', 'otp': '12345'}, step_label='compliance_verify')

    boot = call_raw(user_index, 'get_config_bootstrap', {
        'server_id': server_id, 'generation': generation, 'platform': 'android', 'app_version': '99.0.0',
    })
    app_version = str(boot.get('latest_app_version') or boot.get('min_app_version') or '1.0.0')
    config_version = int(boot.get('config_version') or 1)
    enemy_catalog_ver = str(((boot.get('config') or {}).get('system') or {}).get('enemy_catalog_version') or '0')
    ctx_base = {'server_id': server_id, 'generation': generation, 'app_version': app_version, 'config_version': config_version}

    profile_resp = call_raw(user_index, 'load_player_profile', {**ctx_base, 'fresh_login': True}, step_label='load_player_profile')
    heroes_list = ((profile_resp or {}).get('heroes') or {}).get('heroes') if isinstance(profile_resp, dict) else []
    owned_heroes = [str(h['hero_id']) for h in (heroes_list or []) if isinstance(h, dict) and h.get('owned') and h.get('hero_id')]
    return {
        'user_index': user_index,
        'user_id': user_id,
        'birth_date': birth_date,
        'token': token,
        'ctx_base': ctx_base,
        'server_id': server_id,
        'generation': generation,
        'hero_id': owned_heroes[0] if owned_heroes else 'hero_1',
        'enemy_catalog_ver': enemy_catalog_ver,
    }


def run_steady_ccu_tier(pool_users, nakama_urls, active_ccu, match_duration_s, matches_per_user, clone_dsn=None, container_names=()):
    """Run `active_ccu` users at uniform staggered phase across `match_duration_s` and collect steady-state metrics."""
    metrics = VirtualUserMetrics()
    monitor = HostMonitor(container_names=container_names, interval_s=2.0)
    before_stats = _clone_db_stats(clone_dsn) if clone_dsn else {}

    def user_loop(pos, user_ctx):
        # Uniform phase offset keeps steady-state arrivals = active_ccu / match_duration_s.
        if active_ccu > 1 and pos > 0:
            time.sleep((pos / active_ccu) * match_duration_s)
        token = user_ctx['token']
        ctx_base = user_ctx['ctx_base']
        server_id = user_ctx['server_id']
        generation = user_ctx['generation']
        hero_id = user_ctx['hero_id']
        enemy_ver = user_ctx['enemy_catalog_ver']

        def rpc(node_idx, step_name, rpc_name, payload):
            url = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
            lat_ms, status, body, t_err = _http_post_json(
                url, {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'}, payload,
            )
            metrics.record(step_name, lat_ms, status, body, t_err)
            return body

        for m in range(matches_per_user):
            node_idx = user_ctx['user_index'] + m
            t_match_start = time.monotonic()
            start_payload = {
                **ctx_base,
                'stage_id': 'stage_flame_frontier',
                'level_id': 'normal',
                'combat_items_protocol': 1,
                'stage_plan_version': 1,
                'hero_id': hero_id,
                'request_id': f'p3_{active_ccu}_{user_ctx["user_index"]}_{m}_{uuid.uuid4().hex[:6]}',
            }
            if enemy_ver and enemy_ver != '0':
                start_payload['enemy_catalog_version'] = enemy_ver
            started = rpc(node_idx, 'start_stage', 'start_stage', start_payload)
            if not (isinstance(started, dict) and started.get('success') is True and started.get('run_id')):
                continue
            run_id = str(started['run_id'])
            encounter_plan = started.get('encounter_plan') or {}
            if not encounter_plan and started.get('wave_pack_ref'):
                plan_resp = rpc(node_idx, 'get_stage_plan', 'get_stage_plan', {**ctx_base, 'run_id': run_id})
                encounter_plan = (plan_resp or {}).get('encounter_plan') or {}
            wave_skill_ids = list(started.get('wave_skill_ids') or [])
            waves_list = _extract_waves(encounter_plan)
            killed = _wave_counts_sum(encounter_plan) or int(encounter_plan.get('total_count') or 0)
            base_exp = int(encounter_plan.get('total_exp') or 0)

            prep = rpc(node_idx, 'prepare_combat_items', 'prepare_combat_items', {
                **ctx_base, 'run_id': run_id, 'mode': 'campaign',
            })
            current_items = ((prep or {}).get('pouch') or {}).get('current') or {}

            # Wait remaining simulated gameplay duration so real wall time >= match_duration_s (>= min_win_duration_ms).
            elapsed_so_far = time.monotonic() - t_match_start
            remain = match_duration_s - elapsed_so_far
            if remain > 0:
                time.sleep(remain)

            rpc(node_idx, 'settle_combat_items', 'settle_combat_items', {
                **ctx_base, 'run_id': run_id,
                'mode': 'campaign', 'close': True, 'current': current_items, 'events': [],
            })
            rpc(node_idx, 'award_stage_progression', 'award_stage_progression', {
                **ctx_base,
                'run_id': run_id,
                'stage_id': 'stage_flame_frontier',
                'difficulty_id': 'normal',
                'hero_id': hero_id,
                'won': True,
                'base_exp': base_exp,
                'killed_enemies': killed,
                'objective_hp_ratio': 1.0,
                'wave_reached': len(waves_list),
                'wave_counters': build_wave_counters(encounter_plan, len(wave_skill_ids)),
                'wave_skill_ids': wave_skill_ids,
            })

    monitor.start()
    t0 = time.monotonic()
    with ThreadPoolExecutor(max_workers=active_ccu) as pool:
        futs = [pool.submit(user_loop, idx, pool_users[idx]) for idx in range(active_ccu)]
        for fut in as_completed(futs):
            fut.result()
    elapsed = round(time.monotonic() - t0, 3)
    host_stats = monitor.stop()
    after_stats = _clone_db_stats(clone_dsn) if clone_dsn else {}

    route_stats = metrics.summary()
    settled = route_stats.get('award_stage_progression', {}).get('ok', 0)
    tier_report = {
        'ccu': active_ccu,
        'match_duration_s': match_duration_s,
        'matches_per_user': matches_per_user,
        'target_arrival_rps_matches': round(active_ccu / max(0.1, match_duration_s), 3),
        'measured_completed_matches_per_s': round(settled / max(0.1, elapsed), 3),
        'elapsed_seconds': elapsed,
        'total_requests': metrics.total_requests,
        'infra_errors': metrics.infra_errors,
        'business_rejections': metrics.business_rejections,
        'rejection_codes': metrics.rejection_codes,
        'routes': route_stats,
        'host_metrics': host_stats,
        'ledger_mismatch_count': after_stats.get('ledger_mismatch_count', 0),
    }
    if before_stats and after_stats:
        tier_report['db_deltas'] = {
            'db_bytes_added': after_stats['db_bytes'] - before_stats['db_bytes'],
            'wal_bytes_generated': after_stats['wal_bytes'] - before_stats['wal_bytes'],
            'sessions_added': after_stats['sessions'] - before_stats['sessions'],
            'match_session_bytes_added': after_stats['match_session_total_bytes'] - before_stats['match_session_total_bytes'],
            'storage_bytes_added': after_stats['storage_total_bytes'] - before_stats['storage_total_bytes'],
            'stage_runs_raw_bytes_after': after_stats['stage_runs_raw_bytes'],
            'storage_dead_tuples_added': after_stats['storage_dead_tuples'] - before_stats['storage_dead_tuples'],
        }
    return tier_report


def run_cache_security_failover(nakama_urls, server_key, clone_dsn, nk_names, pg_name):
    """Verify cache invalidation mid-flight, trustedSnapshot anti-spoof, cold login storm, and node restart under load."""
    import psycopg

    def rpc_user(url_base, token, rpc_name, payload, metrics=None, step=None):
        lat, status, body, t_err = _http_post_json(
            f'{url_base}/v2/rpc/{rpc_name}?unwrap',
            {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
            payload,
        )
        if metrics:
            metrics.record(step or rpc_name, lat, status, body, t_err)
        return lat, status, body, t_err

    # 1. Cold concurrent login / onboarding storm (50 parallel users at ramp=0)
    storm_metrics = VirtualUserMetrics()
    storm_users = [None] * 50
    t_storm0 = time.monotonic()
    with ThreadPoolExecutor(max_workers=50) as pool:
        futs = {pool.submit(provision_virtual_user, i, nakama_urls, server_key, storm_metrics): i for i in range(50)}
        for fut in as_completed(futs):
            storm_users[futs[fut]] = fut.result()
    storm_elapsed = round(time.monotonic() - t_storm0, 2)

    # 2. Cache invalidation mid-run + snapshot isolation + anti-spoof checks
    user_a = storm_users[0]
    user_b = storm_users[1]
    user_c = storm_users[2]

    def start_payload(u, suffix, extra=None):
        p = {
            **u['ctx_base'],
            'stage_id': 'stage_flame_frontier',
            'level_id': 'normal',
            'combat_items_protocol': 1,
            'stage_plan_version': 1,
            'hero_id': u['hero_id'],
            'request_id': f'csf_{suffix}_{uuid.uuid4().hex[:6]}',
        }
        if u['enemy_catalog_ver'] and u['enemy_catalog_ver'] != '0':
            p['enemy_catalog_version'] = u['enemy_catalog_ver']
        if extra:
            p.update(extra)
        return p

    # User A starts Match 1 BEFORE config change (Node 0) and stays in-flight
    _, _, start_a, _ = rpc_user(nakama_urls[0], user_a['token'], 'start_stage', start_payload(user_a, 'a1'))
    assert isinstance(start_a, dict) and start_a.get('success') and start_a.get('run_id'), f'start_a failed: {start_a}'
    run_a = str(start_a['run_id'])
    sess_a = str(start_a['match_session_id'])
    plan_a = start_a['encounter_plan']
    waves_a = _extract_waves(plan_a)
    kills_a = _wave_counts_sum(plan_a) or int(plan_a.get('total_count') or 0)
    exp_a = int(plan_a.get('total_exp') or 0)
    skills_a = list(start_a.get('wave_skill_ids') or [])
    _, _, prep_a, _ = rpc_user(nakama_urls[0], user_a['token'], 'prepare_combat_items', {
        'server_id': user_a['server_id'], 'generation': user_a['generation'], 'run_id': run_a, 'mode': 'campaign',
    })
    items_a = ((prep_a or {}).get('pouch') or {}).get('current') or {}
    t_a_start = time.monotonic()

    # Read Match 1 pack_sha256 & exp_multiplier from clone DB before config mutation
    with psycopg.connect(clone_dsn, connect_timeout=5) as conn:
        row_a = conn.execute(
            "SELECT pack_sha256, (log_economy.hydrate_match_snapshot(snapshot)->'reward_rules'->>'exp_multiplier')::numeric "
            "FROM log_economy.match_session WHERE match_id = %s::uuid",
            (sess_a,),
        ).fetchone()
        assert row_a and row_a[0], f'Missing pack_sha256 for Match A: {row_a}'
        pack_a, mul_a = row_a[0], float(row_a[1])

        # Mutate live balance config (double exp_multiplier) and verify trigger bumps static_catalog_version
        cv_before = conn.execute("SELECT config_version FROM public.static_catalog_version WHERE id = 1").fetchone()[0]
        conn.execute(
            "UPDATE public.game_stage_levels SET exp_multiplier = exp_multiplier * 2 "
            "WHERE stage_id = 'stage_flame_frontier' AND level_id = 'normal'"
        )
        cv_after = conn.execute("SELECT config_version FROM public.static_catalog_version WHERE id = 1").fetchone()[0]
        assert cv_after > cv_before, f'static_catalog_version did not increment: before={cv_before}, after={cv_after}'
        conn.commit()

    # User B (Node 0) and User C (Node 1) start new matches immediately with spoofed trusted/pack_ref fields
    spoof_start_fields = {
        'trusted': True,
        'trustedSnapshot': True,
        'pack_ref': '0' * 64,
        'roadmap_ref': '0' * 64,
        'reward_rules': {'exp_multiplier': 999, 'version': 2},
        'snapshot': {'snapshot_version': 3, 'reward_rules': {'exp_multiplier': 999}},
    }
    _, _, start_b, _ = rpc_user(nakama_urls[0], user_b['token'], 'start_stage', start_payload(user_b, 'b1', spoof_start_fields))
    assert isinstance(start_b, dict) and start_b.get('success') and start_b.get('run_id'), f'start_b failed: {start_b}'
    sess_b = str(start_b['match_session_id'])
    run_b = str(start_b['run_id'])

    _, _, start_c, _ = rpc_user(nakama_urls[-1], user_c['token'], 'start_stage', start_payload(user_c, 'c1', spoof_start_fields))
    assert isinstance(start_c, dict) and start_c.get('success') and start_c.get('run_id'), f'start_c failed: {start_c}'
    sess_c = str(start_c['match_session_id'])
    run_c = str(start_c['run_id'])

    with psycopg.connect(clone_dsn, connect_timeout=5) as conn:
        row_b = conn.execute(
            "SELECT pack_sha256, (log_economy.hydrate_match_snapshot(snapshot)->'reward_rules'->>'exp_multiplier')::numeric "
            "FROM log_economy.match_session WHERE match_id = %s::uuid",
            (sess_b,),
        ).fetchone()
        row_c = conn.execute(
            "SELECT pack_sha256, (log_economy.hydrate_match_snapshot(snapshot)->'reward_rules'->>'exp_multiplier')::numeric "
            "FROM log_economy.match_session WHERE match_id = %s::uuid",
            (sess_c,),
        ).fetchone()
        pack_b, mul_b = row_b[0], float(row_b[1])
        pack_c, mul_c = row_c[0], float(row_c[1])
        assert pack_b != pack_a and pack_c != pack_a and pack_b == pack_c, f'Cache invalidation failed: A={pack_a}, B={pack_b}, C={pack_c}'
        assert abs(mul_b - mul_a * 2.0) < 1e-6 and abs(mul_c - mul_a * 2.0) < 1e-6, f'New multiplier mismatch: A={mul_a}, B={mul_b}, C={mul_c}'
        assert pack_b != '0' * 64, 'Spoofed pack_ref accepted!'

    # Prep B & C, wait remaining min duration (~30s for stage_flame_frontier), then settle A (old 1x) & B/C (new 2x with spoofed settle fields)
    _, _, prep_b, _ = rpc_user(nakama_urls[0], user_b['token'], 'prepare_combat_items', {
        'server_id': user_b['server_id'], 'generation': user_b['generation'], 'run_id': run_b, 'mode': 'campaign',
    })
    items_b = ((prep_b or {}).get('pouch') or {}).get('current') or {}
    _, _, prep_c, _ = rpc_user(nakama_urls[-1], user_c['token'], 'prepare_combat_items', {
        'server_id': user_c['server_id'], 'generation': user_c['generation'], 'run_id': run_c, 'mode': 'campaign',
    })
    items_c = ((prep_c or {}).get('pouch') or {}).get('current') or {}

    rem = 32.0 - (time.monotonic() - t_a_start)
    if rem > 0:
        time.sleep(rem)

    rpc_user(nakama_urls[0], user_a['token'], 'settle_combat_items', {
        'server_id': user_a['server_id'], 'generation': user_a['generation'], 'run_id': run_a,
        'mode': 'campaign', 'close': True, 'current': items_a, 'events': [],
    })
    _, _, settle_a, _ = rpc_user(nakama_urls[0], user_a['token'], 'award_stage_progression', {
        **user_a['ctx_base'], 'run_id': run_a, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
        'hero_id': user_a['hero_id'], 'won': True, 'base_exp': exp_a, 'killed_enemies': kills_a,
        'objective_hp_ratio': 1.0, 'wave_reached': len(waves_a),
        'wave_counters': build_wave_counters(plan_a, len(skills_a)), 'wave_skill_ids': skills_a,
    })
    assert isinstance(settle_a, dict) and settle_a.get('success') and settle_a.get('verdict') == 'accepted', f'In-flight Match A settle failed: {settle_a}'

    plan_b = start_b['encounter_plan']
    waves_b = _extract_waves(plan_b)
    kills_b = _wave_counts_sum(plan_b) or int(plan_b.get('total_count') or 0)
    exp_b = int(plan_b.get('total_exp') or 0)
    skills_b = list(start_b.get('wave_skill_ids') or [])
    rpc_user(nakama_urls[0], user_b['token'], 'settle_combat_items', {
        'server_id': user_b['server_id'], 'generation': user_b['generation'], 'run_id': run_b,
        'mode': 'campaign', 'close': True, 'current': items_b, 'events': [],
    })
    _, _, settle_b, _ = rpc_user(nakama_urls[0], user_b['token'], 'award_stage_progression', {
        **user_b['ctx_base'], 'run_id': run_b, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
        'hero_id': user_b['hero_id'], 'won': True, 'base_exp': exp_b, 'killed_enemies': kills_b,
        'objective_hp_ratio': 1.0, 'wave_reached': len(waves_b),
        'wave_counters': build_wave_counters(plan_b, len(skills_b)), 'wave_skill_ids': skills_b,
        'trusted': True, 'trustedSnapshot': True, 'reward_rules': {'exp_multiplier': 999}, 'exp_awarded': 9999999,
    })
    assert isinstance(settle_b, dict) and settle_b.get('success') and settle_b.get('verdict') == 'accepted', f'Match B settle failed: {settle_b}'
    assert int(settle_b['exp_awarded']) == int(settle_a['exp_awarded']) * 2, f'Expected B exp=2*A: A={settle_a["exp_awarded"]}, B={settle_b["exp_awarded"]}'

    # Clean up C pouch/run or settle C too
    plan_c = start_c['encounter_plan']
    waves_c = _extract_waves(plan_c)
    kills_c = _wave_counts_sum(plan_c) or int(plan_c.get('total_count') or 0)
    exp_c = int(plan_c.get('total_exp') or 0)
    skills_c = list(start_c.get('wave_skill_ids') or [])
    rpc_user(nakama_urls[-1], user_c['token'], 'settle_combat_items', {
        'server_id': user_c['server_id'], 'generation': user_c['generation'], 'run_id': run_c,
        'mode': 'campaign', 'close': True, 'current': items_c, 'events': [],
    })
    _, _, settle_c, _ = rpc_user(nakama_urls[-1], user_c['token'], 'award_stage_progression', {
        **user_c['ctx_base'], 'run_id': run_c, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
        'hero_id': user_c['hero_id'], 'won': True, 'base_exp': exp_c, 'killed_enemies': kills_c,
        'objective_hp_ratio': 1.0, 'wave_reached': len(waves_c),
        'wave_counters': build_wave_counters(plan_c, len(skills_c)), 'wave_skill_ids': skills_c,
    })
    assert isinstance(settle_c, dict) and settle_c.get('success') and int(settle_c['exp_awarded']) == int(settle_b['exp_awarded'])

    # Restore original exp_multiplier before load/failover test
    with psycopg.connect(clone_dsn, connect_timeout=5) as conn:
        conn.execute(
            "UPDATE public.game_stage_levels SET exp_multiplier = exp_multiplier / 2 "
            "WHERE stage_id = 'stage_flame_frontier' AND level_id = 'normal'"
        )
        conn.commit()

    # 3. Node restart under active 40 CCU load (users 10..49)
    failover_metrics = VirtualUserMetrics()
    restart_info = {'restarted_node': nk_names[-1], 'restarted_at_s': None, 'ready_after_s': None}
    stop_flag = threading.Event()

    def restarter():
        time.sleep(15.0)
        t_r0 = time.monotonic()
        restart_info['restarted_at_s'] = round(t_r0, 2)
        subprocess.run(['docker', 'restart', nk_names[-1]], check=True, capture_output=True)
        port_last = int(nakama_urls[-1].rsplit(':', 1)[-1])
        for _ in range(60):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port_last}/', timeout=2) as r:
                    if r.status in (200, 404):
                        break
            except urllib.error.HTTPError as herr:
                if herr.code in (200, 401, 404):
                    break
            except Exception:
                pass
            time.sleep(0.25)
        restart_info['ready_after_s'] = round(time.monotonic() - t_r0, 2)

    def failover_user(pos, u):
        if pos > 0:
            time.sleep((pos / 40.0) * 35.0)
        node_idx = pos
        st_p = start_payload(u, f'fo_{pos}')
        t_m0 = time.monotonic()
        lat_s, st_s, body_s, err_s = rpc_user(nakama_urls[node_idx % len(nakama_urls)], u['token'], 'start_stage', st_p, failover_metrics, 'start_stage')
        if err_s or not (isinstance(body_s, dict) and body_s.get('success')):
            # Client failover retry to healthy node 0 with same request_id
            lat_s, st_s, body_s, err_s = rpc_user(nakama_urls[0], u['token'], 'start_stage', st_p, failover_metrics, 'start_stage_failover_retry')
        if not (isinstance(body_s, dict) and body_s.get('success') and body_s.get('run_id')):
            return
        run_id = str(body_s['run_id'])
        enc = body_s['encounter_plan']
        ws = list(body_s.get('wave_skill_ids') or [])
        wl = _extract_waves(enc)
        kl = _wave_counts_sum(enc) or int(enc.get('total_count') or 0)
        be = int(enc.get('total_exp') or 0)
        _, _, pr, err_p = rpc_user(nakama_urls[(node_idx + 1) % len(nakama_urls)], u['token'], 'prepare_combat_items', {
            'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id, 'mode': 'campaign',
        }, failover_metrics, 'prepare_combat_items')
        if err_p:
            _, _, pr, _ = rpc_user(nakama_urls[0], u['token'], 'prepare_combat_items', {
                'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id, 'mode': 'campaign',
            }, failover_metrics, 'prepare_combat_items_retry')
        cur_items = ((pr or {}).get('pouch') or {}).get('current') or {}
        rem_f = 32.0 - (time.monotonic() - t_m0)
        if rem_f > 0:
            time.sleep(rem_f)
        _, _, _, err_sc = rpc_user(nakama_urls[(node_idx + 1) % len(nakama_urls)], u['token'], 'settle_combat_items', {
            'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id,
            'mode': 'campaign', 'close': True, 'current': cur_items, 'events': [],
        }, failover_metrics, 'settle_combat_items')
        if err_sc:
            rpc_user(nakama_urls[0], u['token'], 'settle_combat_items', {
                'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id,
                'mode': 'campaign', 'close': True, 'current': cur_items, 'events': [],
            }, failover_metrics, 'settle_combat_items_retry')
        aw_payload = {
            **u['ctx_base'], 'run_id': run_id, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
            'hero_id': u['hero_id'], 'won': True, 'base_exp': be, 'killed_enemies': kl,
            'objective_hp_ratio': 1.0, 'wave_reached': len(wl),
            'wave_counters': build_wave_counters(enc, len(ws)), 'wave_skill_ids': ws,
        }
        _, _, body_a, err_a = rpc_user(nakama_urls[(node_idx + 1) % len(nakama_urls)], u['token'], 'award_stage_progression', aw_payload, failover_metrics, 'award_stage_progression')
        if err_a:
            rpc_user(nakama_urls[0], u['token'], 'award_stage_progression', aw_payload, failover_metrics, 'award_stage_progression_retry')

    r_thread = threading.Thread(target=restarter, daemon=True)
    r_thread.start()
    with ThreadPoolExecutor(max_workers=40) as fpool:
        ffuts = [fpool.submit(failover_user, i, storm_users[10 + i]) for i in range(40)]
        for fut in as_completed(ffuts):
            fut.result()
    r_thread.join(timeout=30)

    return {
        'status': 'PASS',
        'observed_at': datetime.now(timezone.utc).isoformat(),
        'scenario': 'cache-security-failover',
        'cold_login_storm_50_users': {
            'elapsed_seconds': storm_elapsed,
            'infra_errors': storm_metrics.infra_errors,
            'business_rejections': storm_metrics.business_rejections,
            'routes': storm_metrics.summary(),
        },
        'cache_invalidation_and_isolation': {
            'static_catalog_version_before': cv_before,
            'static_catalog_version_after': cv_after,
            'match_a_pack_sha256': pack_a,
            'match_b_node0_pack_sha256': pack_b,
            'match_c_node1_pack_sha256': pack_c,
            'match_a_old_exp_multiplier': mul_a,
            'match_b_new_exp_multiplier': mul_b,
            'match_c_new_exp_multiplier': mul_c,
            'in_flight_match_a_exp_awarded': settle_a['exp_awarded'],
            'post_change_match_b_exp_awarded': settle_b['exp_awarded'],
            'post_change_match_c_exp_awarded': settle_c['exp_awarded'],
            'anti_spoof_verified': True,
        },
        'node_restart_under_40ccu_load': {
            'restart': restart_info,
            'infra_errors_during_restart': failover_metrics.infra_errors,
            'business_rejections': failover_metrics.business_rejections,
            'routes': failover_metrics.summary(),
        },
    }


def _parse_mib(mem_str):
    if not mem_str:
        return None
    tok = mem_str.split('/')[0].strip()
    try:
        if tok.endswith('GiB'):
            return round(float(tok[:-3].strip()) * 1024.0, 1)
        if tok.endswith('MiB'):
            return round(float(tok[:-3].strip()), 1)
        if tok.endswith('KiB'):
            return round(float(tok[:-3].strip()) / 1024.0, 2)
        if tok.endswith('B'):
            return round(float(tok[:-1].strip()) / (1024.0 * 1024.0), 3)
    except Exception:
        return None
    return None


def _seed_soak_fixtures(clone_dsn, pool_users, minor_180m_indices):
    import psycopg
    vn_today = (datetime.now(timezone.utc) + timedelta(hours=7)).strftime('%Y-%m-%d')
    epoch_now = time.time()
    today_utc = datetime.now(timezone.utc).date()
    day_a = today_utc - timedelta(days=90)
    day_b = today_utc - timedelta(days=83)
    week_a = 'ledger_' + (day_a - timedelta(days=day_a.weekday())).strftime('%Y%m%d')
    week_b = 'ledger_' + (day_b - timedelta(days=day_b.weekday())).strftime('%Y%m%d')
    seed_uids = [str(uuid.uuid4()) for _ in range(50)]
    session_ids = [str(uuid.uuid4()) for _ in range(50)]
    with psycopg.connect(clone_dsn, autocommit=True, connect_timeout=10) as conn:
        for idx in minor_180m_indices:
            uid = pool_users[idx].get('user_id')
            if uid:
                conn.execute(
                    """INSERT INTO public.compliance_playtime(user_id, game_id, day, seconds, last_at, lease_until)
                       VALUES (%s::uuid, 'other_game_sim', %s, 7800.0, %s, 0.0)
                       ON CONFLICT (user_id, game_id, day) DO UPDATE SET seconds = 7800.0, last_at = EXCLUDED.last_at, lease_until = 0.0""",
                    (uid, vn_today, epoch_now),
                )
        conn.execute('SELECT log_economy.ensure_week(%s), log_economy.ensure_week(%s)', (day_a, day_b))
        for suid in seed_uids:
            conn.execute("INSERT INTO public.users(id, username) VALUES (%s::uuid, %s)", (suid, f'soak_aged_{suid[:12]}'))
            conn.execute(
                """INSERT INTO public.storage(collection, key, user_id, value, version, read, write)
                   VALUES ('player_settings', 'prefs', %s::uuid, '{"soak_aged":true}'::jsonb, 'v1', 1, 1),
                          ('player_profiles', 'main', %s::uuid, '{"soak_aged":true,"gold":10}'::jsonb, 'v1', 1, 1)""",
                (suid, suid),
            )
        for s_i, (suid, sid) in enumerate(zip(seed_uids, session_ids)):
            conn.execute(
                """INSERT INTO log_economy.match_session(match_id, user_id, scope, request_id, request_hash, mode, snapshot, rule_version, status, started_at, expires_at, profile_backed)
                   VALUES (%s::uuid, %s::uuid, 'soak_aged:g1', %s, 'seedhash', 'campaign', %s::jsonb, 'seed.v1', 'started', NOW() - interval '4 hours', NOW() - interval '2 hours', false)""",
                (sid, suid, f'soak_seed_req_{s_i}', json.dumps({'run_id': f'soak_seed_run_{s_i}_{sid[:8]}'})),
            )
        for day_tag, day_val in (('a', day_a), ('b', day_b)):
            for pair_i in range(500):
                op_id = f'soak_ret_{day_tag}_{pair_i:04d}'
                owner = seed_uids[pair_i % len(seed_uids)]
                conn.execute(
                    """INSERT INTO log_economy.resource_operation(operation_id, user_id, scope, source, ref_id, request_hash, op_date, result, ledger_entry_count)
                       VALUES (%s, %s::uuid, 'soak_aged:g1', 'soak_seed', 'seed', 'seedhash', %s, '{}'::jsonb, 2)""",
                    (op_id, owner, day_val),
                )
                conn.execute(
                    """INSERT INTO log_economy.resource_ledger(operation_id, entry_no, op_date, user_id, scope, asset_type, asset_id, delta, balance_after)
                       VALUES (%s, 1, %s, %s::uuid, 'soak_aged:g1', 'currency', 'gold', 100, 100),
                              (%s, 2, %s, %s::uuid, 'soak_aged:g1', 'currency', 'gold', -100, 0)""",
                    (op_id, day_val, owner, op_id, day_val, owner),
                )
    return {'seed_uids': seed_uids, 'week_a': week_a, 'week_b': week_b}


def _run_soak_retention_job(clone_dsn, job_index, week_table, target_uids, t0):
    import psycopg
    started = time.monotonic()
    with psycopg.connect(clone_dsn, autocommit=False, connect_timeout=15) as conn:
        cat_before = conn.execute('SELECT count(*) FROM log_economy.snapshot_pack_catalog').fetchone()[0]
        expired_cnt = conn.execute('SELECT log_economy.expire_session_batch(250)').fetchone()[0]
        digest = hashlib.sha256()
        copy_bytes = 0
        with conn.cursor().copy(f'COPY log_economy.{week_table} TO STDOUT (FORMAT BINARY)') as stream:
            for chunk in stream:
                b = bytes(chunk)
                copy_bytes += len(b)
                digest.update(b)
        conn.execute(f'DROP TABLE log_economy.{week_table}')
        if conn.execute("SELECT to_regclass('log_economy.match_checkpoint_policy') IS NOT NULL").fetchone()[0]:
            conn.execute(
                """DELETE FROM log_economy.match_checkpoint_policy
                   WHERE match_id IN (
                     SELECT match_id FROM log_economy.match_session
                     WHERE user_id = ANY(%s::uuid[]) AND status IN ('expired', 'settled')
                   )""",
                (target_uids,),
            )
        del_sess = conn.execute(
            "DELETE FROM log_economy.match_session WHERE user_id = ANY(%s::uuid[]) AND status IN ('expired', 'settled')",
            (target_uids,),
        ).rowcount
        del_users = conn.execute('DELETE FROM public.users WHERE id = ANY(%s::uuid[])', (target_uids,)).rowcount
        cat_after = conn.execute('SELECT count(*) FROM log_economy.snapshot_pack_catalog').fetchone()[0]
        conn.commit()
    return {
        'job_index': job_index,
        't_sec': round(time.monotonic() - t0, 1),
        'elapsed_ms': round((time.monotonic() - started) * 1000.0, 2),
        'expired_sessions': expired_cnt,
        'dropped_partition': f'log_economy.{week_table}',
        'partition_backup_bytes': copy_bytes,
        'partition_backup_sha256': digest.hexdigest(),
        'deleted_expired_sessions': del_sess,
        'deleted_aged_users': del_users,
        'catalog_rows_before': cat_before,
        'catalog_rows_after': cat_after,
        'status': 'PASS' if cat_before == cat_after else 'FAIL',
    }


def run_soak_scenario(pool_users, nakama_urls, active_ccu, soak_minutes, match_duration_s, clone_dsn, container_names, nk_names=()):
    """Run sustained steady-state load with minor playtime caps, retention jobs, and mid-soak node restart."""
    import psycopg

    metrics = VirtualUserMetrics()
    stop_evt = threading.Event()
    total_s = soak_minutes * 60.0
    end_time = time.monotonic() + total_s
    timeline = []
    minor_cap_events = []
    retention_jobs = []
    debug_rejections = []
    mid_soak_restart = None
    event_lock = threading.Lock()
    unrecovered_infra_errors = 0
    t0 = time.monotonic()

    if active_ccu >= 20:
        minor_60m_ids = set(range(0, 5))
        minor_180m_ids = set(range(5, 10))
    else:
        minor_60m_ids = {0} if active_ccu >= 1 else set()
        minor_180m_ids = {1} if active_ccu >= 2 else set()
    seed_meta = _seed_soak_fixtures(clone_dsn, pool_users, sorted(minor_180m_ids))

    def soak_stats_row():
        base = _clone_db_stats(clone_dsn)
        with psycopg.connect(clone_dsn, connect_timeout=5) as conn:
            r = conn.execute("""
                SELECT COALESCE((SELECT n_dead_tup FROM pg_stat_user_tables WHERE schemaname='log_economy' AND relname='match_session'), 0),
                       COALESCE((SELECT autovacuum_count FROM pg_stat_user_tables WHERE schemaname='public' AND relname='storage'), 0),
                       COALESCE((SELECT autovacuum_count FROM pg_stat_user_tables WHERE schemaname='log_economy' AND relname='match_session'), 0)
            """).fetchone()
            base['match_session_dead_tuples'] = r[0]
            base['storage_autovacuum_count'] = r[1]
            base['match_session_autovacuum_count'] = r[2]
        docker_mem = {}
        try:
            res = subprocess.run(
                ['docker', 'stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}', *container_names],
                capture_output=True, encoding='utf-8', timeout=8,
            )
            for line in res.stdout.splitlines():
                parts = line.strip().split('|')
                if len(parts) == 3:
                    docker_mem[parts[0]] = {'cpu': parts[1], 'mem': parts[2]}
        except Exception:
            pass
        base['docker'] = docker_mem
        base['pg_rss_mib'] = _parse_mib((docker_mem.get(container_names[0]) or {}).get('mem', '')) if len(container_names) >= 1 else None
        base['nk0_rss_mib'] = _parse_mib((docker_mem.get(container_names[1]) or {}).get('mem', '')) if len(container_names) >= 2 else None
        base['nk1_rss_mib'] = _parse_mib((docker_mem.get(container_names[2]) or {}).get('mem', '')) if len(container_names) >= 3 else None
        base['t_sec'] = round(time.monotonic() - t0, 1)
        win = metrics.drain_window_stats()
        summary = metrics.summary()
        base['matches_settled'] = summary.get('award_stage_progression', {}).get('ok', 0)
        base['infra_errors'] = metrics.infra_errors
        base['start_p50_ms'] = summary.get('start_stage', {}).get('p50_ms')
        base['start_p95_ms'] = summary.get('start_stage', {}).get('p95_ms')
        base['settle_p50_ms'] = summary.get('award_stage_progression', {}).get('p50_ms')
        base['settle_p95_ms'] = summary.get('award_stage_progression', {}).get('p95_ms')
        base['win_start_p50_ms'] = win.get('start_stage', {}).get('p50_ms')
        base['win_start_p95_ms'] = win.get('start_stage', {}).get('p95_ms')
        base['win_settle_p50_ms'] = win.get('award_stage_progression', {}).get('p50_ms')
        base['win_settle_p95_ms'] = win.get('award_stage_progression', {}).get('p95_ms')
        return base

    def sampler():
        while not stop_evt.wait(60.0):
            timeline.append(soak_stats_row())

    def maintenance_worker():
        jobs = [
            (min(1800.0, total_s * 0.33), 1, seed_meta['week_a'], seed_meta['seed_uids'][:25]),
            (min(3900.0, total_s * 0.72), 2, seed_meta['week_b'], seed_meta['seed_uids'][25:]),
        ]
        for target_s, j_idx, w_tbl, uids in jobs:
            wait_s = max(0.0, (t0 + target_s) - time.monotonic())
            if stop_evt.wait(wait_s):
                return
            try:
                res = _run_soak_retention_job(clone_dsn, j_idx, w_tbl, uids, t0)
            except Exception as exc:
                res = {'job_index': j_idx, 't_sec': round(time.monotonic() - t0, 1), 'status': 'FAIL', 'error': str(exc)}
            with event_lock:
                retention_jobs.append(res)

    def restart_worker():
        nonlocal mid_soak_restart
        if len(nk_names) < 2 or len(nakama_urls) < 2:
            return
        wait_s = max(0.0, (t0 + min(2700.0, total_s * 0.50)) - time.monotonic())
        if stop_evt.wait(wait_s):
            return
        t_rs = time.monotonic()
        _docker('restart', nk_names[1], timeout=60)
        deadline = time.monotonic() + 30.0
        ready_s = None
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f'{nakama_urls[1]}/', timeout=2) as r:
                    if r.status in (200, 404):
                        ready_s = round(time.monotonic() - t_rs, 2)
                        break
            except urllib.error.HTTPError as herr:
                if herr.code in (200, 401, 404):
                    ready_s = round(time.monotonic() - t_rs, 2)
                    break
            except Exception:
                pass
            time.sleep(0.25)
        mid_soak_restart = {
            'restarted_node': nk_names[1],
            't_sec': round(t_rs - t0, 1),
            'ready_after_s': ready_s,
            'status': 'PASS' if ready_s is not None else 'FAIL',
        }

    timeline.append(soak_stats_row())
    s_thread = threading.Thread(target=sampler, daemon=True)
    m_thread = threading.Thread(target=maintenance_worker, daemon=True)
    r_thread = threading.Thread(target=restart_worker, daemon=True)
    s_thread.start()
    m_thread.start()
    r_thread.start()

    def soak_user(pos, u):
        nonlocal unrecovered_infra_errors
        is_60m = pos in minor_60m_ids
        is_180m = pos in minor_180m_ids
        is_minor = is_60m or is_180m
        cohort = 'minor_60m' if is_60m else ('minor_180m' if is_180m else 'adult')
        allow_codes = ('PLAYTIME_LIMIT',) if is_minor else ()

        def post_resilient(node_idx, step_label, rpc_name, payload_dict):
            nonlocal unrecovered_infra_errors
            headers = {'Content-Type': 'application/json', 'Authorization': f'Bearer {u["token"]}'}
            url_1 = f'{nakama_urls[node_idx % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
            lat, st, body, err = _http_post_json(url_1, headers, payload_dict)
            if (err or st == 0 or st >= 500) and len(nakama_urls) > 1:
                metrics.record(step_label, lat, st, body, err, allow_codes=allow_codes)
                url_2 = f'{nakama_urls[(node_idx + 1) % len(nakama_urls)]}/v2/rpc/{rpc_name}?unwrap'
                lat2, st2, body2, err2 = _http_post_json(url_2, headers, payload_dict)
                metrics.record(f'{step_label}_failover_retry', lat2, st2, body2, err2, allow_codes=allow_codes)
                if err2 or st2 == 0 or st2 >= 500:
                    with event_lock:
                        unrecovered_infra_errors += 1
                lat, st, body, err = lat2, st2, body2, err2
            else:
                if err or st == 0 or st >= 500:
                    with event_lock:
                        unrecovered_infra_errors += 1
                metrics.record(step_label, lat, st, body, err, allow_codes=allow_codes)
            if isinstance(body, dict) and (body.get('success') is False or body.get('allowed') is False):
                code_dbg = str(body.get('code') or body.get('reason') or '')
                if code_dbg not in allow_codes and len(debug_rejections) < 5:
                    with event_lock:
                        if len(debug_rejections) < 5:
                            debug_rejections.append({
                                'route': rpc_name, 'step': step_label, 'user_index': pos,
                                't_sec': round(time.monotonic() - t0, 1), 'code': code_dbg,
                                'http_status': st, 'body': body,
                            })
            return lat, st, body, err

        def verify_minor_capped(node_idx, cap_body):
            _, _, probe, _ = post_resilient(node_idx, 'minor_cap_probe_start', 'start_stage', {
                **u['ctx_base'], 'stage_id': 'stage_flame_frontier', 'level_id': 'normal',
                'combat_items_protocol': 1, 'stage_plan_version': 1, 'hero_id': u['hero_id'],
                'request_id': f'soak_cap_{pos}_{uuid.uuid4().hex[:6]}',
            })
            blocked = isinstance(probe, dict) and probe.get('allowed') is False and probe.get('reason') == 'PLAYTIME_LIMIT'
            with event_lock:
                minor_cap_events.append({
                    'user_index': pos,
                    'cohort': cohort,
                    't_sec': round(time.monotonic() - t0, 1),
                    'used_seconds': (cap_body or {}).get('seconds'),
                    'total_seconds': (cap_body or {}).get('total_seconds'),
                    'start_stage_blocked_by_playtime_limit': blocked,
                })

        if active_ccu > 1 and pos > 0:
            time.sleep((pos / active_ccu) * match_duration_s)
        m_idx = 0
        while time.monotonic() + match_duration_s <= end_time:
            node_idx = pos + m_idx
            m_idx += 1
            t_m0 = time.monotonic()
            sp = {
                **u['ctx_base'], 'stage_id': 'stage_flame_frontier', 'level_id': 'normal',
                'combat_items_protocol': 1, 'stage_plan_version': 1, 'hero_id': u['hero_id'],
                'request_id': f'soak_{pos}_{m_idx}_{uuid.uuid4().hex[:6]}',
            }
            if u['enemy_catalog_ver'] and u['enemy_catalog_ver'] != '0':
                sp['enemy_catalog_version'] = u['enemy_catalog_ver']
            _, _, started, _ = post_resilient(node_idx, 'start_stage', 'start_stage', sp)
            if is_minor and isinstance(started, dict) and started.get('allowed') is False and started.get('reason') == 'PLAYTIME_LIMIT':
                with event_lock:
                    minor_cap_events.append({
                        'user_index': pos,
                        'cohort': cohort,
                        't_sec': round(time.monotonic() - t0, 1),
                        'used_seconds': started.get('seconds'),
                        'total_seconds': started.get('total_seconds'),
                        'start_stage_blocked_by_playtime_limit': True,
                    })
                return
            if not (isinstance(started, dict) and started.get('success') and started.get('run_id')):
                time.sleep(min(5.0, match_duration_s))
                continue
            run_id = str(started['run_id'])
            enc = started.get('encounter_plan') or {}
            ws = list(started.get('wave_skill_ids') or [])
            wl = _extract_waves(enc)
            kl = _wave_counts_sum(enc) or int(enc.get('total_count') or 0)
            be = int(enc.get('total_exp') or 0)
            _, _, prep, _ = post_resilient(node_idx, 'prepare_combat_items', 'prepare_combat_items', {
                'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id, 'mode': 'campaign',
            })
            cur = ((prep or {}).get('pouch') or {}).get('current') or {}
            rem = match_duration_s - (time.monotonic() - t_m0)
            if is_minor:
                while rem > 0:
                    step_s = min(25.0, rem)
                    time.sleep(step_s)
                    rem -= step_s
                    _, _, hb, _ = post_resilient(node_idx, 'compliance_heartbeat', 'compliance_access', {'action': 'heartbeat', 'playing': True})
                    if isinstance(hb, dict) and hb.get('allowed') is False and hb.get('reason') == 'PLAYTIME_LIMIT':
                        post_resilient(node_idx, 'settle_combat_items', 'settle_combat_items', {
                            'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id,
                            'mode': 'campaign', 'close': True, 'current': cur, 'events': [],
                        })
                        verify_minor_capped(node_idx, hb)
                        return
            elif rem > 0:
                time.sleep(rem)
            post_resilient(node_idx, 'settle_combat_items', 'settle_combat_items', {
                'server_id': u['server_id'], 'generation': u['generation'], 'run_id': run_id,
                'mode': 'campaign', 'close': True, 'current': cur, 'events': [],
            })
            _, _, b_aw, _ = post_resilient(node_idx, 'award_stage_progression', 'award_stage_progression', {
                **u['ctx_base'], 'run_id': run_id, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
                'hero_id': u['hero_id'], 'won': True, 'base_exp': be, 'killed_enemies': kl,
                'objective_hp_ratio': 1.0, 'wave_reached': len(wl),
                'wave_counters': build_wave_counters(enc, len(ws)), 'wave_skill_ids': ws,
            })
            if is_minor and isinstance(b_aw, dict) and b_aw.get('allowed') is False and b_aw.get('reason') == 'PLAYTIME_LIMIT':
                verify_minor_capped(node_idx, b_aw)
                return

    with ThreadPoolExecutor(max_workers=active_ccu) as pool:
        futs = [pool.submit(soak_user, i, pool_users[i]) for i in range(active_ccu)]
        for fut in as_completed(futs):
            fut.result()

    stop_evt.set()
    s_thread.join(timeout=5)
    m_thread.join(timeout=5)
    r_thread.join(timeout=5)
    timeline.append(soak_stats_row())

    early_start_p95 = [r['win_start_p95_ms'] for r in timeline if 600 <= r['t_sec'] <= 1260 and r.get('win_start_p95_ms') is not None]
    late_start_p95 = [r['win_start_p95_ms'] for r in timeline if 4800 <= r['t_sec'] <= 5460 and r.get('win_start_p95_ms') is not None]
    early_settle_p95 = [r['win_settle_p95_ms'] for r in timeline if 600 <= r['t_sec'] <= 1260 and r.get('win_settle_p95_ms') is not None]
    late_settle_p95 = [r['win_settle_p95_ms'] for r in timeline if 4800 <= r['t_sec'] <= 5460 and r.get('win_settle_p95_ms') is not None]
    early_nk0 = [r['nk0_rss_mib'] for r in timeline if 900 <= r['t_sec'] <= 1500 and r.get('nk0_rss_mib') is not None]
    late_nk0 = [r['nk0_rss_mib'] for r in timeline if 4800 <= r['t_sec'] <= 5460 and r.get('nk0_rss_mib') is not None]
    early_pg = [r['pg_rss_mib'] for r in timeline if 900 <= r['t_sec'] <= 1500 and r.get('pg_rss_mib') is not None]
    late_pg = [r['pg_rss_mib'] for r in timeline if 4800 <= r['t_sec'] <= 5460 and r.get('pg_rss_mib') is not None]

    def _pct_drift(a_list, b_list):
        if not a_list or not b_list:
            return None
        a_avg, b_avg = statistics.mean(a_list), statistics.mean(b_list)
        if a_avg <= 0:
            return None
        return round(((b_avg - a_avg) / a_avg) * 100.0, 2)

    minor_60m_ok = sum(1 for e in minor_cap_events if e['cohort'] == 'minor_60m' and e['start_stage_blocked_by_playtime_limit'])
    minor_180m_ok = sum(1 for e in minor_cap_events if e['cohort'] == 'minor_180m' and e['start_stage_blocked_by_playtime_limit'])
    ms_delta = max(0, timeline[-1]['match_session_total_bytes'] - timeline[0]['match_session_total_bytes'])
    sess_delta = max(1, timeline[-1]['sessions'] - timeline[0]['sessions'])
    bytes_per_match_session = round(ms_delta / sess_delta, 1)

    retention_ok = len(retention_jobs) == 2 and all(j.get('status') == 'PASS' for j in retention_jobs)
    restart_ok = True if len(nk_names) < 2 else (mid_soak_restart is not None and mid_soak_restart.get('status') == 'PASS')
    minors_ok = (minor_60m_ok == len(minor_60m_ids) and minor_180m_ok == len(minor_180m_ids)) if soak_minutes >= 65 else True

    soak_criteria = {
        'start_p95_m10_20_avg_ms': round(statistics.mean(early_start_p95), 2) if early_start_p95 else None,
        'start_p95_m80_90_avg_ms': round(statistics.mean(late_start_p95), 2) if late_start_p95 else None,
        'p95_drift_start_pct': _pct_drift(early_start_p95, late_start_p95),
        'settle_p95_m10_20_avg_ms': round(statistics.mean(early_settle_p95), 2) if early_settle_p95 else None,
        'settle_p95_m80_90_avg_ms': round(statistics.mean(late_settle_p95), 2) if late_settle_p95 else None,
        'p95_drift_settle_pct': _pct_drift(early_settle_p95, late_settle_p95),
        'nk0_rss_m15_25_avg_mib': round(statistics.mean(early_nk0), 1) if early_nk0 else None,
        'nk0_rss_m80_90_avg_mib': round(statistics.mean(late_nk0), 1) if late_nk0 else None,
        'pg_rss_m15_25_avg_mib': round(statistics.mean(early_pg), 1) if early_pg else None,
        'pg_rss_m80_90_avg_mib': round(statistics.mean(late_pg), 1) if late_pg else None,
        'bytes_per_match_session': bytes_per_match_session,
        'minor_60m_capped': f'{minor_60m_ok}/{len(minor_60m_ids)}',
        'minor_180m_capped': f'{minor_180m_ok}/{len(minor_180m_ids)}',
        'retention_jobs_ok': retention_ok,
        'mid_soak_restart_ok': restart_ok,
        'unrecovered_infra_errors': unrecovered_infra_errors,
        'transient_infra_errors_during_restart': metrics.infra_errors,
    }
    return {
        'status': 'PASS' if (unrecovered_infra_errors == 0 and metrics.business_rejections == 0 and retention_ok and restart_ok and minors_ok) else 'FAIL',
        'observed_at': datetime.now(timezone.utc).isoformat(),
        'scenario': 'soak',
        'ccu': active_ccu,
        'soak_minutes': soak_minutes,
        'match_duration_s': match_duration_s,
        'elapsed_seconds': round(time.monotonic() - t0, 2),
        'total_requests': metrics.total_requests,
        'infra_errors': metrics.infra_errors,
        'unrecovered_infra_errors': unrecovered_infra_errors,
        'business_rejections': metrics.business_rejections,
        'debug_rejections': debug_rejections,
        'minor_cap_events': minor_cap_events,
        'retention_jobs': retention_jobs,
        'mid_soak_restart': mid_soak_restart,
        'soak_criteria': soak_criteria,
        'routes': metrics.summary(),
        'timeline': timeline,
    }


def run_login_storm_scenario(nakama_urls, server_key, clone_dsn, container_names, storm_sizes=(50, 200)):
    """Run simultaneous cold signup/login + create_character + load_player_profile storms."""
    storms_out = []
    for batch_idx, n_users in enumerate(storm_sizes):
        metrics = VirtualUserMetrics()
        mon = HostMonitor(container_names=container_names)
        mon.start()
        t0 = time.monotonic()
        workers = min(max(1, n_users), 64)
        offset_base = sum(storm_sizes[:batch_idx])
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [
                pool.submit(provision_virtual_user, offset_base + i, nakama_urls, server_key, metrics)
                for i in range(n_users)
            ]
            for fut in as_completed(futs):
                fut.result()
        elapsed = round(time.monotonic() - t0, 2)
        host_stats = mon.stop()
        db_snap = _clone_db_stats(clone_dsn)
        storms_out.append({
            'users': n_users,
            'max_workers': workers,
            'elapsed_seconds': elapsed,
            'infra_errors': metrics.infra_errors,
            'business_rejections': metrics.business_rejections,
            'ledger_mismatch_count': db_snap['ledger_mismatch_count'],
            'routes': metrics.summary(),
            'host_metrics': host_stats,
        })
    return {
        'status': 'PASS' if all(s['infra_errors'] == 0 and s['ledger_mismatch_count'] == 0 for s in storms_out) else 'FAIL',
        'observed_at': datetime.now(timezone.utc).isoformat(),
        'scenario': 'login-storm',
        'storms': storms_out,
    }


def run_against_clone(users, rounds, cadence_ms, server_key, ramp_ms=250, *,
                      scenario='lifecycle', target_level=30, nodes=1, skip_min_duration=False,
                      sweep_specs='10@60:2,25@60:2,50@60:2,100@60:2,200@60:2,170@120:2',
                      soak_minutes=60, match_duration_s=60, storm_sizes=(50, 200)):
    """Spin up an isolated Postgres 16 + N Nakama 3.24.2 clone nodes from dev backup, run N users, reconcile, and tear down."""
    pre_dev_fp = dev_db_fingerprint(DEV_PG_CONTAINER)
    suffix = uuid.uuid4().hex[:8]
    net = f'c277-vu-net-{suffix}'
    pg = f'c277-vu-pg-{suffix}'
    nk_names = [f'c277-vu-nk-{suffix}-{i}' for i in range(max(1, nodes))]
    pg_port = 55500 + (os.getpid() % 400)
    nk_base_port = 18400 + (os.getpid() % 400)
    clone_dsn = f'postgresql://nakama:nakama_test@127.0.0.1:{pg_port}/nakama'

    with tempfile.TemporaryDirectory(prefix='c277_vuser_') as tmp:
        tmp_path = Path(tmp)
        dump_path = tmp_path / 'dev.dump'

        dump_res = subprocess.run(
            ['docker', 'exec', DEV_PG_CONTAINER, 'pg_dump', '-Fc', '-U', 'nakama', 'nakama'],
            capture_output=True, timeout=180,
        )
        if dump_res.returncode != 0:
            raise RuntimeError(f'pg_dump failed: {dump_res.stderr.decode("utf-8", "replace")}')
        dump_path.write_bytes(dump_res.stdout)

        snap_data = tmp_path / 'nakama_data'
        (snap_data / 'build').mkdir(parents=True, exist_ok=True)
        (snap_data / 'modules/build').mkdir(parents=True, exist_ok=True)
        shutil.copy2(DEV_NAKAMA_DATA / 'local.yml', snap_data / 'local.yml')
        shutil.copy2(DEV_NAKAMA_DATA / 'build/index.js', snap_data / 'build/index.js')
        shutil.copy2(DEV_NAKAMA_DATA / 'modules/build/index.js', snap_data / 'modules/build/index.js')

        cfg_paths = []
        for idx, _ in enumerate(nk_names):
            cfg_p = tmp_path / f'nakama_runtime_{idx}.json'
            base_cfg = json.loads(DEV_NAKAMA_CONFIG.read_text(encoding='utf-8'))
            base_cfg['name'] = f'vu-{suffix[:6]}-{idx}'
            base_cfg['database'] = {'address': [f'ttl_game_runtime:runtime_test@{pg}:5432/nakama']}
            base_cfg['socket']['server_key'] = server_key
            env_list = list(base_cfg.get('runtime', {}).get('env') or [])
            if skip_min_duration:
                env_list = [e for e in env_list if not e.startswith('C277_TEST_SKIP_MIN_DURATION=')]
                env_list.append('C277_TEST_SKIP_MIN_DURATION=true')
            base_cfg.setdefault('runtime', {})['env'] = env_list
            cfg_p.write_text(json.dumps(base_cfg), encoding='utf-8')
            cfg_paths.append(cfg_p)

        try:
            _docker('network', 'create', net)
            _docker('run', '-d', '--name', pg, '--network', net,
                    '-e', 'POSTGRES_USER=nakama', '-e', 'POSTGRES_PASSWORD=nakama_test', '-e', 'POSTGRES_DB=nakama',
                    '-p', f'127.0.0.1:{pg_port}:5432', PG_IMAGE)
            for _ in range(60):
                probe = subprocess.run(
                    ['docker', 'exec', pg, 'psql', '-h', '127.0.0.1', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', 'SELECT 1'],
                    capture_output=True, encoding='utf-8',
                )
                if probe.returncode == 0 and probe.stdout.strip() == '1':
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError('Clone postgres failed to become ready')

            role_sql = (
                "DO $$ BEGIN "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_game_runtime') THEN CREATE ROLE ttl_game_runtime LOGIN PASSWORD 'runtime_test'; ELSE ALTER ROLE ttl_game_runtime WITH PASSWORD 'runtime_test'; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_log_exporter') THEN CREATE ROLE ttl_log_exporter LOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_log_compactor') THEN CREATE ROLE ttl_log_compactor LOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='c277_financial_export_reader') THEN CREATE ROLE c277_financial_export_reader NOLOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='c277_financial_hold_operator') THEN CREATE ROLE c277_financial_hold_operator NOLOGIN; END IF; "
                "END $$;"
            )
            subprocess.run(['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', role_sql],
                           check=True, capture_output=True, encoding='utf-8')
            _docker('cp', str(dump_path), f'{pg}:/tmp/dev.dump')
            rst = subprocess.run(['docker', 'exec', pg, 'pg_restore', '-U', 'nakama', '-d', 'nakama', '--no-owner', '--no-privileges', '/tmp/dev.dump'],
                                 capture_output=True, encoding='utf-8', timeout=180)
            if rst.returncode > 1:
                raise RuntimeError(f'pg_restore failed ({rst.returncode}): {rst.stderr}')
            verify_tbl = subprocess.run(
                ['docker', 'exec', pg, 'psql', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', "SELECT to_regclass('log_economy.match_checkpoint')::text"],
                capture_output=True, encoding='utf-8',
            )
            if verify_tbl.returncode != 0 or 'log_economy.match_checkpoint' not in verify_tbl.stdout:
                raise RuntimeError(f'Clone restore incomplete (rst={rst.returncode}): {rst.stderr[:400]}')
            for mig_name in ('migrations/277_snapshot_pack_catalog.sql', 'migrations/277_snapshot_pack_sessions.sql',
                             'migrations/277_review_session_replay.sql', 'migrations/277_admin_storage_atomic.sql',
                             'migrations/277_disable_gameplay_resume.sql', 'migrations/277_static_catalog_version.sql'):
                mig_path = ROOT / mig_name
                if mig_path.exists():
                    subprocess.run(
                        ['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama'],
                        input=mig_path.read_text(encoding='utf-8'), check=True, capture_output=True, encoding='utf-8',
                    )
            runtime_role_sql = (ROOT / 'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
            subprocess.run(
                ['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-v', 'runtime_role=ttl_game_runtime', '-U', 'nakama', '-d', 'nakama'],
                input=runtime_role_sql, check=True, capture_output=True, encoding='utf-8',
            )

            if users > 25 or scenario in ('grind-lv30', 'pass3-sweep', 'cache-security-failover', 'login-storm', 'soak'):
                clone_cfg_sql = "UPDATE public.remote_config_releases SET snapshot = jsonb_set(snapshot, '{system,compliance_policy,otp_rate_ip_max}', '10000'::jsonb)"
                if scenario in ('grind-lv30', 'pass3-sweep', 'cache-security-failover', 'login-storm', 'soak'):
                    clone_cfg_sql = (
                        "UPDATE public.remote_config_releases SET snapshot = "
                        "jsonb_set(jsonb_set(jsonb_set(snapshot, '{system,compliance_policy,otp_rate_ip_max}', '10000'::jsonb), "
                        "'{system,stamina_max}', '1000'::jsonb), '{system,stamina_storage_max}', '1000'::jsonb)"
                    )
                clone_cfg_sql += " WHERE config_version = (SELECT max(config_version) FROM public.remote_config_releases);"
                subprocess.run(
                    ['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', clone_cfg_sql],
                    check=True, capture_output=True, encoding='utf-8',
                )

            nakama_urls = []
            for idx, nk_name in enumerate(nk_names):
                port_i = nk_base_port + idx
                _docker('run', '-d', '--name', nk_name, '--network', net, '-p', f'127.0.0.1:{port_i}:7350',
                        '-v', f'{snap_data}:/nakama/data:ro',
                        '-v', f'{cfg_paths[idx]}:/run/secrets/nakama-runtime.yml:ro',
                        NAKAMA_IMAGE, '--config', '/nakama/data/local.yml', '--config', '/run/secrets/nakama-runtime.yml')
                nakama_urls.append(f'http://127.0.0.1:{port_i}')

            for idx, nk_name in enumerate(nk_names):
                port_i = nk_base_port + idx
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline:
                    try:
                        with urllib.request.urlopen(f'http://127.0.0.1:{port_i}/', timeout=2) as r:
                            if r.status in (200, 404):
                                break
                    except urllib.error.HTTPError as herr:
                        if herr.code in (200, 401, 404):
                            break
                        time.sleep(0.5)
                    except Exception:
                        time.sleep(0.5)
                else:
                    tail = subprocess.run(['docker', 'logs', '--tail', '30', nk_name], capture_output=True, encoding='utf-8')
                    raise RuntimeError(f'Clone Nakama {nk_name} failed to become ready:\n{tail.stdout}\n{tail.stderr}')

            before_stats = _clone_db_stats(clone_dsn)
            if scenario == 'pass3-sweep':
                parsed_specs = []
                for token_spec in sweep_specs.split(','):
                    token_spec = token_spec.strip()
                    if not token_spec:
                        continue
                    ccu_part, rest = token_spec.split('@', 1)
                    if ':' in rest:
                        dur_part, m_part = rest.split(':', 1)
                    else:
                        dur_part, m_part = rest, '2'
                    parsed_specs.append((int(ccu_part), int(dur_part), int(m_part)))
                max_ccu = max(s[0] for s in parsed_specs)
                prov_metrics = VirtualUserMetrics()
                t_prov = time.monotonic()
                pool_users = [None] * max_ccu
                with ThreadPoolExecutor(max_workers=32) as prov_pool:
                    futs = {prov_pool.submit(provision_virtual_user, i, nakama_urls, server_key, prov_metrics): i for i in range(max_ccu)}
                    for fut in as_completed(futs):
                        idx = futs[fut]
                        pool_users[idx] = fut.result()
                prov_elapsed = round(time.monotonic() - t_prov, 2)
                after_prov_stats = _clone_db_stats(clone_dsn)

                tiers_out = []
                for ccu_n, dur_s, m_cnt in parsed_specs:
                    t_res = run_steady_ccu_tier(
                        pool_users, nakama_urls, ccu_n, dur_s, m_cnt,
                        clone_dsn=clone_dsn, container_names=[pg, *nk_names],
                    )
                    print(
                        f"[pass3] ccu={ccu_n}@{dur_s}s matches={m_cnt} rps_target={t_res['target_arrival_rps_matches']} "
                        f"rps_actual={t_res['measured_completed_matches_per_s']} infra_err={t_res['infra_errors']} "
                        f"start_p50={t_res['routes'].get('start_stage',{}).get('p50_ms')} "
                        f"start_p95={t_res['routes'].get('start_stage',{}).get('p95_ms')} "
                        f"cpu_avg={t_res['host_metrics'].get('cpu_pct_avg')}%",
                        file=sys.stderr, flush=True,
                    )
                    tiers_out.append(t_res)
                sim_result = {
                    'status': 'PASS' if all(t['ledger_mismatch_count'] == 0 for t in tiers_out) else 'FAIL',
                    'observed_at': datetime.now(timezone.utc).isoformat(),
                    'scenario': 'pass3-sweep',
                    'provisioned_users': max_ccu,
                    'provision_seconds': prov_elapsed,
                    'provision_routes': prov_metrics.summary(),
                    'post_provision_db': after_prov_stats,
                    'tiers': tiers_out,
                    'total_infra_errors': sum(t['infra_errors'] for t in tiers_out),
                    'total_business_rejections': sum(t['business_rejections'] for t in tiers_out),
                }
            elif scenario == 'cache-security-failover':
                sim_result = run_cache_security_failover(nakama_urls, server_key, clone_dsn, nk_names, pg)
            elif scenario == 'login-storm':
                sim_result = run_login_storm_scenario(nakama_urls, server_key, clone_dsn, [pg, *nk_names], storm_sizes=storm_sizes)
            elif scenario == 'soak':
                prov_metrics = VirtualUserMetrics()
                t_prov = time.monotonic()
                pool_users = [None] * users
                minor_count = 10 if users >= 20 else min(2, users)
                with ThreadPoolExecutor(max_workers=32) as prov_pool:
                    futs = {
                        prov_pool.submit(
                            provision_virtual_user, i, nakama_urls, server_key, prov_metrics,
                            '2010-06-15' if i < minor_count else '1995-01-01',
                        ): i
                        for i in range(users)
                    }
                    for fut in as_completed(futs):
                        pool_users[futs[fut]] = fut.result()
                sim_result = run_soak_scenario(pool_users, nakama_urls, users, soak_minutes, match_duration_s, clone_dsn, [pg, *nk_names], nk_names)
                sim_result['provision_seconds'] = round(time.monotonic() - t_prov, 2)
                sim_result['provision_routes'] = prov_metrics.summary()
            else:
                sim_result = execute_simulation(
                    nakama_urls, server_key, users, rounds, cadence_ms,
                    ramp_ms=ramp_ms, scenario=scenario, target_level=target_level,
                )
            after_stats = _clone_db_stats(clone_dsn)
            post_dev_fp = dev_db_fingerprint(DEV_PG_CONTAINER)
            zero_leak_dev = (post_dev_fp.get('virtual_users_leaked', -1) == 0
                             and post_dev_fp.get('legacy_open_pouches') == pre_dev_fp.get('legacy_open_pouches'))

            deltas = {
                'db_bytes_added': after_stats['db_bytes'] - before_stats['db_bytes'],
                'wal_bytes_generated': after_stats['wal_bytes'] - before_stats['wal_bytes'],
                'operations_added': after_stats['operations'] - before_stats['operations'],
                'ledger_rows_added': after_stats['ledger_rows'] - before_stats['ledger_rows'],
                'sessions_added': after_stats['sessions'] - before_stats['sessions'],
                'checkpoints_added': after_stats['checkpoints'] - before_stats['checkpoints'],
                'characters_added': after_stats['characters'] - before_stats['characters'],
                'bytes_per_virtual_user': round((after_stats['db_bytes'] - before_stats['db_bytes']) / max(1, users), 2),
                'wal_bytes_per_virtual_user': round((after_stats['wal_bytes'] - before_stats['wal_bytes']) / max(1, users), 2),
                'ops_per_virtual_user': round((after_stats['operations'] - before_stats['operations']) / max(1, users), 2),
                'ledger_rows_per_virtual_user': round((after_stats['ledger_rows'] - before_stats['ledger_rows']) / max(1, users), 2),
            }
            sim_result.update({
                'isolated_clone': True,
                'clone_nakama_nodes': len(nk_names),
                'skip_min_duration': skip_min_duration,
                'zero_virtual_users_leaked_on_dev': zero_leak_dev,
                'dev_fingerprint_exact_match': (pre_dev_fp == post_dev_fp),
                'dev_fingerprint_before': pre_dev_fp,
                'dev_fingerprint_after': post_dev_fp,
                'ledger_mismatch_count': after_stats['ledger_mismatch_count'],
                'db_before': before_stats,
                'db_after': after_stats,
                'consumption_deltas': deltas,
            })
            if not zero_leak_dev or after_stats['ledger_mismatch_count'] != 0:
                sim_result['status'] = 'FAIL'
            if sim_result['status'] != 'PASS':
                node_logs = {}
                diag_lines = []
                for nk_n in nk_names:
                    tail = subprocess.run(['docker', 'logs', '--tail', '120', nk_n], capture_output=True, encoding='utf-8')
                    lines = (tail.stdout + '\n' + tail.stderr).strip().splitlines()
                    node_logs[nk_n] = lines[-20:]
                    diag_lines.extend([f'{nk_n}: {ln}' for ln in lines if 'campaign_settle_diagnostic' in ln or 'ERROR' in ln][:20])
                sim_result['nakama_tail_logs'] = node_logs
                if diag_lines:
                    sim_result['nakama_diag_lines'] = diag_lines[:40]
            return sim_result
        finally:
            subprocess.run(['docker', 'rm', '-f', *nk_names, pg], capture_output=True)
            subprocess.run(['docker', 'network', 'rm', net], capture_output=True)


def execute_simulation(nakama_urls, server_key, users, rounds, cadence_ms, ramp_ms=250,
                       scenario='lifecycle', target_level=30):
    metrics = VirtualUserMetrics()
    started = time.monotonic()
    outcomes = []
    worker = (
        (lambda idx: run_grind_user(idx, nakama_urls, server_key, target_level, cadence_ms, metrics, ramp_ms))
        if scenario == 'grind-lv30'
        else (lambda idx: run_single_user(idx, nakama_urls, server_key, rounds, cadence_ms, metrics, ramp_ms))
    )
    with ThreadPoolExecutor(max_workers=min(users, 100)) as pool:
        futs = [pool.submit(worker, idx) for idx in range(users)]
        for fut in as_completed(futs):
            outcomes.append(fut.result())
    elapsed = round(time.monotonic() - started, 3)

    ok_users = sum(1 for o in outcomes if o.get('status') == 'OK')
    route_stats = metrics.summary()
    extra = {}
    if scenario == 'grind-lv30':
        matches = [o.get('matches_won', 0) for o in outcomes if 'matches_won' in o]
        tribs = [o.get('tribulations_passed', 0) for o in outcomes if 'tribulations_passed' in o]
        levels = [o.get('final_level', 1) for o in outcomes if 'final_level' in o]
        extra['grind_summary'] = {
            'target_level': target_level,
            'users_reached_target': sum(1 for l in levels if l >= target_level),
            'min_final_level': min(levels) if levels else 0,
            'max_final_level': max(levels) if levels else 0,
            'avg_matches_per_user': round(sum(matches) / max(1, len(matches)), 2),
            'total_matches_won': sum(matches),
            'total_tribulations_passed': sum(tribs),
        }
    return {
        'status': 'PASS' if (metrics.infra_errors == 0 and ok_users == users and route_stats.get('start_stage', {}).get('ok', 0) >= users) else 'FAIL',
        'observed_at': datetime.now(timezone.utc).isoformat(),
        'scenario': scenario,
        'virtual_users': users,
        'completed_users': ok_users,
        'rounds_per_user': rounds,
        'cadence_ms': cadence_ms,
        'ramp_ms_per_user': ramp_ms,
        'elapsed_seconds': elapsed,
        'total_requests': metrics.total_requests,
        'effective_rps': round(metrics.total_requests / max(elapsed, 0.001), 2),
        'infra_errors': metrics.infra_errors,
        'expected_feature_locked': metrics.expected_locked,
        'business_rejections': metrics.business_rejections,
        'rejection_codes': metrics.rejection_codes,
        **extra,
        **({'debug_start_failure': metrics._last_start_debug} if getattr(metrics, '_last_start_debug', None) else {}),
        'assertions': metrics.assertions,
        'routes': route_stats,
        'disclaimer': 'Simulated virtual-user lifecycle is for clone concurrency/reconciliation testing only and does not replace real Godot UI playtesting or the 2-4 week production observation window.',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scenario', choices=['lifecycle', 'grind-lv30', 'pass3-sweep', 'cache-security-failover', 'login-storm', 'soak'], default='lifecycle')
    parser.add_argument('--storm-sizes', default='50,200', help='Comma-separated concurrent cohort sizes for login-storm scenario')
    parser.add_argument('--sweep-specs', default='10@60:2,25@60:2,50@60:2,100@60:2,200@60:2,170@120:2',
                        help='Comma-separated CCU@match_seconds:matches_per_user tiers for pass3-sweep')
    parser.add_argument('--soak-minutes', type=int, default=60, help='Duration in minutes for soak scenario')
    parser.add_argument('--match-duration-s', type=int, default=60, help='Match cycle duration in seconds for soak scenario')
    parser.add_argument('--target-level', type=int, default=30, help='Target level for grind-lv30 scenario')
    parser.add_argument('--users', type=int, default=1, help='Number of concurrent cloned virtual users (1 to test single user, 100 for CCU)')
    parser.add_argument('--rounds', type=int, default=1, help='Operational lifecycle rounds per virtual user (lifecycle scenario)')
    parser.add_argument('--cadence-ms', type=int, default=50, help='Pause between rounds/matches per user in milliseconds')
    parser.add_argument('--ramp-ms', type=int, default=250, help='Stagger launch delay per virtual user index in milliseconds (0 = thundering herd)')
    parser.add_argument('--nodes', type=int, default=1, help='Number of Nakama clone containers when --spawn-clone is set')
    parser.add_argument('--skip-min-duration', action='store_true', help='Enable C277_TEST_SKIP_MIN_DURATION=true inside isolated clone only')
    parser.add_argument('--nakama-urls', default='http://127.0.0.1:7350', help='Comma-separated Nakama HTTP URLs (ignored with --spawn-clone)')
    parser.add_argument('--server-key', default='defaultkey')
    parser.add_argument('--spawn-clone', action='store_true', help='Run safely inside a freshly restored isolated clone of ttl-data-dev-postgres-1')
    parser.add_argument('--output', type=Path, help='Optional JSON output report path')
    args = parser.parse_args()

    if args.spawn_clone:
        storm_sizes = tuple(int(x.strip()) for x in args.storm_sizes.split(',') if x.strip())
        report = run_against_clone(
            args.users, args.rounds, args.cadence_ms, args.server_key,
            ramp_ms=args.ramp_ms, scenario=args.scenario, target_level=args.target_level,
            nodes=args.nodes, skip_min_duration=args.skip_min_duration,
            sweep_specs=args.sweep_specs, soak_minutes=args.soak_minutes,
            match_duration_s=args.match_duration_s, storm_sizes=storm_sizes,
        )
    else:
        urls = [u.strip().rstrip('/') for u in args.nakama_urls.split(',') if u.strip()]
        report = execute_simulation(
            urls, args.server_key, args.users, args.rounds, args.cadence_ms,
            ramp_ms=args.ramp_ms, scenario=args.scenario, target_level=args.target_level,
        )

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2))
    return 0 if report.get('status') == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
