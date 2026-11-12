"""Callback readiness adds verifier health without gating game traffic on it."""
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "nakama"))
import node_readiness


class CallbackReadinessTests(unittest.TestCase):
    def test_verifier_probe_is_separate_from_game_readiness(self):
        database = MagicMock()
        response = MagicMock()
        response.__enter__.return_value.status = 200
        environment = {key: "fixture" for key in ["PGHOST", "PGUSER", "PGPASSWORD", "PGDATABASE"]}
        environment["PGPORT"] = "6432"
        with patch.dict("os.environ", environment), patch.dict(sys.modules, {"psycopg": SimpleNamespace(connect=database)}), patch.object(node_readiness.urllib.request, "urlopen", return_value=response) as probe:
            self.assertTrue(node_readiness.ready())
            self.assertEqual(probe.call_count, 2)
            probe.reset_mock()
            self.assertTrue(node_readiness.ready(verifier=True))
            self.assertEqual(probe.call_count, 3)
            self.assertEqual(probe.call_args.args[0], "http://monetization-verifier:8080/health")
            probe.side_effect = [response, response, TimeoutError()]
            with self.assertRaises(TimeoutError):
                node_readiness.ready(verifier=True)


if __name__ == "__main__":
    unittest.main()
