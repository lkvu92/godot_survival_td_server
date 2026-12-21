"""Aggregate measured windows only. Keep physical allocations separate from tuple bytes."""
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "docs/reports"


def stats(values):
    ordered = sorted(values)
    return dict(
        n=len(values),
        minimum=min(values),
        median=statistics.median(values),
        p95=ordered[math.ceil(0.95 * len(values)) - 1],
        p99=ordered[math.ceil(0.99 * len(values)) - 1],
        maximum=max(values),
    )


def summarize(report):
    days = defaultdict(lambda: defaultdict(float))
    latencies = defaultdict(list)
    for row in report:
        day = days[row["day"], row["trial"]]
        for name, (count, tuples, table, index) in row["sizes"].items():
            if name == "storage":
                day["storage_tuple_bytes"] += tuples
            else:
                day["log_rows"] += count
                day["log_tuple_bytes"] += tuples
                day["log_table_bytes"] += table
                day["log_index_bytes"] += index
                if name == "profile_command_receipt":
                    day["receipt_bytes"] += tuples
        if "elapsed_s" in row:
            day["seconds"] += row["elapsed_s"]
            day["rpc_count"] += sum(len(m) for m in row["matches"]) + 4 * len(row["batches"])
        for phase, value in row.get("gross", {}).items():
            day[phase] += value
        for match in row["matches"]:
            for phase, ms in match.items():
                latencies[row["day"], "campaign_" + phase].append(ms)
        for batch in row["batches"]:
            for phase, ms in batch.items():
                if phase.endswith("_ms"):
                    latencies[row["day"], "sweep_" + phase[:-3]].append(ms)
    result = {}
    for n in sorted(set(k[0] for k in days)):
        trials = [v for (day, _), v in days.items() if day == n]
        for trial in trials:
            if trial.get("seconds"):
                trial["requests_per_second"] = trial["rpc_count"] / trial["seconds"]
        result[str(n * 3)] = dict(
            daily={k: stats([t.get(k, 0) for t in trials]) for k in set().union(*trials)},
            latency_ms={k: stats(values) for (d, k), values in latencies.items() if d == n},
        )
    return result


def traces(suffix=""):
    groups = defaultdict(list)
    for key in ("DAY_TRACE", "ASSETS_WAL"):
        data = json.loads((ROOT / f"C277_P01_{key}{suffix}.json").read_text(encoding="utf8"))
        for label in "AB":
            for trial in data[label]["result"]:
                if key == "DAY_TRACE":
                    seen = set()
                    for event in trial["windows"]:
                        name = event["name"]
                        groups[label, name, "retry" if name in seen else "first"].append(event)
                        seen.add(name)
                else:
                    for measurement in trial["measures"]:
                        for i, event in enumerate(measurement["windows"]):
                            phase = "retry" if i >= measurement["pages"] else "first"
                            groups[label, measurement["rpc"], phase].append(event)
    results = {}
    for (label, name, phase), events in sorted(groups.items()):
        same = sum(
            all(event[w]["records"] == event[w]["wal_bytes"] for w in ("gross", "idle"))
            for event in events
        )
        results[f"{label}/{name}/{phase}"] = dict(
            n=len(events),
            stat_wal_agrees=same,
            latency_ms=stats([e["ms"] for e in events]),
            net={key: stats([e["net"][key] for e in events]) for key in events[0]["net"]},
        )
    return results


if __name__ == "__main__":
    summary = {}
    for mode in ("SWEEP", "MIXED", "FARM", "MIXED_IO"):
        path = ROOT / f"C277_P01_DAY_{mode}.json"
        if path.exists():
            dataset = json.loads(path.read_text(encoding="utf8"))
            summary[mode] = {label: summarize(dataset[label]["result"]) for label in "AB"}
            for label in "AB":
                for budget, case in summary[mode][label].items():
                    print(
                        mode,
                        label,
                        budget,
                        [
                            case["daily"][k]["median"]
                            for k in (
                                "log_tuple_bytes",
                                "receipt_bytes",
                                "log_table_bytes",
                                "log_index_bytes",
                            )
                        ],
                    )
    (ROOT / "C277_P01_DAY_SUMMARY.json").write_text(
        json.dumps(summary, sort_keys=True, indent=2) + "\n", encoding="utf8"
    )
    for suffix in ("", "_FLUSH"):
        if not all((ROOT / f"C277_P01_{k}{suffix}.json").exists() for k in ("DAY_TRACE", "ASSETS_WAL")):
            continue
        groups = traces(suffix)
        print(
            "WAL matched",
            sum(g["stat_wal_agrees"] for g in groups.values()),
            "of",
            sum(g["n"] for g in groups.values()),
        )
        (ROOT / f"C277_P01_TRACE_SUMMARY{suffix}.json").write_text(
            json.dumps(groups, indent=2) + "\n", encoding="utf8"
        )
