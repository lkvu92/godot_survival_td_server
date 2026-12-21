"""Decimal GB. Scenario assumptions, not a production forecast."""
import json, statistics, math
from pathlib import Path
from collections import Counter

R = Path(__file__).resolve().parents[1] / "docs/reports"


def read(name):
    return json.loads((R / ("C277_P01_DAY_" + name + ".json")).read_text())


def rates(mode, energy):
    raw = read(mode)
    summary = read("SUMMARY")[mode]
    samples = []
    for label in "AB":
        metrics = summary[label][str(energy)]["daily"]
        for trial in range(3):
            c = Counter()
            for segment in raw[label]["result"]:
                if segment["day"] != energy // 3 or segment["trial"] != trial:
                    continue
                for name, (n, b, heap, index) in segment["sizes"].items():
                    if name.startswith("ledger_"):
                        name = "ledger"
                    if name not in (
                        "ledger",
                        "resource_operation",
                        "settlement_event_attribution",
                        "match_session",
                        "campaign_wave_observation",
                        "match_checkpoint_policy",
                        "profile_command_receipt",
                    ):
                        continue
                    c[name] += b
                    c[name + "_n"] += n
            assert c["resource_operation_n"] > 0
            c["wal"] = metrics["wal_records"]["median"]
            c["factor"] = max(
                1.5,
                (metrics["log_table_bytes"]["median"] + metrics["log_index_bytes"]["median"])
                / metrics["log_tuple_bytes"]["median"],
            )
            samples.append(c)
    return {k: statistics.median(c[k] for c in samples) for k in sorted(set().union(*samples))}


def model(r, ccu, days, down, hours):
    dau = ccu * 0.25 * 24 / hours

    def hot(n):
        return min(days, n + down)

    pinned = r.get("settlement_event_attribution_n", 0)
    free = r["resource_operation_n"] - pinned
    ops = r["resource_operation"] / r["resource_operation_n"]
    matches = sum(
        r.get(k, 0) for k in ("match_session", "campaign_wave_observation", "match_checkpoint_policy")
    )
    long_lived = (r.get("settlement_event_attribution", 0) + pinned * ops) * days
    led = r["ledger"]
    member = r["ledger_n"] * 620
    logical = (
        long_lived
        + matches * hot(14)
        + r["profile_command_receipt"] * hot(7)
        + (led + member + free * ops) * hot(67)
    )
    keys = free * max(0, days - hot(67)) * 320
    db = 10 + (logical * r["factor"] + keys) * dau / 1e9
    wal = r["wal"] * dau / 1e9
    ssd = (db + 4 + 2 + down * wal) * 1.25
    cold = (
        (matches + r["resource_operation"] + led + r.get("settlement_event_attribution", 0))
        * dau
        / 1e9
        * 0.35
    )
    archive = cold * 1.05 * (days - down + 2 + 7)
    backup = db * 0.5 * 2
    wal_archive = wal * 0.35 * 7
    s3 = archive + backup + wal_archive
    # Four datasets, at least one file each, one manifest per file, 64 MB parts.
    parts = sum(
        math.ceil(b * dau * 0.35 / 64e6)
        for b in (matches, r["resource_operation"], led, r.get("settlement_event_attribution", 0))
    )
    puts = 2 * parts * (days - down)
    return {
        k: round(v, 4)
        for k, v in dict(
            primary_puts=puts,
            verify_gets=puts,
            scan_one_day_gb=cold,
            backlog_gb=down * cold * 1.05,
            dau=dau,
            db=db,
            wal_day=wal,
            ssd=ssd,
            archive=archive,
            backup=backup,
            wal_archive=wal_archive,
            s3=s3,
            ssd_margin=120 - ssd,
            s3_margin=200 - s3,
        ).items()
    }


if __name__ == "__main__":
    inputs = {}
    rows = []
    for energy in (249, 420):
        for mode in ("SWEEP", "MIXED_IO", "FARM"):
            if mode == "MIXED_IO" and energy == 249:
                continue
            r = rates(mode, energy)
            inputs[f"{energy}_{mode}"] = r
            for hours in [2, 12] if mode == "FARM" else [2]:
                for peak in (500, 1000):
                    for day in (30, 90, 365, 730):
                        for down in (0, 1):
                            rows.append(
                                dict(
                                    mode=mode,
                                    energy=energy,
                                    hours=hours,
                                    peak=peak,
                                    day=day,
                                    down=down,
                                    **model(r, peak, day, down, hours),
                                )
                            )
    (R / "C277_P22_CAPACITY.json").write_text(
        json.dumps(dict(inputs=inputs, rows=rows), indent=2) + "\n"
    )
    for row in rows:
        if row["day"] == 730 and row["energy"] == 420 and not row["down"]:
            print(*(row[k] for k in ("mode", "hours", "peak", "ssd", "s3", "ssd_margin", "s3_margin")))
