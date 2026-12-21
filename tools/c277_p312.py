"""15 minute stepped soak. All mutations confined to disposable catalog clones."""
import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from c277_p395 import live, GUARD, configure, mock_seed, gc_sample

OUT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P312_SOAK.json"
actors = {200: 30, 500: 100, 1000: 100}
timeline = {}


class Soak:
    actors = actors

    @staticmethod
    def checkpoint(ws, windows):
        timeline[ws] = windows
        OUT.with_suffix(".windows.json").write_text(json.dumps(timeline, indent=2))

    @staticmethod
    def snapshot(containers, previous, elapsed):
        def sample(cid):
            return list(
                map(
                    int,
                    live.docker(
                        "exec",
                        cid,
                        "cat",
                        "/sys/fs/cgroup/cpuacct/cpuacct.usage",
                        "/sys/fs/cgroup/memory/memory.usage_in_bytes",
                        "/sys/fs/cgroup/memory/memory.max_usage_in_bytes",
                        "/sys/fs/cgroup/memory/memory.failcnt",
                        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
                        "/sys/fs/cgroup/cpu/cpu.cfs_quota_us",
                        "/sys/fs/cgroup/cpu/cpu.cfs_period_us",
                    ).split(),
                )
            )

        with ThreadPoolExecutor(3) as pool:
            raw = list(pool.map(sample, containers))
        return dict(
            raw=raw,
            cores=[(b[0] - a[0]) / 1e9 / elapsed for a, b in zip(previous, raw)],
        )


def main():
    if OUT.exists():
        raise FileExistsError(OUT)
    live.bench.EXTENDED = True
    seed = mock_seed()
    with live.store() as (s3, sid):

        def run(db, cid):
            live.docker(
                "update", "--cpus", "4", "--memory", "6g", "--memory-swap", "6g", cid
            )
            return live.execute(
                db,
                cid,
                seed,
                s3,
                sid,
                rounds=25,
                interval=12,
                configure=lambda path: configure(db, path, raw=True),
                gc_sample=gc_sample,
                pending_path=OUT.with_suffix(".pending.json"),
                keep_pending=True,
                recover_transport=True,
                cpu_limit=2,
                backup_guard=GUARD.read_text(encoding="utf8"),
                dedicated=True,
                memory_limit="2600m",
                go_memory="1800MiB",
                pooled=True,
                fixed_actors=max(actors.values()),
                tiers=tuple(actors),
                soak=Soak,
            )

        live.main(
            run,
            OUT,
            f"P3.12 25 rounds x 12 seconds per tier {actors}, block, extra archive days={getattr(Soak,'backlog_days',0)}",
            postgres_args=(
                *live.ARGS,
                "-c",
                "shared_buffers=2GB",
                "-c",
                "work_mem=8MB",
                "-c",
                "effective_cache_size=4GB",
                "-c",
                "max_connections=150",
            ),
            labels=("A",),
        )
    OUT.with_suffix(".pending.json").unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--control",
        action="store_true",
        help="500 WS / 50 players with four additional pending S3 days",
    )
    parser.add_argument(
        "--repeat",
        action="store_true",
        help="500 WS / 100 players under the same backlog as control",
    )
    args = parser.parse_args()
    if args.repeat and args.control:
        parser.error("Choose one workload")
    if args.repeat:
        OUT = OUT.with_name("C277_P312_REPEAT.json")
        actors = {500: 100}
        Soak.actors = actors
        Soak.backlog_days = 4
    if args.control:
        OUT = OUT.with_name("C277_P312_CONTROL.json")
        actors = {500: 50}
        Soak.actors = actors
        Soak.backlog_days = 4
    main()
