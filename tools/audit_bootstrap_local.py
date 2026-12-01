"""Read-only local bootstrap audit; optionally add missing initial settings only.

Never reseeds existing catalogs, imports gifts, creates servers or publishes config.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "nakama"))
from initialize_empty_local_catalog import load_env, validate_release, MigrationError
import seed_all


def missing_settings(conn):
    keys = {row[0] for row in conn.execute("SELECT key FROM remote_config_settings WHERE module='system'")}
    return {key: seed_all.read_json(key + ".json") for key in seed_all.INITIAL_SETTING_FILES if key not in keys}


def repair_settings(conn):
    with conn.transaction():
        conn.execute("SET LOCAL lock_timeout='5s'")
        conn.execute("LOCK TABLE remote_config_settings IN SHARE ROW EXCLUSIVE MODE")
        missing = missing_settings(conn)
        if not missing:
            return []
        for key, value in missing.items():
            description = seed_all.INITIAL_SETTING_DESCRIPTIONS.get(key, "Explicit missing initial setting repair")
            conn.execute("""INSERT INTO remote_config_settings(module,key,value_type,value,description,is_active,updated_by)
              VALUES('system',%s,'json',%s,%s,true,'operator:local-bootstrap-repair')
              ON CONFLICT(module,key) DO NOTHING""", (key, json.dumps(value, ensure_ascii=False), description))
        validate_release(conn)
        conn.execute("""CREATE TABLE IF NOT EXISTS operator_initial_settings_repairs(
          setting_key text PRIMARY KEY,source_hash text NOT NULL,completed_at timestamptz NOT NULL DEFAULT NOW())""")
        for key, value in missing.items():
            conn.execute("INSERT INTO operator_initial_settings_repairs(setting_key,source_hash) VALUES(%s,%s) ON CONFLICT DO NOTHING",
                         (key, hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()))
        return list(missing)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=ROOT / "nakama/.env.sv1.develop")
    parser.add_argument("--apply-missing-settings", action="store_true")
    args = parser.parse_args()
    try:
        import psycopg
        from psycopg import sql
        env = load_env(args.env_file)
        with psycopg.connect(host="127.0.0.1", port=int(env["POSTGRES_DIRECT_PORT"]), dbname=env["POSTGRES_DB"],
                             user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"], connect_timeout=5, autocommit=True) as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                for table in ["game_items", "game_heroes", "game_skills", "game_arcs", "game_stages", "game_cards", "game_effects",
                              "game_talismans", "game_spirit_roots", "game_store_products", "game_content_configs", "enemy_catalog", "game_servers"]:
                    total = conn.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))).fetchone()[0]
                    print(table + ": " + str(total))
                print("v2_stages: " + str(conn.execute("SELECT count(*) FROM game_stages WHERE stage_rules->>'enemy_framework_version'='2'").fetchone()[0]))
                print("gift_codes: " + str(conn.execute("SELECT count(*) FROM storage WHERE collection='gift_codes'").fetchone()[0]))
                print("missing_initial_settings: " + ", ".join(missing_settings(conn)))
            if args.apply_missing_settings:
                added = repair_settings(conn)
                print("[OK] Added missing draft settings only: " + (", ".join(added) or "none; existing settings preserved"))
                print("Publish config explicitly to activate draft changes. Giftcodes remain a separate private import.")
            else:
                print("[AUDIT] Read-only. No DB changes or publication.")
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, MigrationError) else type(error).__name__
        print("[ERR] Bootstrap audit/repair stopped: " + message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
