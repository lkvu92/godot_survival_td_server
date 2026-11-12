"""C119 explicit local repair: initialize empty catalogs, preserve adopted account data.

Default is read-only planning. Never changes the public seed guard or seed marker.
"""
import argparse
import contextlib
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import uuid
from collections import Counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "nakama"))
import seed_all


class MigrationError(Exception):
    pass


def load_env(path):
    values = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = re.match(r"^\s*([A-Z][A-Z0-9_]*)=(.*)$", line)
        if not match:
            continue
        key, value = match.groups()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key] = value
    if values.get("APP_ENVIRONMENT") != "develop":
        raise MigrationError("Only a develop node env is supported")
    if values.get("DATA_CENTER_HOST") not in {"host.docker.internal", "127.0.0.1", "localhost"}:
        raise MigrationError("Only the local data center is supported")
    return values


def compile_plan():
    captured = []
    original = seed_all.invoke_rpc

    def capture(name, body, bearer=None):
        if name != "seed_game_data":
            raise MigrationError("Unexpected planning RPC")
        if body.get("table") == "status":
            return {"success": True, "table": "status", "one_time": True, "seed_state": "pending"}
        captured.append(body)
        return {"success": True, "table": "bundle", "atomic": True, "skipped": False,
                "seed_state": "initialized", "results": [
                    {"success": True, "table": r["table"], "inserted": len(r["rows"]) if "rows" in r else 1}
                    for r in body["requests"]]}

    seed_all.invoke_rpc = capture
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            if seed_all.main([]) != 0 or len(captured) != 1:
                raise MigrationError("Cannot plan the complete initial bundle")
    finally:
        seed_all.invoke_rpc = original
    payload = json.dumps(captured[0], ensure_ascii=False).encode()
    result = subprocess.run(["node", str(ROOT / "tools/compile_initial_catalog.cjs")],
                            input=payload, capture_output=True, cwd=ROOT, timeout=90)
    if result.returncode:
        raise MigrationError("Offline compiler failed; no DB write attempted")
    plan = json.loads(result.stdout)
    plan["source_hash"] = hashlib.sha256(payload + result.stdout).hexdigest()
    return plan


def count(conn, table):
    from psycopg import sql
    if not re.fullmatch(r"[a-z][a-z0-9_]*", table):
        raise MigrationError("Invalid table identifier")
    if not conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0]:
        return 0
    return conn.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))).fetchone()[0]


def validate_target(conn, plan, expected_id, username):
    account = conn.execute("SELECT username FROM users WHERE id=%s", (expected_id,)).fetchone()
    if not account or account[0] != username:
        raise MigrationError("Expected account UUID/username does not match this DB")
    marker = conn.execute("SELECT state FROM game_seed_initialization WHERE id='initial_data'").fetchone()
    if marker != ("adopted_existing",):
        raise MigrationError("Only the diagnosed adopted_existing state is supported")
    forbidden = set(plan["existing"]) - {"storage", "enemy_catalog_state"}
    forbidden.update({"game_servers", "player_characters", "player_server_preferences"})
    occupied = [table for table in sorted(forbidden) if count(conn, table)]
    if occupied:
        raise MigrationError("Nonempty catalog/gameplay/financial tables: " + ", ".join(occupied))
    if conn.execute("SELECT 1 FROM enemy_catalog_state WHERE revision>0 OR active_release IS NOT NULL OR metadata<>'{}'::jsonb LIMIT 1").fetchone():
        raise MigrationError("Managed enemy catalog already has content")
    invalid = conn.execute("""SELECT 1 FROM storage WHERE user_id<>%s OR NOT (
        (collection='compliance_activation' AND key='profile' AND COALESCE((value->>'is_phone_verified')::boolean,false)=false)
        OR (collection='operator_audit' AND key LIKE 'account-rekey:%%')) LIMIT 1""", (expected_id,)).fetchone()
    if invalid:
        raise MigrationError("Unexpected gameplay/verified/other-account storage; migration refused")
    return forbidden


PROTECTED = ["users", "storage", "account_identity_verifications", "account_identity_challenges",
             "account_identity_outbox", "account_link_state", "player_login_sessions", "player_health_activity",
             "game_seed_initialization", "game_servers", "player_characters", "player_server_preferences"]


def protected_snapshot(conn):
    from psycopg import sql
    result = {}
    for table in PROTECTED:
        query = sql.SQL("SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) FROM {} t").format(sql.Identifier(table))
        result[table] = conn.execute(query).fetchone()[0]
    return result


def validate_release(conn):
    settings = conn.execute("SELECT module,key,value_type,value FROM remote_config_settings WHERE is_active ORDER BY module,key").fetchall()
    payload = {"settings": [dict(zip(["module", "key", "value_type", "value"], row)) for row in settings],
               "item_ids": [row[0] for row in conn.execute("SELECT id FROM game_items").fetchall()]}
    result = subprocess.run(["node", str(ROOT / "tools/compile_initial_catalog.cjs"), "--validate-release"],
                            input=json.dumps(payload).encode(), capture_output=True, timeout=30, cwd=ROOT)
    if result.returncode:
        try:
            reason = json.loads(result.stdout).get("error", "invalid config")
        except (ValueError, TypeError):
            reason = "validator unavailable"
        # Validator messages describe schema names only, never settings or credentials.
        raise MigrationError("Draft config rejected by release validator: " + str(reason) + "; transaction rolled back")


def migrate(conn, plan, expected_id, username):
    from psycopg import sql
    with conn.transaction():
        conn.execute("SET LOCAL lock_timeout='8s'")
        conn.execute("SET LOCAL statement_timeout='180s'")
        conn.execute("SELECT pg_advisory_xact_lock(143,2)")
        tables = set(plan["existing"]) | set(PROTECTED)
        for table in sorted(tables):
            if conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0]:
                conn.execute(sql.SQL("LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE").format(sql.Identifier(table)))
        validate_target(conn, plan, expected_id, username)
        before = protected_snapshot(conn)
        for command in plan["commands"]:
            conn.execute(command)
        for table in plan["authority"]:
            if table not in {"enemy_catalog", "enemy_catalog_releases", "enemy_skill_catalog", "enemy_stage_entries", "enemy_visual_assets", "enemy_visual_sets"} and not count(conn, table):
                raise MigrationError("Empty required catalog after initialization: " + table)
        for key in ["feature_unlocks", "realm_milestones"]:
            if not conn.execute("SELECT 1 FROM remote_config_settings WHERE module='system' AND key=%s AND is_active", (key,)).fetchone():
                raise MigrationError("Missing mandatory setting: " + key)
        if protected_snapshot(conn) != before:
            raise MigrationError("Protected account/profile/marker data changed; transaction rolled back")
        validate_release(conn)
        conn.execute("""CREATE TABLE IF NOT EXISTS operator_catalog_initializations (
            id text PRIMARY KEY, source_hash text NOT NULL, actor uuid NOT NULL, completed_at timestamptz NOT NULL DEFAULT NOW())""")
        conn.execute("INSERT INTO operator_catalog_initializations(id,source_hash,actor) VALUES(%s,%s,%s)",
                     ("C119_empty_local_catalog_v1", plan["source_hash"], expected_id))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=ROOT / "nakama/.env.sv1.develop")
    parser.add_argument("--expected-user-id", required=True, type=uuid.UUID)
    parser.add_argument("--username", default="lkvu92")
    parser.add_argument("--apply", action="store_true", help="Commit the guarded catalog migration; default is read-only")
    args = parser.parse_args(argv)
    try:
        import psycopg
        env = load_env(args.env_file)
        plan = compile_plan()
        with psycopg.connect(host="127.0.0.1", port=int(env.get("POSTGRES_DIRECT_PORT", "5432")),
                             dbname=env["POSTGRES_DB"], user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"],
                             connect_timeout=5, autocommit=True) as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                validate_target(conn, plan, args.expected_user_id, args.username)
            print("[PLAN] Empty catalogs confirmed; complete bundle compiled; existing account/profile/seed marker will be preserved.")
            totals = Counter()
            for result in plan["results"]:
                totals[result["table"]] += result["inserted"]
            print("[PLAN] " + ", ".join(f"{table}:{total}" for table, total in totals.items()))
            if not args.apply:
                print("[PLAN] No DB changes. Add --apply to commit; publish remains separate.")
                return 0
            migrate(conn, plan, args.expected_user_id, args.username)
        print("[OK] Catalog migration committed atomically. Account/profile and adopted marker preserved. Publish config separately.")
        return 0
    except Exception as error:
        # Driver/compiler diagnostics can contain SQL, credentials or private profile values.
        message = str(error) if isinstance(error, MigrationError) else type(error).__name__
        print("[ERR] Migration stopped: " + message + "; no partial catalog commit.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
