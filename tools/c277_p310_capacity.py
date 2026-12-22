"""P3.10: 24 calendar months of end-of-day snapshots plus pre-expire peaks. Decimal GB."""
from datetime import date
from collections import Counter
from pathlib import Path
import json
from statistics import median

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"
GB = 10**9
START = date(2026, 12, 27)  # First Sunday of the weekly backup schedule.
MONTHS = [
    (
        date(
            START.year + (START.month - 1 + i) // 12,
            (START.month - 1 + i) % 12 + 1,
            START.day,
        )
        - START
    ).days
    for i in range(1, 25)
]


def read(name):
    return json.loads((ROOT / f"C277_{name}.json").read_text(encoding="utf8"))


def rates(samples, share=False):
    trials = []
    for sample in samples:
        if not trials or trials[-1]["rounds"] == 140:
            trials.append(Counter())
        c = trials[-1]
        c["rounds"] += sample["rounds"]
        c["manual"] += len(sample["matches"])
        c["wal"] += sample["gross"]["wal_records"]
        for table, (n, b, heap, idx) in sample["sizes"].items():
            # Reusable content packs and mutable player state belong in the DB base,
            # not a fresh copy per player per day.
            if table in (
                "storage",
                "campaign_wave_pack_catalog",
                "snapshot_pack_catalog",
            ):
                continue
            if table.startswith("ledger_"):
                table = "ledger"
            c[table] += b
            c[table + "_n"] += n
            c["physical"] += heap + idx
            c["logical"] += b
    repeats = 3 if share else 2
    if len(trials) != 3 * repeats or any(t["rounds"] != 140 for t in trials):
        raise ValueError("incomplete day")
    out = {}
    groups = (
        [(2, "manual2"), (5, "manual5"), (10, "manual10")]
        if share
        else [(0, "sweep"), (20, "mixed"), (140, "manual")]
    )
    for manual, label in groups:
        pair = [t for t in trials if t["manual"] == manual]
        if len(pair) != repeats:
            raise ValueError("missing repeat")
        values = {k: median(t[k] for t in pair) for k in set().union(*pair)}
        values["factor"] = max(1.5, values["physical"] / values["logical"])
        out[label] = values
    return out


def calibrate(days):
    full, inc, wal, repo_inc = [], [], [], []
    for i, d in enumerate(days):
        if d["day"] != i or d["chain"] != min(i // 7, 1) * 7 + i % 7 + 1:
            raise ValueError("invalid chain")
        if i % 7 == 0:
            current = d["backup"]["bytes"]
            full.append(current / d["db"])
        else:
            inc.append(d["backup"]["bytes"] / current)
            previous = days[i - 1]
            repo_inc.append(
                (
                    (d["repo"] - d["wal_repo"])
                    - (previous["repo"] - previous["wal_repo"])
                )
                / current
            )
            wal.append((d["wal_repo"] - days[i - 1]["wal_repo"]) / d["wal"])
    if len(full) != 4 or len(inc) != 18 or len(days) != 22:
        raise ValueError("incomplete calibration")
    return dict(
        full=median(full),
        incr=median(inc),
        wal=median(wal),
        incr_with_metadata=median(repo_inc),
        incr_range=[min(inc), max(inc)],
        full_range=[min(full), max(full)],
    )


def simulate(r, peak, hours, eligible, down, ratios, wal_pair, days=MONTHS[-1], *, key_bytes=320):
    dau = peak * 0.25 * 24 / hours
    scale = dau / GB
    pinned = r.get("settlement_event_attribution_n", 0)
    op = r["resource_operation"] / r["resource_operation_n"]
    attr = r.get("settlement_event_attribution", 0)
    matches = sum(
        r.get(k, 0)
        for k in (
            "match_session",
            "campaign_wave_observation",
            "match_checkpoint_policy",
        )
    )
    ledger = r["ledger"]
    receipt = r["profile_command_receipt"]
    volume = matches + ledger + attr + r["resource_operation"]
    extra = max(0, r["logical"] - volume - receipt)
    cold_day = volume * scale * 0.35 * 1.05
    chains = []
    versions = []
    path = []
    high = 0
    version_window = ratios.get("version_window", 8)
    full_interval = ratios.get("full_interval", 7)
    for d in range(1, days + 1):
        # A recovery-day stress envelope at each date, not a continuous outage.
        old = max(0, d - 67 - down)
        sticky = (attr + pinned * op) * (1 - eligible)
        rolling = ledger + 620 * r["ledger_n"] + r["resource_operation"] + attr - sticky
        logical = (
            receipt * min(d, 7 + down)
            + matches * min(d, 14 + down)
            + rolling * (d - old)
            + (sticky + extra) * d
        )
        keys = (r["resource_operation_n"] - pinned * (1 - eligible)) * key_bytes * old
        db = 10 + (logical * r["factor"] + keys) * scale + old * 8192 / GB
        wal = (r["wal"] + (eligible * pinned * wal_pair if old else 0)) * scale
        ssd = (db + 10 * 2**30 / GB + 2 + down * wal) * 1.25
        versions = [(expiry, size) for expiry, size in versions if expiry > d]
        if (d - 1) % full_interval == 0:
            chains.append([db * ratios["full"], ratios.get("full_metadata_bytes", 0) / GB])
        else:
            chains[-1][1] += chains[-1][0] * ratios["incr"]
            chains[-1][1] += ratios.get("incr_metadata_bytes", 0) / GB
        # Include the new full before expiry, and a day of lifecycle lag.
        if len(chains) > 2:
            versions.append((d + version_window, sum(chains.pop(0))))
        backup = sum(sum(c) for c in chains)
        stale = sum(size for _, size in versions)
        archive = cold_day * (d + min(d, 9))
        wal_archive = wal * ratios["wal"] * min(d, 2 * full_interval + version_window)
        s3 = archive + backup + stale + wal_archive
        high = max(high, s3)
        path.append(
            dict(
                day=d,
                dau=dau,
                db=db,
                ssd=ssd,
                wal_day=wal,
                backup=backup,
                old_versions=stale,
                wal_archive=wal_archive,
                cold=archive,
                s3=s3,
                backlog=down * cold_day,
                ssd_margin=120 - ssd,
                s3_margin=200 - s3,
                peak_s3=high,
            )
        )
    return path


def summarize(path):
    def first(k, limit):
        return next((x["day"] for x in path if x[k] > limit), None)

    def row(d):
        return {k: round(v, 4) for k, v in path[d - 1].items()}

    return dict(
        ssd_exceed=first("ssd", 120),
        s3_exceed=first("s3", 200),
        ssd_warning=first("ssd", 96),
        s3_warning=first("s3", 160),
        peak_day=max(path, key=lambda r: r["s3"])["day"],
        fits=first("ssd", 120) is None and first("s3", 200) is None,
        peak_s3_margin=round(200 - path[-1]["peak_s3"], 4),
        months=[row(d) for d in MONTHS],
    )


def main():
    cycle = read("P310_CYCLE")["A"]
    daily = read("P310_DAILY")["A"]
    assert cycle["runtime"] == daily["runtime"]
    info = cycle["result"]
    assert (
        info["dr"]["verified"] and info["cold"]["verified"] and info["archiver"][1] == 0
    )
    values = rates(daily["result"])
    sample = calibrate(info["days"])
    profiles = {
        "clone": sample,
        "planning": dict(full=0.5, incr=sample["incr"], wal=max(0.35, sample["wal"])),
        "stress": dict(full=0.5, incr=1, wal=1),
    }
    profiles["unexpired_versions"] = dict(profiles["planning"], version_window=MONTHS[-1])
    profiles["metadata_stress"] = dict(
        full=0.5, incr=sample["incr_with_metadata"], wal=max(0.35, sample["wal"])
    )
    block = read("P310_BLOCK")["A"]
    assert block["runtime"] == daily["runtime"] and block["result"]["dr"]["verified"]
    profiles["block_clone"] = calibrate(block["result"]["days"])
    profiles["block_planning"] = dict(
        full=0.5,
        incr=profiles["block_clone"]["incr"],
        wal=max(0.35, profiles["block_clone"]["wal"]),
    )
    share = read("P310_SHARE")["A"]
    assert share["runtime"] == daily["runtime"]
    values.update(rates(share["result"], True))
    wal_pair = read("P31_CAPACITY")["wal_bytes_per_pair"]
    rows = []
    for name, r in values.items():
        for peak in (200, 500, 1000):
            for eligible in (
                [0, 0.5, 1] if name == "mixed" else [0, 1] if name != "sweep" else [0]
            ):
                for profile, ratio in profiles.items():
                    for down in (0, 1):
                        hours = 12 if name == "manual" else 2
                        path = simulate(r, peak, hours, eligible, down, ratio, wal_pair)
                        rows.append(
                            dict(
                                mode=name,
                                peak=peak,
                                hours=hours,
                                eligible=eligible,
                                profile=profile,
                                down=down,
                                **summarize(path),
                            )
                        )
    # Compare the same high-water day with actual storage limits.
    out = dict(
        start=START.isoformat(),
        days=MONTHS[-1],
        runtime=cycle["runtime"],
        rates=values,
        profiles=profiles,
        wal_per_attribution_pair=wal_pair,
        rows=rows,
    )
    (ROOT / "C277_P310_CAPACITY.json").write_text(
        json.dumps(out, indent=2, sort_keys=True) + "\n"
    )
    print(sample)
    for x in rows:
        if x["profile"] == "planning" and not x["down"]:
            end = x["months"][-1]
            print(
                x["mode"],
                x["peak"],
                x["eligible"],
                end["ssd"],
                end["peak_s3"],
                x["fits"],
            )


if __name__ == "__main__":
    main()
