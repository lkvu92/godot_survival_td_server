from c277_p13_profile import MODES, MIGRATION, SCHEMA
from c277_p01_daily import STAGE, setup, require
from c277_p01_rpc import catalog, probe
from c277_p01_sql import main, REPORT, cpu_us
from c277_p02_race import export_ledger
from logging_virtual_user_sim import provision_virtual_user, _http_post_json
from statistics import median


def workload(db, cid, node, urls, key, mode):
    db.execute(MIGRATION.read_text())
    db.execute("insert into log_economy.receipt_compression_source values('use_consumable')")
    if mode != "independent":
        db.execute(SCHEMA.read_text())
        db.execute(
            f"""create trigger n_profile_fixture before insert on log_economy.profile_command_receipt
            for each row execute function log_economy.share_profile_fixture('{mode}')"""
        )
    user = provision_virtual_user(1, urls, key)
    uid = user["user_id"]

    def rpc(name, args, index=0):
        ms, status, body, err = _http_post_json(
            urls[index] + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **args},
            timeout_s=5,
        )
        require(not err and body.get("success"), (name, status, str(body)[:140]))
        return ms, body

    def assets():
        return db.execute(
            """select (select count(*) from log_economy.resource_operation where source='use_consumable'),
            (select count(*) from log_economy.resource_ledger l join log_economy.resource_operation o using(operation_id)
               where o.source='use_consumable'),
            (select balance from log_economy.resource_balance where asset_id='gold'),
            (select balance from log_economy.resource_balance where asset_id='gold_talisman')"""
        ).fetchone()

    results = []
    history = []
    for trial in range(3):
        setup(db, user, 60, f"seed_{trial}", consumables=20)
        _, s = rpc(
            "start_sweep",
            dict(
                request_id=f"session_{trial}",
                stage_id=STAGE,
                level_id="legend",
                hero_id=user["hero_id"],
                rounds=60,
            ),
        )
        rpc("finish_sweep", dict(session_id=s["session"]["session_id"], max_cost_gems=100000))
        before = assets()
        calls = []
        times = []
        cpu = cpu_us(cid)
        for i in range(20):
            params = dict(item_id="gold_talisman", quantity=1, request_id=f"p13_{trial}_{i}")
            ms, body = rpc("use_consumable", params)
            times.append(ms)
            calls.append((params, body))
        write_cpu = cpu_us(cid) - cpu
        after = assets()
        delta = [int(a - b) for a, b in zip(after, before)]
        require(delta == [20, 40, 1500000, -20], delta)
        replay = []
        cpu = cpu_us(cid)
        for params, expected in reversed(calls):
            ms, actual = rpc("use_consumable", params, 1)
            require(expected == actual, "historical JSON changed")
            replay.append(ms)
        replay_cpu = cpu_us(cid) - cpu
        require(assets() == after, "replay mutated")
        history.extend(calls)
        rows = db.execute(
            """select count(*),sum(pg_column_size(r)),count(mail_snapshot),count(*) filter(where o.command_hash=r.command_hash)
            from log_economy.profile_command_receipt r join log_economy.resource_operation o using(operation_id)
            where o.source='use_consumable'"""
        ).fetchone()
        bases = db.execute(
            """select count(*),coalesce(sum(pg_column_size(s)),0),coalesce(sum(refs),0)::int
            from log_economy.mail_receipt_snapshot s"""
        ).fetchone()
        require(rows[0] == rows[3] and rows[2] == bases[2], (rows, bases))
        results.append(
            dict(
                delta=delta,
                rows=rows,
                bases=bases,
                write_ms=times,
                replay_ms=replay,
                write_cpu_us=write_cpu,
                replay_cpu_us=replay_cpu,
            )
        )
        print(mode, trial, rows, bases, flush=True)
    if mode != "independent":
        db.execute("alter table log_economy.profile_command_receipt disable trigger n_profile_fixture")
    for params, expected in history[::10]:
        _, actual = rpc("use_consumable", params, 1)
        require(actual == expected, "rollback replay")
    require(assets() == after, "rollback changed assets")
    batch, _ = export_ledger(db)
    db.execute(
        """update log_economy.profile_command_receipt r set created_at=now()-interval '8 days'
        from log_economy.resource_operation o where r.operation_id=o.operation_id and source='use_consumable'"""
    )
    pruned = db.execute(
        "select log_economy.prune_profile_command_receipts(now()-interval '7 days',100)"
    ).fetchone()[0]
    require(
        pruned["deleted_count"] == 60
        and not db.execute("select 1 from log_economy.mail_receipt_snapshot").fetchall(),
        "cleanup",
    )
    return dict(trials=results, exported=batch["rows"], pruned=60, rollback_replays=6)


if __name__ == "__main__":
    seed = catalog()
    modes = iter(MODES)

    def run(db, cid):
        mode = next(modes)
        return probe(db, cid, seed, lambda *args: workload(*args, mode), two_nodes=True)

    main(
        run,
        REPORT.with_name("C277_P13_RPC.json"),
        "Three sweep days, 20 uses then reverse replay on node 2",
        labels=MODES,
    )
