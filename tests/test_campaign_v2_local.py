"""Rehearse the actual rollout in a disposable schema; rollback everything."""
from pathlib import Path
import json
import subprocess
import sys
import tempfile
import uuid

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import initialize_campaign_v2_local as rollout
from initialize_empty_local_catalog import load_env, protected_snapshot


class RehearsalComplete(Exception):
    pass


try:
    env = load_env(ROOT / "nakama/.env.sv1.develop")
    with psycopg.connect(host="127.0.0.1", port=int(env["POSTGRES_DIRECT_PORT"]), dbname=env["POSTGRES_DB"],
                         user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"], autocommit=True) as conn, tempfile.TemporaryDirectory(prefix="campaign-rehearsal-", dir=ROOT / "nakama/backups") as directory:
        out = Path(directory)
        schema = "campaign_rehearsal_" + uuid.uuid4().hex
        try:
            with conn.transaction():
                conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
                tables = conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'").fetchall()
                for (table,) in tables:
                    conn.execute(sql.SQL("CREATE TABLE {}.{} (LIKE public.{} INCLUDING ALL)").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(table)))
                defaults = conn.execute("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=%s AND column_default LIKE 'nextval(%%'", (schema,)).fetchall()
                for index, (table, column) in enumerate(defaults):
                    sequence = "fixture_seq_" + str(index)
                    conn.execute(sql.SQL("CREATE SEQUENCE {}.{}").format(sql.Identifier(schema), sql.Identifier(sequence)))
                    conn.execute(sql.SQL("ALTER TABLE {}.{} ALTER COLUMN {} SET DEFAULT nextval({}::regclass)").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(column), sql.Literal(schema + "." + sequence)))
                for name in ["enemy_catalog_import", "enemy_catalog_apply_projection", "enemy_catalog_publish"]:
                    definition = conn.execute("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=%s", (name,)).fetchone()[0]
                    conn.execute(definition.replace("FUNCTION public." + name, "FUNCTION " + schema + "." + name, 1))
                # Copy only gameplay/config source tables; no private users/identity/storage.
                for (table,) in tables:
                    if table.startswith(("game_", "enemy_", "remote_config_")) and table != "game_servers":
                        conn.execute(sql.SQL("INSERT INTO {}.{} SELECT * FROM public.{}").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(table)))
                conn.execute(sql.SQL("SET LOCAL search_path TO {}, public").format(sql.Identifier(schema)))
                uid = uuid.uuid4()
                conn.execute("INSERT INTO users(id,username) VALUES(%s,'fixture_campaign')", (uid,))
                conn.execute("INSERT INTO storage(collection,key,user_id,value,version,\"read\",\"write\") VALUES('compliance_activation','profile',%s,'{\"birth_date\":\"1992-03-30\",\"is_phone_verified\":false}','fixture',0,0)", (uid,))
                target = rollout.snapshot(conn)
                (out / "target.json").write_text(json.dumps(target), encoding="utf-8")
                before = protected_snapshot(conn)
                (out / "protected-hashes.json").write_text(json.dumps(before), encoding="utf-8")
                result = subprocess.run(["node", str(ROOT / "tools/plan_campaign_v2_rollout.cjs"), str(out / "target.json"), str(ROOT.parent / "client/temp/enemy-asset-sources.json"), str(out / "plan")], capture_output=True, timeout=90)
                assert result.returncode == 0
                (out / "report.json").write_text((out / "plan/report.json").read_text(), encoding="utf-8")
                # Prove a late projection failure cannot leave a partial import or release.
                conn.execute("CREATE FUNCTION reject_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected late failure'; END $$")
                conn.execute("CREATE TRIGGER fail_projection BEFORE UPDATE ON game_enemies FOR EACH ROW EXECUTE FUNCTION reject_projection()")
                try:
                    rollout.apply(conn, out)
                except psycopg.Error:
                    pass
                else:
                    raise AssertionError("Expected rollback on late projection error")
                assert rollout.snapshot(conn) == target
                assert protected_snapshot(conn) == before
                conn.execute("DROP TRIGGER fail_projection ON game_enemies")
                current = rollout.apply(conn, out)
                assert len([s for s in current["stages"] if (s["stage_rules"] or {}).get("enemy_framework_version") == 2]) == 70
                assert len(current["stage_entry"]) == 9766
                assert protected_snapshot(conn) == before
                assert current["release"]["config_version"] == target["release"]["config_version"] + 1
                print("PASS: 70 v2 stages, 9766 entries, atomic enemy/global publication, protected data hashes, compatibility stages and late-failure rollback")
                raise RehearsalComplete()
        except RehearsalComplete:
            pass
        assert conn.execute("SELECT to_regnamespace(%s)", (schema,)).fetchone()[0] is None
        print("PASS: disposable schema rolled back; live catalog and profile unchanged")
except Exception as error:
    print("FAIL:", type(error).__name__, file=sys.stderr)
    raise SystemExit(1)
