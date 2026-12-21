"""Isolated C277 Legend workload. No player data or credentials from dev."""
import json
import time
from c277_p01_sql import cpu_us
import argparse
from logging_virtual_user_sim import _extract_waves, _wave_counts_sum, build_wave_counters
from c277_p01_sql import main, REPORT
from c277_p01_rpc import catalog, probe, measured_rpc
from logging_virtual_user_sim import provision_virtual_user, _http_post_json

STAGE = "stage_flame_frontier"
TICKET = "campaign_sweep_ticket"


def require(value, detail):
    if not value:
        raise RuntimeError(detail)


def setup(db, user, rounds, tag, consumables=0, extra_items=None):
    uid = user["user_id"]
    rows = db.execute(
        """select collection,value,version from storage where user_id=%s
                      and collection in ('player_profiles','player_inventory')""",
        (uid,),
    ).fetchall()
    objects = {k: (v, ver) for k, v, ver in rows}
    p, pv = objects["player_profiles"]
    inv, iv = objects["player_inventory"]
    stages = db.execute(
        "select id from game_stages where arc_id=(select arc_id from game_stages where id=%s) order by id",
        (STAGE,),
    ).fetchall()
    p.update(
        level=99,
        than_luan=dict(level=1, revision=0),
        stamina=rounds * 3,
        last_stamina_update=int(time.time()),
        stage_grades={STAGE + ":legend": "S"},
        completed_stage_levels=[
            dict(stage_id=k, level_id=m) for k, in stages for m in ("normal", "epic", "legend")
        ],
    )
    p["resources"]["gems"] = 100000
    inv["items"] = [item for item in inv.get("items", []) if item["item_id"] != TICKET] + [
        dict(item_id=TICKET, quantity=rounds)
    ]
    if consumables:
        inv["items"] = [item for item in inv["items"] if item["item_id"] != "gold_talisman"]
        inv["items"].append(dict(item_id="gold_talisman", quantity=consumables))
    if extra_items:
        inv["items"].extend(extra_items)
    extra = [dict(collection="player_inventory", expected_version=iv, value=inv)]
    ctx = user["ctx_base"]
    scope = ctx["server_id"] + ":g" + str(ctx["generation"])
    db.execute(
        """select log_economy.commit_profile_operation(%s,%s,'probe_seed',%s,'{}',%s,%s,'{"success":true}',%s)""",
        (uid, scope, tag, pv, json.dumps(p), json.dumps(extra)),
    )


def footprint(db):
    names = db.execute(
        """select c.relname from pg_class c where relnamespace='log_economy'::regnamespace
        and relkind='r' and pg_relation_size(c.oid)>0 order by 1"""
    ).fetchall()
    from psycopg import sql

    values = {}
    for (name,) in names + [("storage",)]:
        table = sql.Identifier("public" if name == "storage" else "log_economy", name)
        values[name] = db.execute(
            sql.SQL(
                """select count(*),coalesce(sum(pg_column_size(t)),0),
             pg_table_size(%s::regclass),pg_indexes_size(%s::regclass) from {} t"""
            ).format(table),
            (table.as_string(db),) * 2,
        ).fetchone()
    return values


def match(rpc, user, tag, snapshot):
    params = dict(
        stage_id=STAGE,
        level_id="legend",
        hero_id=user["hero_id"],
        request_id=tag,
        combat_items_protocol=1,
        stage_plan_version=1,
    )
    if user["enemy_catalog_ver"] != "0":
        params["enemy_catalog_version"] = user["enemy_catalog_ver"]
    timings = {}
    timings["start"], a = rpc("start_stage", params)
    run = a["run_id"]
    plan = a.get("encounter_plan")
    if not plan:
        timings["plan"], b = rpc("get_stage_plan", dict(run_id=run))
        plan = b["encounter_plan"]
    skills = a.get("wave_skill_ids") or []
    timings["prepare"], p = rpc("prepare_combat_items", dict(run_id=run, mode="campaign"))
    current = p["pouch"]["current"]
    timings["close"], _ = rpc(
        "settle_combat_items", dict(run_id=run, mode="campaign", close=True, current=current, events=[])
    )
    report = dict(
        run_id=run,
        stage_id=STAGE,
        difficulty_id="legend",
        hero_id=user["hero_id"],
        won=True,
        base_exp=int(plan.get("total_exp") or 0),
        killed_enemies=_wave_counts_sum(plan) or int(plan["total_count"]),
        objective_hp_ratio=1.0,
        wave_reached=len(_extract_waves(plan)),
        wave_skill_ids=skills,
        wave_counters=build_wave_counters(plan, len(skills)),
    )
    timings["settle"], result = rpc("award_stage_progression", report)
    paid = snapshot()
    timings["replay"], retry = rpc("award_stage_progression", report)
    require(paid == snapshot(), "replay changed ledger")
    require(
        result == retry,
        (
            "replay mismatch",
            sorted(k for k in set(result) | set(retry) if result.get(k) != retry.get(k)),
        ),
    )
    return timings


def sweep(db, cid, node, url, key):
    user = provision_virtual_user(1, [url], key)
    uid = user["user_id"]
    measured = measured_rpc(db, cid, node, url, user)

    def rpc(name, params):
        if mode == "trace":
            metrics, body = measured(name, params)
            windows.append(dict(name=name, **metrics))
            return metrics["ms"], body
        lat, status, body, err = _http_post_json(
            url + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **params},
            timeout_s=5,
        )
        require(
            not err and isinstance(body, dict) and body.get("success") is True,
            (name, status, err, str(body)[:160]),
        )
        return lat, body

    def snapshot():
        return db.execute(
            """select (select count(*) from log_economy.resource_operation where user_id=%s),
           (select count(*) from log_economy.resource_ledger where user_id=%s),
           (select coalesce(sum(delta),0)::bigint from log_economy.resource_ledger where user_id=%s and asset_id='campaign_sweep_ticket'),
           (select (value->>'stamina')::int from storage where user_id=%s and collection='player_profiles')""",
            (uid,) * 4,
        ).fetchone()

    def counters():
        pg, nk = cpu_us(cid), cpu_us(node)
        db.execute("select pg_stat_force_next_flush()")
        lsn, wal, checkpoints = db.execute(
            """select pg_current_wal_insert_lsn()::text,wal_bytes,
            checkpoints_req+checkpoints_timed from pg_stat_wal cross join pg_stat_bgwriter"""
        ).fetchone()
        reads, hits, writes, read_ms, write_ms = db.execute(
            """select sum(reads),sum(hits),sum(writes),
            sum(read_time),sum(write_time) from pg_stat_io where object='relation'"""
        ).fetchone()
        return dict(
            lsn=lsn,
            wal=int(wal),
            checkpoints=checkpoints,
            pg_cpu_us=pg,
            nakama_cpu_us=nk,
            reads=int(reads),
            hits=int(hits),
            writes=int(writes),
            read_ms=float(read_ms),
            write_ms=float(write_ms),
        )

    results = []
    for day, manual in scenarios:
        for trial in range(repeats):
            remaining = day
            pending = manual
            while remaining:
                rounds = min(60, remaining)
                farm = min(rounds, pending)
                remaining -= rounds
                pending -= farm
                tag = f"p01_{day}_{manual}_{trial}_{remaining}"
                setup(db, user, rounds, tag)
                db.execute("checkpoint")
                before = snapshot()
                batches = []
                opening = footprint(db)
                counters_before = counters()
                started = time.monotonic()
                matches = []
                windows = []
                for i in range(farm):
                    matches.append(match(rpc, user, tag + "_" + str(i), snapshot))
                    if (i + 1) % 10 == 0:
                        print(tag, i + 1, flush=True)
                mid = snapshot()
                left = rounds - farm
                while left:
                    n = min(left, 100)
                    req = dict(
                        stage_id=STAGE,
                        level_id="legend",
                        hero_id=user["hero_id"],
                        rounds=n,
                        request_id=tag + "_" + str(left),
                    )
                    start, a = rpc("start_sweep", req)
                    sid = a["session"]["session_id"]
                    retry, b = rpc("start_sweep", req)
                    require(b["session"]["session_id"] == sid, "session mismatch")
                    finish = dict(session_id=sid, max_cost_gems=100000)
                    elapsed, c = rpc("finish_sweep", finish)
                    require(
                        c["session"]["completed_rounds"] == n and c["session"]["status"] == "completed",
                        str(c["session"])[:240],
                    )
                    paid = snapshot()
                    replay, d = rpc("finish_sweep", finish)
                    require(d.get("duplicate") and paid == snapshot(), "duplicate charge")
                    batches.append(
                        dict(n=n, start_ms=start, retry_ms=retry, finish_ms=elapsed, replay_ms=replay)
                    )
                    left -= n
                after = snapshot()
                require(
                    after[2] - mid[2] == farm - rounds and before[3] - after[3] == 3 * rounds,
                    (before, after),
                )
                elapsed_s = time.monotonic() - started
                time.sleep(1.2)
                counters_after = counters()
                gross = {
                    key: counters_after[key] - value
                    for key, value in counters_before.items()
                    if key != "lsn"
                }
                gross["wal_records"] = db.execute(
                    "select sum(record_length) from pg_get_wal_records_info(%s,%s)",
                    (counters_before["lsn"], counters_after["lsn"]),
                ).fetchone()[0]
                closing = footprint(db)
                sizes = {
                    name: [a - b for a, b in zip(vals, opening.get(name, [0] * 4))]
                    for name, vals in closing.items()
                }
                results.append(
                    dict(
                        day=day,
                        trial=trial,
                        windows=windows,
                        gross=gross,
                        elapsed_s=elapsed_s,
                        matches=matches,
                        sizes=sizes,
                        rounds=rounds,
                        batches=batches,
                        mid=mid,
                        before=before,
                        after=after,
                    )
                )
                print(tag, after, gross, flush=True)
    if args.io:
        import subprocess

        log = subprocess.run(["docker", "logs", cid], capture_output=True, check=True)
        results[-1]["cluster_lock_waits_over_100ms"] = (log.stdout + log.stderr).count(
            b"still waiting for"
        )
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("trace", "smoke", "sweep", "mixed", "farm"))
    parser.add_argument("--io", action="store_true")
    args = parser.parse_args()
    mode = args.mode
    suffix = "_IO" if args.io else "_FLUSH" if mode == "trace" else ""
    pg_args = (
        "postgres",
        "-c",
        "wal_compression=lz4",
        "-c",
        "checkpoint_timeout=900",
        "-c",
        "autovacuum=off",
    )
    if args.io:
        pg_args += (
            "-c",
            "track_io_timing=on",
            "-c",
            "log_lock_waits=on",
            "-c",
            "deadlock_timeout=100ms",
        )
    scenarios = {
        "trace": [(3, 1)],
        "smoke": [(3, 1)],
        "sweep": [(83, 0), (140, 0)],
        "mixed": [(140, 20)],
        "farm": [(83, 83), (140, 140)],
    }[mode]
    repeats = 1 if mode == "smoke" else 3
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, sweep),
        REPORT.with_name(f"C277_P01_DAY_{mode.upper()}{suffix}.json"),
        f"Legend {mode}, instant sweep. sizes = rows, row bytes, table with TOAST, indexes",
        pg_args,
    )
