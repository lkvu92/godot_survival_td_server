# C277 — Tinh gọn log và bằng chứng G2

Trạng thái: IN_PROGRESS / sampling, cold archive và dọn phiên mới đã bật trên develop local ngày 2026-12-10; bốn object lịch sử cũ vẫn thiếu; chưa nghiệm thu production. Căn cứ áp dụng và phân loại G2 phải được người phụ trách pháp lý duyệt trước khi thay đổi thời hạn xóa. Tài liệu này bổ sung [checklist triển khai](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md), không thay thế các gate P1–P6.

<a id="c277-20261221"></a>
## Việc tiếp theo — Đo và tối ưu dung lượng C277 (21/12/2026)

**Đã đo P0.1–P2.2 và đạt mục tiêu thử nghiệm byte dòng trên clone. Chưa đạt ngân sách 24 tháng.** Tiếp nối [hàng đợi 10.5](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md#105-hàng-đợi-công-việc-tiếp-theo). Mục tiêu thử nghiệm là giảm 20–35% byte dữ liệu dòng trên cùng workload. Đánh giá riêng dung lượng SSD, WAL phát sinh và S3 lưu giữ. Không cộng tỷ lệ tiết kiệm giữa các thử nghiệm có chung payload. Giữ nguyên bằng chứng tài sản, hash quyết định, audit, chi tiết bất thường và chính sách sampling.


**[P3.14.1–P3.14.5 local cô lập — PASS](reports/C277_P314_BUDGET.md)** ([kế hoạch](C277_P314_STORAGE_OPTIMIZATION_PLAN.md)). Giảm incremental 365 ngày **-54,1%** (`4,63 → 2,12 MB`, trung vị `5,55%`), `export_member` **-68,9%**, `retired_operation_v2` **`206,44 B/khóa` (-43,0%)**, PITR chuỗi trước qua SeaweedFS `11,60s` + chống cấp trùng sau PITR PASS. Ở 500 CCU tải `mixed` (95% eligible, planning 25% full): 60d đạt `100,0 GB SSD / 138,7 GB S3`, 30d* đạt `86,5 GB SSD / 125,1 GB S3` (đều đạt 120/200 GB). Mọi thành phần `opt-in`, chưa chạm DB gốc/production (Contract `v1.191.0`).

**[P3.12 — Đã đo tải kéo dài cục bộ, chưa nghiệm thu production](reports/C277_P312_SOAK.md)**. 500 WS nền và 50 tài khoản Legend đạt 1.250/1.250 trận trong lượt đối chứng, p95 mở/kết toán 359/238 ms. 100 tài khoản trên 500 hoặc 1.000 WS vượt CPU và độ trễ. Đã sửa chạy bù nhiều ngày S3 và xác minh 18/18 cặp trong hai lượt sau. Cần tách máy phát tải và kiểm chứng trên hai VPS thực.

**[P3.13.1–5 local](reports/C277_P313_BUDGET.md)** Đã đo 4 cặp backup, phục hồi PITR, thử lịch 8 ngày và tính 180 kịch bản. Giữ lịch tuần. Ngân sách 24 tháng còn phụ thuộc tỷ lệ thay đổi dữ liệu thực tế.

**[P3.12.3 / P3.12.4 local](reports/C277_P31234_LOCAL.md)** 1.000 WS + 75 gameplay, 30 min x 2, 4/6 VM, 11.250/11.250 games per run, PITR + S3 PASS.

**[P3.12.1 — Đã đo VM và SQL riêng, còn thiếu máy phát tải riêng](reports/C277_P3121_75_GAMEPLAY.md)**. Bỏ lần đọc lại hero/inventory và kinh mạch khi cập nhật bảng xếp hạng sau commit. Mỗi lượt 75 tài khoản ngắn đạt 450/450 trận, S3 6/6 và PITR. Đo trực tiếp `rp.Get(ctx)` cho thấy p95 chờ VM khoảng 1 giây khi CPU toàn máy trên 90%; 8 VM làm p95 RPC xấu đi. Cần chạy 30–60 phút trên máy phát tải độc lập trước nghiệm thu.

**[P3.11 — Đã triển khai thử nghiệm lưu trữ và chạy lại 504 kịch bản](reports/C277_P311_STORAGE.md)**. 500 CCU đỉnh, block và khóa gọn, dọn 50% attribution dự kiến 177,98 GB SSD và đỉnh 413,05 GB S3. Nếu đủ điều kiện dọn 100% thì 128,68 / 321,86 GB. Chưa bật production. Tiếp theo đo tải dài hạn trên hai VPS và kiểm chứng tốc độ dọn ngày lớn. Kiểm thử tĩnh toàn server còn vướng C306.

**[P3.10 — Đã kiểm thử chu kỳ lưu trữ, chưa đạt ngân sách 24 tháng](reports/C277_P310_CAPACITY.md)**. Đã chạy hai chu kỳ 22 ngày, PITR từ bản tải lại qua S3, kiểm tra phân vùng 730 ngày và dự toán 731 ngày. Với 500 CCU đỉnh, 1.500 DAU, 20 trận tay và 120 lượt quét mỗi người mỗi ngày, kế hoạch mặc định cần 228,39 GB SSD và đỉnh 733,96 GB S3. Block giảm đỉnh S3 còn 507,58 GB. Chưa duyệt 120/200 GB cho tải này. Tiếp theo đo phân bố trận thật, xác minh tỷ lệ backup trên DB đủ lớn và tốc độ xử lý backlog trước khi quyết định ngân sách.

**[P3.9.7 — Đạt tải cô lập 30, 50 và 100 tài khoản trên 500 WS](reports/C277_P397_HIGH_LOAD.md)**. Mức 100 đạt 600/600 trận, p95 mở/kết toán 246/203 ms, CPU Nakama 58,71%. Đã đối soát replay, S3, WAL và PITR. Tiếp theo đo dung lượng theo ngày và kiểm tra tải kéo dài trên hai VPS trước khi nghiệm thu production.

**[P3.9.5 — 50 và 100 tài khoản trên 500 WS](reports/C277_P395_20261221.md)**. P95 kết toán vượt 500 ms từ mức 50. Lượt đối chứng 100 có 13 lỗi. Ưu tiên P3.9.6 trước nghiệm thu dung lượng.

**[P3.9.4 — CPU bão hòa và khôi phục phiên](reports/C277_P394_20261221.md)**. Chưa đạt p95 mở trận. Cần truy vết SWEEP_ACTIVE và kiểm tra trên hai VPS với backup thật.

**[P3.9.3 — CPU, mất phản hồi và lịch backup](reports/C277_P393_20261221.md)** — Đo trên hai node giới hạn CPU, kiểm tra lại đúng giao dịch mở trận, đóng túi, kết toán và từ chối yêu cầu khác. Giảm dựng lại dữ liệu. pgBackRest chạy một tiến trình backup ưu tiên thấp. Chưa nghiệm thu production.

**[P3.9.2 — Giao dịch mở trận và tải kéo dài](reports/C277_P392_20261221.md)** — Migration 371 dùng lại snapshot đã phục dựng trong cùng giao dịch. Đo A/B trên hai node và kiểm tra gameplay cùng worker S3, pgBackRest, WAL và PITR ở cụm cô lập. Chưa nghiệm thu production.

**[P3.9.1 — Nhân vật, trang bị và JSONB](reports/C277_P391_20261221.md)** — Cache định nghĩa tĩnh giữa các VM, tính riêng dung lượng dữ liệu động. Đo CPU, GC và SQL commit cùng bước đăng ký trước pack và thẻ ở cụm cô lập. Chưa nghiệm thu production.

**[P3.9 — Chi phí tạo snapshot](reports/C277_P39_20261221.md)** — Đã bỏ thử nghiệm cache kích thước JSONB. Chia sẻ phần tĩnh đợt quái và phần thưởng giữa VM cùng node cho ải được chọn, đối chiếu P3.8.4 trên cùng cấu hình DB. Giữ giới hạn 512 KiB và kiểm tra lại dữ liệu từng phiên. Chưa nghiệm thu production.

**[P3.8.5 — Snapshot pack và thời gian mở trận](reports/C277_P385_20261221.md)** — Đã đo riêng nạp trước pack và thẻ trên hai node cô lập. Giữ runtime P3.8.4 vì thử nghiệm giải mã từng kỹ năng tăng p95 khi cache ấm. Chưa đạt 500 ms. Cần đo tiếp economyCampaignSnapshot và thời gian chờ cấp VM trước khi triển khai production.

**[P3.8.4 · Cache cấp node và roadmap](reports/C277_P384_20261221.md)** — 24/24 lần VM nạp mới dùng dữ liệu khởi động đã kiểm stamp. Vẫn vượt p95 500 ms. Ghi snapshot pack lần đầu còn chờ. Xem infra/21_C277_WORKERS.md trước canary.

**[P3.8.3 · Nạp catalog và commit đồng thời](reports/C277_P383_20261221.md)** — thu gọn dữ liệu truyền và kiểm tra riêng các đợt tám tài khoản mở trận cùng lúc. Chưa nghiệm thu production.

**[P3.8.2 · Đọc dữ liệu mở trận theo lô](reports/C277_P382_20261221.md)** — dùng chung dữ liệu trong một RPC, đo riêng thời gian gọi SQL commit và khởi tạo catalog. Chưa nghiệm thu production.

**[P3.8.1 · Tối ưu kiểm tra kích thước snapshot](reports/C277_P38_20261221.md)** — 252/252 trận mỗi bản, trung vị p95 mở trận 633/466 ms. Chỉ 4/14 lượt dưới 500 ms. Còn mở đo đảo thứ tự tải, tách chi phí cache lạnh và kiểm tra qua Tunnel.

### Mẫu tham chiếu và giới hạn

Đo chỉ đọc trên develop, một tài khoản ngày 20/12/2026 theo giờ Việt Nam. Tổng khoảng 2,22 MB dữ liệu dòng, trong đó observation khoảng 11,5 KB (0,52%). Có 72 phiên Campaign nhiều độ khó và 719 lượt quét. Đây là ngày hoạt động cao. Dùng mẫu này để chọn việc ưu tiên. Khi đo lại phải chốt cùng thời điểm cho mọi bảng, ghi phiên bản runtime, migration, codec và tuổi receipt. Không đưa email, token hay JSON người chơi vào báo cáo.

| Quan sát | Ý nghĩa khi lập phép thử |
| --- | --- |
| 5 trận Legend cuối, khoảng 19,27 KB/trận gồm túi và giao dịch liên quan | Mẫu nhỏ. Ghép theo ID phiên, operation và scope khi đo lại. Báo riêng bản ghi chỉ ghép được theo thời gian. |
| 4 lô quét nhanh 66 lượt Legend, khoảng 13 KB/lô | Đếm lượt bằng vé bị trừ. Đo riêng quét theo thời gian, hủy và kết thúc ngay. |
| 36 payload chưa nén, 558.517 B xuống 341.312 B khi thử codec 357 | Tiết kiệm thử 217.205 B trước chi phí ghi thật. Chưa xác nhận mức giảm disk hay WAL. |
| 579 dòng ledger khoảng 134 KB, export member 359 KB gồm 234 KB payload_text | Kiểm tra thời gian hai bản cùng tồn tại và phụ thuộc của reader trước khi đổi schema. |

### Trình tự thực hiện

- [x] **P0.1 · DBA và QA — Chốt đường cơ sở trước khi thay writer.** Dựng hai DB cô lập cùng phiên bản, cấu hình, dữ liệu đầu vào và trạng thái đầu kỳ. Dùng dữ liệu ẩn danh. Chạy tối thiểu ba lượt mỗi kịch bản, cùng số giao dịch và retry. Tách tải nền, migration, seed và bảo trì. Ghi số mẫu, trung vị và khoảng dao động. Chốt ngưỡng CPU, p95 ghi và replay theo SLO trước khi đánh giá.
  - Mẫu ngày gồm 249 thể lực theo C362 và 420 thể lực theo giả định vận hành. Với 420, thử 140 trận, 20 trận + 120 lượt quét và 140 lượt quét. Tách nhóm cấp thấp, Lv50, Lv99, inventory lớn, dùng vật phẩm liên tục, bỏ trận, nhận thư lô và ngày nâng cấp nhiều.
  - Đo từng RPC bằng chênh lệch trước/sau của pg_stat_wal.wal_bytes trên cụm cô lập, trừ lượt chạy nền cùng thời lượng. Ghi checkpoint, WAL nén thực lưu, CPU và p95. Đo pg_table_size gồm TOAST, pg_indexes_size và pg_total_relation_size theo partition, tính catalog dùng chung một lần. Tách byte dòng, trang đã cấp phát và không gian tái sử dụng sau vacuum.
- [x] **P0.2 · Backend và DBA — Mở rộng thử nghiệm nén receipt.** Rà trigger thực chạy của [migration 357](../migrations/357_tower_talisman_receipt_compression.sql). Thử use_consumable trước, sau đó talisman_action, checkin_claim, tribulation_start và tribulation_finish. Giữ điều kiện payload từ 1.024 B và chỉ nén nếu tiết kiệm trên 100 B. Dùng migration mới, đọc được cả hai định dạng. Kiểm tra JSON, hash và replay sau giao dịch khác, retry đồng thời qua hai node, retry khác nội dung, export và prune. Đổi CPU nén/giải nén lấy mức giảm disk đo được.
- [x] **P1.1 · Backend và QA — Túi chiến đấu.** Lặp lại mẫu reserve/close ở đợt 2 bên dưới trên schema thật. So nén độc lập với inventory gốc + delta có thứ tự. Fallback khi thiếu base hoặc delta lớn hơn. Thử item trùng ID, đổi vị trí, instance, mất mạng, bỏ trận và prune lệch thứ tự. Kiểm số lượng hoàn, ledger, replay và giải phóng tham chiếu cuối. Tính cả chi phí đọc lại snapshot.
- [x] **P1.2 · Data và vận hành — Export member.** Đo backlog theo ngày, hold, quarantine, tuần đã retire và lý do chưa dọn. Ưu tiên khắc phục backlog hợp lệ trước khi đổi cấu trúc. Thử metadata + checksum trên bản sao sau khi archive verified. Cập nhật thử [reader](../tools/logging_archive_query.py) và compaction để đối chiếu tập khóa, payload và checksum. Giả lập S3 mất kết nối, thiếu object, sai hash và batch trùng. Phải chặn dọn khi thiếu bằng chứng. Đo thêm số GET, byte tải và p95 tra cứu sau khi bỏ nguồn nóng.
- [x] **P1.3 · Backend — Snapshot profile dùng chung.** So với P0.2 đã nén. Trên 20 receipt use_consumable, tách sweep chỉ giảm thêm khoảng 17 KB trước index. Thử nhóm trường ít đổi, giữ số dư lịch sử riêng và kiểm thử cạnh tranh tạo/xóa tham chiếu như migration 343. Bỏ phương án nếu catalog, khóa và index triệt tiêu lợi ích. Thay đổi response retry cần contract riêng.
- [x] **P2.1 · DBA và Backend — Snapshot trận và index.** Kiểm tra pack hiện có trước khi tách leveling. Dựng lại trận trước và sau publish sau khi phục hồi từ kho lạnh. Rà index theo truy vấn thực tế, kế hoạch thực thi và thời điểm reset thống kê. Đo p95 truy vấn CS, replay và export. Giữ ràng buộc unique chống trùng, độ bền giao dịch và khả năng khôi phục WAL.
- [x] **P2.2 · Vận hành và QA — Nghiệm thu dung lượng.** Thử dữ liệu trải qua ít nhất 21 ngày trên DB cô lập, theo dõi qua biên tuần và một lượt dọn đủ điều kiện. Kiểm receipt 7 ngày, phiên terminal 14 ngày, ledger theo tuần đủ tuổi, operation sau retire và export member theo guard. Đo tuổi bản ghi lâu nhất, backlog, tốc độ dọn, đỉnh disk trước dọn và mức ổn định sau dọn. Không mặc định mọi bảng biến mất sau 14 ngày.
  - Lập kịch bản 500 và 1.000 CCU đỉnh. Dùng CCU trung bình × 24 / giờ online trung bình mỗi DAU để suy DAU. Ghi rõ giả định và kiểm tra số trận có phù hợp thời gian online. Đo tải đồng thời riêng với mô phỏng lưu trữ.
  - SSD cần tính DB nền, log nóng gồm index/TOAST, pg_wal tại chỗ, spool, bảo trì và dự phòng. S3 tính Parquet, manifest, bản chồng khi compaction, version cũ, backup và WAL nén theo thời hạn giữ riêng. Tránh cộng lại WAL thô đã phát sinh vào disk lưu giữ. Báo cáo tháng 1, 12, 24 và kịch bản worker dừng 24 giờ. Kết luận riêng cho SSD 120 GB và S3 200 GB, nêu phần dư hoặc thiếu và độ nhạy theo tỷ lệ quét.

### P3.6 · Backup, WAL và S3 — 21/12/2026

**[P3.7 liên tục với S3 và pgBackRest](reports/C277_P37_LIVE_20261221.md)** — Đã hoàn thành tích hợp local ngày 21/12. 432/432 trận accepted, 12 Parquet và manifest xác minh đạt, PITR đạt. P95 mở trận 688/529 ms ở 500/1.000 WS vượt 500 ms. Còn mở tối ưu PrepareStart và nghiệm thu tải dài hạn.

**[P3.7 mở rộng](reports/C277_P37_PROFILE_20261221.md)** — 252/252 trận accepted, 6/12 lượt sau làm nóng vượt p95 500 ms. Tiếp theo đo sâu PrepareStart, đảo thứ tự tải và chạy dài với worker thật.

**Cập nhật [P3.7](reports/C277_P37_20261221.md) ngày 21/12/2026.** Đã chạy 3 lượt mỗi mức 500/1.000 WS với 12/24 người chơi Legend riêng. 108 vòng đạt kiểm tra replay, 5/6 lượt vượt p95 mở trận 500 ms. Còn mở đo dài hạn với worker và CPU toàn máy.

[P3.6](reports/C277_P36_20261221.md) đã thử PITR hai cấu hình, bổ sung theo dõi WAL và dự toán có versioning. Chưa đạt 200 GB S3. Giữ block backup tắt, chưa áp dụng lifecycle. Xem infra/22_C277_BACKUP_WAL_S3.md.

### P3.5 · Index ledger — 21/12/2026

[P3.5](reports/C277_P35_20261221.md) giảm 10,04% tổng byte index ledger trên mẫu. Đã kiểm tra rollback trên DB tạm. P3.4 đã chạy theo lịch dev Windows. Chưa bật production.

### P3.4 · Nén nền theo tải CPU — 21/12/2026

[P3.4](reports/C277_P34_20261221.md) đã có timer nén archive, role riêng và [test](../tests/test_c277_p34.py). Giữ tắt trên production đến khi đo CPU tổng, p95 và phục hồi trên staging. Xem infra/21_C277_WORKERS.md.

### P3.3 · Dùng lại pack và roadmap — 21/12/2026

[Phiếu đo](reports/C277_P33_20261221.md) · [trước](reports/C277_P33_BEFORE.json) · [sau](reports/C277_P33_AFTER.json) · [RPC](reports/C277_P33_RPC.json) · [test](../tests/test_c277_p33.py) · [hồi quy](reports/C277_P33_REGRESSION.json). CPU SQL khi đăng ký lại pack giảm 59,4%, roadmap giảm 58,3%. CPU tổng trung vị giảm 9,9% trong mẫu một người chơi có biến động đầu kỳ. p95 mở trận 618,75 ms vẫn vượt 500 ms nên giữ tắt. Không thay đổi retention hay dự toán.

### P3.2 · Ghi hash cùng operation — 21/12/2026

[Phiếu đo](reports/C277_P32_20261221.md) · [đối chứng đảo thứ tự](reports/C277_P32_PAIRED.json) · [test](../tests/test_c277_p32.py) · [retry hai node](reports/C277_P32_RPC.json). Mỗi giao dịch thay đổi tài sản qua commit_profile_operation_with_rule bớt một UPDATE. WAL ghi giảm 4,51%. CPU ghi và replay tăng 20,62% ở cụm B trong lượt xác nhận. Giữ nhánh mới tắt, đã thử hoàn tác và lỗi ghi receipt.

### P3.1 · Vòng đời attribution — 21/12/2026

[Triển khai và rollback](reports/C277_P31_20261221.md) · [test](../tests/test_c277_p31.py) · [benchmark](reports/C277_P31.json) · [24 tháng](reports/C277_P31_CAPACITY.json). Đã thử worker trên PostgreSQL tạm, đọc lại Parquet, kiểm khóa chống trùng, hold và FK. Lô 64 giảm CPU tác vụ bảo trì, tăng WAL khi thực sự xóa được dữ liệu. Mặc định tắt, chưa triển khai môi trường thật.

### Xác nhận cuối trên clone — 21/12/2026

[Phiếu thử](reports/C277_P25_20261221.md) · [phục hồi ba bảng](reports/C277_KEYED_RESTORE.json) · [phục hồi và replay hai bảng](reports/C277_KEYED_REPLAY.json) · [dự toán](reports/C277_KEYED_CAPACITY.json) · [test](../tests/test_c277_p25.py). Giữ nguyên receipt và operation. Nén theo lô phiên đã kết toán và attribution giảm **21,19%** byte dòng toàn cửa sổ hỗn hợp (60 trận và 360 lượt quét). 120/120 replay khớp với trước phục hồi. Dưới giả định thử nghiệm, SSD vẫn thiếu 7,8/115,7 GB ở 500/1.000 CCU. Chưa triển khai production.

### Đọc trực tiếp phần tử trong lô — 21/12/2026

[Phiếu thử](reports/C277_P25_20261221.md) · [sáu cặp](reports/C277_KEYED_16.json) · [RPC hai node](reports/C277_KEYED_RPC.json) · [test](../tests/test_c277_p25.py). Loại operation vì CPU, bỏ qua nhóm tăng kích thước. Mức giảm trên bản sao ngày hỗn hợp còn 20,11–22,68%. Đã rollback và đối soát receipt. Chưa mở rollout.

### Đo theo lô sau thử nghiệm kế hoạch sự kiện — 21/12/2026

[Phiếu thử](reports/C277_P24_20261221.md) · [số đo](reports/C277_BLOCK.json) · [tra cứu](reports/C277_BLOCK_READ_4.json) · [test](../tests/test_c277_p24.py). Lô 4 giảm 28,19–32,49% byte dòng ngày hỗn hợp trên bảng sao, đạt mục tiêu kích thước. Chưa đạt điều kiện triển khai vì CPU đọc tăng. Giữ nguyên writer và dự toán.

### Thử nghiệm bổ sung sau P2.2 — 21/12/2026

[Phiếu thử nén và dùng chung kế hoạch sự kiện](reports/C277_P23_20261221.md) · [test](../tests/test_c277_p23.py) · [số đo](reports/C277_EVENT_PLAN.json). Kiểm tra 20 trận và 120 lượt quét, thử cạnh tranh và rollback 14.600 bản ghi. Tổng byte dòng ngày giảm 3,89%, chưa đạt 20%. Dừng ở clone.

### Nhật ký P2.2 — 21/12/2026

[Phiếu 10.10](reports/C277_P22_20261221.md) · [test](../tests/test_c277_p22.py) · [worker](../tests/test_logging_export_worker.py) · [84 ngày](reports/C277_P22_AGE.json) · [500–1.000 CCU](reports/C277_P22_CCU.json) · [24 tháng](reports/C277_P22_CAPACITY.json). Tải hỗn hợp vượt cả hai ngân sách. Chưa có thay đổi đạt mức giảm 20–35% trên toàn workload qua đủ tiêu chí. Giữ nguyên production. Dấu tích xác nhận đã chạy thử, không cấp phép rollout.

### Nhật ký P2.1 — 21/12/2026

[Đối chiếu khôi phục và index](reports/C277_P21_20261221.md) · [Kiểm thử](../tests/test_c277_p21.py). Giữ nguyên index và snapshot. Dữ liệu lạnh cần cả hai catalog.

### Nhật ký kiểm chứng P0.1 — 21/12/2026

- Hoàn tất [tải farm](reports/C277_P01_DAY_FARM.json) 249 và 420 thể lực, 3 lượt mỗi cụm, tổng 1.338 trận. [Test đối soát](../tests/test_c277_p01_daily.py) và [tổng hợp](reports/C277_P01_DAY_SUMMARY.json) kiểm tra số phiên, operation, ledger, byte dòng và phân vị. 140 trận tăng trung vị 1.823.436/1.827.063 B dòng log_economy trên A/B. Chốt số đối chứng để thử nghiệm cô lập. Chưa được mở writer trên develop hoặc production vì SLO start còn vượt ở một số mẫu.

- Lặp lại [đo từng RPC sau khi chờ thống kê](reports/C277_P01_TRACE_SUMMARY_FLUSH.json), [test](../tests/test_c277_p01_trace.py). 101/116 cặp khớp, còn 15 cặp lệch giữa pg_stat_wal và pg_walinspect. Dùng tổng record_length trong cửa sổ LSN cho so sánh từng RPC. Không dùng thống kê trễ để kết luận tiết kiệm.

- Đã chạy [I/O và lock wait trên tải hỗn hợp](reports/C277_P01_DAY_MIXED_IO.json), [test theo ngày](../tests/test_c277_p01_daily.py). Không ghi nhận đợi khóa trên 100 ms. [Đo riêng CPU, WAL và thời gian từng RPC](reports/C277_P01_TRACE_SUMMARY.json), [test cửa sổ tải và nền](../tests/test_c277_p01_trace.py). Thống kê WAL khớp bản ghi thực ở 93/116 cặp cửa sổ. Không dùng pg_stat_wal riêng lẻ khi sai lệch.

[Phiếu 10.10, lệnh tái lập và quyết định triển khai](reports/C277_P01_20261221.md). [Build sạch](reports/C277_P01_BUILD.json) bằng npm run build trong bản sao thư mục Nakama, SHA-256 khớp runtime dùng đo. [29 test Node liên quan](reports/C277_P01_STATIC.json) đạt. [Kiểm thử retention](../tests/test_logging_receipt_retention.py) đạt prune 7 ngày, giữ dữ liệu, replay hết hạn và khác nội dung. Bộ static đầy đủ vẫn lỗi C306.

- Hoàn tất phép đo SQL riêng cho receipt trước tối ưu. [Script kiểm tra](../tools/c277_p01_sql.py) và [kết quả A/B](reports/C277_P01_SQL.json). Hai cụm PostgreSQL 16.15 dùng schema dev rỗng, cùng payload giả lập 500 item. Mỗi cụm chạy 3 lượt × (100 ghi + 100 replay), checkpoint đầu lượt. Cả 600 replay khớp JSON. Mỗi cụm có 300 receipt, 0 packed, tổng byte dòng 1.228.800 B. WAL trừ nền trung vị 624.630 B/lượt ở cả hai cụm. Trung vị p95 ghi A/B là 5,40/4,62 ms, replay 2,58/1,89 ms. Đây là INSERT và đọc lại SQL trực tiếp, chưa đo RPC, grant hoặc ledger. Các lượt tích lũy dòng. Không dùng kết quả này để nghiệm thu toàn P0.1.
- Ngưỡng trước thử nghiệm theo [SLO dev](C277_DEV_ACCEPTANCE.md) cho cả ghi và replay tài sản p95/p99 ≤ 250/500 ms, Campaign ≤ 500/1.000 ms. Hồi quy không vượt max(1,2 × baseline, baseline + 25 ms). Tạm đặt trần CPU ròng mỗi giao dịch tăng 20% trên cùng tải cho thử nghiệm nội bộ vì bảng SLO chưa quy định CPU. Dừng mở rộng nếu vượt ngưỡng hoặc sai đối soát.

- Hoàn tất baseline SQL cho giao dịch inventory. [Kịch bản](../tools/c277_p01_inventory.py), [báo cáo](reports/C277_P01_INVENTORY.json), [kiểm tra báo cáo](../tests/test_c277_p01_inventory.py) PASS. A/B cùng schema rỗng, 1 kết nối, mỗi nhóm 3 user mới × 50 lần dùng vật phẩm liên tiếp rồi đọc lại 50 kết quả. Tổng 1.200 ghi, 1.200 replay đúng JSON, 24 xung đột bị từ chối, 2.400 dòng ledger đúng delta, mỗi user còn 1 bag và 150 gold. Trung vị p95 ghi/replay (ms) như bảng dưới. Level chỉ là trường profile giả lập, thay đổi đồng thời với số item. Số đo bao gồm kết nối local qua Docker, chưa qua Nakama. Dung lượng bảng sau chạy gồm cả seed và opening. CPU có chi phí lấy mẫu cgroup. Hai cụm đều chạy writer cũ.

| Level / số item | A ghi / replay | B ghi / replay | Byte dòng receipt / 50 giao dịch |
| --- | --- | --- | --- |
| 1 / 5 | 6,53 / 1,37 | 6,73 / 2,40 | 30.000 |
| 50 / 50 | 7,63 / 1,44 | 7,54 / 2,04 | 37.184 |
| 99 / 100 | 10,47 / 1,65 | 10,42 / 1,58 | 53.600 |
| 99 / 500 | 39,95 / 2,60 | 38,41 / 3,31 | 187.200 |

- Đo lại inventory với WAL LZ4, archive gzip -6 và autovacuum tắt để đo riêng bảo trì. [Kịch bản](../tools/c277_p01_inventory.py), [số đo vật lý](reports/C277_P01_PHYSICAL.json), [test báo cáo](../tests/test_c277_p01_inventory.py) PASS. Mỗi cụm 12 segment đã kiểm tra giải nén đủ 16 MiB, tổng gzip A/B 1.687.662/1.687.713 B. Ép chuyển segment sau seed và cuối mỗi lượt nên có padding và chi phí chuyển file. Không ngoại suy trực tiếp sang S3. Trên cả hai cụm, heap và TOAST khảo sát tăng phần trống từ 336.264 lên 903.204 B sau VACUUM ANALYZE. Tổng dung lượng bảng và index khảo sát tăng từ 6.545.408 lên 6.635.520 B. Phần trống có thể tái sử dụng trong quan hệ, chưa trả về SSD.

- Campaign qua HTTP local, 1 CCU, Nakama 3.24.2 với catalog dev v90 và tài khoản giả lập trên từng cụm. [Script](../tools/c277_p01_rpc.py), [lượt đầu](reports/C277_P01_RPC.json), [đo CPU và WAL](reports/C277_P01_RPC_METRICS.json), [test](../tests/test_c277_p01_rpc.py). Mỗi cụm 3 lần start_stage → retry cùng request_id → abandon_run. Retry giữ run_id, mỗi cụm đúng 3 phiên expired. Lượt đo CPU có trung vị start A/B 800,7/857,8 ms, replay 394,1/418,0 ms. Cả 6 start vượt 500 ms. Mẫu nhỏ chưa đủ nghiệm thu p95. Số WAL từ pg_stat_wal có độ trễ qua ranh giới RPC trên pool tái sử dụng, ví dụ replay A trung vị 16.530 B trong khi LSN chỉ tăng 560 B. Loại số WAL theo RPC của lượt này khỏi dự toán.

- [Đối chiếu WAL từng RPC](reports/C277_P01_RPC_WAL.json) bằng [script Nakama](../tools/c277_p01_rpc.py) và [test](../tests/test_c277_p01_rpc.py). Với conn_max_lifetime_ms=1000, so pg_stat_wal với tổng record_length của pg_walinspect giữa hai LSN cho từng cửa sổ tải và nền. 18/18 RPC khớp. Trung vị WAL ròng A/B theo byte là 16.514/16.523 khi start, 505/505 khi replay, 6.130/6.122 khi bỏ trận. Start đầu sau checkpoint đạt 81.033/81.029 B. Dùng lượt này cho WAL, giữ lượt pool mặc định cho latency. Không thay cấu hình dev.

- [Kịch bản ngày Legend](../tools/c277_p01_daily.py) qua Nakama local và [test đối soát](../tests/test_c277_p01_daily.py) PASS cho [chỉ quét](reports/C277_P01_DAY_SWEEP.json) và [20 trận + 120 quét](reports/C277_P01_DAY_MIXED.json). Hai cụm × 3 lượt, Lv99, tiêu 3 thể lực/lượt. Tồn kho tối đa 200, chia thành đợt ≤ 180, cấp bù ngoài cửa sổ đo. Loại [lần thử vượt trần](reports/C277_P01_SWEEP.json). Quét trả gem để hoàn tất ngay. Có retry start và finish quét, đối soát vé sau phần đánh trận, thể lực và số giao dịch. 120 trận thắng có retry kết toán trùng JSON và không thêm operation/ledger. Bỏ kiểm tra thời lượng tối thiểu riêng trên clone. Thiết lập gói vật phẩm, cấp lại vé và checkpoint trước mỗi đợt nên không mô phỏng lịch nạp tự nhiên.
- [Tổng hợp](reports/C277_P01_DAY_SUMMARY.json) bằng [script](../tools/c277_p01_summary.py). Trung vị tăng byte dòng log_economy A/B mỗi ngày quét 249 thể lực 9.397/9.968 B, quét 420 thể lực 14.084/14.301 B, hỗn hợp 420 thể lực 275.029/273.164 B. storage tách riêng, catalog dùng chung chỉ tính lúc phát sinh. Cùng tài khoản tích lũy qua từng đợt, loot ngẫu nhiên, các cụm dùng chung máy nên không dùng latency làm SLO tải độc lập. Lượt hỗn hợp chưa ghi CPU/WAL. Lượt quét ghi số thô gồm nền, ưu tiên wal_records khi thống kê cập nhật trễ.

- [Tải tài sản](../tools/c277_p01_assets.py), [số đo](reports/C277_P01_ASSETS.json), [test](../tests/test_c277_p01_assets.py) PASS. Mỗi cụm 3 lượt, mỗi lượt nhận 1 thư đơn + 5 thư qua claim_all theo cursor, 20 use_consumable và 5 upgrade_element. Tổng 186 operation và 186 receipt. Retry từng thao tác, kiểm tra số dòng ledger, operation và hash trạng thái profile, túi, thư không đổi. JSON retry dùng vật phẩm và nâng cấp trùng kết quả ban đầu. Trung vị byte dòng receipt A/B mỗi use_consumable 1.920/1.936 B, mỗi upgrade_element 3.048/3.064 B. Mẫu này nhỏ hơn inventory 500 item. Thời gian nhận lô gồm mọi trang, kể cả trang có thư đã nhận.

[Static suite](../tests/run_static_tests.ps1) dừng ở [C306](../tests/test_late_arc_resilience.cjs) với lỗi `Arc8 growth reproducible ma_linh_ha`. Chưa đạt Gate 4. P0.1 còn mở cho tải ngày, các RPC khác và các mục còn lại của phiếu 10.10. Chưa bật writer mới.

### Nhật ký kiểm chứng P0.2 — 21/12/2026

- Hoàn tất thử nghiệm bốn nguồn tiếp theo. [Kịch bản](../tools/c277_p02_sources.py), [số đo và export/prune](reports/C277_P02_SOURCES_WAL.json), [ngưỡng nén](reports/C277_P02_BOUNDARIES.json), [test](../tests/test_c277_p02_sources.py). 12 dòng mục tiêu giảm 33,15%, nhưng tổng trang khảo sát chỉ chênh 8 KiB và p95 replay vượt ngưỡng ở cả A/B. Giữ toàn bộ nguồn thử nghiệm tắt. Đây là quyết định dừng triển khai writer, không tính phần giảm vào dự toán.

- Đã kiểm tra trigger pack_receipt_insert thực thi BEFORE INSERT, trạng thái O, danh sách đúng migration 357. Thử [migration 366](../migrations/366_receipt_compression_source.sql) trên clone. [Phiếu 10.10](reports/C277_P02_20261221.md), [đo A/B](reports/C277_P02_CONSUMABLE.json), [retry hai node](reports/C277_P02_RACE.json), [export và prune](reports/C277_P02_RETENTION.json), [test](../tests/test_c277_p02_consumable.py). Giảm 20,07% byte dòng receipt use_consumable nhưng CPU replay túi 500 item tăng khoảng 65%, WAL gzip tăng khoảng 45%. Dừng writer thử, kiểm tra đọc được sau rollback. Không triển khai lên dev. Bốn nguồn còn lại chưa nghiệm thu.

### Nhật ký kiểm chứng P1.1 — 21/12/2026

- [Phiếu đo](reports/C277_P11_20261221.md), [190 cặp × 3 lượt](reports/C277_P11_POUCH.json), [Godot hai node](reports/C277_P11_SDK.json) và [test](../tests/test_c277_p11.py). Giảm 29,72% byte dòng nhưng tăng 3,32% tổng cấp phát và 29,13% CPU replay. Dừng phương án, giữ writer cũ. Kiểm tra mất phản hồi, bỏ trận, retry, đối soát, export và thu hồi base đạt trên clone.

### Nhật ký kiểm chứng P1.2 — 21/12/2026

- [Backlog](reports/C277_P12_BACKLOG.json) có 13.715 member, không có dòng đủ điều kiện dọn theo tuần retire. [Thử metadata](reports/C277_P12_MEMBER.json), [test](../tests/test_c277_p12.py) và [phiếu 10.10](reports/C277_P12_20261221.md). Giảm 39,29% cấp phát trên bảng sao chép, tăng từ 1 lên 2 GET và vượt ngưỡng hồi quy p95 tra cứu. Bảy ca lỗi đều chặn dọn. Giữ payload trên dev.

### Nhật ký kiểm chứng P1.3 — 21/12/2026

- [Phiếu đo](reports/C277_P13_20261221.md), [SQL và cạnh tranh tham chiếu](reports/C277_P13_PROFILE.json), [RPC hai node](reports/C277_P13_RPC.json), [test](../tests/test_c277_p13.py). 60 receipt gồm snapshot dùng chung giảm từ 169.283 B đã nén xuống 101.290 B khi tách sweep hoặc 72.762 B khi tách thêm trường. CPU ghi và p95 không đạt nên giữ thử nghiệm tắt. Đã kiểm số dư lịch sử, replay, export, prune và thu hồi cuối.

### Điều kiện bàn giao và rollback

Mỗi bước lưu báo cáo ẩn danh tại `docs/reports/C277_<buoc>_<YYYYMMDD>.md` theo phiếu 10.10, gồm lệnh tái lập, số liệu trước/sau, giới hạn mẫu và quyết định triển khai hoặc dừng. Chỉ mở writer từng nhóm sau khi xác nhận 0 sai lệch JSON/hash/số dư, 0 cấp hoặc hoàn trùng, 0 mất tham chiếu, export/restore đạt và p95, CPU trong ngưỡng đã chốt. Nếu thất bại, dừng writer mới, giữ decoder cho dữ liệu đã ghi, ngừng dọn nguồn liên quan và đối soát lại. Chưa bật thay đổi production dựa trên số đo thử nén.

## Kế hoạch sau migration 342 và receipt Campaign v2 — 14/12/2026

**Trạng thái triển khai.** Mẫu Lv50 lúc 10:12–10:35 giờ Việt Nam có 4 trận Legend, 3 thư và 95.867 B dữ liệu dòng. Đợt 1 đã áp dụng migration 343 trên develop. Đợt 2–3 đang chờ triển khai và nghiệm thu riêng.

Migration 343 giữ `profile.resources` theo từng receipt và dùng chung phần còn lại của `profile` cùng `heroes`. Ba receipt thư Lv50 được ghi lại trong giao dịch rollback, phục hồi JSON khớp 3/3 và chỉ tạo một snapshot chung. Test retention với hai số dư khác nhau xác nhận replay và dọn tham chiếu sau mỗi lần prune. Test regulatory export PASS. Các phép đo 6.527 B/3 thư là mô phỏng zlib trước migration, còn kích thước hàng thực của ba receipt sau migration là 7.856 B và một snapshot chung khoảng 3.512 B. Cần đo đủ bảng, TOAST và index trên cohort lớn trước khi công bố mức giảm disk.

Đối chiếu develop sau migration 343 có 3.403 receipt khớp hash và không có snapshot sai số tham chiếu. Bộ C277 cô lập cùng 67 kiểm tra Godot SDK PASS. Đợt 2 được kiểm tra thêm trên 190 cặp reserve/close thật trong 7 ngày. Nén zlib độc lập hai receipt chiếm 519.386 B. Một bản inventory gốc, phần receipt còn lại và thay đổi theo vị trí chiếm 316.176 B trước chi phí khóa, tham chiếu, TOAST và index. Khoảng tiết kiệm 203.210 B có ý nghĩa để tiếp tục thử schema, nhưng chưa phải số nghiệm thu disk.

| Đợt | Thay đổi dự kiến | Bằng chứng bắt buộc trước khi bật writer trên develop |
|---|---|---|
| 1. Nhận thư | Tạo định dạng receipt mới. Dùng chung `heroes` và phần `profile` sau khi tách `resources`. Lưu số dư lịch sử và dấu hiệu trường có mặt trong từng receipt. Decoder đọc cả định dạng 342 và mới. | Ba thư liên tiếp làm đổi số dư. Retry từng thư sau một giao dịch mới và sau khi prune thư đầu. So toàn bộ JSON, hash, ledger và bản xuất. Thử cả trường thiếu, null và object rỗng. Thử hai giao dịch đồng thời cùng tạo hoặc giải phóng snapshot. |
| 2. Túi chiến đấu | Ghép reserve và close bằng account, scope, mode, run ID và khóa yêu cầu hiện hành. Lưu inventory gốc bất biến, chiều dài cuối và các vị trí thay đổi theo thứ tự. Khi thiếu base hoặc biểu diễn này lớn hơn, lưu độc lập bằng codec hiện hành. | Khôi phục đúng cả mảng khi thêm, xóa, đổi thứ tự, có item trùng ID hoặc khác instance. Godot retry mở/đóng túi qua hai node, đóng sau bỏ trận, kiểm số lượng hoàn và ledger. Prune reserve trước close, kiểm replay và export, sau đó prune close và kiểm thu hồi base. |
| 3. Snapshot trận | Thử tách riêng `hero_inputs.leveling` vào catalog theo hash nội dung. Lần đầu ưu tiên kiểm tra pack hiện có đã chứa dữ liệu tương đương hay chưa. | Tạo trận A, đổi cấu hình cân bằng, tạo trận B. Dựng lại A/B theo phiên bản tương ứng. Xuất archive, đọc lại và dựng trận trên DB cô lập sau khi bỏ dữ liệu nóng. Chỉ triển khai khi lợi ích disk đủ bù chi phí catalog và vận hành. |

**Cách đo.** Mỗi đợt ghi lại cùng tập đầu vào vào hai schema thử tương đương, một bên dùng writer hiện hành, một bên dùng writer mới. Dùng cả mẫu Lv50 lẫn cohort bảy ngày gồm nhận thư đơn/lô, farm liên tục và bỏ trận. Đếm mỗi snapshot dùng chung đúng một lần. Báo cáo byte mỗi giao dịch, mỗi trận, dung lượng tổng bảng gồm TOAST/index, byte kho lạnh đã xuất, WAL và p95 ghi/replay. Tổng disk phải tính cả catalog, khóa ngoại và index mới. Với mẫu nhỏ, ghi rõ phần cấp phát theo trang. Các ước lượng 6.527 B/3 thư, tối đa khoảng 7,3 KB/4 lần đóng túi và khoảng 2,6 KB/4 trận cho leveling dùng để chọn thử nghiệm.

**Triển khai và quyết định.** Backend/DB thêm schema và reader trước, kiểm thử bằng writer thử trong môi trường cô lập, rồi mới bật ghi mới theo từng đợt trên develop. QA chạy bộ C277, Godot SDK, retention và export. Yêu cầu 0 sai lệch JSON/hash, 0 lần cấp hoặc hoàn trùng, không mất bản được tham chiếu, và disk thực giảm trên cohort đại diện. So p95 với SLO hiện hành. Nếu chưa đủ lợi ích hoặc có hồi quy, dừng writer mới, giữ decoder và cơ chế thu hồi cho dữ liệu đã phát sinh. Dùng phiên chơi thực tế để xác nhận trước khi quyết định đợt tiếp theo. Các ca kiểm thử có thể mở rộng từ [mail replay](../tests/342_develop_mail_replay.sql), [receipt retention](../tests/test_logging_receipt_retention.py), [snapshot catalog](../tests/test_logging_snapshot_pack_catalog.py) và [cold archive](../tests/test_logging_cold_archive_retention.py).

## Triển khai develop local 2026-12-10

- Migration `277_campaign_stream_sampling.sql` đã áp lên `ttl-data-dev-postgres-1` sau backup tại `server/backups/c277_before_sampling_20261210.dump`. Hàm `campaign_shadow_stream_envelope` chỉ phát trận accepted theo mẫu quyết định bởi `match_id` và `wave_sample_percent` (mặc định 1%, tối đa 5%); flagged vẫn phát. Quan sát Campaign gốc vẫn được ghi trong PostgreSQL. Kiểm tra dev sau migration: 93 observation, 1 đủ điều kiện phát theo điều kiện mới; đây không phải phép đo tiết kiệm byte production.
- `logging_local_ops.py` được đổi sang dọn phiên ở **mỗi lượt ops**, tối đa 32 lô × 2.000 phiên, dừng theo ngân sách 20 giây; giữ nguyên guard archive/hold của SQL. Do tác vụ LocalOps cũ hiện thiếu venv và `tmp/c277-local-ops/config.private.json`, đã tạo tác vụ độc lập `TTL-C277-MatchPrune` gọi `logging_match_prune_task.py --once` mỗi 5 phút trên develop local. Tác vụ này hiện **Enabled**. Trước mỗi lượt, script đọc lại và kiểm SHA-256 các object gắn với phiên terminal **đủ tuổi để dọn**; object lịch sử không còn phiên nguồn PG được cách ly khỏi tập ứng viên dọn. SQL vẫn có guard catalog/hold.
- Kiểm tra liveness cho 29 object cold trong DB ban đầu thất bại cả 29. Sau khi khôi phục mount `/data` và tái tạo từ PostgreSQL bằng `logging_rebuild_cold_archive.py` theo quy trình kiểm tra số dòng → upload → read-back SHA-256 → cập nhật catalog, kiểm tra lại: **25 PASS, 4 FAILED**. Hai lô phiên 04/12 và 06/12 có thêm phiên muộn trên PG đã được tái export đầy đủ. Bốn object còn thiếu thuộc `match_session` và `campaign_wave_observation` ngày 24/11 và 25/11; catalog ghi lần lượt 2 và 1 dòng mỗi ngày cho mỗi dataset, trong khi hai bảng PG hiện có 0 dòng ở hai ngày đó. **Không phải toàn bộ dữ liệu trận trong DB đã mất:** `resource_operation` vẫn có 2 cặp `match_start`/`match_settle` ngày 24/11 và 1 cặp ngày 25/11; ledger vẫn có 2/8 và 1/4 dòng liên quan. Các operation này chứng minh một phần giao dịch nhưng không thay thế snapshot, report, verdict và wave observation của các phiên cũ. Không được giả mạo archive rỗng hay dọn phiên liên quan. Cần tìm bản sao cũ/backup độc lập nếu muốn khôi phục nguyên vẹn bốn object trước khi bật lại task.
- **Luồng mới đã bật:** `TTL-C277-ColdArchive` chạy `logging_cold_archive_task.py --once` mỗi 5 phút và đọc lại S3 trước khi ghi catalog; lượt dev đầu export 3 lô mới. `TTL-C277-MatchPrune` chạy mỗi 5 phút, kiểm lại SHA-256 các object của phiên đủ tuổi rồi mới gọi hàm dọn; cả hai Task Scheduler trả exit code 0. Bài test cô lập `test_logging_cold_archive_retention.py` tạo log, archive và dọn PG PASS. Hiện chưa có phiên dev đủ 14 ngày để chứng minh số lượng dọn thực tế; cần theo dõi backlog khi có phiên đủ tuổi. Bốn object cũ chưa khôi phục vẫn là lỗ hổng lịch sử, không được xem mock là bằng chứng thật.

### Diễn tập khôi phục bằng dữ liệu giả 2026-12-10

Theo yêu cầu owner, đã chạy `tools/logging_mock_recovery_drill.py` với bốn object Parquet **synthetic** cho hai ngày 24–25/11 (`match_session` và `campaign_wave_observation`). Object nằm trong bucket riêng `c277-recovery-drill`, prefix `MOCK-C277-20261210`; manifest gắn `synthetic=true`, `not_player_evidence=true`, `not_regulatory_export=true`. Bài kiểm thử upload → đọc lại SHA-256 → giải mã Parquet → khôi phục hai trận giả vào PostgreSQL cô lập PASS. [Báo cáo](reports/C277_MOCK_RECOVERY_DRILL_20261210.json) ghi rõ 0 object thật được khôi phục và catalog thật không đổi. Bốn object lịch sử thật vẫn thiếu; **không được gán mock làm bản khôi phục thật hoặc bật dọn PG dựa vào mock**.

### Cập nhật triển khai hoàn thiện (reader v1/v2, baseline Day-0 & dự thảo chính sách) 2026-12-10

- **Reader v1/v2 & đối soát xuất hồ sơ NĐ 147:** [logging_regulatory_export_worker.py](../tools/logging_regulatory_export_worker.py) đã đọc đồng thời `match_session` hot PG và cold Parquet S3 ở cả **schema v1** và **schema v2** (`request_id`, `request_hash`, `report_hash`, `decision_hash`, `result_json`, chuẩn hóa timestamp UTC). [test_logging_regulatory_export.py](../tests/test_logging_regulatory_export.py) và [test_logging_cold_archive_retention.py](../tests/test_logging_cold_archive_retention.py) đều PASS, xác nhận CSV xuất trước và sau khi dọn PG khớp toàn bộ cột quyết định cũng như tương thích ngược v1.
- **Kiểm tra liveness & baseline Day-0:** [logging_verify_cold_archive.py](../tools/logging_verify_cold_archive.py) hỗ trợ `--only-prunable` và xuất `failed_keys`. Kiểm tra thực tế trên `ttl-data-dev-postgres-1` + `c277-local-archive`: full verify **28/32 PASS, 4 FAILED** (đúng 4 object lịch sử 24–25/11), tập ứng viên dọn (`--only-prunable --retention-days 14`) **1/1 PASS**. Đã tạo [logging_minimization_snapshot.py](../tools/logging_minimization_snapshot.py) và chụp [baseline Day-0](reports/C277_MINIMIZATION_BASELINE_20261210.json) (`postgres_db_bytes=295,181,335`, `match_session`: 142 dòng / `1,073,152 B`, `resource_ledger`: 4,543 dòng / `3,637,248 B`, `total_terminal=141`, `eligible_14d_count=0`, `stream_eligible_count=1/94`, S3 `56` object / `686,020 B`).
- **Dự thảo chính sách retention production:** Đã lập [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md) (`DRAFT — CHỜ PHÁP LÝ & OWNER PHÊ DUYỆT`) hợp nhất các mốc retention nóng/lạnh, mốc ngừng sử dụng, quy trình legal hold và điều kiện mở khóa `sql_source_cleanup_enabled`.
- **Trạng thái vẫn mở (`IN_PROGRESS`):** 4 object lịch sử 24–25/11 chưa có backup thật để khôi phục; chưa có phiên dev đủ 14 ngày (`eligible_14d_count=0`) nên chưa đo được `deleted_count > 0` trên dev; cửa sổ đo 7–14 ngày vừa khởi tạo tại Day-0; benchmark backlog CCU và nghiệm thu Production (`P1–P6`) vẫn mở.

## Căn cứ và ranh giới

- Khoản 1 Điều 48 Nghị định 147/2024/NĐ-CP yêu cầu quản lý chính xác thông tin tài khoản, thời gian dùng dịch vụ, sở hữu vật phẩm/đơn vị ảo/điểm thưởng; tra cứu thanh toán; bảo đảm an toàn và sao lưu. Điều này không quy định log từng hit, frame hay dùng event sourcing.
- Khoản 2 Điều 56 yêu cầu lưu thông tin người chơi trong thời gian sử dụng dịch vụ và 06 tháng sau khi ngừng sử dụng. Đây không phải thời hạn chung cho mọi event chiến đấu. Mốc 730 ngày của C277 là **chính sách dự án**, không được ghi là yêu cầu chung của Điều 48.
- Điều 54 yêu cầu ít nhất một hệ thống máy chủ tại Việt Nam để phục vụ thanh tra, cung cấp thông tin và giải quyết khiếu nại. Cần chứng minh đường truy xuất từ kho lạnh và vị trí hạ tầng thực tế.
- Nguồn công báo: https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-147-2024-nd-cp-43155/52693.htm và https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-147-2024-nd-cp-43155/52696.htm. NĐ 116/2026 sửa thủ tục; không dùng làm căn cứ áp đặt kiến trúc log mới.

## Ma trận quyết định

| Dataset | Vai trò | Chính sách tinh gọn | Điều kiện trước khi dọn |
| --- | --- | --- | --- |
| Identity/KYC/guardian, `compliance_playtime` | Tài khoản và thời gian chơi | Giữ nguồn chuẩn; không tạo heartbeat thứ hai. Tách PII mã hóa, quyền đọc và thời hạn theo B6. | Xác thực thật và truy vấn theo tài khoản/ngày đạt nghiệm thu. |
| `resource_balance`, `resource_operation`, `resource_ledger` | Trạng thái, chống replay, lịch sử tài sản | Giữ mutation đã commit; chuyển ledger cũ sang Parquet đã đối soát. Không xóa operation/tombstone khi vẫn có thể retry. | Số dư khớp, export/read-back/restore PASS, không hold. |
| Payment, delivery, refund, consent, admin audit | Thanh toán, quyền lợi, giải trình | Giữ record nghiệp vụ; giảm payload lặp hoặc snapshot đã hoàn tất sau khi chốt thời hạn riêng. | Tra cứu giao dịch và nguyên nhân thay đổi vẫn đủ; test refund/retry/hold. |
| `match_session` | Phiên, quyết định thưởng và khiếu nại | PG nóng cho phiên active; phiên terminal có thể archive rồi dọn PG. Đề xuất schema archive v2 tóm tắt trường bắt buộc, chi tiết khi flagged/tranh chấp. | `match_id`, owner, thời điểm, mode, verdict, rule, `report_hash`, `decision_hash`, kết quả và tham chiếu operation vẫn truy được; PG ↔ S3 đối soát. |
| `campaign_wave_observation` | Sanity/shadow | Giữ verdict/reason; wave chi tiết theo flagged và mẫu 1–5% hiện có. | Không giảm khả năng giải thích quyết định từ chối và tỷ lệ báo nhầm. |
| Campaign Redis Stream/Parquet | Phân tích thứ cấp | Chỉ phát accepted event khi được chọn mẫu; flagged/rejected luôn giữ chi tiết cần thiết. Tổng hợp đếm theo ngày/build từ nguồn bền vững nếu dashboard cần. | Báo cáo, truy vấn và phát hiện gian lận còn đạt yêu cầu; canary so sánh trước/sau. |
| Console/debug/client combat | Chẩn đoán | Thành công thông thường không log; rotation/quota; bật debug có hạn, lọc PII/token. | Lỗi vẫn có correlation ID và alert. |

## Khoảng thiếu hiện tại cần xử lý trước khi xóa

1. `logging_cold_archive_worker.py` xuất `match_session` có snapshot/report nhưng thiếu các cột PG `report_hash`, `decision_hash`, `result`, `request_id`, `request_hash`. Lập bộ hồ sơ truy vấn mẫu và schema v2; kiểm tra export sau khi chỉ còn S3. Không dọn PG chỉ vì file Parquet có checksum.
2. `logging_local_ops.py` đang `sql_source_cleanup_enabled: False`, chỉ preview retirement ledger; `match_session` dọn tối đa 500 bản ghi mỗi lượt bảo trì. Với nhịp mặc định 1 giờ, trần 12.000 phiên/ngày thấp hơn kịch bản 318.000 trận/ngày ở 1.000 tài khoản luôn chơi. Cần dọn theo backlog, giới hạn thời gian/tải, checkpoint và hold.
3. `C277_DEV_ACCEPTANCE.md` ghi ledger PG 60 ngày/phiên 90 ngày; checklist mới ghi 14 ngày sau S3 verified. Chốt một chính sách production theo dataset, hiệu lực và người duyệt; không áp mặc định chính sách dev.
4. B6 đã tách hồ sơ người chơi giữ 6 tháng khỏi gameplay purge sau 3 tháng, nhưng xác định mốc ngừng sử dụng, legal hold, expiry backup và nghiệm thu production còn mở.

## Triển khai và gate

| Đợt | Thay đổi | Gate định lượng |
| --- | --- | --- |
| 0 | Đo 7–14 ngày: dòng/ngày, `pg_total_relation_size` bảng/index/TOAST, WAL, backup, S3 theo dataset, tỷ lệ Campaign, latency RPC và tốc độ dọn. | Có baseline GB/ngày và truy vấn mẫu cho 100/200/500/1.000 CCU; không cộng WAL phát sinh như dung lượng giữ. |
| 1 | Giảm console/receipt lặp; dùng mẫu sẵn có để giới hạn event Stream accepted sau khi kiểm tra nơi tiêu thụ. | Không mất event bất thường; số event và byte giảm theo tỷ lệ mẫu thực; rollback bằng flag. |
| 2 | Thêm archive phiên v2 và reader v1/v2; đối soát ID, count, hash và các trường quyết định. | Export một tài khoản sau dọn PG khớp trước dọn; restore độc lập PASS. |
| 3 | Tăng công suất dọn terminal session và retire ledger có guard sau archive. | Backlog không tăng ở tải mục tiêu; 0 ledger mismatch/duplicate reward; hold chặn xóa. |
| 4 | Chốt retention từng dataset với pháp lý; diễn tập sự cố S3, backup/restore và yêu cầu cơ quan có thẩm quyền. | P1–P6 và mục G2 liên quan được duyệt với bằng chứng production. |

Ước tính tiết kiệm Stream: mẫu 500 event là ~1.020 byte/event đã nén gồm manifest. Nếu 9,57 triệu trận/tháng đều phát một event thì mức trên là 9,8 GB/tháng ở 1.000 tài khoản luôn chơi. Mức thực tế bằng số event accepted Campaign thực phát × byte/event × (1 − tỷ lệ mẫu), cộng event bất thường; chưa có số đo production nên không hứa dung lượng tổng S3.
