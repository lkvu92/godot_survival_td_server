"""Use two actual Nakama nodes per disposable DB. Never write to dev."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import tempfile
import logging_export_worker as exporter
from psycopg.conninfo import make_conninfo
from c277_p01_daily import setup, require
from c277_p01_rpc import catalog, probe
from c277_p01_sql import REPORT, main
from c277_p02_consumable import MIGRATION
from logging_virtual_user_sim import provision_virtual_user, _http_post_json


class MemoryStore:
    def __init__(self):
        self.objects = {}

    def put(self, key, data):
        require(self.objects.setdefault(key, data) == data, "object collision")

    def get(self, key, limit):
        data = self.objects[key]
        require(len(data) <= limit, "object too large")
        return data


def export_ledger(db):
    database = exporter.Database(make_conninfo(db.info.dsn, password=db.info.password))
    store = MemoryStore()
    try:
        with tempfile.TemporaryDirectory() as tmp:
            spool = exporter.Spool(tmp, 64 * 1024 * 1024)
            result = exporter.run_once(database, store, spool, "p02")
            require(result["status"] == "marked", result)
            require(
                exporter.run_once(database, store, spool, "p02")["status"] == "idle", "export repeated"
            )
    finally:
        database.close()
    return result, store


def export_and_prune(db, call):
    result, store = export_ledger(db)
    exported = db.execute(
        """select count(*) from log_economy.resource_ledger l join
        log_economy.resource_operation o using(operation_id) where o.source='use_consumable'
        and l.exported_at is not null"""
    ).fetchone()[0]
    require(exported == 10, exported)
    db.execute(
        """update log_economy.profile_command_receipt r set created_at=now()-interval '8 days'
        from log_economy.resource_operation o where o.operation_id=r.operation_id and o.source='use_consumable'"""
    )
    prune = "select log_economy.prune_profile_command_receipts(clock_timestamp()-interval '7 days',100)"
    db.execute("select log_economy.place_resource_retention_hold(current_date,'p02')")
    require(db.execute(prune).fetchone()[0]["status"] == "HELD", "hold ignored")
    db.execute("select log_economy.release_resource_retention_hold(current_date,'p02')")
    deleted = db.execute(prune).fetchone()[0]["deleted_count"]
    require(deleted == 5, deleted)
    before = db.execute("select count(*) from log_economy.resource_ledger").fetchone()
    for i in range(2):
        for request in ("plain", "race_0", "rollback"):
            require(call(i, request).get("code") == "OPERATION_RECEIPT_EXPIRED", "replay after prune")
            require(call(i, request, 2).get("code") == "OPERATION_CONFLICT", "conflict after prune")
    require(
        db.execute("select count(*) from log_economy.resource_ledger").fetchone() == before,
        "ledger changed",
    )
    return dict(
        exported=exported,
        parquet_bytes=result["bytes"],
        objects=len(store.objects),
        deleted=deleted,
        held=True,
        expired=6,
        conflicts=6,
    )


def race(db, cid, node, urls, key, check_batch=None):
    user = provision_virtual_user(1, urls, key)
    setup(db, user, 10, "seed_race", consumables=20)
    db.execute(MIGRATION.read_text(encoding="utf8"))

    def call(index, request, quantity=1, barrier=None):
        if barrier:
            barrier.wait(timeout=10)
        latency, status, body, err = _http_post_json(
            urls[index] + "/v2/rpc/use_consumable?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {
                **user["ctx_base"],
                "request_id": request,
                "item_id": "gold_talisman",
                "quantity": quantity,
            },
            timeout_s=5,
        )
        require(not err and status == 200 and isinstance(body, dict), (status, err))
        return body

    def state():
        return db.execute(
            """select count(*),count(r.packed_result),count(r.result),
           count(*) filter(where o.command_hash=r.command_hash),
           (select count(*) from log_economy.resource_ledger l join log_economy.resource_operation a
             using(operation_id) where a.source='use_consumable'),
           (select balance from log_economy.resource_balance where asset_id='gold_talisman'),
           (select balance from log_economy.resource_balance where asset_id='gold')
           from log_economy.resource_operation o join log_economy.profile_command_receipt r using(operation_id)
           where o.source='use_consumable'"""
        ).fetchone()

    old = call(0, "plain")
    require(old.get("success"), str(old)[:120])
    initial = state()
    require(initial[:4] == (1, 0, 1, 1), initial)
    db.execute("insert into log_economy.receipt_compression_source values('use_consumable')")
    history = {"plain": old}
    attempts = []
    for i in range(3):
        request = f"race_{i}"
        barrier = Barrier(2)
        before = state()
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(call, k, request, 1, barrier) for k in (0, 1)]
            answers = [f.result() for f in futures]
        require(
            all(a.get("success") for a in answers) and answers[0] == answers[1],
            [(a.get("success"), a.get("code")) for a in answers],
        )
        history[request] = answers[0]
        after = state()
        delta = [int(x - y) for x, y in zip(after, before)]
        require(delta == [1, 1, 0, 1, 2, -1, 75000], delta)
        conflict = call(1, request, 2)
        require(conflict.get("code") == "OPERATION_CONFLICT" and state() == after, str(conflict)[:120])
        attempts.append(dict(delta=delta, conflict=conflict["code"]))
    db.execute("delete from log_economy.receipt_compression_source where source='use_consumable'")
    last = call(0, "rollback")
    require(last.get("success"), str(last)[:100])
    final = state()
    require(final[:5] == (5, 3, 2, 5, 10), final)
    extra = check_batch(db, call, state, history, final) if check_batch else {}
    for request, answer in history.items():
        for k in (0, 1):
            require(call(k, request) == answer and state() == final, "historical replay mismatch")
    return dict(
        **extra,
        retention=export_and_prune(db, call),
        nodes=2,
        attempts=attempts,
        final=[int(x) for x in final],
        historical_reads=2 * len(history),
    )


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, race, two_nodes=True),
        REPORT.with_name("C277_P02_RETENTION.json"),
        "two Nakama nodes, mixed codecs, simultaneous retry, conflict, rollback",
    )
