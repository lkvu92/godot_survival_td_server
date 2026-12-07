"""C279: Guarded local C259 batch + publish for Arc 1-5 spawn pacing normalization.

Reads the live local draft and authoritative Arc 1-5 stage IDs via psycopg,
delegates validation and strict field-invariance / migration-parity checks to
plan_spawn_pacing_arc1_5.cjs, and (with --apply --expected-revision=<rev>)
backs up and applies changes atomically via enemy_catalog_batch + enemy_catalog_publish.
Default is read-only dry-run.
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

TARGET_ARCS = (
    "arc_flame_frontier",
    "arc_frozen_realm",
    "arc_verdant_realm",
    "arc_iron_bastion",
    "arc_titan_realm",
)
EC_TABLES = {
    "catalog": "enemy_catalog",
    "visual_set": "enemy_visual_sets",
    "visual_asset": "enemy_visual_assets",
    "skill": "enemy_skill_catalog",
    "stage_entry": "enemy_stage_entries",
}
ACTOR = "operator:c279-arc1-5-spawn-pacing"
RELEASE_NOTE = "C279 1.0.0: Normalize Arc 1-5 wave interval and formation start_delay"
MARKER_KEY = "c279_arc1_5_spawn_pacing"


def read_state(conn):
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
    target_rows = conn.execute(
        "SELECT id FROM game_stages WHERE arc_id = ANY(%s) ORDER BY id",
        (list(TARGET_ARCS),),
    ).fetchall()
    target_stage_ids = [str(r[0]) for r in target_rows]
    before_waves = {
        (str(r[0]), int(r[1])): r[2]
        for r in conn.execute(
            "SELECT stage_id, wave_index, entries FROM game_stage_waves ORDER BY stage_id, wave_index"
        ).fetchall()
    }
    return draft, target_stage_ids, before_waves


def run_planner(draft, target_stage_ids):
    proc = subprocess.run(
        ["node", str(ROOT / "tools/plan_spawn_pacing_arc1_5.cjs")],
        input=json.dumps({"draft": draft, "target_stage_ids": target_stage_ids}, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=ROOT,
        timeout=60,
    )
    if proc.returncode != 0:
        raise MigrationError(proc.stderr.strip() or proc.stdout.strip() or "Planner failed")
    return json.loads(proc.stdout)


def load_migration_parity():
    parity = {}
    for arc_num in range(1, 6):
        doc = json.loads((ROOT / f"data/c239_arc{arc_num}_migration.json").read_text(encoding="utf-8"))
        for stage in doc.get("stages", []):
            for wi, wave in enumerate(stage.get("waves", [])):
                for ei, entry in enumerate(wave.get("entries", [])):
                    parity[(stage["id"], wi, ei)] = (entry["interval"], entry["start_delay"])
    return parity


def verify_readback(conn, before_draft, before_waves, target_stage_ids, expected_release_ver):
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
        "SELECT value->'enemy_framework'->>'catalog_version' FROM game_config WHERE key='progression'"
    ).fetchone()
    if not prog_row or str(prog_row[0]) != str(expected_release_ver):
        raise MigrationError(f"Live progression catalog_version mismatch: {prog_row} != {expected_release_ver}")

    rc_row = conn.execute(
        "SELECT snapshot->'system'->>'enemy_catalog_version' FROM remote_config_releases ORDER BY config_version DESC LIMIT 1"
    ).fetchone()
    if not rc_row or str(rc_row[0]) != str(expected_release_ver):
        raise MigrationError(f"Remote config enemy_catalog_version mismatch: {rc_row} != {expected_release_ver}")

    parity = load_migration_parity()
    target_set = set(target_stage_ids)
    db_entries = {
        str(r[0]): r[1]
        for r in conn.execute("SELECT id, data FROM enemy_stage_entries WHERE active = TRUE ORDER BY id").fetchall()
    }
    checked_entries = 0
    for row in before_draft["stage_entry"]:
        if not row["active"]:
            continue
        eid = row["id"]
        new_data = db_entries.get(eid)
        if not new_data:
            raise MigrationError(f"Missing active stage_entry {eid}")
        old_data = dict(row["data"])
        if old_data.get("stage_id") in target_set:
            key = (old_data["stage_id"], int(old_data["wave_index"]), int(old_data["entry_index"]))
            exp_int, exp_sd = parity[key]
            if new_data.get("interval") != exp_int or new_data.get("start_delay") != exp_sd:
                raise MigrationError(f"enemy_stage_entries {eid} mismatch: {new_data} vs {(exp_int, exp_sd)}")
            old_data["interval"] = exp_int
            old_data["start_delay"] = exp_sd
            checked_entries += 1
        if new_data != old_data:
            raise MigrationError(f"Unexpected non-pacing diff in enemy_stage_entries {eid}")
    if checked_entries != len(parity):
        raise MigrationError(f"Checked entries {checked_entries} != expected {len(parity)}")

    after_waves = {
        (str(r[0]), int(r[1])): r[2]
        for r in conn.execute(
            "SELECT stage_id, wave_index, entries FROM game_stage_waves ORDER BY stage_id, wave_index"
        ).fetchall()
    }
    if set(after_waves.keys()) != set(before_waves.keys()):
        raise MigrationError("game_stage_waves keys changed unexpectedly")
    for (stage_id, wi), new_entries in after_waves.items():
        if stage_id not in target_set:
            if new_entries != before_waves[(stage_id, wi)]:
                raise MigrationError(f"Non-target wave {stage_id}:{wi} changed unexpectedly")
            continue
        for ei, entry in enumerate(new_entries):
            exp_int, exp_sd = parity[(stage_id, wi, ei)]
            if entry.get("interval") != exp_int or entry.get("start_delay") != exp_sd:
                raise MigrationError(f"game_stage_waves {stage_id}:{wi}:{ei} mismatch")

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
                before_draft, target_stage_ids, before_waves = read_state(conn)

            plan = run_planner(before_draft, target_stage_ids)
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
            backup_path = backup_dir / f"before-c279-spawn-pacing-{stamp}.json"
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
                verify_readback(conn, before_draft, before_waves, target_stage_ids, pub_res["version"])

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
