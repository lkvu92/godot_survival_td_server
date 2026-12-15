import contextlib
import importlib.util
import io
import json
import os
import re
from http.client import RemoteDisconnected
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("seed_cli", Path(__file__).resolve().parents[1] / "nakama/seed_all.py")
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)


class SeedCliTests(unittest.TestCase):
    def setUp(self):
        # These tests focus on planning/readback/publication after the safety handshake.
        pending = patch.object(cli, "initialization_status", return_value="pending")
        pending.start()
        self.addCleanup(pending.stop)

    def test_client_budget_exceeds_server_write_deadline(self):
        config = (Path(__file__).resolve().parents[1] / "nakama/data/local.yml").read_text(encoding="utf-8")
        deadline = int(re.search(r"write_timeout_ms:\s*(\d+)", config).group(1)) / 1000
        self.assertGreaterEqual(deadline, 120)
        self.assertGreaterEqual(cli.DEFAULT_TIMEOUT, deadline + 30)

    def test_disconnect_reports_uncertain_commit_without_exposing_secrets(self):
        with patch.object(cli.urllib.request, "urlopen", side_effect=RemoteDisconnected("private-key-in-exception")) as http:
            with self.assertRaises(cli.SeedError) as failure:
                cli.invoke_rpc("seed_game_data", {"table": "bundle", "requests": []})
        self.assertIn("commit status unknown", str(failure.exception))
        self.assertIn("socket.write_timeout_ms", str(failure.exception))
        self.assertNotIn("private-key-in-exception", str(failure.exception))
        self.assertEqual(http.call_count, 1)

    def run_main(self, args):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return cli.main(args)

    def test_operator_publish_without_login_and_then_checks_active(self):
        def respond(name, body, bearer=None):
            self.assertIsNone(bearer)
            self.assertEqual(name, "operator_config_release")
            self.assertEqual(body["publish_token"], "a" * 64)
            return {"status": "ok", "config_version": 7}
        with patch.dict(os.environ, {"NAKAMA_CONFIG_PUBLISH_TOKEN": "a" * 64}, clear=True), patch.object(cli, "invoke_seed"), patch.object(cli, "invoke_rpc", side_effect=respond) as rpc, patch.object(cli, "admin_login") as login:
            self.assertEqual(self.run_main(["--publish"]), 0)
            self.assertEqual(rpc.call_count, 2)
            self.assertTrue(rpc.call_args.args[1]["check_active"])
            login.assert_not_called()

    def test_active_check_never_seeds(self):
        with patch.dict(os.environ, {"NAKAMA_CONFIG_PUBLISH_TOKEN": "a" * 64}, clear=True), patch.object(cli, "invoke_rpc", return_value={"status": "ok", "config_version": 7}), patch.object(cli, "invoke_seed") as seed:
            self.assertEqual(self.run_main(["--check-active"]), 0)
            seed.assert_not_called()

    def test_server_error_is_actionable_and_redacts_credential(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps({"payload": json.dumps({"status": "error", "code": 422, "message": "Missing system.tower_sweep secret-token"})}).encode()
        with patch.dict(os.environ, {"NAKAMA_CONFIG_PUBLISH_TOKEN": "secret-token"}), patch.object(cli.urllib.request, "urlopen", return_value=Response()):
            with self.assertRaises(cli.SeedError) as failure:
                cli.invoke_rpc("operator_config_release", {})
            self.assertIn("422: Missing system.tower_sweep", str(failure.exception))
            self.assertNotIn("secret-token", str(failure.exception))

    def test_failure_stops_run(self):
        with patch.object(cli, "invoke_rpc", side_effect=cli.SeedError("failure")) as call:
            self.assertEqual(self.run_main([]), 1)
            self.assertEqual(call.call_count, 1)

    def test_late_bad_file_sends_no_rpc(self):
        original = cli.read_json
        def read(filename):
            if filename == "vip_config.json":
                raise cli.SeedError("invalid late source")
            return original(filename)
        with patch.object(cli, "read_json", side_effect=read), patch.object(cli, "invoke_rpc") as rpc:
            self.assertEqual(self.run_main([]), 1)
            rpc.assert_not_called()

    def test_full_run_uses_one_atomic_bundle(self):
        def respond(name, body):
            self.assertEqual(name, "seed_game_data")
            self.assertEqual(body["table"], "bundle")
            return {"success": True, "atomic": True, "table": "bundle", "skipped": False, "seed_state": "initialized", "results": [
                {"success": True, "table": r["table"], "inserted": len(r["rows"]) if "rows" in r else 1}
                for r in body["requests"]]}
        with patch.object(cli, "invoke_rpc", side_effect=respond) as rpc:
            self.assertEqual(self.run_main([]), 0)
            self.assertEqual(rpc.call_count, 1)

    def test_old_runtime_is_not_retried_as_partial_seed(self):
        with patch.object(cli, "invoke_rpc", return_value={"error": "Unknown table"}) as rpc:
            self.assertEqual(self.run_main([]), 1)
            self.assertEqual(rpc.call_count, 1)

    def test_response_counts_required(self):
        for response in ({}, {"success": True, "table": "heroes", "inserted": 0}):
            with patch.object(cli, "invoke_rpc", return_value=response):
                with self.assertRaises(cli.SeedError):
                    cli.invoke_seed("heroes", {"rows": [{"id": "hero"}]})

    def test_explicit_enemy_catalog_preservation_is_not_a_count_mismatch(self):
        for extra in ({}, {"enemy_catalog_version": "7"}):
            response = {"success": True, "table": "enemies", "inserted": 0, "preserved_catalog": True, **extra}
            output = io.StringIO()
            with patch.object(cli, "invoke_rpc", return_value=response), contextlib.redirect_stdout(output):
                cli.invoke_seed("enemies", {"rows": [{"id": "legacy_enemy"}]})
            self.assertIn("preserved; 0 seed rows written", output.getvalue())
            self.assertNotIn("1 rows verified", output.getvalue())

    def test_preservation_does_not_bypass_other_table_or_malformed_readback_checks(self):
        request = {"table": "enemies", "rows": [{"id": "legacy"}]}
        valid = {"success": True, "table": "enemies", "inserted": 0, "preserved_catalog": True, "enemy_catalog_version": "7"}
        invalid = [
            {**valid, "inserted": 1}, {**valid, "inserted": False},
            {**valid, "preserved_catalog": "true"}, {**valid, "preserved_catalog": False},
            {**valid, "enemy_catalog_version": "0"}, {**valid, "enemy_catalog_version": 7},
            {**valid, "enemy_catalog_version": "invalid"}, {**valid, "success": False},
        ]
        for result in invalid:
            with self.subTest(result=result), self.assertRaises(cli.SeedError):
                cli.verify_seed_readback(request, result, atomic=True)
        for table in ("heroes", "items", "config"):
            with self.subTest(table=table), self.assertRaises(cli.SeedError):
                cli.verify_seed_readback({**request, "table": table}, {**valid, "table": table})

    def test_preserved_enemy_bundle_continues_to_explicit_publish(self):
        calls = []
        def respond(name, body, bearer=None):
            calls.append(name)
            if name == "seed_game_data":
                results = [{"success": True, "table": request["table"], "inserted": len(request["rows"]) if "rows" in request else 1}
                           for request in body["requests"]]
                for result in results:
                    if result["table"] == "enemies":
                        result.update(inserted=0, preserved_catalog=True, enemy_catalog_version="7")
                return {"success": True, "atomic": True, "table": "bundle", "skipped": False, "seed_state": "initialized", "results": results}
            return {"status": "ok", "config_version": 107}
        with patch.dict(os.environ, {"NAKAMA_CONFIG_PUBLISH_TOKEN": "synthetic-operator-token"}, clear=True), patch.object(cli, "invoke_rpc", side_effect=respond):
            self.assertEqual(self.run_main(["--publish"]), 0)
        self.assertEqual(calls, ["seed_game_data", "operator_config_release", "operator_config_release"])

    def test_unmarked_enemy_count_mismatch_stops_publish(self):
        def respond(name, body, bearer=None):
            results = [{"success": True, "table": request["table"], "inserted": 0 if request["table"] == "enemies" else len(request["rows"]) if "rows" in request else 1}
                       for request in body["requests"]]
            return {"success": True, "atomic": True, "table": "bundle", "skipped": False, "seed_state": "initialized", "results": results}
        with patch.dict(os.environ, {"NAKAMA_CONFIG_PUBLISH_TOKEN": "synthetic-operator-token"}, clear=True), patch.object(cli, "invoke_rpc", side_effect=respond) as rpc:
            self.assertEqual(self.run_main(["--publish"]), 1)
        self.assertEqual(rpc.call_count, 1)

    def test_missing_data_fails(self):
        with self.assertRaises(cli.SeedError):
            cli.seed_file("heroes", "does-not-exist.json")

    def test_full_run_payloads(self):
        calls = []
        def record(table, payload):
            calls.append((table, payload))
        with patch.object(cli, "invoke_seed", side_effect=record):
            self.assertEqual(self.run_main([]), 0)
        settings = next(payload["rows"] for table, payload in calls if table == "remote_settings")
        self.assertEqual({row["key"] for row in settings}, {"feature_unlocks", "realm_milestones", "campaign_wave_pressure", "privacy_consent"})
        for row in settings:
            self.assertEqual(row["module"], "system")
            self.assertEqual(json.loads(row["value"]), cli.read_json(row["key"] + ".json"))
        self.assertFalse(next(payload for table, payload in calls if table == "heroes")["replace_all"])
        self.assertFalse(next(payload for table, payload in calls if table == "store_catalog")["replace_all"])
        self.assertEqual(sum(len(payload["rows"]) for table, payload in calls if table == "stages"), len(cli.read_json("stages.json")))

    def test_partial_and_replacement_flags_never_send_rpc(self):
        for args in (["--settings-only"], ["--content-only"], ["--replace-all"]):
            with self.subTest(args=args), patch.object(cli, "invoke_seed") as seed, patch.object(cli, "invoke_rpc") as rpc:
                self.assertEqual(self.run_main(args), 1)
                seed.assert_not_called()
                rpc.assert_not_called()

    def test_url_configuration(self):
        with patch.dict(os.environ, {"NAKAMA_URL": "https://example.test", "NAKAMA_HTTP_KEY": "a&b"}, clear=True):
            self.assertEqual(cli.rpc_url("seed_game_data"), "https://example.test/v2/rpc/seed_game_data?http_key=a%26b")

    def test_admin_email_login_uses_noncreating_auth_and_hides_password(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return b'{"token":"session-test"}'
        with patch.dict(os.environ, {"NAKAMA_URL": "https://example.test", "NAKAMA_SERVER_KEY": "server-secret"}, clear=True), patch.object(cli.urllib.request, "urlopen", return_value=Response()) as http:
            self.assertEqual(cli.admin_login("admin@example.test", "private-password"), "session-test")
            request = http.call_args.args[0]
            self.assertEqual(request.full_url, "https://example.test/v2/account/authenticate/email?create=false")
            self.assertEqual(json.loads(request.data), {"email": "admin@example.test", "password": "private-password"})
            self.assertTrue(request.get_header("Authorization").startswith("Basic "))

    def test_admin_email_requires_interactive_terminal(self):
        with patch.dict(os.environ, {"NAKAMA_SERVER_KEY": "test"}, clear=True), patch.object(cli.sys.stdin, "isatty", return_value=False), patch.object(cli, "invoke_rpc") as rpc:
            self.assertEqual(self.run_main(["--publish", "--u", "admin@example.test"]), 1)
            rpc.assert_not_called()

    def test_admin_email_session_is_used_for_publish(self):
        def respond(name, body, bearer=None):
            if name == "seed_game_data":
                return {"success": True, "atomic": True, "table": "bundle", "skipped": False, "seed_state": "initialized", "results": [{"success": True, "table": request["table"], "inserted": len(request["rows"]) if "rows" in request else 1} for request in body["requests"]]}
            return {"status": "ok", "config_version": 3}
        with patch.dict(os.environ, {}, clear=True), patch.object(cli.sys.stdin, "isatty", return_value=True), patch.object(cli.getpass, "getpass", return_value="private-password") as prompt, patch.object(cli, "admin_login", return_value="session-test") as login, patch.object(cli, "invoke_rpc", side_effect=respond) as rpc:
            self.assertEqual(self.run_main(["--settings", str(Path(__file__).resolve().parents[1] / "nakama/remote_settings.production.example.json"), "--publish", "--u", "admin@example.test"]), 0)
            prompt.assert_called_once()
            login.assert_called_once_with("admin@example.test", "private-password")
            self.assertEqual(rpc.call_args.args[0], "publish_config_release")
            self.assertEqual(rpc.call_args.args[2], "session-test")

    def test_publish_without_settings_commits_bundle_before_authenticated_publish(self):
        calls = []
        secret = "synthetic-admin-no-log"
        def respond(name, body, bearer=None):
            calls.append((name, body, bearer))
            if name == "seed_game_data":
                self.assertIsNone(bearer)
                self.assertEqual(body["table"], "bundle")
                settings = next(request["rows"] for request in body["requests"] if request["table"] == "remote_settings")
                self.assertEqual({row["key"] for row in settings}, {"feature_unlocks", "realm_milestones", "campaign_wave_pressure", "privacy_consent"})
                return {"success": True, "atomic": True, "table": "bundle", "skipped": False, "seed_state": "initialized", "results": [
                    {"success": True, "table": request["table"], "inserted": len(request["rows"]) if "rows" in request else 1}
                    for request in body["requests"]]}
            self.assertEqual(name, "publish_config_release")
            self.assertEqual(bearer, secret)
            self.assertEqual(body, {"app_version": "1.2.3", "store_url": "https://store.example/app"})
            return {"status": "ok", "config_version": 88}
        with patch.dict(os.environ, {"NAKAMA_CONFIG_ADMIN_TOKEN": secret}, clear=True), patch.object(cli, "invoke_rpc", side_effect=respond), contextlib.redirect_stdout(io.StringIO()) as output, contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(cli.main(["--publish", "--app-version", "1.2.3", "--store-url", "https://store.example/app"]), 0)
        self.assertEqual([call[0] for call in calls], ["seed_game_data", "publish_config_release"])
        self.assertNotIn(secret, output.getvalue() + errors.getvalue())

    def test_publish_without_token_sends_no_rpc(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(cli, "invoke_rpc") as rpc:
            self.assertEqual(self.run_main(["--publish"]), 1)
            rpc.assert_not_called()

    def test_failed_bundle_prevents_publication(self):
        with patch.dict(os.environ, {"NAKAMA_CONFIG_ADMIN_TOKEN": "synthetic-token"}, clear=True), patch.object(cli, "invoke_rpc", return_value={"success": False}) as rpc:
            self.assertEqual(self.run_main(["--publish"]), 1)
        self.assertEqual(rpc.call_count, 1)
        self.assertEqual(rpc.call_args.args[0], "seed_game_data")

    def test_complete_remote_supplements_are_in_initial_bundle(self):
        with patch.object(cli, "invoke_seed") as seed:
            cli.seed_content_configs()
            self.assertEqual(seed.call_count, 1)
            table, payload = seed.call_args.args
            self.assertEqual(table, "content_configs")
            self.assertEqual({row["id"] for row in payload["rows"]}, {"trial_tower", "daily_checkin", "events", "stamina", "vip", "rewarded_ads", "enemy_skills", "boss_skills", "tribulation", "ruins", "thien_dao"})

    def test_concurrent_initializer_skip_is_success_without_fake_readback(self):
        skipped = {"success": True, "atomic": True, "table": "bundle", "skipped": True,
                   "seed_state": "initialized", "inserted": 0, "results": []}
        with patch.object(cli, "invoke_rpc", return_value=skipped):
            self.assertEqual(self.run_main([]), 0)
        for change in ({"seed_state": "pending"}, {"inserted": True}, {"inserted": 1}, {"results": [{}]}):
            with patch.object(cli, "invoke_rpc", return_value={**skipped, **change}):
                self.assertEqual(self.run_main([]), 1)

    def test_bearer_does_not_send_http_key(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps({"payload": json.dumps({"status": "ok"})}).encode()
        with patch.object(cli.urllib.request, "urlopen", return_value=Response()) as http:
            cli.invoke_rpc("publish_config_release", {}, "admin-token")
            request = http.call_args.args[0]
            self.assertNotIn("http_key", request.full_url)
            self.assertEqual(request.get_header("Authorization"), "Bearer admin-token")
            self.assertGreater(http.call_args.kwargs["timeout"], 0)


class SeedHandshakeTests(unittest.TestCase):
    def test_existing_db_skips_before_reading_any_seed_or_settings_file(self):
        for state in ("initialized", "adopted_existing"):
            response = {"success": True, "table": "status", "one_time": True, "seed_state": state}
            with patch.object(cli, "invoke_rpc", return_value=response) as rpc, patch.object(cli, "read_json", side_effect=AssertionError("must not read files")), contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(cli.main(["--settings", "missing-file.json"]), 0)
                self.assertIn("0 seed rows written", output.getvalue())
                rpc.assert_called_once_with("seed_game_data", {"table": "status"})

    def test_old_runtime_or_unrecognized_status_cannot_receive_seed(self):
        for response in ({"error": "Unknown table"}, {"success": True, "table": "status", "seed_state": "pending"},
                         {"success": True, "table": "status", "one_time": True, "seed_state": "invalid"}):
            with patch.object(cli, "invoke_rpc", return_value=response) as rpc, patch.object(cli, "read_json") as read, contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(cli.main([]), 1)
                read.assert_not_called()
                rpc.assert_called_once_with("seed_game_data", {"table": "status"})

    def test_full_handshake_then_bundle(self):
        calls = []
        def respond(name, body):
            calls.append(body["table"])
            if body["table"] == "status":
                return {"success": True, "table": "status", "one_time": True, "seed_state": "pending"}
            roots = next(r["rows"] for r in body["requests"] if r["table"] == "spirit_roots")
            self.assertEqual(len(roots), 5)
            return {"success": True, "table": "bundle", "atomic": True, "skipped": False, "seed_state": "initialized", "results": [
                {"success": True, "table": r["table"], "inserted": len(r["rows"]) if "rows" in r else 1} for r in body["requests"]]}
        with patch.object(cli, "invoke_rpc", side_effect=respond), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main([]), 0)
        self.assertEqual(calls, ["status", "bundle"])


if __name__ == "__main__":
    unittest.main()
