# C277 — Chuẩn bị settlement bằng planner nghiệp vụ thật

Version: 1.2.0 | Ngày: 2026-11-18 | Trạng thái: IN_PROGRESS

## Cơ chế

`economyCampaignPrepareSettlement(ctx, nk, payload)` là helper nội bộ, chưa thay
routing RPC campaign public. Request dùng report hiện có: run_id, stage_id,
difficulty_id, hero_id, won, base_exp, killed_enemies, objective_hp_ratio.

Helper đọc phiên theo owner/scope và tìm receipt trước khi đọc Storage, lập thưởng
hoặc RNG. Receipt cũ được trả ngay, kể cả khi config/run/pouch hiện tại đã mất.
Nếu chưa có receipt, phiên phải có snapshot v3, reward v2 và settlement policy v2;
không tự bù policy thiếu của phiên cũ từ config hiện tại.

Planner `prepareStageSettlement` nhận toàn bộ input đã chụp: reward, equipment,
hero/growth, stamina/boost/roadmap và law. Pouch phải được server reconcile trước.
Helper không thay thuật toán cấp EXP, cultivation, unlock, durability hay item.

Bundle hợp lệ có đúng bốn CAS write: profile/main, heroes/states, inventory/items
và stage_runs/active; phải cùng owner, key đúng, version cụ thể, không wildcard
hoặc collection trùng. Run phải khớp session, route và trạng thái settled. Ba
write phụ được đổi sang collection/expected_version/value cho SQL adapter.

Đầu ra `{response, prepared?}` có prepared chỉ khi đủ bundle. Prepared giữ request,
profile, extraWrites, observations và leaderboardProfile. Không commit, phát event,
chọn verdict hoặc cập nhật leaderboard trong bước chuẩn bị. Business admission
thất bại sẽ kiểm lại receipt để nhận kết quả winner nếu có request vừa settle;
không lập thưởng lại. SQL commit tiếp tục có receipt lookup dưới khóa session.

## Nghiệm thu native đã chạy

Fixture riêng gọi helper và SQL commit thật với verdict accepted do fixture cấp.
Đây không phải đường cho client tự quyết verdict hoặc cho phép bật public routing.
Fixture seed dùng migration/cultivation initializer thật trước import, không mock
planner/cultivation/item grant. Case hiện tại là campaign legacy scope, thắng,
pouch rỗng được prepare/close bằng hàm thật, không trang bị pháp bảo và không lên
cấp persistent. Mẫu này không đại diện cho mọi mode/loadout.

Đã kiểm tra:

- Pouch chưa reconcile bị từ chối; chuẩn bị hợp lệ không đổi bốn Storage row.
- Config hiện tại đổi vàng, xác suất vé và stack limit sau start không đổi thưởng.
- Trigger lỗi tại inventory làm rollback Storage và operation; retry cùng report
  sau gỡ lỗi thành công.
- 12 request đồng thời trả cùng receipt; một operation settlement. Ledger ghi
  đúng +180 vàng và +2 vé; response có 48 EXP. Hai vé nằm trong một stack theo
  giới hạn 3 đã chụp, dù catalog live đã đổi giới hạn thành 1.
- Retry khác report bị chặn. Retry đã commit vẫn trả receipt sau khi bỏ config
  progression, run và pouch hiện tại, không đổi các row còn lại.

[Bằng chứng có hash nguồn](reports/C277_SETTLEMENT_EVENT_ACCEPTANCE.json)
ghi rõ phạm vi và giới hạn. Các test SQL cũ chỉ được tái sử dụng khi toàn bộ hash
nguồn phụ thuộc còn khớp; native mới kiểm tương tác actual planner → SQL bundle.

## Atomic source progress (server v1.84)

Private economyCampaignCommitSettlement now derives event plans from observations
and commits progress with assets/session/receipt through the event-aware SQL
kernel. Invalid config blocks a new mutation; late failure rolls markers back,
and committed replay skips current config. No legacy callback follows this path.
See C277_EVENT_PROGRESS.md and C277_SETTLEMENT_EVENT_ACCEPTANCE.json for evidence.

## Còn mở trước public cutover

1. Ghép start-stage stamina progress với marker trước asset locks; settlement
   đã có đường nội bộ nguyên tử, vẫn phải phối hợp public routing/cutover.
2. Authorize progression/choice và sanity verdict. Rejected cần plan riêng không
   thưởng; không dùng bundle accepted rồi chỉ đổi nhãn verdict.
3. Chuyển writer pouch/consumable có tiêu hao sang ledger trước khi bật cho scope
   nguyên tử; native thêm defeat, pháp bảo đang trang bị, level-up/milestone,
   character scope và các mode/build. Giữ các admission, CAS và expiry fences.
4. Chốt phiên legacy reward v1 còn active, start/settlement routing cùng đợt,
   request identity bền vững và actor/progression restore phía client.
5. Canonical submitted report đã được giữ từ v1.85 (C277_SUBMITTED_REPORT.md);
   giữ thêm policy/eligibility/progress attribution history để truy nguồn, vì plan
   hash không tái tạo được nội dung. Sau commit mới xử lý projection/leaderboard phù hợp; nghiệm thu retry/outbox,
   các writer còn lại, redaction SQL nội bộ, tải/mobile và vận hành/retention.

Chưa bật flag/cutover live và chưa đóng gate tổng thể G1/G2/G5.
