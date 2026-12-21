"""Local synthetic encode benchmark. Run directly from server/tools."""
import time, statistics, datetime
from logging_compression_worker import Guard
from logging_cold_archive_worker import _encode_parquet


def main():
    g = Guard()
    g.batch_size = lambda: 64
    rows = [
        dict(
            operation_id=str(i),
            scope="legacy",
            source="match_settle",
            ref_id="ref-" + str(i),
            op_date=datetime.date(2026, 12, 1),
            request_hash="a" * 64,
            command_hash="b" * 64,
            result_json='{"ok":true}',
            ledger_entry_count=0,
        )
        for i in range(4096)
    ]
    for f in (_encode_parquet, g.encode):
        t = []
        for _ in range(8):
            a = time.process_time_ns()
            for i in range(10):
                data = f("resource_operation", rows)
            t.append((time.process_time_ns() - a) / 1e7)
        print(f.__name__, len(data), statistics.median(t[1:]))


if __name__ == "__main__":
    main()
