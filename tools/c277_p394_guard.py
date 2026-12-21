"""Measure Windows and Linux backup admission independently. No backup or mounted volume."""
import argparse, json, os, subprocess, sys, time
import psutil
from c277_p394_cpu import GUARD, WORKER, live


def probe(cid, linux):
    cmd = ["docker", "exec", cid, "sh", "-ec"]
    workers = []
    try:
        if linux:
            workers.append(
                subprocess.Popen(
                    cmd
                    + [
                        'i=0; while [ "$i" -lt "$(nproc)" ]; do timeout 23 nice -n 19 sh -c "while :; do :; done" & i=$((i+1)); done; wait'
                    ]
                )
            )
        else:
            deadline = time.monotonic() + 23
            for _ in range(min(os.cpu_count(), 32)):
                workers.append(
                    subprocess.Popen(
                        [sys.executable, "-S", "-c", WORKER, str(deadline)],
                        creationflags=subprocess.IDLE_PRIORITY_CLASS
                        | subprocess.CREATE_NO_WINDOW,
                    )
                )
        time.sleep(3)
        script = GUARD.read_text(encoding="utf8").replace(
            "elapsed=$((total-prev))",
            'elapsed=$((total-prev))\n    echo "CPU $elapsed $((idle-prev_idle))"',
        )
        psutil.cpu_percent()
        p = subprocess.run(
            cmd + [script, "guard", "defer", "help", "backup"],
            capture_output=True,
            text=True,
            timeout=32,
        )
        host = psutil.cpu_percent()
        samples = []
        for line in p.stdout.splitlines():
            if line.startswith("CPU "):
                _, total, idle = line.split()
                samples.append(round(100 - 100 * int(idle) / int(total), 2))
        return dict(
            host_pct=host,
            linux_pct=samples,
            exit=p.returncode,
            deferred="BACKUP_DEFER_CPU" in p.stderr,
        )
    finally:
        for child in workers:
            child.wait(timeout=26)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--saturate-host", action="store_true", required=True)
    parser.add_argument(
        "--output",
        type=type(GUARD),
        default=live.REPORT.with_name("C277_P394_GUARD.json"),
    )
    output = parser.parse_args().output
    if output.exists():
        raise FileExistsError(output)
    cid = subprocess.check_output(
        [
            "docker",
            "run",
            "-d",
            "--rm",
            "--network",
            "none",
            "--user",
            "postgres",
            "--entrypoint",
            "sleep",
            "ttl-postgres-backrest:16.15-1",
            "100",
        ],
        text=True,
    ).strip()
    try:
        result = dict(windows=probe(cid, False), linux=probe(cid, True))
        print(result)
        output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf8")
    finally:
        subprocess.run(["docker", "rm", "-f", cid], check=True)
