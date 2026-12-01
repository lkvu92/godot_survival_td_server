# C277 — Hồ sơ nghiệm thu dev local

Ngày: 2026-11-24. Trạng thái: IN_PROGRESS.

Owner vận hành và SLO/retention: người dùng. Môi trường: dev local sv1/sv2.
Giữ gate Hero 3/4/5 level 1; dùng kho local theo quyết định của owner.

Đã cutover cohort thực: import/guard 1 scope, loại trừ 1 scope legacy có pouch
mở 10.000 đơn vị, không forfeit. 8 cờ economy/event/session/pouch/shadow/durable/
enforce/admission đều true. Runtime `ttl_game_runtime`, DDL bootstrap false;
exporter/migration identity riêng, audit PASS. Ledger đối soát không lệch.
[Cutover](reports/C277_DEV_COHORT_CUTOVER_20261124.json),
[runtime](reports/C277_DEV_RUNTIME_STATUS_20261124.json).

Tower/sweep/Tribulation/cast và generic financial Storage batch đã nối journal
nguyên tử; native hai node kiểm concurrency/replay/fault. Snapshot 70 stage C239
v2 × 3 độ khó PASS, giữ nguyên lịch sinh quái. Client thật thắng đủ 20 wave,
443 quái, 11.015 EXP; accepted, 1 settlement, pouch đóng, ledger lệch 0. Hai lần
đọc receipt giống nhau; chưa thay kiểm HTTP replay hay relogin actor/checkpoint.
[Gameplay thật](reports/C277_LOCAL_GUI_GAMEPLAY_20261124.json).
[Native](reports/C277_NAKAMA_BRIDGE_TESTS.json),
[snapshot DB thật](reports/C277_LOCAL_SNAPSHOT_PROBE_20261124.json).

Kho SeaweedFS local persistent và task `TTL-C277-LocalOps` chạy mỗi phút.
Cleanup spool ACK/read-back bật, grace 7 ngày; không bật xóa nguồn SQL.
`TTL-C277-LocalPartitions` chuẩn bị 5 tuần lúc 03:10 mỗi ngày bằng migration
identity riêng. Hold, archive endpoint hỏng mô phỏng và recovery PASS; alert
là file local đã được agent quan sát, chưa xác nhận kênh trực ngoài phiên.
[Probe](reports/C277_LOCAL_OPS_PROBE_20261124.json),
[drill](reports/C277_LOCAL_OPS_DRILLS_20261124.json).

Compact archive thực và query bằng `ttl_log_query` PASS
`full_history_matches_balance`, đọc đủ phạm vi đã lập kế hoạch. Compactor lần
diễn tập dùng identity vận hành/migration; chưa cài principal và lịch compact
định kỳ. Query bị từ chối trước khi khai báo policy, sau đó có policy scope/range
và quyền riêng. Không xóa nguồn SQL.
[Archive query](reports/C277_LOCAL_ARCHIVE_VERIFY_20261124.json).

Supervisor bắt đầu ghi số đo tổng hợp DB/WAL/export mỗi phút vào JSONL private,
quota tổng 50 MiB; đầy quota báo lỗi, không tự xóa bằng chứng. Mốc đầu: 0 dòng
chờ export, lag 0 giây. Cửa sổ này mới bắt đầu, không phải nghiệm thu nhiều tuần.

Còn mở (đã bổ sung code R1–R7 ở trạng thái `IN_PROGRESS`, chờ nghiệm thu thực thi & báo cáo): account-link chuyển owner/alias/receipt (`277_account_link_transfer.sql`, `account_link.ts`), relogin checkpoint (`277_match_checkpoint.sql`), stage pre-v2 (`compat_version: 1`) & gameplay client cho Tower/Tribulation/talisman, audit/admin atomic (`277_admin_audit_atomic.sql`), compactor định kỳ (`277_compactor_role.sql`, `compact-local.ps1`), retire SQL guarded (`logging_ledger_retire.py`), tải 100 CCU + backup/restore (`logging_r7_100ccu_suite.py`) và quan sát 2–4 tuần.
Contract/gate tổng thể giữ `IN_PROGRESS`.

## Quyết định G0.07 cho đợt dev

| Dataset | Chính sách đợt này |
| --- | --- |
| Operation, receipt, natural claim marker, roadmap catalog | Giữ nguyên; không prune, đổi owner hoặc bật cleanup. Không chuyển owner bằng UPDATE rời khỏi receipt/operation. |
| Session/snapshot/submitted report và audit/support/payment | Giữ nguyên trong toàn đợt; hold chặn mọi cleanup. Chưa xác định retention production. |
| Ledger và archive | Không drop partition hoặc xóa object trên cụm dev. Thử retire/restore chỉ trong fixture cô lập; archive phải read-back và đối soát identity/content/count. |
| Redis/spool | Rehearsal dùng namespace/container riêng, spool tối đa 1 GiB, pass tối đa 100 message/8 MiB, DLQ tối đa 10.000, dedup 7 ngày. Đây là giới hạn rehearsal; không áp ngầm lên Redis dùng chung. |
| Log vận hành | Giới hạn container 10 MB × 3; chỉ correlation/code, không payload, token, DSN hay dữ liệu cá nhân. Không đổi cấu hình container đang chạy trong bước kiểm chỉ đọc. |
| Object store | SeaweedFS S3 local persistent trên loopback, credential riêng trong cấu hình ignored. Chỉ nghiệm thu dev local; provider cloud chưa chọn. |
| Quyền | Runtime `ttl_game_runtime`, exporter `ttl_log_exporter`, migration identity riêng; audit replay role PASS. Không dùng runtime để chạy migration/DDL. |

G0.07 dev đã có kho local và principal thực. G0.07 toàn hệ thống còn mở cho
provider cloud, các dataset/quyền chưa nghiệm thu. Chính sách dev cho phép
cleanup spool ACK/read-back sau grace; chưa cho phép xóa nguồn SQL.

## Ngưỡng G0.08 cho rehearsal dev

### Thời hạn và ngân sách đã định cho dev (2026-11-24)

Các thời hạn dưới đây là thời gian giữ tối thiểu và điều kiện chọn candidate,
không phải lệnh xóa. Khi gate cleanup còn mở, dữ liệu được giữ lâu hơn thời hạn.
Hold, retry nghiệp vụ, manifest đang tham chiếu hoặc sự cố chưa giải quyết luôn
ưu tiên hơn thời hạn. Không bật cron prune/lifecycle từ tài liệu này.

| Dataset | Thời hạn tối thiểu |
| --- | --- |
| Operation/tombstone, receipt, claim marker | Không hết hạn theo quy trình hiện tại; marker giữ khi natural key còn có thể gửi lại. |
| Ledger PostgreSQL | 60 ngày; chỉ chọn tuần UTC đã kết thúc, archive verified và đối soát đủ trước retire. |
| Ledger/match Parquet | 730 ngày; không xóa object còn được manifest/revision/query/hold tham chiếu. |
| Session/snapshot/submitted report | 90 ngày sau terminal; active/đang điều tra giữ nguyên; receipt chống replay giữ độc lập vô thời hạn. |
| Audit và payload bằng chứng | 730 ngày tối thiểu; mọi payload còn cần giải thích diff hoặc đang hold giữ tiếp. |
| Payment/order/consent và bằng chứng tài chính | Không tự xóa; snapshot/lần thử đã hoàn tất giữ ít nhất 730 ngày và cần nghiệm thu riêng trước thu gọn. |
| Support | Ticket mở giữ nguyên; ticket đóng giữ 180 ngày, sau đó chỉ đủ điều kiện export verified, chưa cho phép xóa nguồn. |
| Raw object sau compaction, spool đã ACK | Grace ít nhất 7 ngày, cộng mọi lease/query/retry còn hiệu lực; spool chưa ACK không được dọn theo tuổi. |
| Cache recent activity/match | TTL 3.600 giây, tối đa 30 dòng; cache không chứng nhận lịch sử đầy đủ. |
| DLQ dedup và log vận hành | Dedup 7 ngày; log vận hành tối đa 30 ngày, đồng thời chịu quota byte 10 MB × 3/container. |

Hold không tự hết hạn; owner rà soát ít nhất mỗi 30 ngày. Gỡ hold phải có actor,
lý do và audit; gỡ hold không tự kích hoạt cleanup. Manifest/catalog và khóa
chống replay không được dọn cùng ledger. Region/provider/lifecycle là cấu hình
còn phải xác nhận khi chọn kho lưu thật; không chuyển object sang cold class
trước 90 ngày và trước khi kiểm chi phí/quyền read-back.

| Ngân sách dev dành riêng C277 | Giới hạn |
| --- | --- |
| Redis | Datacenter thực tế 256 MiB maxmemory/noeviction, C277 dùng DB 15. MAXLEN dispatcher 100.000 là trần gần đúng, không bảo đảm archive trước trim. DB riêng không phải RAM riêng; chưa chứng nhận tải trên ngân sách này. |
| Worker | 1 GiB RAM; spool 1 GiB; dừng claim mới khi spool ≥ 90%, cảnh báo từ 70%; không ACK để giải phóng quota khi archive chưa verify. |
| Đĩa host | Giữ ít nhất 10 GiB trống; cảnh báo dưới 20 GiB, dừng tăng cohort dưới 10 GiB. Baseline E: ngày 24/11 có khoảng 161 GiB trống; đây là số đo tức thời. |
| Kho archive rehearsal | 20 GiB; cảnh báo 70%, dừng mở rộng ở 90%. Không xóa nguồn để ép vừa quota. |
| Request kho/ngày UTC | PUT tối đa 200.000, GET tối đa 200.000, LIST tối đa 10.000; cảnh báo 70%, dừng tăng tải ở 90%; retry vẫn tính vào ngân sách. |
| Egress | Chỉ loopback ở rehearsal; chưa cấp ngân sách egress trả phí hoặc chi phí provider. |

Các mức này là ngân sách đợt dev do Codex định trong phạm vi yêu cầu chốt chính
sách, owner là người dùng. Đây chưa phải bằng chứng giới hạn đã cài trên host.

Các ngưỡng này là điều kiện pass/fail của đợt dev, chưa chứng nhận SLO production.
Đo cùng build/cấu hình, ghi workload, mẫu số và số lần lặp; báo riêng HTTP latency
và RTT mạng. Không suy số CCU từ request/s.

| Chỉ số | Ngưỡng và hành động |
| --- | --- |
| RPC tài sản | p95 ≤ 250 ms, p99 ≤ 500 ms. |
| Campaign start/settle/resume | p95 ≤ 500 ms, p99 ≤ 1.000 ms. |
| Hồi quy latency | p95/p99 sau thay đổi không vượt `max(baseline × 1,20, baseline + 25 ms)` trên cùng workload. |
| Deadline/lỗi | Deadline harness 5 giây; lỗi hạ tầng < 1% request hợp lệ. Báo riêng lỗi nghiệp vụ và retry; không loại lỗi hạ tầng khỏi mẫu số. |
| Tầng A | 0 mutation thành công thiếu operation/ledger/receipt bắt buộc; 0 grant/debit trùng, 0 mismatch. Một vi phạm dừng mở cohort và dừng mutation bị ảnh hưởng. |
| Tầng B bình thường | 0 dropped/gap chưa giải thích trong fixture; observation → publish p99 ≤ 5 giây, enqueue → verified ACK p99 ≤ 5 giây; đo riêng hai đồng hồ. |
| Backlog/sự cố | Không OOM/disk full; tối đa 1 GiB spool; sau khôi phục phải drain trong 5 phút ở workload dev đã ghi. Công bố mọi event mất hoặc không thể phục hồi. |
| Sanity | Chỉ shadow; không bật reject. Bất kỳ mẫu hợp lệ bị reject hoặc phần thưởng khác vì shadow đều fail. Budget đề xuất enforcement được định bên dưới; chưa có đủ mẫu đã phân xử. |
| Kill switch | Dừng mở cohort/mutation khi tầng A lỗi; giữ replay và projection guard. Tắt shadow chỉ dừng observation. Export, cleanup và enforcement nghiệm thu riêng; không quay lại writer bỏ ledger. |

Mỗi mốc 500/1.000/2.000 cần workload gameplay đại diện và tối thiểu ba lần đo.
Fixture reward/verdict cố định chỉ là bằng chứng transport/transaction.
G0.08 tổng thể giữ mở cho số đo gameplay/mobile, mẫu false-positive đã phân xử
và drill trên host. Ngưỡng dev được định; chưa chứng minh workload đạt ngưỡng.

### Budget false-positive và cửa sổ đánh giá

Đối với đề xuất enforcement tương lai, mỗi tổ hợp mode/build/rule cần ít nhất
3.000 trận hợp lệ được owner phân xử, không có false positive. Với 0/3.000,
cận trên một phía 95% của xác suất false positive là
`1 - 0,05^(1/3000)` (khoảng 0,0998%). Báo cả số mẫu, tỷ lệ thực và cận trên;
không coi quan sát 0 lỗi là chứng minh xác suất bằng 0. Báo cáo client không tự
chứng nhận trận hợp lệ. Bất kỳ false positive đã xác nhận dừng đề xuất bật rule,
giữ shadow và chuyển hồ sơ tới owner. Không tự gán nhãn các sample thiếu bằng chứng.

API và lag đánh giá trên từng lượt tải ít nhất 30 phút, ba lượt cho mỗi mức tải;
không lấy trung bình các p99. Báo worst-run và số request của từng route. Ngưỡng
lỗi hạ tầng <1% dùng toàn bộ request hợp lệ trong lượt, không loại timeout.
Kill switch phải được diễn tập ở G5.08/G5.09 trước khi enforcement được bật;
đủ sample vẫn không tự cho phép bật reject.

## Trình tự thực thi và điều kiện dừng

1. Build, C277 unit, PostgreSQL/Parquet/restore, native Nakama/Godot HTTP và
   multi-server/link guard. Giữ lỗi full static ngoài C277 là blocker của gate build/static.
2. Chụp preflight dev chỉ đọc: schema C277, bản build đang chạy, cờ runtime,
   quyền role, backup và cấu hình log. Ngày 24/11 đã cài schema additive dưới
   flag tắt bằng công cụ có backup/restore rehearsal và rollback lỗi muộn;
   dữ liệu public giữ nguyên. Có schema chưa đồng nghĩa scope được import.
3. Trước cutover: hoàn tất writer inventory, drain writer cũ, xử lý pouch mở,
   import/đối soát profile/inventory/hero và toàn bộ ledger hot + archive,
   audit role, rồi mới bật projection guard theo scope. Không tự import tất cả account.
4. Link account có dữ liệu C277 tiếp tục từ chối bằng
   `ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED`. Đây là containment, chưa phải chuyển
   owner. Cần thiết kế alias/replay/receipt, conflict scope, session/archive/hold
   cùng transaction trước khi cho phép link những account này.
5. Nghiệm thu gameplay Campaign phải qua bootstrap/login thực, start, pouch,
   pause/resume, disconnect/relogin, settle/replay và abandon. Readiness/session
   được inject trong fixture HTTP không thay thế bước này. Cụm dev chưa có schema
   hoặc chưa cutover chỉ chứng minh đường legacy, không đóng G2.
6. Diễn tập export, cảnh báo tới owner, backup/restore, rollback và hold trên host
   dev sau khi đủ dependency. Không xóa dữ liệu hay bật reject để thử đường thiếu gate.

## Bằng chứng đợt này

Mục 3–6 ngày 2026-11-24: [tổng hợp](reports/C277_PRIORITY_3_6_20261124.json),
[cài additive dev](reports/C277_DEV_PREPARE_20261124.json),
[census scope](reports/C277_DEV_CUTOVER_CENSUS_20261124.json).
Dev có 2 scope hồ sơ, 0 imported, 0 operation/session/ledger; cả hai scope bị
chặn bởi `ECONOMY_SCOPE_NOT_IMPORTED`. Các cờ C277 trên hai node vẫn unset.
Không nhập số dư hoặc bật projection guard để né writer chưa hoàn tất.

Kết quả và hash nguồn: [báo cáo revalidation](reports/C277_REVALIDATION_20261123.json).
Build/full static có giới hạn được ghi riêng; không suy PASS toàn bộ từ suite C277.
Checklist chỉ đánh dấu khi đủ toàn bộ phạm vi ID. G0–G5 tiếp tục IN_PROGRESS.
