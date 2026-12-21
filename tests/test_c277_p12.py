import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"


class ExportMember(unittest.TestCase):
    def test_backlog(self):
        d = json.loads((ROOT / "C277_P12_BACKLOG.json").read_text())
        for row in d["days"]:
            self.assertEqual(
                row["sql_candidate"],
                row["old_enough"]
                and row["retired"]
                and row["archived"]
                and not row["held"]
                and not row["quarantined"],
            )
        for name in (
            "members",
            "row_bytes",
            "logical_payload_bytes",
            "unverified",
            "missing_revision_source",
        ):
            self.assertEqual(sum(r[name] for r in d["days"]), d["totals"][name])
        self.assertEqual(
            sum(r["members"] for r in d["days"] if r["sql_candidate"]), d["totals"]["sql_candidate"]
        )

    def test_verified_archive(self):
        data = json.loads((ROOT / "C277_P12_MEMBER.json").read_text())
        for label in "AB":
            r = data[label]
            self.assertEqual(
                r["failures"],
                ["offline", "missing", "manifest", "checksum", "duplicate", "member", "hold"],
            )
            self.assertEqual(
                (r["rows"], r["selected"], r["remaining"], r["compacted"]), (500, 400, 0, 3)
            )
            for values in r["sizes"].values():
                self.assertEqual(values[1] + values[2], values[3])
            for name, gets in {"hot": 0, "full_archive": 1, "metadata": 2, "compacted": 3}.items():
                m = r["metrics"][name]
                self.assertEqual(m["gets"], gets)
                self.assertEqual(m["bytes"] > 0, gets > 0)
                self.assertEqual(len(m["ms"]), 10)
                self.assertEqual(m["p95_ms"], max(m["ms"]))


if __name__ == "__main__":
    unittest.main()
