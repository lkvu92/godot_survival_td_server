"""Synthetic continuous P3.7. All writes stay in disposable containers."""
import asyncio, hashlib, io, json, time, os
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import boto3, psycopg, psutil
import pyarrow.parquet as pq
from botocore.config import Config
from psycopg.rows import dict_row
from logging_compression_worker import Guard, run as export
import c277_p37 as bench
from c277_p01_rpc import catalog, main, probe, REPORT, docker

BUCKET = "p37-disposable"
BACK = "pgbackrest --config=/tmp/p37.conf --stanza=bench"
CLOCK = time.perf_counter
ARGS = ("-c", "archive_mode=on", "-c", "wal_compression=lz4")


def shell(cid, script):
    return (
        docker(
            "exec",
            "-i",
            "-u",
            "postgres",
            cid,
            "sh",
            "-es",
            data=("cd /tmp\nback(){ " + BACK + ' "$@"; }\n' + script).encode(),
        )
        .decode()
        .strip()
    )


def init(cid, block=False):
    shell(
        cid,
        """umask 077
mkdir /tmp/repo
cat >/tmp/p37.conf <<EOF
[global]
repo1-path=/tmp/repo
repo1-retention-full=2
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=$(head -c 32 /dev/urandom | base64)
compress-type=zst
start-fast=y
log-level-file=off
log-level-console=warn
lock-path=/tmp/p37lock
archive-timeout=30
[bench]
pg1-path=$PGDATA
pg1-user=nakama
pg1-socket-path=/var/run/postgresql
EOF
back stanza-create
psql -U nakama -v ON_ERROR_STOP=1 -c "alter system set archive_command='pgbackrest --config=/tmp/p37.conf --stanza=bench archive-push %p'"
psql -U nakama -c 'select pg_reload_conf()'
back check""".replace("repo1-retention-full=2", "repo1-retention-full=2\nrepo1-bundle=y\nrepo1-block=y" if block else "repo1-retention-full=2"),
    )


@contextmanager
def store():
    image = (
        docker("inspect", "--format", "{{.Image}}", "ttl-c277-local-archive-1")
        .decode()
        .strip()
    )
    sid = (
        docker(
            "run", "--rm", "-d", "-p", "127.0.0.1::8333", image, "mini", "-dir=/data"
        )
        .decode()
        .strip()
    )
    try:
        port = docker("port", sid, "8333/tcp").decode().strip().split(":")[-1]
        client = boto3.client(
            "s3",
            endpoint_url="http://127.0.0.1:" + port,
            region_name="us-east-1",
            aws_access_key_id="p37",
            aws_secret_access_key="synthetic",
            config=Config(
                retries={"max_attempts": 1}, connect_timeout=2, read_timeout=10
            ),
        )
        for i in range(30):
            try:
                client.create_bucket(Bucket=BUCKET)
                break
            except Exception:
                if i == 29:
                    raise
                time.sleep(0.5)
        yield client, sid
    finally:
        docker("rm", "-f", sid)


def backup(cid, kind, guard=None):
    t = CLOCK()
    if guard:
        import shlex
        shell(cid, "sh -ec " + shlex.quote(guard) +
              f" backup-guard wait --config=/tmp/p37.conf --stanza=bench --type={kind} backup")
    else:
        shell(cid, f"back --type={kind} backup")
    item = json.loads(shell(cid, "back --output=json info"))[0]["backup"][-1]
    assert item["type"] == kind and not item.get("error")
    return dict(
        kind=kind, seconds=CLOCK() - t, bytes=item["info"]["repository"]["delta"]
    )


CHECK = """select (select count(*) from log_economy.match_session),
(select count(*) from log_economy.resource_ledger),
(select count(*) from log_economy.cold_archive_export),
(select count(*) from p37_marker),
(select coalesce(md5(string_agg(operation_id||':'||entry_no||':'||delta,',' order by operation_id,entry_no)),'empty') from log_economy.resource_ledger)"""


def recover(db, cid, before_restore=None, restore_label=None, check_sql=CHECK):
    db.execute("create table p37_marker(id int)")
    db.execute("insert into p37_marker values(1)")
    expected = "|".join(map(str, db.execute(check_sql).fetchone()))
    db.execute("select pg_create_restore_point('p37done')")
    db.execute("insert into p37_marker values(2)")
    db.execute("select pg_switch_wal()")
    shell(cid, "back check")
    if before_restore:
        before_restore(cid)
    t = CLOCK()
    selection = ""
    if restore_label:
        import re
        if not re.fullmatch(r"[0-9]{8}-[0-9]{6}F_[0-9]{8}-[0-9]{6}I", restore_label):
            raise ValueError("invalid incremental label")
        selection = "--set=" + restore_label
    actual = shell(
        cid,
        f"""back {selection} --pg1-path=/tmp/restored --type=name --target=p37done --target-action=promote restore
pg_ctl -D /tmp/restored -l /tmp/p37log -o "-c listen_addresses='' -c hot_standby=off -c archive_mode=off -k /tmp -p 5544" -w start >/dev/null || {{ tail /tmp/p37log; exit 1; }}
attempts=0
until test "$(psql -h /tmp -p 5544 -U nakama -Atc 'select pg_is_in_recovery()' 2>/dev/null)" = f; do
    attempts=$((attempts+1))
    if test "$attempts" -gt 120; then tail /tmp/p37log; exit 1; fi
    sleep 1
done
psql -h /tmp -p 5544 -U nakama -At -v ON_ERROR_STOP=1 -c "{check_sql}"
pg_ctl -D /tmp/restored -m fast -w stop >/dev/null""",
    )
    if expected != actual.splitlines()[-1]:
        raise RuntimeError("PITR mismatch")
    return dict(
        verified=True,
        seconds=CLOCK() - t,
        counts=expected.split("|")[:4],
        repo_bytes=int(shell(cid, "du -sb /tmp/repo | cut -f1")),
    )


def fixtures(db, days=4, *, end_offset=1, expected_sessions=1):
    # Populate closed days exclusively on the disposable catalog clone.
    if (
        db.info.host != "127.0.0.1"
        or db.execute("select count(*) from log_economy.match_session").fetchone()[0]
        != expected_sessions
    ):
        raise RuntimeError("unexpected synthetic session count")
    prior = db.execute("select count(*) from log_economy.resource_operation where op_date<current_date").fetchone()[0]
    with db.transaction():
        # Copy already packed rows as a fixture, never re-run insert packing triggers.
        db.execute("set local session_replication_role=replica")
        db.execute(
            """create temp table fixture on commit drop as select gen_random_uuid() id,i,
            (now() at time zone 'UTC')::date-%s::int-(i-1)/100 as d from generate_series(1,%s) i""", (end_offset,100 * days)
        )
        db.execute(
            """insert into log_economy.match_session
            select (jsonb_populate_record(null::log_economy.match_session,to_jsonb(m)||
            jsonb_build_object('match_id',f.id,'request_id',f.id::text,'started_at',f.d,
            'snapshot',jsonb_set(m.snapshot,'{run_id}',to_jsonb(f.id::text)),
            'expires_at',f.d+interval '2 hours','settled_at',f.d+interval '3 minutes'))).*
            from fixture f cross join (select * from log_economy.match_session where status='settled' limit 1) m"""
        )
        db.execute(
            """insert into log_economy.campaign_wave_observation
            select (jsonb_populate_record(null::log_economy.campaign_wave_observation,to_jsonb(w)||
            jsonb_build_object('match_id',f.id,'event_id','campaign-wave-v1:'||f.id,'observed_at',f.d+interval '3 minutes'))).*
            from fixture f cross join (select * from log_economy.campaign_wave_observation limit 1) w"""
        )
        db.execute(
            """insert into log_economy.resource_operation
            select (jsonb_populate_record(null::log_economy.resource_operation,to_jsonb(o)||
            jsonb_build_object('operation_id',f.id::text,'op_date',f.d,'created_at',f.d,'ledger_entry_count',0))).*
            from fixture f cross join (select * from log_economy.resource_operation limit 1) o"""
        )
        if (
            db.execute(
                "select count(*) from log_economy.resource_operation where op_date<current_date"
            ).fetchone()[0]
            != prior + 100 * days
        ):
            raise RuntimeError("operation fixtures missing")


def archive(db, s3, attempts=10):
    start = CLOCK()
    with psycopg.connect(
        db.info.dsn, password=db.info.password, autocommit=True, row_factory=dict_row
    ) as worker:
        for attempt in range(attempts):
            result = export(worker, s3, BUCKET, Guard())
            if result["status"] == "PASS":
                break
            time.sleep(1)
    if result["status"] == "DEFER_CPU":
        return dict(status="DEFER_CPU", seconds=CLOCK()-start, attempts=attempts, count=0)
    if result["status"] != "PASS":
        raise RuntimeError(result["status"])
    return dict(
        seconds=CLOCK() - start, count=result["exported_count"], attempts=attempt + 1
    )


def verify(db, s3, days=4):
    records = db.execute(
        "select object_key,file_sha256,manifest_sha256,row_count from log_economy.cold_archive_export"
    ).fetchall()
    assert len(records) == 3 * days
    size = 0
    for key, h, m, n in records:
        payload, manifest = [
            s3.get_object(Bucket=BUCKET, Key=k)["Body"].read()
            for k in (key, key + ".manifest.json")
        ]
        assert (
            hashlib.sha256(payload).hexdigest() == h
            and hashlib.sha256(manifest).hexdigest() == m
        )
        assert (
            json.loads(manifest)["file_sha256"] == h
            and pq.read_table(io.BytesIO(payload)).num_rows == n == 100
        )
        size += len(payload) + len(manifest)
    return dict(files=len(records), bytes=size, verified=True)


def execute(db, cid, seed, s3, sid, *, rounds=12, interval=9, configure=None, gc_sample=None, pending_path=None, recover_transport=False, cpu_limit=None, backup_guard=None, fixed_actors=None, tiers=(500, 1000), dedicated=False, memory_limit=None, go_memory=None, generator_threads=None, pooled=False, keep_pending=False, soak=None, nakama_image=None, capture_vm_wait=False, js_vm_count=4):
    days = 2 * len(tiers) + getattr(soak,"backlog_days",0)
    init(cid,block=bool(soak))
    if soak:
        shell(cid, "sed -i '/^repo1-block=y/a repo1-retention-history=0' /tmp/p37.conf")

    async def stage(n, actors, urls, sockets, background, containers):
        if dedicated or generator_threads:
            asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(generator_threads or len(actors) + 4))
        if n == tiers[0]:
            await asyncio.to_thread(bench.play, db, urls[0], actors[0], "warm_0_1", [])
            fixtures(db, days)
        elif rounds>12:
            # Refill the synthetic actors between tiers, outside all timing windows.
            for i, user in enumerate(actors[:fixed_actors or 12]):
                bench.setup(db,user,60,f"refill_p392_{n}_{i}")
        users = actors[:fixed_actors or n * 24 // 1000]
        if soak:
            users=actors[:soak.actors[n]]
        windows=[]
        groups = containers + [sid]
        times = []
        errors = []
        retries = []
        stamps = []
        counts = db.execute(
            "select count(*) from log_economy.match_session"
        ).fetchone()[0]
        with ThreadPoolExecutor(4) as pool:
            before = list(pool.map(bench.sample, groups))
        gc0 = gc_sample(containers[1:]) if gc_sample else []
        io0 = bench.io(db)
        lsn = db.execute("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        t = CLOCK()
        psutil.cpu_percent()

        async def at(offset):
            await asyncio.sleep(max(0, t + offset - CLOCK()))

        async def work(offset, fn, *args):
            await at(offset)
            start = CLOCK() - t
            value = await asyncio.to_thread(fn, *args)
            return dict(offset=start, end=CLOCK() - t, **value)

        dispatch_ms = []
        def play_due(due, *args):
            dispatch_ms.append(1000 * max(0, CLOCK() - t - due))
            return bench.play(*args)

        async def games(i, user):
            for j in range(rounds):
                due = j * interval + i * interval / len(users)
                await at(due)
                try:
                    start = CLOCK() - t
                    await asyncio.to_thread(
                        play_due, due, db, urls[i % 2], user, f"live_{n}_{j}_{i}", times, retries if recover_transport else None
                    )
                    stamps.append([start, CLOCK() - t])
                except Exception as e:
                    errors.append(
                        str(e)[:180]
                        if type(e) == RuntimeError and (str(e).isidentifier() or str(e).startswith("finish_sweep_"))
                        else type(e).__name__
                    )

        async def bg(i, item):
            for j in range(rounds):
                await at(j * interval)
                try:
                    yield_value = await background(i, item, n + j)
                    replies.append(yield_value)
                except Exception as error:
                    background_errors.append(type(error).__name__)

        async def progress():
            index=0
            previous=before
            previous_time=0
            for j in range(1, rounds+1):
                await at(j * interval)
                print(n,j,len(stamps),len(errors),len(replies),errors[-2:],flush=True)
                if soak and j%5==0:
                    end=len(times)
                    snapshot=times[index:end]
                    index=end
                    at_time=CLOCK()-t
                    metrics=await asyncio.to_thread(soak.snapshot,containers,previous,at_time-previous_time)
                    previous=metrics["raw"]
                    previous_time=at_time
                    windows.append(dict(seconds=at_time,finished=len(stamps),errors=len(errors),
                        replies=len(replies),resources=metrics,
                        **{rpc:bench.summary([v for name,v in snapshot if name==rpc])
                           for rpc in ("start_stage","award_stage_progression","settlement_retry")}))
                    soak.checkpoint(n,windows)

        replies = []
        background_errors = []
        second = 57 if rounds==12 else rounds*interval//2
        attempts = 10 if rounds==12 else 75
        jobs = [
            work(6, backup, cid, "full" if n == tiers[0] else "incr",backup_guard),
            work(7, archive, db, s3, attempts),
            work(second, backup, cid, "incr",backup_guard),
            work(second, archive, db, s3, attempts),
        ]
        values = await asyncio.gather(
            *(asyncio.gather(job, return_exceptions=True) for job in jobs),
            progress(),
            *(games(i, u) for i, u in enumerate(users)),
            *(bg(i, item) for i, item in enumerate(sockets)),
        )
        elapsed = CLOCK() - t
        host = psutil.cpu_percent()
        wal = db.execute(
            "select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)", (lsn,)
        ).fetchone()[0]
        with ThreadPoolExecutor(4) as pool:
            after = list(pool.map(bench.sample, groups))
        metrics = [
            dict(cores=(b[0] - a[0]) / 1e9 / elapsed, memory_end=b[1])
            for a, b in zip(before, after)
        ]
        settled = (
            db.execute(
                "select count(*) from log_economy.match_session where verdict='accepted' and status='settled'"
            ).fetchone()[0]
            - counts
        )
        for index, item in enumerate(values[:4]):
            if isinstance(item, list):
                item = item[0]
            if isinstance(item, BaseException):
                item = dict(status="FAILED", reason=type(item).__name__, offset=[6,7,second,second][index], end=CLOCK()-t)
            values[index] = item
            item["games_overlapping"] = sum(start<=item["end"] and end>=item["offset"] for start,end in stamps)
            item["game_completions"] = sum(
                item["offset"] <= end <= item["end"] for _, end in stamps
            )
        gc1 = gc_sample(containers[1:]) if gc_sample else []
        return dict(
            **(dict(windows=windows) if soak else {}),
            gc=[dict(cycles=y[0]-x[0],pause_ms=y[1]-x[1]) for x,y in zip(gc0,gc1)],
            ws=n,
            actors=len(users),
            dispatch=bench.summary(dispatch_ms),
            seconds=elapsed,
            games=len(stamps),
            accepted=settled,
            errors=errors,
            transport_retries=retries,
            background=len(replies),
            background_errors=background_errors,
            ping=bench.summary([x[0] for x in replies]),
            list_servers=bench.summary([x[1] for x in replies]),
            rpc={
                k: bench.summary([v for name, v in times if name == k])
                for k in sorted(set(k for k, v in times))
            },
            host_cpu=host,
            pg_io=[b - a for a, b in zip(io0, bench.io(db))],
            wal=int(wal),
            pg_nodes_s3=metrics,
            maintenance=values[:4],
            max_completion_gap_s=max((
                b - a
                for a, b in zip(
                    sorted(end for _, end in stamps),
                    sorted(end for _, end in stamps)[1:],
                )
            ), default=None),
        )

    result = probe(
        db,
        cid,
        seed,
        lambda *args: asyncio.run(bench.run(*args, continuous=stage,interval=interval,actor_count=fixed_actors or 24,tiers=tiers)),
        True,
        configure or bench.instrument,
        prewarm_stage=bench.STAGE if configure else None,
        gc_trace=bool(gc_sample),cpu_limit=cpu_limit,memory_limit=memory_limit,go_memory=go_memory,pooled=pooled,session_seconds=3600 if soak else None,
        nakama_image=nakama_image,capture_vm_wait=capture_vm_wait,js_vm_count=js_vm_count,
    )
    pending = pending_path or REPORT.with_name("C277_P37_LIVE.pending.json")
    deferred = [job for tier in result["result"] for job in tier["maintenance"] if job.get("status") == "DEFER_CPU"]
    failed = [job for tier in result["result"] for job in tier["maintenance"] if job.get("status") == "FAILED"]
    result["s3_deferred"] = len(deferred)
    result["maintenance_failed"] = failed
    if deferred or failed or getattr(soak,"backlog_days",0):
        result["s3_catchup_runs"] = []
        try:
            # Each export processes at most one closed day per dataset. CPU
            # deferral can leave a partially published day. Trust catalog counts.
            for _ in range(days):
                job = archive(db, s3, 75)
                result["s3_catchup"] = job
                result["s3_catchup_runs"].append(job)
                if job.get("status") in ("DEFER_CPU","FAILED") or not job.get("count"):
                    break
                if db.execute("SELECT count(*) FROM log_economy.cold_archive_export").fetchone()[0] >= days*3:
                    break
        except Exception as error:
            result["s3_catchup"] = dict(status="FAILED", reason=type(error).__name__)
    try:
        if result.get("s3_catchup", {}).get("status") in ("FAILED", "DEFER_CPU"):
            result["s3"] = dict(verified=False, reason=result["s3_catchup"]["status"])
        else:
            result["s3"] = verify(db, s3, days)
    except Exception as error:
        result["s3"] = dict(verified=False, reason=type(error).__name__)
    pending.write_text(json.dumps(result, indent=2), encoding="utf8")
    try:
        result["pitr"] = recover(db, cid)
    except Exception as error:
        result["pitr"] = dict(verified=False, reason=type(error).__name__)
    result["archiver"] = list(db.execute("select archived_count,failed_count from pg_stat_archiver").fetchone())
    pending.write_text(json.dumps(result, indent=2), encoding="utf8")
    if not keep_pending:
        pending.unlink()
    return result


if __name__ == "__main__":
    bench.EXTENDED = True
    seed = catalog()
    with store() as (s3, sid):
        main(
            lambda db, cid: execute(db, cid, seed, s3, sid),
            REPORT.with_name("C277_P37_LIVE.json"),
            "108s per tier; CPU PG,Nakama,Nakama,SeaweedFS; pg_io reads,writes,hits,extends; physical PostgreSQL backups in local encrypted repo",
            postgres_args=ARGS,
            labels=("A",),
        )
