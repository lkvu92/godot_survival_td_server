"""Read-only local dev statistics and SQL plans, never persist identifiers or predicates."""
import json
import statistics
from c277_p01_sql import main, REPORT, DEV, docker


def sql(stmt):
    return docker(
        "exec",
        "-i",
        DEV,
        "psql",
        "-XqAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "nakama",
        data=("BEGIN READ ONLY;SET LOCAL statement_timeout='15s';" + stmt + ";COMMIT;").encode(),
    )


def audit():
    result = json.loads(
        sql(
            """select jsonb_build_object(
      'as_of',statement_timestamp(),'reset',(select stats_reset from pg_stat_database where datname=current_database()),
      'server_started',pg_postmaster_start_time(),
      'indexes',(select jsonb_agg(jsonb_build_object('name',indexrelname,'scans',idx_scan,
       'last_scan',last_idx_scan,'bytes',pg_relation_size(indexrelid),'definition',pg_get_indexdef(indexrelid)))
       from pg_stat_user_indexes where relname='match_session' and schemaname='log_economy'),
      'sessions',count(*),'packs',count(pack_sha256),'roadmaps',count(roadmap_sha256),
      'leveling',count(snapshot->'combat_leveling'),'distinct_leveling',count(distinct snapshot->'combat_leveling'),
      'snapshot_bytes',sum(pg_column_size(snapshot)),
      'pack_has_leveling',(select count(*) from log_economy.snapshot_pack_catalog where pack?'combat_leveling'))
      from log_economy.match_session"""
        )
    )
    queries = {
        "support": "select match_id,status,started_at,settled_at from log_economy.match_session where user_id=:'owner'::uuid and scope=:'scope' order by started_at desc limit 20",
        "replay": "select log_economy.hydrate_match_snapshot(snapshot),result from log_economy.match_session where user_id=:'owner'::uuid and scope=:'scope' and request_id=:'req'",
        "export": "select match_id,request_id,request_hash,report_hash,decision_hash,result::text,snapshot::text,submitted_report::text from log_economy.match_session where (started_at at time zone 'UTC')::date=:'day'::date and status in ('settled','expired') order by started_at,match_id",
    }
    for name, query in queries.items():
        pre = """select user_id as owner,scope,request_id as req,(started_at at time zone 'UTC')::date as day
            from log_economy.match_session where status='settled' order by started_at desc limit 1 \\gset
"""
        reports = []
        for _ in range(3):
            raw = sql(pre + ("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) " + query + ";\n") * 20).decode()
            parsed = []
            while raw.strip():
                raw = raw.lstrip()
                plan, end = json.JSONDecoder().raw_decode(raw)
                parsed.append(plan[0])
                raw = raw[end:]

            def nodes(node):
                yield (node["Node Type"], node.get("Index Name"))
                for child in node.get("Plans", []):
                    yield from nodes(child)

            times = [p["Execution Time"] for p in parsed]
            reports.append(
                dict(
                    samples=len(times),
                    p50=statistics.median(times),
                    p95=sorted(times)[18],
                    p99=max(times),
                    rows=parsed[-1]["Plan"]["Actual Rows"],
                    nodes=list(nodes(parsed[-1]["Plan"])),
                )
            )
        result[name] = reports
    return result


def leveling(db, cid):
    rows = json.loads(
        sql(
            """select jsonb_agg(snapshot->'combat_leveling' order by started_at,match_id)
                         from log_economy.match_session where snapshot?'combat_leveling'"""
        )
    )
    db.execute(
        """create table standalone(id serial primary key,leveling jsonb not null);
        create table catalog(digest bytea primary key,leveling jsonb not null);
        create table referenced(id serial primary key,ref bytea references catalog);
        create index on referenced(ref)"""
    )
    db.execute(
        "insert into standalone(leveling) select value from jsonb_array_elements(%s::jsonb)",
        (json.dumps(rows),),
    )
    db.execute(
        """insert into catalog select distinct sha256(convert_to(leveling::text,'UTF8')),leveling from standalone;
        insert into referenced(ref) select sha256(convert_to(leveling::text,'UTF8')) from standalone order by id"""
    )
    matches = db.execute(
        """select count(*) from standalone a join referenced b using(id)
        join catalog c on c.digest=b.ref where a.leveling=c.leveling"""
    ).fetchone()[0]
    if matches != len(rows):
        raise RuntimeError("leveling mismatch")
    return dict(
        matched=matches,
        sizes=db.execute(
            """select relname,pg_table_size(oid),pg_indexes_size(oid),pg_total_relation_size(oid)
        from pg_class where relname in ('standalone','referenced','catalog') and relnamespace='public'::regnamespace order by 1"""
        ).fetchall(),
    )


if __name__ == "__main__":
    report = audit()
    main(
        leveling,
        REPORT.with_name("C277_P21_LEVELING.json"),
        "Isolated column-only sizing. No live index changes.",
    )
    REPORT.with_name("C277_P21_INDEX.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf8"
    )
