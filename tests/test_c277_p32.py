from pathlib import Path
import json, subprocess, unittest
import psycopg
import test_logging_receipt_retention as fixture

ROOT = Path(__file__).resolve().parents[1]


def report(name):
    return json.loads((ROOT / "docs/reports" / ("C277_P32_" + name + ".json")).read_text())


class ProfileInsert(unittest.TestCase):
    def test_measurements(self):
        hashes = set()
        for mode in ("BEFORE", "AFTER"):
            data = report(mode)
            for label in "AB":
                row = data[label]
                self.assertEqual((row["rows"], row["delta"]), (600, -600))
                self.assertEqual(len(row["trials"]), 3)
                hashes.add(row["hashes"])
                for t in row["trials"]:
                    self.assertEqual(t["write"]["inserted"], 200)
                    self.assertEqual(t["write"]["updated"], 200 if mode == "BEFORE" else 0)
                    self.assertEqual((t["replay"]["inserted"], t["replay"]["updated"]), (0, 0))
        self.assertEqual(len(hashes), 1)
        self.assertEqual(len(bytes.fromhex(hashes.pop())), 32)

    def test_paired(self):
        d = report("PAIRED")
        hashes = {report("BEFORE")["A"]["hashes"]}
        for label in ("before_A", "after_A", "after_B", "before_B"):
            case = d[label]
            hashes.add(case["hashes"])
            self.assertEqual((case["rows"], case["delta"]), (600, -600))
            self.assertEqual(len(case["trials"]), 3)
            for trial in case["trials"]:
                self.assertEqual(trial["write"]["updated"], 200 if label.startswith("before") else 0)
                self.assertEqual(trial["write"]["inserted"], 200)
                self.assertEqual(trial["replay"]["inserted"] + trial["replay"]["updated"], 0)
                for phase in ("write", "replay"):
                    self.assertEqual(trial[phase]["n"], 200)
                    self.assertGreaterEqual(trial[phase]["p99"], trial[phase]["p95"])
        self.assertEqual(len(hashes), 1)

    def test_rpc(self):
        for label in "AB":
            r = report("RPC")[label]["result"]
            self.assertEqual(r["historical_reads"], 8)
            self.assertEqual(len(r["attempts"]), 3)
            for a in r["attempts"]:
                self.assertEqual(a["delta"], [1, 1, 0, 1, 2, -1, 75000])
                self.assertEqual(a["conflict"], "OPERATION_CONFLICT")
            ret = r["retention"]
            self.assertTrue(ret["held"])
            self.assertEqual(
                (ret["exported"], ret["deleted"], ret["expired"], ret["conflicts"]), (10, 5, 6, 6)
            )

    def test_atomicity_and_rollback(self):
        name, dsn = fixture.start_temp_pg()
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", name], check=True)
        with psycopg.connect(dsn, autocommit=True) as db:
            fixture.setup_minimal_public_storage(db)
            q = db.execute
            for migration in fixture.MIGRATIONS + ["368_profile_operation_insert_hash.sql"] * 2:
                q((ROOT / "migrations" / migration).read_text(encoding="utf8"))
            q(
                """set search_path=log_economy,public;
              select ensure_week(current_date);
              insert into public.storage(collection,key,user_id,value,version)
              values('player_profiles','main','11111111-1111-4111-8111-111111111111','{"resources":{"gold":100}}','v1');
              select import_profile_resources('11111111-1111-4111-8111-111111111111','legacy','main','v1');
              create temp table seen(had_hash boolean);
              create function pg_temp.observe_insert() returns trigger language plpgsql as $$
              begin insert into seen values(new.command_hash is not null);return new;end $$;
              create trigger p32_before before insert on resource_operation for each row execute function pg_temp.observe_insert()
            """
            )

            def spend(ref, remaining):
                return q(
                    """select commit_profile_operation('11111111-1111-4111-8111-111111111111','legacy','use_consumable',
                %s,'{"quantity":1}',(select version from storage),jsonb_build_object('resources',jsonb_build_object('gold',%s::int)),
                jsonb_build_object('gold',%s::int,'success',true),'[]')""",
                    (ref, remaining, remaining),
                ).fetchone()[0]

            first = spend("old", 90)
            q("set c277.insert_command_hash='on'")
            self.assertEqual(spend("old", 90), first)
            q(
                """create function pg_temp.fail_receipt() returns trigger language plpgsql as $$
             begin raise exception 'P32_INJECTED';end $$;
             create trigger p32_fault before insert on profile_command_receipt for each row execute function pg_temp.fail_receipt()"""
            )

            def state():
                return [
                    q(f"select to_jsonb(t) from {table} t order by 1").fetchall()
                    for table in (
                        "storage",
                        "resource_balance",
                        "resource_ledger",
                        "resource_operation",
                        "profile_command_receipt",
                    )
                ]

            before = state()
            with self.assertRaisesRegex(psycopg.errors.RaiseException, "P32_INJECTED"):
                spend("fast", 80)
            self.assertEqual(before, state())
            q("drop trigger p32_fault on profile_command_receipt")
            second = spend("fast", 80)
            q("set c277.insert_command_hash='off'")
            third = spend("after", 70)
            self.assertEqual(spend("fast", 80), second)
            self.assertEqual(third["gold"], 70)
            self.assertEqual(q("select had_hash from seen").fetchall(), [(False,), (True,), (False,)])
            self.assertEqual(
                q("select balance from resource_balance where asset_id='gold'").fetchone()[0], 70
            )
            self.assertEqual(
                q(
                    "select count(*) from resource_operation o join profile_command_receipt r using(operation_id) where o.command_hash=r.command_hash"
                ).fetchone()[0],
                3,
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
