# C294 — Arc7 Vạn Yêu Cổ Lĩnh

2026-12-05 · v0.2.0 · Technical implementation PASS, chưa publish.

Triển khai18 thiết kế Epic/Legend cho9 loài bằng86 payload fixed-element,10 stage/200 wave/2546 entry. Chỉ thêm loadout mode trong encounter Arc7; giữ Normal, level/growth/count/EXP/spawn timing/phân bố hệ của target và các arc khác.

## Runtime và boss

Server authoring: `tools/arc7_mode_skills.cjs` → `data/c294_arc7_mode_skills.json`; schema7 được nhận qua authenticated framework snapshot hiện có. Client `Arc7ModeCombat/Action/Triggers/Schema` tái sử dụng lifecycle/nguồn C240/sweep/transactional restore Arc5 và grouped phase interruption Arc6. Không có gameplay fallback local.

Creep đếm chiêu C01/C03/C04/C05/C06/C07 thực sự hoàn tất. Long Báo bước ngang vật lý0.4s trước khi khóa hướng dash; Long Tê giảm20% damage trực tiếp mặt trước trong windup, có cửa mất DEF sau húc hụt. Lion buff lấy strongest positive modifier và có cửa mệt; bloodline có sẵn chờ2s, once không rearm. Tán Cốt loại nạn nhân vừa trúng đạn chính. Vũng độc giữ nguồn sau chết và bốn tick riêng, không thêm poison bám người.

Bạch Hổ Epic chỉ nối sau B03; Legend chỉ nhận sau B04 đầu tiên hoàn tất còn sống. Chu Tước Epic giữ anchor từ Z02 release rồi phát sau completion; Legend HP35% trước lần chết đầu với sweep/rain/domain, cap một hit rain và bốn tick domain. Phase spent tồn tại qua save/restore/heal/rebirth; CC bỏ step hiện tại và tiếp tục sau hồi sức, không replay. Lần chết đầu hủy phase và chặn tái nhận, không cấp/reset hồi sinh. Missing native parent hoặc sai hệ chính bị chặn ở admission.

VFX dùng atlas Arc7 hiện hành và hai mark N12/N13 độc lập400px RGBA. Marker bị xóa khi release/cancel; đã bổ sung regression qua nhiều frame cho tham chiếu marker đã giải phóng. Shared Arc5 projectile TTL được chặn không vượt TTL authored khi frame dài, để snapshot restore hợp lệ.

## Kiểm chứng

|Phạm vi|Kết quả|
|---|---|
|Authoring/schema server|86 payload hợp lệ; malformed geometry/element/target/mode bị chặn; generated seed khớp authoring|
|Core|516 mốc restore cho86 payload; phase CC skip/no replay; native counter; bloodline preactivated/once|
|Effects|86 payload cast/hit/source/restore; guard front/back/DoT, miss DEF window, hunt/exhaustion, main-victim exclusion, pool sau chết, phase sau first death|
|Admission|30 plans,7638 individuals,27 species/mode setup,876 dual-element; Normal equality, primary element và missing B03 rejection|
|Native scheduler probe|Đủ18 recipe qua9 loài, điều khiển range/HP/bloodline; có Tiger/Vermilion native completion|
|Full wave|30/30 trận,600 wave; source fingerprint không đổi; không lỗi runtime hoặc thiếu warning trong lượt cuối|
|VFX|9 sheet tái sử dụng,2 static marks RGBA400px, zero alpha1–5; atlas instantiate + lifecycle + Vulkan controlled render|
|Hồi quy|Arc1 chín case, Arc2/3 tám case mỗi arc, Arc5/6 runners, Arc4 effects/guard;2534 shared damage checks|
|Build/static|Nakama runtime packaging, client static và server static PASS|
|Local rehearsal|2632 thay đổi:86 skill +2546 entry; stale CAS, publish/readback/inverse/rollback PASS, outer transaction rollback|

Target audit/rehearsal dùng revision67668/release49; plan SHA `e03c7d84704a2c1d915feb5e3b76b06a030b997b68b8ad41a3f548f176e13fb2`. Không commit install/catalog/production hoặc ghi player/reward. Thay đổi target về sau cần audit/CAS mới.

Artifact: [verification.json](../../../output/skill-vfx/arc7/verification.json), [VFX mapping và preview](../../../output/skill-vfx/arc7/README.md). Logs workspace `tmp/c294-*`.

## Giới hạn bàn giao

Fixture600 wave dùng hero bất tử/kite, không phải nghiệm thu cân bằng mortal. Preview là bố cục kiểm soát để xem atlas/hình học/alpha; không chứng minh độ đọc rõ trong combat đông hay hiệu năng thiết bị. Còn authenticated deployment/readback/smoke test, live visual/device review và balance. Contract giữ `IN_PROGRESS`.
