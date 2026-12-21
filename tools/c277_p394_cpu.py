"""Explicit, time-bounded host saturation against disposable C277 services only."""
import argparse, asyncio, hashlib, os, subprocess, sys, time
from pathlib import Path
import psutil
from c277_p393 import live, GUARD, BUNDLE, PACK, COMMAND, ROADMAP, CARDS, trace

bench = live.bench
CLOCK = time.monotonic
WORKER = """import os,sys,time
if os.name!='nt': os.nice(19)
end=float(sys.argv[1])
x=1
while time.monotonic()<end:
 for _ in range(4096): x=(x*17+1)%65537
"""


async def pressure(n, actors, urls, sockets, background, containers, db):
    users = actors[: 12 if n == 500 else 24]
    times, errors, retries, samples, workers = [], [], [], [], []
    before = db.execute(
        "select count(*) from log_economy.match_session where status='settled'"
    ).fetchone()[0]
    base = psutil.cpu_percent(interval=1)
    start = CLOCK()
    deadline = start + 30
    flags = (
        (subprocess.IDLE_PRIORITY_CLASS | subprocess.CREATE_NO_WINDOW)
        if os.name == "nt"
        else 0
    )

    async def at(t):
        await asyncio.sleep(max(0, start + t - CLOCK()))

    async def monitor():
        psutil.cpu_percent()
        for tick in range(1, 31):
            await at(tick)
            samples.append([round(CLOCK() - start, 2), psutil.cpu_percent()])

    async def games(i, user):
        done = 0
        for j in range(2):
            await at(3 + j * 12 + i * 10 / len(users))
            try:
                await asyncio.to_thread(
                    bench.play,
                    db,
                    urls[i % 2],
                    user,
                    f"cpu_{n}_{j}_{i}",
                    times,
                    retries,
                )
                done += 1
            except Exception as exc:
                errors.append(
                    str(exc)
                    if type(exc) == RuntimeError and str(exc).isidentifier()
                    else type(exc).__name__
                )
        return done

    async def ping(i, item):
        await at(3)
        try:
            return await background(i, item, n + 1)
        except Exception:
            return None

    async def guard():
        await at(4)
        # Use the deployment guard unchanged. Help is harmless if admitted.
        cmd = [
            "docker",
            "exec",
            "--user",
            "postgres",
            containers[0],
            "sh",
            "-ec",
            GUARD.read_text(encoding="utf8"),
            "guard",
            "defer",
            "help",
            "backup",
        ]
        proc = await asyncio.to_thread(
            subprocess.run, cmd, capture_output=True, timeout=45
        )
        return dict(
            exit=proc.returncode,
            deferred=proc.returncode == 75 and b"BACKUP_DEFER_CPU" in proc.stderr,
        )

    try:
        for i in range(min(32, os.cpu_count() or 1)):
            workers.append(
                subprocess.Popen(
                    [sys.executable, "-S", "-c", WORKER, str(deadline)],
                    creationflags=flags,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            )
        _, gate, results, replies = await asyncio.gather(
            monitor(),
            guard(),
            asyncio.gather(*(games(i, u) for i, u in enumerate(users))),
            asyncio.gather(*(ping(i, item) for i, item in enumerate(sockets))),
        )
    finally:
        for proc in workers:
            if proc.poll() is None:
                proc.terminate()
            proc.wait()
    end = CLOCK() - start
    accepted = (
        db.execute(
            "select count(*) from log_economy.match_session where status='settled'"
        ).fetchone()[0]
        - before
    )
    print(
        n,
        sum(results),
        accepted,
        gate,
        round(sum(x[1] for x in samples) / len(samples), 1),
        flush=True,
    )
    return dict(
        ws=n,
        actors=len(users),
        cpu_before=base,
        samples=samples,
        workers=len(workers),
        seconds=end,
        guard=gate,
        background_ok=sum(bool(r) for r in replies),
        games=sum(results),
        accepted=accepted,
        errors=errors,
        retries=retries,
        rpc={
            k: bench.summary([v for key, v in times if key == k])
            for k in sorted(set(k for k, v in times))
        },
    )


def configure(db, path, raw=False):
    guard = PACK.parents[1] / "migrations/372_sweep_daily_progress_guard.sql"
    for file in (guard, PACK, COMMAND, ROADMAP, CARDS):
        db.execute(file.read_text(encoding="utf8"))
    if raw:
        for name in ("build/index.js", "modules/build/index.js"):
            (path / name).write_bytes(BUNDLE.read_bytes())
    else:
        trace(path, BUNDLE)


def run(db, cid, seed):
    async def stage(*args):
        return await pressure(*args, db)

    result = live.probe(
        db,
        cid,
        seed,
        lambda *args: asyncio.run(bench.run(*args, continuous=stage, interval=10)),
        True,
        lambda path: configure(db, path),
        prewarm_stage=bench.STAGE,
        cpu_limit=2,
    )
    result["bundle_sha256"] = hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--saturate-host",
        action="store_true",
        required=True,
        help="Occupy idle CPU for two 30s windows",
    )
    parser.add_argument(
        "--output", type=Path, default=live.REPORT.with_name("C277_P394_CPU.json")
    )
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    bench.EXTENDED = True
    seed = live.catalog()
    live.main(
        lambda db, cid: run(db, cid, seed),
        args.output,
        "P394: idle priority host load, 30s per tier, 2 CPUs per Nakama",
        labels=("A",),
    )
