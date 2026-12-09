# C304 — Bốn bộ chiêu thiên kiếp

Ngày 2026-12-07. Triển khai local, remote config **37** (trước: 36). Chỉ cập nhật hai field `spirit_kits_version`, `spirit_kits`; có backup/CAS/readback ở `tmp/c304-local/1796647934980`. Giữ nguyên profiles HP/ATK/DEF, số đạo, thưởng và dữ liệu người chơi.

## Kết quả

- Bốn kit riêng, mỗi kit một đánh thường neutral, ba chiêu chủ động thunder và một nội tại; 20 ID duy nhất. Hình thái vẫn theo đạo 1–3 / 4–5 / 6–7 / 8–9.
- Bốn snapshot vẽ riêng bằng imagegen: cung lôi trảo, xiềng khóa, pháp ấn ngũ sắc, lôi long. PNG RGBA 1200×1200, 3×3, 9 frame 400×400, xoáy vào tâm, one-shot 2 giây. Không dùng `_draw`, circle/arc/polygon để thay VFX.
- Bốn sheet mới độc lập: contact, explosion, shockwave, lane. Tổng 8 sheet / 72 frame. Chỉ lưu một PNG cuối cho mỗi sheet trong `client/assets/skill_vfx/tribulation/four-spirits/`. Bốn VFX legacy của chính nhân vật được tham chiếu lại qua atlas; không tạo bản PNG trùng.
- Mỗi hit dùng vị trí khóa chung cho geometry và effect. Shockwave xét mép sóng quét qua mục tiêu, một hit mỗi event; có đuôi tan hình riêng. Metadata footprint bù vùng padding khi scale. Không tự recenter bounding box từng frame.
- Chấn Thiên có ba chấn và đánh thường tích điện; Tỏa Giới có bốn neo và ba cạnh điện chừa lối thoát; Giám Tâm có dấu vị trí theo nhịp và phán quyết sau ba hit; Cửu Tiêu có lôi long hội tụ và shockwave phụ khi thấp máu.
- RNG scheduler riêng theo encounter seed/wave. Một snapshot tại tâm đại chiêu trong pha vận; không chồng bản static lên cùng tâm. Boss chết/thoát trận hủy hazard và mọi layer con.

## Kiểm chứng

| Bài kiểm tra | Kết quả |
|---|---|
| C304 runtime Godot | **351 checks PASS**, 81 tổ hợp cấp/đạo, 16 casts, bốn nội tại, hit/miss, warning, dragon convergence, snapshot không chồng tâm, swept ring, death cancellation |
| C281 evolution regression | **492 checks PASS** |
| C281 legacy skill regression | **20 skill levels PASS** |
| PNG/grid/alpha/distinct frames | **8 sheets / 72 frames PASS**; biên ô alpha0, ba tâm vòng đầu không có màn trắng |
| Client static suite | PASS |
| Nakama build/package | PASS |
| Local publication + readback | PASS, config37 |
| Server full static suite | FAIL tại `test_campaign_levelled.cjs`: authored campaign migration không tái tạo giống dữ liệu hiện tại. Bài này đọc progression/campaign authoring, không đọc hai field thiên kiếp mới. Không chỉnh campaign ngoài phạm vi. |

Đã xem sheet trên nền sáng/tối và mở preview bằng Edge headless, kiểm ảnh charge/impact. [Preview](../../../output/skill-vfx/tribulation-four-spirits/index.html) có chọn từng chiêu, tua thời gian, nền sáng/tối và geometry đối chiếu. Đây là preview từ seed, không phải video chơi thật.

## Giới hạn nghiệm thu

Chưa đo cân bằng thắng/thua, lực chiến đề cử, FPS/memory trên điện thoại hay toàn bộ trận đột phá có người điều khiển. C304 giữ IN_PROGRESS vì full server regression còn lỗi campaign nêu trên và nghiệm thu thiết bị chưa có. Các release motif cũ được tái sử dụng có chủ đích; không tuyên bố toàn bộ hình ảnh của 20 hành vi đều là asset mới. Metadata `breakthrough.skill_set` legacy phía server chưa đổi; scheduler client đọc kit từ snapshot mới, không đọc danh sách legacy đó.

Tệp kiểm chứng: `tmp/c304-runtime-final.log`, `tmp/c304-evolution.log`, `tmp/c304-legacy-skills.log`, `tmp/c304-client-static.log`, `tmp/c304-server-static.log`, `tmp/c304-build.log`; PNG QA, manifest, prompt và selected source ở cùng thư mục report.
