"""C274: configuration and operator failure paths, with no external services."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "nakama"))
import configure_runtime as runtime
import node_operator as operator


def environment():
    names = ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB", "NAKAMA_SERVER_KEY",
             "NAKAMA_CONSOLE_USERNAME", "NAKAMA_CONSOLE_PASSWORD", "NAKAMA_CONSOLE_SIGNING_KEY",
             "NAKAMA_CONSOLE_MFA_KEY", "NAKAMA_SESSION_ENCRYPTION_KEY", "NAKAMA_SESSION_REFRESH_ENCRYPTION_KEY",
             "NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET", "APP_ENVIRONMENT", "ANDROID_PACKAGE_NAME",
             "CONFIG_ADMIN_USER_ID", "ADMOB_REWARDED_UNIT_ID_DEVELOP", "ADMOB_REWARDED_UNIT_ID_PRODUCTION"]
    return {name: "synthetic-" + name for name in names}


class NodeConfigTests(unittest.TestCase):
    def test_check_links_uses_ephemeral_jobs_without_credentials_in_argv(self):
        env = {"POSTGRES_DIRECT_PORT": "15433", "POSTGRES_PASSWORD": "private-fixture"}
        with mock.patch.object(operator.subprocess, "run") as command:
            operator.check_data_links(["docker", "compose"], env)
        self.assertEqual(command.call_count, 3)
        jobs = [c.args[0] for c in command.call_args_list]
        self.assertIn("PGPORT=15433", jobs[0])
        self.assertNotIn("PGPORT=15433", jobs[1])
        self.assertEqual([job[-4] for job in jobs], ["readiness", "readiness", "sweep-worker"])
        for job in jobs:
            self.assertIn("--no-deps", job)
            self.assertIn("--rm", job)
            self.assertNotIn("private-fixture", str(job))
            compile(job[-1], "<probe>", "exec")

    def test_check_links_reports_all_failed_services_and_hides_stderr(self):
        failure = operator.subprocess.CalledProcessError(1, "fixture", stderr=b"secret")
        with mock.patch.object(operator.subprocess, "run", side_effect=[failure, None, failure]):
            with self.assertRaises(operator.OperatorError) as exc:
                operator.check_data_links(["docker", "compose"], {})
        self.assertIn("PostgreSQL, Redis", str(exc.exception))
        self.assertNotIn("secret", str(exc.exception))
        with self.assertRaises(operator.OperatorError):
            operator.check_data_links([], {"POSTGRES_DIRECT_PORT": "65536"})

    def test_global_hold_blocks_writer_actions_without_docker(self):
        with tempfile.TemporaryDirectory() as temp:
            state = Path(temp) / "state"
            operator.main(["hold", "--state-dir", str(state)])
            with mock.patch.object(operator, "load_config", side_effect=AssertionError("must stay held")):
                for action in ["start", "migrate", "resume", "workers-start"]:
                    with self.assertRaises(operator.OperatorError):
                        operator.main([action, "--state-dir", str(state)])
            with self.assertRaises(operator.OperatorError):
                operator.main(["release-hold", "--state-dir", str(state)])
            operator.main(["release-hold", "--maintenance-confirmed", "--state-dir", str(state)])
            self.assertFalse((state / "global-maintenance").exists())
            self.assertTrue((state / "maintenance").exists())

    def test_host_operator_uses_loopback_only_for_develop_docker_alias(self):
        driver = mock.Mock()
        driver.Error = type("DatabaseError", (Exception,), {})
        env = {"POSTGRES_HOST": "host.docker.internal", "POSTGRES_DIRECT_PORT": "15433",
               "POSTGRES_DB": "test", "POSTGRES_USER": "test", "POSTGRES_PASSWORD": "private",
               "APP_ENVIRONMENT": "develop"}
        with mock.patch.dict(sys.modules, {"psycopg": driver}):
            operator.connect_db(env)
            self.assertEqual(driver.connect.call_args.kwargs["host"], "127.0.0.1")
            env["APP_ENVIRONMENT"] = "production"
            operator.connect_db(env)
            self.assertEqual(driver.connect.call_args.kwargs["host"], "host.docker.internal")

    def test_database_error_is_classified_without_credentials(self):
        driver = mock.Mock()
        driver.Error = type("DatabaseError", (Exception,), {})
        driver.connect.side_effect = driver.Error("password authentication failed private-password")
        env = {"POSTGRES_HOST": "127.0.0.1", "POSTGRES_DB": "test", "POSTGRES_USER": "test", "POSTGRES_PASSWORD": "private"}
        with mock.patch.dict(sys.modules, {"psycopg": driver}), self.assertRaises(operator.OperatorError) as caught:
            operator.connect_db(env)
        self.assertIn("authentication failed", str(caught.exception))
        self.assertNotIn("private-password", str(caught.exception))

    def test_local_address_keeps_defaults(self):
        env = environment()
        address = runtime.make_config(env)["database"]["address"][0]
        self.assertIn("@postgres:5432/", address)
        self.assertNotIn("name", runtime.make_config(env))

    def test_credentials_are_url_encoded(self):
        env = environment()
        env.update(POSTGRES_PASSWORD="a@b:/?#%", POSTGRES_DB="game/db")
        self.assertIn("a%40b%3A%2F%3F%23%25@postgres:5432/game%2Fdb", runtime.make_config(env)["database"]["address"][0])

    def test_node_pool_and_name(self):
        env = environment()
        env.update(NODE_ID="nakama-sv1", POSTGRES_HOST="db.internal", POSTGRES_PORT="6432")
        cfg = runtime.make_config(env)
        self.assertEqual(cfg["name"], "nakama-sv1")
        self.assertIn("@db.internal:6432/", cfg["database"]["address"][0])
        self.assertEqual(cfg["database"]["max_open_conns"], 20)

    def test_fixed_javascript_pool(self):
        env = environment()
        env.update(NODE_ID="nakama-sv2", NAKAMA_JS_COUNT="")
        for key in ("js_min_count", "js_max_count"):
            self.assertNotIn(key, runtime.make_config(env)["runtime"])
        for value in ("1", "8", "32"):
            env["NAKAMA_JS_COUNT"] = value
            cfg = runtime.make_config(env)["runtime"]
            self.assertEqual((cfg["js_min_count"], cfg["js_max_count"]), (int(value), int(value)))
        for value in ("0", "-1", "33", "1.5", "auto"):
            env["NAKAMA_JS_COUNT"] = value
            with self.assertRaises(runtime.ConfigError):
                runtime.make_config(env)

    def test_invalid_host_port_and_node_do_not_echo_values(self):
        for key, value in [("POSTGRES_HOST", "host/path"), ("POSTGRES_PORT", "70000"),
                           ("POSTGRES_PORT", "0"), ("NODE_ID", "x" * 17), ("NODE_ID", "node;cmd")]:
            env = environment()
            env[key] = value
            with self.assertRaises(runtime.ConfigError) as exc:
                runtime.make_config(env)
            self.assertNotIn(value, str(exc.exception))

    def test_operator_renders_runtime_and_direct_configs_with_shared_token(self):
        env = environment()
        env.update(NODE_ID="sv1", POSTGRES_HOST="db.internal", POSTGRES_PORT="6432",
                   POSTGRES_DIRECT_PORT="5432", CONFIG_PUBLISH_TOKEN="a" * 64)
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)):
            operator.render(env)
            pooled = json.loads((Path(temp) / "runtime.node.secret.yml").read_text())
            direct = json.loads((Path(temp) / "runtime.migration.secret.yml").read_text())
            self.assertIn(":6432/", pooled["database"]["address"][0])
            self.assertIn(":5432/", direct["database"]["address"][0])
            self.assertIn("CONFIG_PUBLISH_TOKEN=" + "a" * 64, pooled["runtime"]["env"])
            self.assertEqual(list(Path(temp).glob("*.publish-token")), [])

    def test_operator_rejects_missing_shared_token(self):
        with self.assertRaises(operator.OperatorError):
            operator.render(environment())

    def test_restricted_runtime_preserves_separate_migration_secret(self):
        env = environment()
        env.update(NODE_ID="sv1", POSTGRES_HOST="db.internal", POSTGRES_PORT="6432",
                   POSTGRES_DIRECT_PORT="5432", CONFIG_PUBLISH_TOKEN="a" * 64)
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)):
            operator.render(env)
            target = Path(temp) / "runtime.migration.secret.yml"
            original = target.read_bytes()
            env.update(POSTGRES_USER="restricted", POSTGRES_PASSWORD="runtime-only",
                       DB_SCHEMA_BOOTSTRAP_ENABLED="false")
            operator.render(env)
            self.assertEqual(target.read_bytes(), original)
            runtime_doc = json.loads((Path(temp) / "runtime.node.secret.yml").read_text())
            self.assertIn("restricted:runtime-only@", runtime_doc["database"]["address"][0])
            self.assertNotIn("synthetic-POSTGRES_PASSWORD", json.dumps(runtime_doc))
            self.assertIn("DB_SCHEMA_BOOTSTRAP_ENABLED=false", runtime_doc["runtime"]["env"])
            for change in [{"POSTGRES_USER": "synthetic-POSTGRES_USER"},
                           {"POSTGRES_DB": "other"}, {"POSTGRES_HOST": "other"},
                           {"POSTGRES_DIRECT_PORT": "5433"}]:
                with self.subTest(change=change), self.assertRaises(operator.OperatorError):
                    operator.render({**env, **change})
            target.unlink()
            with self.assertRaises(operator.OperatorError):
                operator.render(env)

    def test_render_uses_each_nodes_resolved_secret_mount(self):
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)), mock.patch.object(operator, "render") as render:
            doc = {"services": {name: {"volumes": [{"source": str(Path(temp) / file), "target": "/run/secrets/nakama-runtime.yml"}]} for name, file in [("nakama", "sv2.runtime.yml"), ("migrate", "sv2.migration.yml")]}}
            operator.render_document({}, doc)
            self.assertEqual(render.call_args.kwargs["runtime_path"], Path(temp).resolve() / "sv2.runtime.yml")
            self.assertEqual(render.call_args.kwargs["migration_path"], Path(temp).resolve() / "sv2.migration.yml")

    def test_render_refuses_shared_or_outside_secret_outputs(self):
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)), mock.patch.object(operator, "render") as render:
            doc = {"services": {name: {"volumes": [{"source": str(Path(temp) / "shared.yml"), "target": "/run/secrets/nakama-runtime.yml"}]} for name in ["nakama", "migrate"]}}
            with self.assertRaises(operator.OperatorError):
                operator.render_document({}, doc)
            render.assert_not_called()
            doc["services"]["nakama"]["volumes"][0]["source"] = str(Path(temp).parent / "outside.yml")
            with self.assertRaises(operator.OperatorError):
                operator.render_document({}, doc)
            render.assert_not_called()

    def test_lock_waits_then_acquires(self):
        conn = mock.Mock()
        conn.execute.return_value.fetchone.side_effect = [(False,), (True,)]
        with mock.patch.object(operator.time, "sleep"):
            operator.acquire(conn)
        self.assertEqual(conn.execute.call_count, 2)

    def test_lock_timeout_never_starts_service(self):
        conn = mock.Mock()
        conn.execute.return_value.fetchone.return_value = (False,)
        with mock.patch.object(operator.time, "monotonic", side_effect=[0, 121]):
            with self.assertRaises(operator.OperatorError):
                operator.acquire(conn)

    def test_guard_terminates_cli_on_lock_disconnect(self):
        conn = mock.Mock()
        conn.execute.side_effect = OSError("network disconnected")
        proc = mock.Mock(returncode=None)
        proc.poll.return_value = None
        with mock.patch.object(operator.subprocess, "Popen", return_value=proc):
            with self.assertRaises(OSError):
                operator.guarded_command(conn, ["synthetic"])
        proc.terminate.assert_called_once()
        proc.wait.assert_called_once()

    def test_marker_is_readable_and_resume_removes_it(self):
        with tempfile.TemporaryDirectory() as temp:
            state = Path(temp) / "state"
            operator.maintenance(state, True)
            self.assertTrue((state / "maintenance").exists())
            operator.maintenance(state, False)
            self.assertFalse((state / "maintenance").exists())

    def test_failed_migration_cleans_exact_one_off_before_releasing_lock(self):
        env = environment()
        conn = mock.Mock()
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)), \
             mock.patch.object(operator, "load_config", return_value=({}, env)), \
             mock.patch.object(operator, "connect_db", return_value=conn), \
             mock.patch.object(operator, "acquire"), mock.patch.object(operator, "render"), \
             mock.patch.object(operator, "guarded_command", side_effect=operator.OperatorError("failed")) as launch, \
             mock.patch.object(operator, "run") as cleanup:
            with self.assertRaises(operator.OperatorError):
                operator.main(["migrate", "--maintenance-confirmed"])
            args = launch.call_args.args[1]
            name = args[args.index("--name") + 1]
            self.assertTrue(name.startswith("ttl-node-migrate-"))
            cleanup.assert_called_once_with(["docker", "rm", "--force", name])
            conn.close.assert_called_once()

    def test_workers_start_cannot_implicitly_boot_app_or_run_while_drained(self):
        conn = mock.Mock()
        with tempfile.TemporaryDirectory() as temp, mock.patch.object(operator, "ROOT", Path(temp)), \
             mock.patch.object(operator, "load_config", return_value=({}, environment())), \
             mock.patch.object(operator, "connect_db", return_value=conn), \
             mock.patch.object(operator, "acquire"), \
             mock.patch.object(operator, "wait_ready"), mock.patch.object(operator, "guarded_command") as launch:
            operator.maintenance(Path(temp) / ".node-state", True)
            with self.assertRaises(operator.OperatorError):
                operator.main(["workers-start"])
            launch.assert_not_called()
            operator.maintenance(Path(temp) / ".node-state", False)
            operator.main(["workers-start"])
            self.assertIn("--no-deps", launch.call_args.args[1])


if __name__ == "__main__":
    unittest.main()
