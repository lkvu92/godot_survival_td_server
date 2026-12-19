"""Real PostgreSQL rehearsal in a disposable schema, always rolled back.

Usage: python tests/test_empty_local_catalog.py
Uses the local develop env; never copies private account data into fixtures.
"""
import importlib.util
import json
from pathlib import Path
import re
import sys
import uuid
from unittest.mock import patch

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("repair", ROOT / "tools/initialize_empty_local_catalog.py")
repair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repair)
sys.path.insert(0, str(ROOT / "tools"))
import audit_bootstrap_local
from local_migration_credentials import migration_environment
env_path = ROOT / "nakama/.env.sv1.develop"
env = migration_environment(repair.load_env(env_path), env_path)
plan = repair.compile_plan()
schema = "catalog_rehearsal_" + uuid.uuid4().hex
uid = uuid.uuid4()


class RehearsalComplete(Exception):
    pass


try:
    with psycopg.connect(host="127.0.0.1", port=int(env["POSTGRES_DIRECT_PORT"]), dbname=env["POSTGRES_DB"],
                         user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"], autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
                tables = conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'").fetchall()
                for (table,) in tables:
                    conn.execute(sql.SQL("CREATE TABLE {}.{} (LIKE public.{} INCLUDING ALL)").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(table)))
                # LIKE copies sequence expressions; replace them so fixtures never advance live sequences.
                defaults = conn.execute("SELECT table_name,column_name,column_default FROM information_schema.columns WHERE table_schema=%s AND column_default LIKE 'nextval(%%'", (schema,)).fetchall()
                for index, (table, column, default) in enumerate(defaults):
                    sequence = "fixture_seq_" + str(index)
                    conn.execute(sql.SQL("CREATE SEQUENCE {}.{}").format(sql.Identifier(schema), sql.Identifier(sequence)))
                    conn.execute(sql.SQL("ALTER TABLE {}.{} ALTER COLUMN {} SET DEFAULT nextval({}::regclass)").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(column), sql.Literal(schema + "." + sequence)))
                # A fresh copy guarantees function plans cannot refer to live public tables.
                definition = conn.execute("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='spirit_root_save'").fetchone()[0]
                definition = definition.replace("FUNCTION public.spirit_root_save", "FUNCTION " + schema + ".spirit_root_save", 1)
                conn.execute(definition)
                conn.execute(sql.SQL("SET LOCAL search_path TO {}, public").format(sql.Identifier(schema)))
                conn.execute("INSERT INTO users(id,username) VALUES(%s,'fixture_account')", (uid,))
                conn.execute("INSERT INTO game_seed_initialization(id,state,actor) VALUES('initial_data','adopted_existing','fixture')")
                conn.execute("INSERT INTO storage(collection,key,user_id,value,version,\"read\",\"write\") VALUES('compliance_activation','profile',%s,'{\"birth_date\":\"1992-03-30\",\"is_phone_verified\":false}', 'fixture',0,0)", (uid,))
                conn.execute("INSERT INTO enemy_catalog_state(id,revision) VALUES(1,0)")
                before = repair.protected_snapshot(conn)
                # An injected late failure must undo every default/catalog write, not the profile.
                conn.execute("""CREATE FUNCTION reject_catalog() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$""")
                conn.execute("CREATE TRIGGER late_catalog_failure BEFORE INSERT ON game_content_configs FOR EACH ROW EXECUTE FUNCTION reject_catalog()")
                try:
                    repair.migrate(conn, plan, uid, "fixture_account")
                except psycopg.Error:
                    pass
                else:
                    raise AssertionError("Late failure should abort the migration")
                assert repair.protected_snapshot(conn) == before
                assert all(repair.count(conn, table) == 0 for table in plan["authority"])
                conn.execute("DROP TRIGGER late_catalog_failure ON game_content_configs")
                repair.migrate(conn, plan, uid, "fixture_account")
                assert repair.protected_snapshot(conn) == before
                expected_items = [row["id"] for row in json.loads((ROOT / "data/items.json").read_text(encoding="utf-8"))]
                assert {"domain_stone", "domain_enhance_charm"}.issubset(expected_items)
                assert sorted(row[0] for row in conn.execute("SELECT id FROM game_items")) == sorted(expected_items)
                assert conn.execute("SELECT id FROM game_items WHERE id IN ('ruins_sweep_ticket','aperture_stone') ORDER BY id").fetchall() == [
                    ("aperture_stone",), ("ruins_sweep_ticket",),
                ]
                assert repair.count(conn, "game_spirit_roots") == 5
                assert repair.count(conn, "game_spirit_root_levels") == 150
                assert repair.count(conn, "remote_config_settings") > 0
                try:
                    repair.validate_target(conn, plan, uid, "fixture_account")
                except repair.MigrationError:
                    pass
                else:
                    raise AssertionError("Initialized catalogs must refuse a replay")
                # Existing DB repair adds only the omitted initial setting, never reseeds catalogs.
                conn.execute("DELETE FROM remote_config_settings WHERE module='system' AND key='privacy_consent'")
                conn.execute("UPDATE remote_config_settings SET description='Admin-edited fixture' WHERE module='system' AND key='feature_unlocks'")
                old_settings = conn.execute("SELECT module,key,value,description FROM remote_config_settings ORDER BY module,key").fetchall()
                with patch.object(audit_bootstrap_local.seed_all, "read_json", return_value={"schema_version": -1}):
                    try:
                        audit_bootstrap_local.repair_settings(conn)
                    except audit_bootstrap_local.MigrationError:
                        pass
                    else:
                        raise AssertionError("Invalid missing setting must roll back")
                assert conn.execute("SELECT module,key,value,description FROM remote_config_settings ORDER BY module,key").fetchall() == old_settings
                assert audit_bootstrap_local.repair_settings(conn) == ["privacy_consent"]
                assert conn.execute("SELECT description FROM remote_config_settings WHERE module='system' AND key='feature_unlocks'").fetchone()[0] == "Admin-edited fixture"
                assert audit_bootstrap_local.repair_settings(conn) == []
                assert repair.protected_snapshot(conn) == before
                print("PASS: missing-only privacy repair, existing admin edits preserved, invalid policy rollback and replay no-op")
                print("PASS: full PostgreSQL migration, complete item catalog, 5 roots/150 levels, exact protected hashes, late rollback and replay rejection")
                raise RehearsalComplete()
        except RehearsalComplete:
            pass
        assert conn.execute("SELECT to_regnamespace(%s)", (schema,)).fetchone()[0] is None
        print("PASS: disposable schema rolled back; no live catalog/profile/marker changed")
except Exception as error:
    print("FAIL:", type(error).__name__, str(error) if isinstance(error, repair.MigrationError) else "", file=sys.stderr)
    raise SystemExit(1)
