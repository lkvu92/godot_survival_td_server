# P3.14.3 — Báo cáo Giảm Write Amplification, FPI và Phình Incremental Backup

Đối chứng A/B trên cùng fixture tích lũy đầy đủ bảng kinh tế (30 / 90 / 180 / 365 ngày logic) trong cụm Docker PostgreSQL 16.15 + pgBackRest (`aes-256-cbc`, `repo1-block=y`, `repo1-bundle=y`, `repo1-retention-history=0`, `compress-type=zst`) + SeaweedFS cô lập.

**Cấu hình tối ưu thử nghiệm (opt-in):** `VACUUM (FREEZE, ANALYZE)` partition đóng trước full tuần + `fillfactor=85` trên `resource_balance`/`storage` + `wal_compression=zstd` + `checkpoint_timeout=30min` + `checkpoint_completion_target=0.9`.

## 1. So sánh A/B với Baseline P3.14.1

| Tuổi DB | Incr Baseline (MB) | Incr Tối ưu (MB) | Giảm Incr | Incr/Full (Base → Opt) | WAL (Base → Opt MB) | FPI (Base → Opt MB) | HOT Update % |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 30d | 1.66 | 0.66 | **-60.4%** | 15.53% → 6.07% | 2.18 → 2.01 | 0.48 → 0.32 | 37.3% |
| 90d | 1.92 | 1.15 | **-40.4%** | 10.55% → 6.22% | 2.96 → 2.53 | 1.30 → 0.87 | 39.7% |
| 180d | 2.50 | 1.41 | **-43.8%** | 9.08% → 5.03% | 3.32 → 2.81 | 1.64 → 1.14 | 43.9% |
| 365d | 4.63 | 2.12 | **-54.1%** | 9.86% → 4.49% | 4.30 → 3.50 | 2.63 → 1.84 | 44.4% |

## 2. Hiệu chỉnh Mô hình Incremental 2 Thành phần

- Thành phần nóng theo ngày (`daily_hot_churn_bytes` ở tải fixture): **0.266 MB**
- Hệ số rò rỉ trang lạnh theo tổng DB (`cold_leakage_per_db_byte`): **0.5891%** tổng DB mỗi ngày (tương đương ~**5.55%** bản full trung vị sau tối ưu)
- Tỷ lệ `Full / DB` trung vị (Zstd): **14.22%**

## 3. Kiểm chứng Phục hồi Mã hóa (PITR chuỗi trước qua SeaweedFS)

- Restore label (incremental trước full cuối): `20261221-193034F_20261221-193045I`
- Tải kho mã hóa từ SeaweedFS: **102.15 MB**
- Thời gian phục hồi PITR + đối soát checksum 5 bảng: **17.47 giây** (`verified=True`)
- WAL archive: **62 thành công / 0 lỗi**
- Rollback `fillfactor`: **PASS**
