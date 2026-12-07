# Chu Tước Nữ Vương — mô tả bộ skill

Cập nhật: 2026-12-06. C295 đã triển khai ở source client/server và versioned seed; **chưa deploy runtime hoặc publish catalog đang chạy**. Các mốc “baseline” bên dưới là trước C295. Nguồn: C237, native skill atlas/generator và C294. Quyết định mới nhất: giữ nguyên Z04 Niết Bàn Trọng Sinh; các phần khác của kế hoạch báo né/ngắt được duyệt.

## Z01 — Phần Tâm Hỏa Chưởng

Khóa vị trí mục tiêu, đánh một chưởng vào vùng tròn R85 và gây cháy nếu trúng. Hệ sát thương lấy từ skill được trang bị, không suy từ tên/màu VFX.

- Baseline trước C295 ở skill Lv1: chưởng1.00 ATK, burn0.05 ATK/s trong4s; warning0.45s, cooldown2.8s. Các level khác đọc hệ số từ catalog.
- Source C295 đã triển khai: vòng `arc7_snapshot` tại tâm khóa ít nhất2s; CC có hiệu lực hủy windup, không damage/burn nếu chưa release. Giữ hệ số damage; ngắt vẫn tốn cooldown.

## Z02 — Lục Vũ Hỏa Trận

Tạo vùng tròn R150 tại tâm khóa; sáu lông vũ từ các hướng bay vào tâm, cách nhau0.2s. Mỗi va chạm thật gây đòn chính và nổ nhỏ, áp chảy máu. Vùng có burn tick riêng. Chảy máu theo cùng caster/skill được refresh theo status policy, không mô tả thành sáu stack độc lập.

- Baseline trước C295 ở Lv1: mỗi lông vũ0.20 ATK + impact0.10 ATK, bleed0.10 ATK/s trong4s; vùng2s, burn tick0.05 ATK; warning0.20s, cooldown7s. Không cộng đơn giản toàn bộ DoT như thể mỗi viên tạo một status riêng.
- Source C295 đã triển khai: snapshot vùng và các đường bay/điểm đến khóa trước tác động ít nhất2s. Burn chỉ bắt đầu ở active_start. Ngắt channel hủy viên chưa phóng; viên đã phóng giữ nguồn/TTL riêng. Duration và finish_at dịch cùng timeline để không hết cast trước khi đủ chuỗi.

## Z03 — Phượng Hoàng Phần Nguyên

Tạo vùng R150 có hình phượng hoàng, làm chậm30%; bốn vụ nổ R85 lần lượt trong vùng, gây damage và burn khi trúng.

- Baseline trước C295 ở Lv1: mỗi nổ0.50 ATK, burn0.05 ATK/s trong4s; vùng active2s, nổ tại0.5/1/1.5/2s tính từ cast_start; warning0s, cooldown10s.
- Source C295 đã triển khai: mỗi điểm nổ khóa và hiện vòng snapshot ít nhất2s trước nổ. Có thể báo đủ cả bốn điểm ngay từ đầu để giữ nhịp0.5s. Không slow trước active_start; CC hủy phần chưa release, không xóa hồi tố tác động đã phát. Hệ số damage giữ nguyên.

## Z04 — Niết Bàn Trọng Sinh — GIỮ NGUYÊN

Khi nhận đòn chí tử, nếu thực sự trang bị Z04 và cooldown sẵn sàng, Chu Tước chuyển sang trọng sinh trong4s. Boss không di chuyển/phát chiêu, không thể chọn làm mục tiêu; damage và CC không hủy quá trình. Chưa tính là chết cuối và chưa phát reward/wave-clear.

|Thuộc tính|Giữ theo hành vi hiện tại|
|---|---|
|Kích hoạt|Lethal HP<=0, Z04 được trang bị, cooldown sẵn sàng|
|Thời lượng|4s; không thêm windup2s hoặc kéo dài thành6s|
|Sóng|4 vòng nở từ tâm tại0/1/2/3s; mỗi vòng0.8s, bán kính235px|
|Damage|Theo skill level đang trang bị: Lv1/Lv2/Lv3/Lv4/Lv5 lần lượt0.05/0.055/0.06/0.065/0.07 ATK mỗi vòng, một hit/target/vòng|
|Làm chậm|40% trong vùng khi trọng sinh|
|Hoàn tất|Hồi50% maxHP|
|Cooldown|300s; giữ policy cooldown hiện hành|
|Ngắt|Không thêm cơ chế ngắt; không hạch, target phụ, đánh vỡ hoặc chặn hồi sinh|
|VFX|Giữ binding/hiệu ứng hiện tại; không thêm vòng snapshot mới hay marker có thể ngắt|
|Save/lifecycle|Giữ pending rebirth, cooldown, wave index/hit ledger, nguồn và cleanup hiện hành; không nhân bản sóng/reward khi resume|

Z04 là **ngoại lệ được người dùng chỉ định** đối với kế hoạch chuẩn hóa báo né2s/ngắt skill. Không bulk-migrate Z04 theo policy của Z01–Z03. Không cấp thêm hồi sinh cho loadout thiếu Z04, không reset cooldown hoặc phase/spent khi hồi sinh. Cách đối phó hiện tại vẫn là né ra ngoài vùng sóng và đánh tiếp sau hồi sinh, không phá bằng CC hoặc dồn damage vào boss trong thời gian này.

## Bổ sung Epic/Legend của C294

- **Epic — Vũ Ngân:** chỉ nối sau Z02 hợp lệ, ba dấu lông vũ theo đường sweep đã khóa. C295 yêu cầu từng dấu có đủ2s cảnh báo; không nối từ Z04. Parent bị hủy trước mốc completion hợp lệ không sinh follow-up giả.
- **Legend — Pháp Tướng Khai Dực:** một lần ở HP<=35% trước lần chết đầu; quét, mưa rồi vành lĩnh vực. C295 giữ từng step báo đủ2s; CC hiệu lực bỏ step hiện tại và tiếp tục step kế sau recovery, không phát lại step đã bỏ. Spent không reset bởi heal/rebirth. Không thêm hoặc đổi quyền hồi sinh của Z04.

Các mốc ngắn cũ là baseline trước đợt timing; source C295 dùng warning clock riêng2s trước active, khóa tâm/hướng từ lúc cảnh báo, recovery sau ngắt1s. Z03 có HP-check8% maxHP trong windup (chỉ direct HP loss), không tính shield/reflect/DoT thụ động. Silence chỉ ngắt chiêu được author đánh dấu. Xem [kế hoạch đã duyệt](../../output/skill-vfx/telegraph-audit-2s/INTERRUPT_AND_SNAPSHOT_PLAN.md) và [audit](../../output/skill-vfx/telegraph-audit-2s/README.md). Dùng đúng ảnh snapshot đã chỉ định qua AtlasRegistry; không sửa PNG nguồn. Kiểm chứng và giới hạn xem [C295_IMPLEMENTATION.md](../../output/skill-vfx/telegraph-audit-2s/C295_IMPLEMENTATION.md). Catalog đang chạy chỉ đổi sau deploy runtime tương thích và publication có kiểm tra CAS/readback.
