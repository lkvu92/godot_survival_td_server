# Nghề nghiệp và sát thương kỹ năng

C366 v0.2.1 · **ACTIVE** (22/12/2026) · [Báo cáo nghiệm thu P5](reports/C366_P5_ACCEPTANCE.md)

[Hợp đồng tính toán](contracts/C366_PROFESSION_SKILL_SCALING.md) · [Kế hoạch](C366_IMPLEMENTATION_PLAN.md) · [Boss và Creep](ENEMY_PROFESSIONS.md)

## Chọn nghề

Đạo nhóm các nghề tu luyện. Nghề xác định hướng tăng trưởng và trọng số mặc định cho kỹ năng. Vai trò chiến đấu xác định cách dùng nhân vật trong trận. Một Boss có thể giữ nghề sau khi thu phục nhưng mất hệ số và kỹ năng độc quyền Boss theo C310.

[Seed C310](../data/c310_stat_engine_v2_profiles.json) đã có 5 Đạo với 11 nghề tu luyện và 8 nghề Creep. Giữ nguyên ID cũ. Thêm Đạo Hỗn Nguyên (hơn một hướng tu luyện) với ID `hon_nguyen`.

## Trọng số nghề trong catalog

Đơn vị là điểm phần trăm của sát thương tham chiếu. Mỗi cột dùng chỉ số đã chuẩn hóa. SPD là tốc đánh. Xem [phân bổ của 10 hero](HERO_SKILLS_CURRENT.md) và [chỉ số theo cấp](HERO_STATS_CURRENT.md).

| Đạo | Nghề | profession_id | ATK | HP | DEF | SPD |
|---|---|---|---:|---:|---:|---:|
| Luyện Thể | Cường Công | cuong_cong | 70 | 20 | 10 | 0 |
| Luyện Thể | Cường Thủ | cuong_thu | 20 | 10 | 70 | 0 |
| Luyện Thể | Dưỡng Sinh | duong_sinh | 10 | 70 | 20 | 0 |
| Luyện Khí | Kiếm Tu | kiem_tu | 80 | 0 | 0 | 20 |
| Luyện Khí | Pháp Tu | phap_tu | 100 | 0 | 0 | 0 |
| Luyện Khí | Trường Sinh | truong_sinh | 30 | 70 | 0 | 0 |
| Luyện Hồn | Ngự Thú Sư | ngu_thu_su | 40 | 40 | 20 | 0 |
| Luyện Hồn | Hồn Sư | hon_su | 30 | 0 | 0 | 70 |
| Luyện Kim | Khôi Lỗi Sư | khoi_loi_su | 20 | 30 | 50 | 0 |
| Luyện Kim | Trận Pháp Sư | tran_phap_su | 50 | 25 | 25 | 0 |
| Hỗn Nguyên | Pháp Thể Song Tu | phap_the_song_tu | 33.3334 | 33.3333 | 33.3333 | 0 |

### Ba nghề mới

[Base và Growth hiệu dụng trên DB dev](HERO_STATS_CURRENT.md) · [Hệ số kỹ năng đã áp dụng](HERO_SKILLS_CURRENT.md). Song Tu hiện dùng tổng 100. Mức 120 chỉ dùng cho thử nghiệm.

Các số growth dưới đây chỉ dùng để tái hiện rủi ro khi thay profile trực tiếp. Xác định số phát hành theo [mục tiêu chỉ số và DPS từng nghề](C366_IMPLEMENTATION_PLAN.md).

| Nghề | HP/cấp | ATK/cấp | DEF/cấp | Hướng hiệu chỉnh |
|---|---:|---:|---:|---|
| Dưỡng Sinh | 35 | 1.4 | 2 | Hồi phục và chịu đòn, DEF phụ trợ HP |
| Trường Sinh | 28 | 2.5 | 1 | Dùng sinh lực cho pháp thuật tầm xa, ATK phụ trợ HP |
| Pháp Thể Song Tu | 22 | 2.6 | 2 | Mỗi nguồn đóng góp ngang nhau ở mốc chuẩn |

Ba giá trị tăng trưởng là đầu vào thử nghiệm. Bảy chỉ số còn lại phải được hiệu chỉnh đủ trước khi publish. Không coi ô chưa thiết kế là 0. Trường Sinh dùng HP tối đa, không tiêu hao máu khi tung chiêu.

Pháp Thể Song Tu dùng phép cộng tuyến tính theo phương án A. Tổng 120 cho 1,2 lần sát thương tại mốc chuẩn, không có thưởng theo độ đồng đều. Chạy đối chứng với tổng 100 cùng tỷ lệ ba nguồn. Chưa quyết định mở nghề đặc biệt cho chuyển nghề tự do.

## Năm Hero

| Hero | Nghề trước C366 | Nghề hiện hành | Lợi ích chính |
|---|---|---|---|
| [Băng Tuyết Thánh Nữ](heroes/HERO_1.md) | Pháp Tu | Trường Sinh | HP tăng sát thương băng |
| [Liệt Diễm Tiễn Tôn](heroes/HERO_2.md) | Kiếm Tu | Kiếm Tu | ATK chính, SPD phụ |
| [Vô Cực Kiếm Tôn](heroes/HERO_3.md) | Cường Công | Cường Thủ | DEF tăng sát thương kiếm |
| [U Ảnh Độc Tôn](heroes/HERO_4.md) | Hồn Sư | Hồn Sư | SPD tăng sát thương độc |
| [Vạn Tượng Quán Âm](heroes/HERO_5.md) | Cường Thủ | Pháp Thể Song Tu | Công, thủ và sinh lực |

## Tám nghề Creep

Giữ nhóm `creep` tách khỏi các Đạo chơi được.

| Nghề | ATK | HP | DEF | SPD |
|---|---:|---:|---:|---:|
| balanced | 40 | 30 | 30 | 0 |
| tanker | 20 | 45 | 35 | 0 |
| warrior | 60 | 20 | 20 | 0 |
| ranger | 65 | 0 | 0 | 35 |
| mage | 100 | 0 | 0 | 0 |
| assassin | 40 | 0 | 0 | 60 |
| summoner | 50 | 35 | 15 | 0 |
| support | 30 | 40 | 30 | 0 |

Nghề quyết định hệ số mặc định cho phần sát thương của kỹ năng. Hồi phục, khiên, triệu hồi và hiệu ứng khống chế giữ công thức riêng cho đến khi có thiết kế được duyệt.
