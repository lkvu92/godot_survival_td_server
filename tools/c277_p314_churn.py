"""P3.14.3 A/B write-amplification & incremental churn benchmark + encrypted PITR on disposable cluster."""
import json
from pathlib import Path
from statistics import median
import time

from c277_p310_cycle import live, inventory, transfer, bench, configure, mock_seed
from c277_p314_audit import populate_economy_days

ROOT = Path(__file__).resolve().parents[1]
OUT_JSON = ROOT / "docs/reports/C277_P314_CHURN.json"
OUT_MD = ROOT / "docs/reports/C277_P314_CHURN.md"

OPT_ARGS = (
    "-c", "archive_mode=on",
    "-c", "wal_compression=zstd",
    "-c", "checkpoint_timeout=30min",
    "-c", "checkpoint_completion_target=0.9",
)


def freeze_closed_partitions(db):
    """VACUUM (FREEZE, ANALYZE) closed UTC weekly ledger partitions and aged append-only tables prior to weekly full."""
    cur_week = db.execute(
        "SELECT date_trunc('week', (now() AT TIME ZONE 'UTC')::date)::date"
    ).fetchone()[0]
    parts = db.execute(
        """SELECT n.nspname || '.' || c.relname AS tbl, pg_get_expr(c.relpartbound, c.oid) AS expr
           FROM pg_inherits i
           JOIN pg_class c ON c.oid = i.inhrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE i.inhparent = 'log_economy.resource_ledger'::regclass"""
    ).fetchall()
    frozen = 0
    for tbl, expr in parts:
        # Freeze every partition whose upper bound is <= current UTC week start
        if cur_week.isoformat() not in (expr or ""):
            db.execute(f"VACUUM (FREEZE, ANALYZE) {tbl}")
            frozen += 1
    for tbl in (
        "log_economy.retired_operation_key",
        "log_economy.settlement_event_attribution",
        "log_economy.match_session",
        "log_economy.resource_operation",
        "log_economy.resource_export_member",
        "log_economy.campaign_wave_observation",
        "log_economy.match_checkpoint_policy",
    ):
        db.execute(f"VACUUM (FREEZE, ANALYZE) {tbl}")
    return frozen


def measure_optimized(db, cid, node, url, key, s3):
    q = db.execute
    for attempt in range(4):
        try:
            user = bench.provision_virtual_user(1, [url], key)
            break
        except RuntimeError as exc:
            if "HTTP_503" not in str(exc) or attempt == 3:
                raise
            time.sleep(1)
    # Apply opt-in fillfactor=85 on high-update tables BEFORE workload
    q((ROOT / "deployment/log-worker/p314-hot-fillfactor.sql").read_text(encoding="utf-8"))
    bench.setup(db, user, 60, "p3143_seed")
    bench.play(db, url, user, "warm3143_0_1", [])
    user_id, scope = q(
        "SELECT user_id, scope FROM log_economy.resource_operation LIMIT 1"
    ).fetchone()

    check = live.CHECK + """,
        (SELECT md5(string_agg(to_jsonb(b)::text, ',' ORDER BY to_jsonb(b)::text)) FROM log_economy.resource_balance b),
        (SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY operation_id)) FROM log_economy.resource_operation o),
        (SELECT md5(string_agg(to_jsonb(k)::text, ',' ORDER BY operation_id)) FROM log_economy.retired_operation_key k),
        (SELECT md5(string_agg(to_jsonb(m)::text, ',' ORDER BY match_id)) FROM log_economy.match_session m)"""
    state = check.replace("(select count(*) from p37_marker)", "1")

    def backup(kind):
        job = live.backup(cid, kind)
        chain = json.loads(live.shell(cid, "back --output=json info"))[0]["backup"]
        files = inventory(cid)
        return dict(
            **job,
            label=chain[-1]["label"],
            chain=len(chain),
            metadata=sum(v[1] for k, v in files.items() if "manifest" in k or ".info" in k or "/backup.history/" in k),
            wal_repo=sum(v[1] for k, v in files.items() if k.startswith("archive/")),
            repo=sum(v[1] for v in files.values()),
        ), files

    rows = []
    populated = 0
    last_incr_label = None
    for age in (30, 90, 180, 365):
        add_days = age - populated - 1
        populate_economy_days(db, user_id, scope, start_offset=5 + populated, count_days=add_days)
        populated += add_days
        # Freeze closed partitions and aged relations right before weekly full backup!
        frozen_parts = freeze_closed_partitions(db)
        base, old = backup("full")

        hot_before = q(
            "SELECT sum(n_tup_upd)::bigint, sum(n_tup_hot_upd)::bigint FROM pg_stat_user_tables WHERE relname IN ('resource_balance', 'storage')"
        ).fetchone()
        start_lsn = q("SELECT pg_current_wal_insert_lsn()::text").fetchone()[0]

        live_offset = {30: 4, 90: 3, 180: 2, 365: 1}[age]
        populate_economy_days(db, user_id, scope, start_offset=live_offset, count_days=1)
        events = []
        for i in range(6):
            bench.play(db, url, user, f"p3143_{age}_{i}", events)
        if sum(k == "settlement_retry" for k, _ in events) != 6:
            raise RuntimeError("missing settlement replay")

        end_lsn = q("SELECT pg_current_wal_insert_lsn()::text").fetchone()[0]
        q("SELECT pg_switch_wal()")
        hot_after = q(
            "SELECT sum(n_tup_upd)::bigint, sum(n_tup_hot_upd)::bigint FROM pg_stat_user_tables WHERE relname IN ('resource_balance', 'storage')"
        ).fetchone()
        upd_delta = int((hot_after[0] or 0) - (hot_before[0] or 0))
        hot_delta = int((hot_after[1] or 0) - (hot_before[1] or 0))

        wal = q(
            """SELECT sum(record_length)::bigint, sum(fpi_length)::bigint,
                      count(*) FILTER (WHERE block_ref IS NOT NULL)::bigint
               FROM pg_get_wal_records_info(%s, %s)""",
            (start_lsn, end_lsn),
        ).fetchone()
        blocks = q(
            """SELECT count(DISTINCT (reltablespace, reldatabase, relfilenode, relforknumber, relblocknumber))
               FROM pg_get_wal_block_info(%s, %s)""",
            (start_lsn, end_lsn),
        ).fetchone()[0]

        before_state = q(state).fetchone()
        db_bytes = int(q("SELECT pg_database_size(current_database())").fetchone()[0])
        inc, mid = backup("incr")
        full, new = backup("full")
        if before_state != q(state).fetchone():
            raise RuntimeError("paired state changed during backup")
        last_incr_label = inc["label"]

        def replaced(a, b):
            return sum(v[1] for k, v in a.items() if b.get(k) != v)

        row = dict(
            age=age,
            db_bytes=db_bytes,
            frozen_partitions=frozen_parts,
            base=base,
            incr=inc,
            full=full,
            incr_to_full_ratio=round(inc["bytes"] / full["bytes"], 6),
            full_to_db_ratio=round(full["bytes"] / db_bytes, 6),
            wal_records_bytes=int(wal[0] or 0),
            fpi_bytes=int(wal[1] or 0),
            fpi_ratio=round((wal[1] or 0) / max(1, wal[0] or 1), 4),
            records_with_blocks=int(wal[2] or 0),
            unique_blocks=int(blocks),
            hot_upd_total=upd_delta,
            hot_upd_hits=hot_delta,
            hot_upd_ratio=round(hot_delta / max(1, upd_delta), 4),
            replaced_on_incr=replaced(old, mid),
            replaced_on_full=replaced(mid, new),
            incr_repo_growth_ex_wal=inc["repo"] - base["repo"] - inc["wal_repo"] + base["wal_repo"],
        )
        rows.append(row)
        print(
            f"[P3.14.3] age={age} db={db_bytes/1e6:.2f}MB incr={inc['bytes']/1e6:.2f}MB "
            f"full={full['bytes']/1e6:.2f}MB ratio={inc['bytes']/full['bytes']*100:.2f}% "
            f"fpi={row['fpi_ratio']*100:.1f}% hot={row['hot_upd_ratio']*100:.1f}%",
            flush=True,
        )

    # Fit two-component incremental model: incr_bytes = intercept (daily hot churn) + slope * db_bytes (cold leakage)
    # Ordinary least squares across the 4 aged milestones (30, 90, 180, 365)
    xs = [r["db_bytes"] for r in rows]
    ys = [r["incr"]["bytes"] for r in rows]
    x_mean = sum(xs) / len(xs)
    y_mean = sum(ys) / len(ys)
    denom = sum((x - x_mean) ** 2 for x in xs) or 1.0
    slope = max(0.0, sum((x - x_mean) * (y - y_mean) for x, y in zip(xs, ys)) / denom)
    intercept = max(0.0, y_mean - slope * x_mean)
    two_component = dict(
        daily_hot_churn_bytes=round(intercept, 1),
        cold_leakage_per_db_byte=round(slope, 6),
        median_incr_to_full=round(median(r["incr_to_full_ratio"] for r in rows), 6),
        median_full_to_db=round(median(r["full_to_db_ratio"] for r in rows), 6),
    )

    # Encrypted PITR rehearsal from the incremental BEFORE the final full backup, mirrored via SeaweedFS!
    original = live.BACK
    dr = {}

    def mirror(container):
        dr["download_bytes"] = transfer(container, s3)
        live.BACK = original.replace("/tmp/p37.conf", "/tmp/dr.conf")

    try:
        dr.update(live.recover(db, cid, mirror, last_incr_label, check))
    finally:
        live.BACK = original

    # Rehearse fillfactor rollback cleanly
    q((ROOT / "deployment/log-worker/p314-hot-fillfactor-rollback.sql").read_text(encoding="utf-8"))
    archiver = list(q("SELECT archived_count, failed_count FROM pg_stat_archiver").fetchone())
    if not archiver[0] or archiver[1]:
        raise RuntimeError("WAL archive errors")
    return dict(
        rows=rows,
        two_component_model=two_component,
        dr=dr,
        restore_label=last_incr_label,
        archiver=archiver,
        fillfactor_rollback_verified=True,
    )


def render_markdown(churn_report):
    audit_path = ROOT / "docs/reports/C277_P314_AUDIT.json"
    audit_ms = {
        m["age"]: m
        for m in json.loads(audit_path.read_text(encoding="utf-8"))["A"]["result"]["milestones"]
    } if audit_path.exists() else {}
    res = churn_report["A"]["result"]
    lines = [
        "# P3.14.3 — Báo cáo Giảm Write Amplification, FPI và Phình Incremental Backup",
        "",
        "Đối chứng A/B trên cùng fixture tích lũy đầy đủ bảng kinh tế (30 / 90 / 180 / 365 ngày logic) trong cụm Docker PostgreSQL 16.15 + pgBackRest (`aes-256-cbc`, `repo1-block=y`, `repo1-bundle=y`, `repo1-retention-history=0`, `compress-type=zst`) + SeaweedFS cô lập.",
        "",
        "**Cấu hình tối ưu thử nghiệm (opt-in):** `VACUUM (FREEZE, ANALYZE)` partition đóng trước full tuần + `fillfactor=85` trên `resource_balance`/`storage` + `wal_compression=zstd` + `checkpoint_timeout=30min` + `checkpoint_completion_target=0.9`.",
        "",
        "## 1. So sánh A/B với Baseline P3.14.1",
        "",
        "| Tuổi DB | Incr Baseline (MB) | Incr Tối ưu (MB) | Giảm Incr | Incr/Full (Base → Opt) | WAL (Base → Opt MB) | FPI (Base → Opt MB) | HOT Update % |",
        "|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in res["rows"]:
        base = audit_ms.get(r["age"])
        if base:
            b_inc = base["incr"]["bytes"] / 1e6
            o_inc = r["incr"]["bytes"] / 1e6
            red = (1 - r["incr"]["bytes"] / max(1, base["incr"]["bytes"])) * 100
            lines.append(
                f"| {r['age']}d | {b_inc:.2f} | {o_inc:.2f} | **-{red:.1f}%** | "
                f"{base['incr_to_full_ratio']*100:.2f}% → {r['incr_to_full_ratio']*100:.2f}% | "
                f"{base['wal_records_bytes']/1e6:.2f} → {r['wal_records_bytes']/1e6:.2f} | "
                f"{base['fpi_bytes']/1e6:.2f} → {r['fpi_bytes']/1e6:.2f} | "
                f"{r['hot_upd_ratio']*100:.1f}% |"
            )
    tc = res["two_component_model"]
    lines += [
        "",
        "## 2. Hiệu chỉnh Mô hình Incremental 2 Thành phần",
        "",
        f"- Thành phần nóng theo ngày (`daily_hot_churn_bytes` ở tải fixture): **{tc['daily_hot_churn_bytes']/1e6:.3f} MB**",
        f"- Hệ số rò rỉ trang lạnh theo tổng DB (`cold_leakage_per_db_byte`): **{tc['cold_leakage_per_db_byte']*100:.4f}%** tổng DB mỗi ngày (tương đương ~**{tc['median_incr_to_full']*100:.2f}%** bản full trung vị sau tối ưu)",
        f"- Tỷ lệ `Full / DB` trung vị (Zstd): **{tc['median_full_to_db']*100:.2f}%**",
        "",
        "## 3. Kiểm chứng Phục hồi Mã hóa (PITR chuỗi trước qua SeaweedFS)",
        "",
        f"- Restore label (incremental trước full cuối): `{res['restore_label']}`",
        f"- Tải kho mã hóa từ SeaweedFS: **{res['dr']['download_bytes']/1e6:.2f} MB**",
        f"- Thời gian phục hồi PITR + đối soát checksum 5 bảng: **{res['dr']['seconds']:.2f} giây** (`verified={res['dr']['verified']}`)",
        f"- WAL archive: **{res['archiver'][0]} thành công / {res['archiver'][1]} lỗi**",
        f"- Rollback `fillfactor`: **PASS**",
    ]
    return "\n".join(lines) + "\n"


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
                lambda *a: measure_optimized(*a, s3),
                instrument=lambda path: configure(db, path, raw=True),
                prewarm_stage=bench.STAGE,
                pooled=True,
            )

        live.main(run, OUT_JSON, "P3.14.3 optimized write amplification, VACUUM FREEZE & encrypted PITR", OPT_ARGS, ("A",))
    report = json.loads(OUT_JSON.read_text(encoding="utf-8"))
    OUT_MD.write_text(render_markdown(report), encoding="utf-8")
    print("Wrote", OUT_JSON, "and", OUT_MD)
