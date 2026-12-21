"""Measure per-player days on current runtime and schema, isolated from P0.1 evidence."""
import argparse
from types import SimpleNamespace
import c277_p01_daily as daily
from c277_p395 import live, configure, mock_seed
from c277_p310_cycle import OUT

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--sensitivity", action="store_true")
    sensitivity = parser.parse_args().sensitivity
    daily.args = SimpleNamespace(io=False)
    daily.mode = "mixed"
    daily.scenarios = (
        [(140, 2), (140, 5), (140, 10)]
        if sensitivity
        else [(140, 0), (140, 20), (140, 140)]
    )
    daily.repeats = 3 if sensitivity else 2
    seed = mock_seed()

    def run(db, cid):
        return live.probe(
            db,
            cid,
            seed,
            daily.sweep,
            instrument=lambda path: configure(db, path, raw=True),
            prewarm_stage=live.bench.STAGE,
            pooled=True,
        )

    live.main(
        run,
        OUT.with_name(
            "C277_P310_SHARE.json" if sensitivity else "C277_P310_DAILY.json"
        ),
        "420 stamina, scenarios="
        + str(daily.scenarios)
        + ", trials="
        + str(daily.repeats),
        (
            "-c",
            "wal_compression=lz4",
            "-c",
            "checkpoint_timeout=900",
            "-c",
            "autovacuum=off",
        ),
        ("A",),
    )
