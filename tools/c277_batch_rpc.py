"""Exercise grouped historical results through actual RPCs on two disposable Nakama nodes."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import psycopg
from c277_p02_race import race, catalog, probe, main, REPORT


def check(db, call, state, history, final):
    q = db.execute
    view = "create or replace view log_economy.profile_receipt_decoded with (security_invoker=true) as "
    fallback = (
        q("select pg_get_viewdef('log_economy.profile_receipt_decoded'::regclass)")
        .fetchone()[0]
        .strip()
        .rstrip(";")
    )
    with db.transaction():
        q((Path(__file__).resolve().parents[1] / "tests/fixtures/c277_receipt_batch.sql").read_text())
        q(
            view
            + f"""select r.operation_id,r.command_hash,
           case when r.bid is null then d.result
                else log_economy.test_checked_receipt(b.body[r.slot+1],r.member_hash,r.operation_id)
           end result,r.created_at
           from log_economy.profile_command_receipt r
           left join ({fallback}) d using(operation_id)
           left join log_economy.test_receipt_batch b on b.bid=r.bid"""
        )
    assert q("select count(*) from original").fetchone()[0] == 5

    def exact():
        assert (
            q(
                """select count(*) from original o join log_economy.profile_receipt_decoded d using(operation_id)
           where o.raw=jsonb_build_array(d.result)::text"""
            ).fetchone()[0]
            == 5
        )

    exact()
    compressed = state()
    assert compressed[:3] == (5, 0, 0) and compressed[3:] == final[3:]
    with ThreadPoolExecutor(max_workers=2) as pool:
        for request, expected in history.items():
            pair = [pool.submit(call, i, request) for i in range(2)]
            assert all(f.result() == expected for f in pair)
            assert call(1, request, 2).get("code") == "OPERATION_CONFLICT"
            assert state() == compressed
    try:
        with db.transaction():
            q("update log_economy.test_receipt_batch set body[1]='[{}]' where bid=1")
            exact()
            raise AssertionError("accepted altered receipt")
    except psycopg.errors.RaiseException as exc:
        assert exc.diag.message_primary == "C277_BAD_BLOCK"
    try:
        with db.transaction():
            q("delete from log_economy.test_receipt_batch")
            raise AssertionError("deleted referenced batch")
    except psycopg.errors.ForeignKeyViolation:
        pass
    with db.transaction():
        q(
            """create temp table hydrated as select d.operation_id,d.result,o.packed from
         log_economy.profile_receipt_decoded d join original o using(operation_id);
         update log_economy.profile_command_receipt r set
         result=case when not h.packed then h.result end,
         packed_result=case when h.packed then public.pgp_sym_encrypt(h.result::text,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0') end,
         bid=null,slot=null,member_hash=null from hydrated h where r.operation_id=h.operation_id"""
        )
        q(view + fallback)
        q(
            """alter table log_economy.profile_command_receipt drop constraint receipt_one_result,
           drop column bid,drop column slot,drop column member_hash,
           add constraint receipt_one_result check(num_nonnulls(result,packed_result)=1);
           drop table log_economy.test_receipt_batch;
           drop function log_economy.test_checked_receipt(text,bytea,text)"""
        )
    exact()
    assert state() == final
    return dict(
        grouped=dict(
            rows=5,
            rpc_retries=len(history) * 2,
            conflicts=len(history),
            corruption_blocked=True,
            fk_blocked=True,
            rollback_exact=5,
        )
    )


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(
            db, cid, seed, lambda *args: race(*args, check_batch=check), two_nodes=True
        ),
        REPORT.with_name("C277_KEYED_RPC.json"),
        "Grouped use_consumable receipts then rollback, retry, hold, export and prune",
    )
