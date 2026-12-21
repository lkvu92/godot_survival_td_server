"""Prove pack dependencies for snapshots on either side of a simulated publish."""
import json
import hashlib
import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq
from c277_p01_daily import setup, match, require
from c277_p01_sql import main, REPORT, docker
from c277_p01_rpc import catalog, probe
from logging_virtual_user_sim import provision_virtual_user, _http_post_json
from logging_cold_archive_worker import _fetch_rows, _encode_parquet


def workload(db, cid, node, url, key):
    user = provision_virtual_user(1, [url], key)
    setup(db, user, 12, "archive")

    def rpc(name, args):
        ms, status, body, err = _http_post_json(
            url + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **args},
            timeout_s=5,
        )
        require(not err and body.get("success"), (name, status, str(body)[:150]))
        return ms, body

    def ledger():
        return db.execute("select count(*),sum(delta) from log_economy.resource_ledger").fetchone()

    match(rpc, user, "prior", ledger)
    version = db.execute(
        """insert into remote_config_releases
        (config_version,snapshot,min_app_version,latest_app_version,store_url,published_at,published_by)
        select config_version+1,jsonb_set(snapshot,'{system,stamina_storage_max}','201'),
        min_app_version,latest_app_version,store_url,now(),'fixture' from remote_config_releases
        order by config_version desc limit 1 returning config_version"""
    ).fetchone()[0]
    user["ctx_base"]["config_version"] = version
    match(rpc, user, "later", ledger)
    original = db.execute(
        """select match_id::text,snapshot->>'config_version',
        log_economy.hydrate_match_snapshot(snapshot)::text,report_hash,decision_hash,result::text
        from log_economy.match_session order by started_at"""
    ).fetchall()
    require([r[1] for r in original] == [str(version - 1), str(version)], [r[1] for r in original])
    with psycopg.connect(db.info.dsn, password=db.info.password, row_factory=dict_row) as source:
        days = db.execute(
            "select distinct (started_at at time zone 'UTC')::date from log_economy.match_session"
        ).fetchall()
        rows = [r for d, in days for r in _fetch_rows(source, "match_session", d)]
        archive = _encode_parquet("match_session", rows)
    recovered = pq.read_table(pa.BufferReader(archive)).to_pylist()
    require(len(recovered) == 2, "cold archive count")
    # Use a second empty DB. No config or match history from the live copy is visible here.
    db.execute("create database restoreprobe")
    schema = docker("exec", cid, "pg_dump", "-s", "-O", "-x", "-U", "nakama", "nakama")
    docker(
        "exec",
        "-i",
        cid,
        "psql",
        "-Xq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "nakama",
        "restoreprobe",
        data=schema,
    )
    missing = []
    sidecars = {}
    with psycopg.connect(
        db.info.dsn, password=db.info.password, dbname="restoreprobe", autocommit=True
    ) as target:

        def hydrate(row):
            return target.execute(
                "select log_economy.hydrate_match_snapshot(%s::jsonb)::text", (row["snapshot_json"],)
            ).fetchone()[0]

        for table, field, expected in [
            ("snapshot_pack_catalog", "pack", "MATCH_PACK_UNAVAILABLE"),
            ("roadmap_catalog", "roadmap", "MATCH_ROADMAP_UNAVAILABLE"),
        ]:
            for r in recovered:
                try:
                    hydrate(r)
                except psycopg.Error as exc:
                    require(expected in str(exc), str(exc))
                    missing.append(expected)
                else:
                    raise RuntimeError("missing dependency accepted")
            content = db.execute(
                f"select {field}_sha256,{field}::text from log_economy.{table}"
            ).fetchall()
            data = json.dumps(content).encode()
            sidecars[table] = dict(
                count=len(content), raw_bytes=len(data), sha256=hashlib.sha256(data).hexdigest()
            )
            for digest, value in json.loads(data):
                require(hashlib.sha256(value.encode()).hexdigest() == digest, "catalog digest")
                target.execute(
                    f"insert into log_economy.{table} ({field}_sha256,{field}) values(%s,%s)",
                    (digest, value),
                )
        for ident, v, document, report, decision, result in original:
            r = next(row for row in recovered if row["match_id"] == ident)
            require(hydrate(r) == document, "hydrated snapshot differs")
            require(
                (report, decision, result) == (r["report_hash"], r["decision_hash"], r["result_json"]),
                "settlement mismatch",
            )
    return dict(
        versions=[int(r[1]) for r in original],
        archive_bytes=len(archive),
        sidecars=sidecars,
        missing=missing,
        exact_snapshots=len(original),
        settlement_matches=len(original),
    )


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, workload),
        REPORT.with_name("C277_P21_RESTORE.json"),
        "Before and after simulated configuration release, Parquet round trip, new empty restore DB.",
    )
