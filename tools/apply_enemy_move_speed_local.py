"""C239 1.7.3: Guarded local C259 batch + publish for 20% enemy move_speed reduction.

Reads the live local draft via psycopg, delegates validation and strict
field-invariance checks to plan_enemy_move_speed_reduction.cjs, and (with
--apply --expected-revision=<rev>) backs up and applies changes atomically
via enemy_catalog_batch + enemy_catalog_publish. Default is read-only dry-run.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from initialize_empty_local_catalog import load_env, MigrationError

ELEMENTS = ("metal", "water", "wood", "fire", "earth")
EC_TABLES = {
    "catalog": "enemy_catalog",
    "visual_set": "enemy_visual_sets",
    "visual_asset": "enemy_visual_assets",
    "skill": "enemy_skill_catalog",
    "stage_entry": "enemy_stage_entries",
}
ACTOR = "operator:c239-enemy-move-speed-20pct"
RELEASE_NOTE = "C239 1.7.3: Reduce move_speed of all enemies by 20%"
MARKER_KEY = "c239_enemy_move_speed_reduction_20pct"


def read_draft(conn):
    state = conn.execute(
        "SELECT revision::TEXT, active_release::TEXT, metadata FROM enemy_catalog_state WHERE id=1"
    ).fetchone()
    if not state:
        raise MigrationError("Missing enemy_catalog_state row")
    draft = {
        "revision": str(state[0]),
        "active_release": str(state[1]) if state[1] is not None else None,
        "metadata": state[2] or {},
    }
    for key, table in EC_TABLES.items():
        rows = conn.execute(
            f"SELECT id, data, active, revision::TEXT FROM {table} ORDER BY id"
        ).fetchall()
        draft[key] = [
            {
                "id": str(row[0]),
                "data": row[1],
                "active": bool(row[2]),
                "revision": str(row[3]),
            }
            for row in rows
        ]
    return draft


def run_planner(draft):
    proc = subprocess.run(
        ["node", str(ROOT / "tools/plan_enemy_move_speed_reduction.cjs")],
        input=json.dumps(draft, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=ROOT,
        timeout=60,
    )
    if proc.returncode != 0:
        raise MigrationError(proc.stderr.strip() or proc.stdout.strip() or "Planner failed")
    return json.loads(proc.stdout)


def verify_readback(conn, before_draft, expected_release_ver):
    state = conn.execute(
        "SELECT revision::TEXT, active_release::TEXT, metadata FROM enemy_catalog_state WHERE id=1"
    ).fetchone()
    metadata = state[2] or {}
    if str(state[1]) != str(expected_release_ver):
        raise MigrationError(f"Expected active_release {expected_release_ver}, got {state[1]}")
    if MARKER_KEY not in metadata:
        raise MigrationError(f"Missing idempotency marker {MARKER_KEY}")
    if "runtime_version" in metadata:
        raise MigrationError("Unexpected stale runtime_version in published state metadata")

    prog_row = conn.execute(
        "SELECT value->'enemy_framework' FROM game_config WHERE key='progression'"
    ).fetchone()
    if not prog_row or not prog_row[0]:
        raise MigrationError("Missing progression.enemy_framework after publish")
    live_ef = prog_row[0]
    if str(live_ef.get("catalog_version")) != str(expected_release_ver):
        raise MigrationError(
            f"Live progression catalog_version mismatch: {live_ef.get('catalog_version')} != {expected_release_ver}"
        )

    db_catalog = {
        str(r[0]): r[1]
        for r in conn.execute("SELECT id, data FROM enemy_catalog ORDER BY id").fetchall()
    }
    if len(db_catalog) != len(before_draft["catalog"]):
        raise MigrationError("Catalog count changed unexpectedly")

    for old_row in before_draft["catalog"]:
        eid = old_row["id"]
        old_data = old_row["data"]
        new_data = db_catalog[eid]
        live_species = live_ef["species"].get(eid)
        if not live_species:
            raise MigrationError(f"Missing live progression species {eid}")
        expected_base = round(old_data["base_attributes"]["move_speed"] * 0.8, 6)
        for source_name, got in (
            ("enemy_catalog", new_data["base_attributes"]["move_speed"]),
            ("game_config.progression", live_species["base_attributes"]["move_speed"]),
        ):
            if abs(float(got) - expected_base) >= 1e-6:
                raise MigrationError(f"{eid} {source_name} base move_speed {got} != {expected_base}")
        if old_data.get("balance_profile") == "element_boss":
            for el in ELEMENTS:
                expected_el = round(old_data["element_baselines"][el]["move_speed"] * 0.8, 6)
                for source_name, got in (
                    ("enemy_catalog", new_data["element_baselines"][el]["move_speed"]),
                    ("game_config.progression", live_species["element_baselines"][el]["move_speed"]),
                ):
                    if abs(float(got) - expected_el) >= 1e-6:
                        raise MigrationError(
                            f"{eid}.{el} {source_name} move_speed {got} != {expected_el}"
                        )

    old_shared = (before_draft["metadata"].get("framework") or {}).get("boss_element_baselines") or {}
    live_shared = live_ef.get("boss_element_baselines") or {}
    for el in ELEMENTS:
        expected_shared = round(old_shared[el]["move_speed"] * 0.8, 6)
        if abs(float(live_shared[el]["move_speed"]) - expected_shared) >= 1e-6:
            raise MigrationError(f"Live shared boss_element_baselines.{el} mismatch")

    ge_rows = {
        str(r[0]): r[1]
        for r in conn.execute("SELECT id, catalog_projection FROM game_enemies ORDER BY id").fetchall()
    }
    before_legacy = before_draft["metadata"].get("legacy_enemies") or {}
    for eid, old_enemy in before_legacy.items():
        proj = ge_rows.get(eid)
        if not proj:
            raise MigrationError(f"Missing game_enemies projection for {eid}")
        expected_leg = round(old_enemy["attributes"]["move_speed"] * 0.8, 6)
        got_leg = float(proj["attributes"]["move_speed"])
        if abs(got_leg - expected_leg) >= 1e-6:
            raise MigrationError(f"Legacy {eid} catalog_projection move_speed {got_leg} != {expected_leg}")

    releases = [
        int(r[0])
        for r in conn.execute("SELECT version FROM enemy_catalog_releases ORDER BY version").fetchall()
    ]
    if 1 not in releases or int(expected_release_ver) not in releases:
        raise MigrationError(f"Unexpected releases list: {releases}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=ROOT / "nakama/.env.sv1.develop")
    parser.add_argument("--expected-revision", type=str, default=None)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    try:
        import psycopg

        env = load_env(args.env_file)
        with psycopg.connect(
            host="127.0.0.1",
            port=int(env["POSTGRES_DIRECT_PORT"]),
            dbname=env["POSTGRES_DB"],
            user=env["POSTGRES_USER"],
            password=env["POSTGRES_PASSWORD"],
            connect_timeout=5,
            autocommit=True,
        ) as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                before_draft = read_draft(conn)

            plan = run_planner(before_draft)
            report = dict(plan["report"])
            report["dry_run"] = not args.apply

            if not args.apply:
                print(json.dumps(report, indent=2, ensure_ascii=False))
                return 0

            if args.expected_revision != before_draft["revision"]:
                raise MigrationError(
                    f"--expected-revision={args.expected_revision} does not match current revision {before_draft['revision']}"
                )

            backup_dir = ROOT / "temp/enemy-catalog"
            backup_dir.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            backup_path = backup_dir / f"before-c239-move-speed-20pct-{stamp}.json"
            backup_path.write_text(
                json.dumps(
                    {
                        "draft": before_draft,
                        "previous_snapshot": plan["previous_snapshot"],
                    },
                    indent=2,
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            expected_rev_int = int(args.expected_revision)
            with conn.transaction():
                conn.execute("SET LOCAL lock_timeout = '10s'")
                batch_res = conn.execute(
                    "SELECT enemy_catalog_batch(%s::jsonb, %s::bigint, %s) AS res",
                    (json.dumps(plan["changes"], ensure_ascii=False), expected_rev_int, ACTOR),
                ).fetchone()[0]
                post_batch_rev = int(batch_res["draft_revision"])
                if post_batch_rev != expected_rev_int + len(plan["changes"]):
                    raise MigrationError(
                        f"Unexpected post-batch revision {post_batch_rev} != {expected_rev_int + len(plan['changes'])}"
                    )
                conn.execute(
                    "UPDATE enemy_catalog_state SET metadata = %s::jsonb WHERE id = 1",
                    (json.dumps(plan["metadata"], ensure_ascii=False),),
                )
                pub_res = conn.execute(
                    "SELECT enemy_catalog_publish(%s::jsonb, %s::bigint, %s, %s) AS res",
                    (json.dumps(plan["snapshot"], ensure_ascii=False), post_batch_rev, ACTOR, RELEASE_NOTE),
                ).fetchone()[0]

            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                verify_readback(conn, before_draft, pub_res["version"])

            print(
                json.dumps(
                    {
                        **report,
                        "dry_run": False,
                        "release_version": str(pub_res["version"]),
                        "draft_revision_after": str(pub_res["draft_revision"]),
                        "config_version": int(pub_res["config_version"]),
                        "backup": str(backup_path),
                        "readback": "PASS",
                    },
                    indent=2,
                    ensure_ascii=False,
                )
            )
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, MigrationError) else f"{type(error).__name__}: {error}"
        print(f"[ERR] {message}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
