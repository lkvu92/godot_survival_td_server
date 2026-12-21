import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

PATH = Path(__file__).resolve().parents[1] / "nakama" / "configure_runtime.py"
SPEC = importlib.util.spec_from_file_location("configure_runtime", PATH)
runtime = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runtime)


class RuntimeSecretsTests(unittest.TestCase):
    def test_stage_prewarm_is_optional(self):
        key = "C277_PREWARM_STAGE_ID"
        base = self.env()
        self.assertFalse(any(v.startswith(key+"=") for v in runtime.make_config(base)["runtime"]["env"]))
        values = runtime.make_config({**base, key:"stage_flame_frontier"})["runtime"]["env"]
        self.assertIn(key+"=stage_flame_frontier", values)
        for invalid in ("x"*129,"stage 1","stage\nX=1"):
            with self.assertRaises(runtime.ConfigError):
                runtime.make_config({**base, key:invalid})

    def test_settlement_preflight(self):
        key = "C309_SETTLEMENT_PREFLIGHT"
        for value, expected in [(None, "false"), ("false", "false"), ("true", "true"), ("TRUE", "true")]:
            env = self.env()
            if value is not None:
                env[key] = value
            values = runtime.make_config(env)["runtime"]["env"]
            self.assertEqual([v for v in values if v.startswith(key+"=")], [key+"="+expected])
        for value in ("", "0", "yes", "true\n", "true "):
            with self.assertRaises(runtime.ConfigError):
                runtime.make_config({**self.env(), key:value})

    def test_window_key_is_isolated(self):
        base=dict(self.env(),NODE_ID="node1",APP_ENVIRONMENT="develop",RPC_INGRESS_METRICS="true")
        self.assertFalse(any(s.startswith("C309_WINDOW_") for s in runtime.make_config(base)["runtime"]["env"]))
        env=dict(base,C309_WINDOW_KEY="ab"*32)
        self.assertIn("C309_WINDOW_NODE=node1",runtime.make_config(env)["runtime"]["env"])
        for edit in [dict(APP_ENVIRONMENT="production"),dict(APP_ENVIRONMENT="sandbox"),
                     dict(NODE_ID=""),dict(RPC_INGRESS_METRICS="false"),dict(C309_WINDOW_KEY="bad"),
                     dict(NAKAMA_SERVER_KEY=env["C309_WINDOW_KEY"])]:
            with self.assertRaises(runtime.ConfigError):
                runtime.make_config({**env,**edit})

    def test_c309_node_capacity(self):
        env = dict(self.env(), NODE_ID="fixture")
        baseline = runtime.make_config(env)
        self.assertEqual(baseline["database"]["max_open_conns"], 20)
        self.assertNotIn("max_message_size_bytes", baseline["socket"])
        self.assertFalse(baseline["session"]["single_socket"])
        self.assertTrue(runtime.make_config({**env,"NAKAMA_RT_SINGLE_SOCKET":"true"})["session"]["single_socket"])
        with self.assertRaises(runtime.ConfigError):
            runtime.make_config({**env,"NAKAMA_RT_SINGLE_SOCKET":"yes"})
        env.update(NAKAMA_DB_MAX_OPEN="10", NAKAMA_DB_MAX_IDLE="2",
                   NAKAMA_RT_MAX_BYTES="4096", NAKAMA_RT_QUEUE="16")
        tuned = runtime.make_config(env)
        self.assertEqual(tuned["database"]["max_idle_conns"], 2)
        self.assertEqual(tuned["socket"]["max_message_size_bytes"], 4096)
        self.assertEqual(tuned["socket"]["outgoing_queue_size"], 16)
        for key, invalid in [("NAKAMA_DB_MAX_IDLE","11"),("NAKAMA_RT_QUEUE","-1"),
                             ("NAKAMA_RT_MAX_BYTES","0"),("RPC_INGRESS_METRICS","typo")]:
            with self.assertRaises(runtime.ConfigError):
                runtime.make_config({**env,key:invalid})

    def test_bootstrap_boolean_is_strict_and_forwarded(self):
        env = self.env()
        self.assertIn('DB_SCHEMA_BOOTSTRAP_ENABLED=true', runtime.make_config(env)['runtime']['env'])
        env['DB_SCHEMA_BOOTSTRAP_ENABLED'] = 'false'
        self.assertIn('DB_SCHEMA_BOOTSTRAP_ENABLED=false', runtime.make_config(env)['runtime']['env'])
        env['DB_SCHEMA_BOOTSTRAP_ENABLED'] = 'private-invalid-marker'
        with self.assertRaises(runtime.ConfigError) as failure:
            runtime.make_config(env)
        self.assertNotIn('private-invalid-marker', str(failure.exception))

    def test_enforcement_flags_are_rendered_and_dependencies_fail_closed(self):
        env = self.env()
        env['LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED'] = 'true'
        with self.assertRaises(runtime.ConfigError):
            runtime.make_config(env)
        for name in ['LOG_ECONOMY_ENABLED', 'LOG_EVENT_PROGRESS_ENABLED', 'LOG_MATCH_SESSIONS_ENABLED',
                     'LOG_COMBAT_POUCH_LEDGER_ENABLED', 'LOG_CAMPAIGN_DURABLE_ENABLED']:
            env[name] = 'true'
        rendered = runtime.make_config(env)['runtime']['env']
        self.assertIn('LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED=true', rendered)
        self.assertIn('LOG_CAMPAIGN_WAVE_SHADOW_ENABLED=false', rendered)
        env['LOG_ECONOMY_ENABLED'] = 'invalid-secret-marker'
        with self.assertRaises(runtime.ConfigError) as failure:
            runtime.make_config(env)
        self.assertNotIn('invalid-secret-marker', str(failure.exception))

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = mock.patch.object(runtime, "ROOT", Path(temporary.name))
        root.start()
        self.addCleanup(root.stop)

    def env(self):
        names = ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB", "NAKAMA_SERVER_KEY",
                 "NAKAMA_CONSOLE_USERNAME", "NAKAMA_CONSOLE_PASSWORD", "NAKAMA_CONSOLE_SIGNING_KEY",
                 "NAKAMA_CONSOLE_MFA_KEY", "NAKAMA_SESSION_ENCRYPTION_KEY",
                 "NAKAMA_SESSION_REFRESH_ENCRYPTION_KEY", "NAKAMA_HTTP_KEY",
                 "MONETIZATION_VERIFIER_SECRET", "APP_ENVIRONMENT", "ANDROID_PACKAGE_NAME",
                 "CONFIG_ADMIN_USER_ID", "ADMOB_REWARDED_UNIT_ID_DEVELOP",
                 "ADMOB_REWARDED_UNIT_ID_PRODUCTION"]
        return {name: "synthetic-" + name for name in names}

    def test_publisher_credential_is_persistent_private_and_not_logged(self):
        env = self.env()
        doc = {"services": {"nakama": {"environment": env}, "monetization-verifier": {"environment": env}}}
        result = mock.Mock(returncode=0, stdout=json.dumps(doc))
        with mock.patch.object(runtime.subprocess, "run", return_value=result), contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(runtime.main(), 0)
            token_path = runtime.ROOT / "runtime.secret.yml.publish-token"
            token = token_path.read_text()
            self.assertEqual(len(token), 64)
            self.assertEqual(runtime.main(), 0)
            self.assertEqual(token_path.read_text(), token)
            config = json.loads((runtime.ROOT / "runtime.secret.yml").read_text())
            self.assertIn("CONFIG_PUBLISH_TOKEN=" + token, config["runtime"]["env"])
            self.assertNotIn(token, output.getvalue())
            if os.name != "nt":
                self.assertEqual(token_path.stat().st_mode & 0o777, 0o600)

    def test_live_drafts_require_develop_and_explicit_flag(self):
        for environment, flag, expected in [("develop", "true", "true"), ("develop", "false", "false"), ("develop", None, "false"), ("production", "true", "false"), ("unknown", "true", "false")]:
            env = self.env()
            env["APP_ENVIRONMENT"] = environment
            if flag is not None:
                env["CONFIG_DRAFT_LIVE_ENABLED"] = flag
            config = runtime.make_config(env)
            self.assertIn("CONFIG_DRAFT_LIVE_ENABLED=" + expected, config["runtime"]["env"])

    def test_mapping_and_distinct_keys(self):
        env = self.env()
        config = runtime.make_config(env)
        self.assertEqual(config["socket"]["server_key"], env["NAKAMA_SERVER_KEY"])
        self.assertEqual(config["runtime"]["http_key"], env["NAKAMA_HTTP_KEY"])
        self.assertEqual(config["console"]["mfa"]["storage_encryption_key"], env["NAKAMA_CONSOLE_MFA_KEY"])
        self.assertEqual(config["session"]["refresh_encryption_key"], env["NAKAMA_SESSION_REFRESH_ENCRYPTION_KEY"])
        self.assertIn("MONETIZATION_VERIFIER_SECRET=" + env["MONETIZATION_VERIFIER_SECRET"], config["runtime"]["env"])
        self.assertNotEqual(config["socket"]["server_key"], config["runtime"]["http_key"])

    def test_every_required_variable_rejects_missing_without_values(self):
        for name in self.env():
            env = self.env()
            del env[name]
            with self.assertRaises(runtime.ConfigError) as failure:
                runtime.make_config(env)
            for value in env.values():
                self.assertNotIn(value, str(failure.exception))

    def test_private_atomic_output(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "runtime.secret.yml"
            runtime.write_private(runtime.make_config(self.env()), target)
            self.assertEqual(json.loads(target.read_text())["socket"]["server_key"], self.env()["NAKAMA_SERVER_KEY"])
            runtime.write_private({"replacement": True}, target)
            self.assertEqual(json.loads(target.read_text()), {"replacement": True})
            self.assertEqual(len(list(Path(directory).iterdir())), 1)
            if os.name != "nt":
                self.assertEqual(target.stat().st_mode & 0o777, 0o600)

    def test_compose_failure_never_prints_output(self):
        result = mock.Mock(returncode=1, stdout="synthetic-secret", stderr="synthetic-secret")
        with mock.patch.object(runtime.subprocess, "run", return_value=result), contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(runtime.main(), 1)
        self.assertNotIn("synthetic-secret", errors.getvalue())

    def test_bridge_mismatch_fails_without_printing_values(self):
        env = self.env()
        doc = {"services": {"nakama": {"environment": env}, "monetization-verifier": {"environment": {}}}}
        result = mock.Mock(returncode=0, stdout=json.dumps(doc))
        with mock.patch.object(runtime.subprocess, "run", return_value=result), contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(runtime.main(), 1)
        for value in env.values():
            self.assertNotIn(value, errors.getvalue())

    def test_seed_uses_matching_key_in_environment_only(self):
        env = self.env()
        verifier = {name: env[name] for name in ["NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET"]}
        doc = {"services": {"nakama": {"environment": env, "ports": [{"target": 7350, "published": "17350"}]},
                            "monetization-verifier": {"environment": verifier}}}
        result = mock.Mock(returncode=0, stdout=json.dumps(doc))
        with mock.patch.object(runtime.subprocess, "run", side_effect=[result, mock.Mock(returncode=0)]) as calls, mock.patch.object(runtime, "write_private"), mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(runtime.main(seed=True), 0)
        seed = calls.call_args_list[1]
        self.assertEqual(seed.kwargs["env"]["NAKAMA_HTTP_KEY"], env["NAKAMA_HTTP_KEY"])
        self.assertEqual(seed.kwargs["env"]["NAKAMA_URL"], "http://127.0.0.1:17350")
        self.assertNotIn(env["NAKAMA_HTTP_KEY"], " ".join(seed.args[0]))

    def test_local_seed_ignores_host_endpoint_overrides(self):
        env = self.env()
        verifier = {name: env[name] for name in ["NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET"]}
        doc = {"services": {"nakama": {"environment": env, "ports": [{"target": 7350, "published": "17350"}]},
                            "monetization-verifier": {"environment": verifier}}}
        result = mock.Mock(returncode=0, stdout=json.dumps(doc))
        host = {"NAKAMA_URL": "https://remote.example", "NAKAMA_SEED_URL": "https://remote.example/v2/rpc/seed"}
        with mock.patch.object(runtime.subprocess, "run", side_effect=[result, mock.Mock(returncode=0)]) as calls, mock.patch.object(runtime, "write_private"), mock.patch.dict(os.environ, host, clear=True):
            self.assertEqual(runtime.main(seed=True, compose_file="docker-compose.local.yml",
                                          env_file=".env.local", output="runtime.local.secret.yml"), 0)
        seed_env = calls.call_args_list[1].kwargs["env"]
        self.assertEqual(seed_env["NAKAMA_URL"], "http://127.0.0.1:17350")
        self.assertNotIn("NAKAMA_SEED_URL", seed_env)
        self.assertEqual(len(seed_env["NAKAMA_CONFIG_PUBLISH_TOKEN"]), 64)

    def test_seed_forwards_exact_args_token_only_in_environment_and_exit_code(self):
        env = self.env()
        verifier = {name: env[name] for name in ["NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET"]}
        doc = {"services": {"nakama": {"environment": env, "ports": [{"target": 7350, "published": "17350"}]}, "monetization-verifier": {"environment": verifier}}}
        resolved = mock.Mock(returncode=0, stdout=json.dumps(doc))
        args = ["--publish", "--settings", "reviewed settings/my production.json", "--app-version", "1.2.3"]
        secret = "synthetic-admin-token-not-for-logs"
        with mock.patch.object(runtime.subprocess, "run", side_effect=[resolved, mock.Mock(returncode=37)]) as calls, mock.patch.object(runtime, "write_private"), mock.patch.dict(os.environ, {"NAKAMA_CONFIG_ADMIN_TOKEN": secret}, clear=True), contextlib.redirect_stdout(io.StringIO()) as output, contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(runtime.main(seed=True, seed_args=args), 37)
        invocation = calls.call_args_list[1]
        self.assertEqual(invocation.args[0][2:], args)
        self.assertEqual(invocation.kwargs["env"]["NAKAMA_CONFIG_ADMIN_TOKEN"], secret)
        self.assertNotIn(secret, " ".join(invocation.args[0]))
        self.assertNotIn(secret, output.getvalue() + errors.getvalue())
        self.assertFalse(invocation.kwargs.get("shell", False))
