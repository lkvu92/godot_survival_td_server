"""S3 backpressure must not suppress gameplay evidence or PITR."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import c277_p37_live as live


class DeferredWorker(unittest.TestCase):
    def test_multiple_partial_days(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Mock()
            db.execute.return_value.fetchone.side_effect = [(15,), (18,), (51, 0)]
            job = dict(status="DEFER_CPU")
            tier = dict(accepted=5750, maintenance=[job] * 4)
            archive = Mock(side_effect=[dict(count=1), dict(count=3)])
            with patch.multiple(
                live,
                init=Mock(),
                probe=Mock(return_value=dict(result=[tier])),
                archive=archive,
                recover=Mock(return_value=dict(verified=True)),
                verify=Mock(return_value=dict(verified=True, files=18)),
            ):
                result = live.execute(
                    db,
                    "db",
                    None,
                    None,
                    "s3",
                    tiers=(200, 500, 1000),
                    pending_path=Path(tmp) / "pending.json",
                )
            self.assertEqual(archive.call_count, 2)
            self.assertEqual(result["s3_deferred"], 4)
            self.assertTrue(result["s3"]["verified"] and result["pitr"]["verified"])

    def test_deferred(self):
        for status in ("DEFER_CPU", "PASS", "FAILED"):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as tmp:
                pending = Path(tmp) / "run.pending.json"
                db = Mock()
                db.execute.return_value.fetchone.return_value = (12, 0)
                tier = dict(accepted=600, maintenance=[dict(status="DEFER_CPU")])

                def restore(*args):
                    saved = json.loads(pending.read_text(encoding="utf8"))
                    self.assertEqual(saved["result"][0]["accepted"], 600)
                    self.assertEqual(saved["s3_deferred"], 1)
                    self.assertEqual(saved["s3"]["verified"], status == "PASS")
                    return dict(verified=True)

                catchup = Mock(return_value=dict(status=status))
                if status == "FAILED":
                    catchup.side_effect = RuntimeError("offline")
                with patch.multiple(
                    live,
                    init=Mock(),
                    probe=Mock(return_value=dict(result=[tier])),
                    archive=catchup,
                    recover=restore,
                    verify=Mock(return_value=dict(verified=True)),
                ):
                    report = live.execute(
                        db, "db", None, None, "s3", pending_path=pending
                    )
                self.assertTrue(report["pitr"]["verified"])
                self.assertEqual(report["archiver"], [12, 0])
                catchup.assert_called_once()


if __name__ == "__main__":
    unittest.main()
