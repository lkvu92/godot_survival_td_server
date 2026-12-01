import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))

import psycopg  # noqa: E402
import logging_virtual_user_sim as sim  # noqa: E402


def rpc(urls, node_idx, token, rpc_name, payload):
    url = f"{urls[node_idx % len(urls)]}/v2/rpc/{rpc_name}?unwrap"
    lat_ms, status, body, err = sim._http_post_json(
        url,
        {'Content-Type': 'application/json', 'Authorization': f'Bearer {token}'},
        payload,
    )
    return {'latency_ms': round(lat_ms, 2), 'http_status': status, 'body': body, 'err': err}


def sync_clone_asset(conn, op_id, entry_no, uid, sc, atype, aid, target_val):
    cur = conn.execute(
        "SELECT COALESCE((SELECT balance FROM log_economy.resource_balance WHERE user_id=%s::uuid AND scope=%s AND asset_type=%s AND asset_id=%s), 0)",
        (uid, sc, atype, aid),
    ).fetchone()[0]
    delta = int(target_val) - int(cur)
    if delta == 0:
        return entry_no
    conn.execute(
        """INSERT INTO log_economy.resource_ledger(operation_id, entry_no, op_date, user_id, scope, asset_type, asset_id, delta, balance_after)
           VALUES (%s, %s, current_date, %s::uuid, %s, %s, %s, %s, %s)""",
        (op_id, entry_no, uid, sc, atype, aid, delta, int(target_val)),
    )
    conn.execute(
        """INSERT INTO log_economy.resource_balance(user_id, scope, asset_type, asset_id, balance)
           VALUES (%s::uuid, %s, %s, %s, %s)
           ON CONFLICT (user_id, scope, asset_type, asset_id) DO UPDATE SET balance = EXCLUDED.balance""",
        (uid, sc, atype, aid, int(target_val)),
    )
    return entry_no + 1


def valid_tower_picks(draft_catalog, count=19, initial_levels=None):
    levels = dict(initial_levels or {})
    picks = []
    for _ in range(count):
        chosen = None
        for c in draft_catalog:
            eff = c.get('effect') or {}
            if eff.get('type') == 'tactical_stat':
                cur = float(levels.get(f"support:{eff.get('stat')}", 0))
                if float(eff.get('value', 0)) > cur:
                    levels[f"support:{eff.get('stat')}"] = float(eff.get('value', 0))
                    chosen = c['id']
                    break
            elif c.get('skill_id'):
                sid = c['skill_id']
                req = c.get('required_skill') or ''
                max_lvl = int(c.get('max_level') or 1)
                if int(levels.get(sid, 0)) < max_lvl and (not req or int(levels.get(req, 0)) > 0):
                    levels[sid] = int(levels.get(sid, 0)) + 1
                    chosen = c['id']
                    break
            else:
                chosen = c['id']
                break
        if not chosen:
            raise RuntimeError(f'Could not find {count} legal tower picks; got {len(picks)}')
        picks.append(chosen)
    return picks


def run():
    pre_dev_fp = sim.dev_db_fingerprint(sim.DEV_PG_CONTAINER)
    suffix = uuid.uuid4().hex[:8]
    net = f'c277-e2e-net-{suffix}'
    pg = f'c277-e2e-pg-{suffix}'
    nk_names = [f'c277-e2e-nk-{suffix}-0', f'c277-e2e-nk-{suffix}-1']
    pg_port = 55600 + (os.getpid() % 300)
    nk_base_port = 18600 + (os.getpid() % 300)
    clone_dsn = f'postgresql://nakama:nakama_test@127.0.0.1:{pg_port}/nakama'
    server_key = 'defaultkey'

    results = {
        'observed_at': datetime.now(timezone.utc).isoformat(),
        'status': 'RUNNING',
        'checks': {},
    }

    with tempfile.TemporaryDirectory(prefix='c277_e2e_') as tmp:
        tmp_path = Path(tmp)
        dump_path = tmp_path / 'dev.dump'
        dump_res = subprocess.run(
            ['docker', 'exec', sim.DEV_PG_CONTAINER, 'pg_dump', '-Fc', '-U', 'nakama', 'nakama'],
            capture_output=True, timeout=180,
        )
        if dump_res.returncode != 0:
            raise RuntimeError(f'pg_dump failed: {dump_res.stderr.decode("utf-8", "replace")}')
        dump_path.write_bytes(dump_res.stdout)

        snap_data = tmp_path / 'nakama_data'
        (snap_data / 'build').mkdir(parents=True, exist_ok=True)
        (snap_data / 'modules/build').mkdir(parents=True, exist_ok=True)
        shutil.copy2(sim.DEV_NAKAMA_DATA / 'local.yml', snap_data / 'local.yml')
        shutil.copy2(sim.DEV_NAKAMA_DATA / 'build/index.js', snap_data / 'build/index.js')
        shutil.copy2(sim.DEV_NAKAMA_DATA / 'modules/build/index.js', snap_data / 'modules/build/index.js')

        cfg_paths = []
        for idx, _ in enumerate(nk_names):
            cfg_p = tmp_path / f'nakama_runtime_{idx}.json'
            base_cfg = json.loads(sim.DEV_NAKAMA_CONFIG.read_text(encoding='utf-8'))
            base_cfg['name'] = f'e2e-{suffix[:6]}-{idx}'
            base_cfg['database'] = {'address': [f'ttl_game_runtime:runtime_test@{pg}:5432/nakama']}
            base_cfg['socket']['server_key'] = server_key
            env_list = list(base_cfg.get('runtime', {}).get('env') or [])
            env_list = [e for e in env_list if not e.startswith('C277_TEST_SKIP_MIN_DURATION=')]
            env_list.append('C277_TEST_SKIP_MIN_DURATION=true')
            base_cfg.setdefault('runtime', {})['env'] = env_list
            cfg_p.write_text(json.dumps(base_cfg), encoding='utf-8')
            cfg_paths.append(cfg_p)

        try:
            sim._docker('network', 'create', net)
            sim._docker('run', '-d', '--name', pg, '--network', net,
                        '-e', 'POSTGRES_USER=nakama', '-e', 'POSTGRES_PASSWORD=nakama_test', '-e', 'POSTGRES_DB=nakama',
                        '-p', f'127.0.0.1:{pg_port}:5432', sim.PG_IMAGE)
            for _ in range(60):
                probe = subprocess.run(
                    ['docker', 'exec', pg, 'psql', '-X', '-q', '-At', '-U', 'nakama', '-d', 'nakama', '-c', 'SELECT 1'],
                    capture_output=True, encoding='utf-8',
                )
                if probe.returncode == 0 and probe.stdout.strip() == '1':
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError('Clone Postgres failed readiness')

            role_sql = (
                "DO $$ BEGIN "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_game_runtime') THEN CREATE ROLE ttl_game_runtime LOGIN PASSWORD 'runtime_test'; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_log_exporter') THEN CREATE ROLE ttl_log_exporter LOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_log_compactor') THEN CREATE ROLE ttl_log_compactor LOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='c277_financial_export_reader') THEN CREATE ROLE c277_financial_export_reader NOLOGIN; END IF; "
                "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='c277_financial_hold_operator') THEN CREATE ROLE c277_financial_hold_operator NOLOGIN; END IF; "
                "END $$;"
            )
            subprocess.run(['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', role_sql],
                           check=True, capture_output=True, encoding='utf-8')
            sim._docker('cp', str(dump_path), f'{pg}:/tmp/dev.dump')
            rst = subprocess.run(['docker', 'exec', pg, 'pg_restore', '-U', 'nakama', '-d', 'nakama', '--no-owner', '--no-privileges', '/tmp/dev.dump'],
                                 capture_output=True, encoding='utf-8', timeout=180)
            if rst.returncode > 1:
                raise RuntimeError(f'pg_restore failed: {rst.stderr}')

            runtime_role_sql = (ROOT / 'migrations/277_runtime_role.sql').read_text(encoding='utf-8')
            subprocess.run(
                ['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-v', 'runtime_role=ttl_game_runtime', '-U', 'nakama', '-d', 'nakama'],
                input=runtime_role_sql, check=True, capture_output=True, encoding='utf-8',
            )
            clone_cfg_sql = (
                "UPDATE public.remote_config_releases SET snapshot = "
                "jsonb_set(jsonb_set(jsonb_set(snapshot, '{system,compliance_policy,otp_rate_ip_max}', '10000'::jsonb), "
                "'{system,stamina_max}', '1000'::jsonb), '{system,stamina_storage_max}', '1000'::jsonb) "
                "WHERE config_version = (SELECT max(config_version) FROM public.remote_config_releases);"
            )
            subprocess.run(['docker', 'exec', '-i', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', 'nakama', '-c', clone_cfg_sql],
                           check=True, capture_output=True, encoding='utf-8')

            nakama_urls = []
            for idx, nk_name in enumerate(nk_names):
                port_i = nk_base_port + idx
                sim._docker('run', '-d', '--name', nk_name, '--network', net, '-p', f'127.0.0.1:{port_i}:7350',
                            '-v', f'{snap_data}:/nakama/data:ro',
                            '-v', f'{cfg_paths[idx]}:/run/secrets/nakama-runtime.yml:ro',
                            sim.NAKAMA_IMAGE, '--config', '/nakama/data/local.yml', '--config', '/run/secrets/nakama-runtime.yml')
                nakama_urls.append(f'http://127.0.0.1:{port_i}')

            for idx, _ in enumerate(nk_names):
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
                    raise RuntimeError(f'Clone node {idx} failed readiness')

            metrics = sim.VirtualUserMetrics()
            u1 = sim.provision_virtual_user(0, nakama_urls, server_key, metrics)
            u2 = sim.provision_virtual_user(1, nakama_urls, server_key, metrics)
            print("PROVISION_METRICS:", json.dumps({k: {'ok': v['ok'], 'rej': v['business_rejected'], 'infra': v['infra_errors'], 'codes': v['codes']} for k, v in metrics.routes.items()}))
            assert u1.get('token') and u2.get('token'), f'provision failed: {u1}, {u2}'

            # 1. Fresh-login closes interrupted match & NO resume (G2.06)
            st_req1 = {
                **u1['ctx_base'], 'stage_id': 'stage_flame_frontier', 'level_id': 'normal',
                'combat_items_protocol': 1, 'stage_plan_version': 1, 'hero_id': u1['hero_id'],
                'request_id': f'e2e_g206_{uuid.uuid4().hex[:8]}',
            }
            if u1['enemy_catalog_ver'] != '0':
                st_req1['enemy_catalog_version'] = u1['enemy_catalog_ver']
            r_start1 = rpc(nakama_urls, 0, u1['token'], 'start_stage', st_req1)
            assert r_start1['body'].get('success') is True, r_start1
            m1_id = str(r_start1['body']['run_id'])
            ms1_id = str(r_start1['body'].get('match_session_id') or m1_id)

            r_ckpt = rpc(nakama_urls, 0, u1['token'], 'save_match_checkpoint', {
                **u1['ctx_base'], 'match_session_id': ms1_id, 'checkpoint_seq': 1, 'elapsed_ms': 1000, 'wave': 1,
            })
            r_res = rpc(nakama_urls, 1, u1['token'], 'resume_match_session', {**u1['ctx_base'], 'match_session_id': ms1_id})
            assert r_ckpt['body'].get('code') == 'MATCH_RESUME_DISABLED', r_ckpt
            assert r_res['body'].get('code') == 'MATCH_RESUME_DISABLED', r_res

            r_relogin = rpc(nakama_urls, 1, u1['token'], 'load_player_profile', {**u1['ctx_base'], 'fresh_login': True})
            assert r_relogin['http_status'] == 200 and isinstance(r_relogin['body'], dict) and r_relogin['body'].get('profile') is not None, r_relogin
            with psycopg.connect(clone_dsn) as conn:
                m1_row = conn.execute(
                    "SELECT status, abandoned_at IS NOT NULL FROM log_economy.match_session WHERE match_id = %s::uuid",
                    (ms1_id,),
                ).fetchone()
            assert m1_row and m1_row[0] != 'started', f'Interrupted match stayed open: {m1_row}'

            # Start a fresh campaign run after relogin and settle cleanly
            st_req2 = {**st_req1, 'request_id': f'e2e_g206_next_{uuid.uuid4().hex[:8]}'}
            r_start2 = rpc(nakama_urls, 0, u1['token'], 'start_stage', st_req2)
            assert r_start2['body'].get('success') is True, r_start2
            m2_id = str(r_start2['body']['run_id'])
            ms2_id = str(r_start2['body'].get('match_session_id') or m2_id)

            results['checks']['fresh_login_no_resume'] = {
                'status': 'PASS',
                'save_match_checkpoint_code': r_ckpt['body'].get('code'),
                'resume_match_session_code': r_res['body'].get('code'),
                'interrupted_match_status_after_relogin': m1_row[0],
                'new_match_started_after_relogin': True,
            }

            # 2. Campaign settlement + snapshot_pack_catalog + shadow observation
            enc2 = r_start2['body']['encounter_plan']
            ws2 = list(r_start2['body'].get('wave_skill_ids') or [])
            prep2 = rpc(nakama_urls, 0, u1['token'], 'prepare_combat_items', {
                **u1['ctx_base'], 'run_id': m2_id, 'mode': 'campaign',
            })
            assert prep2['body'].get('success') is not False, prep2
            cur2 = ((prep2['body'].get('pouch') or {}).get('current')) or {}
            settle2_pouch = rpc(nakama_urls, 0, u1['token'], 'settle_combat_items', {
                **u1['ctx_base'], 'run_id': m2_id, 'mode': 'campaign',
                'close': True, 'current': cur2, 'events': [],
            })
            assert settle2_pouch['body'].get('success') is not False, settle2_pouch
            settle2_payload = {
                **u1['ctx_base'], 'request_id': f'e2e_settle_{uuid.uuid4().hex[:8]}',
                'run_id': m2_id, 'stage_id': 'stage_flame_frontier', 'difficulty_id': 'normal',
                'hero_id': u1['hero_id'], 'won': True, 'objective_hp_ratio': 1.0,
                'wave_reached': len(sim._extract_waves(enc2)),
                'killed_enemies': sim._wave_counts_sum(enc2) or int(enc2.get('total_count') or 0),
                'base_exp': int(enc2.get('total_exp') or 0),
                'wave_counters': sim.build_wave_counters(enc2, len(ws2)),
                'wave_skill_ids': ws2,
            }
            r_settle2 = rpc(nakama_urls, 1, u1['token'], 'award_stage_progression', settle2_payload)
            assert r_settle2['body'].get('success') is True, r_settle2
            r_settle2_rep = rpc(nakama_urls, 0, u1['token'], 'award_stage_progression', settle2_payload)
            assert r_settle2_rep['body'].get('success') is True, r_settle2_rep

            with psycopg.connect(clone_dsn) as conn:
                ms2 = conn.execute(
                    "SELECT status, pack_sha256 IS NOT NULL FROM log_economy.match_session WHERE match_id = %s::uuid",
                    (ms2_id,),
                ).fetchone()
                obs2 = conn.execute(
                    "SELECT observed_verdict FROM log_economy.campaign_wave_observation WHERE match_id = %s::uuid",
                    (ms2_id,),
                ).fetchone()
            assert ms2 and ms2[0] == 'settled' and ms2[1] is True, ms2
            assert obs2 is not None, 'Missing campaign_wave_observation row'
            results['checks']['campaign_pack_and_shadow'] = {
                'status': 'PASS',
                'match_status': ms2[0],
                'pack_sha256_populated': ms2[1],
                'shadow_verdict': obs2[0],
                'replay_success': r_settle2_rep['body'].get('success'),
            }

            # 3. Promote u1 to Lv 25 + give sweep ticket + stamina + trial_tower tickets + equip talisman_1 in clone DB
            scope_key = f"{u1['server_id']}:g{u1['generation']}:main"
            inv_key = f"{u1['server_id']}:g{u1['generation']}:items"
            tower_key = f"{u1['server_id']}:g{u1['generation']}:main"
            with psycopg.connect(clone_dsn) as conn:
                prof_row = conn.execute(
                    "SELECT value FROM public.storage WHERE collection='player_profiles' AND key=%s AND user_id=%s::uuid",
                    (scope_key, u1['user_id']),
                ).fetchone()
                prof = dict(prof_row[0])
                prof['level'] = 25
                prof.setdefault('stage_grades', {})['stage_flame_frontier:normal'] = 'S'
                prof['unlocked_features'] = sorted(set(list(prof.get('unlocked_features') or []) + ['sweep', 'talisman', 'trial_tower', 'elements', 'shop', 'stage_epic']))
                conn.execute(
                    "UPDATE public.storage SET value = %s::jsonb WHERE collection='player_profiles' AND key=%s AND user_id=%s::uuid",
                    (json.dumps(prof), scope_key, u1['user_id']),
                )
                # Ensure u1 owns talisman_1 equipped in clone player_inventory
                inv_row = conn.execute(
                    "SELECT value FROM public.storage WHERE collection='player_inventory' AND key=%s AND user_id=%s::uuid",
                    (inv_key, u1['user_id']),
                ).fetchone()
                inv_val = dict(inv_row[0]) if inv_row else {'items': []}
                items = list(inv_val.get('items') or [])
                items.append({
                    'instance_id': 'e2e_talisman_1', 'item_id': 'talisman_1', 'quantity': 1,
                    'skill_id': 'skill_talisman_1', 'level': 1, 'durability': 100,
                    'is_equipped': True, 'max_battle_uses': 3,
                })
                inv_val['items'] = items
                sc = f"{u1['server_id']}:g{u1['generation']}"
                op_id = f"e2e_grant_u1_{u1['user_id']}"
                conn.execute(
                    """INSERT INTO log_economy.resource_operation(operation_id, user_id, scope, source, ref_id, request_hash, op_date, result)
                       VALUES (%s, %s::uuid, %s, 'e2e_fixture', 'e2e_grant', 'fixture', current_date, '{}'::jsonb)""",
                    (op_id, u1['user_id'], sc),
                )
                eno = 1
                eno = sync_clone_asset(conn, op_id, eno, u1['user_id'], sc, 'progression', 'level', 25)
                eno = sync_clone_asset(conn, op_id, eno, u1['user_id'], sc, 'item', 'talisman_1', 1)
                eno = sync_clone_asset(conn, op_id, eno, u1['user_id'], sc, 'item_instance', 'e2e_talisman_1', 1)
                conn.execute(
                    "UPDATE public.storage SET value = %s::jsonb WHERE collection='player_inventory' AND key=%s AND user_id=%s::uuid",
                    (json.dumps(inv_val), inv_key, u1['user_id']),
                )
                conn.commit()

            # Refresh profile so talismanCreateStageRun & trial_tower see updated clone state
            rpc(nakama_urls, 0, u1['token'], 'load_player_profile', {**u1['ctx_base'], 'fresh_login': True})

            # 3a. Talisman Cast E2E
            st_req3 = {**st_req1, 'request_id': f'e2e_tali_{uuid.uuid4().hex[:8]}'}
            r_start3 = rpc(nakama_urls, 0, u1['token'], 'start_stage', st_req3)
            assert r_start3['body'].get('success') is True, r_start3
            m3_id = str(r_start3['body']['run_id'])
            # Verify talisman snapshot attached on run and cast works + idempotent replay
            r_cast1 = rpc(nakama_urls, 1, u1['token'], 'talisman_cast', {
                **u1['ctx_base'], 'run_id': m3_id, 'skill_id': 'skill_talisman_1', 'cast_seq': 1,
            })
            assert r_cast1['body'].get('success') is True and r_cast1['body'].get('duplicate') is False, r_cast1
            r_cast1_rep = rpc(nakama_urls, 0, u1['token'], 'talisman_cast', {
                **u1['ctx_base'], 'run_id': m3_id, 'skill_id': 'skill_talisman_1', 'cast_seq': 1,
            })
            assert r_cast1_rep['body'].get('success') is True and r_cast1_rep['body'].get('durability') == r_cast1['body'].get('durability') and r_cast1_rep['body'].get('uses_left') == 2, r_cast1_rep
            r_ab3 = rpc(nakama_urls, 1, u1['token'], 'abandon_run', {**u1['ctx_base'], 'run_id': m3_id})
            assert r_ab3['body'].get('success') is True, r_ab3
            results['checks']['talisman_cast_e2e'] = {
                'status': 'PASS',
                'cast_seq': r_cast1['body'].get('cast_seq'),
                'uses_left': r_cast1['body'].get('uses_left'),
                'durability': r_cast1['body'].get('durability'),
                'replay_same_durability': r_cast1_rep['body'].get('durability') == r_cast1['body'].get('durability'),
            }

            # 3b. Trial Tower E2E (status -> start -> prepare -> finish 'win' -> replay -> get_sweep_options)
            r_tw_st = rpc(nakama_urls, 0, u1['token'], 'get_trial_tower_status', u1['ctx_base'])
            assert r_tw_st['body'].get('success') is True, r_tw_st
            tw_req_id = f'e2e_tower_{uuid.uuid4().hex[:8]}'
            r_tw_start = rpc(nakama_urls, 0, u1['token'], 'start_trial_tower', {
                **u1['ctx_base'], 'floor': 1, 'hero_id': u1['hero_id'], 'request_id': tw_req_id,
            })
            assert r_tw_start['body'].get('success') is True, r_tw_start
            tw_run = r_tw_start['body']['run']
            picks = valid_tower_picks(tw_run['draft_catalog'], 19, tw_run.get('skill_levels'))
            r_tw_prep = rpc(nakama_urls, 1, u1['token'], 'prepare_trial_tower', {
                **u1['ctx_base'], 'run_id': tw_run['run_id'], 'picks': picks,
            })
            assert r_tw_prep['body'].get('success') is True, r_tw_prep
            min_win_ms = int(r_tw_prep['body']['run'].get('min_win_duration_ms') or 0)
            # Backdate combat_started_at_ms in clone DB so we verify real 'win' rewards/ledger immediately without waiting min_win_duration_ms
            with psycopg.connect(clone_dsn) as conn:
                run_row = conn.execute(
                    "SELECT value FROM public.storage WHERE collection='player_stage_runs' AND key=%s AND user_id=%s::uuid",
                    (f"{u1['server_id']}:g{u1['generation']}:active", u1['user_id']),
                ).fetchone()
                rv = dict(run_row[0])
                rv['combat_started_at_ms'] = int(time.time() * 1000) - min_win_ms - 6000
                conn.execute(
                    "UPDATE public.storage SET value=%s::jsonb WHERE collection='player_stage_runs' AND key=%s AND user_id=%s::uuid",
                    (json.dumps(rv), f"{u1['server_id']}:g{u1['generation']}:active", u1['user_id']),
                )
                conn.commit()
            r_tw_fin = rpc(nakama_urls, 0, u1['token'], 'finish_trial_tower', {
                **u1['ctx_base'], 'run_id': tw_run['run_id'], 'result': 'win', 'player_hp': 100, 'demon_hp': 0,
            })
            assert r_tw_fin['body'].get('success') is True and int(r_tw_fin['body'].get('highest_cleared') or 0) >= 1, r_tw_fin
            r_tw_fin_rep = rpc(nakama_urls, 1, u1['token'], 'finish_trial_tower', {
                **u1['ctx_base'], 'run_id': tw_run['run_id'], 'result': 'win', 'player_hp': 100, 'demon_hp': 0,
            })
            assert r_tw_fin_rep['body'].get('success') is True and int(r_tw_fin_rep['body'].get('highest_cleared') or 0) == int(r_tw_fin['body'].get('highest_cleared') or 0), r_tw_fin_rep

            r_sw_opts = rpc(nakama_urls, 0, u1['token'], 'get_sweep_options', u1['ctx_base'])
            assert r_sw_opts['body'].get('success') is True, r_sw_opts
            r_sw_prev_tw = rpc(nakama_urls, 1, u1['token'], 'preview_sweep', {
                **u1['ctx_base'], 'sweep_type': 'tower', 'floor': 1, 'hero_id': u1['hero_id'], 'rounds': 1,
            })
            assert r_sw_prev_tw['body'].get('success') is True, r_sw_prev_tw
            results['checks']['trial_tower_and_sweep_e2e'] = {
                'status': 'PASS',
                'highest_cleared': r_tw_fin['body'].get('highest_cleared'),
                'tower_finish_replay_ok': r_tw_fin_rep['body'].get('success'),
                'campaign_sweep_options_count': len(r_sw_opts['body'].get('options') or []),
                'tower_sweep_preview_success': r_sw_prev_tw['body'].get('success'),
            }

            # 4. Tribulation E2E (set u2 to Lv 9 milestone ready -> start -> combat pouch -> success -> replay)
            u2_prof_key = f"{u2['server_id']}:g{u2['generation']}:main"
            with psycopg.connect(clone_dsn) as conn:
                p2_row = conn.execute(
                    "SELECT value FROM public.storage WHERE collection='player_profiles' AND key=%s AND user_id=%s::uuid",
                    (u2_prof_key, u2['user_id']),
                ).fetchone()
                p2 = dict(p2_row[0])
                p2['level'] = 9
                p2['exp'] = 9999999
                sc2 = f"{u2['server_id']}:g{u2['generation']}"
                op_id2 = f"e2e_grant_u2_{u2['user_id']}"
                conn.execute(
                    """INSERT INTO log_economy.resource_operation(operation_id, user_id, scope, source, ref_id, request_hash, op_date, result)
                       VALUES (%s, %s::uuid, %s, 'e2e_fixture', 'e2e_grant_tr', 'fixture', current_date, '{}'::jsonb)""",
                    (op_id2, u2['user_id'], sc2),
                )
                eno2 = 1
                eno2 = sync_clone_asset(conn, op_id2, eno2, u2['user_id'], sc2, 'progression', 'level', 9)
                eno2 = sync_clone_asset(conn, op_id2, eno2, u2['user_id'], sc2, 'progression', 'exp', 9999999)
                conn.execute(
                    "UPDATE public.storage SET value=%s::jsonb WHERE collection='player_profiles' AND key=%s AND user_id=%s::uuid",
                    (json.dumps(p2), u2_prof_key, u2['user_id']),
                )
                conn.commit()
            r_tr_start = rpc(nakama_urls, 0, u2['token'], 'tribulation_action', {
                **u2['ctx_base'], 'action': 'start', 'combat_items_protocol': 1,
                'request_id': f'e2e_trib_{uuid.uuid4().hex[:8]}', 'hp_ratio': 1.0,
            })
            assert r_tr_start['body'].get('ok') is True, r_tr_start
            enc_tr = r_tr_start['body']['encounter']
            enc_tr_id = str(enc_tr['id'])
            waves_tr = int(r_tr_start['body']['tribulation_count'])
            prep_tr = rpc(nakama_urls, 0, u2['token'], 'prepare_combat_items', {
                **u2['ctx_base'], 'run_id': enc_tr_id, 'mode': 'tribulation',
            })
            assert prep_tr['body'].get('success') is not False, prep_tr
            cur_tr = ((prep_tr['body'].get('pouch') or {}).get('current')) or {}
            settle_tr = rpc(nakama_urls, 1, u2['token'], 'settle_combat_items', {
                **u2['ctx_base'], 'run_id': enc_tr_id, 'mode': 'tribulation',
                'close': True, 'current': cur_tr, 'events': [],
            })
            assert settle_tr['body'].get('success') is not False, settle_tr
            tr_fin_payload = {
                **u2['ctx_base'], 'action': 'success', 'encounter_id': enc_tr_id,
                'hp_ratio': 1.0, 'duration_ms': 10000, 'waves_cleared': waves_tr,
            }
            r_tr_fin = rpc(nakama_urls, 1, u2['token'], 'tribulation_action', tr_fin_payload)
            assert r_tr_fin['body'].get('ok') is True and int(r_tr_fin['body'].get('new_level') or 0) == 10, r_tr_fin
            r_tr_fin_rep = rpc(nakama_urls, 0, u2['token'], 'tribulation_action', tr_fin_payload)
            assert r_tr_fin_rep['body'].get('ok') is True and int(r_tr_fin_rep['body'].get('new_level') or 0) == 10, r_tr_fin_rep
            results['checks']['tribulation_e2e'] = {
                'status': 'PASS',
                'old_level': r_tr_fin['body'].get('old_level'),
                'new_level': r_tr_fin['body'].get('new_level'),
                'waves': waves_tr,
                'replay_ok': r_tr_fin_rep['body'].get('ok'),
            }

            # 5. Account Link Guard + Clean Multi-Server Link on fully-migrated schema
            with psycopg.connect(clone_dsn) as conn:
                # Guarded case: u1 has C277 operations/sessions
                clean_a = str(uuid.uuid4())
                clean_b = str(uuid.uuid4())
                ticket_guard = str(uuid.uuid4())
                ticket_clean = str(uuid.uuid4())
                conn.execute("INSERT INTO public.users(id, username, custom_id) VALUES (%s::uuid, 'link_guard_src', %s)",
                             (clean_a, f'cust_guard_{suffix}'))
                conn.execute(
                    """INSERT INTO public.account_link_intents(id, initiator, other_id, google_id, identity_snapshot, versions, finance_snapshot, multi_snapshot)
                       SELECT %s::uuid, %s::uuid, %s::uuid, %s,
                         (SELECT jsonb_object_agg(id::TEXT, jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time)) FROM public.users WHERE id IN (%s::uuid, %s::uuid)),
                         (SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key, version), '{}'::jsonb) FROM public.storage WHERE user_id IN (%s::uuid, %s::uuid)),
                         account_link_finance_snapshot(%s::uuid, %s::uuid),
                         multi_account_link_snapshot(%s::uuid, %s::uuid)""",
                    (ticket_guard, clean_a, u1['user_id'], f'goog_guard_{suffix}',
                     clean_a, u1['user_id'], clean_a, u1['user_id'], clean_a, u1['user_id'], clean_a, u1['user_id']),
                )
                guard_blocked = False
                try:
                    conn.execute("SELECT commit_multi_google_account_link(%s::uuid, %s::uuid, %s::uuid)",
                                 (ticket_guard, clean_a, clean_a))
                except psycopg.Error as exc:
                    if 'ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED' in str(exc):
                        guard_blocked = True
                    else:
                        raise
                    conn.rollback()
                assert guard_blocked, 'Account with C277 state was NOT blocked by link guard'

                # Clean case: two fresh accounts with no C277 state
                conn.execute("INSERT INTO public.users(id, username, custom_id) VALUES (%s::uuid, 'link_clean_a', %s)",
                             (clean_a, f'cust_clean_a_{suffix}'))
                conn.execute("INSERT INTO public.users(id, username, google_id) VALUES (%s::uuid, 'link_clean_b', %s)",
                             (clean_b, f'goog_clean_b_{suffix}'))
                conn.execute("INSERT INTO public.game_servers(server_id, display_name, status, config_version) VALUES ('s099', 'S99', 'open', 1) ON CONFLICT DO NOTHING")
                conn.execute("INSERT INTO public.player_characters(account_id, server_id, generation, status) VALUES (%s::uuid, 's099', 1, 'ready')", (clean_b,))
                conn.execute("INSERT INTO public.storage(collection, key, user_id, value, version, read, write) VALUES ('player_profiles', 's099:g1:main', %s::uuid, '{\"display_name\":\"Clean S99\",\"level\":3}'::jsonb, 'clean-v1', 0, 0)", (clean_b,))
                conn.execute(
                    """INSERT INTO public.account_link_intents(id, initiator, other_id, google_id, identity_snapshot, versions, finance_snapshot, multi_snapshot)
                       SELECT %s::uuid, %s::uuid, %s::uuid, %s,
                         (SELECT jsonb_object_agg(id::TEXT, jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time)) FROM public.users WHERE id IN (%s::uuid, %s::uuid)),
                         (SELECT COALESCE(jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key, version), '{}'::jsonb) FROM public.storage WHERE user_id IN (%s::uuid, %s::uuid)),
                         account_link_finance_snapshot(%s::uuid, %s::uuid),
                         multi_account_link_snapshot(%s::uuid, %s::uuid)""",
                    (ticket_clean, clean_a, clean_b, f'goog_clean_b_{suffix}',
                     clean_a, clean_b, clean_a, clean_b, clean_a, clean_b, clean_a, clean_b),
                )
                link_res = conn.execute(
                    "SELECT commit_multi_google_account_link(%s::uuid, %s::uuid, %s::uuid)",
                    (ticket_clean, clean_a, clean_a),
                ).fetchone()[0]
                link_rep = conn.execute(
                    "SELECT commit_multi_google_account_link(%s::uuid, %s::uuid, %s::uuid)",
                    (ticket_clean, clean_a, clean_a),
                ).fetchone()[0]
                conn.commit()
                assert link_res.get('winner_id') == clean_a and link_rep.get('replayed') is True
            results['checks']['account_link_guard_and_clean'] = {
                'status': 'PASS',
                'c277_account_blocked_code': 'ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED',
                'clean_link_winner_id': link_res.get('winner_id'),
                'clean_link_replay': link_rep.get('replayed'),
            }

            after_stats = sim._clone_db_stats(clone_dsn)
            assert after_stats['ledger_mismatch_count'] == 0, after_stats
            results['clone_ledger_mismatch_count'] = after_stats['ledger_mismatch_count']
            results['status'] = 'PASS'

        finally:
            for c_name in [*nk_names, pg]:
                subprocess.run(['docker', 'rm', '-f', c_name], capture_output=True)
            subprocess.run(['docker', 'network', 'rm', net], capture_output=True)

    post_dev_fp = sim.dev_db_fingerprint(sim.DEV_PG_CONTAINER)
    results['dev_fingerprint_exact_match'] = (pre_dev_fp == post_dev_fp)
    results['dev_fingerprint'] = post_dev_fp
    assert results['dev_fingerprint_exact_match'], f'Dev DB mutated! {pre_dev_fp} != {post_dev_fp}'

    out_path = ROOT / 'docs/reports/C277_DEV_REMAINING_ROUTES_20261125.json'
    out_path.write_text(json.dumps(results, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(results, indent=2))


if __name__ == '__main__':
    run()
