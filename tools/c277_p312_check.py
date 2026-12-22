"""P3.12 review of capped, stepped workload. Does not write to live systems."""
from pathlib import Path
import json
import hashlib

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "docs/reports"
EXPECTED = {200: 30, 500: 100, 1000: 100}
LIMITS = [6 * 1024**3, 2600 * 1024**2, 2600 * 1024**2]


def review(x, expected=EXPECTED):
    errors = []

    def check(ok, label):
        if not ok:
            errors.append(label)

    ws = x["ws"]
    n = expected[ws]
    games = 25 * n
    sweeps = sum(i % 6 == j % 6 for i in range(n) for j in range(25))
    r = x["rpc"]
    check(
        x["actors"] == n and x["seconds"] >= 300 and len(x["windows"]) == 5,
        "duration/actors",
    )
    check(x["games"] == games == x["accepted"] and not x["errors"], "settlement")
    check(x["background"] == ws * 25 and not x["background_errors"], "background")
    check(not x["transport_retries"] and "get_sweep_status" not in r, "recovery")
    for k in (
        "start_stage",
        "get_stage_plan",
        "award_stage_progression",
        "settlement_retry",
        "start_sweep",
        "finish_sweep",
    ):
        check(r.get(k, {}).get("n") == (sweeps if "sweep" in k else games), k)
    for k, limit in [("start_stage", 400), ("award_stage_progression", 500)]:
        check((r.get(k, {}).get("p95_ms") or 1e9) <= limit, k + " p95")
    check(
        x["dispatch"]["n"] == games and x["dispatch"]["p99_ms"] < 12000, "late dispatch"
    )
    pg, n1, n2, _ = x["pg_nodes_s3"]
    cpu = (n1["cores"] + n2["cores"]) * 25
    check(cpu <= 65, "Nakama CPU")
    check(pg["cores"] <= 2.6, "PostgreSQL CPU")
    check(x["host_cpu"] <= 65, "host CPU")
    jobs = x["maintenance"]
    check(
        [j.get("kind") for j in jobs[::2]]
        == (["full", "incr"] if ws == next(iter(expected)) else ["incr", "incr"])
        and all(j.get("bytes", 0) > 0 for j in jobs[::2]),
        "backups",
    )
    check(
        len(jobs) == 4 and all(j["game_completions"] > 0 for j in jobs),
        "maintenance overlap",
    )
    check(
        not any(j.get("status") in ("DEFER_CPU", "FAILED") for j in jobs),
        "maintenance deferred or failed during load",
    )
    for window in x["windows"]:
        raw = window["resources"]["raw"]
        check(
            [v[4] for v in raw] == LIMITS and [v[5] / v[6] for v in raw] == [4, 2, 2],
            "cgroup limits",
        )
        check(not any(v[3] for v in raw), "memory limit hit")
        check(sum(v[2] for v in raw[1:]) <= 4.5 * 1024**3, "Nakama peak RAM")
        check(raw[0][2] <= 6 * 1024**3, "PostgreSQL peak RAM")
    return dict(
        ws=ws,
        actors=n,
        issues=sorted(set(errors)),
        games=x["games"],
        sweeps=sweeps,
        nakama_pct=round(cpu, 2),
        pg_pct=round(pg["cores"] * 25, 2),
        max_minute_cpu=round(
            max(sum(w["resources"]["cores"][1:]) * 25 for w in x["windows"]), 2
        ),
        start_p95=r.get("start_stage", {}).get("p95_ms"),
        award_p95=r.get("award_stage_progression", {}).get("p95_ms"),
    )


def audit(data, monitor, expected=EXPECTED, expected_runtime=None):
    errors = []
    if [r["ws"] for r in data["result"]] != list(expected):
        errors.append("tiers")
    target_runtime = (
        expected_runtime
        if expected_runtime is not None
        else hashlib.sha256(
            (ROOT / "nakama/data/build/index.js").read_bytes()
        ).hexdigest()
    )
    if data["runtime"] != target_runtime:
        errors.append("build mismatch")
    if (
        data["maintenance_failed"]
        or not data["s3"]["verified"]
        or data["s3"].get("files") != 18
    ):
        errors.append("archive")
    if not data["archiver"][0] or data["archiver"][1] or not data["pitr"]["verified"]:
        errors.append("WAL/PITR")
    else:
        sessions, ledger, catalog, marker = map(int, data["pitr"]["counts"])
        if catalog != 18:
            errors.append("archive catalog count")
        if (sessions, marker) != (601 + 25 * sum(expected.values()), 1) or ledger <= 0:
            errors.append("PITR counts")
    samples = monitor["samples"]
    if [l["NanoCpus"] for l in monitor["limits"]] != [
        4000000000,
        2000000000,
        2000000000,
    ] or any(
        l["Memory"] != limit or l["MemorySwap"] != limit
        for l, limit in zip(monitor["limits"], LIMITS)
    ):
        errors.append("Docker limits")
    if not samples or any(s["deadlocks"] or s["failed"] for s in samples):
        errors.append("DB monitor")
    return dict(
        shared_issues=errors, tiers=[review(x, expected) for x in data["result"]]
    )


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--control", action="store_true")
    parser.add_argument("--repeat", action="store_true")
    args = parser.parse_args()
    control = args.control
    repeat = args.repeat
    prefix = "C277_P312_"
    data = json.loads(
        (
            REPORT
            / (
                prefix
                + ("REPEAT" if repeat else "CONTROL" if control else "SOAK")
                + ".json"
            )
        ).read_text()
    )["A"]
    monitor = json.loads(
        (
            REPORT
            / (
                prefix
                + ("REPEAT_" if repeat else "CONTROL_" if control else "")
                + "MONITOR.json"
            )
        ).read_text()
    )
    result = audit(
        data, monitor, {500: 100} if repeat else {500: 50} if control else EXPECTED
    )
    print(json.dumps(result, indent=2))
    raise SystemExit(
        int(bool(result["shared_issues"] or any(t["issues"] for t in result["tiers"])))
    )
