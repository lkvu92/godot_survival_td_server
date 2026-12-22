# P3.14.1 — Báo cáo Kiểm toán Dung lượng Bảng, Index, WAL/FPI và Incremental Backup

Đo trên cụm Docker PostgreSQL 16.15 + pgBackRest (block + bundle + Zstd + active history) + Nakama hoàn toàn cô lập, **không chạm DB gốc**. Fixture tích lũy đầy đủ bảng kinh tế (`match_session`, `campaign_wave_observation`, `match_checkpoint_policy`, `resource_operation`, `resource_ledger` theo tuần UTC, `resource_export_member`, `settlement_event_attribution`, `profile_command_receipt`, `retired_operation_key`).

## 1. Tổng hợp 4 mốc tuổi (30 / 90 / 180 / 365 ngày logic)

| Tuổi DB | DB (MB) | Full (MB) | Full/DB | Incr (MB) | Incr/Full | WAL (MB) | FPI (MB) | FPI % |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 30d | 79.81 | 10.67 | 13.37% | 1.66 | 15.53% | 2.18 | 0.48 | 22.0% |
| 90d | 130.64 | 18.22 | 13.95% | 1.92 | 10.55% | 2.96 | 1.30 | 44.0% |
| 180d | 191.87 | 27.56 | 14.36% | 2.50 | 9.08% | 3.32 | 1.64 | 49.2% |
| 365d | 317.27 | 46.91 | 14.78% | 4.63 | 9.86% | 4.30 | 2.63 | 61.2% |

## 2. Top bảng chiếm dung lượng vật lý tại mốc 365 ngày

| Bảng | Partitions | Main Heap (MB) | TOAST (MB) | Index (MB) | Tổng (MB) | % DB |
|---|---:|---:|---:|---:|---:|---:|
| `log_economy.match_session` | 1 | 24.18 | 61.12 | 3.70 | 89.04 | 28.1% |
| `log_economy.resource_ledger` | 54 | 23.74 | 0.44 | 34.94 | 60.66 | 19.1% |
| `log_economy.resource_operation` | 1 | 25.06 | 0.01 | 25.89 | 50.99 | 16.1% |
| `public.enemy_stage_entries` | 1 | 22.68 | 0.01 | 1.03 | 23.75 | 7.5% |
| `log_economy.resource_export_member` | 1 | 15.37 | 0.01 | 6.84 | 22.25 | 7.0% |
| `log_economy.retired_operation_key` | 1 | 9.20 | 0.01 | 6.21 | 15.45 | 4.9% |
| `log_economy.settlement_event_attribution` | 1 | 10.08 | 0.01 | 2.10 | 12.22 | 3.9% |
| `log_economy.match_checkpoint_policy` | 1 | 6.37 | 0.01 | 0.59 | 7.00 | 2.2% |
| `log_economy.campaign_wave_observation` | 1 | 3.56 | 0.01 | 2.24 | 5.84 | 1.8% |
| `public.game_stage_waves` | 1 | 2.40 | 1.38 | 0.18 | 3.99 | 1.3% |
| `log_economy.profile_command_receipt` | 1 | 0.67 | 0.01 | 0.46 | 1.16 | 0.4% |
| `public.enemy_skill_catalog` | 1 | 0.52 | 0.07 | 0.04 | 0.66 | 0.2% |

## 3. Top nguyên nhân sinh WAL & FPI trong cửa sổ 1 ngày (mốc 365 ngày)

| Quan hệ | Block duy nhất | Lượt chạm | FPI (MB) | Data (MB) | Tổng block bytes (MB) |
|---|---:|---:|---:|---:|---:|
| `log_economy.resource_operation` | 252 | 904 | 1.00 | 0.13 | 1.12 |
| `log_economy.match_session` | 129 | 429 | 0.54 | 0.08 | 0.62 |
| `log_economy.resource_export_member` | 91 | 1505 | 0.14 | 0.34 | 0.48 |
| `log_economy.campaign_wave_observation` | 80 | 194 | 0.37 | 0.01 | 0.39 |
| `log_economy.profile_command_receipt` | 32 | 625 | 0.05 | 0.16 | 0.21 |
| `log_economy.match_checkpoint_policy` | 37 | 92 | 0.19 | 0.02 | 0.21 |
| `log_economy.settlement_event_attribution` | 36 | 92 | 0.15 | 0.03 | 0.19 |
| `toast:match_session` | 25 | 184 | 0.01 | 0.14 | 0.15 |
| `toast:storage` | 23 | 267 | 0.01 | 0.12 | 0.13 |
| `public.storage` | 16 | 697 | 0.02 | 0.07 | 0.09 |
| `log_economy.resource_ledger_pkey` | 14 | 350 | 0.01 | 0.06 | 0.07 |
| `log_economy.resource_ledger` | 12 | 322 | 0.00 | 0.06 | 0.07 |

## 4. Bóc tách trực tiếp `backup.manifest` của bản Incremental mốc 365 ngày

- Tổng dữ liệu tái dùng từ base full (reference): **130.96 MB**
- Tổng dữ liệu phải copy mới vào incremental (repo-size): **4.63 MB**

| Thành phần bị copy mới trong Incremental | Số file | Raw (MB) | Repo compressed (MB) | % Incr |
|---|---:|---:|---:|---:|
| `log_economy.resource_ledger` | 31 | 12.53 | 1.80 | 38.9% |
| `log_economy.match_session` | 2 | 24.21 | 0.60 | 13.0% |
| `log_economy.resource_operation [index]` | 3 | 25.89 | 0.60 | 12.9% |
| `log_economy.match_session [index]` | 7 | 3.70 | 0.35 | 7.6% |
| `log_economy.campaign_wave_observation [index]` | 3 | 2.24 | 0.26 | 5.6% |
| `log_economy.match_checkpoint_policy` | 2 | 6.39 | 0.15 | 3.3% |
| `log_economy.match_checkpoint_policy [index]` | 1 | 0.59 | 0.15 | 3.3% |
| `pg_catalog.pg_statistic` | 1 | 0.69 | 0.12 | 2.7% |
| `log_economy.resource_export_member [index]` | 4 | 6.84 | 0.09 | 2.0% |
| `log_economy.settlement_event_attribution [index]` | 1 | 2.10 | 0.09 | 1.9% |
| `log_economy.profile_command_receipt` | 2 | 0.70 | 0.06 | 1.2% |
| `log_economy.resource_operation` | 2 | 25.08 | 0.04 | 0.9% |

## 5. So sánh nén Parquet Zstd (level 1 / 3 / 6 / 9) trên dữ liệu thực

| Dataset | Số dòng | Raw JSON (KB) | Zstd-1 (KB / %) | Zstd-3 (KB / %) | Zstd-6 (KB / %) | Zstd-9 (KB / %) |
|---|---:|---:|---:|---:|---:|---:|
| `match_session` | 40 | 268.9 | 19.0 (7.1%) | 18.9 (7.0%) | 18.9 (7.0%) | 18.8 (7.0%) |
| `campaign_wave_observation` | 40 | 15.5 | 5.4 (35.1%) | 5.5 (35.3%) | 5.4 (35.0%) | 5.4 (35.1%) |
| `resource_operation` | 172 | 92.9 | 24.6 (26.5%) | 25.3 (27.3%) | 25.3 (27.3%) | 25.3 (27.3%) |
| `resource_ledger` | 280 | 80.3 | 9.0 (11.2%) | 9.2 (11.5%) | 9.2 (11.5%) | 9.2 (11.5%) |
| `settlement_event_attribution` | 40 | 22.8 | 4.5 (19.8%) | 4.6 (20.0%) | 4.5 (19.9%) | 4.5 (19.9%) |
