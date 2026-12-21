"""Sensitivity only. Production baseline untouched. Keep original cold exports, WAL and retention."""
import json
from pathlib import Path

R = Path(__file__).resolve().parents[1] / "docs/reports"


def project(measurement, base):
    rates = base["inputs"]["420_MIXED_IO"]
    tables = measurement["tables"]
    ratio = {name: (t["refs"][1] + t["payload"][1]) / t["control"][1] for name, t in tables.items()}
    rows = []
    for r in base["rows"]:
        if r["mode"] != "MIXED_IO":
            continue
        savings = 0
        for k, limit in [("match_session", 14 + r["down"]), ("settlement_event_attribution", r["day"])]:
            # Allow one day to seal a cohort. DB growth factor copied from baseline.
            savings += rates[k] * (1 - ratio[k]) * max(0, min(limit, r["day"]) - 1)
        db_gb = savings * rates["factor"] * r["dau"] / 1e9
        # Same two backups at 50% each. No credit for reducing archive data or WAL.
        ssd = r["ssd"] - 1.25 * db_gb
        s3 = r["s3"] - db_gb
        rows.append(
            dict(
                peak=r["peak"],
                day=r["day"],
                down=r["down"],
                ssd=round(ssd, 3),
                s3=round(s3, 3),
                ssd_margin=round(120 - ssd, 3),
                s3_margin=round(200 - s3, 3),
            )
        )
    return dict(
        note="Illustrative only. Constant disk factor, 1 day before sealing, no extra maintenance WAL or migration space included.",
        ratio=ratio,
        rows=rows,
    )


if __name__ == "__main__":
    base = json.loads((R / "C277_P22_CAPACITY.json").read_text())
    measurement = json.loads((R / "C277_KEYED_REPLAY.json").read_text())["A"]["result"]
    result = project(measurement, base)
    (R / "C277_KEYED_CAPACITY.json").write_text(json.dumps(result, indent=2) + "\n")
    print([r for r in result["rows"] if r["day"] == 730])
