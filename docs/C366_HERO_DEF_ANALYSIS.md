# C366 — Base Hero, tăng trưởng và hai chiều tác động của DEF

> **Đã áp dụng trên DB dev ngày 22/12/2026.** [Chỉ số hiện hành](HERO_STATS_CURRENT.md) dùng base và growth mới. Tham chiếu cũng đã đổi nên [sát thương chuẩn](HERO_SKILLS_CURRENT.md) giữ mức trước migration. Dữ liệu phân tích bên dưới và CSV so sánh là kịch bản trước khi đồng bộ reference.

22/12/2026 · PostgreSQL dev ttl-data-dev-postgres-1 / nakama, truy vấn chỉ đọc. game_heroes cập nhật 04:18:37 UTC (11:18:37 giờ Việt Nam). Không xác nhận production hay cache của phiên đang chơi.

> **Cập nhật 23/12/2026 (C154 v1.2.0):** Hằng số đường cong DEF toàn game đã đổi từ `K = 100` → `K = 200` (22/12/2026) → **`K = 500`** (`500 / (500 + d)`). Các bảng `Nhận`, `EHP` và ví dụ phía dưới giữ số liệu lịch sử khi phân tích với `K = 100` để đối chiếu.

[So sánh DB và phương án thử theo cấp](reports/C366_HERO_LEVEL_COMPARISON.md)

## Kết luận từ DB

C366 đã được ghi vào DB dev. Hero 3 có EHP thấp hơn Hero 5 đến hết cấp 27 dù DEF cao hơn. Hero 1 vẫn có EHP nhỉnh hơn Hero 3 ở cấp 99. Thử tăng nhẹ HP đầu game cho Hero 3 trước khi thay DEF vì HP chỉ chiếm 10% trọng số chiêu. Giảm growth tương ứng nếu muốn giữ mốc cuối. Đo lại khiên, hồi phục và DPS trước khi quyết định.

## Cơ chế hiện hành

[CombatDamageService.gd](../../client/src/services/CombatDamageService.gd#L89) nhận X sau crit và hệ. Với D là DEF người nhận và p là tỷ lệ xuyên giáp trong [0,1], đặt d = max(D,0) × (1−p).

- *(Lịch sử `K = 100` / `K = 200`, đã đổi sang **`K = 500`** ngày 23/12/2026 — xem C154 v1.2.0)*: Công thức hiện hành sau giáp nhận `X × 500/(500+d)`. Áp sàn 1 rồi mới giảm sát thương thường trực, DOT và kháng hệ tạm thời theo điều kiện. EHP xấp xỉ `HP × (1+d/500)` khi chỉ xét giáp và chưa chạm sàn (mỗi 50 DEF thêm 10% HP gốc). Tăng từ 0 lên 500 DEF giảm một nửa sát thương.
- DEF áp cùng tỷ lệ với đòn lớn và nhỏ khi chưa chạm sàn. Khi chạm sàn, nhiều đòn nhỏ có thể gây tổng sát thương cao hơn một đòn lớn cùng tổng X. Khiên, né, hồi phục, khống chế và cơ chế theo hit cần đo riêng.
- [SkillValueService.gd](../../client/src/services/SkillValueService.gd) gọi [StatBalance.gd](../../client/src/services/StatBalance.gd) để giải hệ số C366. game_skills có 20 bản ghi weighted và 42 atk_only. Nghề Hero 3 dùng 70% DEF, 20% ATK, 10% HP. Hero 5 đang dùng tổng 100, tỷ trọng DEF 33,3333%. Tổng 120 là cấu hình thử.

## Growth từ game_heroes.level_up_stats

| Hero | Nghề | HP | ATK | DEF | SPD |
|---|---|---:|---:|---:|---:|
| 1 | truong_sinh | 392.04 | 14.6999 | 2.079 | 1 |
| 2 | kiem_tu | 196.02 | 24.8061 | 2.079 | 1.2 |
| 3 | cuong_thu | 209.088 | 12.8624 | 4.455 | 1 |
| 4 | hon_su | 209.088 | 15.6187 | 2.2275 | 1.6 |
| 5 | phap_the_song_tu | 261.36 | 18.3749 | 2.97 | 1 |

## Chỉ số tự nhiên từ DB dev

Dùng attributes + level_up_stats × tổng factor cấp 2..L theo balance_stats từng cột, dự phòng balance_x. Cả 5 bản ghi dùng formula_version 2. Đối chiếu 5 × 99 × 4 giá trị với hero_reference_curves trong game_config / progression / stat_engine_v2 / skill_scaling, khớp sau làm tròn 4 số lẻ. Không thêm growth nghề lần nữa. Chưa cộng combat_rates trong trận, trang bị, buff. Nhận tính với X=100 và xuyên 0%. Cột ATK × SPD/100 chỉ so tiềm năng đánh thường. Budget là budget_atk_curve trước damage_pct. Cả hai đều không phải DPS thực chiến.

| Cấp | Hero | HP | ATK | DEF | SPD | Nhận | EHP | ATK × SPD/100 | Budget |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 871.20 | 26.40 | 9.24 | 100.00 | 91.54 | 951.70 | 26.40 | 33.00 |
| 1 | 2 | 435.60 | 44.55 | 9.24 | 120.00 | 91.54 | 475.85 | 53.46 | 33.00 |
| 1 | 3 | 464.64 | 23.10 | 19.80 | 100.00 | 83.47 | 556.64 | 23.10 | 33.00 |
| 1 | 4 | 464.64 | 28.05 | 9.90 | 160.00 | 90.99 | 510.64 | 44.88 | 33.00 |
| 1 | 5 | 580.80 | 33.00 | 13.20 | 100.00 | 88.34 | 657.47 | 33.00 | 33.00 |
| 10 | 1 | 4575.98 | 165.31 | 28.89 | 109.00 | 77.59 | 5897.82 | 180.19 | 206.64 |
| 10 | 2 | 2287.99 | 278.97 | 28.89 | 130.80 | 77.59 | 2948.91 | 364.89 | 206.64 |
| 10 | 3 | 2440.52 | 144.65 | 61.90 | 109.00 | 61.77 | 3951.20 | 157.67 | 206.64 |
| 10 | 4 | 2440.52 | 175.65 | 30.95 | 174.40 | 76.37 | 3195.86 | 306.33 | 206.64 |
| 10 | 5 | 3050.65 | 206.64 | 41.27 | 109.00 | 70.79 | 4309.55 | 225.24 | 206.64 |
| 28 | 1 | 12495.19 | 462.25 | 70.88 | 127.00 | 58.52 | 21352.07 | 587.06 | 577.82 |
| 28 | 2 | 6247.59 | 780.05 | 70.88 | 152.40 | 58.52 | 10676.04 | 1188.80 | 577.82 |
| 28 | 3 | 6664.10 | 404.47 | 151.89 | 127.00 | 39.70 | 16786.25 | 513.68 | 577.82 |
| 28 | 4 | 6664.10 | 491.14 | 75.95 | 203.20 | 56.84 | 11725.18 | 998.01 | 577.82 |
| 28 | 5 | 8330.12 | 577.82 | 101.26 | 127.00 | 49.69 | 16765.25 | 733.83 | 577.82 |
| 30 | 1 | 13396.88 | 496.06 | 75.66 | 129.00 | 56.93 | 23533.51 | 639.92 | 620.08 |
| 30 | 2 | 6698.44 | 837.10 | 75.66 | 154.80 | 56.93 | 11766.75 | 1295.84 | 620.08 |
| 30 | 3 | 7145.00 | 434.05 | 162.14 | 129.00 | 38.15 | 18729.71 | 559.93 | 620.08 |
| 30 | 4 | 7145.00 | 527.07 | 81.07 | 206.40 | 55.23 | 12937.35 | 1087.87 | 620.08 |
| 30 | 5 | 8931.25 | 620.08 | 108.09 | 129.00 | 48.06 | 18585.18 | 799.90 | 620.08 |
| 60 | 1 | 29274.50 | 1091.41 | 159.86 | 159.00 | 38.48 | 76073.76 | 1735.34 | 1364.26 |
| 60 | 2 | 14637.25 | 1841.75 | 159.86 | 190.80 | 38.48 | 38036.88 | 3514.06 | 1364.26 |
| 60 | 3 | 15613.07 | 954.98 | 342.56 | 159.00 | 22.60 | 69097.93 | 1518.42 | 1364.26 |
| 60 | 4 | 15613.07 | 1159.62 | 171.28 | 254.40 | 36.86 | 42355.50 | 2950.09 | 1364.26 |
| 60 | 5 | 19516.33 | 1364.26 | 228.38 | 159.00 | 30.45 | 64087.05 | 2169.18 | 1364.26 |
| 99 | 1 | 57854.21 | 2163.03 | 311.42 | 198.00 | 24.31 | 238025.37 | 4282.80 | 2703.79 |
| 99 | 2 | 28927.11 | 3650.12 | 311.42 | 237.60 | 24.31 | 119012.68 | 8672.68 | 2703.79 |
| 99 | 3 | 30855.58 | 1892.65 | 667.33 | 198.00 | 13.03 | 236765.42 | 3747.45 | 2703.79 |
| 99 | 4 | 30855.58 | 2298.23 | 333.67 | 316.80 | 23.06 | 133810.50 | 7280.79 | 2703.79 |
| 99 | 5 | 38569.48 | 2703.79 | 444.89 | 198.00 | 18.35 | 210161.02 | 5353.51 | 2703.79 |

## Kiểm tra điểm đổi chiều

Hero 3 có HP bằng 80% và DEF bằng 150% Hero 5. Tỷ số EHP là 0,8 × (100 + 1,5d)/(100 + d), với d là DEF hiệu dụng Hero 5. Điểm ngang nhau là d=100. Xuyên 50% đẩy ngưỡng DEF gốc lên 200. Ở cấp 1 muốn ngang EHP Hero 5, cần HP khoảng 548,8 khi giữ DEF 19,8, hoặc DEF 41,5 khi giữ HP 464,64. Đây là hai biên thử. Khi thay base phải cập nhật reference đồng bộ và giữ riêng ngân sách chiêu.

## Tác động của DEF lên kỹ năng

Tại bộ chuẩn của Hero 3, tăng 10% DEF làm sát thương thô của nguồn có trọng số DEF 70% tăng 7%. Với Hero 5 dùng preset 100, mức tăng tương đối xấp xỉ 3,33333/100 = 3,3333%. Đòn thường và nguồn độc lập không tự hưởng phần tăng này. Nếu kẻ địch giảm trực tiếp 20% DEF Hero 3 đang ở chuẩn, nguồn trên giảm 14%. Ở DEF 100, sát thương nhận tăng từ 50 lên 55,5556 trên mỗi 100 damage. Xuyên giáp riêng một đòn chỉ đổi d khi phòng thủ, không ghi giảm chỉ số tung chiêu.

Khi chốt mốc R, nâng DEF gốc đồng thời nâng R.def cùng tỷ lệ sẽ giữ nguyên đóng góp ở mốc chuẩn. Đo riêng lợi ích của trang bị và buff bằng cách giữ R cố định. Cấm tính xuyên giáp vào cả DEF nguồn và DEF đích.

## Thứ tự hiệu chỉnh đề xuất

1. Khóa mốc sát thương địch, số hit muốn sống và thời gian hạ quái theo từng nhóm màn. Từ đó đặt EHP mục tiêu và DPS cần thiết. Giữ đúng SPD cấp 1 từ DB khi chạy đối chứng.
2. Với HP đã chọn và p < 1, DEF cần thiết = 100 × (EHP đích / HP − 1) / (1−p). Nếu âm, HP đã vượt mục tiêu. Nếu DEF quá cao, điều chỉnh HP trước. Không thay hằng số 100 toàn game để sửa riêng một Hero.
3. Tìm base và growth hợp lệ cho cả đường 1–99. Nếu HP và DEF cùng tăng tuyến tính, tích HP × DEF làm EHP tăng nhanh hơn tuyến tính. Kiểm tra sai số giữa các mốc và cấp đổi thứ hạng. Đối chứng giữ dải DB, đánh giá riêng việc chuyển sang preset chuẩn.
4. Giữ đối thủ cố định khi đo damage gây ra, sau đó cố định Hero và đổi DEF đối thủ. Đo lại thời gian sống khi bật hồi phục, khiên, né và DOT. Chỉ chuyển sang hiệu chỉnh skill khi đã xác nhận đường sinh tồn.
