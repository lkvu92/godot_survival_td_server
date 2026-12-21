"""Compare sealed batches with original rows on a disposable Nakama DB only."""
import time, argparse
from c277_p01_rpc import catalog, probe, main, REPORT
import c277_p01_daily as daily

# Preserve every unlisted field on the shadow copy, including unique request keys.
formats = {
    "match_session": (
        "match_id",
        "user_id,scope,started_at::date",
        "started_at",
        ["snapshot", "submitted_report", "result"],
    ),
    "profile_command_receipt": (
        "operation_id",
        "o.user_id,o.scope,r.created_at::date",
        "r.created_at",
        ["result", "packed_result"],
    ),
    "settlement_event_attribution": (
        "operation_id",
        "o.user_id,o.scope,o.op_date",
        "o.created_at",
        ["plans", "applied"],
    ),
    "resource_operation": ("operation_id", "user_id,scope,op_date", "created_at", ["result"]),
}


def pack(db, table, width, trial, cid=None, native=False, capture=None):
    q = db.execute
    pk, group, order, cols = formats[table]
    receipt = table == "profile_command_receipt"
    join = (
        " join resource_operation o using(operation_id)"
        if receipt or table == "settlement_event_attribution"
        else ""
    )
    keep = ",".join(
        "r." + k
        for k, in q(
            "select attname from pg_attribute where attrelid=%s::regclass and attnum>0 and not attisdropped order by attnum",
            (table,),
        )
        if k not in cols
    )
    fields = ",".join("r." + k for k in cols)
    data = (
        "jsonb_build_array(coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb))"
        if receipt
        else f"jsonb_build_array({fields})"
    )
    where = "r.mail_snapshot is null and " if receipt else ""
    if table == "match_session":
        where += "r.status='settled' and "
    # Only include rows from the exact P0.1 windows. The setup grants and pre-existing rows are excluded.
    q(
        f"""create temp table src as select r.{pk} id,{data} body,pg_column_size(r) bytes,
      dense_rank() over(order by {group}) cohort,
      row_number() over(partition by {group} order by {order},r.{pk})-1 pos
      from {table} r {join} where {where}r.{pk} in (select id from ids_{table} where trial={trial})"""
    )
    q(
        f"""create temp table batch as select row_number() over()::int bid,cohort,pos/{width} chunk,
      jsonb_agg(jsonb_build_array(id,body) order by pos)::text raw from src group by cohort,pos/{width}"""
    )
    start = time.perf_counter()
    extra = ""
    if native == "keyed":
        q(
            """create temp table payload(bid int primary key, body text[] not null);
        alter table payload alter column body set compression pglz;
        insert into payload select bid,array(select (value->1)::text from jsonb_array_elements(raw::jsonb) with ordinality e(value,i) order by i) from batch"""
        )
        extra = ",sha256(convert_to(to_jsonb(s.id)::text||':'||s.body::text,'UTF8')) member_hash"
    elif native:
        q(
            """create temp table payload(bid int primary key, body text[] not null);
        alter table payload alter column body set compression pglz;
        insert into payload select bid,array(select value::text from jsonb_array_elements(raw::jsonb) with ordinality e(value,i) order by i) from batch"""
        )
        extra = ",sha256(convert_to(jsonb_build_array(s.id,s.body)::text,'UTF8')) member_hash"
    else:
        q(
            """create temp table payload(bid int primary key, digest bytea not null, body bytea not null);
        alter table payload alter column body set storage external;
        insert into payload select bid,sha256(convert_to(raw,'UTF8')),public.pgp_sym_encrypt(raw,'c277-block-v1','compress-algo=2,compress-level=6,s2k-mode=0') from batch"""
        )
    q(
        f"""create temp table refs as select {keep},b.bid,(s.pos%{width})::smallint slot{extra}
      from {table} r join src s on s.id=r.{pk} join batch b on b.cohort=s.cohort and b.chunk=s.pos/{width};
      alter table refs add primary key({pk}); alter table refs add unique(bid,slot);
      alter table refs add foreign key(bid) references payload(bid)"""
    )
    if table == "match_session":
        q("alter table refs add unique(user_id,scope,request_id)")
    if table == "resource_operation":
        q(
            "alter table refs add unique(operation_id,op_date);create index on refs(user_id,scope,created_at desc)"
        )
    if receipt:
        q("create index on refs(created_at,operation_id)")
    elapsed = time.perf_counter() - start
    # Compare id, canonical JSON including decimal precision, and every retained field.
    retained = "to_jsonb(r)" + "".join(f"-'{k}'" for k in cols)
    if native == "keyed":
        q(
            f"""create temp table decoded as select bid,jsonb_agg(jsonb_build_array(a.{pk},p.body[a.slot+1]::jsonb) order by a.slot) raw from refs a join payload p using(bid) group by bid"""
        )
        assert not q(
            f"""select from refs a join payload p using(bid)
         where sha256(convert_to(to_jsonb(a.{pk})::text||':'||p.body[a.slot+1],'UTF8')) is distinct from a.member_hash"""
        ).fetchall()
    elif native:
        q(
            """create temp table decoded as select bid,array_to_json(body)::text unused,
          (select jsonb_agg(m::jsonb order by i) from unnest(body) with ordinality e(m,i)) raw from payload"""
        )
        assert not q(
            """select from refs a join payload p using(bid)
         where sha256(convert_to(p.body[a.slot+1],'UTF8')) is distinct from a.member_hash"""
        ).fetchall()
    else:
        q(
            """create temp table decoded as select bid,digest,public.pgp_sym_decrypt(body,'c277-block-v1') raw from payload"""
        )
        assert not q("select 1 from decoded where sha256(convert_to(raw,'UTF8'))<>digest").fetchall()
    n, raw = q("select count(*),sum(bytes) from src").fetchone()
    ok = q(
        f"""select count(*) from refs a join decoded d using(bid)
      join src s on s.id=a.{pk} join {table} r on r.{pk}=a.{pk}
      where (d.raw::jsonb->a.slot::int)::text=jsonb_build_array(s.id,s.body)::text
      and (to_jsonb(a)-'bid'-'slot'-'member_hash')::text=({retained})::text"""
    ).fetchone()[0]
    assert ok == n and n > 0, (table, n, ok)

    def size(k):
        return q(
            f"select count(*),sum(pg_column_size(t)),pg_table_size('{k}'),pg_indexes_size('{k}') from {k} t"
        ).fetchone()

    refs, blocks = size("refs"), size("payload")
    reads = {}
    if cid:
        from c277_block_read import measure

        reads = measure(db, cid, table, pk, data, native)
    if capture:
        capture(table, pk, cols)
    q("drop table decoded,refs,payload,batch,src")
    return dict(
        reads=reads,
        count=n,
        original=raw,
        refs=refs,
        blocks=blocks,
        verified=ok,
        delta=raw - refs[1] - blocks[1],
        pack_seconds=elapsed,
    )


def run(db, cid, node, url, key):
    daily.mode = "mixed"
    daily.args = daily.argparse.Namespace(io=False)
    daily.scenarios = [(140, 20)]
    daily.repeats = 1 if args.read and not args.keyed else 3
    q = db.execute
    q("set search_path=log_economy,public")
    for table, (pk, *_) in formats.items():
        q(f"create temp table ids_{table} as select {pk} id,-1 trial from {table}")
    old = daily.footprint
    calls = 0

    def mark(c):
        nonlocal calls
        trial = calls // 6 if calls % 2 else -1
        for table, (pk, *_) in formats.items():
            q(
                f"insert into ids_{table} select {pk},{trial} from {table} where {pk} not in (select id from ids_{table})"
            )
        calls += 1
        return old(c)

    daily.footprint = mark
    try:
        segments = daily.sweep(db, cid, node, url, key)
    finally:
        daily.footprint = old
    assert calls == 6 * daily.repeats
    out = []
    for trial in range(daily.repeats):
        total = sum(
            v[1]
            for s in segments
            if s["trial"] == trial
            for k, v in s["sizes"].items()
            if k != "storage"
        )
        for width in [args.read] if args.read else [4, 8, 16]:
            data = {
                t: pack(
                    db,
                    t,
                    width,
                    trial,
                    cid if args.read and trial == 2 or args.read and not args.keyed else None,
                    args.native,
                )
                for t in formats
            }
            for t, d in data.items():
                assert d["count"] == sum(s["sizes"][t][0] for s in segments if s["trial"] == trial)
                if args.keyed:
                    assert d["original"] == sum(
                        s["sizes"][t][1] for s in segments if s["trial"] == trial
                    ), t
            delta = sum(max(0, d["delta"]) for d in data.values())
            print(trial, width, total, delta, round(delta / total * 100, 2), flush=True)
            out.append(dict(trial=trial, width=width, before=total, after=total - delta, tables=data))
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--read", type=int, choices=(4, 8, 16))
    parser.add_argument("--native", action="store_true")
    parser.add_argument("--keyed", action="store_true")
    args = parser.parse_args()
    if args.keyed:
        args.native = "keyed"
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, run),
        REPORT.with_name(
            f"C277_KEYED_{args.read}.json"
            if args.keyed
            else f"C277_NATIVE_{args.read}.json"
            if args.native
            else f"C277_BLOCK_READ_{args.read}.json"
            if args.read
            else "C277_BLOCK.json"
        ),
        "Matched sealed data shadow tables on synthetic Legend mixed, no production mutation",
        labels=("A",) if args.read and not args.keyed else ("A", "B"),
    )
