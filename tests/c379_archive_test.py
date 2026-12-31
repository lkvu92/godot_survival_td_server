"""Recover a C379 export in a separate, empty PostgreSQL database inside the isolated rehearsal."""
import json
import sys
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from c379_archive import export, recover


def exercise_archive(local, docker, cid):
    role = "SET ROLE c379_archiver; "
    assert local("SELECT has_function_privilege('ttl_game_runtime','c379.archive_document(uuid,bigint)','execute')") == 'f'
    assert local("SELECT has_table_privilege('ttl_game_runtime','c379.events','delete')") == 'f'
    assert local("SELECT has_table_privilege('c379_archiver','c379.events','update')") == 'f'
    case_id = local("SELECT id FROM c379.cases WHERE status='UNDONE' ORDER BY id LIMIT 1")
    anchor = int(local("SELECT id FROM c379.snapshots WHERE ref='test-permanent' AND kind='PRE_CHECKOUT'"))
    retire = f"SET ROLE c379_retention; SELECT c379.retire_anchor({anchor},'fixture expiry');"
    def rejected(reason):
        try:
            local(retire)
        except RuntimeError as error:
            if reason not in str(error):
                raise
        else:
            raise AssertionError(reason)
    rejected("EXPORT_REQUIRED")
    local(f"SET ROLE c379_retention; INSERT INTO c379.retention_events(subject,held,reason) VALUES('{case_id}',true,'open dispute');")
    stream, revision = local(role+"SELECT * FROM c379.pending_exports()").split('|')
    revision = int(revision)
    raw = local(role+f"SELECT c379.archive_document('{stream}',{revision})").encode('utf8')
    doc = json.loads(raw)
    assert doc['retention'][-1]['held'] and doc['retention'][-1]['subject'] == case_id
    key = Fernet.generate_key()
    with tempfile.TemporaryDirectory(prefix="c379-private-") as folder:
        root = Path(folder)
        path, sha = export(root, key, stream, revision, raw)
        first = path.read_bytes()
        assert b'open dispute' not in first
        # Simulated failure between publishing and committing the export receipt.
        assert local(role+"SELECT count(*) FROM c379.pending_exports()") == '1'
        assert export(root,key,stream,revision,raw)==(path,sha) and path.read_bytes()==first
        damaged = root/'damaged.c379'
        damaged.write_bytes(first[:len(first)//2])
        try:
            recover(damaged,key,stream,revision,sha)
        except InvalidToken:
            pass
        else:
            raise AssertionError("Damaged archive accepted")
        ack = role+f"SELECT c379.acknowledge_export('{stream}',{revision},'{sha}')"
        local(ack)
        local(ack)
        assert local(role+"SELECT count(*) FROM c379.pending_exports()")=='0'
        assert local("SELECT count(*) FROM c379.archive_receipts")=='1'
        rejected('RETENTION_HOLD')
        assert local('SELECT count(*) FROM c379.retired_anchors;')=='0'
        restored = recover(path,key,stream,revision,sha)
        assert restored == raw
        local("CREATE DATABASE c379_restore;")
        # Keep plaintext in memory and isolated tmpfs. No restore into the live gameplay schema.
        import base64
        encoded = base64.b64encode(restored).decode('ascii')
        sql = f"""
        CREATE TABLE evidence AS SELECT convert_from(decode('{encoded}','base64'),'UTF8')::jsonb AS d;
        CREATE TABLE restored_events AS SELECT v FROM evidence CROSS JOIN LATERAL jsonb_array_elements(d->'events') v;
        CREATE TABLE restored_snapshots AS SELECT v FROM evidence CROSS JOIN LATERAL jsonb_array_elements(d->'snapshots') v;
        SELECT encode(sha256(convert_to(d::text,'UTF8')),'hex') FROM evidence;
        SELECT count(*) FROM restored_snapshots WHERE encode(sha256(convert_to((v-'seal')::text,'UTF8')),'hex') IS DISTINCT FROM v->>'seal';
        WITH chain AS (SELECT h FROM evidence CROSS JOIN LATERAL jsonb_array_elements(d->'chain') h),
        links AS (SELECT v,h,lag(h->>'fingerprint',1,'ROOT') over(partition by v->>'subject' order by (v->>'seq')::bigint) prev
          FROM restored_events LEFT JOIN chain ON h->>'seq'=v->>'seq' AND h->>'subject'=v->>'subject')
        SELECT count(*) FROM links WHERE h->>'previous' IS DISTINCT FROM prev OR
          encode(sha256(convert_to(jsonb_build_array(prev,v)::text,'UTF8')),'hex') IS DISTINCT FROM h->>'fingerprint';
        SELECT count(*) FROM restored_events WHERE v->>'action'='UNDONE';
        SELECT count(*) FROM restored_snapshots WHERE v->>'kind'='PRE_APPLY';
        """
        result=docker('exec','-i',cid,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','nakama','-d','c379_restore',data=sql.encode()).decode().splitlines()
        assert result == [sha,'0','0','4','8'], "Independent restore did not match"
        local(f"SET ROLE c379_retention; INSERT INTO c379.retention_events(subject,held,reason) VALUES('{case_id}',false,'dispute resolved');")
        rejected('EXPORT_REQUIRED')
        for phase in ('release','retire'):
            rev=int(local(role+'SELECT rev FROM c379.pending_exports()'))
            data=local(role+f"SELECT c379.archive_document('{stream}',{rev})").encode()
            _, digest=export(root,key,stream,rev,data)
            local(role+f"SELECT c379.acknowledge_export('{stream}',{rev},'{digest}')")
            if phase=='release':
                local(retire)
                local(retire)
            else:
                assert json.loads(data)['retired'][0]['snap']==anchor
        assert local('SELECT count(*) FROM c379.retired_anchors')=='1'
        assert local(role+'SELECT count(*) FROM c379.pending_exports()')=='0'
        print('PASS unarchived and held snapshot retirement refused, release re-exported, expiry idempotent')
        print('PASS encrypted export, hold, no overwrite on retry, corruption rejection, one receipt, separate DB restore and chain verification')
