"""Reconcile local develop balances with retired ledger backups in a temporary table."""
import hashlib
import json
from datetime import datetime, timezone

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from logging_cold_archive_task import _develop_db_config
from logging_dev_cohort_cutover import SUMMARY
from logging_local_retention import PRIVATE, fingerprint


def audit(conn, directory):
    conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
    weeks = {str(r['week_start']) for r in conn.execute(
        "SELECT week_start FROM log_economy.resource_retired_week")}
    hot = conn.execute(SUMMARY).fetchone()['jsonb_build_object']
    guards = conn.execute("""
        WITH scopes AS MATERIALIZED (
            SELECT imported_version, log_economy.inspect_pouch_cutover(user_id,scope) AS inspection
              FROM log_economy.resource_profile_scope WHERE projection_guard_enabled
        )
        SELECT count(*) AS checked,
               count(*) FILTER (WHERE length(imported_version)>0 AND
                   inspection->'profile_ready'='true'::jsonb AND
                   inspection->'inventory_ready'='true'::jsonb) AS consistent,
               EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.storage'::regclass
                   AND tgname='c277_guard_storage_projection' AND tgenabled IN ('O','A')
                   AND tgdeferrable AND tginitdeferred) AS storage_guard,
               ARRAY(SELECT t FROM unnest(ARRAY['resource_balance','resource_ledger',
                       'resource_operation','profile_command_receipt']) t
                   WHERE has_table_privilege('ttl_game_runtime','log_economy.'||t,
                       'INSERT,UPDATE,DELETE,TRUNCATE')) AS direct_write_tables,
               (SELECT count(*) FROM log_economy.runtime_legacy_scope l
                   JOIN public.storage p ON p.user_id=l.user_id AND p.collection='player_combat_items'
                   AND p.key=CASE WHEN l.scope='legacy' THEN 'active' ELSE l.scope||':active' END
                   WHERE p.value->'closed' IS DISTINCT FROM 'true'::jsonb) AS open_legacy_pouches
          FROM scopes
    """).fetchone()
    conn.execute("CREATE TEMP TABLE prior_ledger (LIKE log_economy.resource_ledger) ON COMMIT DROP")
    total = 0
    for week in sorted(weeks):
        candidates = list(directory.glob('ledger_' + week.replace('-', '') + '-*.manifest.json'))
        verified = [json.loads(p.read_text(encoding='utf8')) for p in candidates]
        verified = [m for m in verified if m['status'] == 'RETIRED' and m['week_start'] == week
                    and m['backup_restore_verified'] is True]
        if len(verified) != 1:
            raise ValueError('Expected one verified retirement backup for ' + week)
        manifest = verified[0]
        path = (directory / manifest['backup_file']).resolve()
        if path.parent != directory.resolve() or path.stat().st_size != manifest['backup_bytes']:
            raise ValueError('Invalid backup path or size')
        digest = hashlib.sha256()
        conn.execute("CREATE TEMP TABLE week_rows (LIKE prior_ledger) ON COMMIT DROP")
        with path.open('rb') as source, conn.cursor().copy('COPY week_rows FROM STDIN (FORMAT BINARY)') as stream:
            while block := source.read(1024 * 1024):
                digest.update(block)
                stream.write(block)
        if digest.hexdigest() != manifest['backup_sha256'] or fingerprint(conn, sql.Identifier('week_rows')) != {
                'n': manifest['rows'], 'sha': manifest['row_sha256']}:
            raise ValueError('Retired ledger integrity failure')
        if conn.execute("SELECT 1 FROM week_rows WHERE date_trunc('week',op_date)::date <> %s::date LIMIT 1",
                        (week,)).fetchone():
            raise ValueError('Unexpected ledger week')
        conn.execute("INSERT INTO prior_ledger SELECT * FROM week_rows")
        conn.execute("DROP TABLE pg_temp.week_rows")
        total += manifest['rows']
    conn.execute("""
        CREATE TEMP TABLE audit_entries ON COMMIT DROP AS
        WITH entries AS (
            SELECT * FROM log_economy.resource_ledger UNION ALL SELECT * FROM prior_ledger
        ), owners AS MATERIALIZED (
            SELECT user_id, log_economy.resolve_canonical_owner(user_id) AS current_owner
              FROM (SELECT DISTINCT user_id FROM entries) users
        )
        SELECT current_owner AS user_id, scope, asset_type, asset_id, ledger_id, op_date,
               operation_id, entry_no, delta, balance_after
          FROM entries JOIN owners USING (user_id)
    """)
    gaps = conn.execute("""
        WITH ordered AS (
            SELECT *,lag(balance_after,1,0::bigint) OVER (
                PARTITION BY user_id,scope,asset_type,asset_id
                ORDER BY ledger_id,op_date,operation_id,entry_no) AS previous
            FROM audit_entries
        )
        SELECT scope,asset_type,asset_id,op_date::text AS day,count(*) AS discontinuities,
               sum(balance_after-delta-previous)::text AS unexplained_delta,
               count(*) FILTER (WHERE balance_after=delta) AS resets_to_zero
          FROM ordered WHERE balance_after-delta<>previous
         GROUP BY 1,2,3,4 ORDER BY 1,2,3,4
    """).fetchall()
    differences = conn.execute("""
        WITH totals AS (
            SELECT user_id, scope, asset_type, asset_id, sum(delta) AS balance
              FROM audit_entries GROUP BY 1,2,3,4
        )
        SELECT scope, asset_type, asset_id, count(*) AS mismatches,
               count(*) FILTER (WHERE t.balance IS NULL) AS missing_ledger,
               count(*) FILTER (WHERE u.email ~ '^test[.]lv(1|10|20|30|40|50|60|70|80|90|99)@lkvustudio[.]com$')
                   AS level_fixture_rows,
               count(*) FILTER (WHERE EXISTS (
                   SELECT FROM log_economy.resource_operation o
                    WHERE o.user_id=u.id AND o.source='local_test_fixture')) AS rows_with_fixture_history,
               sum(coalesce(t.balance,0))::text AS ledger_total,
               sum(coalesce(b.balance,0))::text AS balance_total
          FROM totals t FULL JOIN log_economy.resource_balance b USING(user_id,scope,asset_type,asset_id)
          LEFT JOIN public.users u ON u.id=coalesce(t.user_id,b.user_id)
         WHERE coalesce(t.balance,0) <> coalesce(b.balance,0)
         GROUP BY 1,2,3 ORDER BY 1,2,3
    """).fetchall()
    combined = dict(hot, balance_mismatches=sum(row['mismatches'] for row in differences))
    ready = (not gaps and combined['balance_mismatches'] == 0 and hot['legacy_exclusions'] == 0
             and guards['checked'] == guards['consistent'] == hot['imported_scopes'] > 0
             and guards['storage_guard'] and not guards['direct_write_tables'])
    return dict(observed_at=datetime.now(timezone.utc).isoformat(), retired_rows=total, guards=guards,
                retired_weeks=sorted(weeks), hot_only=hot, combined=combined, differences=differences,
                running_balance_gaps=gaps, status='PASS' if ready else 'FAIL')


if __name__ == '__main__':
    with psycopg.connect(**_develop_db_config(), row_factory=dict_row) as connection:
        result = audit(connection, PRIVATE / 'ledger-retirement-backups')
    print(json.dumps(result, indent=2))
    raise SystemExit(int(result['status'] != 'PASS'))
