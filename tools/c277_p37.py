"""P3.7 mixed load on disposable C277 fixtures."""
import asyncio, math, time, json
from concurrent.futures import ThreadPoolExecutor
import aiohttp
from c277_p01_rpc import main, probe, catalog, REPORT, docker
from c277_p01_daily import STAGE, setup, match, provision_virtual_user, _http_post_json


import sys
import psutil
import psycopg
from logging_cold_archive_worker import DATASETS, _fetch_rows, _encode_parquet

EXTENDED = "--extended" in sys.argv


def instrument(path, extra=()):
    """Wrap only copied functions in each disposable Nakama VM."""
    for file in (path / "build/index.js", path / "modules/build/index.js"):
        src = file.read_text(encoding="utf8")
        for name in (
            "economyCampaignPrepareStart",
            "economyCampaignCommitStart",
            "economyCampaignSnapshot",
            "economyMatchStartCommit",
            "attachCombatStartBundle",
            *extra,
        ):
            marker = "function " + name + "("
            if src.count(marker) != 1:
                raise ValueError(name)
            wrapper = """function NAME(){
              var p37Times=p37State(); if (!p37Times) return original_NAME.apply(null,arguments);
              var t=Date.now();
              try {return original_NAME.apply(null,arguments);}
              finally {p37Times.NAME=(p37Times.NAME||0)+Date.now()-t;}
            }
            function original_NAME(""".replace(
                "NAME", name
            )
            src = src.replace(marker, wrapper)
        marker = "function linkedRpc_start_stage("
        if src.count(marker) != 1:
            raise ValueError(marker)
        src = src.replace(
            marker,
            """var p37State=(function(){var value=null; return function(v){ if(arguments.length) value=v; return value; };})();
        function linkedRpc_start_stage(ctx,logger,nk,payload){
          var t=Date.now();
          var p37Times=p37State({});
          try {
            var out=JSON.parse(original_p37(ctx,logger,nk,payload));
            p37Times.server=Date.now()-t;
            out.p37=p37Times;
            return JSON.stringify(out);
          } finally {p37State(null);}
        }
        function original_p37(""",
        )
        file.write_text(src, encoding="utf8")


def maintenance(db, cid):
    t = time.perf_counter()
    sizes = {}
    with db.cursor(row_factory=psycopg.rows.dict_row) as cur:
        day = db.execute("select (now() at time zone 'UTC')::date").fetchone()[0]
        for dataset in DATASETS:
            rows = _fetch_rows(cur, dataset, day)
            sizes[dataset] = [len(rows), len(_encode_parquet(dataset, rows))]
    encoded = time.perf_counter()
    dump = len(docker("exec", cid, "pg_dump", "-Fc", "-U", "nakama", "nakama"))
    return dict(
        parquet=sizes,
        encode_s=encoded - t,
        dump_bytes=dump,
        dump_s=time.perf_counter() - encoded,
    )


def sample(container):
    return list(
        map(
            int,
            docker(
                "exec",
                container,
                "cat",
                "/sys/fs/cgroup/cpuacct/cpuacct.usage",
                "/sys/fs/cgroup/memory/memory.usage_in_bytes",
            ).split(),
        )
    )


def io(db):
    return db.execute(
        "select sum(reads)::bigint,sum(writes)::bigint,sum(hits)::bigint,sum(extends)::bigint from pg_stat_io where object='relation'"
    ).fetchone()


def play(db, url, user, tag, times, retry_log=None):
    settled = False

    def rpc(name, params):
        nonlocal settled
        start = time.perf_counter()
        payload = {**user["ctx_base"], **params}
        endpoint = url + "/v2/rpc/" + name + "?unwrap"
        headers = {"Authorization":"Bearer "+user["token"],"Content-Type":"application/json"}
        sent_ms = time.time_ns() // 1000000
        _, status, body, err = _http_post_json(endpoint, headers, payload, timeout_s=6)
        # Only recover transport failures on operations with an exact replay contract.
        replayable = ((name=="start_stage" and params.get("request_id")) or
                      (name=="award_stage_progression" and params.get("run_id")) or
                      (name=="settle_combat_items" and params.get("run_id") and params.get("close") is True))
        if retry_log is not None and status==0 and replayable:
            failure = err if isinstance(err,str) and err.isidentifier() else "transport"
            time.sleep(0.25)
            sent_ms = time.time_ns() // 1000000
            _, status, body, err = _http_post_json(endpoint,headers,payload,timeout_s=6)
            retry_log.append(dict(rpc=name,error=failure,
                recovered=bool(not err and status==200 and isinstance(body,dict) and body.get("success"))))
        if (
            err
            or status != 200
            or not isinstance(body, dict)
            or not body.get("success")
        ):
            code = str(body.get("code", "")) if isinstance(body, dict) else ""
            raise RuntimeError(f"{name}_{status}_{code if code.isidentifier() else 'UNKNOWN'}")
        if name == "award_stage_progression":
            if settled:
                name = "settlement_retry"
            settled = True
        if "_p397" in body:
            entered, exited = body.pop("_p397")
            times.extend([(name+".to_js",entered-sent_ms),(name+".js",exited-entered),
                          (name+".from_js",time.time_ns()//1000000-exited)])
        if EXTENDED and name == "start_stage":
            times.extend(body.pop("p37", {}).items())
        if name in ("award_stage_progression", "settlement_retry") and "_p396" in body:
            prefix = "award." if name == "award_stage_progression" else "replay."
            times.extend((prefix + k, v) for k, v in body.pop("_p396").items())
        times.append((name, 1000 * (time.perf_counter() - start)))
        return 0, body

    def snapshot():
        return db.execute(
            """select asset_type,asset_id,count(*),sum(delta) from
            log_economy.resource_ledger where user_id=%s group by 1,2 order by 1,2""",
            (user["user_id"],),
        ).fetchall()

    match(rpc, user, tag, snapshot)
    if EXTENDED and int(tag.split("_")[-1]) % 6 == int(tag.split("_")[-2]) % 6:
        _, started = rpc("start_sweep", dict(stage_id=STAGE, level_id="legend", hero_id=user["hero_id"], rounds=6, request_id=tag+"_sweep"))
        sid = started["session"]["session_id"]
        try:
            _, finished = rpc("finish_sweep", dict(session_id=sid, max_cost_gems=100000))
        except RuntimeError as error:
            # A timeout or version conflict may leave a committed result. Read it
            # before the next game, then retry only the same session identifier.
            if not str(error).startswith("finish_sweep_"):
                raise
            _, state = rpc("get_sweep_status", {})
            session = state.get("session") or {}
            if session.get("session_id") != sid:
                raise
            if session.get("status") == "completed":
                finished = state
            elif session.get("status") == "running":
                _, finished = rpc("finish_sweep", dict(session_id=sid, max_cost_gems=100000))
            else:
                raise
        if finished["session"]["completed_rounds"] != 6 or finished["session"]["status"] != "completed":
            raise RuntimeError("sweep_incomplete")


def summary(values):
    a = sorted(values)
    if not a:
        return dict(n=0, p95_ms=None, p99_ms=None)
    return dict(
        n=len(a),
        p95_ms=round(a[math.ceil(0.95 * len(a)) - 1], 2),
        p99_ms=round(a[math.ceil(0.99 * len(a)) - 1], 2),
    )


async def run(db, cid, node, urls, key, continuous=None, trials=7, interval=9, actor_count=24, tiers=(500, 1000)):
    network = json.loads(
        docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", node)
    )
    net = next(iter(network))
    ids = json.loads(docker("network", "inspect", net))[0]["Containers"]
    containers = [cid] + sorted(i for i in ids if not i.startswith(cid))
    assert len(containers) == 3
    sockets, records = [], []
    async with aiohttp.ClientSession(
        connector=aiohttp.TCPConnector(limit=1300),
        timeout=aiohttp.ClientTimeout(total=30),
    ) as client:
        gate = asyncio.Semaphore(12)

        # Keep consuming control frames while actors are between measured RPCs.
        # aiohttp only handles server ping/pong inside receive().
        readers = {}
        async def receive_frames(ws, inbox):
            try:
                async for frame in ws:
                    if frame.type == aiohttp.WSMsgType.TEXT:
                        message = frame.json()
                        if "cid" in message:
                            inbox.put_nowait(message)
            finally:
                inbox.put_nowait(None)

        async def connect(i):
            async with gate:
                url = urls[i % 2]
                async with client.post(
                    url + "/v2/account/authenticate/custom?create=true",
                    auth=aiohttp.BasicAuth(key, ""),
                    json={"id": f"bench_user_{i:06}"},
                ) as resp:
                    token = (await resp.json())["token"]
                ws = await client.ws_connect(
                    url + "/ws",
                    params={"token": token, "format": "json", "status": "false"},
                )
                if continuous:
                    inbox = asyncio.Queue()
                    readers[ws] = (inbox, asyncio.create_task(receive_frames(ws, inbox)))
                sockets.append((ws, url, token))

        async def background(i, item, seq=None):
            seq = trial if seq is None else seq
            ws, url, token = item
            await asyncio.sleep(i * interval / n)
            start = time.perf_counter()
            await ws.send_json({"cid": str(seq), "ping": {}})
            while True:
                msg = await asyncio.wait_for(readers[ws][0].get(),timeout=6) if continuous else await ws.receive_json(timeout=6)
                if msg is None:
                    raise RuntimeError(f"WS_CLOSED_{ws.close_code}")
                if msg.get("cid") == str(seq):
                    assert "pong" in msg
                    break
            mid = time.perf_counter()
            async with client.post(
                url + "/v2/rpc/list_servers?unwrap=true",
                headers={"Authorization": "Bearer " + token},
                json={},
            ) as resp:
                assert resp.status == 200 and "servers" in await resp.json(
                    content_type=None
                )
            return (mid - start) * 1000, (time.perf_counter() - mid) * 1000

        def onboard(i):
            for attempt in range(4):
                try:
                    return provision_virtual_user(i, urls, key)
                except RuntimeError as exc:
                    if (
                        not str(exc).startswith("Auth failed")
                        or "HTTP_503" not in str(exc)
                        or attempt == 3
                    ):
                        raise
                    time.sleep(1)

        with ThreadPoolExecutor(5) as workers:
            actors = list(workers.map(onboard, range(1, actor_count + 1)))
        for i, u in enumerate(actors):
            setup(db, u, 60 if continuous else 50, f"seed_p37_{i}")
        for n in tiers:
            await asyncio.gather(*(connect(i) for i in range(len(sockets), n)))
            print("connected", n, flush=True)
            if continuous:
                records.append(
                    await continuous(n, actors, urls, sockets, background, containers)
                )
                continue
            for trial in range(trials if EXTENDED else 3):
                users = actors[: 12 if n == 500 else 24]
                times = []

                async def game(i, user):
                    await asyncio.sleep(i * 9 / len(users))
                    await asyncio.to_thread(
                        play, db, urls[i % 2], user, f"p37_{n}_{trial}_{i}", times
                    )

                with ThreadPoolExecutor(3) as pool:
                    io0 = io(db)
                    before = list(pool.map(sample, containers))
                    lsn = db.execute(
                        "select pg_current_wal_insert_lsn()::text"
                    ).fetchone()[0]
                    start = time.perf_counter()
                    psutil.cpu_percent()

                    async def maintain():
                        await asyncio.sleep(3)
                        return await asyncio.to_thread(maintenance, db, cid)

                    worker = (
                        asyncio.create_task(maintain())
                        if EXTENDED and trial in (1, 3, 5)
                        else None
                    )
                    results = await asyncio.gather(
                        *(background(i, w) for i, w in enumerate(sockets)),
                        *(game(i, u) for i, u in enumerate(users)),
                        return_exceptions=True,
                    )
                    work = await worker if worker else None
                    host = psutil.cpu_percent()
                    duration = time.perf_counter() - start
                    wal = db.execute(
                        "select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)",
                        (lsn,),
                    ).fetchone()[0]
                    after = list(pool.map(sample, containers))
                good = [r for r in results[:n] if isinstance(r, tuple)]
                errors = [
                    type(r).__name__
                    + (
                        ":" + str(r)
                        if type(r) == RuntimeError and str(r).isidentifier()
                        else ""
                    )
                    for r in results
                    if isinstance(r, Exception)
                ]
                record = dict(
                    ccu=n,
                    trial=trial,
                    host_cpu_pct=host,
                    maintenance=work,
                    seconds=duration,
                    wal_bytes=int(wal),
                    background_ok=len(good),
                    games_ok=results[n:].count(None),
                    games=len(users),
                    errors=errors,
                    metrics=[],
                    rpc={
                        k: summary([v for name, v in times if name == k])
                        for k in sorted(set(k for k, v in times))
                    },
                )
                if good:
                    record.update(
                        ping=summary([r[0] for r in good]),
                        list_servers=summary([r[1] for r in good]),
                    )
                for a, b in zip(before, after):
                    record["metrics"].append(
                        dict(
                            cores=(b[0] - a[0]) / 1e9 / duration,
                            memory_end=b[1],
                            cpu_ns=b[0] - a[0],
                        )
                    )
                record["pg_io"] = [y - x for x, y in zip(io0, io(db))]
                record["sessions"] = list(
                    db.execute(
                        "select count(*),count(*) filter(where status='settled' and verdict='accepted') from log_economy.match_session"
                    ).fetchone()
                )
                records.append(record)
                print(
                    n,
                    trial,
                    len(good),
                    record["games_ok"],
                    errors[:3],
                    record["sessions"],
                    flush=True,
                )
                if not record["games_ok"]:
                    raise RuntimeError("no games completed")
        await asyncio.gather(*(w.close() for w, _, _ in sockets))
        await asyncio.gather(*(task for _,task in readers.values()))
    return records


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(
            db,
            cid,
            seed,
            lambda *a: asyncio.run(run(*a)),
            True,
            instrument if EXTENDED else None,
        ),
        REPORT.with_name(
            "C277_P37_PROFILE.json" if EXTENDED else "C277_P37_RERUN.json"
        ),
        "WS ping + HTTP list_servers, separate Legend actors; metrics PG,NK,NK; pg_io relation reads,writes,hits,extends",
        labels=("A",),
    )
