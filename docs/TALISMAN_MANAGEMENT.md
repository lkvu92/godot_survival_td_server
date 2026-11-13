# Quản lý Pháp Bảo (v2 Template-driven)

Trang admin: `/dashboard/talismans`.
Chỉ quản trị viên cấu hình (`isConfigAdmin`) được dùng RPC quản trị.

## Kiến trúc Master Data + Bảng Cấp Độ Dùng Chung
Mỗi Pháp Bảo chỉ lưu thông tin gốc & đường tăng trưởng tuyến tính (`game_talismans`), tách riêng hoàn toàn khỏi bảng chi phí đột phá theo cấp dùng chung (`game_talisman_level_templates`):

1. **Master Data Pháp Bảo (`game_talismans`)**:
   - Định danh & hiển thị: `id`, `item_id`, `display_name`, `tier`, `quality` (`low` | `mid` | `high` | `ancient` | `law`), `type` (`attack` | `defense` | `speed` | `spirit` | `magic`), `element` (`metal` | `wood` | `water` | `fire` | `earth` | `none`), `description`, `sort_order`, `max_level` (`1..100`), `active`.
   - Kỹ năng gắn kèm: `skill_id`, `skill_name`, `skill_description`.
   - Độ bền & Tiêu hao chiến đấu: `max_battle_uses`, `durability_cost_per_cast`, `durability_cost_per_battle`, `repair_cost_per_point`, `severe_repair_item_id`, `severe_repair_item_quantity`.
   - Chỉ số động: `base_stats` (cấp 1) và `stat_growth` (tăng mỗi cấp). Ở runtime và màn xem trước, giá trị tại cấp `L` được tính theo `base_stats[code] + (L - 1) * stat_growth[code]`.
2. **Bảng Cấp Độ Dùng Chung (`game_talisman_level_templates`)**:
   - Lưu cấu hình chung theo từng cấp (`1..100`): `gold_cost`, `success_rate_bps` (`0..10000`), và `materials`.
   - Nguyên liệu hỗ trợ placeholder `{fragment}` — khi đọc cho từng pháp bảo cụ thể, `{fragment}` tự động ánh xạ thành `talisman_fragment_<talisman_id>`.

## RPC Backend
- `admin_talisman_list` / `admin_talisman_get` / `admin_talisman_save` / `admin_talisman_delete`
- `admin_talisman_material_list`
- `admin_talisman_level_template_list`
- `admin_talisman_level_template_save`
- `get_talisman_upgrade_state` (Client lấy cấu hình Pháp Bảo & bảng cấp độ từ server)

## Hướng Dẫn Sử Dụng Dashboard (`/dashboard/talismans`)
- **Tab 1 — Danh Mục Pháp Bảo**:
  - Tìm kiếm, chọn Pháp Bảo hoặc tạo mới.
  - Chỉnh thông tin cơ bản, kỹ năng, thông số độ bền/sửa chữa, `base_stats` & `stat_growth`.
  - Bảng **Xem Trước 30 Cấp Độ Dynamic** hiển thị ngay chi phí vàng, tỷ lệ, nguyên liệu (đã quy đổi `{fragment}`) và tổng chỉ số theo từng cấp.
- **Tab 2 — Lộ Trình Cấp Độ Chung**:
  - Chỉnh thủ công từng cấp: Vàng đột phá, Tỷ lệ thành công (`%`), gắn nhanh `+ Mảnh {fragment}` hoặc chọn khoáng thạch (`iron_low`, `iron_medium`, `iron_high`...) từ `ItemSelectDialog`.
  - **Nhập Nhanh Công Thức (`x`)**: bấm **Nhập Nhanh Công Thức (x)** để mở `LevelFormulaDialog` (`web_client/src/components/share/LevelFormulaDialog.tsx`), nhập công thức theo `x = level` cho Vàng, Tỷ lệ `%` và số lượng từng nguyên liệu (`{fragment}`, `iron_low`, `iron_medium`, `iron_high`), xem trước rồi bấm Áp dụng và Lưu toàn bộ.

## Migration & Lưu Ý
- Schema & PL/pgSQL: [refactor_talisman_templates.sql](../tools/refactor_talisman_templates.sql) (`talisman_save_v2`).
- Script migrate dữ liệu: `node server/tools/migrate_talismans_v2.js`.
- Tham khảo cân bằng skill & tiêu hao trận đấu tại [C015](contracts/C015_TALISMAN_EQUIPMENT_SYSTEM.md) và [C230](contracts/C230_MID_TIER_TALISMAN_SKILLS.md).
