"""Repeat every P3.10 scenario with P3.11 key sizing and measured backup ratios."""
import json
from c277_p310_capacity import ROOT, read, simulate, summarize, calibrate, MONTHS


def project():
    base = read("P310_CAPACITY")
    run = read("P311_BLOCK")["A"]
    evidence = run["result"]
    if (
        run["runtime"] != base["runtime"]
        or not evidence["dr"]["verified"]
        or not evidence["dr"]["incremental_label"]
        or not evidence["dr"]["full_balance_operation_ledger_check"]
        or not evidence["cold"]["verified"]
        or evidence["cold"]["files"] != 63
        or evidence["archiver"][1]
        or not evidence["archiver"][0]
        or any(d["history_files"] != d["chain"] for d in evidence["days"])
    ):
        raise RuntimeError("incomplete DR or history evidence")
    lifecycle = read("P311_LIFECYCLE")
    retired = read("P311_RETIRE")["checks"]
    if (
        not lifecycle["retained_wal_verified"]
        or not lifecycle["expired_marker_removed"]
        or len(retired) != 8
        or any(c["status"] != "PASS" for c in retired)
    ):
        raise RuntimeError("retention evidence missing")
    sample = calibrate(evidence["days"])
    keys = read("P311_KEYS")
    per_key = keys["compact"] / keys["rows"]
    profiles = base["profiles"].copy()
    profiles["block_clone"] = sample
    profiles["block_planning"] = dict(
        full=0.5, incr=sample["incr"], wal=max(0.35, sample["wal"])
    )
    profiles["metadata_stress"] = dict(
        full=0.5, incr=sample["incr_with_metadata"], wal=max(0.35, sample["wal"])
    )
    rows = []
    for source in base["rows"]:
        spec = {
            k: source[k]
            for k in ("mode", "peak", "eligible", "hours", "down", "profile")
        }
        path = simulate(
            base["rates"][spec["mode"]],
            spec["peak"],
            spec["hours"],
            spec["eligible"],
            spec["down"],
            profiles[spec["profile"]],
            base["wal_per_attribution_pair"],
            key_bytes=per_key,
        )
        summary = summarize(path)
        # Retain calendar checkpoints and peak margins, with other days reproducible from inputs.
        summary["months"] = [summary["months"][m - 1] for m in (1, 12, 24)]
        rows.append(dict(**spec, **summary))
    return dict(
        runtime=run["runtime"],
        days=MONTHS[-1],
        key_bytes=per_key,
        profiles=profiles,
        rows=rows,
    )


if __name__ == "__main__":
    result = project()
    (ROOT / "C277_P311_CAPACITY.json").write_text(
        json.dumps(result, indent=2, sort_keys=True) + "\n"
    )
    print(result["profiles"]["block_clone"])
    for r in result["rows"]:
        if r["mode"] == "mixed" and r["profile"] == "block_planning":
            m = r["months"][-1]
            print(r["peak"], r["eligible"], r["down"], m["ssd"], m["peak_s3"])
