# Checklist triển khai Log, Sanity Check và Truy vấn

Version: 1.0.0 | Ngày: 2026-11-13 | Trạng thái: PLANNED

Thiết kế tham chiếu: [Log, Sanity Check và Truy vấn v1.1](LOG_SANITY_QUERY_DESIGN.md).
Phạm vi mục tiêu: 500–2000 CCU; triển khai theo từng gate. Tài liệu này là kế hoạch, không chứng nhận code/hạ tầng đã có. Tất cả checkbox ban đầu chưa hoàn thành; chỉ đánh dấu khi có bằng chứng tương ứng.

## 1. Quy tắc theo dõi

- Mỗi đầu việc ghi người phụ trách, commit/migration, môi trường và bằng chứng trong bảng cuối tài liệu.
- Không bật retention, drop partition hoặc reject gameplay chỉ vì build/static test đã pass.
- Trước code phải tạo contract theo quy tắc repository, cập nhật registry/index, đọc AGENTS của phân hệ; thay UI/hook/service web phải đọc skill web-client-ui-design.
- Tầng A: thay đổi tài sản và operation/ledger nguyên tử; không thay bằng chuỗi Storage rồi INSERT riêng. Tầng B được phép thiếu, luôn hiển thị rõ giới hạn.
- Phân biệt hoàn thành local, staging và production; không dùng fixture hoặc benchmark headless để kết luận tải/mobile thật đạt.

## 2. Các gate và phụ thuộc

| Gate | Kết quả bắt buộc | Phụ thuộc |
| --- | --- | --- |
| G0 | Baseline, inventory đường ghi, chính sách và contract | Chưa cần triển khai |
| G1 | Operation/ledger nguyên tử, chống replay | G0 |
| G2 | Phiên trận bền vững, settlement và telemetry shadow | G1 |
| G3 | Export/compaction/tra cứu có kiểm chứng, chưa xóa nguồn | G1; match dataset cần G2 |
| G4 | Audit/support archive, cache, debug quota và giám sát | G3; cache có thể làm sau G2 |
| G5 | Rehearsal, phục hồi, retention/reject rollout có kiểm soát | G0–G4 |

## 3. G0 — Khảo sát và chốt thiết kế

- [ ] G0.01 Đọc AGENTS và đối chiếu phiên bản Nakama/runtime/Postgres/Redis thực tế; lập ma trận API hỗ trợ transaction và idempotency.
- [ ] G0.02 Liệt kê mọi RPC, worker, migration/admin script đổi tài sản; xác định collection/table, scope account/character/server/generation và cách ghi hiện tại.
- [ ] G0.03 Bao phủ vàng/gem, item stack, item instance, hero/quyền sở hữu, entitlement và tài nguyên khác; chốt cái nào thuộc ledger và bằng chứng riêng.
- [ ] G0.04 Đo dung lượng bảng/index/WAL, tốc độ tăng theo ngày, event/s đỉnh, p50/p95/p99 API; ghi workload, thời gian đo và môi trường.
- [ ] G0.05 Chốt nguồn sự thật/transaction adapter từng dataset; wallet metadata không được coi là chống trùng tự động; đường chuyển tiếp không đạt A phải được ghi rõ.
- [ ] G0.06 Chốt schema/version, request canonicalization/hash, operation namespace, expiry/replay window và baseline tài sản trước cutover.
- [ ] G0.07 Chốt TTL/retention/hold theo dataset, quyền CS/admin, redaction, vị trí dữ liệu, S3 lifecycle và ngân sách RAM/đĩa/request/egress.
- [ ] G0.08 Chốt SLO/API timeout, mức tăng latency cho phép, worker lag, ngưỡng thiếu log, false-positive budget và kill switch trước load test.
- [ ] G0.09 Tạo contract có schema, RPC, errors, migration, online-only, rollback, SemVer; cập nhật registry/index. Không ghi ACTIVE khi còn gate mở.

Điều kiện qua G0: mọi đường ghi có chủ sở hữu và phương án nguyên tử; các quyết định còn thiếu được chốt, không để N tháng/TTL/SLO chưa xác định khi bật vận hành.

## 4. G1 — Operation và ledger tài sản

- [ ] G1.01 Migration resource_operation: operation_id PK, ownership/scope, source/ref, request_hash, op_date cố định, kết quả và thời gian server; có chỉ mục tra cứu.
- [ ] G1.02 Migration resource_ledger: operation_id/entry_no/op_date, asset identity, delta, balance_after, rule_version, export_batch_id/exported_at. Partition tuần và UNIQUE chứa op_date; ràng buộc op_date khớp operation.
- [ ] G1.03 Chốt số nguyên/đơn vị và tràn số; item instance có identity riêng; cấm số dư âm trừ trường hợp có quy tắc nghiệp vụ rõ.
- [ ] G1.04 Viết adapter claim operation → khóa/kiểm tra tài sản → cập nhật → chèn entries → lưu kết quả trong một transaction; có thứ tự khóa nhất quán.
- [ ] G1.05 Retry cùng payload trả kết quả cũ; khác payload/ownership/scope bị từ chối; conflict không tiếp tục mutate.
- [ ] G1.06 Gắn vào payment/ads/refund, shop/hero, mail/gift code/check-in/event, reward các mode/sweep/weekly, nâng cấp/tiêu hao và admin; đối chiếu lại inventory G0.02.
- [ ] G1.07 Migration/cutover có opening balance, version đánh dấu, đối soát trước/sau và chặn writer cũ ghi ngoài adapter; không có dual-write thiếu transaction.
- [ ] G1.08 Giữ operation hoặc tombstone đến khi mọi đường replay bị vô hiệu hóa; drop ledger không mở lại quyền cấp thưởng.
- [ ] G1.09 Test crash/rollback từng bước, duplicate đồng thời, nhiều asset cùng operation, insufficient balance, deadlock retry, overflow và request khác payload.
- [ ] G1.10 Test retry sau archive/drop partition, alias/link account và server reset/generation nếu áp dụng; đo p95/p99 và WAL theo workload G0.

Điều kiện qua G1: không xuất hiện mutate thiếu ledger hoặc cấp trùng trong fault tests; tài sản đối soát được từ opening balance và ledger. Chỉ chứng nhận các đường đã kiểm tra.

## 5. G2 — Match session, settlement và sanity shadow

- [ ] G2.01 Tạo match_session bền vững, scope/owner, snapshot/version/rule, seed, started/expires, trạng thái, report_hash, verdict/kết quả; index phiên active/expiry.
- [ ] G2.02 start_match idempotent, số phiên active bị giới hạn; snapshot chốt từ dữ liệu server; lưu nguồn bền vững trước trả thành công.
- [ ] G2.03 Redis chỉ cache; mất cache rebuild từ DB; thiếu phiên thật fail closed. Snapshot và receipt có retention riêng, không xóa trước cửa sổ retry/điều tra.
- [ ] G2.04 Settlement claim/verdict/operation/ledger/kết quả commit cùng transaction ngắn; không S3/Redis bên trong; lỗi trước commit rollback, không mắc settling.
- [ ] G2.05 Retry settled trả kết quả cũ; báo cáo khác hash bị từ chối. Expiry và settlement tranh chấp cùng lock/điều kiện DB.
- [ ] G2.06 Job expiry chuyển started → expired một lần; bộ đếm aborted do server phát hiện, không tin client báo thoát. Chốt handling resume/disconnect/tạm dừng.
- [ ] G2.07 Client dùng bộ đếm cố định, không JSON/file/dictionary trên mỗi hit; schema số liệu có đơn vị, giới hạn byte/wave/skill/int, chặn NaN/âm/tràn và payload quá lớn.
- [ ] G2.08 Chốt damage thực nhận/raw/overkill, kill ownership, summon/split, DoT qua wave, AoE/re-hit, hồi máu/lá chắn, cooldown reset/charge và progression hợp lệ theo mode.
- [ ] G2.09 Chốt wall time/game time/pause/resume/time_scale; kiểm tra liên tục wave/hash/checkpoint; thưởng server tự tính theo snapshot/rule, không tin gold client.
- [ ] G2.10 Progression được kiểm theo offer/seed/budget/mốc wave hợp lệ; không chỉ kiểm skill tồn tại trong catalog. Tránh thêm RPC mỗi hit hoặc mỗi frame.
- [ ] G2.11 accepted/rejected/flagged lưu receipt; client nhận lỗi chung, không lộ ngưỡng. Flagged không được biến vi phạm cứng thành đường tự động nhận thưởng.
- [ ] G2.12 Match event có event_id ổn định, report provenance và rule_version; full wave cho rejected/flagged, accepted sampling 1–5% cấu hình được; dữ liệu client chỉ là báo cáo, không chứng minh sự thật combat.
- [ ] G2.13 Chạy shadow theo từng mode/build/rule, không thay đổi cơ chế thưởng đang hoạt động; ghi observed verdict riêng với enforcement decision.
- [ ] G2.14 Test concurrent finish/start, replay, expiry race, Redis down, crash transaction, extreme legal builds; đo CPU/API và FPS mobile thực tế.

Điều kiện qua G2: không cấp trùng, phiên phục hồi đúng, mọi rule có mẫu hợp lệ và benchmark; vẫn shadow đến khi đạt tiêu chí false positive G0.08.

## 6. G3 — Export, S3, compaction và tra cứu

### Redis Stream

- [ ] G3.01 Cấu hình AOF/noeviction, maxmemory, stream MAXLEN, TTL cache, consumer group; tính buffer từ tải đỉnh, giới hạn spool và dead-letter.
- [ ] G3.02 Producer timeout ngắn/circuit breaker; phát sau commit, event_id ổn định, schema/redaction; có attempted/enqueued/dropped và trim/pending metrics.
- [ ] G3.03 Manifest/spool bền vững: batch_id, chính xác stream IDs/event IDs/hash payload, schema/partition, object/checksum/count, state và lease/fencing.
- [ ] G3.04 Batch theo type/schema/UTC partition, ngưỡng byte/thời gian; retry dùng batch/file cố định, không overwrite object verified khác byte.
- [ ] G3.05 XACK sau upload và xác minh; resume manifest trước reclaim; event lỗi ghi dead-letter trước ACK, có replay và quota.
- [ ] G3.06 Test crash trước/sau spool/upload/verify/ACK, reclaim hai worker, Redis trim/outage, disk full và spool mất; đo thiếu/trùng và công bố giới hạn B.

### Ledger và dữ liệu bền vững

- [ ] G3.07 resource_export_batch có membership cố định/hash/count/object/checksum/status; claim SKIP LOCKED và assign trong transaction ngắn, commit trước upload.
- [ ] G3.08 Late commit không bị bỏ sót; resume batch có lease/fencing; không dùng ledger_id/xmin làm commit watermark.
- [ ] G3.09 Đọc lại Parquet kiểm tra tập khóa/content hash/checksum, đánh dấu đúng batch; lỗi không được set exported_at.
- [ ] G3.10 Export giữ scope/version/type số nguyên; ledger dedup theo operation/entry, cùng khóa khác nội dung quarantine và dừng cleanup.

### Compaction và query

- [ ] G3.11 S3 IAM/prefix riêng logs/audit/backup; mã hóa, secrets, quyền đọc theo vai trò; bucket inventory và lifecycle không xóa dữ liệu còn được tham chiếu.
- [ ] G3.12 Compaction manifest liệt kê input/output/checksum, revision active publish an toàn, grace period; late arrival tạo revision, query không đọc input lẫn output trùng nhau.
- [ ] G3.13 Query resolver chỉ chọn manifest active trong khoảng ngày và dataset; dedup đúng khóa, xử lý schema evolution, không quét bucket mặc định.
- [ ] G3.14 Script CS nhận user/scope/ngày, phân quyền và audit truy vấn; tra tiền từ PG nóng hoặc archive đã xác minh khi quá retention; output redacted, có nguồn và độ đầy đủ.
- [ ] G3.15 Test đối chiếu identity/content/count sau compaction, crash publish/delete, query đang chạy, late arrival và dữ liệu mâu thuẫn; chưa bật xóa nguồn.

Điều kiện qua G3: export và query khôi phục đúng dữ liệu fixture/fault tests, chuỗi manifest chứng minh nguồn → archive → compact; chưa drop partition.

## 7. G4 — Audit, support, cache và vận hành

- [ ] G4.01 Audit bằng chứng: metadata + payload outbox cùng transaction nghiệp vụ; s3_key chỉ công bố sau verified; retention payload không làm mất khả năng giải thích diff.
- [ ] G4.02 Audit không cần bằng chứng được phân loại rõ; không hạ cấp audit tài sản/payment sang best-effort.
- [ ] G4.03 Export support/financial attempts/snapshot trực tiếp PG; không lấy Redis projection làm căn cứ xóa; ticket mở/hold/retry nghiệp vụ còn cần thì chưa cleanup.
- [ ] G4.04 Cache Lua validate ARGV/key type trước mutation; kiểm thử lỗi từng lệnh, không giả định lỗi Lua tự rollback; cùng instance/slot theo kiến trúc đã chọn.
- [ ] G4.05 Cache tối đa 30 mục nhận, TTL, dedup/sort khi hiển thị, có thể ít hơn 30 sự kiện duy nhất; không hiện reason nội bộ cho player.
- [ ] G4.06 Counter có TTL và semantics ngày/giờ rõ; sai lệch do crash không tự biến thành căn cứ phạt. Có metric/reset policy.
- [ ] G4.07 Log RPC lỗi có mã/correlation và redaction; validation spam có rate limit/sampling; thành công thường không ghi lại full payload.
- [ ] G4.08 Log Tháp mặc định tắt, quota byte/file, dọn cũ và dừng thu thập chi tiết; kiểm tra rotation 10 MB × 3 và logrotate thực tế.
- [ ] G4.09 Dashboard/alerts: API p95/p99, PG/index/WAL, operations/session growth, export age, consumer lag/pending trim, dropped/dead-letter, upload failure, spool disk và S3 volume/file nhỏ.
- [ ] G4.10 Runbook cho Redis down, worker backlog, S3 down, disk full, lỗi schema/checksum, phục hồi spool, false-positive spike; chỉ rõ owner và thao tác khôi phục.

Điều kiện qua G4: cảnh báo đã được kích thử; audit bền vững không phụ thuộc Redis; quota và quyền truy cập có bằng chứng kiểm tra.

## 8. G5 — Nghiệm thu, retention và rollout

- [ ] G5.01 Build/static/unit/integration của phân hệ thay đổi pass; bổ sung test có ý nghĩa cho transaction, failure recovery, gameplay parity và export.
- [ ] G5.02 Rehearsal môi trường cô lập với tải 500/1000/2000 CCU tương đương; ghi workload/rate/duration/máy và kết quả, không suy CCU chỉ từ request/s.
- [ ] G5.03 Restore DB/backup cùng operation/session/export manifest; phục hồi không cấp lại tài sản, không làm ledger đã xóa biến mất khỏi query, không mở lại phiên settled/expired.
- [ ] G5.04 Đo ít nhất một chu kỳ vận hành đủ đại diện, cập nhật dự toán RAM/S3/backup từ số thực; theo dõi 2–4 tuần sau rollout.
- [ ] G5.05 Retention dry-run liệt kê partition/dataset đủ điều kiện; chặn nếu chưa verified, hold, batch lỗi, late writer, hoặc manifest thiếu. Freeze/detach/khóa writer phù hợp để kiểm tra và drop không có race.
- [ ] G5.06 Thử drop trên dữ liệu cô lập, tra cứu lại toàn bộ archive và đối chiếu; xác nhận operation/tombstone chống replay vẫn còn.
- [ ] G5.07 Rollout additive schema trước, adapter/cutover sau, export rồi retention cuối; feature flags độc lập ledger/export/cleanup/sanity enforcement.
- [ ] G5.08 Rollback không quay về writer thiếu ledger sau cutover; khi lỗi tầng A dừng mutation liên quan, không bỏ ledger để giữ API thành công. Pause cleanup trước mọi rollback/restore.
- [ ] G5.09 Bật reject từng rule/mode theo bằng chứng shadow, có kill switch; theo dõi false positive, tỷ lệ verdict và escalation CS; offline outlier chỉ đưa vào xem xét.
- [ ] G5.10 Cập nhật contract/registry/index và báo cáo acceptance theo môi trường; chỉ đánh ACTIVE khi đủ gate trong phạm vi công bố.

## 9. Bằng chứng và quyết định còn mở

Mỗi checkbox hoàn tất cần có dòng bằng chứng; có thể gom nhiều ID nếu cùng báo cáo nêu rõ coverage.

| ID | Phụ trách | Commit/migration | Môi trường/ngày | Bằng chứng và kết quả | Trạng thái |
| --- | --- | --- | --- | --- | --- |
| G0.01–G0.09 | Chưa gán | — | — | — | TODO |
| G1 | Chưa gán | — | — | — | TODO |
| G2 | Chưa gán | — | — | — | TODO |
| G3 | Chưa gán | — | — | — | TODO |
| G4 | Chưa gán | — | — | — | TODO |
| G5 | Chưa gán | — | — | — | TODO |

| Quyết định phải chốt ở G0 | Giá trị hiện tại |
| --- | --- |
| Adapter transaction và nơi lưu asset từng loại | Chưa chốt từ code thực tế |
| Retention operation/tombstone/session/audit/support/financial | Chưa chốt |
| SLO, mức tăng latency, false-positive budget | Chưa đo/chốt |
| TTL phiên/checkpoint, giới hạn payload và phiên active | Theo mode, chưa chốt |
| S3 provider/quota/lifecycle/IAM và giới hạn RAM Redis/spool | Chưa nghiệm thu môi trường |
| Owner vận hành và phản ứng cảnh báo | Chưa gán |

## 10. Changelog

| Version | Ngày | Thay đổi |
| --- | --- | --- |
| 1.0.0 | 2026-11-13 | Checklist G0–G5 từ thiết kế v1.1; mọi mục triển khai còn TODO, có gate/bằng chứng/rollback. |
