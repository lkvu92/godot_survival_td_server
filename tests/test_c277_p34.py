import io
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
import psycopg
from psycopg.rows import dict_row
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_p22_age import cold, receipt
import logging_compression_worker as worker


class Compression(unittest.TestCase):
    def test_cpu(self):
        for pct, size in [(59, 64), (60, 16), (75, None)]:
            with patch.object(worker, "ticks", side_effect=[(0, 0), (100, 100 - pct)]), patch.object(
                worker.time, "sleep"
            ):
                if size:
                    self.assertEqual(worker.Guard().batch_size(), size)
                else:
                    with self.assertRaises(worker.Deferred):
                        worker.Guard().batch_size()
        g = worker.Guard()
        g.remaining = 2
        with self.assertRaisesRegex(RuntimeError, "DAY_LIMIT"):
            g.account([{"x": "abc"}])

    def test_role_and_retries(self):
        cid, dsn = cold.start_temp_pg()
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", cid], check=True)
        with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as db:
            receipt.setup_minimal_public_storage(db)
            q = db.execute
            for name in cold.MIGRATIONS:
                q((ROOT / "migrations" / name).read_text(encoding="utf8"))
            cold.install_decoded_views(db)
            q((ROOT / "deployment/log-worker/cold-compression-role.sql").read_text())
            q(
                """insert into log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,created_at,result,ledger_entry_count,command_hash)
            select 'test-'||i,gen_random_uuid(),'legacy','match_settle','ref-'||i,repeat('a',64),current_date-3,current_date-3,'{"ok":true}',0,repeat('b',64)
            from generate_series(1,513) i"""
            )
            q("set role ttl_cold_compression")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                q("delete from log_economy.resource_operation where false")
            store = cold.MemoryS3()
            g = worker.Guard()

            def run():
                return worker.run(db, store, "test", g)

            with psycopg.connect(dsn) as other:
                other.execute("select pg_advisory_lock(%s)", (worker.LOCK,))
                self.assertEqual(run()["status"], "BUSY")
            with patch.object(g, "batch_size", side_effect=[64] * 14 + [worker.Deferred()]):
                self.assertEqual(run()["status"], "DEFER_CPU")
                self.assertFalse(store.objects)
            get = store.get_object

            def corrupt(Bucket, Key):
                return {"Body": io.BytesIO(b"bad")} if Key.endswith(".json") else get(Bucket, Key)

            with patch.object(g, "batch_size", return_value=64):
                with patch.object(store, "get_object", corrupt), self.assertRaisesRegex(
                    RuntimeError, "MANIFEST"
                ):
                    run()
                self.assertIsNone(q("select dataset from log_economy.cold_archive_export").fetchone())
                result = run()
                self.assertEqual(result["exported_count"], 1)
                data = store.objects["test", result["exported"][0]["object_key"]]
                table = pq.read_table(io.BytesIO(data))
                self.assertEqual(
                    set(table["operation_id"].to_pylist()), {"test-" + str(i) for i in range(1, 514)}
                )
                self.assertEqual(run()["exported_count"], 0)
                self.assertIsNone(
                    q(
                        "select 1 from pg_locks where locktype='advisory' and pid=pg_backend_pid()"
                    ).fetchone()
                )
