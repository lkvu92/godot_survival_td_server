"""Exercise migration 371 with concurrent replay, command mismatch and rollback."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import unittest
import psycopg

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"tools"))
from c277_p22_age import cold


class StartCommand(unittest.TestCase):
    def test_replay(self):
        cid,dsn=cold.start_temp_pg()
        self.addCleanup(subprocess.run,["docker","rm","-f",cid],check=True)
        args=("11111111-1111-4111-8111-111111111111","s001:g1","launch-1",'{"stage":"a"}')
        def start():
            with psycopg.connect(dsn,autocommit=True) as conn:
                return conn.execute("""select log_economy.start_session_command(
                    %s,%s,%s,%s::jsonb,'campaign','{"level":4}','v1',3600)""",args).fetchone()[0]
        with psycopg.connect(dsn,autocommit=True) as db:
            db.execute("create schema log_economy")
            db.execute("""create function log_economy.hydrate_match_snapshot(jsonb) returns jsonb
                        language sql immutable as $$select $1 || '{"hydrated":true}'::jsonb$$""")
            db.execute((ROOT/"migrations/277_match_sessions.sql").read_text(encoding="utf8"))
            sql="select log_economy.session_start_result(%s,%s,%s,%s::jsonb)"
            for script in ["migrations/371_start_command_returning.sql","deployment/log-worker/p392-command-rollback.sql"]:
                db.execute((ROOT/script).read_text(encoding="utf8"))
                with ThreadPoolExecutor(8) as pool:
                    results=list(pool.map(lambda _:start(),range(12)))
                receipt=db.execute(sql,args).fetchone()[0]
                self.assertTrue(all(r==receipt for r in results))
                self.assertEqual(receipt["snapshot"],{"level":4,"hydrated":True})
                with self.assertRaisesRegex(psycopg.Error,"MATCH_REQUEST_CONFLICT"):
                    db.execute(sql,args[:3]+('{"stage":"b"}',))
                self.assertEqual(db.execute("select count(*) from log_economy.match_session").fetchone(),(1,))
                db.execute("truncate log_economy.match_session")


if __name__=="__main__":
    unittest.main()
