# C293 — Arc6 Ngũ Tổ Quy Khư

2026-12-05 · v0.2.0 · Technical implementation PASS, chưa publish.

Arc6 bổ sung chiêu Epic/Legend theo encounter, giữ nguyên Normal, level/growth/count/EXP/spawn timing và phân bố hệ của target. Species dùng chung không bị sửa ở các arc khác. Có32 record thiết kế,30 recipe thực thi,138 payload cho16 species/17 presentation,10 stage/200 wave/2546 entry.

## Thay đổi

`tools/arc6_mode_skills.cjs` sinh `data/c293_arc6_mode_skills.json`. Schema6 chứa timeline/geometry/timing/trigger/damage và giới hạn do server sở hữu; không có gameplay fallback từ file local. Client chọn `Arc6ModeCombat` theo schema6, dùng lại lõi Arc5 qua factory hooks giữ nguyên mặc định cũ. Arc6 thêm trigger HP-arm/parent, shield activation khác damage-break, heal/link, guard và phase Wraith. `EnemyFramework` chặn sai hệ chính, sai encounter Wraith hoặc thiếu parent.

Nguồn sát thương C240 không mang crit/basic proc ngoài thiết kế. Hồi máu khóa ba người nhận, dùng maxHP của người nhận và ledger2%/6s chung. Link giảm20% damage thường, không cộng dồn và dừng khi đứt khoảng cách/CC/chết/pool. Spore đã phát và death burst giữ snapshot nguồn sau chết. Restore kiểm tra tiến trình trước khi thay state và không phát lại bước phase đã ngắt. Wraith mới dùng Thổ, mid3/2 đạn, final4/3; các chiêu gốc không bị thay thế vẫn giữ nguyên.

VFX tái sử dụng18 sheet + texture link thông qua `AtlasRegistry`; preload theo package. Telegraph lấy hình học event thực tế. Dấu Quy Khư nhẹ vẽ bằng code, không nhân bản ảnh theo năm hệ. Đã render và xem ảnh Vulkan sáu package; đây là preview có kiểm soát, chưa phải nghiệm thu combat đông/thiết bị.

## Bằng chứng

|Kiểm tra|Kết quả|
|---|---|
|Schema và authoring server|138 payload hợp lệ; geometry/element/target/mode/control sai bị chặn; file sinh khớp authoring|
|Planner|2684 thay đổi:138 skill +2546 entry; idempotent; Normal/các trường bảo vệ/arc khác giữ nguyên|
|Client core/effects|138 biến thể cast/hit/restore; heal cap/lock, link, actual shield break, Wraith skip, detached spore/death|
|Admission|30 plans;7638 individuals;51 presentation/mode;894 dual-element; sai parent/encounter Wraith bị chặn|
|Scheduler qua Enemy|17 presentation; quan sát đủ32 cơ chế thiết kế, có điều khiển HP/range/shield/ally injury|
|Full-wave fixture|30/30 trận,600 wave; source fingerprint không đổi; không lỗi runtime/cảnh báo thiếu|
|Hồi quy|Arc1 chín case; Arc2/3 tám case mỗi arc; Arc5 năm case; Arc4 effects/guard|
|Sát thương dùng chung|2534 checks PASS|
|Build/static|Nakama runtime packaging PASS; client/server static PASS|
|Local release rehearsal|2684 thay đổi được publish/readback/rollback trong outer transaction; stale CAS và inverse được kiểm tra; target trở về revision67659/release46|

Kết quả tổng hợp và source hash: [verification.json](../../../output/skill-vfx/arc6/verification.json). Mapping asset/hash và preview: [Arc6 VFX](../../../output/skill-vfx/arc6/README.md). Log đầy đủ ở workspace `tmp/c293-*`.

## Trạng thái bàn giao

Không commit thay đổi DB, không install catalog và không publish production. Full-wave fixture dùng hero bất tử/kite; không suy ra độ khó hay tỷ lệ thắng thực tế. Contract `IN_PROGRESS` còn bước authenticated deployment/readback + smoke test, review combat đông/thiết bị và cân bằng mortal. Công cụ local `plan_arc6_modes_local.cjs`, `rehearse_arc6_modes_release_local.cjs`, `install_arc6_modes_local.cjs` đã được chuẩn bị; apply cần target revision/SHA hiện hành và evidence tương ứng.
