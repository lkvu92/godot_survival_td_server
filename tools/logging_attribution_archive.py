"""Verified settlement detail sidecars for retired operation days. Maintenance role only."""
import hashlib
import io
import json

import pyarrow as pa
import pyarrow.parquet as pq

SCHEMA = pa.schema(
    [(k, pa.string()) for k in ("operation_id", "plans_json", "applied_json")],
    metadata={b"dataset": b"settlement_event_attribution", b"schema_version": b"1"},
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def get(client, bucket, key):
    return client.get_object(Bucket=bucket, Key=key)["Body"].read()


def manifest(day, info):
    return json.dumps(
        dict(schema_version=1, dataset="settlement_event_attribution", op_date=day.isoformat(), **info),
        sort_keys=True,
        separators=(",", ":"),
    ).encode()


def checked_rows(client, bucket, day, info):
    key = info["object_key"]
    data = get(client, bucket, key)
    metadata = get(client, bucket, key + ".manifest.json")
    fields = {k: v for k, v in info.items() if k != "manifest_sha256"}
    if (
        sha(data) != info["file_sha256"]
        or sha(metadata) != info["manifest_sha256"]
        or metadata != manifest(day, fields)
    ):
        raise ValueError("ATTRIBUTION_ARCHIVE_INVALID")
    table = pq.read_table(io.BytesIO(data))
    if not table.schema.equals(SCHEMA, check_metadata=True) or table.num_rows != info["row_count"]:
        raise ValueError("ATTRIBUTION_SCHEMA_MISMATCH")
    rows = table.to_pylist()
    result = {r["operation_id"]: r for r in rows}
    if len(result) != len(rows) or not all(result):
        raise ValueError("ATTRIBUTION_DUPLICATE_OR_EMPTY_KEY")
    return result


def lookup(conn, day):
    return conn.execute(
        """SELECT object_key,file_sha256,manifest_sha256,operation_sha256,row_count
          FROM log_economy.attribution_archive_day WHERE op_date=%s""",
        (day,),
    ).fetchone()


def read_attribution_day(conn, client, bucket, day):
    """Require both object pairs, even for recovery after every hot operation has gone."""
    info = lookup(conn, day)
    if not info:
        raise ValueError("ATTRIBUTION_DAY_MISSING")
    archive = operation_catalog(conn, day)
    if not archive or archive["file_sha256"] != info["operation_sha256"]:
        raise ValueError("ATTRIBUTION_OPERATION_CHANGED")
    verify_manifest(client, bucket, day, archive)
    data = get(client, bucket, archive["object_key"])
    if sha(data) != info["operation_sha256"]:
        raise ValueError("OPERATION_ARCHIVE_INVALID")
    ops = pq.read_table(io.BytesIO(data), columns=["operation_id", "op_date"]).to_pylist()
    ids = {r["operation_id"] for r in ops if r["op_date"] == day}
    rows = checked_rows(client, bucket, day, info)
    if len(ids) != len(ops) or len(ids) != archive["row_count"] or not rows.keys() <= ids:
        raise ValueError("ATTRIBUTION_OPERATION_MISMATCH")
    return rows


def operation_catalog(conn, day):
    return conn.execute(
        """SELECT object_key,file_sha256,manifest_sha256,row_count
       FROM log_economy.cold_archive_export WHERE dataset='resource_operation' AND op_date=%s""",
        (day,),
    ).fetchone()


def verify_manifest(client, bucket, day, archive):
    data = get(client, bucket, archive["object_key"] + ".manifest.json")
    if sha(data) != archive["manifest_sha256"]:
        raise ValueError("OPERATION_MANIFEST_INVALID")
    doc = json.loads(data)
    expected = dict(
        schema_version=2,
        dataset="resource_operation",
        op_date=day.isoformat(),
        **{k: archive[k] for k in ("object_key", "file_sha256", "row_count")}
    )
    if any(doc.get(k) != v for k, v in expected.items()):
        raise ValueError("OPERATION_MANIFEST_MISMATCH")


def prepare(conn, client, bucket, day, operations, retention_days):
    """Called inside the operation worker transaction after verifying the operation day."""
    if not conn.execute(
        """SELECT %s::date < (now() at time zone 'UTC')::date - %s AS ready""",
        (day, max(30, retention_days)),
    ).fetchone()["ready"]:
        return {}
    rows = conn.execute(
        """SELECT a.operation_id,a.plans::text plans_json,a.applied::text applied_json
        FROM log_economy.settlement_event_attribution a
        JOIN log_economy.resource_operation o USING(operation_id)
        WHERE o.op_date=%s ORDER BY a.operation_id""",
        (day,),
    ).fetchall()
    if not rows:
        return {}
    if not all(o["op_date"] == day for o in operations.values()):
        raise ValueError("OPERATION_DAY_MISMATCH")
    prior = lookup(conn, day)
    archive = operation_catalog(conn, day)
    verify_manifest(client, bucket, day, archive)
    if not prior:
        buf = io.BytesIO()
        pq.write_table(pa.Table.from_pylist(rows, schema=SCHEMA), buf, compression="zstd")
        data = buf.getvalue()
        digest = sha(data)
        key = archive["object_key"].rsplit("/", 1)[0] + "/attribution/" + digest + ".parquet"
        info = dict(
            object_key=key,
            file_sha256=digest,
            operation_sha256=archive["file_sha256"],
            row_count=len(rows),
        )
        metadata = manifest(day, info)
        client.put_object(Bucket=bucket, Key=key, Body=data, ContentType="application/octet-stream")
        client.put_object(
            Bucket=bucket, Key=key + ".manifest.json", Body=metadata, ContentType="application/json"
        )
        info["manifest_sha256"] = sha(metadata)
    else:
        info = prior
    verified = checked_rows(client, bucket, day, info)
    if (
        info["operation_sha256"] != archive["file_sha256"]
        or not verified.keys() <= operations.keys()
        or any(verified.get(r["operation_id"]) != r for r in rows)
    ):
        raise ValueError("ATTRIBUTION_ARCHIVE_MISMATCH")
    if not prior:
        conn.execute(
            """INSERT INTO log_economy.attribution_archive_day
          (op_date,object_key,file_sha256,manifest_sha256,operation_sha256,row_count)
          VALUES (%s,%s,%s,%s,%s,%s)""",
            (day, key, digest, info["manifest_sha256"], info["operation_sha256"], len(rows)),
        )
    return {r["operation_id"]: r for r in rows}


def retire_batches(conn, details, operations, retention_days, *, restricted=False):
    """Keep the day transaction atomic. Bisect FK conflicts without committing a partial pair."""
    from psycopg.errors import ForeignKeyViolation

    has_v4_decoded = conn.execute(
        "SELECT to_regclass('log_economy.v_resource_operation_decoded') IS NOT NULL AS ok"
    ).fetchone()["ok"]
    has_v4_retired = conn.execute(
        "SELECT to_regclass('log_economy.retired_operation_v4') IS NOT NULL AS ok"
    ).fetchone()["ok"]

    def remove(ids):
        try:
            with conn.transaction():
                table = "log_economy.lock_retirement_batch(%s)" if restricted else "log_economy.resource_operation"
                locking = "" if restricted else "FOR UPDATE OF o"
                if has_v4_decoded:
                    query = f"""
                        SELECT o.operation_id,o.user_id::text,COALESCE(vd.scope,o.scope) AS scope,
                               COALESCE(vd.source,o.source) AS source,o.ref_id,o.op_date,
                               o.created_at,o.ledger_entry_count,o.request_hash,o.command_hash,
                               COALESCE(vd.result_decoded,o.result)::text AS result_json
                        FROM {table} o
                        LEFT JOIN log_economy.v_resource_operation_decoded vd ON vd.operation_id=o.operation_id
                        WHERE o.operation_id=ANY(%s) AND o.created_at<current_timestamp-%s*interval '1 day'
                        AND NOT EXISTS (SELECT FROM log_economy.profile_command_receipt r
                                        WHERE r.operation_id=o.operation_id)
                        ORDER BY o.operation_id {locking}"""
                else:
                    query = f"""
                        SELECT o.operation_id,o.user_id::text,o.scope,o.source,o.ref_id,o.op_date,
                               o.created_at,o.ledger_entry_count,o.request_hash,o.command_hash,o.result::text result_json
                        FROM {table} o
                        WHERE o.operation_id=ANY(%s) AND o.created_at<current_timestamp-%s*interval '1 day'
                        AND NOT EXISTS (SELECT FROM log_economy.profile_command_receipt r
                                        WHERE r.operation_id=o.operation_id)
                        ORDER BY o.operation_id {locking}"""
                params = (ids, max(30, retention_days))
                if restricted:
                    params = (ids, *params)
                locked = conn.execute(query,params).fetchall()
                if not locked:
                    return 0
                if any(operations[o["operation_id"]] != o for o in locked):
                    raise ValueError("OPERATION_CHANGED")
                keys = [o["operation_id"] for o in locked]
                deleted = conn.execute(
                    """
                    DELETE FROM log_economy.settlement_event_attribution
                    WHERE operation_id=ANY(%s)
                    RETURNING operation_id,plans::text plans_json,applied::text applied_json""",
                    (keys,),
                ).fetchall()
                if len(deleted) != len(keys) or any(details[r["operation_id"]] != r for r in deleted):
                    raise ValueError("ATTRIBUTION_CHANGED")
                count = conn.execute(
                    "DELETE FROM log_economy.resource_operation WHERE operation_id=ANY(%s)", (keys,)
                ).rowcount
                if count != len(keys):
                    raise ValueError("OPERATION_CHANGED")
                marked_by_id = {
                    row["operation_id"]: (row["request_hash"], row["command_hash"])
                    for row in conn.execute(
                        """SELECT operation_id,request_hash,command_hash
                        FROM log_economy.retired_operation_key WHERE operation_id=ANY(%s)""",
                        (keys,),
                    ).fetchall()
                }
                if has_v4_retired and len(marked_by_id) < count:
                    missing = [k for k in keys if k not in marked_by_id]
                    v4_rows = conn.execute(
                        """SELECT k.op_id AS operation_id,
                                  encode(substring(r.packed from 1 for 32), 'hex') AS request_hash,
                                  CASE WHEN octet_length(r.packed) = 64
                                       THEN encode(substring(r.packed from 33 for 32), 'hex')
                                  END AS command_hash
                           FROM unnest(%s::text[]) AS k(op_id)
                           JOIN LATERAL (
                             SELECT packed FROM log_economy.retired_operation_v4
                              WHERE op_hash = sha256(convert_to(k.op_id, 'UTF8'))
                              ORDER BY retired_month DESC LIMIT 1
                           ) r ON TRUE""",
                        (missing,),
                    ).fetchall()
                    for row in v4_rows:
                        marked_by_id[row["operation_id"]] = (row["request_hash"], row["command_hash"])
                if len(marked_by_id) != count or any(
                    marked_by_id.get(op_id) != (operations[op_id]["request_hash"], operations[op_id]["command_hash"])
                    for op_id in keys
                ):
                    raise ValueError("ATTRIBUTION_TOMBSTONE_MISSING")
                return count
        except ForeignKeyViolation:
            if len(ids) == 1:
                return 0
            mid = len(ids) // 2
            return remove(ids[:mid]) + remove(ids[mid:])

    ids = sorted(details)
    return sum(remove(ids[i : i + 64]) for i in range(0, len(ids), 64))
