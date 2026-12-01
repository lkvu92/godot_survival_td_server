# C277 — Sửa các lỗi phát hiện khi kiểm tra ngày 25/11/2026

> **Đã bị thay thế về resume:** người dùng xác nhận thoát trận là kết thúc.
> Resume/checkpoint gameplay là phần triển khai sai yêu cầu, đã gỡ tuyến client
> và chặn RPC. Các bằng chứng phục hồi bên dưới chỉ là lịch sử thử nghiệm;
> không dùng chúng làm tính năng, backlog hay điều kiện nghiệm thu hiện hành.
> Receipt và đối soát tài chính vẫn được giữ. Contract hiện hành: server 1.155.0,
> client 1.30.0. Không hồi sinh trận nhiều người hoặc event đã kết thúc.

Phạm vi: mã nguồn và kiểm thử trên DB/cụm clone cô lập của dev local. Owner: người dùng.
Không chạy migration hoặc restart sv1/sv2 dùng chung trong đợt sửa này.
Contract server `1.154.0`, client `1.29.0`; trạng thái tổng thể vẫn `IN_PROGRESS`.

| Lỗi | Thay đổi | Bằng chứng |
| --- | --- | --- |
| Checkpoint tin chỉ số client | RPC chỉ nhận schema ngữ nghĩa v2. Server dựng lại chỉ số từ hero/equipment/law đã đóng băng và lịch sử lựa chọn hợp lệ; chặn attributes/max_hp/cooldowns/effect payload tự khai. Binding run/stage/difficulty/hero, ngân sách level, số lượt chọn và counter được kiểm tra. | `test_c277_checkpoint_projection.cjs`, kiểm thử HTTP clone, SQL boundary/privilege test. |
| Relogin chưa nối tới gameplay | `load_profile` giữ header cùng account/server epochs trong bộ nhớ; GameState → resume RPC → GameplayLoading → Main. Kiểm tra context sau các await; dữ liệu chỉ được chuyển vào loading một lần. Main phục hồi Player/CardManager và dựng lại wave bằng catalog server. | Godot `TestMatchSessionClient` và `TestC277RecoveryFlow`, có chạy Main/Player/WaveManager với projection lấy từ RPC thật trên clone. |
| Mail/gift mutation và audit tách transaction | `commit_admin_storage` thực hiện CAS Storage, audit bắt buộc và receipt trong cùng giao dịch PostgreSQL. Retry cùng intent trả kết quả cũ; intent khác bị từ chối. Push mail chỉ gửi sau commit. | SQL fault injection tại audit sau Storage write: cả mutation, marker, audit, receipt đều rollback cho **cả hai** action. |
| Receipt lịch sử không đọc được sau link | Truy vấn session/start/settlement/evidence nhận owner alias; operation key và receipt dùng owner gốc. Không sửa chủ sở hữu trên lịch sử bất biến. | SQL replay start và settlement dưới owner mới, từ chối report khác và account ngoài alias. |
| Retire tin JSON PASS hoặc bỏ sàn tuổi | Bỏ `--restore-drill-report` và age bypass khỏi CLI xóa. Cả hai mutation entry kiểm tra sàn 60 ngày bằng giờ UTC của DB. Mỗi tuần phải backup binary, fsync, restore vào bảng tạm và so checksum toàn hàng dưới lock trước DROP; giữ backup/manifest. | CLI negative tests, DB-clock floor tests, diễn tập PostgreSQL + S3 local thật trên DB mới cô lập. |

## Giao thức checkpoint hiện tại

Request `save_match_checkpoint` vẫn có `match_session_id`, `request_id`, `expected_revision`,
`state`; SDK được phép bổ sung `app_version/config_version/server_id/generation`.
`state` v2 chỉ gồm:

- `run_id`, `stage_id`, `difficulty_id`, `wave_index`;
- `killed_enemy_count`, `killed_enemy_base_exp`, `enemy_gold_gained`;
- `player: {hero_id, hero_level, hero_exp, hp_ratio}`;
- `choices: [{level, kind: skill|support, id}]`;
- `wave_capture: {counters, game_ms}` cho các wave đã hoàn tất; `{}` ở wave đầu.

Không nhận chỉ số tính sẵn, định nghĩa quái, hiệu ứng thẻ, timer hay tồn kho từ checkpoint.
Catalog thẻ bất biến được chia sẻ bằng SHA-256, không chép toàn bộ thẻ vào mỗi session.
Hero attributes gốc lấy từ Storage do server quản lý tại lúc bắt đầu trận; nếu chưa có,
server dựng từ hero definition và persistent level trong snapshot.

Kết quả đã dựng có `projection: server-derived-v1`. Marker này **chưa đủ** để được tin:
resume còn yêu cầu revision có receipt trong `match_checkpoint_intent`, vì endpoint cũ
từng cho phép lưu JSON tùy ý. Checkpoint cũ không có bằng chứng validation bị chặn,
không được tự nâng cấp thành dữ liệu tin cậy. Session cũ không có policy cũng bị chặn.

Retry giữ nguyên request ID, revision và state trong bộ nhớ đến khi nhận kết quả.
Receipt kiểm tra intent gốc trước khi đọc lại pouch; không đổi payload khi chỉ mất phản hồi.
Trước resume, journal vật phẩm chỉ được gửi lên server để đối soát consumption với
`close: false`; không đóng/refund/forfeit pouch. Projection dùng số lượng và cast sequence
mới nhất trên server, kể cả vật phẩm đã dùng sau checkpoint gần nhất.

## Giới hạn phục hồi và các mục vẫn mở

Checkpoint được lấy tại **đầu wave**, khi không còn quái và không có consumable effect/shield
đang hoạt động. Khi phục hồi, wave đó bắt đầu lại bằng dữ liệu server; cooldown dùng lại
thời gian cấu hình đầy đủ, lượt chọn chưa dùng được tạo lại từ catalog. Không phục hồi vị trí,
HP từng quái hay timer giữa wave. Nếu chưa có checkpoint, server dựng trạng thái bắt đầu
trận từ snapshot. Release/config không còn khớp thì client chặn thay vì dùng cấu hình khác.

Đây là biện pháp loại bỏ nguồn chỉ số không tin cậy, **chưa hoàn tất yêu cầu R2 về phục hồi
nguyên trạng giữa wave**. Lựa chọn được kiểm tra tính hợp lệ/ngân sách; checkpoint không
chứng minh toàn bộ combat hoặc việc một thẻ cụ thể đã xuất hiện trong random offer.
Chưa nghiệm thu GUI relogin/mất mạng bằng thao tác người chơi. R3 theo từng mode, HTTP
account-link đầy đủ, rollout sv1/sv2, soak 100 CCU dài hạn và quan sát 2–4 tuần vẫn mở.

## Triển khai trên dev dùng chung

Phải giữ backup DB đã restore thử và bản runtime trước rollout; drain/stop writer theo
quy trình C274, rồi áp migration trước runtime mới:

1. `277_review_session_replay.sql` (cần `277_account_link_transfer.sql`).
2. `277_admin_storage_atomic.sql` (cần các migration admin audit hiện hữu).
3. `277_checkpoint_validation.sql` (cần checkpoint và snapshot pack hiện hữu).
4. Áp lại `277_runtime_role.sql` cho `ttl_game_runtime`: chỉ cấp validated entry,
   **không** cấp lại `save_match_checkpoint` thô.
5. Khởi động runtime mới, kiểm health/readiness và quyền DB, rồi resume discovery/writer.

`logging_dev_prepare.py` là bootstrap có guard scope rỗng; không dùng để bỏ guard trên DB
đã cutover. Thứ tự trên cũng đã được chạy trong clone 2 node. Không thay đổi các cờ cleanup,
sanity reject hoặc cutover của môi trường dùng chung trong đợt kiểm thử này.

Báo cáo: [SQL](reports/C277_REVIEW_SQL_20261125.json),
[HTTP clone](reports/C277_REVIEW_HTTP_20261125.json),
[retention](reports/C277_REVIEW_RETENTION_DRILL_20261125.json),
[tổng hợp kiểm thử](reports/C277_REVIEW_FIX_ACCEPTANCE_20261125.json).

Godot admission: **136 checks**. Component recovery đã chạy cả đầu trận và đầu
wave 2, gồm counter wave trước, cooldown đọc từ `stats`, quyền mở skill và growth
đóng băng cho lần lên level kế tiếp. Đây là scene headless với SDK giả lập và
projection/canonical wave lấy từ RPC clone; không thay thế nghiệm thu GUI.

Lệnh tái kiểm trên clone: `tools/logging_virtual_user_sim.py --scenario lifecycle
--spawn-clone --users 2 --nodes 2 --rounds 1 --output tmp/C277_REVIEW_HTTP_20261125.json`.
Runner `tests/run_c277_review_godot.py` nhận `--godot`, `--fixture`, `--output`,
tạo user-data tạm cô lập, chạy Reader và RecoveryFlow, và chặn kết quả có lỗi/cảnh báo.
