"""Single-session cold archive timer for Linux. Never prunes source rows."""
import io
import json
import os
import time
from pathlib import Path

import boto3
from botocore.config import Config
import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq
from logging_cold_archive_worker import SCHEMAS, export_cold_archives

LOCK = 277034


class Deferred(Exception):
    pass


def ticks():
    if os.name == "nt":
        import ctypes
        idle, kernel, user = (ctypes.c_ulonglong() for _ in range(3))
        if not ctypes.windll.kernel32.GetSystemTimes(
            ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
        ):
            raise ctypes.WinError()
        # Windows kernel time includes idle.
        return kernel.value + user.value, idle.value
    fields = Path("/proc/stat").read_text().splitlines()[0].split()
    if fields[0] != "cpu" or len(fields) < 9:
        raise ValueError("CPU_METRICS")
    values = list(map(int, fields[1:9]))
    return sum(values), values[3] + values[4]


class Guard:
    def __init__(self):
        self.last = None
        self.reset()

    def reset(self):
        self.remaining = 32 * 1024 * 1024
        self.count = 0

    def account(self, rows):
        self.count += len(rows)
        self.remaining -= sum(
            len(v.encode()) for row in rows for v in row.values() if isinstance(v, str)
        )
        if self.count > 50000 or self.remaining < 0:
            raise RuntimeError("COLD_DAY_LIMIT")

    def batch_size(self):
        now = time.monotonic()
        if self.last is None:
            self.last = ticks()
            time.sleep(0.2)
        elif now - self.sampled < 0.2:
            return self.size
        current = ticks()
        elapsed = current[0] - self.last[0]
        idle = current[1] - self.last[1]
        if elapsed <= 0 or not 0 <= idle <= elapsed:
            raise ValueError("CPU_METRICS")
        self.last = current
        self.sampled = time.monotonic()
        busy = 100 * (elapsed - idle) / elapsed
        if busy >= 75:
            raise Deferred()
        self.size = 16 if busy >= 60 else 64
        return self.size

    def previous(self, data):
        rows = []
        for batch in pq.ParquetFile(io.BytesIO(data)).iter_batches(batch_size=16, use_threads=False):
            self.batch_size()
            chunk = batch.to_pylist()
            self.account(chunk)
            rows.extend(chunk)
        return rows

    def encode(self, dataset, rows):
        buf = io.BytesIO()
        schema = SCHEMAS[dataset]
        with pq.ParquetWriter(
            buf, schema, compression="zstd", compression_level=1, write_batch_size=16
        ) as writer:
            pos = start = 0
            chunks = []
            while pos < len(rows):
                size = self.batch_size()
                if size == 16:
                    time.sleep(0.025)
                chunks.append(pa.RecordBatch.from_pylist(rows[pos : pos + size], schema=schema))
                pos += size
                if pos - start >= 4096 or pos >= len(rows):
                    writer.write_table(pa.Table.from_batches(chunks).combine_chunks())
                    chunks.clear()
                    start = pos
        self.batch_size()
        return buf.getvalue()


def run(db, client, bucket, guard):
    if not db.execute("select pg_try_advisory_lock(%s) ok", (LOCK,)).fetchone()["ok"]:
        return {"status": "BUSY"}
    try:
        return export_cold_archives(db, client, bucket, "logs/cold", max_days=1, guard=guard)
    except Deferred:
        return {"status": "DEFER_CPU"}
    finally:
        db.execute("select pg_advisory_unlock(%s)", (LOCK,))


def main():
    bucket = os.environ["C277_COLD_BUCKET"]
    dsn = os.environ["C277_COLD_DSN"]
    endpoint = os.environ["C277_S3_ENDPOINT"]
    if not bucket or not dsn or not endpoint.startswith("https://"):
        raise ValueError("COLD_CONFIG")
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        config=Config(connect_timeout=5, read_timeout=20, retries={"max_attempts": 3}),
    )
    with psycopg.connect(
        dsn,
        autocommit=True,
        row_factory=dict_row,
        connect_timeout=5,
        options="-c statement_timeout=30000 -c lock_timeout=2000",
    ) as db:
        print(json.dumps(run(db, client, bucket, Guard())))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(
            json.dumps(
                {
                    "status": "ERROR",
                    "error": type(exc).__name__,
                    "reason": str(exc) if str(exc).startswith("COLD_") else "worker_failed",
                }
            )
        )
        raise SystemExit(1)
