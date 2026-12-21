"""Check isolated C277 acceptance evidence. Returns nonzero for any missed gate."""
import argparse
import json
from pathlib import Path


def failures(data):
    (tier,) = data["result"]
    actors = tier["actors"]
    rpc = tier["rpc"]
    pg, *nodes, _ = tier["pg_nodes_s3"]
    if data.get("bundle_sha256") != data["runtime"]:
        yield "bundle mismatch"
    if len(nodes) != 2:
        yield "Nakama nodes"
    if tier["ws"] != 500 or tier["background"] != 3000 or tier["background_errors"]:
        yield "background"
    if tier["games"] != actors * 6 or tier["accepted"] != tier["games"] or tier["errors"]:
        yield "gameplay"
    if tier["transport_retries"] or "get_sweep_status" in rpc:
        yield "recovery used"
    for name in ("start_stage", "award_stage_progression", "settlement_retry", "start_sweep", "finish_sweep"):
        if rpc.get(name, {}).get("n") != actors * (1 if "sweep" in name else 6):
            yield name
    for name, limit in (("start_stage", 400), ("award_stage_progression", 500)):
        if (rpc.get(name, {}).get("p95_ms") or float("inf")) > limit:
            yield name + " p95"
    if tier["dispatch"]["n"] != actors * 6 or tier["dispatch"]["p99_ms"] >= 12000:
        yield "dispatch"
    if tier["host_cpu"] > 65 or pg["cores"] > 2.6 or sum(n["cores"] for n in nodes) > 2.6:
        yield "CPU"
    if sum(n["memory_end"] for n in nodes) > 4.5 * 1024**3:
        yield "final RAM"
    jobs = tier["maintenance"]
    if data["maintenance_failed"] or [j["kind"] for j in jobs if "kind" in j] != ["full", "incr"]:
        yield "backup"
    if any(j.get("bytes", 0) <= 0 for j in jobs if "kind" in j):
        yield "empty backup"
    if len(jobs) != 4 or any(not j.get("game_completions") for j in jobs):
        yield "maintenance overlap"
    if not data["s3"]["verified"] or data["s3"]["files"] != 6:
        yield "S3"
    if data["archiver"][1] or not data["archiver"][0] or not data["pitr"]["verified"]:
        yield "WAL/PITR"
    else:
        sessions, ledger, catalog, marker = map(int, data["pitr"]["counts"])
        if sessions < actors * 6 or ledger <= 0 or catalog != 6 or marker != 1:
            yield "PITR counts"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("reports", type=Path, nargs="+")
    failed = False
    for path in parser.parse_args().reports:
        errors = list(failures(json.loads(path.read_text(encoding="utf8"))["A"]))
        print(path.name, ", ".join(errors) or "PASS")
        failed |= bool(errors)
    raise SystemExit(int(failed))
