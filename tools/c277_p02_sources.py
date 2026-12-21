"""Measure additional receipt sources in isolated Nakama clusters."""
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from c277_p01_daily import require, footprint
from c277_p02_race import export_ledger
from c277_p01_rpc import catalog, probe, measured_rpc
from c277_p01_sql import REPORT, main
from c277_p02_consumable import MIGRATION
from logging_virtual_user_sim import _http_post_json, provision_virtual_user

SOURCES = ("talisman_action", "checkin_claim", "tribulation_start", "tribulation_finish")


def exercise(db, cid, node, urls, key, packed):
    baseline = footprint(db)
    if packed:
        db.execute(MIGRATION.read_text(encoding="utf8"))
    results = []
    for trial in range(3):
        user = provision_virtual_user(trial + 1, urls, key)
        uid = user["user_id"]
        measured = measured_rpc(db, cid, node, urls[1], user)
        scope = user["ctx_base"]["server_id"] + ":g" + str(user["ctx_base"]["generation"])

        def call(name, args, index=0, barrier=None):
            if barrier:
                barrier.wait(timeout=10)
            ms, status, body, err = _http_post_json(
                urls[index] + "/v2/rpc/" + name + "?unwrap",
                {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
                {**user["ctx_base"], **args},
                timeout_s=5,
            )
            require(status == 200 and not err and isinstance(body, dict), (status, err))
            return ms, body

        def seed(level):
            values = {
                k: (v, ver)
                for k, v, ver in db.execute(
                    """select collection,value,version from storage
                where user_id=%s and collection in ('player_profiles','player_inventory')""",
                    (uid,),
                )
            }
            p, pv = values["player_profiles"]
            inv, iv = values["player_inventory"]
            p.update(
                level=level,
                exp=100000000 if level == 9 else 0,
                than_luan=dict(level=0 if level == 9 else 1, revision=0),
            )
            if level == 99:
                inv["items"].append(dict(item_id="spirit_root_reset", quantity=5))
            extra = [dict(collection="player_inventory", expected_version=iv, value=inv)]
            db.execute(
                """select log_economy.commit_profile_operation(%s,%s,'probe_seed',%s,'{}',%s,%s,'{"success":true}',%s)""",
                (uid, scope, "seed_" + str(level), pv, json.dumps(p), json.dumps(extra)),
            )

        def state():
            return db.execute(
                """select (select count(*) from log_economy.resource_operation where user_id=%s),
                (select count(*) from log_economy.resource_ledger where user_id=%s),
                (select md5(string_agg(value::text,',' order by collection,key)) from storage where user_id=%s
                 and collection in ('player_profiles','player_inventory'))""",
                (uid, uid, uid),
            ).fetchone()

        history = []

        def action(source, name, args, changed):
            if packed:
                db.execute("delete from log_economy.receipt_compression_source")
            if packed:
                db.execute("insert into log_economy.receipt_compression_source values(%s)", (source,))
            metrics, result = measured(name, args)
            ms = metrics["ms"]
            require(result.get("success") or result.get("ok"), (source, str(result)[:160]))
            before = state()
            replay, loaded = measured(name, args)
            require(loaded == result and before == state(), "first replay")
            barrier = Barrier(2)
            with ThreadPoolExecutor(max_workers=2) as pool:
                retries = [pool.submit(call, name, args, i, barrier) for i in range(2)]
                repeats = [f.result() for f in retries]
            require(
                all(r == result for _, r in repeats),
                (
                    source,
                    "retry",
                    [[k for k in set(result) | set(r) if r.get(k) != result.get(k)] for _, r in repeats],
                ),
            )
            _, conflict = call(name, {**args, **changed}, 1)
            require(
                conflict.get("code") == "OPERATION_CONFLICT" and state() == before,
                (source, str(conflict)[:130]),
            )
            rows = db.execute(
                """select pg_column_size(r),r.packed_result is not null,o.command_hash=r.command_hash,
                coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
                from log_economy.resource_operation o join log_economy.profile_command_receipt r using(operation_id)
                where user_id=%s and source=%s""",
                (uid, source),
            ).fetchall()
            require(len(rows) == 1 and rows[0][2], (source, len(rows)))
            size, codec, _, payload = rows[0]
            history.append((name, args, result))
            results.append(
                dict(
                    source=source,
                    trial=trial,
                    metrics=metrics,
                    replay=replay,
                    row_bytes=size,
                    packed=codec,
                    ms=ms,
                    retry_ms=[t for t, _ in repeats],
                    conflict=conflict["code"],
                    hash_match=True,
                )
            )
            print(source, size, codec, flush=True)
            return result

        seed(99)
        action(
            "talisman_action",
            "talisman_action",
            dict(request_id="reroll", action="reroll_talent"),
            dict(quantity=2),
        )
        _, status = call("daily_checkin_status", {})
        require(status.get("campaign_id"), ("checkin", str(status)[:160]))
        action(
            "checkin_claim",
            "daily_checkin_claim",
            dict(request_id="claim", campaign_id=status["campaign_id"], day=1),
            dict(day=2),
        )
        seed(9)
        start = action(
            "tribulation_start",
            "tribulation_action",
            dict(request_id="run", action="start", combat_items_protocol=1),
            dict(combat_items_protocol=2),
        )
        run = start["profile"]["breakthrough"]["encounter_id"]
        _, prep = call("prepare_combat_items", dict(run_id=run, mode="tribulation"))
        _, closed = call(
            "settle_combat_items",
            dict(
                run_id=run, mode="tribulation", close=True, current=prep["pouch"]["current"], events=[]
            ),
        )
        require(closed.get("success"), str(closed)[:120])
        action(
            "tribulation_finish",
            "tribulation_action",
            dict(action="fail", encounter_id=run, duration_ms=1000),
            dict(duration_ms=2000),
        )
        if packed:
            db.execute("delete from log_economy.receipt_compression_source")
        initial = state()
        for name, args, result in history:
            _, again = call(name, args, 1)
            require(again == result and state() == initial, (name, "historical replay mismatch"))
    closing = footprint(db)
    sizes = {
        name: [a - b for a, b in zip(vals, baseline.get(name, [0] * 4))]
        for name, vals in closing.items()
    }
    batch, store = export_ledger(db)
    require(
        db.execute(
            "select count(*) from log_economy.resource_ledger where exported_at is null"
        ).fetchone()[0]
        == 0,
        "incomplete export",
    )
    db.execute(
        """update log_economy.profile_command_receipt r set created_at=now()-interval '8 days'
        from log_economy.resource_operation o where o.operation_id=r.operation_id and o.source=any(%s)""",
        (list(SOURCES),),
    )
    prune = "select log_economy.prune_profile_command_receipts(clock_timestamp()-interval '7 days',100)"
    db.execute("select log_economy.place_resource_retention_hold(current_date,'p02')")
    require(db.execute(prune).fetchone()[0]["status"] == "HELD", "hold ignored")
    db.execute("select log_economy.release_resource_retention_hold(current_date,'p02')")
    deleted = db.execute(prune).fetchone()[0]["deleted_count"]
    require(deleted == 12, deleted)
    before = state()
    for name, args, result in history:
        _, again = call(name, args, 1)
        require(
            again.get("code") == "OPERATION_RECEIPT_EXPIRED" and state() == before,
            (name, str(again)[:130]),
        )
    return dict(
        trials=results,
        sizes=sizes,
        exported=batch["rows"],
        parquet_bytes=batch["bytes"],
        objects=len(store.objects),
        held=True,
        deleted=deleted,
        expired=len(history),
    )


if __name__ == "__main__":
    seed = catalog()
    modes = iter((False, True))

    def run(db, cid):
        enabled = next(modes)
        return probe(db, cid, seed, lambda *args: exercise(*args, enabled), two_nodes=True)

    main(
        run,
        REPORT.with_name("C277_P02_SOURCES_WAL.json"),
        "Four sources, 3 synthetic users, two nodes per cluster",
    )
