"""Crossover on one disposable cluster. Only the synthetic Nakama role changes mode."""
import time, statistics
from c277_p33 import MIGRATION
from c277_p01_rpc import main, REPORT, probe, catalog, cpu_us
from c277_p01_daily import setup, provision_virtual_user, _http_post_json, STAGE, require


def workload(db, cid, node, url, key, measurements=None):
    q = db.execute
    user = provision_virtual_user(1, [url], key)
    q(
        """create table public.p33_modes (run text primary key, enabled text);
    create function public.p33_check() returns trigger language plpgsql as $$
    begin
      insert into public.p33_modes values(new.request_id,current_setting('c277.reuse_snapshot_catalog',true));
      return new;
    end $$;
    grant insert on public.p33_modes to ttl_game_runtime;
    create trigger p33_check after insert on log_economy.match_session for each row execute function public.p33_check()"""
    )

    def rpc(name, params):
        lat, status, body, err = _http_post_json(
            url + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **params},
            timeout_s=6,
        )
        require(not err and status == 200 and body.get("success"), (name, status, body.get("code")))
        return lat, body

    def play(tag):
        req = dict(
            stage_id=STAGE,
            level_id="legend",
            hero_id=user["hero_id"],
            request_id=tag,
            combat_items_protocol=1,
            stage_plan_version=1,
        )
        if user["enemy_catalog_ver"] != "0":
            req["enemy_catalog_version"] = user["enemy_catalog_ver"]
        start, body = rpc("start_stage", req)
        if measurements is not None:
            measurements[tag] = body["p37"]
        replay, dup = rpc("start_stage", req)
        assert body["run_id"] == dup["run_id"]
        abandon, _ = rpc("abandon_run", dict(run_id=body["run_id"]))
        return [start, replay, abandon]

    def cpu():
        return [cpu_us(cid), cpu_us(node)]

    results = []
    for i, mode in enumerate(("off", "on", "on", "off", "off", "on")):
        q(f"alter role ttl_game_runtime set c277.reuse_snapshot_catalog='{mode}'")
        setup(db, user, 16, "setup_" + str(i))
        time.sleep(1.4)
        play(f"warm_{i}")
        q("checkpoint")
        a = cpu()
        lsn = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        start = time.monotonic()
        latencies = [play(f"p33_{i}_{j}") for j in range(10)]
        seconds = time.monotonic() - start
        wal = int(
            q("select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)", (lsn,)).fetchone()[0]
        )
        b = cpu()
        count = q(
            "select count(*) from public.p33_modes where enabled=%s and left(run,6)=%s",
            (mode, f"p33_{i}_"),
        ).fetchone()[0]
        assert count == 10, (count, i)
        idle_a = cpu()
        time.sleep(seconds)
        idle_b = cpu()
        net = [v - u - (y - x) for u, v, x, y in zip(a, b, idle_a, idle_b)]
        results.append(
            dict(
                mode=mode,
                starts=count,
                seconds=seconds,
                latency_ms=latencies,
                wal=wal,
                pg_cpu_us=net[0],
                nakama_cpu_us=net[1],
                total_cpu_us=sum(net),
            )
        )
        print(mode, seconds, net, flush=True)
    counts = q(
        """select count(*),count(distinct pack_sha256),count(distinct roadmap_sha256),
       count(*) filter(where status='expired') from log_economy.match_session"""
    ).fetchone()
    assert counts[0] == counts[-1] == 66
    return dict(counts=counts, trials=results)


def run(db, cid, seed):
    db.execute(MIGRATION.read_text())
    return probe(db, cid, seed, workload)


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: run(db, cid, seed),
        REPORT.with_name("C277_P33_RPC.json"),
        "One local Nakama, 6 x 10 Legend starts, retries, abandons. Each block has one excluded warmup.",
        ("postgres", "-c", "autovacuum=off", "-c", "wal_compression=lz4"),
        labels=("A",),
    )
