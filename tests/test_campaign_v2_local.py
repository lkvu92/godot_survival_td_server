"""Rehearse the actual rollout in a disposable schema; rollback everything."""
from pathlib import Path
import shutil
import gzip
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
from local_migration_credentials import migration_environment


class RehearsalComplete(Exception):
    pass


try:
    env_path = ROOT / "nakama/.env.sv1.develop"
    env = migration_environment(load_env(env_path), env_path)
    with psycopg.connect(host="127.0.0.1", port=int(env["POSTGRES_DIRECT_PORT"]), dbname=env["POSTGRES_DB"],
                         user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"], connect_timeout=5, autocommit=True) as conn, tempfile.TemporaryDirectory(prefix="campaign-rehearsal-", dir=ROOT / "nakama/backups") as directory:
        out = Path(directory)
        schema = "campaign_rehearsal_" + uuid.uuid4().hex
        fixture = json.loads(gzip.decompress((ROOT / 'tests/fixtures/campaign_preimport.json.gz').read_bytes()))
        initial = fixture['target']
        for arc_row in initial['arcs']:
            if arc_row.get('id') == 'arc_2':
                arc_row['id'] = 'arc_flame_frontier'
        for stage_row in initial['stages']:
            if stage_row.get('arc_id') == 'arc_2':
                stage_row['arc_id'] = 'arc_flame_frontier'
        assert initial['state']['revision'] == 0 and initial['state']['active_release'] is None
        live_before = rollout.snapshot(conn)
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
                    # pg_get_serial_sequence follows ownership, not the nextval default.
                    conn.execute(sql.SQL("ALTER SEQUENCE {}.{} OWNED BY {}.{}.{}").format(
                        sql.Identifier(schema), sql.Identifier(sequence), sql.Identifier(schema),
                        sql.Identifier(table), sql.Identifier(column)))
                for name in ["enemy_catalog_import", "enemy_catalog_apply_projection", "enemy_catalog_publish"]:
                    definition = conn.execute("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=%s", (name,)).fetchone()[0]
                    conn.execute(definition.replace("FUNCTION public." + name, "FUNCTION " + schema + "." + name, 1))
                # Copy only gameplay/config source tables; no private users/identity/storage.
                for (table,) in tables:
                    if table.startswith(("game_", "enemy_", "remote_config_")) and table != "game_servers":
                        conn.execute(sql.SQL("INSERT INTO {}.{} SELECT * FROM public.{}").format(sql.Identifier(schema), sql.Identifier(table), sql.Identifier(table)))
                conn.execute(sql.SQL("SET LOCAL search_path TO {}, public").format(sql.Identifier(schema)))
                assert conn.execute('SELECT current_schema()').fetchone()[0] == schema
                # A historical initial-import test must not depend on the current
                # local catalog still being unmanaged. All fixture writes stay
                # explicitly inside this disposable schema and outer rollback.
                for key, table in [('state','enemy_catalog_state'),('release','remote_config_releases'),
                                   ('stages','game_stages'),('waves','game_stage_waves'),
                                   ('enemies','game_enemies'),('arcs','game_arcs'),
                                   ('catalog','enemy_catalog'),('skill','enemy_skill_catalog'),
                                   ('visual_set','enemy_visual_sets'),('visual_asset','enemy_visual_assets'),
                                   ('stage_entry','enemy_stage_entries')]:
                    records = [initial[key]] if key in ('state','release') else initial[key]
                    conn.execute(sql.SQL('DELETE FROM {}.{}').format(sql.Identifier(schema),sql.Identifier(table)))
                    if records:
                        conn.execute(sql.SQL('INSERT INTO {}.{} SELECT * FROM jsonb_populate_recordset(NULL::{}.{},%s::jsonb)').format(
                            sql.Identifier(schema),sql.Identifier(table),sql.Identifier(schema),sql.Identifier(table)),
                            (json.dumps(records),))
                changed = conn.execute(sql.SQL("UPDATE {}.game_config SET value=%s::jsonb WHERE key='progression'").format(sql.Identifier(schema)),
                                       (json.dumps(initial['progression']),))
                assert changed.rowcount == 1
                # Copied audit/config IDs must not collide with the private
                # replacement sequences when the rollout appends new rows.
                for index, (table, column) in enumerate(defaults):
                    conn.execute(sql.SQL('SELECT setval(%s::regclass,greatest(COALESCE(max({}),1),1),max({}) IS NOT NULL) FROM {}.{}').format(
                        sql.Identifier(column),sql.Identifier(column),sql.Identifier(schema),sql.Identifier(table)),
                        (schema+'.fixture_seq_'+str(index),))
                (out / 'asset-sources.json').write_text(json.dumps(fixture['asset_sources']),encoding='utf-8')
                uid = uuid.uuid4()
                conn.execute("INSERT INTO users(id,username) VALUES(%s,'fixture_campaign')", (uid,))
                conn.execute("INSERT INTO storage(collection,key,user_id,value,version,\"read\",\"write\") VALUES('compliance_activation','profile',%s,'{\"birth_date\":\"1992-03-30\",\"is_phone_verified\":false}','fixture',0,0)", (uid,))
                target = rollout.snapshot(conn)
                assert target == initial, 'Pre-import fixture did not round-trip through current schema'
                # Rehearse today's planner against a pre-import catalog with
                # today's pacing, while retaining historical identity/count/EXP.
                desired_stages = {
                    stage['id']: stage
                    for arc in range(1, 8)
                    for stage in json.loads((ROOT / f'data/c239_arc{arc}_migration.json').read_text(
                        encoding='utf-8'))['stages']
                }
                for wave in target['waves']:
                    stage = desired_stages.get(wave['stage_id'])
                    if stage is None:
                        continue
                    desired = stage['waves'][wave['wave_index']]['entries']
                    for entry, authored in zip(wave['entries'], desired, strict=True):
                        entry['interval'] = authored['interval']
                        entry['start_delay'] = authored['start_delay']
                    changed = conn.execute(sql.SQL(
                        'UPDATE {}.game_stage_waves SET entries=%s::jsonb WHERE stage_id=%s AND wave_index=%s'
                    ).format(sql.Identifier(schema)),
                        (json.dumps(wave['entries']), wave['stage_id'], wave['wave_index']))
                    assert changed.rowcount == 1
                assert rollout.snapshot(conn) == target
                (out / "target.json").write_text(json.dumps(target), encoding="utf-8")
                before = protected_snapshot(conn)
                (out / "protected-hashes.json").write_text(json.dumps(before), encoding="utf-8")
                result = subprocess.run(["node", str(ROOT / "tools/plan_campaign_v2_rollout.cjs"), str(out / "target.json"), str(out / 'asset-sources.json'), str(out / "plan")], capture_output=True, timeout=90)
                # C239 awakened changed the Arc 6 lineup. Never coerce old identity
                # into the current mapping or relax the real planner's guard.
                assert result.returncode != 0 and b"Species mapping stage_6_01/arc6_steam_automaton" in result.stderr, result.stderr
                assert rollout.snapshot(conn) == target
                # Exercise the same planner against its pre-awakening catalog.
                (out / "tools").mkdir()
                (out / "data").mkdir()
                planner = out / "tools/plan_campaign_v2_rollout.cjs"
                shutil.copyfile(ROOT / "tools" / planner.name, planner)
                (out / "tools/enemy_catalog_db.cjs").write_text(
                    "module.exports=require(" + json.dumps(str(ROOT / "tools/enemy_catalog_db.cjs")) + ");",
                    encoding="utf-8")
                for arc in range(1, 8):
                    name = f"data/c239_arc{arc}_migration.json"
                    data = subprocess.check_output(["git","show","e3ec7d222746d9bd8524cf0b7d4bd2bd2ea1c1b7:"+name],cwd=ROOT)
                    (out / name).write_bytes(data)
                result = subprocess.run(["node",str(planner),str(out / "target.json"),str(out / "asset-sources.json"),str(out / "plan")],capture_output=True,timeout=90)
                assert result.returncode == 0, result.stderr.decode("utf-8", errors="replace")
                (out / "report.json").write_text((out / "plan/report.json").read_text(), encoding="utf-8")
                # Prove a late projection failure cannot leave a partial import or release.
                conn.execute("CREATE FUNCTION reject_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected late failure'; END $$")
                conn.execute("CREATE TRIGGER fail_projection BEFORE UPDATE ON game_enemies FOR EACH ROW EXECUTE FUNCTION reject_projection()")
                try:
                    rollout.apply(conn, out)
                except psycopg.Error as error:
                    assert error.diag.message_primary == 'injected late failure', 'Expected the projection trigger failure, not an unrelated SQL error'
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
        assert rollout.snapshot(conn) == live_before, 'Live catalog changed during disposable rehearsal'
        print("PASS: disposable schema rolled back; live catalog and profile unchanged")
except AssertionError as error:
    print("FAIL:", error or "Campaign rehearsal assertion failed", file=sys.stderr)
    raise SystemExit(1)
except Exception as error:
    print("FAIL:", type(error).__name__, file=sys.stderr)
    raise SystemExit(1)
