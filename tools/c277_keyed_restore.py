"""Logged, indexed shadow schema, restore it without the source, compare every recovered field."""
import argparse
import hashlib
import time

import psycopg
from c277_p01_rpc import catalog, probe, main, REPORT
from c277_p01_sql import docker
from c277_block import formats, pack
import c277_p01_daily as daily


def run(db, cid, node, url, key):
    q = db.execute
    daily.args = daily.argparse.Namespace(io=False)
    daily.mode = "mixed"
    daily.scenarios = [(140, 20)]
    daily.repeats = 3 if not args.smoke else 1
    if args.smoke:
        daily.scenarios = [(4, 2)]
    q("set search_path=log_economy,public;create schema sealed;create schema control")
    tables = ["match_session", "profile_command_receipt", "settlement_event_attribution"]
    history = {}
    changes = {}
    http = daily._http_post_json
    replay = isinstance(url, list)
    if replay:
        tables.remove("profile_command_receipt")
        urls = url
        url = urls[0]

        def track(endpoint, headers, body, **kwargs):
            result = http(endpoint, headers, body, **kwargs)
            if "/award_stage_progression?" in endpoint:
                history.setdefault(body["run_id"], (endpoint, headers, body, result[2]))
            return result

        daily._http_post_json = track
    old = daily.footprint
    calls = 0
    for name in tables:
        pk = formats[name][0]
        q(f"create temp table ids_{name} as select {pk} id,-1 trial from {name}")

    def mark(c):
        nonlocal calls
        for name in tables:
            pk = formats[name][0]
            q(
                f"insert into ids_{name} select {pk},{0 if calls%2 else -1} from {name} where {pk} not in (select id from ids_{name})"
            )
        calls += 1
        return old(c)

    daily.footprint = mark
    try:
        segments = daily.sweep(db, cid, node, url, key)
    finally:
        daily.footprint = old
        daily._http_post_json = http
    assert calls == (2 if args.smoke else 18)
    total = sum(v[1] for s in segments for k, v in s["sizes"].items() if k != "storage")
    expected = {}
    queries = {}
    sizes = {}

    def capture(table, pk, cols):
        # Control and candidate are equally fresh copies, with the same business indexes.
        dest = "sealed." + table
        src = "control." + table
        q(
            f"""create table {src} (like log_economy.{table} including indexes including storage including compression);
        insert into {src} select r.* from log_economy.{table} r join src s on s.id=r.{pk}"""
        )
        # Hold the original snapshot run key outside the block to preserve partial uniqueness.
        extra = ",r.snapshot->>'run_id' as sealed_run" if table == "match_session" else ""
        lsn = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        start = time.monotonic()
        q(
            f"""create table {dest}_payload (like payload including all);
        insert into {dest}_payload select * from payload;
        create table {dest} as select a.*{extra} from refs a join {src} r using({pk});
        alter table {dest} add primary key({pk}),add unique(bid,slot),add foreign key(bid) references {dest}_payload(bid);
        alter table {dest} alter column bid set not null,alter column slot set not null,alter column member_hash set not null"""
        )
        if table == "match_session":
            q(
                f"""alter table {dest} add unique(user_id,scope,request_id);
            create unique index on {dest}(user_id,scope) where status='started';
            create index on {dest}(expires_at) where status='started';
            create index on {dest}(roadmap_sha256) where roadmap_sha256 is not null;
            create index on {dest}(pack_sha256) where pack_sha256 is not null;
            create unique index on {dest}(sealed_run) where command_hash is not null and sealed_run is not null"""
            )
        if table == "profile_command_receipt":
            q(f"create index on {dest}(created_at,operation_id)")
        elapsed = time.monotonic() - start
        wal = int(
            q("select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)", (lsn,)).fetchone()[0]
        )

        def size(rel):
            return q(
                f"select count(*),sum(pg_column_size(x)),pg_table_size('{rel}'),pg_indexes_size('{rel}') from {rel} x"
            ).fetchone()

        sizes[table] = dict(
            control=size(src),
            refs=size(dest),
            payload=size(dest + "_payload"),
            wal=wal,
            write_seconds=elapsed,
        )
        retained = "to_jsonb(r)" + "".join(f"-'{k}'" for k in cols)
        expected[table] = q(
            f"select r.{pk}::text,sha256(convert_to(({retained})::text,'UTF8')),sha256(convert_to(s.body::text,'UTF8')) from {src} r join src s on s.id=r.{pk} order by 1"
        ).fetchall()
        queries[
            table
        ] = f"""select a.{pk}::text,sha256(convert_to((to_jsonb(a)-'slot'-'bid'-'member_hash'-'sealed_run')::text,'UTF8')),
          sha256(convert_to((p.body[a.slot+1]::jsonb)::text,'UTF8')) from {dest} a join {dest}_payload p using(bid)
          where sha256(convert_to(to_jsonb(a.{pk})::text||':'||p.body[a.slot+1],'UTF8'))=a.member_hash order by 1"""

    for name in tables:
        record = pack(db, name, 16, 0, native="keyed", capture=capture)
        assert record["original"] == sum(s["sizes"][name][1] for s in segments)
        assert record["original"] == sizes[name]["control"][1]
        assert expected[name] == q(queries[name]).fetchall()
    # Back up only the candidate tables. No original or control tables are accessible after restore.
    archive = docker("exec", cid, "pg_dump", "-Fc", "-O", "-x", "-U", "nakama", "-n", "sealed", "nakama")
    q("create database recovered")
    docker(
        "exec",
        "-i",
        cid,
        "pg_restore",
        "-e",
        "-O",
        "-x",
        "-U",
        "nakama",
        "-d",
        "recovered",
        data=archive,
    )
    with psycopg.connect(
        db.info.dsn, password=db.info.password, dbname="recovered", autocommit=True
    ) as target:
        assert target.execute("select to_regnamespace('log_economy')").fetchone()[0] is None
        for name in tables:
            assert target.execute(queries[name]).fetchall() == expected[name]
            sizes[name]["restored"] = len(expected[name])
        if replay:
            assert len(history) == (2 if args.smoke else 60)

            def state():
                return [
                    q(
                        f"select count(*),sha256(convert_to(string_agg(to_jsonb(r)::text,'' order by to_jsonb(r)::text),'UTF8')) from {relation} r"
                    ).fetchone()
                    for relation in (
                        "resource_ledger",
                        "resource_operation",
                        "resource_balance",
                        "profile_command_receipt",
                        "settlement_event_attribution",
                        "match_session",
                    )
                ]

            def repeat(address, request):
                endpoint, headers, body, answer = request
                elapsed, status, data, error = http(
                    endpoint.replace(url, address), headers, body, timeout_s=6
                )
                assert not error and status == 200 and isinstance(data, dict), status
                if data != answer and args.smoke:
                    print(
                        "changed",
                        sorted(k for k in set(data) | set(answer) if data.get(k) != answer.get(k)),
                        data.get("code"),
                        flush=True,
                    )
                    for k, v in data.items():
                        if isinstance(v, dict) and isinstance(answer.get(k), dict) and v != answer[k]:
                            print(k, sorted(f for f in v if v[f] != answer[k].get(f))[:12])
                return data

            before = state()
            baseline = [repeat(url, req) for req in history.values()]
            for request, late in zip(history.values(), baseline):
                original = request[3]
                for k in set(late) | set(original):
                    if original.get(k) != late.get(k):
                        changes[k] = changes.get(k, 0) + 1
                        assert k == "feature_unlocks", k
                        assert set(original[k]) == set(late[k])
                        assert all(original[k][f] == late[k][f] for f in late[k] if f != "unlocked")
            assert before == state()
            with db.transaction():
                for name in tables:
                    pk, _, _, fields = formats[name]
                    records = target.execute(
                        f"""select a.{pk},p.body[a.slot+1] from sealed.{name} a
                        join sealed.{name}_payload p using(bid)
                        where sha256(convert_to(to_jsonb(a.{pk})::text||':'||p.body[a.slot+1],'UTF8'))=a.member_hash"""
                    ).fetchall()
                    assert len(records) == len(history)
                    assignments = ",".join(
                        f"{field}=NULLIF((%s::jsonb->{i}),'null'::jsonb)"
                        for i, field in enumerate(fields)
                    )
                    for ident, body in records:
                        assert (
                            q(
                                f"update {name} set {assignments} where {pk}=%s",
                                (*([body] * len(fields)), ident),
                            ).rowcount
                            == 1
                        )
            assert before == state()
            for request, original in zip(history.values(), baseline):
                for address in urls:
                    response = repeat(address, request)
                    assert response == original, sorted(
                        k for k in set(response) | set(original) if response.get(k) != original.get(k)
                    )
            assert all(r.get("success") for r in baseline)
            assert before == state()
    delta = sum(v["control"][1] - v["refs"][1] - v["payload"][1] for v in sizes.values())
    return dict(
        historical_baseline=len(history),
        late_vs_first=changes,
        replay_rpc=len(history) * 2,
        before=total,
        after=total - delta,
        tables=sizes,
        archive_bytes=len(archive),
        archive_sha256=hashlib.sha256(archive).hexdigest(),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--replay", action="store_true")
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, run, two_nodes=args.replay),
        REPORT.with_name(
            "C277_KEYED_SMOKE.json"
            if args.smoke
            else "C277_KEYED_REPLAY.json"
            if args.replay
            else "C277_KEYED_RESTORE.json"
        ),
        "Three accelerated mixed days in one UTC cohort. Logged candidate with business indexes, no operation changes.",
        labels=("A",),
    )
