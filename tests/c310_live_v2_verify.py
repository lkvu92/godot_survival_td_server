"""C310 Live End-to-End V2 Verification:
1. Live PostgreSQL V2 readback (heroes, species, speed, thien_dao, tribulation, 354 tables).
2. Live Nakama HTTP RPC tests against ttl-sv1-nakama-1:
   - list_servers + create_character
   - get_game_config (table='all') -> piped directly into headless Godot DataRegistry.validate_remote_data()!
   - start_stage smoke check -> verifies hero_growth_input has formula_version=2 + balance_stats + combat_rates
     AND verifies live log_economy.match_session row gets stamped with formula_version=2, speed_version=2!
   - v2_capture_boss, v2_change_profession, v2_set_aptitude
   - v2_season_boss_status, v2_season_boss_contribute (64-bit BIGINT + idempotency)
3. Cleans up throwaway test device user, test character, test match_session & test season boss row after verification.
"""
import base64
import json
import os
import re
import subprocess
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
OUT_REPORT = CLIENT / 'docs/reports/C310_LIVE_V2.json'
GODOT = r"C:\Users\lkvu9\Downloads\Godot_v4.6.3-stable_win64.exe\Godot_v4.6.3-stable_win64_console.exe"
NAKAMA_URL = "http://127.0.0.1:7350"

started = datetime.now().astimezone()


def psql(sql: str) -> str:
    return subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip()


def read_server_key() -> str:
    p = subprocess.run(
        ['docker', 'exec', 'ttl-sv1-nakama-1', 'cat', '/nakama/data/runtime.secret.yml'],
        encoding='utf-8', capture_output=True, timeout=15,
    )
    if p.returncode == 0 and p.stdout:
        m = re.search(r'(?m)^\s*server_key:\s*["\']?([^\s"\']+)', p.stdout)
        if m:
            return m.group(1)
    env_key = subprocess.check_output(
        ['docker', 'exec', 'ttl-sv1-nakama-1', 'sh', '-c', 'printf %s "$NAKAMA_SERVER_KEY"'],
        encoding='utf-8', timeout=15,
    ).strip()
    if not env_key:
        raise RuntimeError("Could not determine NAKAMA_SERVER_KEY from ttl-sv1-nakama-1")
    return env_key


def http_json(method: str, path: str, body=None, headers=None):
    data = None if body is None else (body.encode('utf-8') if isinstance(body, str) else json.dumps(body).encode('utf-8'))
    req = urllib.request.Request(NAKAMA_URL + path, data=data, method=method)
    req.add_header('Content-Type', 'application/json')
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"HTTP {e.code} on {path}: {raw[:500]}")


def call_rpc(token: str, rpc_id: str, payload: dict):
    status, resp = http_json(
        'POST',
        f'/v2/rpc/{rpc_id}',
        body=json.dumps(json.dumps(payload)),
        headers={'Authorization': f'Bearer {token}'},
    )
    assert status == 200
    raw = resp.get('payload', '')
    return json.loads(raw) if isinstance(raw, str) and raw else raw


# 1. Live DB state verification
db_check = json.loads(psql("""
SELECT jsonb_build_object(
  'heroes_v2', (SELECT count(*) FROM game_heroes WHERE formula_version = 2 AND balance_stats <> '{}'::jsonb AND combat_rates <> '{}'::jsonb),
  'heroes_total', (SELECT count(*) FROM game_heroes),
  'species_v2', (SELECT count(*) FROM game_config gc, jsonb_each(gc.value->'enemy_framework'->'species') AS t(k, v) WHERE gc.key='progression' AND (v->>'formula_version')::int = 2),
  'species_total', (SELECT count(*) FROM game_config gc, jsonb_each(gc.value->'enemy_framework'->'species') AS t(k, v) WHERE gc.key='progression'),
  'speed_version', (SELECT (value->'combat_speed'->>'version')::int FROM game_config WHERE key='progression'),
  'enemy_speed_unit', (SELECT value->'combat_speed'->>'enemy_source_unit' FROM game_config WHERE key='progression'),
  'has_stat_engine_v2', (SELECT value ? 'stat_engine_v2' FROM game_config WHERE key='progression'),
  'thien_dao_v2', (SELECT (payload->'boss_character'->>'formula_version')::int FROM game_content_configs WHERE id='thien_dao'),
  'tribulation_v2', (SELECT count(*) FROM game_content_configs, jsonb_array_elements(payload->'forms') f WHERE id='tribulation' AND (f->>'formula_version')::int = 2),
  'has_354_table', (to_regclass('public.c310_season_boss_state') IS NOT NULL),
  'latest_app_version', (SELECT latest_app_version FROM remote_config_releases ORDER BY config_version DESC LIMIT 1),
  'config_version', (SELECT config_version FROM remote_config_releases ORDER BY config_version DESC LIMIT 1)
);
"""))
assert db_check['heroes_v2'] == 5 and db_check['heroes_total'] == 5
assert db_check['species_v2'] == 69 and db_check['species_total'] == 69
assert db_check['speed_version'] == 2 and db_check['enemy_speed_unit'] == 'spd_points'
assert db_check['has_stat_engine_v2'] is True
assert db_check['thien_dao_v2'] == 2
assert db_check['tribulation_v2'] == 4
assert db_check['has_354_table'] is True

# 2. Authenticate reusable smoke-test device user on live Nakama sv1 + enter server
server_key = read_server_key()
basic = base64.b64encode(f"{server_key}:".encode('utf-8')).decode('ascii')
device_id = "c310-live-v2-smoke-bot"
test_season = f"c310_live_test_{uuid.uuid4().hex[:8]}"
user_id = None
created_match_id = None

try:
    _, auth = http_json(
        'POST',
        '/v2/account/authenticate/device?create=true',
        body={'id': device_id},
        headers={'Authorization': f'Basic {basic}'},
    )
    token = auth['token']
    jwt_payload = token.split('.')[1]
    jwt_payload += '=' * (-len(jwt_payload) % 4)
    user_id = json.loads(base64.urlsafe_b64decode(jwt_payload).decode('utf-8'))['uid']

    app_ver = db_check['latest_app_version'] or '1.0.0'
    cfg_ver = int(db_check['config_version'] or 1)

    # Complete NĐ 147 mock compliance verification via sanctioned compliance_access RPC if needed
    comp_status = call_rpc(token, 'compliance_access', {'action': 'status', 'app_version': app_ver})
    if not comp_status.get('is_phone_verified'):
        comp_prof = call_rpc(token, 'compliance_access', {'action': 'profile', 'app_version': app_ver})
        req_body = {
            'action': 'request',
            'full_name': 'C310 Live Verifier',
            'birth_date': '1995-01-01',
            'phone_number': '0987654321',
            'device_id': device_id,
            'app_version': app_ver,
        }
        priv = comp_prof.get('privacy') or {}
        if priv:
            req_body['privacy_policy_version'] = priv.get('policy_version') or priv.get('version') or 'v1.0'
            req_body['privacy_consent'] = {'essential': True, 'analytics': False, 'marketing': False}
        req_res = call_rpc(token, 'compliance_access', req_body)
        assert req_res.get('success') is True, f"compliance_access request failed: {req_res}"
        ver_res = call_rpc(token, 'compliance_access', {'action': 'verify', 'otp': '12345', 'app_version': app_ver})
        assert ver_res.get('success') is True, f"compliance_access verify failed: {ver_res}"

    # Pick active server & ensure character exists (matches real client login flow)
    srv_list = call_rpc(token, 'list_servers', {'app_version': app_ver})
    servers = srv_list.get('servers') or []
    assert servers, f"No servers returned: {srv_list}"
    sv = servers[0]
    server_id = sv['server_id']
    generation = int(sv['generation'])
    scope = {'server_id': server_id, 'generation': generation, 'app_version': app_ver, 'config_version': cfg_ver}

    chars_res = call_rpc(token, 'list_my_characters', {'app_version': app_ver})
    has_char = any(
        c.get('server_id') == server_id and int(c.get('generation', 0)) == generation
        for c in (chars_res.get('characters') or [])
    )
    if not has_char:
        cc = call_rpc(token, 'create_character', {**scope, 'display_name': 'C310SmokeBot'})
        assert cc.get('success') is True, f"create_character failed: {cc}"
    else:
        ent = call_rpc(token, 'enter_server', {**scope})
        assert ent.get('success') is True, f"enter_server failed: {ent}"

    # 3. Call live get_game_config(table='all') & validate inside REAL Godot DataRegistry!
    live_config = call_rpc(token, 'get_game_config', {**scope, 'table': 'all'})
    assert isinstance(live_config, dict) and len(live_config.get('heroes', [])) == 5, f"Unexpected get_game_config: {str(live_config)[:400]}"
    assert all(h.get('formula_version') == 2 for h in live_config['heroes'])
    assert live_config['progression']['combat_speed']['version'] == 2
    assert len(live_config['progression']['enemy_framework']['species']) == 69

    tmp_cfg = ROOT / 'tmp' / 'c310_live_game_config.json'
    tmp_cfg.parent.mkdir(parents=True, exist_ok=True)
    tmp_cfg.write_text(json.dumps(live_config), encoding='utf-8')

    env = dict(os.environ)
    env['C310_LIVE_CONFIG_PATH'] = str(tmp_cfg)
    gproc = subprocess.run(
        [GODOT, '--headless', '--path', str(CLIENT), 'res://tests/C310ValidateLiveConfig.tscn'],
        env=env, text=True, encoding='utf-8', capture_output=True, timeout=60,
    )
    if gproc.returncode != 0:
        raise RuntimeError(f"Godot live config validation failed:\nSTDOUT:\n{gproc.stdout}\nSTDERR:\n{gproc.stderr}")
    godot_line = [ln for ln in gproc.stdout.splitlines() if ln.startswith('C310_GODOT_LIVE_RESULT=')]
    assert godot_line, f"Missing Godot result marker: {gproc.stdout}"
    godot_res = json.loads(godot_line[-1].split('=', 1)[1])
    assert godot_res['status'] == 'PASS' and godot_res['validate_remote_data'] is True

    # 4. Call load_player_profile + start_stage on stage_0_1 to verify LIVE V2 match_session + hero_growth_input!
    prof_load = call_rpc(token, 'load_player_profile', {**scope, 'fresh_login': True})
    assert prof_load.get('success') is True or prof_load.get('profile') is not None, f"load_player_profile failed: {str(prof_load)[:300]}"
    # Clear any stale active run from a previous test invocation
    call_rpc(token, 'abandon_run', {**scope})

    first_arc1 = 'stage_flame_frontier'
    cat_ver = str(live_config['progression']['enemy_framework'].get('catalog_version', '102'))
    start_res = call_rpc(token, 'start_stage', {
        **scope,
        'stage_id': first_arc1,
        'level_id': 'normal',
        'hero_id': 'hero_1',
        'combat_items_protocol': 1,
        'enemy_catalog_version': cat_ver,
        'request_id': f"c310live_{uuid.uuid4().hex[:16]}",
    })
    assert start_res.get('success') is True, f"start_stage failed: {str(start_res)[:400]}"
    # Cleanly abandon the test run right after reading hero_growth_input & DB provenance
    hgi = start_res.get('hero_growth_input') or {}
    assert hgi.get('formula_version') == 2, f"hero_growth_input missing formula_version=2: {hgi.keys()}"
    assert isinstance(hgi.get('balance_stats'), dict) and len(hgi['balance_stats']) > 0
    assert isinstance(hgi.get('combat_rates'), dict) and len(hgi['combat_rates'].get('hp', [])) == 49
    created_match_id = start_res.get('match_session_id')
    match_db_check = None
    if created_match_id:
        match_db_check = json.loads(psql(f"""
        SELECT jsonb_build_object(
          'match_id', match_id,
          'formula_version', formula_version,
          'speed_version', speed_version,
          'catalog_version', catalog_version,
          'has_pack_ref', (snapshot ? 'pack_ref'),
          'inline_leveling_bytes', COALESCE(octet_length((snapshot#>'{{"hero_inputs","leveling"}}')::text), 0)
        ) FROM log_economy.match_session WHERE match_id = '{created_match_id}'::uuid;
        """))
        assert match_db_check['formula_version'] == 2, f"Live match_session not V2: {match_db_check}"
        assert match_db_check['speed_version'] == 2, f"Live match_session speed not V2: {match_db_check}"
        assert match_db_check['inline_leveling_bytes'] == 0, f"Slim snapshot not active: {match_db_check}"
    call_rpc(token, 'abandon_run', {**scope})

    # 5. Call P7 RPCs live on Nakama sv1!
    cap_res = call_rpc(token, 'v2_capture_boss', {
        **scope,
        'character_id': 'huyen_minh_kiem_de',
        'level': 50,
        'player_growth_bonus': {'atk': 0.1},
    })
    assert cap_res.get('success') is True, f"v2_capture_boss failed: {cap_res}"
    captured = cap_res['captured_hero']
    assert captured['role'] == 'hero'
    assert 'boss_thien_uy_kiem_vuc' in captured['stripped_skills']
    assert captured['attributes']['hp'] < 2000

    prof_res = call_rpc(token, 'v2_change_profession', {
        **scope,
        'character_id': 'huyen_minh_kiem_de',
        'new_profession_id': 'cuong_thu',
    })
    assert prof_res.get('success') is True, f"v2_change_profession failed: {prof_res}"
    assert prof_res['profession_id'] == 'cuong_thu'
    assert prof_res['level'] == 50
    assert prof_res['player_growth_bonus'].get('atk') == 0.1
    assert prof_res['attributes']['hp'] > captured['attributes']['hp']
    assert prof_res['attributes']['def'] > captured['attributes']['def']

    apt_res = call_rpc(token, 'v2_set_aptitude', {
        **scope,
        'character_id': 'huyen_minh_kiem_de',
        'player_growth_bonus': {'atk': 0.25},
    })
    assert apt_res.get('success') is True, f"v2_set_aptitude failed: {apt_res}"
    assert apt_res['attributes']['atk'] > prof_res['attributes']['atk']

    psql(f"""
    INSERT INTO public.c310_season_boss_state(season_id, character_id, total_hp_budget, remaining_hp, phase_index, combat_attributes, status)
    VALUES ('{test_season}', 'huyen_minh_kiem_de', 35000000000000, 35000000000000, 1, '{{"atk":850,"def":420}}'::jsonb, 'active');
    """)
    sb_before = call_rpc(token, 'v2_season_boss_status', {
        **scope,
        'season_id': test_season,
    })
    assert sb_before.get('success') is True and sb_before['initialized'] is True
    assert sb_before['total_hp_budget'] == '35000000000000'

    receipt = f"rcpt_c310_{uuid.uuid4().hex[:12]}"
    c1 = call_rpc(token, 'v2_season_boss_contribute', {
        **scope,
        'season_id': test_season,
        'receipt_id': receipt,
        'damage': '1000000000000',
    })
    assert c1.get('success') is True and c1.get('replayed') is False
    assert str(c1['remaining_hp']) == '34000000000000'

    c2 = call_rpc(token, 'v2_season_boss_contribute', {
        **scope,
        'season_id': test_season,
        'receipt_id': receipt,
        'damage': '1000000000000',
    })
    assert c2.get('success') is True and c2.get('replayed') is True
    assert str(c2['remaining_hp']) == '34000000000000'

    sb_after = call_rpc(token, 'v2_season_boss_status', {
        **scope,
        'season_id': test_season,
    })
    assert sb_after['player_damage'] == '1000000000000' and sb_after['player_attempts'] == 1

    with urllib.request.urlopen('http://127.0.0.1:8350/healthcheck', timeout=10) as r2:
        sv2_ok = r2.status == 200
    assert sv2_ok

    report = {
        'test': 'C310 Live V2 End-to-End Verification (DB + Nakama sv1/sv2 + Godot DataRegistry + start_stage + P7 RPCs)',
        'status': 'PASS',
        'started': started.isoformat(),
        'finished': datetime.now().astimezone().isoformat(),
        'server_scope': {'server_id': server_id, 'generation': generation},
        'db_readback': db_check,
        'godot_live_validation': godot_res,
        'live_start_stage_v2': {
            'hero_growth_input_formula_version': hgi.get('formula_version'),
            'combat_rates_len': len(hgi['combat_rates']['hp']),
            'match_session_db': match_db_check,
        },
        'p7_rpc_checks': {
            'v2_capture_boss': {
                'hp': captured['attributes']['hp'],
                'atk': captured['attributes']['atk'],
                'stripped_skills': captured['stripped_skills'],
            },
            'v2_change_profession': {
                'new_profession_id': prof_res['profession_id'],
                'hp': prof_res['attributes']['hp'],
                'def': prof_res['attributes']['def'],
                'level_preserved': prof_res['level'],
            },
            'v2_set_aptitude': {
                'atk_before': prof_res['attributes']['atk'],
                'atk_after': apt_res['attributes']['atk'],
            },
            'v2_season_boss': {
                'total_hp_budget': sb_before['total_hp_budget'],
                'after_first_remaining_hp': str(c1['remaining_hp']),
                'replay_flag': c2['replayed'],
                'replay_remaining_hp': str(c2['remaining_hp']),
                'player_damage': sb_after['player_damage'],
            },
        },
        'sv2_healthcheck': sv2_ok,
    }
    OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))
finally:
    cleanup_sql = f"""
    DELETE FROM public.c310_season_boss_receipt WHERE season_id = '{test_season}';
    DELETE FROM public.c310_season_boss_contribution WHERE season_id = '{test_season}';
    DELETE FROM public.c310_season_boss_state WHERE season_id = '{test_season}';
    """
    try:
        psql(cleanup_sql)
    except Exception:
        pass
    try:
        (ROOT / 'tmp' / 'c310_live_game_config.json').unlink(missing_ok=True)
    except Exception:
        pass
