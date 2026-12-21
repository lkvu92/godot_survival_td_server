"""Profile synthetic rows only. Compare PostgreSQL inline compression on identical values."""
import c277_p01_daily as daily
from c277_p01_rpc import catalog, probe, main, REPORT
from psycopg import sql


def sample(db, cid, node, url, key):
    daily.args = daily.argparse.Namespace(io=False)
    daily.mode = "mixed"
    daily.scenarios = [(140, 20)]
    daily.repeats = 1
    result = daily.sweep(db, cid, node, url, key)
    data = {}
    for name in (
        "match_session",
        "profile_command_receipt",
        "resource_operation",
        "settlement_event_attribution",
        "match_checkpoint_policy",
        "campaign_wave_observation",
    ):
        fields = db.execute(
            """select attname from pg_attribute where attrelid=%s::regclass and attnum>0 and not attisdropped and attstorage in ('x','m')""",
            ("log_economy." + name,),
        ).fetchall()
        data[name] = {}
        for variant in ("default", "pglz", "lz4"):
            db.execute(
                f"create temp table bench (like log_economy.{name} including storage including compression)"
            )
            if variant != "default":
                db.execute("alter table bench set (toast_tuple_target=256)")
                for (field,) in fields:
                    db.execute(
                        sql.SQL(
                            "alter table bench alter column {} set storage main, alter column {} set compression "
                            + variant
                        ).format(sql.Identifier(field), sql.Identifier(field))
                    )
            db.execute(
                f"insert into bench select (jsonb_populate_record(null::bench,to_jsonb(t))).* from log_economy.{name} t"
            )
            row = db.execute(
                "select count(*),sum(pg_column_size(b)),pg_table_size('bench') from bench b"
            ).fetchone()
            assert not db.execute(
                f"select from ((select to_jsonb(t) from log_economy.{name} t) except all (select to_jsonb(b) from bench b)) d limit 1"
            ).fetchone()
            stats = {}
            for (field,) in fields:
                stats[field] = db.execute(
                    sql.SQL("select count(distinct {0}),sum(pg_column_size({0})) from bench").format(
                        sql.Identifier(field)
                    )
                ).fetchone()
            data[name][variant] = dict(size=row, fields=stats)
            db.execute("drop table bench")
    return data


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, sample),
        REPORT.with_name("C277_INLINE.json"),
        "20 matches, 120 instant sweeps plus synthetic fixture rows, isolated recompression",
        labels=("A",),
    )
