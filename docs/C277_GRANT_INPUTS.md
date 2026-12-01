# C277 — Đầu vào cấp vật phẩm bất biến

Version: 1.1.0 | Ngày: 2026-11-18 | Trạng thái: IN_PROGRESS

## Đường đã triển khai

`economyCampaignGrantScope(nk, inputs, rewards)` tạo nguồn đọc riêng cho thuật
toán `serverGrantInventoryItem` hiện có. Đầu vào nội bộ có cấu trúc:

```json
{"version":1,"items":[{"id":"campaign_sweep_ticket","stackable":true,"max_stack":999}]}
```

Reader nhận object hoặc JSONB đã vận chuyển, giới hạn 256 KiB, tối đa 1.282
định nghĩa, exact keys, ID duy nhất, boolean và stack limit nguyên an toàn dương.
Danh sách phải khớp đúng hợp của item trong năm bảng loot đã chụp và các vé có
thể được cấp. Không được thiếu định nghĩa hoặc thêm item ngoài reward policy.
Việc kiểm vé dùng nhánh roll thực tế, gồm sai số tổng xác suất được publication
chấp nhận; không suy rằng xác suất khai báo bằng 0 luôn loại bỏ nhánh cuối.

Scope trả row mới cho truy vấn stackable/max_stack của helper. Item không được
bind hoặc truy vấn game_items khác bị chặn, không fallback catalog live. Truy
vấn khác giữ nguyên nguồn Nakama gốc. Map định nghĩa độc lập với input và row
đã trả ra, tránh caller sửa dữ liệu trong các lần đọc sau.

Fragment 1–30 giữ hành vi hiện có: stackable, max_stack 999999. Helper thật vẫn
chia stack, tạo các entry không stack và acquired_at từ server; không tạo một
thuật toán cấp thưởng khác. Scope không cấp quyền tự chọn item/quantity từ client.

`prepareStageSettlement` có tham số cuối `frozenGrantInput` chỉ dùng nội bộ.
Phải đi cùng frozen reward rules hợp lệ, kiểm trước khi lập write plan. Không
truyền tham số này thì đường tương thích cũ giữ nguyên. Payload RPC public không
có quyền bật nó. Chuẩn bị plan không ghi Storage, ledger, progress hay leaderboard.

## Chụp và lưu cùng snapshot (server v1.82 / client v1.13)

Compiler dùng cùng câu SQL coherent để đọc game_items được hai loot table của
stage/difficulty tham chiếu, item mảnh được sinh từ catalog và hai loại vé cố định. Chỉ các định nghĩa thực sự
cần cho reward đã tính được đưa vào grant_inputs; fragment dùng policy builtin
hiện có. Defaults stackable/max_stack được chuẩn hóa theo helper. Thiếu item,
trùng ID hoặc dữ liệu sai bị chặn, không đọc catalog lần hai để bù.

Snapshot giữ outer v3 và settlement policy v2; reward_rules mới là v2, thêm
object grant_inputs. Full server/client reader kiểm bộ item/vé và giới hạn.
Reward v1 cũ đọc nguyên trạng, không tự sinh định nghĩa còn thiếu. Planner tự
chọn grant_inputs của reward v2; override nội bộ khác nội dung bị từ chối.

Block nằm trong JSONB snapshot đã có, đi cùng transaction start, backup và
resume; không cần migration bảng mới. Giới hạn toàn snapshot 256 KiB và reward
128 KiB vẫn áp dụng. Roadmap packing chỉ thay roadmap, giữ nguyên grant block. Fixture native resume cuối có một định nghĩa grant, 93 byte JSONB text; toàn snapshot đã hydrate là 10.106 byte. Đây không phải số đo đĩa, WAL/backup hoặc capacity production.
Triển khai reader client trước khi cho phép server tạo phiên reward v2 cho cohort;
chưa có cutover campaign public hoặc chấp thuận bật flag live ở thay đổi này.

## Còn phải ghép trước cutover

1. Mở rộng native settlement sau core win/empty-pouch case đã PASS (xem C277_BUSINESS_SETTLEMENT.md): config drift/
   xóa item, stack có sẵn, item không stack, fragment, vé, rollback/CAS và replay.
2. Ghép progress nguồn và transaction/session/client public; receipt lookup phải
   đi trước admission/config/RNG cho request đã commit. Đừng lấy block từ client.
3. Chốt cách xử lý phiên reward v1 còn active trước cutover; không diễn giải rằng
   phiên cũ đã có grant definitions khi snapshot không lưu chúng.
4. Đo kích thước snapshot, allocation/CPU, latency, WAL/backup và restore; vẫn phải
   hoàn tất những gate rollout, writer và vận hành còn lại.

Native hiện kiểm compiler, snapshot bền vững/resume và helper grant thực với
catalog drift; chưa thay thế nghiệm thu toàn business settlement native.

## Kiểm chứng

```powershell
npm --prefix nakama run build
node tests/test_logging_campaign_grant_inputs.cjs
```

Suite Node chạy hàm grant và business planner thật, không stub item grant; các
phần cultivation/roadmap chưa thuộc phạm vi test được cô lập rõ ràng. Tám nhóm
kiểm tra planner/helper và bốn nhóm coherent snapshot đã vào static mặc định. Fixture Nakama gọi helper thật qua JSONB với
nguồn live game_items bị chặn; đây là helper native, chưa phải settlement native
đầy đủ. [Bằng chứng và giới hạn](reports/C277_GRANT_SNAPSHOT_ACCEPTANCE.json).
