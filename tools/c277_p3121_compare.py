"""Print comparable P3.12.1 trial metrics without altering the evidence files."""
import json
import math
import statistics
import sys
from pathlib import Path

KEYS = (
    "start_stage", "award_stage_progression", "settlement_retry",
    "start_stage.to_js", "start_stage.js", "award_stage_progression.to_js",
    "award_stage_progression.js", "award.sqlMs", "award.readMs",
    "award.commitMs", "award.writePlayerLeaderboardRecords",
    "award.writeStageRunLeaderboardRecords",
)

for name in sys.argv[1:]:
    data = json.loads(Path(name).read_text(encoding="utf8"))["A"]
    trial = data["result"][0]
    rpc = trial["rpc"]
    print(name)
    print({key: trial[key] for key in ("seconds", "games", "accepted", "errors", "host_cpu")})
    print({key: round(rpc[key]["p95_ms"], 2) for key in KEYS if key in rpc})
    print("container_cores", [round(row["cores"], 3) for row in trial["pg_nodes_s3"]])
    if "vm_wait_ms" in data:
        print("vm_wait_ms", {
            key: dict(n=len(values), p50=round(statistics.median(values), 2),
                p95=round(sorted(values)[math.ceil(.95 * len(values)) - 1], 2),
                p99=round(sorted(values)[math.ceil(.99 * len(values)) - 1], 2))
            for key, values in data["vm_wait_ms"].items() if values
        })
    print("s3", data["s3"], "pitr", data["pitr"])
