"""P1.2: exercise the existing archive reader and compactor with shadow member projections."""
import json
import tempfile
import time
import uuid
from psycopg.rows import dict_row
from c277_p01_sql import main, REPORT
from c277_p01_daily import require
from c277_p02_race import MemoryStore, export_ledger
from logging_archive_query import query_ledger
from logging_compaction_worker import compact_objects
from logging_export_worker import (
    ExportError,
    sha,
    read_parquet,
    verify_table,
    identity,
    ledger_manifest_bytes,
)

OWNER = "00000000-0000-4000-8000-000000000777"


class Fetch:
    def __init__(self, store, fault=None):
        self.store = store
        self.fault = fault
        self.gets = self.download = 0
        self.cache = {}

    def get(self, key, limit):
        if key not in self.cache:
            if self.fault == "offline":
                raise ConnectionError("offline")
            if self.fault == "missing" or (self.fault == "manifest" and key.endswith(".json")):
                raise KeyError(key)
            data = self.store.get(key, limit)
            if self.fault == "checksum":
                data = data[:-1] + bytes([data[-1] ^ 1])
            self.cache[key] = data
            self.gets += 1
            self.download += len(data)
        require(len(self.cache[key]) <= limit, "byte limit")
        return self.cache[key]

    def put(self, key, data):
        self.store.put(key, data)


def verified(objects, store):
    seen = set()
    rows = {}
    for obj in objects:
        k = obj["object_key"]
        if k in seen or not k.startswith("p02/"):
            raise ExportError("duplicate or invalid object")
        seen.add(k)
        data = store.get(k, 32 * 1024 * 1024)
        if sha(data) != obj["file_sha256"]:
            raise ExportError("file checksum")
        table = read_parquet(data, obj["row_count"])
        members = table.select(["payload_text", "payload_sha256", "member_tuple_text"]).to_pylist()
        verify_table(table, members, obj)
        if "batch_id" in obj:
            manifest = ledger_manifest_bytes(
                str(obj["batch_id"]),
                str(obj["op_date"]),
                obj["row_count"],
                obj["member_sha256"],
                k,
                obj["file_sha256"],
            )
            if store.get(k + ".manifest.json", 65536) != manifest:
                raise ExportError("manifest")
        for row in table.to_pylist():
            if identity(row) in rows:
                raise ExportError("duplicate identity")
            rows[identity(row)] = row
    return rows


def hydrate(metadata, objects, store):
    archive = verified(objects, store)
    if len(archive) != len(metadata):
        raise ExportError("missing rows")
    output = []
    for m in metadata:
        key = identity(m)
        if key not in archive:
            raise ExportError("member key")
        row = archive.pop(key)
        if any(
            str(row[k]) != str(m[k]) for k in ("scope", "user_id", "payload_sha256", "member_tuple_text")
        ):
            raise ExportError("member mismatch")
        if m.get("payload_text") is not None and row["payload_text"] != m["payload_text"]:
            raise ExportError("payload mismatch")
        output.append(dict(m, payload_text=row["payload_text"]))
    return output


class Query:
    def __init__(self, db, objects, store, mode):
        self.db, self.objects, self.store, self.mode = db, objects, store, mode

    def begin(self, owner, scope, first, last, deadline):
        require(owner == OWNER and scope == "fixture" and first == last, "scope")
        self.data = members(self.db, self.mode)
        n = sum(str(m["user_id"]) == owner and m["scope"] == scope for m in self.data)
        groups = (
            []
            if self.mode == "hot"
            else [dict(group_id="archive", selected_rows=n, objects=self.objects)]
        )
        return dict(
            status="planned",
            query_id="fixture",
            plan=dict(
                groups=groups,
                object_count=len(self.objects) if groups else 0,
                hot_rows=0 if groups else n,
                source_rows=n,
            ),
        )

    def members(self, query_id, max_bytes):
        data = self.data
        if self.mode == "metadata":
            data = hydrate(data, self.objects, self.store)
        return [
            dict(m, group_id="hot" if self.mode == "hot" else "archive")
            for m in data
            if str(m["user_id"]) == OWNER and m["scope"] == "fixture"
        ]

    def finish(self, *args):
        return True


def members(db, mode):
    relation = {"metadata": "shadow_metadata", "hot": "shadow_full", "archive": "shadow_full"}[mode]
    with db.cursor(row_factory=dict_row) as cur:
        return cur.execute(
            "select *,jsonb_build_array(operation_id,entry_no,op_date,payload_sha256)::text as member_tuple_text from "
            + relation
            + " order by op_date,operation_id,entry_no"
        ).fetchall()


def run(db, cid):
    db.execute(
        """select log_economy.apply_operation('probe_'||i,
        case when mod(i,5)=0 then '00000000-0000-4000-8000-000000000778'::uuid else %s::uuid end,
        'fixture','grant','fixture',jsonb_build_array(jsonb_build_object('asset_type','currency',
        'asset_id','asset_'||i,'expected_balance',0,'delta',i)),'{}') from generate_series(1,500) i""",
        (OWNER,),
    )
    batch, store = export_ledger(db)
    with db.cursor(row_factory=dict_row) as cur:
        objects = cur.execute(
            """select batch_id,op_date,row_count,member_sha256,object_key,file_sha256
            from log_economy.resource_export_batch where verified_at is not null and status='marked'"""
        ).fetchall()
    require(len(objects) == 1 and batch["rows"] == 500, "batch")
    day = objects[0]["op_date"]
    db.execute("create table shadow_full (like log_economy.resource_export_member including indexes)")
    db.execute("insert into shadow_full select * from log_economy.resource_export_member")
    db.execute(
        "create table shadow_metadata (like log_economy.resource_export_member including indexes)"
    )
    db.execute("alter table shadow_metadata drop column payload_text")
    fields = "batch_id,operation_id,entry_no,op_date,user_id,scope,payload_sha256"
    db.execute("insert into shadow_metadata(" + fields + ") select " + fields + " from shadow_full")

    def publish(fault):
        with db.transaction():
            db.execute("lock table shadow_full in share row exclusive mode")
            if db.execute(
                """select exists(select from log_economy.resource_retention_hold where released_at is null)
                or exists(select from log_economy.resource_compaction_quarantine where op_date=%s)""",
                (day,),
            ).fetchone()[0]:
                raise ExportError("held")
            meta = members(db, "metadata")
            if fault == "member":
                meta[0]["payload_sha256"] = "0" * 64
            checked = hydrate(
                meta, objects * 2 if fault == "duplicate" else objects, Fetch(store, fault)
            )
            if checked != members(db, "hot"):
                raise ExportError("shadow mismatch")
            db.execute("truncate shadow_full")

    failures = []
    for fault in ("offline", "missing", "manifest", "checksum", "duplicate", "member", "hold"):
        if fault == "hold":
            db.execute("select log_economy.place_resource_retention_hold(current_date,'p12')")
        try:
            publish(fault)
        except (KeyError, ConnectionError, ExportError):
            failures.append(fault)
        require(db.execute("select count(*) from shadow_full").fetchone()[0] == 500, fault)
        if fault == "hold":
            db.execute("select log_economy.release_resource_retention_hold(current_date,'p12')")
    sizes = {}
    for name in ("shadow_full", "shadow_metadata"):
        sizes[name] = db.execute(
            "select sum(pg_column_size(m)),pg_table_size(%s),pg_indexes_size(%s),pg_total_relation_size(%s) from "
            + name
            + " m",
            (name,) * 3,
        ).fetchone()
    baseline = None
    metrics = {}

    def benchmark(mode, objs, label):
        nonlocal baseline
        times = []
        for _ in range(10):
            fetch = Fetch(store)
            t = time.perf_counter()
            result = query_ledger(
                Query(db, objs, fetch, mode),
                fetch,
                "p02",
                OWNER,
                "fixture",
                day,
                day,
                require_complete=True,
            )
            times.append((time.perf_counter() - t) * 1000)
            rows = result["entries"]
            require(len(rows) == 400, "owner filter")
            if baseline is None:
                baseline = rows
            require(rows == baseline, "reader divergence")
        metrics[label] = dict(gets=fetch.gets, bytes=fetch.download, ms=times, p95_ms=max(times))

    benchmark("hot", objects, "hot")
    benchmark("archive", objects, "full_archive")
    publish(None)
    benchmark("metadata", objects, "metadata")
    metadata = members(db, "metadata")
    fetch = Fetch(store)
    before = hydrate(metadata, objects, fetch)
    with tempfile.TemporaryDirectory() as tmp:
        compact = compact_objects(
            [dict(objects=objects, row_count=len(metadata))],
            fetch,
            tmp,
            "p02",
            str(uuid.uuid4()),
            part_rows=200,
        )
    after = hydrate(metadata, compact, Fetch(store))
    require(before == after, "compaction changed data")
    benchmark("metadata", compact, "compacted")
    return dict(
        failures=failures,
        rows=500,
        selected=400,
        sizes=sizes,
        metrics=metrics,
        compacted=len(compact),
        remaining=db.execute("select count(*) from shadow_full").fetchone()[0],
    )


if __name__ == "__main__":
    main(
        run,
        REPORT.with_name("C277_P12_MEMBER.json"),
        "500 synthetic grants, 2 owners, shadow tables and verified in-memory archive",
    )
