"""P3.8.4 evidence checks for the isolated two-node cold/warm profile."""
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PrewarmEvidence(unittest.TestCase):
    def test_vm_and_node_cache(self):
        data = json.loads((ROOT / "docs/reports/C277_P384_FINAL.json").read_text())
        old, new = data["before"], data["after"]
        self.assertEqual(old["catalog"], new["catalog"])
        self.assertNotEqual(old["bundle_sha256"], new["bundle_sha256"])
        self.assertEqual(old["result"]["sizes"], new["result"]["sizes"])
        for result in (old["result"], new["result"]):
            self.assertEqual(result["refs"], [48, 48, 48, 1, 1])
            self.assertEqual(len(result["rounds"]), 6)
            for batch in result["rounds"]:
                self.assertEqual(len(batch["times"]), 8)
                self.assertGreater(batch["peak_commits"], 1)
        self.assertEqual(new["result"]["init"], [True, True])
        for batch in new["result"]["rounds"][:3]:
            for t in batch["times"]:
                self.assertEqual(t["initSeen"], 0)
                self.assertEqual(t["sharedHit"], 1)
                self.assertGreater(t["commitSQL"], 0)

    def test_rollback_only_replaces_original_guard(self):
        original = (ROOT / "migrations/277_snapshot_pack_sessions.sql").read_text()
        rollback = (ROOT / "deployment/log-worker/p384-pack-rollback.sql").read_text()
        body = original.split("CREATE OR REPLACE FUNCTION log_economy.match_pack_storage_guard()", 1)[
            1
        ].split("END $$;", 1)[0]
        self.assertIn(body + "END $$;", rollback)
        self.assertNotIn("DROP TRIGGER", rollback)
