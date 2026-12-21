"""Read only, aggregate telemetry for a running P3.12 disposable cluster."""
import json, subprocess, sys, time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

SQL = """SELECT json_build_object(
 'time',clock_timestamp(),'db_bytes',pg_database_size(current_database()),
 'pg_wal_bytes',(select sum(size) from pg_ls_waldir()),
 'wal_records',wal_records,'wal_bytes',wal_bytes,
 'locks',(select count(*) from pg_locks where not granted),
 'sessions',(select count(*) from pg_stat_activity where backend_type='client backend'),
 'active',(select count(*) from pg_stat_activity where state='active' and pid<>pg_backend_pid()),
 'deadlocks',deadlocks,'temp_bytes',temp_bytes,'rollbacks',xact_rollback,
 'matches',(select count(*) from log_economy.match_session where status='settled'),
 'ledger',(select count(*) from log_economy.resource_ledger),
 'archived',archived_count,'failed',failed_count)
FROM pg_stat_wal,pg_stat_archiver,pg_stat_database WHERE datname=current_database()"""


def docker(*args):
    return subprocess.check_output(
        ["docker", *args], timeout=12, text=True, stderr=subprocess.DEVNULL
    )


def stats(name):
    fields = docker("exec", name, "cat", "/sys/fs/cgroup/cpu/cpu.stat").split()
    return dict(zip(fields[::2], map(int, fields[1::2])))


def main(pg, n1, n2, mode="soak"):
    ids = [pg, n1, n2]
    details = json.loads(docker("inspect", *ids))
    if (
        [x["HostConfig"]["NanoCpus"] for x in details]
        != [4000000000, 2000000000, 2000000000]
        or not details[0]["HostConfig"]["AutoRemove"]
        or not all(
            any(a.startswith("/nakama/data/node") for a in x["Config"]["Cmd"])
            for x in details[1:]
        )
    ):
        raise ValueError("disposable capped cluster required")
    ids = [x["Id"] for x in details]
    out = Path(__file__).resolve().parents[1] / "docs/reports/C277_P312_MONITOR.json"
    if mode == "repeat":
        out = out.with_name("C277_P312_REPEAT_MONITOR.json")
    if mode == "control":
        out = out.with_name("C277_P312_CONTROL_MONITOR.json")
    if out.exists():
        raise FileExistsError(out)
    data = dict(
        limits=[
            {k: x["HostConfig"][k] for k in ("Memory", "MemorySwap", "NanoCpus")}
            for x in details
        ],
        samples=[],
    )
    with ThreadPoolExecutor(3) as pool:
        for _ in range(50):
            try:
                sample = json.loads(
                    docker("exec", ids[0], "psql", "-XAt", "-U", "nakama", "-c", SQL)
                )
                sample["cpu_stat"] = list(pool.map(stats, ids))
            except subprocess.CalledProcessError:
                if not docker("ps", "-q", "--filter", "id=" + ids[1]).strip():
                    break
                raise
            data["samples"].append(sample)
            out.write_text(json.dumps(data, indent=2))
            time.sleep(25)


if __name__ == "__main__":
    main(*sys.argv[1:])
