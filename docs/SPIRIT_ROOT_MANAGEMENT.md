# Quản lý Linh Căn — C273 v2.0.0

Trang admin: `/dashboard/spirit-roots` (thêm base path của môi trường, ví dụ `/ttl`).
Chỉ quản trị viên cấu hình (`isConfigAdmin`) được dùng RPC quản trị.

## Kiến trúc Master Data + Lộ Trình Chung
Từ **v2.0.0**, Linh Căn áp dụng mô hình tách **Thông tin hệ gốc** (`game_spirit_roots`) khỏi **Lộ trình cấp độ dùng chung** (`game_spirit_root_level_templates`):
- **Hỗ trợ thêm hệ mới không giới hạn**: ngoài 5 hệ nền (`metal`, `wood`, `water`, `fire`, `earth`), admin có thể tạo thêm hệ mới với slug ID bất kỳ khớp `^[a-z0-9_]{2,50}$` (khác `"all"`), chẳng hạn `lightning`, `wind`, `ice`.
- **Tự động nội suy nguyên liệu**: trong Lộ trình cấp độ chung, các nguyên liệu dùng biến `{element}` (ví dụ `stone_{element}_low`, `stone_{element}_medium`, `rune_{element}_high`) sẽ tự động thay bằng `material_prefix` của từng hệ (mặc định là `id` của hệ).
- **Khuếch đại linh hoạt theo hệ**: mỗi cấp trong Bảng Chung quy định `base_amplification_pct`; mỗi hệ có thể chỉnh `amplification_multiplier` (mặc định `1.0`) để tính khuếch đại thực tế: `base_amplification_pct × amplification_multiplier`.
- **Tương thích ngược**: các bản ghi có `use_template = FALSE` (như legacy save hoặc fixture test cũ gửi kèm `levels[]`) vẫn đọc/lưu từ `game_spirit_root_levels`.

## Hướng Dẫn Sử Dụng Dashboard
Trang `/dashboard/spirit-roots` gồm 2 Tab:

### Tab 1 — Danh Mục Linh Căn
1. Chọn một hệ ở cột trái hoặc bấm **+ Thêm Hệ Mới** để khai mở hệ mới.
2. Cấu hình thông tin gốc: `id` (slug, chỉ sửa khi tạo mới), Tên hiển thị, `material_prefix`, `amplification_multiplier`, `max_level` (`1..100`, không được giảm thấp hơn mức đã lưu), `sort_order`, `icon_id`, trạng thái `active`, và mô tả.
3. Kiểm tra bảng **Xem Trước Lộ Trình Động**: tự động ghép dữ liệu từ Lộ trình chung và quy đổi `{element}` theo `material_prefix`.
4. Bấm **Lưu Thay Đổi** / **Tạo Hệ Linh Căn** (có hộp thoại `ConfirmDialog` xác nhận). **Vô Hiệu Hóa** sẽ tắt nâng cấp tiếp nhưng vẫn giữ cấp và chỉ số chiến đấu hiện có của người chơi.

### Tab 2 — Lộ Trình Cấp Độ Chung
1. Chỉnh trực tiếp Vàng đột phá, Tỷ lệ thành công (`%`), Khuếch đại gốc (`%`) và danh sách Nguyên liệu từng cấp (`1..100`).
2. Dùng các nút chọn nhanh `+ stone_{element}_low`, `+ stone_{element}_medium`, `+ rune_{element}_high` hoặc bấm **+ Kho Vật Phẩm** (`ItemSelectDialog`) để chọn vật phẩm cố định từ catalog.
3. Dùng **+ Thêm Cấp** / **Xóa Cấp** (ở cấp cuối) để mở rộng/thu gọn dải cấp (không được thu gọn thấp hơn `max_level` cao nhất đang gắn trên các hệ dùng template).
4. **Nhập Nhanh Công Thức (`x`)**: mở công cụ nhập hàng loạt theo công thức biến `x = level` (ví dụ Vàng `1000x + 2000`, Tỷ lệ `max(3, 100 - 3*(x-1))`, Khuếch đại `5x` hoặc `50 + 7.5*(x-10)`, số lượng nguyên liệu `ceil(x/2)`). Hỗ trợ các hàm `floor`, `ceil`, `round`, `abs`, `min`, `max`, `clamp`, lũy thừa `^` và xem trước mẫu trước khi áp dụng.
5. Bấm **Lưu Toàn Bộ Cấp Độ** và xác nhận để ghi đồng bộ xuống server.

## Quy Tắc Gameplay & Runtime
- Level `L` chứa chi phí nâng `L−1 → L` và **tổng khuếch đại tại `L`**. Vàng và nguyên liệu tiêu hao cả khi thất bại.
- Ngộ Đạo Phù (`element_enlightenment_charm`) là vật phẩm hỗ trợ tùy chọn khi nâng, không nằm trong danh sách nguyên liệu cơ bản.
- Không có EXP linh căn; không cộng trực tiếp ATK/HP/DEF.
- Client Godot (`RuneUpgrade.gd` & `SpiritRootRules.gd`) tự động đọc danh sách các hệ đang kích hoạt từ `progression.spirit_roots` (có phân trang 5 hệ/trang) và đồng bộ trạng thái nâng qua RPC `get_element_upgrade_state` / `upgrade_element`.
- Request nâng có `request_id` (`player_item_requests`, key `element:<request_id>`) ghi nguyên tử với inventory và profile để chống trừ lặp khi retry.

## Cài Đặt, Migration & Kiểm Chứng
- **Build Nakama**: `npm --prefix server/nakama run build`.
- **Migration v2**: chạy tường minh (operator-only):
  ```bash
  node server/tools/migrate_spirit_roots_v2.js
  ```
  Script chạy `server/tools/refactor_spirit_root_templates.sql`, tách 30 cấp từ `server/data/spirit_roots.json` vào `game_spirit_root_level_templates` và chuyển 5 hệ gốc sang `spirit_root_save_v2`.
- **Web Client**: `npm --prefix web_client run typecheck && npm --prefix web_client run lint && npm --prefix web_client run build`.
- **Tests cũ C273**: `node server/tests/test_spirit_roots.cjs` (PostgreSQL disposable port `55473`), `client/tests/TestSpiritRoots.tscn`, `client/tests/TestElementCombatRuntime.tscn`.

Xem thêm [contract C273](contracts/C273_SPIRIT_ROOT_MANAGEMENT.md).
