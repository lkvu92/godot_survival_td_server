# Nghề của Boss và Creep

C366 v0.2.0 · **ACTIVE** — Đã hoàn tất đối soát & áp dụng local DB ([Hồ sơ P0](reports/C366_P0_RECONCILIATION.md) · [Nghiệm thu P5](reports/C366_P5_ACCEPTANCE.md)). [Bảng nghề](PROFESSIONS.md) · [Vận hành catalog](ENEMY_CATALOG_ADMIN.md)

## Boss

Trong 75 bản ghi [seed C310](../data/c310_stat_engine_v2_profiles.json), 5 chỉ dành cho Hero, 15 cho phép làm Boss và 55 chỉ dành cho Creep. Trong nhóm cho phép làm Boss, 14 mang nghề Cường Công và 1 Kiếm Tu. Quyền đảm nhiệm vai trò chưa chứng minh nhân vật được dùng trong một màn cụ thể.

| Catalog | Cách chọn nghề từ 11 nghề tu luyện | Kiểm tra riêng |
|---|---|---|
| Boss thường trong enemy_framework.species | Đối chiếu kỹ năng chủ lực, chỉ số tăng trưởng và nghề đã lưu. Kiểm tra Cường Thủ cho bộ chiêu dựa vào giáp, Dưỡng Sinh cho hồi phục | Giữ nguyên hệ, kỹ năng, lịch tung chiêu và độ khó màn |
| Lôi Linh trong tribulation | Xét từng bộ chiêu. So sánh Pháp Tu với Trường Sinh nếu có cơ chế sinh lực | Kiểm tra từng bậc độ kiếp và khôi phục trận |
| Boss Di Tích trong ruins | Xét riêng kỹ năng, giáp và triệu hồi của từng Boss | Đối chiếu sát thương theo tầng |
| Thiên Đạo Hạ Giới trong thien_dao | Chốt nghề theo phiên bản mùa. Chỉ chọn Hỗn Nguyên khi được duyệt riêng | Giữ mốc HP 500 triệu cấp 100 theo C310, kiểm tra sổ đóng góp và replay |

Dùng bộ chỉ số chiến đấu trước khi nhân HP theo quy mô trận. Ví dụ khi chỉ tăng HP để kéo dài trận từ 250 lên 500 triệu, cùng chiêu và cùng buff phải cho cùng sát thương. Khi thu phục, dựng lại tham chiếu theo vai trò Hero và bỏ toàn bộ phần độc quyền Boss.

## Creep

Seed có 41 balanced, 7 tanker, 7 warrior. Kiểm tra từng species đang hoạt động trước khi gán thêm nghề. Đối chiếu ranger với xạ kích nhanh, mage với sát thương phép, assassin với liên kích, summoner với triệu hồi và support với hỗ trợ. Giữ balanced cho bộ chỉ số và kỹ năng đa dụng. Creep chỉ đánh thường giữ công thức đánh thường.

## Hồ sơ đối soát cần xuất trước migration

Mỗi dòng gồm catalog, ID ổn định, vai trò, nghề seed, nghề DB, nghề đề xuất, ID kỹ năng, nguồn sát thương, lý do, cấp trần, phiên bản và trạng thái duyệt. Tách riêng ID thiếu, trùng, khác seed hoặc dùng nhiều vai trò. Chặn chuyển đổi bản ghi chưa duyệt. Không phân nghề theo tên, hình ảnh hay để đạt tỷ lệ số lượng nghề.

## C366 v0.3.0 — kiểm tra triển khai Boss

Đã tạo migration 381 và seed thử cho 20 Boss thường, 4 Lôi Linh, Bạch Trạch và Thiên Đạo. Migration đã qua chạy thử hai lần và hoàn tác trong giao dịch. Đường gây sát thương riêng của các mode đang được kiểm tra trước khi áp dụng DB. Giữ mốc Thiên Đạo 500 triệu HP cấp 100. Các tỷ lệ theo nghề là phương án thử, chưa có nghiệm thu combat thực chiến.


## Creep arc 1?7

29 Creep trong DB dev c? Base v? Growth tr?ng gi?a nhi?u arc. Migration 382 t?ng t?i thi?u 8% c?c ch? s? HP, ATK, DEF, Move SPD v? ATK SPD so v?i gi? tr? cao nh?t c?a c?ng ngh? ? arc tr??c. ??i chi?u ri?ng arc 9?10 v? c?c ID kh?ng c? ti?n t? arc. C?c gi? tr? ch?a ???c nghi?m thu combat th?c chi?n.

## Creep arc 7?10 sau migration 383

?? hi?u ch?nh 13 b?n ghi trong DB dev. V?i vai tr? ?? xu?t hi?n tr??c ??, Base v? Growth c?a HP, ATK, DEF, Move SPD v? ATK SPD ??t t?i thi?u 103% m?c l?n nh?t c?a c?ng ngh? ? arc tr??c c? m?t. C?c Creep c?ng arc ???c so v?i c?ng m?t m?c tr??c arc. Arc 8 d?ng ID `ma_*`. Nh?ng ngh? v?ng ? arc li?n tr??c tham chi?u l?n xu?t hi?n g?n nh?t. Seed progression ch? ch?a c?c species hi?n h?u trong file, m?t s? ID `ma_*` ch? ???c qu?n l? trong DB. Ch?a nghi?m thu DPS ho?c ?? kh? m?n.

## ??ng b? seed v? release DB dev

Ng?y 22/12/2026, seed progression ???c xu?t t? `game_config.progression.enemy_framework` sau migration 382 v? 383. ?? b? sung ?? 13 species arc 8?10 c?n thi?u. Release enemy catalog m?i ???c t?o t? c?ng framework v? ??i chi?u to?n b? 69 species v?i `enemy_catalog`. M? t? v? ch? s? runtime c?a Creep theo DB dev l? ngu?n chu?n. Ch?a ch?y nghi?m thu combat th?c chi?n.
