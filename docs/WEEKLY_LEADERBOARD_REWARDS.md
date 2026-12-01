# Thưởng xếp hạng tuần

Triển khai theo [C135](contracts/C135_WEEKLY_LEADERBOARD_REWARDS.md). Cấu hình phần thưởng được quản lý độc lập trong bảng PostgreSQL `leaderboard_reward_lists` (tách hoàn toàn khỏi `remote_config_settings` / `remote_config_releases`) và quản trị trực tiếp trên Web Admin tại `/dashboard/leaderboards`. File mẫu tham chiếu mặc định: [leaderboard_rewards.json](../data/leaderboard_rewards.json).

## Quy tắc

- Hỗ trợ cấu hình giải thưởng cho 6 bảng: Tu vi (`cultivation_realm`), Lịch duyệt (`campaign_stage`), Chiến lực (`combat_power`), Đợt quái cao nhất (`best_wave`), Trảm yêu nhiều nhất (`most_kills`), Tổng thắng trận (`total_wins`). Hiện tại gameplay sync định kỳ ghi nhận 3 bảng đầu (`cultivation_realm`, `campaign_stage`, `combat_power`).
- Mỗi bảng trên từng máy chủ (`server_id` cụ thể hoặc `__global__` mặc định toàn cụm) có thể tạo nhiều danh sách thưởng (`reward list`) với mốc thời gian hiệu lực `active_date` (UTC).
- **Quy tắc áp dụng giải**: Chỉ xét các danh sách có `enabled = TRUE` và `active_date < clock_timestamp()`. Ưu tiên danh sách riêng của `server_id`, nếu không có thì fallback về `__global__`; trong cùng phạm vi, lấy danh sách có `active_date` lớn nhất (gần hiện tại nhất).
- Tuần bắt đầu thứ Hai 00:00 UTC, tương đương 07:00 Việt Nam; thời điểm kết thúc thuộc tuần mới.
- Xếp theo điểm thành tích hiện có được server ghi nhận trong tuần. Không trừ hay reset cấp độ, chiến dịch hoặc lực chiến của nhân vật. Các bảng tích lũy hiện tại vẫn giữ riêng; dialog thưởng hiển thị hạng tuần.
- Cần đăng nhập/tải hồ sơ hoặc có cập nhật gameplay hợp lệ trong tuần. Backfill khi server khởi động không tự đưa tài khoản không hoạt động vào kỳ thưởng.
- Hòa điểm: thời điểm server ghi nhận mức điểm đó trong tuần sớm hơn đứng trước; nếu vẫn trùng, dùng ID tài khoản. Tải lại cùng điểm không đổi thời điểm này.
- Thưởng cộng dồn các bảng. Không có EXP hoặc tăng chỉ số vĩnh viễn trực tiếp.
- Kết quả và phần thưởng được chốt cố định. Mảnh pháp bảo được chọn một loại khi chốt, toàn bộ số mảnh cùng loại; nhận lại yêu cầu không quay lại vật phẩm.
- Nhận trong số ngày `claim_days` (mặc định 30 ngày) từ giờ chốt. Thời gian bảo trì không kéo dài hạn. Tài khoản offline giữ quyền nhận; nhận trong dialog **Thưởng tuần** của từng tab hoặc Hộp thư.
- Sau liên kết tài khoản, giữ quyền thưởng của hồ sơ được chọn. Quyền chưa nhận của hồ sơ bị lưu trữ không chuyển sang; tài khoản đó bị chặn nhận tiếp. Thưởng đã nhận nằm trong tài nguyên của hồ sơ theo quy tắc chọn tiến trình hiện có.

## Bảng mặc định

Gem và Vàng áp dụng cho **mỗi bảng**. Vật phẩm chỉ thuộc hạng mục tương ứng.

| Hạng | Gem | Vàng | Tu vi: Bùa ngộ đạo | Lịch duyệt: Mảnh pháp bảo Hạ phẩm | Chiến lực: Bùa cường hóa |
|---|---:|---:|---:|---:|---:|
| 1 | 300 | 100.000 | 3 | 15 | 3 |
| 2 | 250 | 90.000 | 3 | 12 | 3 |
| 3 | 220 | 80.000 | 2 | 10 | 2 |
| 4 | 200 | 75.000 | 2 | 9 | 2 |
| 5 | 180 | 70.000 | 2 | 8 | 2 |
| 6 | 160 | 65.000 | 2 | 7 | 2 |
| 7 | 140 | 60.000 | 1 | 6 | 1 |
| 8 | 120 | 55.000 | 1 | 5 | 1 |
| 9 | 110 | 50.000 | 1 | 4 | 1 |
| 10 | 100 | 45.000 | 1 | 3 | 1 |
| 11–50 | 80 | 35.000 | 1 | 3 | 1 |
| 51–200 | 50 | 25.000 | 1 | 2 | 1 |
| 201–500 | 30 | 15.000 | 0 | 1 | 0 |

Top 1 cả ba bảng: 900 Gem, 300.000 Vàng, 3 Bùa ngộ đạo, 3 Bùa cường hóa, 15 mảnh Hạ phẩm cùng loại. Ngoài top 500 không có thưởng.

## Cấu trúc bảng `leaderboard_reward_lists`

| Trường | Ý nghĩa |
|---|---|
| `id` | UUID định danh danh sách thưởng |
| `server_id` | `__global__` (mặc định toàn cụm) hoặc `server_id` trong `game_servers` |
| `board_id` | 1 trong 6 board (`cultivation_realm`, `campaign_stage`, `combat_power`, `best_wave`, `most_kills`, `total_wins`) |
| `name`, `description` | Tên và mô tả danh sách giải |
| `active_date` | Thời điểm bắt đầu có hiệu lực (UTC). Chỉ list có `active_date < now()` mới được xét áp dụng |
| `enabled` | Boolean, bật/tắt danh sách thưởng |
| `claim_days` | Hạn nhận kể từ cuối kỳ, số nguyên 1–90; mặc định 30 |
| `tiers` | Mảng `1..50` mốc hạng không chồng lấn (`1 <= from <= to <= 100000`) |
| `tiers[].rewards` | Danh sách `1..12` phần thưởng (`resource`: `gems`/`gold`, `item`, `random_item`) |
| `revision` | Số phiên bản CAS chống ghi đè đồng thời |

Cấu hình thưởng của kỳ tuần được đóng băng vào `weekly_leaderboard_periods.config` / `server_weekly_periods.config` ngay lúc tạo kỳ. Sửa hoặc lên lịch danh sách thưởng mới chỉ áp dụng cho kỳ tiếp theo hoặc từ kỳ mới mở; phần thưởng đã chốt không thay đổi.

## Triển khai và vận hành

1. Build/deploy runtime hỗ trợ C135 v2.0.0. Khi khởi động (`InitModule`), server tự tạo bảng `leaderboard_reward_lists` + `leaderboard_reward_audit` và chạy migration một lần (idempotent) chuyển cấu hình `system.leaderboard_rewards` cũ sang `leaderboard_reward_lists` với `server_id = '__global__'`, đồng thời dọn key cũ khỏi `remote_config_settings`.
2. Quản trị danh sách thưởng qua Web Admin `/dashboard/leaderboards` (chọn server → 6 tab bảng → tạo/nhân bản/bật-tắt/xóa list thưởng → sửa từng mốc hạng và chọn item qua `ItemSelectDialog`). Mọi thao tác được kiểm tra quyền `isConfigAdmin` và ghi nhật ký vào `leaderboard_reward_audit`.
3. Thiết lập tác vụ chạy mỗi phút trên máy chủ:

   ```bash
   python3 -B nakama/weekly_leaderboard_tick.py
   ```

   Môi trường cần `NAKAMA_URL` và `NAKAMA_HTTP_KEY` đang dùng của server. Không đưa key vào dòng lệnh, git hoặc log. Có sẵn mẫu [systemd service](../nakama/scheduler/weekly-leaderboard.service) và [timer](../nakama/scheduler/weekly-leaderboard.timer).
4. Kiểm tra `systemctl list-timers weekly-leaderboard.timer`, log service và nút **Thưởng tuần** trên client.

RPC `weekly_leaderboard_tick` dùng HTTP key của Nakama hoặc session `CONFIG_ADMIN_USER_ID`; session người chơi thường bị từ chối.

Các bảng vận hành:

- `leaderboard_reward_lists`: danh sách giải thưởng theo `(server_id, board_id, active_date)`.
- `leaderboard_reward_audit`: lịch sử tạo/sửa/xóa/nhân bản/migration giải thưởng.
- `weekly_leaderboard_periods` / `server_weekly_periods`: thời gian, trạng thái, phiên bản và JSON cấu hình đóng băng của kỳ.
- `weekly_leaderboard_scores` / `server_weekly_scores`: điểm được server ghi nhận của người hoạt động trong kỳ.
- `weekly_leaderboard_awards` / `server_weekly_awards`: thứ hạng và bộ thưởng đã chốt, hạn nhận.
- Storage `weekly_leaderboard_claims`: dấu đã nhận; lưu nguyên tử cùng tài nguyên và inventory.

## Kiểm thử local

```bash
cd nakama
npm run build
cd ..
node tests/test_weekly_leaderboard_config.cjs
node tests/test_leaderboard_rewards_admin.cjs
python3 -B -m unittest discover -s tests -p test_weekly_scheduler.py
# Chỉ database PostgreSQL dùng thử: đặt SEED_TEST_PSQL và SEED_TEST_PORT.
node tests/test_weekly_leaderboard.cjs
```

Godot: chạy scene `res://tests/TestWeeklyLeaderboard.tscn` để kiểm tra cuộn desktop/mobile, countdown và các trạng thái nhận thưởng. Bộ kiểm thử SQL tạo schema riêng và dọn sau khi chạy; không trỏ vào database thật.
