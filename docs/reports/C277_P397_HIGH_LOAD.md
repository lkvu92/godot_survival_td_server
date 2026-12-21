# P3.9.7 — Kết toán đồng thời, S3 và PITR

Ngày 21/12/2026. **Đạt mức 100 tài khoản Legend trên 500 WebSocket nền trong cụm cô lập.** Giới hạn nghiệm thu là p95 mở trận ≤400 ms, kết toán ≤500 ms, CPU trung bình ≤65% cho từng nhóm 4 vCPU, đủ giao dịch, phát lại, backup, S3 và PITR.

## Kết quả

| Tài khoản | Trận đã kết toán | p95 mở / kết toán (ms) | CPU hai Nakama | CPU PostgreSQL | CPU máy đo | RAM Nakama cuối lượt (GiB) | PITR (s) | Ledger |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [30](P397_text/C277_P395_30_dedicated_bounded_raw_pooled.json) | 180/180 | 181 / 146 | 19.96% | 9.61% | 29.0% | 0.82 | 12.11 | 1492 |
| [50](P397_text/C277_P395_50_dedicated_bounded_raw_pooled.json) | 300/300 | 179 / 158 | 30.29% | 14.35% | 34.0% | 0.88 | 12.14 | 2459 |
| [100](P397_text/C277_P395_100_dedicated_bounded_raw_pooled.json) | 600/600 | 246 / 203 | 58.71% | 28.18% | 46.6% | 1.11 | 12.38 | 4903 |

Mỗi mức dùng một DB dùng một lần. Mỗi tài khoản mở trận theo lịch lệch pha 6 vòng cách nhau 12 giây và thực hiện một phiên càn quét 6 lượt. Mỗi trận gửi lại yêu cầu kết toán để đối chiếu ledger. Có 3.000 lượt kiểm tra nền mỗi mức. Các kết nối nền không đại diện cho 500 người cùng chơi.

## Mức 100 và đối chứng

- 600/600 trận được DB chấp nhận, 600 lần phát lại theo kịch bản, 100 phiên càn quét, 0 lỗi, 0 retry do mất phản hồi. P95 phát lệnh trễ 14,81 ms. P95 phát lại 55,37 ms. P99 mở trận 376,26 ms và kết toán 607,58 ms. Đuôi kết toán vẫn vượt 500 ms.
- Trong 72,27 giây, 144 trận hoàn thành khi backup full và 30 trận khi backup incremental. Hai lượt S3 có 8 và 6 trận hoàn thành. Xác minh 6 cặp Parquet/manifest. WAL phát sinh 87.491.368 byte, archive 13 file thành công và 0 lỗi.
- PITR đối chiếu 801 phiên gồm 201 phiên mẫu, 4.903 dòng ledger, checksum theo operation_id, entry_no và delta, 6 mục archive và mốc trước/sau phục hồi. Backup pgBackRest nằm trên kho mã hóa cục bộ. S3 dùng SeaweedFS cục bộ.
- [Lượt trước khi đổi cách đọc pack](P397_raw/C277_P395_100_dedicated_bounded_raw_pooled.json) dùng 71,68% CPU Nakama, p95 mở/kết toán 342/291 ms, p95 get_stage_plan 244 ms. Với pack::text, p95 get_stage_plan còn 108 ms. GC giảm từ 204 xuống 156 chu kỳ cộng hai node. Hai lượt đơn có thể chịu ảnh hưởng tải nền.
- [Lượt có chèn mã đo RPC](P397_arc/C277_P395_100_dedicated_pooled.json) sau tối ưu mở khóa đạt 329/272 ms. [Lượt trước khi tối ưu mở khóa](P397_pool/C277_P395_100_dedicated_pooled.json) đạt 397/393 ms. Hai lượt này giới hạn RAM 4 GiB mỗi node.
- [Lượt P3.9.6 ban đầu](C277_P396_HIGH_LOAD_ACCEPTANCE.md) bị ngắt sau khi S3 hoãn. Công cụ hiện lưu checkpoint, thử xuất bù và ghi riêng trạng thái S3 trước khi phục hồi. Kiểm thử mô phỏng bao gồm hoãn tiếp, xuất bù thành công và lỗi. S3 chưa xác minh sẽ làm bài kiểm tra thất bại dù PITR đạt.

## Tái lập và phạm vi

Chạy từ server sau khi build Nakama. Chọn thư mục mới để giữ bằng chứng các lượt trước.

```powershell
New-Item -ItemType Directory docs/reports/P397_repeat
python tools/c277_p395.py --actors 100 50 30 --dedicated --bounded --pooled --raw --directory docs/reports/P397_repeat
python tools/c277_check_load.py (Get-ChildItem docs/reports/P397_repeat/*.json).FullName
```

Hai Nakama, mỗi node 2 vCPU, 2.600 MiB, GOMEMLIMIT 1.800 MiB, 4 VM JS và tối đa 12 kết nối DB. Cấu hình và vai trò worker được mô tả trong infra/21_C277_WORKERS.md. Dùng migration 372 để kiểm tra tiến độ càn quét trên DB thử. Bản build SHA-256 `aadba0634e89ac44858f8c14c26efd330f0dc0793ab832f97d2b07158684b77e`.

Chưa đo đỉnh RAM hoặc tải kéo dài trên hai VPS thật. Chưa xác nhận 1.000 CCU production hoặc ngân sách SSD 120 GB và S3 200 GB trong 24 tháng. Tiếp tục đo tăng trưởng theo ngày, tỷ lệ incremental trên dữ liệu đủ lớn, lưu lượng S3 ngoài và phục hồi theo lịch lưu giữ.
