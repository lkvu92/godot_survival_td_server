# Quản lý Linh Căn — C273

Trang admin: `/dashboard/spirit-roots` (thêm base path của môi trường, ví dụ `/ttl`).
Chỉ quản trị viên cấu hình được dùng RPC quản trị.

## Sử dụng

1. Chọn hệ Kim/Mộc/Thủy/Hỏa/Thổ.
2. Sửa thông tin, trạng thái và các level. Bấm **Sửa** ở từng dòng để chỉnh vàng,
   tỷ lệ thành công, danh sách nguyên liệu/số lượng và khuếch đại Thiên Phú.
3. **Thêm level từ cấp trước** sao chép cấp cuối thành cấp mới, đồng thời tăng max
   level. Chỉnh lại các giá trị trước khi lưu. Có thể bỏ level mới chưa lưu.
4. Bấm **Lưu thay đổi**, xem xác nhận và lưu trực tiếp. Không có bước publish.
5. **Tắt nâng cấp** giữ cấp/thuộc tính người chơi, chặn các lần nâng tiếp theo.

Level L chứa chi phí cho L−1 → L và **tổng khuếch đại tại L**. Chi phí vàng/nguyên
liệu tiêu hao cả khi thất bại. Ngộ Đạo Phù là hỗ trợ tùy chọn, không thêm vào danh
sách nguyên liệu cơ bản; tỷ lệ nhân theo catalog item, tối đa 100%.

Không có EXP linh căn. Không cộng trực tiếp ATK/HP/DEF. Không tự mở hệ Lôi/Phong/
Không Gian. Để bảo toàn cấp đã sở hữu, chưa cho giảm max level đã lưu.

## Cài đặt và dữ liệu

Build runtime trong `nakama/` bằng `npm run build`. Khi runtime mới khởi động,
`createSpiritRootTables` chỉ tạo schema. Runtime chỉ đọc DB, không tự seed hay
khôi phục linh căn bị thiếu. Thiếu root/level hoặc dữ liệu không hợp lệ sẽ chặn
bootstrap và nâng cấp. Admin xem danh sách thiếu để sửa trực tiếp.

Công cụ chuyển đổi legacy nằm riêng tại `tools/spirit_root_legacy_migration.js`,
không đóng gói vào runtime. Công cụ này chỉ phục vụ migration chủ động và fixture kiểm thử. DB mới dùng seed tổng một lần (`data/spirit_roots.json`); runtime không đọc file này. Công cụ reload local không seed hoặc tự sửa nội dung.
DB hiện tại đã chuyển đổi không cần chạy lại. Không đổi mức tiêu hao đã lưu.

Client Godot và backend cần cập nhật cùng đợt: bootstrap mới bắt buộc có
`progression.spirit_roots` và `element_combat.root_levels`. Game đọc lại root đang
chọn khi mở màn nâng, server đọc DB mỗi lần nâng, và game lấy lại cả năm hệ trước
khi bắt đầu campaign/tháp/Thiên Kiếp. Không có cache cấu hình root trong process
server, không workflow version hoặc fallback gameplay local.

Request nâng mới có `request_id`, receipt đặt trong collection đã được scope
theo nhân vật `player_item_requests`, key `element:<request_id>`. Receipt,
inventory và profile ghi cùng batch CAS. Giữ ID khi mất phản hồi để retry không
trừ lặp. Cùng ID trên hai server/generation không ảnh hưởng nhau.

## Kiểm chứng

- Backend: `npm run build` trong `nakama/`; `tests/run_static_tests.ps1`.
- PostgreSQL riêng biệt: `node tests/test_spirit_roots.cjs` (port `55473`, user
  `c273`, DB disposable; không trỏ vào DB người chơi).
- Web: lint, typecheck, build; `node tests/spirit-roots-browser.mjs` sau build với
  `WEB_CLIENT_URL=http://localhost:3227/ttl`. Browser test dùng Nakama giả và session
  thử nghiệm; cần Chromium/Playwright theo biến môi trường trong script.
- Godot: `tests/TestSpiritRoots.tscn`, `tests/TestSharedCombatDamage.tscn`,
  `tests/TestElementCombatRuntime.tscn` (truyền server progression seed làm fixture).

Xem [contract](contracts/C273_SPIRIT_ROOT_MANAGEMENT.md). Source implementation
không tự triển khai production hoặc sửa dữ liệu production.
