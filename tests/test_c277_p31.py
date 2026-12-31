"""Isolated PostgreSQL integration and CPU/WAL sample for C277 P3.1. No live database."""
import sys, subprocess, time, json, io, unittest
from pathlib import Path
from datetime import timedelta
import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from c277_p22_age import cold, receipt
from c277_p01_sql import cpu_us
from logging_operation_retire import retire_operation_day
from logging_attribution_archive import read_attribution_day, lookup
from logging_cold_archive_worker import export_cold_archives


class Store(cold.MemoryS3):
    fault = None

    def get_object(self, Bucket, Key):
        if "/attribution/" in Key:
            if self.fault == "offline":
                raise OSError("offline")
            if self.fault == "missing":
                raise KeyError("missing")
            if (
                self.fault == "manifest"
                and Key.endswith(".json")
                or self.fault == "file"
                and Key.endswith(".parquet")
            ):
                return {"Body": io.BytesIO(b"corrupt")}
        return super().get_object(Bucket, Key)


class Retirement(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cid, dsn = cold.start_temp_pg()
        cls.addClassCleanup(subprocess.run, ["docker", "rm", "-f", cls.cid], check=True)
        cls.db = psycopg.connect(dsn, autocommit=True, row_factory=dict_row)
        cls.addClassCleanup(cls.db.close)
        receipt.setup_minimal_public_storage(cls.db)
        for name in (
            list(dict.fromkeys(cold.MIGRATIONS + receipt.MIGRATIONS + ["277_event_progress.sql"]))
            + ["367_attribution_archive_day.sql"] * 2
        ):
            cls.db.execute((ROOT / "migrations" / name).read_text(encoding="utf8"))
        cls.legacy_retirement = cls.db.execute(
            "SELECT pg_get_functiondef('log_economy.remember_retired_operation()'::regprocedure) AS ddl"
        ).fetchone()["ddl"]
        cold.install_decoded_views(cls.db)
        cls.db.execute("set timezone='UTC';set search_path=log_economy,public")
        cls.today = cls.db.execute("select current_date d").fetchone()["d"]

    def seed(self, age, n):
        self.q = self.db.execute
        self.s = Store()
        self.day = self.today - timedelta(days=age)
        self.q(
            """insert into resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,created_at,result,ledger_entry_count,command_hash)
        select %s||i,gen_random_uuid(),'legacy','match_settle','ref-'||i,repeat('a',64),%s,%s,'{"ok":true}',0,repeat('b',64)
        from generate_series(1,%s) i""",
            (str(age) + "-", self.day, self.day, n),
        )
        self.q(
            """insert into settlement_event_attribution select operation_id,
            jsonb_build_array(jsonb_build_object('event',repeat('v',650),'id',ref_id)),
            jsonb_build_array(jsonb_build_object('id',operation_id,'reward',123.4500))
            from resource_operation where op_date=%s""",
            (self.day,),
        )
        self.expected = self.hot()
        export_cold_archives(self.db, self.s, "test", "logs/cold", max_days=100)

    def hot(self):
        return {
            r["operation_id"]: r
            for r in self.q(
                """select operation_id,plans::text plans_json,applied::text applied_json
         from settlement_event_attribution join resource_operation using(operation_id) where op_date=%s""",
                (self.day,),
            )
        }

    def mark(self):
        self.q(
            "insert into resource_retired_week(week_start) values(date_trunc('week',%s::date)::date) on conflict do nothing",
            (self.day,),
        )

    def retire(self, enabled=True, days=60):
        return retire_operation_day(
            self.db, self.s, "test", self.day, retire_attribution=enabled, retention_days=days
        )

    def recover(self):
        return read_attribution_day(self.db, self.s, "test", self.day)

    def test_guards(self):
        self.seed(100, 3)
        self.assertEqual(self.retire(), 0)
        self.mark()
        self.assertEqual(self.retire(False), 0)
        self.assertEqual(self.retire(days=101), 0)
        self.q("select place_resource_retention_hold(current_date,'p31')")
        self.assertEqual(self.retire(), 0)
        self.q("select release_resource_retention_hold(current_date,'p31')")
        for fault, error in [
            ("missing", KeyError),
            ("offline", OSError),
            ("manifest", ValueError),
            ("file", ValueError),
        ]:
            self.s.fault = fault
            with self.assertRaises(error):
                self.retire()
            self.assertEqual(self.hot(), self.expected)
            self.assertIsNone(lookup(self.db, self.day))
        self.s.fault = None
        self.q("alter table resource_operation disable trigger remember_retired_operation")
        try:
            with self.assertRaisesRegex(ValueError, "TOMBSTONE"):
                self.retire()
        finally:
            self.q("alter table resource_operation enable trigger remember_retired_operation")
        self.assertEqual(self.hot(), self.expected)
        self.q(
            """insert into profile_command_receipt(operation_id,command_hash,result)
             values('100-1',repeat('b',64),'{}')"""
        )
        self.assertEqual(self.retire(), 2)
        self.assertEqual(list(self.hot()), ["100-1"])
        self.assertEqual(self.recover(), self.expected)
        self.s.fault = "file"
        with self.assertRaises(ValueError):
            self.retire()
        self.s.fault = None
        self.q("delete from profile_command_receipt where operation_id='100-1'")
        self.assertEqual(self.retire(), 1)
        self.assertEqual(self.retire(), 0)
        self.assertEqual(self.recover(), self.expected)
        for digest, code in [("a", "OPERATION_RECEIPT_EXPIRED"), ("c", "OPERATION_CONFLICT")]:
            with self.assertRaisesRegex(psycopg.errors.RaiseException, code):
                self.q(
                    """insert into resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result)
                values('100-1',gen_random_uuid(),'legacy','match_settle','ref-1',%s,current_date,'{}')""",
                    (digest * 64,),
                )

    def test_other_fk_and_drift(self):
        self.seed(119, 5)
        self.mark()
        self.q(
            "create table other_fk(id text references resource_operation(operation_id));insert into other_fk values('119-3')"
        )
        with psycopg.connect(self.db.info.dsn, password=self.db.info.password) as worker:
            worker.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended('attribution:'||%s,277))",
                (self.day.isoformat(),),
            )
            self.assertEqual(self.retire(), 0)
        key = self.q(
            "select object_key from cold_archive_export where op_date=%s and dataset='resource_operation'",
            (self.day,),
        ).fetchone()["object_key"]
        k = ("test", key + ".manifest.json")
        prior = self.s.objects[k]
        self.s.objects[k] = b"{}"
        with self.assertRaisesRegex(ValueError, "MANIFEST_INVALID"):
            self.retire()
        self.s.objects[k] = prior
        self.assertEqual(self.hot(), self.expected)
        self.assertEqual(self.retire(), 4)
        self.assertEqual(self.hot(), {"119-3": self.expected["119-3"]})
        self.q("delete from other_fk")
        self.q("update settlement_event_attribution set plans='[]' where operation_id='119-3'")
        with self.assertRaisesRegex(ValueError, "ATTRIBUTION_ARCHIVE_MISMATCH"):
            self.retire()
        self.q(
            "update settlement_event_attribution set plans=%s::jsonb where operation_id='119-3'",
            (self.expected["119-3"]["plans_json"],),
        )
        self.assertEqual(self.retire(), 1)
        self.assertEqual(self.recover(), self.expected)
        self.s.objects[("test", key)] = b"corrupted"
        with self.assertRaisesRegex(ValueError, "OPERATION_ARCHIVE_INVALID"):
            self.recover()

    def test_min_age(self):
        self.seed(30, 2)
        self.mark()
        self.assertEqual(self.retire(days=14), 0)
        self.assertEqual(self.hot(), self.expected)

    def test_sample(self):
        trials = []
        for age in [140, 141, 142]:
            self.seed(age, 500)
            self.mark()

            def measure(enabled):
                cpu = cpu_us(self.cid)
                lsn = self.q("select pg_current_wal_insert_lsn()::text lsn").fetchone()["lsn"]
                start = time.perf_counter()
                worker_start = time.process_time_ns()
                n = self.retire(enabled)
                worker_us = (time.process_time_ns() - worker_start) // 1000
                elapsed = time.perf_counter() - start
                gross = cpu_us(self.cid) - cpu
                idle = cpu_us(self.cid)
                time.sleep(elapsed)
                background = cpu_us(self.cid) - idle
                wal = self.q(
                    "select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn) n", (lsn,)
                ).fetchone()["n"]
                return dict(
                    removed=n,
                    worker_us=worker_us,
                    seconds=elapsed,
                    cpu_us=gross,
                    idle_us=background,
                    net_cpu_us=gross - background,
                    wal=int(wal),
                )

            original = self.q(
                """select sum(pg_column_size(a)+pg_column_size(o)) b from settlement_event_attribution a
                join resource_operation o using(operation_id) where o.op_date=%s""",
                (self.day,),
            ).fetchone()["b"]
            before = measure(False)
            after = measure(True)
            self.assertEqual((before["removed"], after["removed"]), (0, 500))
            self.assertEqual(self.recover(), self.expected)
            left = self.q(
                """select sum(pg_column_size(k))+(select pg_column_size(d) from attribution_archive_day d where op_date=%s) b
                from retired_operation_key k where operation_id like %s""",
                (self.day, str(age) + "-%"),
            ).fetchone()["b"]
            trials.append(
                dict(
                    before=before,
                    after=after,
                    source_bytes=original,
                    remaining_bytes=left,
                    archive_bytes=sum(
                        len(data) for (_, k), data in self.s.objects.items() if "/attribution/" in k
                    ),
                )
            )
        if __name__ == "__main__" and "--report" in REPORT_ARGS:
            (ROOT / "docs/reports/C277_P31.json").write_text(json.dumps(trials, indent=2) + "\n")


if __name__ == "__main__":
    REPORT_ARGS = sys.argv[1:]
    unittest.main(verbosity=2, argv=[a for a in sys.argv if a != "--report"])
