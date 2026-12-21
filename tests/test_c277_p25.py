from pathlib import Path
import json
import statistics
import unittest

R = Path(__file__).resolve().parents[1] / "docs/reports"


def evidence(name):
    return json.loads((R / ("C277_" + name + ".json")).read_text())


class DirectLookup(unittest.TestCase):
    def test_sizes(self):
        for name, labels, repeats in [("NATIVE_8", "A", 1), ("KEYED_16", "AB", 3)]:
            d = evidence(name)
            for label in labels:
                rows = d[label]["result"]
                self.assertEqual([r["trial"] for r in rows], list(range(repeats)))
                for r in rows:
                    self.assertEqual(len(r["tables"]), 4)
                    delta = 0
                    for t in r["tables"].values():
                        self.assertEqual(t["count"], t["verified"])
                        self.assertEqual(t["count"], t["refs"][0])
                        self.assertGreaterEqual(t["blocks"][0] * r["width"], t["count"])
                        self.assertEqual(t["original"] - t["refs"][1] - t["blocks"][1], t["delta"])
                        delta += max(0, t["delta"])
                    self.assertEqual(r["before"] - delta, r["after"])
                    self.assertEqual(sum(t["count"] for t in r["tables"].values()), 212)

    def test_integrity_and_cpu(self):
        for name, labels in [("NATIVE_8", "A"), ("KEYED_16", "AB")]:
            d = evidence(name)
            for label in labels:
                for t in d[label]["result"][-1]["tables"].values():
                    self.assertEqual(t["reads"]["verified"], t["count"])
                    self.assertEqual(t["reads"]["faults"], 4)
                    trials = t["reads"]["trials"]
                    self.assertEqual(len(trials), 3)
                    for pair in trials:
                        for k in ("inline", "batch"):
                            x = pair[k]
                            self.assertEqual(x["n"], 240)
                            self.assertEqual(x["net_cpu_us"], x["cpu_us"] - x["idle_cpu_us"])
                            self.assertGreaterEqual(x["p99"], x["p95"])

    def test_real_receipts(self):
        report = evidence("KEYED_RPC")
        for label in "AB":
            r = report[label]["result"]
            grouped = r["grouped"]
            self.assertEqual(r["nodes"], 2)
            self.assertEqual(grouped["rows"], 5)
            self.assertEqual(grouped["rollback_exact"], 5)
            self.assertEqual(grouped["rpc_retries"], 8)
            self.assertEqual(grouped["conflicts"], 4)
            self.assertTrue(grouped["corruption_blocked"] and grouped["fk_blocked"])
            self.assertEqual(r["historical_reads"], 8)
            self.assertEqual(len(r["attempts"]), 3)
            for attempt in r["attempts"]:
                self.assertEqual(attempt["delta"], [1, 1, 0, 1, 2, -1, 75000])
            self.assertEqual(r["retention"]["exported"], 10)
            self.assertTrue(r["retention"]["held"])
            self.assertEqual(r["retention"]["deleted"], 5)
            self.assertEqual(r["retention"]["expired"], 6)
            self.assertEqual(r["retention"]["conflicts"], 6)

    def test_chosen_tables(self):
        d = evidence("KEYED_16")
        for label in "AB":
            for r in d[label]["result"]:
                saved = sum(
                    max(t["delta"], 0) for name, t in r["tables"].items() if name != "resource_operation"
                )
                self.assertGreaterEqual(saved / r["before"], 0.20)
                self.assertLessEqual(saved / r["before"], 0.35)
            for name, t in d[label]["result"][-1]["tables"].items():
                medians = [
                    statistics.median(pair[mode]["net_cpu_us"] for pair in t["reads"]["trials"])
                    for mode in ("inline", "batch")
                ]
                self.assertEqual(medians[1] > 1.2 * medians[0], name == "resource_operation")

    def test_restore(self):
        r = evidence("KEYED_RESTORE")["A"]["result"]
        self.assertGreater(r["archive_bytes"], 0)
        self.assertEqual(len(bytes.fromhex(r["archive_sha256"])), 32)
        delta = 0
        for name, n in [
            ("match_session", 60),
            ("profile_command_receipt", 258),
            ("settlement_event_attribution", 60),
        ]:
            t = r["tables"][name]
            self.assertEqual((t["control"][0], t["refs"][0], t["restored"]), (n, n, n))
            self.assertGreater(t["wal"], 0)
            delta += t["control"][1] - t["refs"][1] - t["payload"][1]
        self.assertEqual(r["before"] - r["after"], delta)

    def test_replayed_after_restore(self):
        r = evidence("KEYED_REPLAY")["A"]["result"]
        self.assertEqual(r["historical_baseline"], 60)
        self.assertTrue(set(r["late_vs_first"]) <= {"feature_unlocks"})
        self.assertEqual(r["replay_rpc"], 120)
        self.assertEqual(set(r["tables"]), {"match_session", "settlement_event_attribution"})
        savings = 0
        for v in r["tables"].values():
            self.assertEqual((v["control"][0], v["refs"][0], v["restored"]), (60, 60, 60))
            savings += v["control"][1] - v["refs"][1] - v["payload"][1]
        self.assertEqual(r["before"] - savings, r["after"])
        self.assertTrue(0.20 <= savings / r["before"] <= 0.35)

    def test_sensitivity(self):
        source = evidence("P22_CAPACITY")
        result = evidence("KEYED_CAPACITY")
        mixed = [r for r in source["rows"] if r["mode"] == "MIXED_IO"]
        self.assertEqual(len(result["rows"]), len(mixed))
        for old, new in zip(mixed, result["rows"]):
            for k in ("day", "peak", "down"):
                self.assertEqual(new[k], old[k])
            self.assertLess(new["ssd"], old["ssd"])
            self.assertAlmostEqual(old["ssd"] - new["ssd"], 1.25 * (old["s3"] - new["s3"]), delta=0.002)
            self.assertAlmostEqual(new["ssd"] + new["ssd_margin"], 120)
            self.assertAlmostEqual(new["s3"] + new["s3_margin"], 200)
