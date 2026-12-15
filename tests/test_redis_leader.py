"""C274 coordination semantics; fake Redis is atomic, it is not a Redis integration test."""
import importlib.util
import io
import os
from pathlib import Path
import sys
import threading
import time
import unittest
from unittest.mock import patch

NAKAMA = Path(__file__).resolve().parents[1] / "nakama"
sys.path.insert(0, str(NAKAMA))
from redis_leader import LeaseError, RedisClient, WorkerLeader, RELEASE_SCRIPT, RENEW_SCRIPT


class FakeRedis:
    timeout = 2
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.values = {}
        self.mutex = threading.Lock()
        self.down = False
        self.renewed = threading.Event()

    def command(self, *parts):
        with self.mutex:
            if self.down:
                raise LeaseError("unavailable")
            now = self.clock()
            self.values = {key: value for key, value in self.values.items() if value[1] > now}
            if parts[0] == "SET":
                _, key, token, nx, px, ttl = parts
                assert (nx, px) == ("NX", "PX")
                if key in self.values:
                    return None
                self.values[key] = (token, now + ttl / 1000)
                return "OK"
            _, script, count, key, token, *args = parts
            assert count == 1
            if self.values.get(key, (None,))[0] != token:
                return 0
            if script == RENEW_SCRIPT:
                if round((self.values[key][1]-now)*1000) < args[1]:
                    return 0
                self.values[key] = (token, now + args[0] / 1000)
                self.renewed.set()
            elif script == RELEASE_SCRIPT:
                del self.values[key]
            else:
                raise AssertionError("Unexpected script")
            return 1


class WorkerLeaseTests(unittest.TestCase):
    def test_expired_provisional_lock_cannot_replace_new_owner(self):
        now = [0]
        redis = FakeRedis(lambda: now[0])
        leader = WorkerLeader(redis, "job", "old", clock=redis.clock)
        original = redis.command
        def intercept(*parts):
            if parts[0] == "EVAL":
                self.assertEqual(redis.values["job"][1], 2)
                now[0] = 3
                self.assertEqual(original("SET", "job", "new", "NX", "PX", 60000), "OK")
            return original(*parts)
        with patch.object(redis, "command", side_effect=intercept):
            self.assertFalse(leader.allowed())
        leader.__exit__()
        self.assertEqual(redis.values["job"], ("new", 63))

    def test_lost_confirmation_does_not_grant_local_permission(self):
        redis = FakeRedis()
        leader = WorkerLeader(redis, "job", "old")
        original = redis.command
        def intercept(*parts):
            result = original(*parts)
            if parts[:2] == ("EVAL", RENEW_SCRIPT):
                raise LeaseError("lost confirmation")
            return result
        with patch.object(redis, "command", side_effect=intercept):
            with self.assertRaises(LeaseError):
                leader.allowed()
        self.assertFalse(leader.renew())
        self.assertNotIn("job", redis.values)
        successor = WorkerLeader(redis, "job", "new")
        self.assertTrue(successor.allowed())
        self.assertFalse(leader.allowed())
        leader.__exit__()
        self.assertTrue(redis.values["job"][0].startswith("new:"))

    def test_lost_confirmation_and_cleanup_failure_wait_for_expiry(self):
        now = [0]
        redis = FakeRedis(lambda: now[0])
        leader = WorkerLeader(redis, "job", "old", clock=redis.clock)
        original = redis.command
        releases = []
        def intercept(*parts):
            if parts[:2] == ("EVAL", RELEASE_SCRIPT):
                releases.append(parts[4])
                raise LeaseError("cleanup failed")
            result = original(*parts)
            if parts[:2] == ("EVAL", RENEW_SCRIPT):
                raise LeaseError("lost confirmation")
            return result
        with patch.object(redis, "command", side_effect=intercept):
            with self.assertRaisesRegex(LeaseError, "^Scheduler skipped: Redis coordination unavailable$"):
                leader.allowed()
        self.assertEqual(releases, [redis.values["job"][0]])
        leader.__exit__()
        successor = WorkerLeader(redis, "job", "new", clock=redis.clock)
        self.assertFalse(successor.allowed())
        now[0] = 61
        self.assertTrue(successor.allowed())

    def test_renewal_boundary_and_late_delivery(self):
        for elapsed, expected in [(17, True), (17.001, False), (28, False)]:
            with self.subTest(elapsed=elapsed):
                now = [0]
                redis = FakeRedis(lambda: now[0])
                leader = WorkerLeader(redis, "job", "sv1", clock=redis.clock)
                self.assertTrue(leader.allowed())
                now[0] = elapsed
                self.assertEqual(leader.renew(), expected)
                self.assertEqual(redis.values["job"][1], elapsed+60 if expected else 60)
                self.assertEqual(leader.allowed(), expected)

    def test_contending_nodes_allow_only_one_leader(self):
        redis = FakeRedis()
        leaders = [WorkerLeader(redis, "lock:worker:mail", "sv" + str(i)) for i in range(5)]
        barrier = threading.Barrier(5)
        results = []
        def acquire(leader):
            barrier.wait()
            results.append(leader.allowed())
        threads = [threading.Thread(target=acquire, args=(leader,)) for leader in leaders]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(results.count(True), 1)
        self.assertEqual(results.count(False), 4)
        for leader in leaders:
            leader.__exit__()

    def test_same_node_processes_do_not_share_ownership(self):
        redis = FakeRedis()
        first = WorkerLeader(redis, "job", "sv1")
        second = WorkerLeader(redis, "job", "sv1")
        self.assertTrue(first.allowed())
        old_token = redis.values["job"][0]
        self.assertFalse(second.allowed())
        second.__exit__()
        self.assertEqual(redis.values["job"][0], old_token)
        first.__exit__()
        self.assertTrue(WorkerLeader(redis, "job", "sv1").allowed())
        self.assertNotEqual(redis.values["job"][0], old_token)

    def test_expired_owner_cannot_renew_or_delete_successor(self):
        now = [0]
        clock = lambda: now[0]
        redis = FakeRedis(clock)
        old = WorkerLeader(redis, "job", "sv1", clock=clock)
        new = WorkerLeader(redis, "job", "sv2", clock=clock)
        self.assertTrue(old.allowed())
        now[0] = 61
        self.assertTrue(new.allowed())
        token = redis.values["job"][0]
        self.assertFalse(old.renew())
        old.__exit__()
        self.assertEqual(redis.values["job"][0], token)
        self.assertTrue(new.renew())

    def test_release_checks_token_even_before_local_expiry(self):
        redis = FakeRedis()
        leader = WorkerLeader(redis, "job", "sv1")
        self.assertTrue(leader.allowed())
        redis.values["job"] = ("other-token", time.monotonic() + 60)
        leader.__exit__()
        self.assertEqual(redis.values["job"][0], "other-token")

    def test_lost_renewal_stops_permission_and_does_not_delete_lock(self):
        redis = FakeRedis()
        leader = WorkerLeader(redis, "job", "sv1")
        self.assertTrue(leader.allowed())
        redis.down = True
        self.assertFalse(leader.renew())
        with self.assertRaises(LeaseError):
            leader.allowed()
        redis.down = False
        self.assertFalse(leader.allowed())
        leader.__exit__()
        self.assertIn("job", redis.values)

    def test_heartbeat_runs_independently_of_synchronous_tick(self):
        redis = FakeRedis()
        with WorkerLeader(redis, "job", "sv1", ttl_sec=1, renew_sec=0.05) as leader:
            self.assertTrue(leader.allowed())
            redis.renewed.clear()
            # Simulates the scheduler thread blocked inside a synchronous RPC.
            self.assertTrue(redis.renewed.wait(2))
        self.assertNotIn("job", redis.values)

    def test_different_job_keys_have_independent_leaders(self):
        redis = FakeRedis()
        self.assertTrue(WorkerLeader(redis, "lock:worker:mail", "sv1").allowed())
        self.assertTrue(WorkerLeader(redis, "lock:worker:sweep", "sv2").allowed())

    def test_local_legacy_mode_without_redis(self):
        with patch.dict(os.environ, {}, clear=True):
            with WorkerLeader.from_env("mail") as leader:
                self.assertTrue(leader.allowed())

    def test_production_requires_redis_and_password_and_node(self):
        for values in (
            {"APP_ENVIRONMENT": "production"},
            {"APP_ENVIRONMENT": "production", "REDIS_ADDR": "redis:6379", "NODE_ID": "sv1"},
            {"APP_ENVIRONMENT": "production", "REDIS_ADDR": "redis:6379", "REDIS_PASSWORD": "secret"},
        ):
            with self.subTest(values=list(values)), patch.dict(os.environ, values, clear=True):
                with self.assertRaises(ValueError):
                    WorkerLeader.from_env("mail")

    def test_once_cannot_bypass_production_coordination(self):
        for script in ("mail_tick", "sweep_tick"):
            spec = importlib.util.spec_from_file_location(script, NAKAMA / (script + ".py"))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            with patch.dict(os.environ, {"APP_ENVIRONMENT": "production"}, clear=True), \
                    patch.object(module.sys, "argv", [script, "--once"]), \
                    patch.object(module, "tick") as tick, patch("sys.stderr", new_callable=io.StringIO):
                self.assertEqual(module.main(), 1)
                tick.assert_not_called()

    def test_weekly_once_cannot_bypass_production_coordination(self):
        import weekly_leaderboard_tick as weekly
        with patch.dict(os.environ, {"APP_ENVIRONMENT": "production"}, clear=True), \
                patch.object(weekly, "invoke_rpc") as rpc:
            with self.assertRaises(weekly.SeedError):
                weekly.main()
            rpc.assert_not_called()


class RedisProtocolTests(unittest.TestCase):
    def test_bulk_encoding_prevents_password_or_key_command_injection(self):
        value = "secret\r\nSET bad 1"
        encoded = RedisClient._encode(("AUTH", value))
        self.assertEqual(encoded, b"*2\r\n$4\r\nAUTH\r\n$17\r\nsecret\r\nSET bad 1\r\n")

    def test_bounded_parser_and_safe_error(self):
        self.assertEqual(RedisClient._read(io.BytesIO(b"+OK\r\n")), "OK")
        self.assertIsNone(RedisClient._read(io.BytesIO(b"$-1\r\n")))
        self.assertEqual(RedisClient._read(io.BytesIO(b":1\r\n")), 1)
        for response in (b"$999999999\r\n", b"$4\r\nabc\r\n", b"-ERR private-secret\r\n"):
            with self.subTest(response=response):
                with self.assertRaises(LeaseError) as error:
                    RedisClient._read(io.BytesIO(response))
                self.assertNotIn("private-secret", str(error.exception))

    def test_client_hides_socket_errors(self):
        with patch("redis_leader.socket.create_connection", side_effect=OSError("private-secret")):
            with self.assertRaisesRegex(LeaseError, "^Redis coordination unavailable$"):
                RedisClient("localhost:6379", "password").command("GET", "key")


if __name__ == "__main__":
    unittest.main()
