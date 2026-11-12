"""Local C239/C259 rollout: plan by default; --apply explicitly migrates 70 stages.

Uses the existing target-derived rollout planner and SQL CAS/publication functions.
Never invokes retired installers, clears seed markers or modifies player data.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from initialize_empty_local_catalog import load_env, protected_snapshot, MigrationError


def snapshot(conn):
    def rows(query):
        return conn.execute("SELECT COALESCE(json_agg(t),'[]'::json) FROM (" + query + ")t").fetchone()[0]
    states = rows("SELECT * FROM enemy_catalog_state WHERE id=1")
    releases = rows("SELECT * FROM remote_config_releases ORDER BY config_version DESC LIMIT 1")
    progression = rows("SELECT value FROM game_config WHERE key='progression'")
    if not states or not releases or not progression:
        raise MigrationError("Seed and publish the initial config before this migration")
    result = {"state": states[0], "release": releases[0], "progression": progression[0]["value"]}
    for key, table, order in [
        ("stages", "game_stages", "id"), ("waves", "game_stage_waves", "stage_id,wave_index"),
        ("enemies", "game_enemies", "id"), ("arcs", "game_arcs", "id"),
        ("catalog", "enemy_catalog", "id"), ("skill", "enemy_skill_catalog", "id"),
        ("visual_set", "enemy_visual_sets", "id"), ("visual_asset", "enemy_visual_assets", "id"),
        ("stage_entry", "enemy_stage_entries", "id"),
    ]:
        result[key] = rows("SELECT * FROM " + table + " ORDER BY " + order)
    return result


def prepare(conn, sources, out):
    with conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        target = snapshot(conn)
        protected = protected_snapshot(conn)
    if target["state"]["revision"] != 0 or target["state"]["active_release"] is not None:
        raise MigrationError("Enemy catalog is already managed; use Admin APIs, not this initial migration")
    out.mkdir(parents=True, exist_ok=False)
    (out / "target.json").write_text(json.dumps(target, ensure_ascii=False), encoding="utf-8")
    (out / "protected-hashes.json").write_text(json.dumps(protected), encoding="utf-8")
    result = subprocess.run(["node", str(ROOT / "tools/plan_campaign_v2_rollout.cjs"), str(out / "target.json"),
                             str(sources.resolve()), str(out / "plan")], capture_output=True, cwd=ROOT, timeout=90)
    if result.returncode:
        raise MigrationError("Existing rollout planner refused the target; no DB changes. Check stage/count/EXP/asset parity")
    report = json.loads((out / "plan/report.json").read_text(encoding="utf-8"))
    (out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def apply(conn, out):
    from psycopg import sql
    from initialize_empty_local_catalog import PROTECTED
    query = (out / "plan/sql.sql").read_text(encoding="utf-8").strip()
    if not query.startswith("BEGIN;") or not query.endswith("COMMIT;"):
        raise MigrationError("Unexpected planner transaction envelope")
    query = query[len("BEGIN;"):-len("COMMIT;")]
    query = query.replace("operator:production-c239-70-stage-rollout", "operator:local-c239-70-stage-rollout")
    target = json.loads((out / "target.json").read_text(encoding="utf-8"))
    original_legacy = [row for row in target["stages"] if row["id"] in json.loads((out / "report.json").read_text())["legacy_stage_ids"]]
    with conn.transaction():
        conn.execute("SET LOCAL lock_timeout='8s'")
        for table in sorted(PROTECTED):
            conn.execute(sql.SQL("LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE").format(sql.Identifier(table)))
        before = protected_snapshot(conn)
        if before != json.loads((out / "protected-hashes.json").read_text()):
            raise MigrationError("Account/profile data changed since planning; generate a new plan")
        conn.execute(query, prepare=False)
        if protected_snapshot(conn) != before:
            raise MigrationError("Protected account/profile/registry data changed; rolling back")
        current = snapshot(conn)
        if current["state"]["revision"] != 2 or not current["state"]["active_release"]:
            raise MigrationError("Published catalog state mismatch; rolling back")
        if len([s for s in current["stages"] if (s["stage_rules"] or {}).get("enemy_framework_version") == 2]) != 70:
            raise MigrationError("Expected exactly 70 v2 stages; rolling back")
        if [s for s in current["stages"] if s["id"] in {r["id"] for r in original_legacy}] != original_legacy:
            raise MigrationError("Compatibility stages changed; rolling back")
        (out / "after-summary.json").write_text(json.dumps({
            "draft_revision": current["state"]["revision"], "enemy_release": current["state"]["active_release"],
            "config_version": current["release"]["config_version"], "v2_stages": 70,
            "protected_hashes": before,
        }, indent=2), encoding="utf-8")
    return current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=ROOT / "nakama/.env.sv1.develop")
    parser.add_argument("--asset-sources", type=Path, default=ROOT.parent / "client/temp/enemy-asset-sources.json")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        import psycopg
        env = load_env(args.env_file)
        if not args.asset_sources.is_file():
            raise MigrationError("Export client enemy asset sources first; see ENEMY_CATALOG_ADMIN.md")
        out = ROOT / "nakama/backups/c239-local-v2" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        with psycopg.connect(host="127.0.0.1", port=int(env["POSTGRES_DIRECT_PORT"]), dbname=env["POSTGRES_DB"],
                             user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"], connect_timeout=5, autocommit=True) as conn:
            report = prepare(conn, args.asset_sources, out)
            print("[PLAN] " + json.dumps(report))
            print("[BACKUP] " + str(out))
            if not args.apply:
                print("[PLAN] No DB changes. Add --apply to migrate and publish the enemy catalog atomically.")
                return 0
            current = apply(conn, out)
            print("[OK] 70 stages migrated; enemy catalog published; config version " + str(current["release"]["config_version"]) + ". Player/profile/registry data unchanged.")
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, MigrationError) else type(error).__name__
        print("[ERR] Local stage migration stopped: " + message + "; no partial transaction commit.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
