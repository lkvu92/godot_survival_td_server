"""Check threshold coverage and isolated per-source receipt evidence."""
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"


def load(name):
    return json.loads((ROOT / f"C277_P02_{name}.json").read_text(encoding="utf8"))


class Sources(unittest.TestCase):
    def test_boundaries(self):
        data = load("BOUNDARIES")
        for k in "AB":
            rows = data[k]
            self.assertEqual([r["raw"] for r in rows[:3]], [1023, 1024, 1024])
            self.assertEqual([r["packed"] for r in rows], [False, True, False, False, True, False])
            self.assertTrue(all(r["json_equal"] for r in rows))
            self.assertGreaterEqual(rows[2]["encoded"] + 100, rows[2]["raw"])

    def test_sources(self):
        for name in ("SOURCES", "SOURCES_WAL"):
            data = load(name)
            self.assertEqual(data["A"]["runtime"], data["B"]["runtime"])
            self.assertEqual(data["A"]["catalog"], data["B"]["catalog"])
            for k in "AB":
                result = data[k]["result"]
                if name == "SOURCES_WAL":
                    self.assertEqual(result["objects"], 2)
                    self.assertEqual(result["expired"], 4)
                    self.assertEqual(result["deleted"], 12)
                    self.assertTrue(result["held"])
                    self.assertGreater(result["exported"], 0)
                    rows = result["trials"]
                    for r in rows:
                        for phase in ("metrics", "replay"):
                            window = r[phase]
                            for field in ("wal_bytes", "records", "pg_us", "nakama_us"):
                                self.assertEqual(
                                    window["gross"][field] - window["idle"][field], window["net"][field]
                                )
                else:
                    rows = result
                self.assertEqual(
                    [(r["trial"], r["source"]) for r in rows],
                    [
                        (i, s)
                        for i in range(3)
                        for s in (
                            "talisman_action",
                            "checkin_claim",
                            "tribulation_start",
                            "tribulation_finish",
                        )
                    ],
                )
                for r in rows:
                    self.assertEqual(r["packed"], k == "B")
                    self.assertTrue(r["hash_match"])
                    self.assertEqual(r["conflict"], "OPERATION_CONFLICT")
                    self.assertEqual(len(r["retry_ms"]), 2)
                    self.assertGreater(r["row_bytes"], 0)


if __name__ == "__main__":
    unittest.main()
