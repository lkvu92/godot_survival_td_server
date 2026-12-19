# C362 — EXP Chiến dịch theo 10 Arc

Version 1.0.0. Status ACTIVE. Updated 2026-12-19.

## Changelog

| Version | Change |
|---|---|
| 1.0.0 | Tăng EXP theo thứ tự 10 Arc, giữ bảng EXP lên cấp và hệ số độ khó hiệu lực |

EXP trận thắng được tính từ tổng EXP wave thực tế, nhân `game_stages.exp_weight`, nhân `game_stage_levels.exp_multiplier`, cộng thưởng vượt ải lần đầu, sau đó áp gameplay boost và hệ số EXP của server theo quy tắc làm tròn hiện hành. Trận đang chạy dùng reward snapshot lúc bắt đầu trận. Càn quét dùng cùng `exp_weight` từ catalog và cùng bảng EXP lên cấp User, Hero. Thua hoặc bỏ trận không nhận EXP.

`exp_weight` theo `campaign_arc_order` 1–10 lần lượt là `1.0000, 1.1889, 1.3778, 1.5667, 1.7556, 1.9444, 2.1333, 2.3222, 2.5111, 2.7000`. `exp_multiplier` Normal/Epic/Legend giữ `1.0/1.5/2.25`. `persistent_leveling.user_exp_required` giữ nguyên. Arc 0 giữ quy tắc EXP bằng 0. Các RPC và payload hiện có không đổi.

Kế hoạch mô phỏng chuẩn dùng 249 Thể Lực/ngày, 16 giờ thu hồi hữu hiệu, 3 quảng cáo, bình quân nhiệm vụ tuần và điểm danh. Cấp User tăng sẽ nạp thanh Thể Lực lên ít nhất 30. Mô phỏng seed có nạp Thể Lực theo giờ cho mốc Lv.99 ngày 357 nếu thắng liên tục và Đột Phá thành công ngay. Đây là kịch bản cân bằng, không phải cam kết phần trăm người chơi. Trận đang chạy trước publish giữ snapshot cũ. Rollback catalog chỉ ảnh hưởng trận bắt đầu sau rollback.

Nguồn tác giả gồm `stages.json`, `c287_ma_uyen_authoring.json`, `c301_thien_ma_authoring.json`. Migration `362_arc_exp_progression.sql` cập nhật catalog DB. Seed `stage_levels.json` được đồng bộ với hệ số độ khó đang có trên server để tránh publish lại sai thưởng.
