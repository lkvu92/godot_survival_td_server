"""Isolate attribution retirement from all other experimental optimizations."""
import json
import statistics
from pathlib import Path

R = Path(__file__).resolve().parents[1] / "docs/reports"


def project(base, samples):
    inputs = base["inputs"]["420_MIXED_IO"]
    count = inputs["settlement_event_attribution_n"]
    # Existing P2.2 already budgets attribution in the cold archive. Don't add it twice.
    removed = (
        inputs["settlement_event_attribution"]
        + count * inputs["resource_operation"] / inputs["resource_operation_n"]
    )
    wal_per_pair = statistics.median(s["after"]["wal"] / s["after"]["removed"] for s in samples)
    rows = []
    for r in base["rows"]:
        if r["mode"] != "MIXED_IO":
            continue
        days = max(0, r["day"] - 67 - r["down"])
        for fraction in (0.5, 1.0):
            # Keep 320 B/operation for the retired key including index, 8 KiB per archive day.
            saved = (
                ((removed * inputs["factor"] - 320 * count) * fraction * r["dau"] - 8192) * days / 1e9
            )
            wal = wal_per_pair * count * r["dau"] * fraction / 1e9 if days else 0
            ssd = r["ssd"] - 1.25 * saved
            s3 = r["s3"] - saved + wal * 0.35 * min(7, days)
            rows.append(
                dict(
                    peak=r["peak"],
                    day=r["day"],
                    worker_down_days=r["down"],
                    eligible_fraction=fraction,
                    ssd=round(ssd, 3),
                    s3=round(s3, 3),
                    ssd_margin=round(120 - ssd, 3),
                    s3_margin=round(200 - s3, 3),
                )
            )
    return dict(wal_bytes_per_pair=wal_per_pair, scenarios=rows)


if __name__ == "__main__":
    data = project(
        json.loads((R / "C277_P22_CAPACITY.json").read_text()),
        json.loads((R / "C277_P31.json").read_text()),
    )
    (R / "C277_P31_CAPACITY.json").write_text(json.dumps(data, indent=2) + "\n")
    print([r for r in data["scenarios"] if r["day"] == 730])
