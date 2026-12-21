from pathlib import Path
import json, unittest


def load(name):
    return json.loads(
        (Path(__file__).resolve().parents[1] / "docs/reports" / f"C277_{name}.json").read_text()
    )["A"]["result"]


class PlanSharing(unittest.TestCase):
    def test_inlines(self):
        for variants in load("INLINE").values():
            self.assertEqual(set(variants), {"default", "pglz", "lz4"})
            self.assertEqual(len({v["size"][0] for v in variants.values()}), 1)

    def test_event_plan(self):
        d = load("EVENT_PLAN")
        self.assertEqual(len(d["settlement_ms"]), 20)
        self.assertEqual(d["concurrent"], 8)
        self.assertEqual(d["roundtrip"], 14600)
        for group, n in [("first", 20), ("synthetic", 14600)]:
            s = d[group]
            self.assertEqual(s["expected"][0], n)
            self.assertEqual(s["event_detail"][0], n)
            self.assertEqual(s["event_plan"][0], 1)
            self.assertLess(s["event_plan"][1] + s["event_detail"][1], s["expected"][1])
        s = d["first"]
        delta = s["expected"][1] - s["event_plan"][1] - s["event_detail"][1]
        self.assertLess(delta / (d["day_bytes"] + delta), 0.20)
