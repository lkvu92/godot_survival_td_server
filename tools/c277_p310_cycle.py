"""Disposable 22 logical days. No system clock changes, no remote writes."""
import hashlib
import argparse
import json
import time
from pathlib import Path
from c277_p395 import live, configure, mock_seed

OUT = Path(__file__).resolve().parents[1] / "docs/reports/C277_P310_CYCLE.json"
bench = live.bench


def inventory(cid):
    raw = live.shell(cid, "cd repo && find backup archive -type f -exec sha256sum {} +")
    sizes = live.shell(cid, "cd repo && find backup archive -type f -printf '%s %p\\n'")
    sizes = {k: int(v) for v, k in (r.split(maxsplit=1) for r in sizes.splitlines())}
    return {
        k: (v, sizes[k]) for v, k in (r.split(maxsplit=1) for r in raw.splitlines())
    }


def transfer(cid, s3):
    # Make the restored cluster read only the verified copy downloaded from S3.
    blob = live.docker(
        "exec", "-u", "postgres", cid, "tar", "-C", "/tmp/repo", "-cf", "-", "."
    )
    key = "dr/repo.tar"
    s3.put_object(Bucket=live.BUCKET, Key=key, Body=blob)
    copy = s3.get_object(Bucket=live.BUCKET, Key=key)["Body"].read()
    if hashlib.sha256(copy).digest() != hashlib.sha256(blob).digest():
        raise RuntimeError("repository transfer mismatch")
    live.shell(cid, "mkdir /tmp/dr")
    live.docker(
        "exec",
        "-i",
        "-u",
        "postgres",
        cid,
        "tar",
        "-C",
        "/tmp/dr",
        "-xf",
        "-",
        data=copy,
    )
    live.shell(
        cid,
        "sed 's|=/tmp/repo$|=/tmp/dr|' /tmp/p37.conf >/tmp/dr.conf && grep -q '^repo1-path=/tmp/dr$' /tmp/dr.conf",
    )
    return len(copy)


def cycle(db, cid, node, url, key, s3, block, interval=7):
    last = 3 * interval
    q = db.execute
    for attempt in range(4):
        try:
            user = bench.provision_virtual_user(1, [url], key)
            break
        except RuntimeError as exc:
            if "HTTP_503" not in str(exc) or attempt == 3:
                raise
            time.sleep(1)
    bench.setup(db, user, 60, "p310_seed")
    bench.play(db, url, user, "warm310_0_1", [])
    live.fixtures(db, last)
    days, old, stale = [], {}, []
    for day in range(last + 1):
        t = time.monotonic()
        lsn = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        events = []
        if day % 4 == 0:
            bench.setup(db, user, 60, f"p310_refill_{day}")
        for i in range(6):
            bench.play(db, url, user, f"p310_{day}_{i}", events)
        if sum(k == "settlement_retry" for k, v in events) != 6:
            raise RuntimeError("replay count")
        # Skip day 7 and drain both days on day 8. One closed cohort per export.
        exports = []
        for _ in range(0 if day in (interval, last) else 2 if day == interval + 1 else 1):
            exports.append(live.archive(db, s3, 20))
        wal = int(
            q(
                "select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),%s::pg_lsn)", (lsn,)
            ).fetchone()[0]
        )
        size = q("select pg_database_size(current_database())").fetchone()[0]
        job = live.backup(cid, "full" if day % interval == 0 else "incr")
        chain = json.loads(live.shell(cid, "back --output=json info"))[0]["backup"]
        if sum(b["type"] == "full" for b in chain) != min(2, day // interval + 1) or any(
            b.get("error") for b in chain
        ):
            raise RuntimeError("chain expiry")
        files = inventory(cid)
        stale = [(end, n) for end, n in stale if end > day]
        stale.extend((day + 7, v[1]) for k, v in old.items() if files.get(k) != v)
        row = dict(
            day=day,
            db=size,
            wal=wal,
            backup=job,
            chain=len(chain),
            exports=exports,
            wal_repo=sum(v[1] for k, v in files.items() if k.startswith("archive/")),
            history_bytes=sum(
                v[1] for k, v in files.items() if "/backup.history/" in k
            ),
            history_files=sum("/backup.history/" in k for k in files),
            repo=sum(v[1] for v in files.values()),
            versions_model=sum(n for _, n in stale),
            games=6,
            replays=6,
            sweeps=sum(k == "finish_sweep" for k, v in events),
            seconds=time.monotonic() - t,
        )
        old = files
        days.append(row)
        print(day, job["kind"], job["bytes"], len(chain), exports, flush=True)
        OUT.with_suffix(".pending.json").write_text(json.dumps(days, indent=2))
    verified = live.verify(db, s3, last)
    if sum(d["sweeps"] for d in days) != last + 1:
        raise RuntimeError("sweep count")
    dr = {}

    def mirror(container):
        dr["download_bytes"] = transfer(container, s3)
        live.BACK = live.BACK.replace("/tmp/p37.conf", "/tmp/dr.conf")

    original = live.BACK
    try:
        label = chain[-2]["label"] if block else None
        check = (
            live.CHECK
            + """,
        (select md5(string_agg(to_jsonb(b)::text,',' order by to_jsonb(b)::text)) from log_economy.resource_balance b),
        (select md5(string_agg(to_jsonb(o)::text,',' order by operation_id)) from log_economy.resource_operation o),
        (select md5(string_agg(to_jsonb(l)::text,',' order by operation_id,entry_no)) from log_economy.resource_ledger l)"""
        )
        dr.update(live.recover(db, cid, mirror, label, check))
        dr.update(incremental_label=label, full_balance_operation_ledger_check=True)
    finally:
        live.BACK = original
    archiver = list(
        q("select archived_count,failed_count from pg_stat_archiver").fetchone()
    )
    if not archiver[0] or archiver[1]:
        raise RuntimeError("WAL")
    return dict(days=days, cold=verified, dr=dr, archiver=archiver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--block", action="store_true")
    parser.add_argument(
        "--active-history",
        action="store_true",
        help="P3.11 block with history only for retained backups",
    )
    parser.add_argument("--eight-day", action="store_true")
    args = parser.parse_args()
    if args.eight_day:
        args.active_history = True
    block = args.block or args.active_history
    if block:
        OUT = OUT.with_name("C277_P310_BLOCK.json")
    if args.active_history:
        OUT = OUT.with_name("C277_P311_BLOCK.json")
    if args.eight_day:
        OUT = OUT.with_name("C277_P313_CYCLE8.json")
        if OUT.exists():
            raise FileExistsError(OUT)
    bench.EXTENDED = True
    seed = mock_seed()
    with live.store() as (s3, sid):

        def run(db, cid):
            live.init(cid, block)
            if args.active_history:
                live.shell(
                    cid,
                    "sed -i '/^repo1-block=y/a repo1-retention-history=0' /tmp/p37.conf && grep -q '^repo1-retention-history=0$' /tmp/p37.conf",
                )
            return live.probe(
                db,
                cid,
                seed,
                lambda *params: cycle(*params, s3, block, 8 if args.eight_day else 7),
                instrument=lambda path: configure(db, path, raw=True),
                prewarm_stage=bench.STAGE,
                pooled=True,
            )

        live.main(
            run,
            OUT,
            "P3.13 full every 8 logical days" if args.eight_day else "P3.11 block + active history"
            if args.active_history
            else "P3.10 weekly full, daily incremental, local DR, block=" + str(block),
            live.ARGS,
            ("A",),
        )
    OUT.with_suffix(".pending.json").unlink(missing_ok=True)
