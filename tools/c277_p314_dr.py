"""P3.14.5 integrated winning-bundle DR/PITR drill on a completely disposable cluster.
Combines: 375 (7d compacted export_member prune) + p314-compact-keys-v2 (binary SHA-256)
+ p314-hot-fillfactor (85) + VACUUM FREEZE pre-full + wal_compression=zstd + checkpoint_timeout=30min
+ pgBackRest AES-256-CBC (block + bundle + active history, 2 full chains) + SeaweedFS S3."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import time
import uuid

from c277_p310_cycle import live, inventory, transfer, bench, configure, mock_seed
from c277_p314_churn import OPT_ARGS, freeze_closed_partitions

ROOT = Path(__file__).resolve().parents[1]
OUT_JSON = ROOT / "docs/reports/C277_P314_DR.json"


def _seed_compacted_export_members(db, user_id, scope, days_back):
    """Seed verified compacted archive days + export members so 7d post-compaction prune runs in the cycle."""
    q = db.execute
    today = datetime.now(timezone.utc).date()
    for offset in range(1, days_back + 1):
        d = today - timedelta(days=offset)
        q("SELECT log_economy.ensure_week(%s)", (d,))
        batch_id = uuid.uuid4()
        rev_id = uuid.uuid4()
        h = hashlib.sha256(f"p3145:{d.isoformat()}".encode()).hexdigest()
        q(
            """INSERT INTO log_economy.resource_export_batch
                 (batch_id, op_date, status, row_count, member_sha256, lease_owner, lease_until, fence, object_key, file_sha256, verified_at, marked_at)
               VALUES (%s, %s, 'marked', 20, %s, 'p3145', now() + interval '1 hour', 1, %s, %s, now(), now())""",
            (batch_id, d, h, f"drills/p3145/{d.isoformat()}/{batch_id}.parquet", h),
        )
        q(
            """INSERT INTO log_economy.resource_compaction_revision
                 (revision_id, op_date, previous_revision, request_hash, source_batches, objects, row_count, member_sha256, source_root_format)
               VALUES (%s, %s, NULL, %s, ARRAY[%s::uuid], '[]'::jsonb, 20, %s, 'batch-root-v2')""",
            (rev_id, d, h, batch_id, h),
        )
        q(
            "INSERT INTO log_economy.resource_archive_day(op_date, revision_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (d, rev_id),
        )
        for i in range(1, 21):
            op_id = f"p3145m:{d.isoformat()}:{i}"
            txt = json.dumps(
                {"operation_id": op_id, "entry_no": 1, "op_date": d.isoformat(), "user_id": str(user_id), "scope": scope, "delta": 100},
                separators=(",", ":"),
            )
            q(
                """INSERT INTO log_economy.resource_export_member
                     (batch_id, operation_id, entry_no, op_date, user_id, scope, payload_text, payload_sha256)
                   VALUES (%s, %s, 1, %s, %s, %s, %s, encode(sha256(convert_to(%s,'UTF8')),'hex'))""",
                (batch_id, op_id, d, user_id, scope, txt, txt),
            )


def run_bundle_cycle(db, cid, node, url, key, s3):
    q = db.execute
    for attempt in range(4):
        try:
            user = bench.provision_virtual_user(1, [url], key)
            break
        except RuntimeError as exc:
            if "HTTP_503" not in str(exc) or attempt == 3:
                raise
            time.sleep(1)

    # Apply the P3.14 winning opt-in bundle on this disposable cluster ONLY
    for sql_path in (
        ROOT / "migrations/375_export_member_post_compaction_prune.sql",
        ROOT / "deployment/log-worker/p314-compact-keys-v2.sql",
        ROOT / "deployment/log-worker/p314-hot-fillfactor.sql",
    ):
        q(sql_path.read_text(encoding="utf-8"))

    bench.setup(db, user, 60, "p3145_seed")
    bench.play(db, url, user, "warm3145_0_1", [])
    user_id, scope = q("SELECT user_id, scope FROM log_economy.resource_operation LIMIT 1").fetchone()

    # Seed 21 closed days of fixtures + 20 days of compacted export_members + retired ops through V2 trigger
    live.fixtures(db, 21)
    _seed_compacted_export_members(db, user_id, scope, days_back=20)
    # Retire 50 synthetic aged operations via DELETE so remember_retired_operation populates retired_operation_v2
    today = datetime.now(timezone.utc).date()
    sample_retired_op = None
    sample_retired_req = None
    for i in range(1, 51):
        op_id = f"p3145_ret:{i}"
        req_h = hashlib.sha256(f"req:{op_id}".encode()).hexdigest()
        cmd_h = hashlib.sha256(f"cmd:{op_id}".encode()).hexdigest()
        if i == 1:
            sample_retired_op, sample_retired_req = op_id, req_h
        q(
            """INSERT INTO log_economy.resource_operation
                 (operation_id, user_id, scope, source, ref_id, request_hash, op_date, result, ledger_entry_count, command_hash)
               VALUES (%s, %s, %s, 'match_settle', %s, %s, %s, '{}'::jsonb, 0, %s)""",
            (op_id, user_id, scope, f"r{i}", req_h, today - timedelta(days=90), cmd_h),
        )
    q("DELETE FROM log_economy.resource_operation WHERE operation_id LIKE 'p3145_ret:%'")
    assert q("SELECT count(*) FROM log_economy.retired_operation_v2").fetchone()[0] == 50

    # Prune compacted export_members older than 7 days via migration 375!
    pruned_members = q(
        "SELECT log_economy.prune_compacted_export_members((clock_timestamp() AT TIME ZONE 'UTC')::date - 7, 5000)"
    ).fetchone()[0]
    assert pruned_members["status"] == "PASS" and pruned_members["deleted_rows"] == 13 * 20

    # Run a 22-day weekly cycle (days 0..21: 4 weekly fulls at 0,7,14,21 + 18 incrementals, 2 chain expiries!)
    days = []
    prior_incr_label = None
    for day in range(22):
        t0 = time.monotonic()
        lsn = q("SELECT pg_current_wal_insert_lsn()::text").fetchone()[0]
        events = []
        if day % 4 == 0:
            bench.setup(db, user, 60, f"p3145_refill_{day}")
        for i in range(6):
            bench.play(db, url, user, f"p3145_{day}_{i}", events)
        if sum(k == "settlement_retry" for k, _ in events) != 6:
            raise RuntimeError("replay mismatch")
        exports = []
        for _ in range(0 if day in (7, 21) else 2 if day == 8 else 1):
            exports.append(live.archive(db, s3, 20))
        wal = int(q("SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), %s::pg_lsn)", (lsn,)).fetchone()[0])
        is_full = (day % 7 == 0)
        frozen = freeze_closed_partitions(db) if is_full else 0
        size = int(q("SELECT pg_database_size(current_database())").fetchone()[0])
        job = live.backup(cid, "full" if is_full else "incr")
        chain = json.loads(live.shell(cid, "back --output=json info"))[0]["backup"]
        if sum(b["type"] == "full" for b in chain) != min(2, day // 7 + 1) or any(b.get("error") for b in chain):
            raise RuntimeError("chain expiry mismatch")
        if day == 20:
            prior_incr_label = chain[-1]["label"]
        files = inventory(cid)
        days.append(dict(
            day=day, db=size, wal=wal, backup=job, chain=len(chain), frozen_parts=frozen,
            exports=exports,
            wal_repo=sum(v[1] for k, v in files.items() if k.startswith("archive/")),
            history_files=sum("/backup.history/" in k for k in files),
            repo=sum(v[1] for v in files.values()),
            seconds=round(time.monotonic() - t0, 2),
        ))
        print(f"[P3.14.5] day={day:02d} {job['kind']} {job['bytes']/1e6:.2f}MB chain={len(chain)}", flush=True)

    verified_cold = live.verify(db, s3, 21)

    # Full encrypted PITR from incremental day 20 (BEFORE full day 21!) downloaded through SeaweedFS
    check_sql = live.CHECK + """,
        (SELECT count(*) FROM log_economy.retired_operation_v2),
        (SELECT count(*) FROM log_economy.resource_member_retired_day),
        (SELECT md5(string_agg(encode(op_hash,'hex')||':'||encode(packed,'hex'),',' ORDER BY op_hash)) FROM log_economy.retired_operation_v2),
        (SELECT md5(string_agg(to_jsonb(b)::text,',' ORDER BY to_jsonb(b)::text)) FROM log_economy.resource_balance b),
        (SELECT md5(string_agg(to_jsonb(o)::text,',' ORDER BY operation_id)) FROM log_economy.resource_operation o)"""

    dr = {}
    original = live.BACK

    def mirror(container):
        dr["download_bytes"] = transfer(container, s3)
        live.BACK = original.replace("/tmp/p37.conf", "/tmp/dr.conf")

    try:
        dr.update(live.recover(db, cid, mirror, prior_incr_label, check_sql))
        dr["restore_label"] = prior_incr_label
        # Post-PITR anti-duplicate replay verification on the restored cluster!
        post_pitr_replay = live.shell(
            cid,
            f"""pg_ctl -D /tmp/restored -l /tmp/p37log2 -o "-c listen_addresses='' -c hot_standby=off -c archive_mode=off -k /tmp -p 5545" -w start >/dev/null
EXP=$(psql -h /tmp -p 5545 -U nakama -Atc "INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result) VALUES ('{sample_retired_op}','{user_id}','{scope}','match_settle','dup','{sample_retired_req}',current_date,'{{}}'::jsonb)" 2>&1 || true)
CONF=$(psql -h /tmp -p 5545 -U nakama -Atc "INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result) VALUES ('{sample_retired_op}','{user_id}','{scope}','match_settle','dup','{"f"*64}',current_date,'{{}}'::jsonb)" 2>&1 || true)
pg_ctl -D /tmp/restored -m fast -w stop >/dev/null
echo "$EXP" | grep -q OPERATION_RECEIPT_EXPIRED
echo "$CONF" | grep -q OPERATION_CONFLICT
echo "POST_PITR_ANTI_DUPLICATE_PASS" """,
        )
        assert "POST_PITR_ANTI_DUPLICATE_PASS" in post_pitr_replay
        dr["post_pitr_anti_duplicate_verified"] = True
    finally:
        live.BACK = original

    archiver = list(q("SELECT archived_count, failed_count FROM pg_stat_archiver").fetchone())
    if not archiver[0] or archiver[1]:
        raise RuntimeError("WAL archive errors")

    fulls = [d["backup"]["bytes"] / d["db"] for d in days if d["backup"]["kind"] == "full"]
    incrs = [
        d["backup"]["bytes"] / days[d["day"] - (d["day"] % 7)]["backup"]["bytes"]
        for d in days if d["backup"]["kind"] == "incr"
    ]
    return dict(
        pruned_compacted_members=pruned_members,
        days=days,
        cold=verified_cold,
        dr=dr,
        archiver=archiver,
        summary=dict(
            fulls=len(fulls),
            incrementals=len(incrs),
            median_full_to_db=round(sorted(fulls)[len(fulls)//2], 5),
            median_incr_to_full=round(sorted(incrs)[len(incrs)//2], 5),
        ),
    )


if __name__ == "__main__":
    bench.EXTENDED = True
    seed = mock_seed()
    with live.store() as (s3, _sid):
        def run(db, cid):
            live.init(cid, True)
            live.shell(cid, "sed -i '/^repo1-block=y/a repo1-retention-history=0' /tmp/p37.conf")
            return live.probe(
                db,
                cid,
                seed,
                lambda *a: run_bundle_cycle(*a, s3),
                instrument=lambda path: configure(db, path, raw=True),
                prewarm_stage=bench.STAGE,
                pooled=True,
            )

        live.main(run, OUT_JSON, "P3.14.5 winning-bundle 22-day cycle, cold S3, encrypted PITR & post-PITR replay", OPT_ARGS, ("A",))
    print("Wrote", OUT_JSON)
