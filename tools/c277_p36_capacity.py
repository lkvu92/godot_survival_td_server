"""P3.6 offline decimal-GB projections. Never writes to PostgreSQL or S3."""
import json
from pathlib import Path

REPORTS = Path(__file__).resolve().parents[1] / "docs/reports"


def budget(db, wal_day, cold, down, full_ratio=0.5, incr_ratio=0.05, version_days=7):
    # Weekly full, 6 daily incrementals, two full chains. Allow one full in progress.
    # Versioning may retain expired chains. Allow one extra day for lifecycle processing.
    if min(db, wal_day, cold, down, version_days) < 0 or not (
        0 < full_ratio <= 1 and 0 <= incr_ratio <= 1
    ):
        raise ValueError("invalid capacity assumptions")
    import math

    stale = math.ceil(version_days / 7) if version_days else 0
    full = db * full_ratio
    copies = 3 + stale
    incremental = full * incr_ratio * 6 * (2 + stale)
    wal_archive = wal_day * 0.35 * (14 + version_days + 1)
    backup = full * copies + incremental
    # Replace the 4 GB WAL allowance of P2.2 with the production 10 GiB setting.
    ssd = (db + 10 * 2**30 / 1e9 + 2 + down * wal_day) * 1.25
    s3 = cold + backup + wal_archive
    return dict(
        ssd=round(ssd, 2),
        s3=round(s3, 2),
        backup=round(backup, 2),
        wal_archive=round(wal_archive, 2),
        cold=round(cold, 2),
        ssd_margin=round(120 - ssd, 2),
        s3_margin=round(200 - s3, 2),
        fits=ssd <= 120 and s3 <= 200,
    )


def project(base, retired):
    rates = base["inputs"]["420_MIXED_IO"]
    for row in base["rows"]:
        if row["mode"] != "MIXED_IO" or row["day"] != 730:
            continue
        for fraction in (0, 0.5, 1):
            db = row["db"]
            if fraction:
                scenario = next(
                    s
                    for s in retired["scenarios"]
                    if s["peak"] == row["peak"]
                    and s["day"] == 730
                    and s["worker_down_days"] == row["down"]
                    and s["eligible_fraction"] == fraction
                )
                db -= (row["ssd"] - scenario["ssd"]) / 1.25
            wal = (
                row["wal_day"]
                + fraction
                * row["dau"]
                * rates["settlement_event_attribution_n"]
                * retired["wal_bytes_per_pair"]
                / 1e9
            )
            for ratio in (0.05, 1.0):
                yield dict(
                    peak=row["peak"],
                    down=row["down"],
                    retired=fraction,
                    incr_ratio=ratio,
                    db=round(db, 2),
                    wal_day=round(wal, 3),
                    **budget(db, wal, row["archive"] + row["backlog_gb"], row["down"], incr_ratio=ratio)
                )


if __name__ == "__main__":
    rows = list(
        project(
            *(
                json.loads((REPORTS / name).read_text())
                for name in ("C277_P22_CAPACITY.json", "C277_P31_CAPACITY.json")
            )
        )
    )
    (REPORTS / "C277_P36_CAPACITY.json").write_text(json.dumps(rows, indent=2) + "\n")
    for row in rows:
        if not row["down"] and row["retired"] != 0.5:
            print(
                *(
                    row[k]
                    for k in (
                        "peak",
                        "retired",
                        "incr_ratio",
                        "db",
                        "ssd",
                        "s3",
                        "backup",
                        "wal_archive",
                        "cold",
                    )
                )
            )
