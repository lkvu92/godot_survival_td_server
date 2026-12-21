"""Run continuous Legend gameplay on 30 accounts alongside 200 then 500 WS."""
import argparse
import hashlib
from pathlib import Path
from c277_p393 import GUARD, gc_sample
from c277_p394_cpu import configure, live, BUNDLE


def run(db, cid, seed, s3, sid, output):
    result = live.execute(
        db, cid, seed, s3, sid, rounds=6, interval=12,
        configure=lambda path: configure(db, path),
        gc_sample=gc_sample, pending_path=output.with_suffix(".pending.json"),
        recover_transport=True, cpu_limit=2, backup_guard=GUARD.read_text(encoding="utf8"),
        fixed_actors=30, tiers=(200, 500),
    )
    result["bundle_sha256"] = hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=live.REPORT.with_name("C277_30_ACTORS.json"))
    output = parser.parse_args().output
    if output.exists() or output.with_suffix(".pending.json").exists():
        raise FileExistsError(output)
    live.bench.EXTENDED = True
    seed = live.catalog()
    with live.store() as (s3, sid):
        live.main(lambda db, cid: run(db, cid, seed, s3, sid, output), output,
                  "30 Legend accounts, 6 x 12s per tier, 200/500 WS, 2 CPUs per Nakama",
                  postgres_args=live.ARGS, labels=("A",))
