"""P3.5 disposable database comparison. No external DSN."""
import sys, subprocess, unittest, json, statistics
from pathlib import Path
import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_p22_age import cold, receipt


class LedgerQueue(unittest.TestCase):
    def test_compare(self):
        cid, dsn = cold.start_temp_pg()
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", cid], check=True)
        with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as db:
            receipt.setup_minimal_public_storage(db)
            q = db.execute
            for name in cold.MIGRATIONS:
                q((ROOT / "migrations" / name).read_text(encoding="utf8"))
            q("set timezone='UTC';set search_path=log_economy,public")
            q("select ensure_week(current_date)")
            q(
                """insert into resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count,command_hash)
            select 'op-'||i,md5(i::text)::uuid,'legacy','match_settle','ref-'||i,repeat('a',64),current_date,'{"ok":true}',1,repeat('b',64)
            from generate_series(1,12000) i"""
            )

            def value(sql):
                return next(iter(q(sql).fetchone().values()))

            def ddl(mode):
                q((ROOT / "deployment/log-worker" / f"p35-ledger-{mode}.sql").read_text())

            def p95(sql):
                samples = [
                    value("explain (analyze,format json) " + sql)[0]["Execution Time"] for _ in range(21)
                ]
                return sorted(samples[1:])[-2]

            def measure():
                q("truncate resource_ledger restart identity")
                lsn = value("select pg_current_wal_insert_lsn()")
                q(
                    """insert into resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after)
                select operation_id,1,op_date,user_id,scope,'currency','gold',1,1 from resource_operation order by operation_id"""
                )
                wal = int(value(f"select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'{lsn}')"))
                size = int(
                    value(
                        "select sum(pg_indexes_size(relid)) from pg_partition_tree('resource_ledger') where isleaf"
                    )
                )
                q("update resource_ledger set exported_at=now() where ledger_id<=7000")
                q(
                    "update resource_ledger set export_batch_id=gen_random_uuid() where ledger_id between 7001 and 9000"
                )
                q("vacuum analyze resource_ledger")
                sql = """select ledger_id from resource_ledger where exported_at is null and export_batch_id is null
                order by op_date,ledger_id for update skip locked limit 64"""
                self.assertEqual([r["ledger_id"] for r in q(sql)], list(range(9001, 9065)))
                count = "select count(*) from resource_ledger where exported_at is null"
                self.assertEqual(value(count), 5000)
                return dict(wal=wal, index_bytes=size, claim_ms=p95(sql), count_ms=p95(count))

            baseline, candidate = [], []
            current = "old"
            for mode in ("old", "new", "new", "old", "old", "new"):
                if mode != current:
                    ddl("queue" if mode == "new" else "rollback")
                    current = mode
                (baseline if mode == "old" else candidate).append(measure())

            def median(rows):
                return {k: statistics.median(r[k] for r in rows) for k in rows[0]}

            before, after = median(baseline), median(candidate)
            print(json.dumps(dict(before=before, after=after)))
            self.assertLess(after["index_bytes"], before["index_bytes"])
            for n in (64, 128):
                self.assertIsNotNone(value("select (claim_resource_export('test',64,300)).batch_id"))
                self.assertEqual(
                    value(
                        "select count(*) from resource_ledger where ledger_id>9000 and export_batch_id is not null"
                    ),
                    n,
                )
            ddl("rollback")
            self.assertIsNone(value("select to_regclass('resource_ledger_queue_idx')"))
            self.assertEqual(value("select count(*) from resource_ledger"), 12000)
