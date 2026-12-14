"""Isolated verification for C277 profile_command_receipt 7-day pruning and slim storage_transition."""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = [
    '277_economy.sql',
    '277_storage_bridge.sql',
    '277_profile_commands.sql',
    '277_resource_export.sql',
    '277_receipt_retention.sql',
    '339_profile_receipt_consistent_replay.sql',
    '341_profile_receipt_compression.sql','342_shared_mail_receipt.sql','343_mail_receipt_resources.sql','344_retired_operation_key.sql',
]


def setup_minimal_public_storage(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS public.storage (
            collection TEXT NOT NULL, key TEXT NOT NULL, user_id UUID NOT NULL,
            value JSONB NOT NULL, version TEXT NOT NULL, read SMALLINT NOT NULL DEFAULT 1,
            write SMALLINT NOT NULL DEFAULT 0, create_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            update_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (collection, key, user_id)
        );
    """)


def start_temp_pg():
    import psycopg
    name = f'c277-receipt-test-{uuid.uuid4().hex[:8]}'
    subprocess.run(
        ['docker', 'run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=postgres', '-P', 'postgres:16-alpine'],
        check=True, capture_output=True, text=True,
    )
    port_out = subprocess.run(['docker', 'port', name, '5432/tcp'], check=True, capture_output=True, text=True).stdout.strip()
    port = int(port_out.splitlines()[0].rsplit(':', 1)[1])
    dsn = f'postgresql://postgres:postgres@127.0.0.1:{port}/postgres'
    for _ in range(40):
        try:
            with psycopg.connect(dsn, connect_timeout=2) as conn:
                conn.execute('SELECT 1')
            return name, dsn
        except Exception:
            time.sleep(0.5)
    subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
    raise RuntimeError('Temporary postgres failed to become ready')


def run_suite(dsn):
    import psycopg
    from psycopg.rows import dict_row
    built_js = (ROOT / 'nakama/data/modules/build/resource_rpc.js').read_text(encoding='utf-8')
    assert 'before,after:targets' not in built_js, 'storage_transition must not persist before/after snapshots in receipt'
    assert 'OPERATION_RECEIPT_EXPIRED' in built_js, 'economyProfileError must map OPERATION_RECEIPT_EXPIRED'

    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as conn:
        setup_minimal_public_storage(conn)
        for name in MIGRATIONS:
            conn.execute((ROOT / 'migrations' / name).read_text(encoding='utf-8'))
        conn.execute('SELECT log_economy.ensure_week(current_date)')

        owner = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO public.storage(collection,key,user_id,value,version) VALUES ('player_profiles','main',%s,%s,'v1')",
            (owner, json.dumps({'resources': {'gold': 100}})),
        )
        conn.execute("SELECT log_economy.import_profile_resources(%s::uuid,'legacy','main','v1')", (owner,))

        old_cmd = json.dumps({'item': 'old_pack'})
        fresh_cmd = json.dumps({'item': 'fresh_pack'})
        res_old = conn.execute(
            "SELECT log_economy.commit_profile_operation(%s::uuid,'legacy','use_consumable','req-old',%s::jsonb,'v1',%s::jsonb,'{\"success\":true}'::jsonb,'[]'::jsonb) AS r",
            (owner, old_cmd, json.dumps({'resources': {'gold': 90}})),
        ).fetchone()['r']
        assert res_old['success'] is True

        v2 = conn.execute("SELECT version FROM public.storage WHERE user_id=%s::uuid AND collection='player_profiles' AND key='main'", (owner,)).fetchone()['version']
        res_fresh = conn.execute(
            "SELECT log_economy.commit_profile_operation(%s::uuid,'legacy','use_consumable','req-fresh',%s::jsonb,%s,%s::jsonb,'{\"success\":true}'::jsonb,'[]'::jsonb) AS r",
            (owner, fresh_cmd, v2, json.dumps({'resources': {'gold': 80}})),
        ).fetchone()['r']
        assert res_fresh['success'] is True

        # A duplicate reward must return its historical inventory and award only once.
        payload = {'success': True, 'inventory': [{'item_id': 'item_' + str(i), 'quantity': i} for i in range(180)]}
        payload.update(profile={'history': list(range(800)), 'resources': {'gold': 70}}, heroes=['hero_1'])
        version = conn.execute("SELECT version FROM public.storage WHERE user_id=%s AND collection='player_profiles'", (owner,)).fetchone()['version']
        args = (owner, fresh_cmd, version, json.dumps({'resources': {'gold': 70}}), json.dumps(payload))
        statement = "SELECT log_economy.commit_profile_operation(%s::uuid,'legacy','mail_claim','packed-mail',%s::jsonb,%s,%s::jsonb,%s::jsonb,'[]'::jsonb) AS r"
        for _ in range(2):
            assert conn.execute(statement, args).fetchone()['r'] == payload
        check = conn.execute("""
            SELECT r.packed_result IS NOT NULL AS packed, d.result AS decoded,
                   o.ledger_entry_count AS entries
            FROM log_economy.profile_command_receipt r
            JOIN log_economy.profile_receipt_decoded d USING(operation_id)
            JOIN log_economy.resource_operation o USING(operation_id)
            WHERE o.user_id=%s AND o.ref_id='packed-mail'
        """, (owner,)).fetchall()
        assert check == [{'packed': True, 'decoded': payload, 'entries': 1}], check

        # Two independent claims reference one snapshot. Pruning the earlier
        # receipt must preserve the later reward and then release the last copy.
        version = conn.execute("SELECT version FROM public.storage WHERE user_id=%s AND collection='player_profiles'", (owner,)).fetchone()['version']
        second = dict(payload, inventory=payload['inventory'][1:],
                      profile=dict(payload['profile'], resources={'gold': 60}))
        second_args = (owner, fresh_cmd, version, json.dumps({'resources': {'gold': 60}}), json.dumps(second))
        second_statement = statement.replace("'packed-mail'", "'packed-mail-2'")
        assert conn.execute(second_statement, second_args).fetchone()['r'] == second
        snapshots = conn.execute("""SELECT count(*) AS n FROM log_economy.mail_receipt_snapshot""").fetchone()['n']
        assert snapshots == 1, snapshots
        for request, remaining in [('packed-mail', 1), ('packed-mail-2', 0)]:
            conn.execute("""UPDATE log_economy.profile_command_receipt SET created_at=now()-interval '10 days'
                WHERE operation_id=log_economy.profile_command_key(%s,'legacy','mail_claim',%s)""", (owner, request))
            assert conn.execute("SELECT log_economy.prune_profile_command_receipts(now()-interval '7 days', 1) AS r").fetchone()['r']['deleted_count'] == 1
            assert conn.execute("SELECT coalesce(sum(refs),0) AS n FROM log_economy.mail_receipt_snapshot").fetchone()['n'] == remaining
            if remaining:
                assert conn.execute(second_statement, second_args).fetchone()['r'] == second

        # Age req-old receipt to 10 days ago
        old_op = conn.execute("SELECT log_economy.profile_command_key(%s::uuid,'legacy','use_consumable','req-old') AS k", (owner,)).fetchone()['k']
        fresh_op = conn.execute("SELECT log_economy.profile_command_key(%s::uuid,'legacy','use_consumable','req-fresh') AS k", (owner,)).fetchone()['k']
        conn.execute(
            "UPDATE log_economy.profile_command_receipt SET created_at = clock_timestamp() - interval '10 days' WHERE operation_id = %s",
            (old_op,),
        )

        # Hold must block pruning
        conn.execute("SELECT log_economy.place_resource_retention_hold(current_date - 10, 'hold-test')")
        held = conn.execute("SELECT log_economy.prune_profile_command_receipts(clock_timestamp() - interval '7 days', 100) AS r").fetchone()['r']
        assert held['status'] == 'HELD' and held['deleted_count'] == 0, held
        conn.execute("SELECT log_economy.release_resource_retention_hold(current_date - 10, 'hold-test')")

        # Cutoff < 1 day must be rejected
        rejected = False
        try:
            conn.execute("SELECT log_economy.prune_profile_command_receipts(clock_timestamp() - interval '1 hour', 100)")
        except psycopg.errors.RaiseException as exc:
            rejected = 'INVALID_RECEIPT_PRUNE_CUTOFF' in str(exc)
        assert rejected, 'Prune cutoff newer than 1 day must be rejected'

        # Prune older than 7 days -> deletes only req-old, preserves req-fresh
        pruned = conn.execute("SELECT log_economy.prune_profile_command_receipts(clock_timestamp() - interval '7 days', 100) AS r").fetchone()['r']
        assert pruned['status'] == 'PASS' and pruned['deleted_count'] == 1, pruned
        rem_old = conn.execute("SELECT count(*) AS c FROM log_economy.profile_command_receipt WHERE operation_id = %s", (old_op,)).fetchone()['c']
        rem_fresh = conn.execute("SELECT count(*) AS c FROM log_economy.profile_command_receipt WHERE operation_id = %s", (fresh_op,)).fetchone()['c']
        assert rem_old == 0 and rem_fresh == 1

        # Fresh replay still returns cached receipt
        fresh_replay = conn.execute(
            "SELECT log_economy.profile_command_result(%s::uuid,'legacy','use_consumable','req-fresh',%s::jsonb) AS r",
            (owner, fresh_cmd),
        ).fetchone()['r']
        assert fresh_replay == {'success': True}

        # Model a retired ledger partition and operation on this disposable database.
        conn.execute("DELETE FROM log_economy.resource_ledger WHERE operation_id=%s",(old_op,))
        conn.execute("DELETE FROM log_economy.resource_operation WHERE operation_id=%s",(old_op,))

        # Pruned same-command replay raises OPERATION_RECEIPT_EXPIRED (never NULL)
        expired_err = ''
        try:
            conn.execute("SELECT log_economy.profile_command_result(%s::uuid,'legacy','use_consumable','req-old',%s::jsonb)", (owner, old_cmd))
        except psycopg.errors.RaiseException as exc:
            expired_err = str(exc)
        assert 'OPERATION_RECEIPT_EXPIRED' in expired_err, f'Expected OPERATION_RECEIPT_EXPIRED, got {expired_err}'

        # Pruned different-command replay raises OPERATION_CONFLICT
        conflict_err = ''
        try:
            conn.execute("SELECT log_economy.profile_command_result(%s::uuid,'legacy','use_consumable','req-old','{\"item\":\"tampered\"}'::jsonb)", (owner,))
        except psycopg.errors.RaiseException as exc:
            conflict_err = str(exc)
        assert 'OPERATION_CONFLICT' in conflict_err, f'Expected OPERATION_CONFLICT, got {conflict_err}'

        # owner_alias compatibility: winner sees loser's hot receipt and expired operation after prune
        conn.execute("""
            CREATE TABLE IF NOT EXISTS log_economy.owner_alias (
                loser_id UUID PRIMARY KEY, winner_id UUID NOT NULL,
                intent_id UUID NOT NULL, transferred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            );
            CREATE OR REPLACE FUNCTION log_economy.resolve_owner_aliases(p_owner UUID)
            RETURNS UUID[] LANGUAGE SQL STABLE SET search_path=pg_catalog,log_economy AS $$
                SELECT ARRAY[p_owner] || COALESCE((SELECT array_agg(loser_id) FROM log_economy.owner_alias WHERE winner_id = p_owner), ARRAY[]::UUID[]);
            $$;
        """)
        winner_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO log_economy.owner_alias(loser_id,winner_id,intent_id) VALUES (%s::uuid,%s::uuid,%s::uuid)",
            (owner, winner_id, str(uuid.uuid4())),
        )
        winner_hot = conn.execute(
            "SELECT log_economy.profile_command_result(%s::uuid,'legacy','use_consumable','req-fresh',%s::jsonb) AS r",
            (winner_id, fresh_cmd),
        ).fetchone()['r']
        assert winner_hot == {'success': True}, winner_hot
        alias_expired_err = ''
        try:
            conn.execute(
                "SELECT log_economy.profile_command_result(%s::uuid,'legacy','use_consumable','req-old',%s::jsonb)",
                (winner_id, old_cmd),
            )
        except psycopg.errors.RaiseException as exc:
            alias_expired_err = str(exc)
        assert 'OPERATION_RECEIPT_EXPIRED' in alias_expired_err, f'Expected OPERATION_RECEIPT_EXPIRED across owner_alias, got {alias_expired_err}'

    print('PASS receipt retention: slim storage_transition, 7d prune, hold guard, expired/conflict replay checks')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dsn', default='', help='Optional existing disposable PostgreSQL DSN')
    args = parser.parse_args()
    container = None
    try:
        dsn = args.dsn
        if not dsn:
            container, dsn = start_temp_pg()
        run_suite(dsn)
    finally:
        if container:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)


if __name__ == '__main__':
    main()
