"""C277 immutable catalog hit, miss, races, corruption checks and rollback."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
from threading import Barrier
import unittest

import psycopg
from test_logging_receipt_retention import start_temp_pg

ROOT = Path(__file__).resolve().parents[1]
DOCS = {
    "roadmap": dict(version=1, arcs=[{"id": 1}], stages=[{"id": 2}], levels=[]),
    "snapshot_pack": dict(version=1, wave_pack={}, combat_rules={}, hero_static={}, reward_static={}),
}


class Catalog(unittest.TestCase):
    def test_registration(self):
        name, dsn = start_temp_pg()
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", name], check=True)
        with psycopg.connect(dsn, autocommit=True) as db:
            q = db.execute
            for f in ["277_economy.sql", "277_roadmap_catalog.sql", "277_snapshot_pack_catalog.sql"] + [
                "369_reuse_snapshot_catalog.sql"
            ] * 2:
                q((ROOT / "migrations" / f).read_text(encoding="utf8"))
            q(
                """create temp table attempted(kind text);
              create function pg_temp.observe_insert() returns trigger language plpgsql as $$
              begin insert into attempted values(tg_table_name);return new;end $$"""
            )
            for kind, doc in DOCS.items():
                table = "log_economy." + kind + "_catalog"
                query = f"select log_economy.register_{kind}_catalog(%s::jsonb)"
                param = (json.dumps(doc),)
                gate = Barrier(8)

                def write(_):
                    with psycopg.connect(dsn, autocommit=True) as worker:
                        worker.execute("set c277.reuse_snapshot_catalog='on'")
                        gate.wait(timeout=15)
                        return worker.execute(query, param).fetchone()[0]

                with ThreadPoolExecutor(max_workers=8) as pool:
                    digests = list(pool.map(write, range(8)))
                self.assertEqual(len(set(digests)), 1)
                self.assertEqual(q(f"select count(*) from {table}").fetchone()[0], 1)
                q(
                    f"create trigger p33_attempt before insert on {table} for each row execute function pg_temp.observe_insert()"
                )
                q("set c277.reuse_snapshot_catalog='on'")
                self.assertEqual(q(query, param).fetchone()[0], digests[0])
                self.assertEqual(q("select count(*) from attempted").fetchone()[0], 0)
                with self.assertRaises(psycopg.errors.CheckViolation):
                    q(query, ("{}",))
                with self.assertRaisesRegex(psycopg.errors.RaiseException, "INVALID_"):
                    q(query, (None,))
                with self.assertRaisesRegex(psycopg.errors.RaiseException, "IMMUTABLE_"):
                    q(f"delete from {table}")
                changed = dict(doc)
                if kind == "roadmap":
                    changed["levels"] = [{"id": "new"}]
                else:
                    changed["combat_rules"] = {"version": 2}
                self.assertNotEqual(q(query, (json.dumps(changed),)).fetchone()[0], digests[0])
                q("set c277.reuse_snapshot_catalog='off'")
                self.assertEqual(q(query, param).fetchone()[0], digests[0])
                self.assertEqual(q("select count(*) from attempted").fetchone()[0], 2)
                self.assertEqual(q(f"select count(*) from {table}").fetchone()[0], 2)
                q("truncate attempted")

    def test_gameplay_crossover(self):
        report = json.loads((ROOT / "docs/reports/C277_P33_RPC.json").read_text())
        d = report["A"]["result"]
        self.assertEqual(d["counts"], [66, 1, 1, 66])
        self.assertEqual([t["mode"] for t in d["trials"]], ["off", "on", "on", "off", "off", "on"])
        for t in d["trials"]:
            self.assertEqual(t["starts"], 10)
            self.assertEqual(t["total_cpu_us"], t["pg_cpu_us"] + t["nakama_cpu_us"])
            self.assertEqual(len(t["latency_ms"]), 10)
            self.assertTrue(all(len(row) == 3 and min(row) > 0 for row in t["latency_ms"]))
            self.assertGreater(t["wal"], 0)

    def test_paired_reports(self):
        before, after = [
            json.loads((ROOT / "docs/reports" / f"C277_P33_{mode}.json").read_text())
            for mode in ("BEFORE", "AFTER")
        ]
        for label in "AB":
            a, b = before[label], after[label]
            self.assertEqual(a["runtime"], b["runtime"])
            self.assertEqual(a["result"]["versions"], b["result"]["versions"])
            for case in (a, b):
                r = case["result"]
                self.assertEqual((r["exact_snapshots"], r["settlement_matches"]), (2, 2))
                for dep in ("PACK", "ROADMAP"):
                    self.assertEqual(r["missing"].count("MATCH_" + dep + "_UNAVAILABLE"), 2)
                for kind in DOCS:
                    t = case["measurements"][kind]["trials"]
                    self.assertEqual([x["n"] for x in t], [60, 20] * 3)
                    self.assertTrue(all(x["p95"] > 0 for x in t))
            for kind in DOCS:
                self.assertEqual(a["measurements"][kind]["bytes"], b["measurements"][kind]["bytes"])
                self.assertEqual(
                    a["result"]["sidecars"][kind + "_catalog"],
                    b["result"]["sidecars"][kind + "_catalog"],
                )


if __name__ == "__main__":
    unittest.main(verbosity=2)
