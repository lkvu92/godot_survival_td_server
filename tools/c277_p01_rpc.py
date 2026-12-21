"""Nakama P0.1 smoke on two disposable clusters, only game catalogs copied."""
import statistics
import hashlib
import json
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from c277_p01_sql import DEV, REPORT, docker, main, cpu_us
from logging_virtual_user_sim import (
    _http_post_json,
    DEV_NAKAMA_DATA,
    NAKAMA_IMAGE,
    provision_virtual_user,
)


def catalog():
    tables = (
        "game_*",
        "migration_info",
        "remote_config_settings",
        "static_catalog_version",
        "enemy_catalog",
        "enemy_catalog_state",
        "enemy_skill_catalog",
        "enemy_stage_entries",
        "enemy_visual_assets",
        "enemy_visual_sets",
    )
    seed = docker(
        "exec",
        DEV,
        "pg_dump",
        "-U",
        "nakama",
        "-a",
        "-O",
        "-x",
        *(arg for t in tables for arg in ("-t", "public." + t)),
        "nakama",
    )
    latest = docker(
        "exec",
        DEV,
        "psql",
        "-XAt",
        "-U",
        "nakama",
        "-c",
        "copy (select * from remote_config_releases order by config_version desc limit 1) to stdout",
    )
    return (
        b"set session_replication_role=replica;\n"
        + seed
        + b"\ncopy public.remote_config_releases from stdin;\n"
        + latest
        + b"\\.\nreset session_replication_role;\n"
    )


def measured_rpc(db, cid, node, url, user):
    def snap():
        pg, nk = cpu_us(cid), cpu_us(node)
        wal, lsn, checkpoints = db.execute(
            """select wal_bytes,pg_current_wal_insert_lsn()-'0/0'::pg_lsn,
            checkpoints_timed+checkpoints_req from pg_stat_wal cross join pg_stat_bgwriter"""
        ).fetchone()
        return dict(
            pg_us=pg, nakama_us=nk, wal_bytes=int(wal), lsn_bytes=int(lsn), checkpoints=checkpoints
        )

    def rpc(name, payload):
        # Keep seed and earlier commands outside this measurement window.
        db.execute("select pg_stat_force_next_flush()")
        time.sleep(1.2)
        before = snap()
        lat, status, body, err = _http_post_json(
            url + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **payload},
            timeout_s=5,
        )
        if (
            err
            or not isinstance(body, dict)
            or not (body.get("attempted") if name == "upgrade_element" else body.get("success"))
        ):
            raise RuntimeError((name, status, err, str(body)[:240]))
        time.sleep(1.1)
        after = snap()
        time.sleep(1.1 + lat / 1000)
        idle = snap()
        gross = {k: after[k] - before[k] for k in before}
        background = {k: idle[k] - after[k] for k in before}

        def record_sum(first, last):
            if first == last:
                return 0
            return db.execute(
                """select coalesce(sum(record_length),0) from pg_get_wal_records_info(
                '0/0'::pg_lsn + %s::numeric,'0/0'::pg_lsn + %s::numeric)""",
                (first, last),
            ).fetchone()[0]

        gross["records"] = record_sum(before["lsn_bytes"], after["lsn_bytes"])
        background["records"] = record_sum(after["lsn_bytes"], idle["lsn_bytes"])
        return (
            dict(ms=lat, gross=gross, idle=background, net={k: gross[k] - background[k] for k in gross}),
            body,
        )

    return rpc


def probe(db, cid, seed, workload=None, two_nodes=False, instrument=None, prewarm_stage=None, gc_trace=False, cpu_limit=None, memory_limit=None, go_memory=None, pooled=False, session_seconds=None, nakama_image=None, capture_vm_wait=False, js_vm_count=4):
    docker("exec", "-i", cid, "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", "nakama", data=seed)
    db.execute("insert into users(id,username) values ('00000000-0000-0000-0000-000000000000','system')")
    db.execute("insert into account_archive_restore_gate(state) values ('ready')")
    db.execute("insert into log_economy.runtime_admission_policy values(true,now(),true)")
    db.execute("create extension pg_walinspect")
    if not db.execute("select to_regclass('public.compliance_consent_log')").fetchone()[0]:
        source = (DEV_NAKAMA_DATA / "modules/main.ts").read_text(encoding="utf8")
        prefix = "CREATE TABLE IF NOT EXISTS compliance_consent_log ("
        db.execute(prefix + source.split(prefix, 1)[1].split(chr(96), 1)[0])
    net = "p01-" + secrets.token_hex(5)
    key = secrets.token_hex(16)
    password = secrets.token_hex(16)
    db.execute("create role ttl_game_runtime login password '" + password + "'")
    db.execute("grant usage on schema log_economy to ttl_game_runtime")
    db.execute("grant select,insert,update,delete on all tables in schema public to ttl_game_runtime")
    db.execute("grant usage,select on all sequences in schema public to ttl_game_runtime")
    db.execute("grant execute on all functions in schema log_economy to ttl_game_runtime")
    db.execute("grant select on all tables in schema log_economy to ttl_game_runtime")
    env = [
        "APP_ENVIRONMENT=develop",
        "DB_SCHEMA_BOOTSTRAP_ENABLED=false",
        "COMPLIANCE_ALLOW_MOCK=true",
        "MULTI_SERVER_ENABLED=true",
        "C277_TEST_SKIP_MIN_DURATION=true",
        "ACCOUNT_IDENTITY_ENABLED=false",
        "SPEEDSMS_OTP_HMAC_KEY=" + secrets.token_hex(32),
    ]
    if prewarm_stage:
        env.append("C277_PREWARM_STAGE_ID=" + prewarm_stage)
    env += [
        "LOG_" + flag + "_ENABLED=true"
        for flag in (
            "ECONOMY",
            "EVENT_PROGRESS",
            "MATCH_SESSIONS",
            "COMBAT_POUCH_LEDGER",
            "CAMPAIGN_DURABLE",
            "CAMPAIGN_WAVE_SHADOW",
            "CAMPAIGN_SANITY_ENFORCE",
            "SCOPE_ADMISSION",
        )
    ]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        for name in ("local.yml", "build/index.js", "modules/build/index.js"):
            (path / name).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(DEV_NAKAMA_DATA / name, path / name)
        if instrument:
            instrument(path)
        cfg = dict(
            name="probe",
            database=dict(
                conn_max_lifetime_ms=1000, address=[f"ttl_game_runtime:{password}@db:5432/nakama"]
            ),
            socket=dict(server_key=key),
            runtime=dict(env=env, http_key=secrets.token_hex(16)),
            session=dict(
                encryption_key=secrets.token_hex(16), refresh_encryption_key=secrets.token_hex(16)
            ),
        )
        if session_seconds:
            cfg["session"]["token_expiry_sec"] = session_seconds
        if pooled:
            cfg["database"].update(conn_max_lifetime_ms=1800000,max_open_conns=12,max_idle_conns=12)
            cfg["runtime"].update(js_min_count=js_vm_count,js_max_count=js_vm_count)
        (path / "probe.yml").write_text(json.dumps(cfg), encoding="utf8")
        docker("network", "create", net)
        node = None
        nodes, urls = [], []
        try:
            docker("network", "connect", "--alias", "db", net, cid)
            for index in range(2 if two_nodes else 1):
                config = f"node{index}.yml"
                (path / config).write_text(json.dumps(dict(cfg, name=f"probe{index}")), encoding="utf8")
                node = (
                    docker(
                        "run",
                        "-d",
                        "--network",
                        net,
                        "-p",
                        "127.0.0.1::7350",
                        "-v",
                        tmp + ":/nakama/data:ro",
                        *(["-e", "GODEBUG=gctrace=1"] if gc_trace else []),
                        *(["--cpus",str(cpu_limit),"-e",f"GOMAXPROCS={cpu_limit}"] if cpu_limit else []),
                        *(["-e","GOMEMLIMIT="+go_memory] if go_memory else []),
                        *(["--memory",memory_limit,"--memory-swap",memory_limit] if memory_limit else []),
                        nakama_image or NAKAMA_IMAGE,
                        "--config",
                        "/nakama/data/local.yml",
                        "--config",
                        "/nakama/data/" + config,
                    )
                    .decode()
                    .strip()
                )
                nodes.append(node)
                port = docker("port", node, "7350/tcp").decode().strip().split(":")[-1]
                url = "http://127.0.0.1:" + port
                for _ in range(60):
                    try:
                        with urllib.request.urlopen(url + "/", timeout=1):
                            break
                    except OSError:
                        if docker("inspect", "--format", "{{.State.Running}}", node).strip() != b"true":
                            raise RuntimeError("Nakama startup failed")
                        time.sleep(0.5)
                else:
                    raise RuntimeError("Nakama startup timeout")
                urls.append(url)
            if workload:
                result = dict(
                    runtime=hashlib.sha256((path / "build/index.js").read_bytes()).hexdigest(),
                    catalog=hashlib.sha256(seed).hexdigest(),
                    result=workload(db, cid, node, urls if two_nodes else url, key),
                )
                if capture_vm_wait:
                    samples = {"start_stage": [], "award_stage_progression": []}
                    for running_node in nodes:
                        logs = subprocess.run(["docker", "logs", running_node], capture_output=True, check=True)
                        for line in (logs.stdout + logs.stderr).splitlines():
                            try:
                                entry = json.loads(line)
                            except (ValueError, UnicodeDecodeError):
                                continue
                            rpc = entry.get("rpc")
                            if entry.get("msg") == "C277_VM_WAIT" and rpc in samples:
                                samples[rpc].append(round(int(entry["wait_ns"]) / 1_000_000, 6))
                    if not all(samples.values()):
                        raise RuntimeError("Diagnostic Nakama image emitted no VM wait samples")
                    result["vm_wait_ms"] = samples
                return result
            user = provision_virtual_user(1, [url], key)
            trials = []
            rpc = measured_rpc(db, cid, node, url, user)
            db.execute("checkpoint")
            time.sleep(1.2)
            for i in range(3):
                request = dict(
                    stage_id="stage_flame_frontier",
                    level_id="normal",
                    combat_items_protocol=1,
                    stage_plan_version=1,
                    hero_id=user["hero_id"],
                    request_id=f"p01_{i}",
                )
                if user["enemy_catalog_ver"] != "0":
                    request["enemy_catalog_version"] = user["enemy_catalog_ver"]
                start, resp = rpc("start_stage", request)
                replay, again = rpc("start_stage", request)
                if again["run_id"] != resp["run_id"]:
                    raise RuntimeError("duplicate match")
                abandon, _ = rpc("abandon_run", {"run_id": resp["run_id"]})
                trials.append(dict(start=start, replay=replay, abandon=abandon))
            summary = {}
            for phase in trials[0]:
                summary[phase] = {}
                for metric in ("ms", *trials[0][phase]["net"]):
                    seq = [t[phase]["ms"] if metric == "ms" else t[phase]["net"][metric] for t in trials]
                    summary[phase][metric] = [min(seq), statistics.median(seq), max(seq)]
            if (
                db.execute(
                    "select count(*) from log_economy.match_session where status='expired'"
                ).fetchone()[0]
                != 3
            ):
                raise RuntimeError("missing expired matches")
            return dict(
                trials=trials,
                min_median_max=summary,
                states=db.execute(
                    "select status,count(*) from log_economy.match_session group by 1"
                ).fetchall(),
                runtime=hashlib.sha256((path / "build/index.js").read_bytes()).hexdigest(),
                catalog=hashlib.sha256(seed).hexdigest(),
                ctx=user["ctx_base"],
                profile_rows=db.execute("select collection,count(*) from storage group by 1").fetchall(),
            )
        except Exception:
            for line in (
                docker("logs", "--tail", "12", node).decode(errors="replace").splitlines()
                if node
                else []
            ):
                if line.startswith("{"):
                    entry = json.loads(line)
                    print(
                        str(entry.get("msg"))[:120],
                        str(entry.get("error"))[:150].replace(password, "***"),
                    )
            raise
        finally:
            if nodes:
                docker("rm", "-f", *nodes)
            docker("network", "disconnect", net, cid)
            docker("network", "rm", net)


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed),
        REPORT.with_name("C277_P01_RPC_WAL.json"),
        "Nakama synthetic user, 3 campaign starts with replay then abandon",
        (
            "postgres",
            "-c",
            "wal_compression=lz4",
            "-c",
            "checkpoint_timeout=900",
            "-c",
            "autovacuum=off",
        ),
    )
