"""P3.8.1 timings in disposable copies only. Supply a compiled JS bundle for comparison."""
import argparse
import asyncio
import json
import sys
from statistics import median
import shutil
from pathlib import Path
import c277_p37 as bench

PARTS = (
    "economyMatchStartBegin",
    "prepareStageStart",
    "progressionReconcileCampaignUnlocks",
    "progressionReconcileArcModes",
    "progressionArcModeAllowed",
    "talismanCreateStageRun",
    "hdBattleSnapshot",
    "getActiveRemoteConfig",
    "campaignWaveSkillIds",
)


def instrument(path, bundle):
    if bundle:
        for name in ("build/index.js", "modules/build/index.js"):
            shutil.copyfile(bundle, path / name)
    bench.instrument(path, PARTS)


def summarize(path):
    report = json.loads(path.read_text(encoding="utf8"))
    runs = report["A"]["result"]
    if len(runs) != 14:
        raise ValueError("incomplete run")
    totals = {}
    for n in (500, 1000):
        rows = [r for r in runs if r["ccu"] == n]
        if [r["trial"] for r in rows] != list(range(7)):
            raise ValueError("missing trials")
        for r in rows:
            games = 12 if n == 500 else 24
            if (
                r["errors"]
                or r["background_ok"] != n
                or r["games_ok"] != games
                or any(
                    r["rpc"][op]["n"] != games
                    for op in ("start_stage", "settlement_retry", "award_stage_progression")
                )
            ):
                raise ValueError("incomplete gameplay")
        times = {
            op: median(r["rpc"][op]["p95_ms"] for r in rows)
            for op in (
                "start_stage",
                "economyCampaignPrepareStart",
                "economyCampaignSnapshot",
                "prepareStageStart",
                "talismanCreateStageRun",
                "economyMatchStartCommit",
                "award_stage_progression",
                "settlement_retry",
            )
        }
        totals[n] = dict(
            p95_ms=times,
            under_500=sum(r["rpc"]["start_stage"]["p95_ms"] < 500 for r in rows),
            cpu_s=round(sum(m["cpu_ns"] for r in rows for m in r["metrics"]) / 1e9, 2),
            wal_mb=round(sum(r["wal_bytes"] for r in rows) / 1e6, 2),
        )
    return dict(
        runtime=report["A"]["runtime"],
        image=report["image"],
        catalog=report["A"]["catalog"],
        schema=report["schema_sha256"],
        levels=totals,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", type=Path)
    parser.add_argument("--output", type=Path, help="New report path. Existing results are preserved.")
    parser.add_argument("--compare", nargs=2, type=Path, metavar=("BEFORE", "AFTER"))
    args = parser.parse_args()
    if args.compare:
        first, second = map(summarize, args.compare)
        if first["image"] != second["image"]:
            parser.error("different PostgreSQL images")
        if first["catalog"] != second["catalog"] or first["schema"] != second["schema"]:
            print(
                "Raw dump hashes differ. pg_dump includes random restrict keys. "
                "Identical schema/catalog contents cannot be certified.",
                file=sys.stderr,
            )
        print(json.dumps([first["levels"], second["levels"]], indent=2))
        raise SystemExit(0)
    if not args.output or args.output.exists():
        parser.error("supply --output with a new report path")
    bench.EXTENDED = True
    seed = bench.catalog()
    bench.main(
        lambda db, cid: bench.probe(
            db,
            cid,
            seed,
            lambda *a: asyncio.run(bench.run(*a)),
            True,
            lambda path: instrument(path, args.bundle),
        ),
        args.output,
        "Direct loopback P3.7 profile with nested timings, 500/1000 background WS, 12/24 Legend actors",
        labels=("A",),
    )
