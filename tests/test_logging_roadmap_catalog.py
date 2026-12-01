"""Disposable PostgreSQL acceptance for the immutable catalog foundation."""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]


def main():
    name = 'ttl-c277-catalog-' + uuid.uuid4().hex[:10]
    checks = []
    files = ['migrations/277_economy.sql', 'migrations/277_roadmap_catalog.sql',
             'migrations/277_match_sessions.sql','migrations/277_roadmap_sessions.sql',
             'data/arcs.json','data/stages.json','data/stage_levels.json',
             'tests/test_logging_roadmap_catalog.py']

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

    document = """'{"version":1,"arcs":[{"id":"a","level_min":1,"sort_order":1}],
      "stages":[{"id":"s","arc_id":"a","sort_order":1}],
      "levels":[{"stage_id":"s","level_id":"normal","sort_order":1}]}'::jsonb"""
    register = 'SELECT log_economy.register_roadmap_catalog(' + document + ');'
    try:
        result = command(['docker', 'run', '-d', '--name', name, '--network', 'none',
                          '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine'])
        assert result.returncode == 0, result.stderr
        for _ in range(60):
            ready = command(['docker', 'exec', name, 'pg_isready', '-U', 'postgres'])
            if ready.returncode == 0:
                break
            time.sleep(.5)
        else:
            raise AssertionError('Isolated PostgreSQL not ready')
        sql((ROOT / files[0]).read_text(encoding='utf-8'))
        migration = (ROOT / files[1]).read_text(encoding='utf-8')
        sql(migration)
        sql(migration)
        sql((ROOT/'migrations/277_match_sessions.sql').read_text())
        session_migration=(ROOT/'migrations/277_roadmap_sessions.sql').read_text()
        sql(session_migration)
        checks.append('migration_rerunnable')
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            hashes = list(pool.map(lambda _: sql(register).stdout.strip(), range(16)))
        assert len(set(hashes)) == 1 and len(hashes[0]) == 64
        assert sql('SELECT count(*) FROM log_economy.roadmap_catalog').stdout.strip() == '1'
        before = sql('SELECT xmin FROM log_economy.roadmap_catalog').stdout.strip()
        sql(register)
        assert sql('SELECT xmin FROM log_economy.roadmap_catalog').stdout.strip() == before
        checks.append('concurrent_retry_one_row_without_update')
        for statement in ('UPDATE log_economy.roadmap_catalog SET roadmap=roadmap',
                          'DELETE FROM log_economy.roadmap_catalog',
                          'TRUNCATE log_economy.roadmap_catalog'):
            error=sql(statement, ok=False).stderr
            assert 'IMMUTABLE_ROADMAP_CATALOG' in error or (
                statement.startswith('TRUNCATE') and 'foreign key' in error),error
        checks.append('update_delete_truncate_denied')
        for invalid in ("'{}'::jsonb", "'null'::jsonb", 'NULL',
                        document.replace('"version":1', '"version":2')):
            sql('SELECT log_economy.register_roadmap_catalog(' + invalid + ')', ok=False)
        sql('INSERT INTO log_economy.roadmap_catalog VALUES(' + "'bad'," + document + ',now())', ok=False)
        sql("SELECT log_economy.register_roadmap_catalog(" + document +
            " || jsonb_build_object('arcs',jsonb_build_array(jsonb_build_object('id',repeat('x',196608)))))", ok=False)
        sql("SELECT log_economy.register_roadmap_catalog(" + document +
            " || jsonb_build_object('levels',(SELECT jsonb_agg('{}'::jsonb) FROM generate_series(1,6145))))", ok=False)
        checks.append('invalid_shape_null_version_digest_denied')
        distinct = register.replace('"id":"a"', '"id":"b"').replace('"arc_id":"a"', '"arc_id":"b"')
        sql('BEGIN;' + distinct + 'ROLLBACK;')
        assert sql('SELECT count(*) FROM log_economy.roadmap_catalog').stdout.strip() == '1'
        sql(distinct)
        assert sql('SELECT count(*) FROM log_economy.roadmap_catalog').stdout.strip() == '2'
        sql(migration)
        assert sql('SELECT count(*) FROM log_economy.roadmap_catalog').stdout.strip() == '2'
        checks.append('registration_rollback_and_distinct_content')
        sql('CREATE ROLE catalog_untrusted;')
        assert 'permission denied' in sql('SET ROLE catalog_untrusted;' + register, ok=False).stderr
        assert 'permission denied' in sql('SET ROLE catalog_untrusted;SELECT * FROM log_economy.roadmap_catalog', ok=False).stderr
        assert sql("SELECT has_function_privilege('catalog_untrusted','log_economy.register_roadmap_catalog(jsonb)','EXECUTE') OR has_table_privilege('catalog_untrusted','log_economy.roadmap_catalog','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')").stdout.strip()=='f'
        checks.append('untrusted_role_denied')
        snapshot="jsonb_build_object('snapshot_version',3,'settlement_inputs',jsonb_build_object('version',2,'stamina','{}'::jsonb,'boosts','{}'::jsonb,'roadmap',"+document+"))"
        start="SELECT log_economy.start_session('00000000-0000-0000-0000-000000000280','scope','start','campaign',"+snapshot+",'rules',3600);"
        first=json.loads(sql(start).stdout)
        assert first['snapshot']['settlement_inputs']['version']==2
        assert json.loads(sql(start).stdout)==first
        raw=json.loads(sql('SELECT to_jsonb(s) FROM log_economy.match_session s').stdout)
        assert raw['snapshot']['settlement_inputs']['version']==3
        assert 'roadmap' not in raw['snapshot']['settlement_inputs']
        assert raw['roadmap_sha256']==raw['snapshot']['settlement_inputs']['roadmap_ref']==hashes[0]
        for statement in ("UPDATE log_economy.match_session SET roadmap_sha256=NULL",
                          "UPDATE log_economy.match_session SET snapshot='{}'"):
            assert 'IMMUTABLE_MATCH_ROADMAP' in sql(statement,ok=False).stderr
        sql(session_migration)
        assert json.loads(sql(start).stdout)==first
        checks.append('session_pack_hydrate_replay_immutable_rerun')
        catalog_xmin=sql("SELECT xmin FROM log_economy.roadmap_catalog WHERE roadmap_sha256='"+hashes[0]+"'").stdout.strip()
        second=json.loads(sql(start.replace("'scope'","'second_scope'")).stdout)
        assert second['match_id']!=first['match_id'] and second['snapshot']==first['snapshot']
        assert sql("SELECT count(DISTINCT roadmap_sha256) FROM log_economy.match_session").stdout.strip()=='1'
        assert sql("SELECT xmin FROM log_economy.roadmap_catalog WHERE roadmap_sha256='"+hashes[0]+"'").stdout.strip()==catalog_xmin
        assert sql("SELECT count(*) FROM pg_constraint WHERE conrelid='log_economy.match_session'::regclass AND confrelid='log_economy.roadmap_catalog'::regclass AND contype='f'").stdout.strip()=='1'
        checks.append('distinct_sessions_share_immutable_catalog_with_fk')
        missing=json.dumps(dict(snapshot_version=3,settlement_inputs=dict(version=3,stamina={},boosts={},roadmap_ref='0'*64)))
        assert 'MATCH_ROADMAP_UNAVAILABLE' in sql("SELECT log_economy.hydrate_match_snapshot('"+missing+"')",ok=False).stderr
        sql(start.replace(snapshot,"'"+missing+"'::jsonb").replace("'start'","'bad'"),ok=False)
        checks.append('missing_reference_and_internal_input_rejected')
        legacy=start.replace("'scope'","'legacy'").replace(snapshot,"'{\"snapshot_version\":2}'::jsonb")
        sql(legacy)
        assert 'IMMUTABLE_MATCH_ROADMAP' in sql("UPDATE log_economy.match_session SET snapshot='"+missing+"' WHERE scope='legacy'",ok=False).stderr
        checks.append('legacy_update_cannot_inject_unbound_reference')
        sql('BEGIN;'+start.replace("'scope'","'other'").replace(document,document.replace('"id":"a"','"id":"c"').replace('"arc_id":"a"','"arc_id":"c"'))+'ROLLBACK;')
        assert sql('SELECT count(*) FROM log_economy.roadmap_catalog').stdout.strip()=='2'
        checks.append('session_and_catalog_rollback_together')
        seed=lambda name: json.loads((ROOT/'data'/name).read_text(encoding='utf-8'))
        roadmap=dict(version=1,
            arcs=[dict(id=r['id'],level_min=r.get('level_min',1),sort_order=r['order']) for r in seed('arcs.json')],
            stages=[dict(id=r['id'],arc_id=r['arc_id'],sort_order=r['order']) for r in seed('stages.json')],
            levels=[dict(stage_id=r['stage_id'],level_id=r['level_id'],sort_order=r['order']) for r in seed('stage_levels.json')])
        seed_json="'"+json.dumps(roadmap,separators=(',',':')).replace("'","''")+"'::jsonb"
        footprint=json.loads(sql("""
          CREATE TEMP TABLE footprint_inline(id BIGINT PRIMARY KEY,snapshot JSONB NOT NULL);
          CREATE TEMP TABLE footprint_ref(id BIGINT PRIMARY KEY,snapshot JSONB NOT NULL);
          INSERT INTO footprint_inline SELECT n,jsonb_build_object('snapshot_version',3,
            'settlement_inputs',jsonb_build_object('version',2,'stamina','{}'::jsonb,'boosts','{}'::jsonb,'roadmap',"""+seed_json+"""))
            FROM generate_series(1,1000) n;
          INSERT INTO footprint_ref SELECT id,jsonb_set(snapshot,'{settlement_inputs}',
            ((snapshot->'settlement_inputs')-'roadmap')||jsonb_build_object('version',3,
              'roadmap_ref',log_economy.register_roadmap_catalog(snapshot#>'{settlement_inputs,roadmap}')))
            FROM footprint_inline;
          SELECT jsonb_build_object('rows',1000,
            'inline_relation_bytes',pg_total_relation_size('footprint_inline'),
            'ref_relation_bytes',pg_total_relation_size('footprint_ref'),
            'catalog_relation_bytes',pg_total_relation_size('log_economy.roadmap_catalog'),
            'inline_jsonb_text_bytes',(SELECT octet_length(snapshot::text) FROM footprint_inline LIMIT 1),
            'ref_jsonb_text_bytes',(SELECT octet_length(snapshot::text) FROM footprint_ref LIMIT 1));
          """).stdout.strip().splitlines()[-1])
        footprint['scope']='1000 synthetic roadmap-only snapshots, seed projection; physical heap/TOAST/index, catalog includes prior fixtures; excludes full sessions, WAL, backups and load'
        report = dict(status='PASS', scope='catalog and session storage SQL; native/client acceptance separate',
                      checks=checks,footprint_probe=footprint,
                      source_sha256={f: hashlib.sha256((ROOT/f).read_bytes()).hexdigest() for f in files})
        (ROOT/'docs/reports/C277_ROADMAP_CATALOG_TESTS.json').write_text(
            json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(dict(status='PASS', checks=len(checks))))
    finally:
        command(['docker', 'rm', '-f', name])


if __name__ == '__main__':
    main()
