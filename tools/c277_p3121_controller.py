"""Run a disposable cluster locally and drive it from a separate SSH host."""
import argparse
import json
import secrets
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

from c277_p395 import live, mock_seed, GUARD
from c277_p3121_trace import timed


def prepare(db, urls, key, minutes):
    run_id = secrets.token_hex(8)
    actors = []
    for i in range(75):
        for attempt in range(4):
            try:
                user = live.bench.provision_virtual_user(i + 1, urls, key)
                break
            except RuntimeError as exc:
                if str(exc) != f"Auth failed for user {i + 1}: HTTP_503" or attempt == 3:
                    raise
                time.sleep(1)
        # Each six games consume another six runs in a sweep.
        live.bench.setup(db, user, minutes * 10 + 12, f"seed_{run_id}_{i}")
        actors.append({k: user[k] for k in ("token", "user_id", "ctx_base", "hero_id", "enemy_catalog_ver")})
    return dict(run_id=run_id, actors=actors, minutes=minutes, interval_seconds=12,
                background_ws=500, server_key=key, test_marker="c277_disposable_p3121",
                urls=["http://127.0.0.1:17350", "http://127.0.0.1:17351"])


def launch(host, urls, config):
    command = ["ssh", "-T", "-oBatchMode=yes", "-oExitOnForwardFailure=yes",
               "-oServerAliveInterval=15", "-oServerAliveCountMax=3"]
    for i, url in enumerate(urls):
        command.extend(["-R", f"127.0.0.1:{17350+i}:127.0.0.1:{urlsplit(url).port}"])
    command.extend(["--", host, "python3 -"])
    if host == "local":
        command = [sys.executable, "-X", "utf8", "-"]
        config["urls"] = urls
    # Temporary credentials travel on stdin only. The private directory is removed on exit.
    script = ["import tempfile, pathlib, subprocess, sys, os",
              "os.umask(0o077)", "with tempfile.TemporaryDirectory() as tmp:",
              "    root = pathlib.Path(tmp)"]
    for name in ("logging_virtual_user_sim.py", "c277_p3121_remote_generator.py"):
        source = Path(__file__).with_name(name).read_text(encoding="utf8")
        script.append(f"    (root / {name!r}).write_text({source!r}, encoding='utf8')")
    script.extend([f"    (root / 'config').write_text({json.dumps(config)!r})",
                   "    rc = subprocess.call([sys.executable,'c277_p3121_remote_generator.py','config','result'],cwd=tmp)",
                   "    if (root/'result').exists(): print('REPORT', (root/'result').read_text().replace(chr(10),' '))",
                   "    sys.exit(rc)"])
    proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, encoding="utf8")
    proc.stdin.write("\n".join(script) + "\n")
    proc.stdin.close()
    return proc


def main(args):
    if args.output.exists():
        raise FileExistsError(args.output)
    checkpoints = args.output.with_suffix(".windows.jsonl")
    if checkpoints.exists():
        raise FileExistsError(checkpoints)
    if args.host != "local":
        subprocess.run(["ssh", "-oBatchMode=yes", "--", args.host,
                        "python3 -c 'import aiohttp,psutil'"], check=True)
    live.bench.EXTENDED = True
    # Pre-fund the whole test without injecting profile writes during gameplay.
    seed = mock_seed() + b"""
UPDATE public.remote_config_releases
SET snapshot=jsonb_set(snapshot,'{system,stamina_storage_max}','2000'::jsonb)
WHERE snapshot #>> '{system,compliance_policy,provider}'='mock'
AND (snapshot #>> '{system,stamina_storage_max}')::int < 2000;
"""
    with live.store() as (s3, sid):
        def stage(db, cid):
            live.docker("update", "--cpus", "4", "--memory", "6g", "--memory-swap", "6g", cid)
            live.init(cid, block=True)

            def workload(db, cid, node, urls, key):
                cfg = prepare(db, urls, key, args.minutes)
                cfg["background_ws"] = args.ws
                live.bench.play(db, urls[0], cfg["actors"][0], "warm_0_1", [])
                live.fixtures(db, 2)
                count = "SELECT count(*) FROM log_economy.match_session WHERE verdict='accepted' AND status='settled'"
                baseline = db.execute(count).fetchone()[0]
                network = next(iter(json.loads(live.docker("inspect","--format","{{json .NetworkSettings.Networks}}",node))))
                ids = json.loads(live.docker("network","inspect",network))[0]["Containers"]
                group = [cid] + sorted(i for i in ids if not i.startswith(cid)) + [sid]
                from c277_p393 import gc_sample
                gc0 = gc_sample(group[1:3])
                before = [live.bench.sample(i) for i in group]
                start = time.monotonic()
                jobs, result = [], {}
                with launch(args.host, urls, cfg) as process, ThreadPoolExecutor(2) as pool:
                    for line in process.stdout:
                        if line.startswith("minute "):
                            print(line.strip(), flush=True)
                            minute = int(line.split()[1])
                            if minute in (1, args.minutes // 2):
                                jobs.append(pool.submit(live.backup, cid, "full" if minute == 1 else "incr",
                                                        GUARD.read_text(encoding="utf8")))
                                jobs.append(pool.submit(live.archive, db, s3, 75))
                        elif line.startswith("WINDOW "):
                            with checkpoints.open("a", encoding="utf8") as stream:
                                stream.write(json.dumps(json.loads(line[7:])) + "\n")
                        elif line.startswith("REPORT "):
                            result = json.loads(line[7:])
                    result["generator_exit"] = process.wait()
                    result["generator_mode"] = "local" if args.host == "local" else "ssh"
                    result["maintenance"] = [job.result() for job in jobs]
                elapsed = time.monotonic() - start
                result["cores_including_startup"] = [(live.bench.sample(i)[0]-a[0])/1e9/elapsed
                                                     for i,a in zip(group,before)]
                result["gc"] = [(b[0]-a[0], b[1]-a[1]) for a,b in zip(gc0,gc_sample(group[1:3]))]
                result["memory_end"] = [live.bench.sample(i)[1] for i in group]
                result["js_vms_per_node"] = args.js_vms
                result["accepted"] = db.execute(count).fetchone()[0] - baseline
                return result

            data = live.probe(db, cid, seed, workload, True, lambda path: timed(db,path),
                              prewarm_stage=live.bench.STAGE, cpu_limit=2, memory_limit="2600m",
                              go_memory="1800MiB", pooled=True, session_seconds=5400, gc_trace=True,
                              nakama_image="c277-nakama-vmwait:3.24.2", capture_vm_wait=True,
                              js_vm_count=args.js_vms)
            pending = args.output.with_suffix(".pending.json")
            pending.write_text(json.dumps(data))
            try:
                for _ in range(2):
                    if db.execute("SELECT count(*) FROM log_economy.cold_archive_export").fetchone()[0] >= 6:
                        break
                    live.archive(db,s3,75)
                data["s3"] = live.verify(db,s3,2)
            except Exception as exc:
                data["s3"] = dict(verified=False, reason=type(exc).__name__)
            data["pitr"] = live.recover(db,cid)
            data["archiver"] = db.execute("SELECT archived_count,failed_count FROM pg_stat_archiver").fetchone()
            return data

        live.main(stage,args.output,"P3.12.1 local generator" if args.host == "local" else "P3.12.1 SSH generator",labels=("A",),
                  postgres_args=(*live.ARGS,"-c","shared_buffers=2GB","-c","work_mem=8MB",
                                 "-c","effective_cache_size=4GB","-c","max_connections=150"))
    data = json.loads(args.output.read_text())["A"]
    trial = data["result"]
    if not (trial.get("status") == "finished" and trial["generator_exit"] == 0
            and trial["accepted"] == args.minutes * 375 and data["s3"]["verified"]
            and data["pitr"]["verified"] and data["archiver"][1] == 0
            and len(trial["maintenance"]) == 4 and trial["rpc"]["award.sqlMs"]["n"] == trial["accepted"]
            and [json.loads(row) for row in checkpoints.read_text().splitlines()] == trial["windows"]):
        raise SystemExit("Incomplete evidence")
    args.output.with_suffix(".pending.json").unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("output", type=Path)
    parser.add_argument("--minutes", type=int, choices=(30,60), default=30)
    parser.add_argument("--ws", type=int, choices=(500,1000), default=500)
    parser.add_argument("--js-vms", type=int, choices=(4,6), default=4)
    main(parser.parse_args())
