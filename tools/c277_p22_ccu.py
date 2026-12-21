import asyncio, aiohttp, time, statistics, math
from c277_p01_rpc import catalog, probe, main, REPORT, cpu_us


async def run(db, cid, node, urls, key):
    sockets = []
    auth = []
    records = []
    async with aiohttp.ClientSession(
        connector=aiohttp.TCPConnector(limit=1200), timeout=aiohttp.ClientTimeout(total=30)
    ) as client:
        gate = asyncio.Semaphore(12)

        async def connect(i):
            async with gate:
                url = urls[i % 2]
                async with client.post(
                    url + "/v2/account/authenticate/custom?create=true",
                    auth=aiohttp.BasicAuth(key, ""),
                    json={"id": f"bench_user_{i:06}"},
                ) as resp:
                    assert resp.status == 200, resp.status
                    token = (await resp.json())["token"]
                auth.append((url, token))
                sockets.append(
                    await client.ws_connect(
                        url + "/ws", params={"token": token, "format": "json", "status": "false"}
                    )
                )

        async def ping(i, ws, trial):
            await asyncio.sleep((i % 100) * 0.01)
            start = time.perf_counter()
            await ws.send_json({"cid": str(trial), "ping": {}})
            while True:
                reply = await ws.receive_json(timeout=6)
                if reply.get("cid") == str(trial):
                    assert "pong" in reply, list(reply)
                    return (time.perf_counter() - start) * 1000

        async def rpc(i, ws, trial):
            url, token = auth[i]
            await asyncio.sleep((i % 100) * 0.03)
            start = time.perf_counter()
            async with client.post(
                url + "/v2/rpc/list_servers?unwrap=true",
                headers={"Authorization": "Bearer " + token},
                json={},
            ) as resp:
                body = await resp.json(content_type=None)
                assert resp.status == 200 and "servers" in body, list(body)[:5]
            return (time.perf_counter() - start) * 1000

        for n in (500, 1000):
            await asyncio.gather(*(connect(i) for i in range(len(sockets), n)))
            for op in (ping, rpc):
                for trial in range(3):
                    pgcpu = cpu_us(cid)
                    nodecpu = cpu_us(node)
                    lsn = db.execute("select pg_current_wal_insert_lsn()::text").fetchone()[0]
                    t = time.perf_counter()
                    values = await asyncio.gather(
                        *(op(i, w, trial) for i, w in enumerate(sockets)), return_exceptions=True
                    )
                    elapsed = time.perf_counter() - t
                    times = sorted(v for v in values if isinstance(v, float))
                    if not times:
                        raise RuntimeError(str(values[0])[:90])
                    wal = int(
                        db.execute(
                            "select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)", (lsn,)
                        ).fetchone()[0]
                    )
                    records.append(
                        dict(
                            db_cpu_us=cpu_us(cid) - pgcpu,
                            second_node_cpu_us=cpu_us(node) - nodecpu,
                            wal_lsn_bytes=wal,
                            p99_ms=times[math.ceil(0.99 * len(times)) - 1],
                            operation=op.__name__,
                            ccu=n,
                            trial=trial,
                            seconds=elapsed,
                            ok=len(times),
                            failed=n - len(times),
                            median_ms=statistics.median(times),
                            p95_ms=times[math.ceil(0.95 * len(times)) - 1],
                        )
                    )
                    print(records[-1], flush=True)
        await asyncio.gather(*(ws.close() for ws in sockets))
    return records


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, lambda *args: asyncio.run(run(*args)), True),
        REPORT.with_name("C277_P22_CCU.json"),
        "Authenticated persistent WebSocket ping and HTTP list_servers across two local Nakama nodes; no gameplay throughput inference",
        labels=("A",),
    )
