# C277 — Đầu vào settlement đóng băng

Version: 1.10.0 | Ngày: 2026-11-18 | Trạng thái: IN_PROGRESS

Phạm vi: các hàm nội bộ đã có cho campaign. RPC công khai chưa chuyển sang
transaction match_session. Đây không phải hướng dẫn bật flag production.

## Durable submitted report (server v1.85)

Report canonical được giữ cùng settlement và hash, immutable sau khi ghi; legacy
thiếu body vẫn thể hiện thiếu, không dựng lại từ hash. Report là input đã báo,
không phải sự thật combat; verdict/result server tách riêng. [Cơ chế và giới hạn](C277_SUBMITTED_REPORT.md).

## Atomic settlement source progress trước đó (server v1.84)

Private commit helper đã ghép event plans với assets/session/ledger/receipt và
DB-clock window fence sau asset writes. Public routing, start progress, các writer
pouch có tiêu hao và durable source/config history còn mở. [Cơ chế hiện tại](C277_EVENT_PROGRESS.md).

## Actual settlement preparation trước đó (server v1.83)

Helper economyCampaignPrepareSettlement đã ghép owned session/receipt lookup với
planner nghiệp vụ thật và admission bốn CAS write. Native win/empty-pouch case
đã kiểm rollback, frozen gold/ticket/stack, 12 request đồng thời và receipt sau khi
mất config/run/pouch hiện tại. Chưa ghép source progress, authorize sanity verdict
hoặc public routing; các mode/loadout/level-up và character scope còn phải mở rộng.
[Cơ chế, bằng chứng và phạm vi](C277_BUSINESS_SETTLEMENT.md).

## Cơ chế hiện tại

`awardStageProgression` gọi `prepareStageSettlement`, ghi bundle CAS gồm profile,
hero, inventory và run, rồi mới phát progress và cập nhật leaderboard. Chuẩn bị
không ghi Storage; lỗi commit không chạy các side effect sau commit. Đường public
hiện tại vẫn đọc policy hiện hành và chưa đạt bảo đảm session/ledger tầng A.

Hàm nội bộ nhận thêm ba tham số sau payload:

```text
prepareStageSettlement(ctx, nk, payload,
    snapshot.reward_rules, snapshot.equipment_inputs, snapshot.hero_inputs,
    snapshot.settlement_inputs, snapshot.law_inputs)
```

Snapshot mới dùng v3; v1/v2 đọc nguyên trạng, không tự tạo settlement_inputs.
Client read model cần v1.11 để nhận v3; khả năng đọc v2 được giữ.
Chỉ adapter server đã admit session mới được truyền các khối này. Không lấy
chúng từ request client. Khi có equipment hoặc hero input thì reward input cũng
phải có; các reader kiểm schema và bound trước khi dùng.

| Đầu vào | Hành vi đã có | Phạm vi còn thiếu |
| --- | --- | --- |
| reward_rules | Grade, hệ số/trần EXP, thời gian tối thiểu, training, loot, xác suất vé theo snapshot; không đọc lại reward catalog/release | Báo cáo client vẫn chỉ là dữ liệu khai báo; chưa có đầy đủ envelope/award authorization |
| equipment_inputs | So projection run bất biến và instance hiện tại; trừ chi phí battle vào độ bền còn lại sau cast; giữ mặc định 0 | Cast/item writers, session transaction và side effect nguồn chưa ghép đầy đủ |
| hero_inputs | Trần cấp, bảng EXP và attributes/level_up_stats theo snapshot qua hàm growth hiện có | Roadmap unlock và public settlement/source progress chưa ghép đầy đủ |

## Boost và hồi stamina trong snapshot v3

settlement_inputs chụp hai giới hạn stamina từ cùng release SQL với reward rules,
và hai trạng thái boost EXP/Gold từ profile có CAS. Boost chỉ dùng được ngoài
combat theo item writer hiện tại. Settlement kiểm raw state còn khớp, rồi đánh
giá expiry tại một mốc server khi lập plan; không coi boost còn hiệu lực suốt
trận chỉ vì nó có lúc bắt đầu. Thay state giữa trận bị chặn thay vì nhận policy
mới không có trong session.

Hồi stamina khi lên cấp dùng thanh hoạt động/kho đã chụp, không đọc release mới.
Phần stamina vượt thanh hoạt động nhưng còn trong kho được giữ. State hiện tại
vượt kho snapshot bị từ chối, không âm thầm cắt giảm. Từ v1.76, SQL kiểm boost theo clock_timestamp trước core và sau toàn bộ khóa/ghi
tài sản, đồng thời kiểm expiry phiên trước ghi terminal. Plan cũ qua expiry bị
rollback toàn bộ; adapter phải lookup receipt rồi lập lại plan. Điểm kiểm cuối
là thời điểm authorize trong transaction ngắn, không phải lời hứa về thời gian
WAL flush vật lý. Receipt đã commit được replay trước mọi kiểm expiry mới.
Public routing và source progress nguyên tử vẫn chưa hoàn tất.

## Cultivation và Pháp Tắc

Từ v1.77, hai đường reconcile Pháp Tắc trong cultivation/level unlock dùng
unlock_level và max_level đã có ở law_inputs qua view Nakama riêng. Không lưu
thêm bản sao toàn bộ bảng Pháp Tắc. Các RPC thường tiếp tục đọc cấu hình đầy đủ;
view đóng băng chỉ được tạo trong adapter settlement nội bộ đã admit input.
Profile version và user level đầu trận của law/hero phải khớp nhau.

State talent/cultivation phải đã reconcile trước khi vào đường này. Thiếu hoặc
sai talent, affinities, attempts/count state, tribulation đang active và state
Pháp Tắc bị lùi level/revision đều bị chặn trước mutation; không roll lại talent
legacy lúc settlement. Law state thiếu chỉ được khởi tạo miễn phí theo quy tắc
hiện có nếu snapshot ban đầu cũng chưa có state. Existing preview đã roll giữ
nguyên, chạm milestone mới chỉ roll một lần trong plan.

Cơ chế preview/attempt/roll vẫn là policy cultivation cố định hiện có của
campaign-v3; không sửa cùng phiên bản để đổi cách xử lý phiên đã cấp. Roadmap
arc/stage và full native business settlement chưa được nghiệm thu. Kiểm thử Node
mới chạy cultivation thật nhưng vẫn cô lập roadmap completion và item grants.

## Roadmap đóng băng và chi phí dữ liệu

Settlement policy v2 chụp danh sách arc/stage/level trong cùng SQL với các khối
khác. View Nakama phục vụ các truy vấn unlock hiện có từ danh sách này; truy vấn
roadmap lạ, kể cả khác hoa/thường, bị chặn thay vì đọc catalog hiện tại. Profile
completion vẫn lấy từ CAS state hiện tại. Reader giữ policy v1 nguyên trạng,
không tạo roadmap thay thế; full routing mới phải dùng policy v2 đã admit.
Client v1.12 hỗ trợ cả hai phiên bản policy.

Khối có giới hạn 128 arc, 2048 stage, 6144 level và 192 KiB, đồng thời toàn
snapshot mới vẫn bị chặn ở 256 KiB. Các thứ tự arc/stage nhập nhằng, trùng ID và
tham chiếu hỏng bị từ chối; ngưỡng level 0 của tutorial được giữ.

Probe seed hiện có (8 arc, 73 stage, 215 level) đo 24.808 byte JSONB value cho
roadmap. Với giả định 100.000 phiên/ngày, bản sao riêng mỗi phiên tương đương
2,31 GiB/ngày trước compression và các block/index/WAL/backup khác. Đây không
phải số đo đĩa/TOAST hoặc tải production. Xem báo cáo C277_ROADMAP_SIZE_PROBE.json.
Shared immutable catalog/ref với hash và retention an toàn là việc cần làm
trước public rollout; PASS chức năng không chứng nhận chi phí lưu dài hạn.

## Lưu roadmap dùng chung (server v1.80)

Phiên mới lưu policy v3 nội bộ với hash tham chiếu catalog bất biến và FK;
start/retry, settlement preparation và resume hydrate về policy v2 inline trước
khi reader/client sử dụng. Phiên cũ không bị viết lại. Catalog và phiên mới cùng
transaction; không có GC hoặc cleanup catalog. Xem [cơ chế và phục hồi](C277_ROADMAP_STORAGE.md)
và [bằng chứng tích hợp](reports/C277_ROADMAP_STORAGE_ACCEPTANCE.json).
Probe roadmap-only trên 1.000 dòng đo heap/TOAST/index giảm khoảng 87% khi cộng
cả catalog; chưa chứng minh dung lượng toàn phiên, WAL/backup hoặc tải production.
Các ước tính JSONB logic ở trên giữ làm bằng chứng lịch sử, không coi là đĩa thực.

## Growth và state hiện tại

`economyCampaignGrowthScope` tạo view Nakama riêng, không sửa instance gốc.
Hook `__readPersistentLeveling` dùng curve đã chụp. Truy vấn attributes của hero
được bind đúng hero ID và trả bản sao mới mỗi lần để không nhân growth chồng lên
base đã tính. Các truy vấn khác vẫn đi qua Nakama scope gốc.

Settlement dùng số dư/cấp/EXP hiện tại có CAS; không thay bằng số dư đầu trận.
State phải là số nguyên an toàn, nằm trong cap snapshot và không thấp hơn cấp
đầu trận. Profile phải có progression_version đã reconcile. State không tương
thích bị chặn, không âm thầm hạ cấp hoặc chạy migration legacy bằng rule cũ.
Không giữ nguyên phiên qua server reset/generation bằng cách bỏ kiểm scope.

## Đầu vào cấp item coherent (server v1.82 / client v1.13)

Snapshot mới có reward_rules v2, chụp grant_inputs trong cùng SQL với loot/release;
full reader và client kiểm binding, planner tự lấy block đã lưu. Reward v1 không
được tự bù từ cấu hình hiện tại rồi coi là đã đóng băng. Native kiểm catalog drift,
start/resume và helper thật; full business settlement native và public cutover còn
mở. [Cơ chế và bằng chứng hiện tại](C277_GRANT_INPUTS.md).

## Nền đầu vào cấp item trước đó (server v1.81)

Đã có scope định nghĩa stackable/max_stack bất biến và tham số grant nội bộ cho
planner, dùng chính serverGrantInventoryItem hiện có. Test Node mới chạy helper
thật, không stub item grant; native helper kiểm JSONB và chặn đọc game_items live.
Chưa chụp/lưu block vào snapshot coherent hoặc nối settlement phiên thực tế, nên
item-grant vẫn là việc còn thiếu trước cutover. [Cơ chế và thứ tự ghép](C277_GRANT_INPUTS.md).

## Thứ tự tích hợp còn phải hoàn tất

1. Lookup receipt theo owner/scope/run/report trước mọi lập thưởng hoặc RNG.
2. Admit snapshot phiên bền vững và bind các policy còn thiếu, gồm hành vi boost
   đã được server cho phép trong trận; không đơn giản bỏ các thay đổi hợp lệ đó.
3. Kiểm run hiện tại, pouch, expiry, hero và state. Tạo plan bằng đầu vào server.
4. Ghép profile/hero/inventory/run, marker nguồn, operation/ledger, receipt và
   verdict vào cùng transaction settlement. Không ghi progress rời sau commit
   rồi coi là nguyên tử. Giữ thứ tự khóa marker/assets/session nhất quán.
5. Chỉ sau commit mới phát projection best-effort hoặc leaderboard refresh.
   Retry phải trả receipt cũ, không roll lại loot hoặc phát progress lần nữa.
6. Nghiệm thu handler thật qua Nakama/SDK, race expiry/settlement, crash/CAS,
   config drift và server scope. Client không tự cấp thưởng khi chưa rõ kết quả.

Rejected settlement phải kết thúc phiên mà không đổi tài sản. Không tái sử dụng
plan accepted rồi chỉ đổi nhãn verdict. Các writer quảng cáo nhân thưởng và các
mode khác vẫn phải được rà riêng theo G1/G2.

## Bằng chứng và giới hạn

Các suite Node thực thi business planner thật nhưng cô lập những catalog không
thuộc phạm vi test. Native đã kiểm thêm core win/empty-pouch settlement với planner thật, rollback và
receipt; không suy ra mọi mode/loadout/level-up hoặc public routing đã nghiệm thu. Báo cáo nghiệm thu hiện tại
được liên kết trong implementation checklist; kiểm status và source hash trước
khi dùng. Build/static không chứng minh SLO, tải mobile, retention hoặc cutover.

## Lưu ý vận hành chưa nghiệm thu

Nakama SQL logger nội bộ vẫn có thể ghi query arguments khi SQL lỗi. Runtime
redaction response không tự che được logger đó; G4 vẫn cần xử lý và đo byte/error
trước rollout. Không suy ra tải, retention hoặc khả năng bảo vệ payload từ các
kiểm thử transaction cô lập.
