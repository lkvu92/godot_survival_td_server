"""Disposable PostgreSQL acceptance for immutable snapshot pack catalog, session FK, hydration, and retention deletion."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--compact', action='store_true')
    parser.add_argument('--reuse', action='store_true')
    args = parser.parse_args()
    name = 'ttl-c277-pack-' + uuid.uuid4().hex[:10]
    checks = []

    def command(args, **kwargs):
        return subprocess.run(args, capture_output=True, text=True, timeout=60, **kwargs)

    def sql(statement, ok=True):
        result = command(['docker', 'exec', '-i', name, 'psql', '-X', '-At',
                          '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], input=statement)
        if ok:
            assert result.returncode == 0, result.stderr
        else:
            assert result.returncode != 0, 'Unexpected SQL success'
        return result

    roadmap_doc = '{"version":1,"arcs":[{"id":"a","level_min":1,"sort_order":1}],"stages":[{"id":"s","arc_id":"a","sort_order":1}],"levels":[{"stage_id":"s","level_id":"normal","sort_order":1}]}'
    wave_pack_base = '{"version":1,"stage_id":"s","difficulty_id":"normal","content_version":"1","document":{"id":"s","arc_id":"a","waves":[]},"framework":{"catalog_version":"1","species":{},"skill_atlas":{"sk1":{}},"loadout_templates":{}},"total_count":10,"total_exp":100}'
    pack_doc = (
        '{"version":1,"wave_pack":' + wave_pack_base +
        ',"combat_rules":{"version":1,"kernel":"C240-v1"}' +
        ',"hero_static":{"definition":{"id":"hero_1"},"skills":[{"id":"hero_basic_attack"}]}' +
        ',"reward_static":{"version":1,"grades":[],"loot_by_grade":{"S":[]},"ticket_probabilities":[0.5,0.5,0]}}'
    )
    register = "SELECT log_economy.register_snapshot_pack_catalog('" + pack_doc + "'::jsonb);"

    def build_snapshot(run_id, seed):
        return json.dumps({
            'version': 3,
            'snapshot_version': 3,
            'run_id': run_id,
            'stage_id': 's',
            'difficulty_id': 'normal',
            'combat_rules': {'version': 1, 'kernel': 'C240-v1'},
            'wave_inputs': {**json.loads(wave_pack_base), 'run_id': run_id, 'seed': seed},
            'hero_inputs': {'hero_id': 'hero_1', 'definition': {'id': 'hero_1'}, 'skills': [{'id': 'hero_basic_attack'}]},
            'reward_rules': {'version': 1, 'grades': [], 'loot_by_grade': {'S': []}, 'ticket_probabilities': [0.5, 0.5, 0], 'max_base_exp': 100, 'min_win_duration_ms': 3000},
            'settlement_inputs': {'version': 2, 'stamina': {'stamina_max': 60, 'stamina_storage_max': 120}, 'boosts': {'exp': None, 'gold': None}, 'roadmap': json.loads(roadmap_doc)},
        }, separators=(',', ':'))

    try:
        res = command(['docker', 'run', '-d', '--name', name, '--network', 'none',
                       '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine'])
        assert res.returncode == 0, res.stderr
        for _ in range(60):
            if command(['docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).returncode == 0:
                break
            time.sleep(0.5)
        else:
            raise AssertionError('Isolated PostgreSQL not ready')

        for mig in ('277_economy.sql', '277_match_sessions.sql', '277_roadmap_catalog.sql',
                    '277_roadmap_sessions.sql', '277_snapshot_pack_catalog.sql', '277_snapshot_pack_sessions.sql'):
            text = (ROOT / 'migrations' / mig).read_text(encoding='utf-8')
            sql(text)
            if mig.startswith('277_snapshot_pack'):
                sql(text)
        if args.compact:
            migration = (ROOT / 'migrations/370_compact_match_pack.sql').read_text(encoding='utf-8')
            sql(migration)
            sql(migration)
            checks.append('compact_pack_trigger_enabled')
        if args.reuse:
            migration = (ROOT / 'migrations/369_reuse_snapshot_catalog.sql').read_text(encoding='utf-8')
            sql(migration)
            sql(migration)
            sql("ALTER DATABASE postgres SET c277.reuse_snapshot_catalog='on'")
            assert sql('SHOW c277.reuse_snapshot_catalog').stdout.strip() == 'on'
            checks.append('reuse_enabled')
        checks.append('migration_rerunnable')

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            hashes = list(pool.map(lambda _: sql(register).stdout.strip(), range(16)))
        assert len(set(hashes)) == 1 and len(hashes[0]) == 64
        assert sql('SELECT count(*) FROM log_economy.snapshot_pack_catalog').stdout.strip() == '1'
        checks.append('concurrent_registration_dedup')

        for stmt in ('UPDATE log_economy.snapshot_pack_catalog SET pack=pack',
                     'DELETE FROM log_economy.snapshot_pack_catalog',
                     'TRUNCATE log_economy.snapshot_pack_catalog'):
            err = sql(stmt, ok=False).stderr
            assert 'IMMUTABLE_SNAPSHOT_PACK_CATALOG' in err or (stmt.startswith('TRUNCATE') and 'foreign key' in err), err
        checks.append('immutable_catalog_trigger')

        snap1 = build_snapshot('00000000-0000-0000-0000-000000000101', 12345)
        snap2 = build_snapshot('00000000-0000-0000-0000-000000000102', 67890)
        s1 = json.loads(sql("SELECT log_economy.start_session('00000000-0000-0000-0000-000000000281','scope','req1','campaign','" + snap1 + "'::jsonb,'rules',3600);").stdout)
        s2 = json.loads(sql("SELECT log_economy.start_session('00000000-0000-0000-0000-000000000282','scope','req2','campaign','" + snap2 + "'::jsonb,'rules',3600);").stdout)
        assert s1['snapshot'] == json.loads(snap1), 'hydrated s1 mismatch'
        assert s2['snapshot'] == json.loads(snap2), 'hydrated s2 mismatch'
        raw1 = json.loads(sql("SELECT to_jsonb(s) FROM log_economy.match_session s WHERE request_id='req1'").stdout)
        assert raw1['pack_sha256'] == hashes[0]
        assert 'combat_rules' not in raw1['snapshot']
        assert 'document' not in raw1['snapshot']['wave_inputs']
        assert 'skills' not in raw1['snapshot']['hero_inputs']
        assert 'loot_by_grade' not in raw1['snapshot']['reward_rules']
        assert sql('SELECT count(*) FROM log_economy.snapshot_pack_catalog').stdout.strip() == '1'
        checks.append('compact_storage_and_exact_hydration')

        for bad in ("UPDATE log_economy.match_session SET pack_sha256=NULL WHERE request_id='req1'",
                    "UPDATE log_economy.match_session SET snapshot='{}' WHERE request_id='req1'"):
            assert 'IMMUTABLE_MATCH_PACK' in sql(bad, ok=False).stderr or 'IMMUTABLE_MATCH_ROADMAP' in sql(bad, ok=False).stderr
        missing = json.dumps({'snapshot_version': 3, 'pack_ref': '0' * 64, 'wave_inputs': {'run_id': 'r', 'seed': 1}, 'hero_inputs': {}, 'reward_rules': {}})
        assert 'MATCH_PACK_UNAVAILABLE' in sql("SELECT log_economy.hydrate_match_snapshot('" + missing + "'::jsonb)", ok=False).stderr
        checks.append('immutability_and_missing_ref_rejected')

        # Player retention deletion/anonymization succeeds without touching or damaging shared catalog.
        sql("DELETE FROM log_economy.match_session WHERE user_id='00000000-0000-0000-0000-000000000281';")
        assert sql('SELECT count(*) FROM log_economy.snapshot_pack_catalog').stdout.strip() == '1'
        s2_again = json.loads(sql("SELECT log_economy.hydrate_match_snapshot(snapshot) FROM log_economy.match_session WHERE user_id='00000000-0000-0000-0000-000000000282'").stdout)
        assert s2_again == json.loads(snap2)
        checks.append('player_retention_deletion_preserves_shared_catalog')

        if args.compact:
            sql((ROOT / 'deployment/log-worker/p384-pack-rollback.sql').read_text(encoding='utf-8'))
            assert json.loads(sql("SELECT log_economy.hydrate_match_snapshot(snapshot) FROM log_economy.match_session WHERE user_id='00000000-0000-0000-0000-000000000282'").stdout) == json.loads(snap2)
            checks.append('compact_rollback_hydrates_existing_session')
        print(json.dumps({'status': 'PASS', 'checks': checks}))
    finally:
        command(['docker', 'rm', '-f', name])


if __name__ == '__main__':
    main()
