# C366 P0 — Hồ Sơ Đối Soát Dữ Liệu & Phạm Vi (v0.2.0)

- Ngày xuất: `2026-12-22T11:16:45.831318+07:00`
- Tổng số thực thể đối soát: **5 Hero**, **21 Boss species**, **49 Creep species**, **6 Mode Bosses** (4 Lôi Linh, 1 Di Tích Bạch Trạch, 1 Thiên Đạo Hạ Giới), **1 player_v2_roster** (`huyen_minh_kiem_de`).
- Ranh giới tuyệt đối: **11 nghề tu luyện** (5 Đạo, gồm `hon_nguyen`) chỉ cấp cho Hero & Boss; **8 nghề Creep** (`dao='creep'`) tách biệt hoàn toàn cho Creep.

## Bất thường phát hiện & quyết định xử lý

- `arc10_phe_gioi_ma_hoang` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "arc10_phe_gioi_ma_hoang", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "phap_tu"}
- `arc10_thien_khong_ma_long` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "arc10_thien_khong_ma_long", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "cuong_cong"}
- `arc9_phe_gioi_ma_hoang` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "arc9_phe_gioi_ma_hoang", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "phap_tu"}
- `arc9_thien_khong_ma_long` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "arc9_thien_khong_ma_long", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "cuong_cong"}
- `ma_quan` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "ma_quan", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "cuong_cong"}
- `ma_vuong` — **BOSS_MISCLASSIFIED_AS_CREEP**: {"id": "ma_vuong", "issue": "BOSS_MISCLASSIFIED_AS_CREEP", "old_roles": ["creep"], "old_profession": "balanced", "fix_roles": ["hero", "boss", "special_boss", "season_boss"], "fix_profession": "cuong_thu"}
- `thien_dao_ha_gioi` — **THIEN_DAO_REVERTED_TO_V1_3STATS**: {"id": "thien_dao_ha_gioi", "issue": "THIEN_DAO_REVERTED_TO_V1_3STATS", "old_fv": null, "fix": "Restore C310 V2 10 stats + season_boss balance_stats (+0.3) + HP Lv.100 = 500M + profession_id=phap_tu"}

## Bảng đối soát 5 Hero

| ID | Tên | Nghề cũ | Nghề đích | Đạo | Trạng thái |
|---|---|---|---|---|---|
| `hero_1` | Băng Tuyết Thánh Nữ | `phap_tu` | `truong_sinh` | `luyen_khi` | APPROVED_P0 |
| `hero_2` | Liệt Diễm Tiễn Tôn | `kiem_tu` | `kiem_tu` | `luyen_khi` | APPROVED_P0 |
| `hero_3` | Vô Cực Kiếm Tôn | `cuong_cong` | `cuong_thu` | `luyen_the` | APPROVED_P0 |
| `hero_4` | U Ảnh Độc Tôn | `hon_su` | `hon_su` | `luyen_hon` | APPROVED_P0 |
| `hero_5` | Vạn Tượng Quán Âm | `cuong_thu` | `phap_the_song_tu` | `hon_nguyen` | APPROVED_P0 |

## Bảng đối soát 21 Boss species & 6 Mode Boss

| Catalog | ID | Vai trò | Nghề cũ | Nghề đề xuất | Đạo | Lý do |
|---|---|---|---|---|---|---|
| `enemy_framework.species` | `a1_infernal_dragon` | `boss` | `cuong_cong` | `cuong_cong` | `luyen_the` | Hỏa Long tầm xa sát thương cao, tốc đánh trung bình |
| `enemy_framework.species` | `a1_magma_golem` | `boss` | `cuong_cong` | `cuong_thu` | `luyen_the` | Golem nham thạch cận chiến thiên giáp và chống chịu |
| `enemy_framework.species` | `a2_ghost_medium` | `boss` | `cuong_cong` | `phap_tu` | `luyen_khi` | Pháp sư Thủy/Băng sử dụng song kỹ năng phép tầm xa |
| `enemy_framework.species` | `a2_ice_golem` | `boss` | `cuong_cong` | `cuong_thu` | `luyen_the` | Golem băng cận chiến phòng thủ và khống chế |
| `enemy_framework.species` | `a3_ancient_treant` | `boss` | `cuong_cong` | `duong_sinh` | `luyen_the` | Cổ Thụ thiên sinh lực và hồi phục bền bỉ |
| `enemy_framework.species` | `a3_poison_hydra` | `boss` | `cuong_cong` | `hon_su` | `luyen_hon` | Độc Xà tốc đánh cao (35.71), đầm độc + linh hồn truy kích |
| `enemy_framework.species` | `a4_dreadnought_tank` | `boss` | `cuong_cong` | `cuong_thu` | `luyen_the` | Chiến xa cơ giới thiên giáp trụ cận chiến |
| `enemy_framework.species` | `a4_mecha_overlord` | `boss` | `cuong_cong` | `tran_phap_su` | `luyen_kim` | Cơ giới tầm xa 210, hỏa lực + cấu trúc trận hình |
| `enemy_framework.species` | `a5_earth_titan` | `boss` | `cuong_cong` | `cuong_thu` | `luyen_the` | Thổ Cự Nhân cận chiến giáp dày và chấn động |
| `enemy_framework.species` | `a5_primordial_god` | `boss` | `cuong_cong` | `phap_tu` | `luyen_khi` | Cổ Thần tầm xa 210 thiên sát thương phép diện rộng |
| `enemy_framework.species` | `a6_primordial_wraith` | `boss` | `cuong_cong` | `truong_sinh` | `luyen_khi` | Oan Linh Ngũ Tổ sinh lực và giáp cân bằng, sát thương phép |
| `enemy_framework.species` | `a7_arc7_bach_ho_yeu_vuong` | `boss` | `cuong_cong` | `cuong_cong` | `luyen_the` | Bạch Hổ cận chiến liên kích 3 quyền + Cuồng Dã dưới 50% HP |
| `enemy_framework.species` | `a7_arc7_chu_tuoc_nu_vuong` | `boss` | `cuong_cong` | `phap_tu` | `luyen_khi` | Chu Tước tầm xa 210 vũ bão lông vũ + Niết Bàn Trọng Sinh |
| `enemy_framework.species` | `arc10_phe_gioi_ma_hoang` | `boss` | `balanced` | `phap_tu` | `luyen_khi` | Sửa lỗi phân loại creep->boss; Ma Hoàng Arc 10 tầm xa 215 |
| `enemy_framework.species` | `arc10_thien_khong_ma_long` | `boss` | `balanced` | `cuong_cong` | `luyen_the` | Sửa lỗi phân loại creep->boss; Ma Long Arc 10 công kích cao |
| `enemy_framework.species` | `arc9_phe_gioi_ma_hoang` | `boss` | `balanced` | `phap_tu` | `luyen_khi` | Sửa lỗi phân loại creep->boss; Ma Hoàng tầm xa 215 sát thương cao |
| `enemy_framework.species` | `arc9_thien_khong_ma_long` | `boss` | `balanced` | `cuong_cong` | `luyen_the` | Sửa lỗi phân loại creep->boss; Ma Long công kích diện rộng |
| `enemy_framework.species` | `huyen_minh_kiem_de` | `boss` | `kiem_tu` | `kiem_tu` | `luyen_khi` | Kiếm Đế thuần Kiếm Tu (đã giữ nguyên từ seed C310) |
| `enemy_framework.species` | `ma_quan` | `boss` | `balanced` | `cuong_cong` | `luyen_the` | Sửa lỗi phân loại creep->boss; Ma Quân cận chiến công kích cao |
| `enemy_framework.species` | `ma_vuong` | `boss` | `balanced` | `cuong_thu` | `luyen_the` | Sửa lỗi phân loại creep->boss; Ma Vương HP 190k + DEF 65 chống chịu |
| `enemy_framework.species` | `tiger_king` | `boss` | `cuong_cong` | `cuong_cong` | `luyen_the` | Hổ Vương thiên tấn công vật lý cận chiến |
| `tribulation` | `tribulation_loi_linh_1` | `special_boss` | `None` | `phap_tu` | `luyen_khi` | Lôi Linh bậc 1 — lôi pháp tầm xa |
| `tribulation` | `tribulation_loi_linh_2` | `special_boss` | `None` | `phap_tu` | `luyen_khi` | Lôi Linh bậc 2 — lôi pháp tăng cường |
| `tribulation` | `tribulation_loi_linh_3` | `special_boss` | `None` | `truong_sinh` | `luyen_khi` | Lôi Linh bậc 3 — sinh lực cao chuyển hóa lôi pháp |
| `tribulation` | `tribulation_loi_linh_4` | `special_boss` | `None` | `truong_sinh` | `luyen_khi` | Lôi Linh bậc 4 — Đại Kiếp sinh lực và lôi uy |
| `ruins` | `bach_trach` | `special_boss` | `None` | `tran_phap_su` | `luyen_kim` | Bạch Trạch Di Tích — trận pháp & cơ chế đa tầng |
| `thien_dao` | `thien_dao_ha_gioi` | `season_boss` | `None` | `phap_tu` | `luyen_khi` | Thiên Đạo Hạ Giới — không gán Hỗn Nguyên khi chưa duyệt riêng; giữ mốc HP 500M Lv.100 |
