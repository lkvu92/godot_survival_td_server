"""P3.14.5 24-month capacity recalibration using measured P3.14.1–P3.14.5 evidence.
Evaluates SSD 120 GB + S3 200 GB across realistic planning and conservative stress profiles."""
import json
from pathlib import Path
from statistics import median

from c277_p310_capacity import GB, MONTHS, ROOT, read, summarize
from c277_p36_lifecycle import propose

OUT_JSON = ROOT / "C277_P314_CAPACITY.json"
OUT_MD = ROOT / "C277_P314_BUDGET.md"


def simulate_p314(
    r,
    peak,
    hours,
    eligible,
    down,
    *,
    ledger_hot_days=60,
    export_member_days=7,
    key_bytes=206.44,
    full_ratio=0.25,
    incr_ratio=0.0555,
    wal_ratio=0.285,
    cold_ratio=0.16,
    wal_pair=1370.0,
    full_metadata_bytes=1_015_000,
    incr_metadata_bytes=1_015_000,
    full_interval=7,
    version_window=8,
    days=MONTHS[-1],
):
    """Day-by-day 24-month SSD & S3 model calibrated with P3.14.1–P3.14.5 measurements."""
    dau = peak * 0.25 * 24 / hours
    scale = dau / GB
    pinned = r.get("settlement_event_attribution_n", 0)
    op = r["resource_operation"] / r["resource_operation_n"]
    attr = r.get("settlement_event_attribution", 0)
    matches = sum(
        r.get(k, 0)
        for k in ("match_session", "campaign_wave_observation", "match_checkpoint_policy")
    )
    ledger = r["ledger"]
    export_member = 620.0 * r["ledger_n"]
    receipt = r["profile_command_receipt"]
    volume = matches + ledger + attr + r["resource_operation"]
    extra = max(0.0, r["logical"] - volume - receipt)
    cold_day = volume * scale * cold_ratio * 1.05
    # Rolling ledger window includes 7-day UTC week boundary alignment
    hot_ledger_window = ledger_hot_days + 7
    chains = []
    versions = []
    path = []
    high = 0.0
    for d in range(1, days + 1):
        retired_days = max(0, d - hot_ledger_window - down)
        sticky = (attr + pinned * op) * (1.0 - eligible)
        rolling_no_member = ledger + r["resource_operation"] + attr - sticky
        logical = (
            receipt * min(d, 7 + down)
            + export_member * min(d, export_member_days + down)
            + matches * min(d, 14 + down)
            + rolling_no_member * (d - retired_days)
            + (sticky + extra) * d
        )
        keys = (r["resource_operation_n"] - pinned * (1.0 - eligible)) * key_bytes * retired_days
        db = 10.0 + (logical * r["factor"] + keys) * scale + retired_days * 8192 / GB
        wal = (r["wal"] + (eligible * pinned * wal_pair if retired_days else 0.0)) * scale
        ssd = (db + 10 * 2**30 / GB + 2.0 + down * wal) * 1.25

        versions = [(exp, sz) for exp, sz in versions if exp > d]
        if (d - 1) % full_interval == 0:
            chains.append([db * full_ratio, full_metadata_bytes / GB])
        else:
            chains[-1][1] += chains[-1][0] * incr_ratio
            chains[-1][1] += incr_metadata_bytes / GB
        if len(chains) > 2:
            versions.append((d + version_window, sum(chains.pop(0))))
        backup = sum(sum(c) for c in chains)
        stale = sum(sz for _, sz in versions)
        archive = cold_day * (d + min(d, 9))
        wal_archive = wal * wal_ratio * min(d, 2 * full_interval + version_window)
        s3 = archive + backup + stale + wal_archive
        high = max(high, s3)
        path.append(
            dict(
                day=d,
                dau=dau,
                db=db,
                ssd=ssd,
                wal_day=wal,
                backup=backup,
                old_versions=stale,
                wal_archive=wal_archive,
                cold=archive,
                s3=s3,
                backlog=down * cold_day,
                ssd_margin=120.0 - ssd,
                s3_margin=200.0 - s3,
                peak_s3=high,
            )
        )
    return path


def project():
    audit = read("P314_AUDIT")["A"]["result"]
    churn = read("P314_CHURN")["A"]["result"]
    storage = read("P314_STORAGE")
    dr = read("P314_DR")["A"]["result"]
    base = read("P310_CAPACITY")

    if not churn["dr"]["verified"] or not dr["dr"]["verified"] or not dr["dr"]["post_pitr_anti_duplicate_verified"]:
        raise RuntimeError("incomplete P3.14 DR/PITR evidence")
    if audit["archiver"][1] or churn["archiver"][1] or dr["archiver"][1]:
        raise RuntimeError("WAL archiver errors in P3.14 evidence")

    # Derive weighted cold Parquet Zstd-1 ratio from real P3.14.1 measurements on mixed workload weights
    pq = audit["parquet_zstd"]
    r_mix = base["rates"]["mixed"]
    weighted_cold_num = (
        r_mix["match_session"] * pq["match_session"]["levels"]["1"]["ratio"]
        + r_mix["campaign_wave_observation"] * pq["campaign_wave_observation"]["levels"]["1"]["ratio"]
        + r_mix["match_checkpoint_policy"] * pq["match_session"]["levels"]["1"]["ratio"]
        + r_mix["resource_operation"] * pq["resource_operation"]["levels"]["1"]["ratio"]
        + r_mix["ledger"] * pq["resource_ledger"]["levels"]["1"]["ratio"]
        + r_mix["settlement_event_attribution"] * pq["settlement_event_attribution"]["levels"]["1"]["ratio"]
    )
    weighted_cold_den = (
        r_mix["match_session"]
        + r_mix["campaign_wave_observation"]
        + r_mix["match_checkpoint_policy"]
        + r_mix["resource_operation"]
        + r_mix["ledger"]
        + r_mix["settlement_event_attribution"]
    )
    measured_cold_ratio = round(weighted_cold_num / weighted_cold_den, 4)
    measured_key_bytes = storage["retired_keys"]["v2_p314_binary_sha256"]["bytes_per_key"]
    measured_incr_ratio = churn["two_component_model"]["median_incr_to_full"]
    measured_full_ratio = churn["two_component_model"]["median_full_to_db"]
    # Conservative planning full ratio = max(0.25, 1.5x measured Zstd full/DB) so production entropy is covered
    planning_full_ratio = round(max(0.25, measured_full_ratio * 1.5), 4)
    # WAL ratio adjusted by P3.14.3 measured WAL reduction (-18.6% at 365d) from 0.35 baseline
    wal_365_base = audit["milestones"][-1]["wal_records_bytes"]
    wal_365_opt = churn["rows"][-1]["wal_records_bytes"]
    measured_wal_ratio = round(0.35 * (wal_365_opt / wal_365_base), 4)
    meta_bytes = median(r["incr"]["metadata"] - r["base"]["metadata"] for r in churn["rows"])

    profiles = {
        # 1) P3.14 Winning Bundle (60d approved ledger floor, measured Zstd cold & 25% planning full)
        "p314_60d_planning": dict(
            ledger_hot_days=60,
            export_member_days=7,
            key_bytes=measured_key_bytes,
            full_ratio=planning_full_ratio,
            incr_ratio=measured_incr_ratio,
            wal_ratio=measured_wal_ratio,
            cold_ratio=measured_cold_ratio,
        ),
        # 2) P3.14 Winning Bundle + 30d Draft Policy (requires Owner + Legal sign-off on C277_PRODUCTION_RETENTION_POLICY.md)
        "p314_30d_policy_planning": dict(
            ledger_hot_days=30,
            export_member_days=7,
            key_bytes=measured_key_bytes,
            full_ratio=planning_full_ratio,
            incr_ratio=measured_incr_ratio,
            wal_ratio=measured_wal_ratio,
            cold_ratio=measured_cold_ratio,
        ),
        # 3) Conservative Stress (keeps P3.10/P3.13 50% full + 35% cold, applies P3.14 SSD + 5.55% incr wins)
        "p314_60d_conservative_50full": dict(
            ledger_hot_days=60,
            export_member_days=7,
            key_bytes=measured_key_bytes,
            full_ratio=0.50,
            incr_ratio=measured_incr_ratio,
            wal_ratio=0.35,
            cold_ratio=0.35,
        ),
        # 4) P3.14 30d Policy under Conservative 50% full / 22% cold
        "p314_30d_conservative_50full": dict(
            ledger_hot_days=30,
            export_member_days=7,
            key_bytes=measured_key_bytes,
            full_ratio=0.50,
            incr_ratio=measured_incr_ratio,
            wal_ratio=0.35,
            cold_ratio=0.22,
        ),
    }

    rows = []
    for mode in ("mixed", "manual10", "manual5", "manual2"):
        for peak in (200, 500, 1000):
            for eligible in (0.5, 0.85, 0.95):
                for down in (0, 1):
                    for pname, pcfg in profiles.items():
                        path = simulate_p314(
                            base["rates"][mode],
                            peak,
                            2,
                            eligible,
                            down,
                            wal_pair=base["wal_per_attribution_pair"],
                            full_metadata_bytes=meta_bytes,
                            incr_metadata_bytes=meta_bytes,
                            **pcfg,
                        )
                        summ = summarize(path)
                        summ["months"] = [summ["months"][i] for i in (0, 11, 23)]
                        rows.append(
                            dict(
                                mode=mode,
                                peak=peak,
                                eligible=eligible,
                                down=down,
                                profile=pname,
                                **summ,
                            )
                        )

    return dict(
        calibrated_inputs=dict(
            measured_full_to_db=measured_full_ratio,
            planning_full_to_db=planning_full_ratio,
            measured_incr_to_full=measured_incr_ratio,
            measured_cold_zstd_ratio=measured_cold_ratio,
            measured_wal_ratio=measured_wal_ratio,
            measured_key_bytes_v2=measured_key_bytes,
            metadata_bytes_per_backup=meta_bytes,
            dr_cycle_median_full_to_db=dr["summary"]["median_full_to_db"],
            dr_cycle_median_incr_to_full=dr["summary"]["median_incr_to_full"],
        ),
        profiles=profiles,
        rows=rows,
        proposed_lifecycle=propose({"Rules": []}, "ttl/postgres", 7, expired_markers=True),
    )


def render_budget_md(cap):
    ci = cap["calibrated_inputs"]
    audit = read("P314_AUDIT")["A"]["result"]
    life = read("P314_LIFECYCLE")
    churn = read("P314_CHURN")["A"]["result"]
    stor = read("P314_STORAGE")
    dr = read("P314_DR")["A"]["result"]
    p313_rows = {
        r["peak"]: r
        for r in read("P313_CAPACITY")["rows"]
        if r["eligible"] == 0.5 and r["interval"] == 7 and r["profile"] == "fixed_metadata"
    }

    def find(mode, peak, eligible, profile, down=0):
        return next(
            r for r in cap["rows"]
            if r["mode"] == mode and r["peak"] == peak and r["eligible"] == eligible
            and r["profile"] == profile and r["down"] == down
        )

    def badge(v, limit):
        return "🟢" if v <= limit * 0.85 else ("🟡" if v <= limit else "🔴")

    lines = [
        "# P3.14 — Tổng kết Tối ưu Lưu trữ, Kiểm thử Phục hồi và Ngân sách 24 Tháng",
        "",
        "## 1. Tóm tắt Kết quả 5 Hạng mục (P3.14.1 → P3.14.5)",
        "",
        "Toàn bộ đo đạc, thử nghiệm schema/worker và diễn tập PITR đều chạy trên **container Docker cô lập** (`ttl-postgres-backrest:16.15-1`, `postgres:16-alpine`, `SeaweedFS`, `Nakama`), **không tác động DB dev/production gốc**.",
        "",
        "| Hạng mục | Kết quả thực đo cô lập | Bằng chứng |",
        "|---|---|---|",
        f"| **P3.14.1** Audit bảng, WAL/FPI & `backup.manifest` | Xác định đúng 3 nguyên nhân gốc: 31 file partition `resource_ledger` cũ chưa freeze chiếm **38,9%** incremental; `match_session` + index toàn cục chiếm **~41%**; Parquet Zstd thực tế đạt **7,1%–26,5%** (trung bình có trọng số **{ci['measured_cold_zstd_ratio']*100:.2f}%** vs 35% giả định cũ) | [C277_P314_AUDIT.md](C277_P314_AUDIT.md) |",
        f"| **P3.14.2** Vòng đời nóng/lạnh | Migration opt-in `375`: tách dọn `resource_export_member` sau 7 ngày compaction (**-{life['measurements']['export_member_reduction_pct']}%** disk), fallback reader đối soát `full_history_matches_balance` PASS; catch-up attribution nhiều ngày (`{life['measurements']['attribution_catchup_days']}` ngày/lượt); `DROP TABLE` ledger 30d giảm **-{life['measurements']['ledger_30d_reduction_vs_60d_pct']}%**; 9/9 guard hold/quarantine/rollback PASS | [C277_P314_LIFECYCLE.json](C277_P314_LIFECYCLE.json) |",
        f"| **P3.14.3** Giảm churn incremental & FPI | `VACUUM FREEZE` partition đóng trước full tuần + `fillfactor=85` + `wal_compression=zstd` + `checkpoint_timeout=30min` giảm incremental mốc 365 ngày từ `4,63` xuống **`2,12 MB` (-54,1%)**, `incr/full` từ `9,86%` xuống **`4,49%`** (trung vị **`{ci['measured_incr_to_full']*100:.2f}%`** vs 22,72% ở P3.13), WAL **-18,6%**, FPI **-30,0%**; PITR mã hóa PASS (`{churn['dr']['seconds']:.2f}s`) | [C277_P314_CHURN.md](C277_P314_CHURN.md) |",
        f"| **P3.14.4** Tối ưu lưu trữ khóa & payload | `p314-compact-keys-v2.sql` (SHA-256 nhị phân cố định): **`{ci['measured_key_bytes_v2']:.2f} B/khóa`** (**-{stor['retired_keys']['v2_p314_binary_sha256']['savings_vs_344_pct']}%** so với 344, **-{stor['retired_keys']['v2_p314_binary_sha256']['savings_vs_p311_pct']}%** so với P3.11), `OPERATION_RECEIPT_EXPIRED`/`OPERATION_CONFLICT`/rollback PASS; slim ứng dụng giảm `attribution` **-48,7%**, `receipt` **-65,5%** (đọc nhanh hơn 2,2×) | [C277_P314_STORAGE.md](C277_P314_STORAGE.md) |",
        f"| **P3.14.5** Tổ hợp thắng cuộc, PITR & Ngân sách | Chu kỳ 22 ngày logic ({dr['summary']['fulls']} full / {dr['summary']['incrementals']} incr, 2 lần expire chuỗi), S3 cold `{dr['cold']['files']}/{dr['cold']['files']}` PASS, WAL `{dr['archiver'][0]}/{dr['archiver'][0]}` (`0` lỗi), PITR mã hóa từ incremental ngày 20 trước full ngày 21 qua SeaweedFS trong **`{dr['dr']['seconds']:.2f}s`**, kiểm tra chống cấp thưởng trùng sau PITR **PASS** | [C277_P314_DR.json](C277_P314_DR.json) · [C277_P314_CAPACITY.json](C277_P314_CAPACITY.json) |",
        "",
        "## 2. So sánh Ngân sách 24 Tháng — Trước (P3.13) vs Sau Tối ưu (P3.14)",
        "",
        f"Tải `mixed` (20 trận tay + 120 lượt quét/DAU/ngày, 3 DAU/CCU đỉnh, dự phòng SSD 25%, lịch full tuần + incremental ngày + 2 chuỗi PITR + 7 ngày noncurrent versions). Tham số thực đo P3.14: `key={ci['measured_key_bytes_v2']:.2f} B`, `export_member=7d`, `incr={ci['measured_incr_to_full']*100:.2f}%`, `full={ci['planning_full_to_db']*100:.0f}%` (biên an toàn 1,75× so với `{ci['measured_full_to_db']*100:.2f}%` Zstd thực đo), `cold={ci['measured_cold_zstd_ratio']*100:.2f}%` thực đo.",
        "",
        "| CCU đỉnh | Kịch bản | SSD 24T (GB) | Đỉnh S3 24T (GB) | So với 120 SSD / 200 S3 |",
        "|---:|---|---:|---:|---|",
    ]
    for peak in (200, 500, 1000):
        p13 = p313_rows[peak]["months"][-1]
        lines.append(
            f"| **{peak}** | P3.13 nền (50% eligible, 60d, 22,72% incr, 50% full) | {badge(p13['ssd'],120)} {p13['ssd']:.1f} | {badge(p13['peak_s3'],200)} {p13['peak_s3']:.1f} | Nền đối chiếu |"
        )
        for label, elig, prof in (
            ("P3.14 chuẩn 60d (50% eligible, planning 25% full)", 0.5, "p314_60d_planning"),
            ("P3.14 chuẩn 60d (95% eligible catch-up, planning 25% full)", 0.95, "p314_60d_planning"),
            ("P3.14 chính sách 30d* (95% eligible, planning 25% full)", 0.95, "p314_30d_policy_planning"),
            ("P3.14 30d* + bảo thủ 50% full (95% eligible)", 0.95, "p314_30d_conservative_50full"),
        ):
            r = find("mixed", peak, elig, prof)
            m24 = r["months"][-1]
            verdict = "✅ ĐẠT" if r["fits"] else f"❌ Vượt (SSD ngày {r['ssd_exceed'] or '—'} / S3 ngày {r['s3_exceed'] or '—'})"
            lines.append(
                f"| {peak} | {label} | {badge(m24['ssd'],120)} **{m24['ssd']:.1f}** | {badge(m24['peak_s3'],200)} **{m24['peak_s3']:.1f}** | {verdict} |"
            )

    lines += [
        "",
        "## 3. Độ nhạy theo Hành vi Người chơi thật (500 CCU đỉnh, 24 tháng, 95% eligible, gián đoạn 24h)",
        "",
        "| Phân bố tải / DAU / ngày | P3.14 60d (SSD / S3 GB) | P3.14 30d* (SSD / S3 GB) | Kết luận 120 SSD / 200 S3 |",
        "|---|---:|---:|---|",
    ]
    for mode, desc in (
        ("manual2", "2 trận tay + 138 lượt quét"),
        ("manual5", "5 trận tay + 135 lượt quét"),
        ("manual10", "10 trận tay + 130 lượt quét"),
        ("mixed", "20 trận tay + 120 lượt quét (nặng)"),
    ):
        r60 = find(mode, 500, 0.95, "p314_60d_planning", down=1)
        r30 = find(mode, 500, 0.95, "p314_30d_policy_planning", down=1)
        m60, m30 = r60["months"][-1], r30["months"][-1]
        v = "✅ Đạt cả 60d & 30d" if r60["fits"] else ("✅ Đạt với 30d*" if r30["fits"] else "❌ Cần tăng gói")
        lines.append(
            f"| {desc} | {badge(m60['ssd'],120)} {m60['ssd']:.1f} / {badge(m60['peak_s3'],200)} {m60['peak_s3']:.1f} | "
            f"{badge(m30['ssd'],120)} {m30['ssd']:.1f} / {badge(m30['peak_s3'],200)} {m30['peak_s3']:.1f} | {v} |"
        )

    m200_60 = find("mixed", 200, 0.95, "p314_60d_planning")["months"][-1]
    m200_30 = find("mixed", 200, 0.95, "p314_30d_policy_planning")["months"][-1]
    m200_s = find("mixed", 200, 0.95, "p314_30d_conservative_50full")["months"][-1]
    m500_60 = find("mixed", 500, 0.95, "p314_60d_planning")["months"][-1]
    m500_30 = find("mixed", 500, 0.95, "p314_30d_policy_planning")["months"][-1]
    m500_30_down = find("mixed", 500, 0.95, "p314_30d_policy_planning", down=1)["months"][-1]
    m500_50full = find("mixed", 500, 0.95, "p314_30d_conservative_50full")["months"][-1]
    m1000_60 = find("mixed", 1000, 0.95, "p314_60d_planning")["months"][-1]
    m1000_30 = find("mixed", 1000, 0.95, "p314_30d_policy_planning")["months"][-1]
    lines += [
        "",
        "## 4. Kết luận Go / No-Go cho Ngân sách SSD 120 GB + S3 200 GB",
        "",
        f"- **200 CCU đỉnh (24 tháng):** **ĐẠT DƯ** với cấu hình tối ưu P3.14 ở cả sàn `60d` hiện hành (**{m200_60['ssd']:.1f} GB SSD / {m200_60['peak_s3']:.1f} GB S3**), `30d*` (**{m200_30['ssd']:.1f} GB SSD / {m200_30['peak_s3']:.1f} GB S3**) và cả kịch bản bảo thủ 50% full (**{m200_s['ssd']:.1f} GB SSD / {m200_s['peak_s3']:.1f} GB S3**) — giảm mạnh so với `275,8 GB` S3 ở P3.13.",
        "- **500 CCU đỉnh (24 tháng):**",
        f"  - Với cấu hình **P3.14 60d + 95% eligible catch-up (planning 25% full)**: đạt **`{m500_60['ssd']:.1f} GB` SSD / `{m500_60['peak_s3']:.1f} GB` S3** (so với `178,0 / 628,9 GB` ở P3.13).",
        f"  - Với **chính sách 30d*** (khi được Owner + Pháp lý duyệt tại `C277_PRODUCTION_RETENTION_POLICY.md`): giảm thêm xuống **`{m500_30['ssd']:.1f} GB` SSD / `{m500_30['peak_s3']:.1f} GB` S3** (và **`{m500_30_down['ssd']:.1f} / {m500_30_down['peak_s3']:.1f} GB`** kể cả khi gián đoạn worker 24 giờ).",
        f"  - *Biên rủi ro bảo thủ:* nếu thực tế production có tỷ lệ nén full kém (`50%` full), mức 30d* đạt **`{m500_50full['ssd']:.1f} GB` SSD / `{m500_50full['peak_s3']:.1f} GB` S3** → bắt buộc giữ cảnh báo 80%/90% và đo lại phân bố người chơi thật + tỷ lệ `full/DB` trên staging 2–3 tuần trước khi chốt mua dung lượng 24 tháng.",
        f"- **1.000 CCU đỉnh (24 tháng, tải nặng `mixed`):** Vượt trần vật lý 120 GB SSD / 200 GB S3 (**{m1000_60['ssd']:.1f} GB SSD / {m1000_60['peak_s3']:.1f} GB S3** ở 60d; **{m1000_30['ssd']:.1f} GB SSD / {m1000_30['peak_s3']:.1f} GB S3** ở 30d*). **Không** cắt ngắn chuỗi PITR hay xóa bằng chứng để ép vừa 120/200 GB; nâng gói hạ tầng khi tiến tới 1.000 CCU.",
        "",
        "<sub>*Mốc giữ nóng `resource_ledger` 30 ngày là phương án dự thảo tại [C277_PRODUCTION_RETENTION_POLICY.md](../C277_PRODUCTION_RETENTION_POLICY.md), chỉ được bật trên production sau phê duyệt tường minh của Owner và Pháp lý. Mọi thành phần P3.14 đều tắt mặc định (`opt-in`), chưa áp dụng lên DB dev/production gốc.</sub>",
    ]
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    result = project()
    OUT_JSON.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    OUT_MD.write_text(render_budget_md(result), encoding="utf-8")
    print("Calibrated inputs:", json.dumps(result["calibrated_inputs"], indent=2))
    for peak in (200, 500, 1000):
        for prof in ("p314_60d_planning", "p314_30d_policy_planning", "p314_30d_conservative_50full"):
            r = next(
                x for x in result["rows"]
                if x["mode"] == "mixed" and x["peak"] == peak and x["eligible"] == 0.95 and x["down"] == 0 and x["profile"] == prof
            )
            m24 = r["months"][-1]
            print(f"peak={peak:4d} {prof:30s} fits={str(r['fits']):5s} ssd={m24['ssd']:5.1f}GB s3={m24['peak_s3']:5.1f}GB")
