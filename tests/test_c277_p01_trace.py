"""Validate the measured windows and their association to each RPC."""
import json
import unittest
from pathlib import Path

REPORTS = Path(__file__).resolve().parents[1] / "docs/reports"


def read(name):
    return json.loads((REPORTS / f"C277_P01_{name}.json").read_text(encoding="utf8"))


class TraceEvidence(unittest.TestCase):
    def check_trace(self, suffix):
        groups = {}
        build = read("BUILD")
        self.assertEqual(build["clean_build"], build["runtime"])
        for source in ("DAY_TRACE", "ASSETS_WAL"):
            report = read(source + suffix)
            self.assertEqual(report["A"]["catalog"], report["B"]["catalog"])
            for label in "AB":
                self.assertEqual(report[label]["runtime"], build["runtime"])
                self.assertEqual(len(report[label]["result"]), 3)
                for trial in report[label]["result"]:
                    if source == "DAY_TRACE":
                        windows = trial["windows"]
                        names = [w["name"] for w in windows]
                        self.assertEqual(
                            names,
                            [
                                "start_stage",
                                "get_stage_plan",
                                "prepare_combat_items",
                                "settle_combat_items",
                                "award_stage_progression",
                                "award_stage_progression",
                                "start_sweep",
                                "start_sweep",
                                "finish_sweep",
                                "finish_sweep",
                            ],
                        )
                        for i, w in enumerate(windows):
                            phase = "retry" if names[i] in names[:i] else "first"
                            groups.setdefault(f"{label}/{names[i]}/{phase}", []).append(w)
                    else:
                        measures = [m for m in trial["measures"] if m["windows"]]
                        self.assertEqual(
                            [m["rpc"] for m in measures],
                            ["mail_claim", "mail_claim_all", "use_consumable", "upgrade_element"],
                        )
                        for m in measures:
                            self.assertEqual(len(m["windows"]), 2 * m["pages"])
                            for i, w in enumerate(m["windows"]):
                                phase = "first" if i < m["pages"] else "retry"
                                groups.setdefault(f"{label}/{m['rpc']}/{phase}", []).append(w)
        summary = read("TRACE_SUMMARY" + suffix)
        self.assertEqual(set(groups), set(summary))
        for name, records in groups.items():
            self.assertGreaterEqual(len(records), 3)
            self.assertEqual(summary[name]["n"], len(records))
            matches = 0
            for rec in records:
                self.assertGreater(rec["ms"], 0)
                for k in ("pg_us", "nakama_us", "wal_bytes", "records", "lsn_bytes", "checkpoints"):
                    self.assertEqual(rec["net"][k], rec["gross"][k] - rec["idle"][k])
                for mode in ("gross", "idle"):
                    self.assertGreaterEqual(rec[mode]["lsn_bytes"], rec[mode]["records"])
                    self.assertEqual(rec[mode]["checkpoints"], 0)
                matches += all(rec[m]["records"] == rec[m]["wal_bytes"] for m in ("gross", "idle"))
            self.assertEqual(matches, summary[name]["stat_wal_agrees"])

    def test_original(self):
        self.check_trace("")

    def test_flush(self):
        self.check_trace("_FLUSH")


if __name__ == "__main__":
    unittest.main()
