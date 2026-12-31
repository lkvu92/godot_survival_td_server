"""End-to-end retention role and archive checks on disposable PostgreSQL."""
import unittest
from unittest.mock import Mock
import test_c277_p31 as base
from logging_retention_worker import run
from logging_compression_worker import Deferred


class Worker(unittest.TestCase):
    def test_role(self):
        case = base.Retirement
        case.setUpClass()
        self.addCleanup(case.doClassCleanups)
        fixture = case()
        db = fixture.db
        q = db.execute
        # Exercise the legacy compact-keys migration with its original retirement
        # trigger. The current archive reader also needs the V4 decoded views.
        q(case.legacy_retirement)
        fixture.seed(130, 3)
        fixture.mark()
        self.assertEqual(fixture.retire(), 3)
        legacy = q(
            "select * from retired_operation_key order by operation_id"
        ).fetchall()
        self.assertEqual(len(legacy), 3)
        for path in [
            "deployment/log-worker/compact-keys.sql",
            "migrations/373_retention_hold_lock.sql",
            "deployment/log-worker/retention-role.sql",
        ]:
            q((base.ROOT / path).read_text(encoding="utf8"))
        self.assertEqual(
            q("select * from retired_operation_key order by operation_id").fetchall(),
            legacy,
        )
        fixture.seed(120, 10)

        def work(apply=True, guard=None):
            q("SET ROLE ttl_log_retention")
            try:
                return run(db, fixture.s, "test", guard or Mock(), apply=apply)
            finally:
                q("RESET ROLE")

        self.assertIsNone(work(False)["day"])
        fixture.mark()
        self.assertEqual(work(False)["day"], fixture.day.isoformat())
        q("select place_resource_retention_hold(current_date,'test')")
        self.assertEqual(work()["status"], "HELD")
        q("select release_resource_retention_hold(current_date,'test')")
        guard = Mock()
        guard.batch_size.side_effect = [64, 64, Deferred()]
        with self.assertRaises(Deferred):
            work(guard=guard)
        self.assertEqual(fixture.hot(), fixture.expected)
        fixture.s.fault = "manifest"
        with self.assertRaises(ValueError):
            work()
        fixture.s.fault = None
        self.assertEqual(fixture.hot(), fixture.expected)
        from c277_p37_live import store
        from contextlib import ExitStack
        stack = ExitStack()
        self.addCleanup(stack.close)
        client,_ = stack.enter_context(store())
        client.create_bucket(Bucket="test")
        for (bucket,key),body in fixture.s.objects.items():
            if "/attribution/" not in key:
                client.put_object(Bucket=bucket, Key=key, Body=body)
        fixture.s=client
        self.assertEqual(work()["removed"], 10)
        self.assertEqual(work()["removed"], 0)
        self.assertEqual(fixture.recover(), fixture.expected)
        self.assertEqual(
            q(
                "select count(*) n from retired_operation_storage where packed is not null"
            ).fetchone()["n"],
            10,
        )
        before = q(
            "select * from retired_operation_key order by operation_id"
        ).fetchall()
        self.assertEqual(len(before), 13)
        q((base.ROOT / "deployment/log-worker/compact-keys-rollback.sql").read_text())
        self.assertEqual(
            q("select * from retired_operation_key order by operation_id").fetchall(),
            before,
        )
        self.assertEqual(work()["removed"], 0)
        q((base.ROOT / "deployment/log-worker/compact-keys.sql").read_text())
        self.assertEqual(work()["removed"], 0)
        self.assertEqual(
            q("select * from retired_operation_key order by operation_id").fetchall(),
            before,
        )


if __name__ == "__main__":
    unittest.main()
