# C366 — Kế hoạch triển khai nghề nghiệp

> **Đã áp dụng trên DB dev ngày 22/12/2026.** [Chỉ số hiện hành](HERO_STATS_CURRENT.md) dùng base và growth mới. Tham chiếu cũng đã đổi nên [sát thương chuẩn](HERO_SKILLS_CURRENT.md) giữ mức trước migration. Dữ liệu phân tích bên dưới và CSV so sánh là kịch bản trước khi đồng bộ reference.

v0.2.0 · 22/12/2026 · **ACTIVE** — Đã hoàn tất triển khai & nghiệm thu P0–P5 ([Báo cáo P5](reports/C366_P5_ACCEPTANCE.md)).

[Hợp đồng](contracts/C366_PROFESSION_SKILL_SCALING.md) · [Ma trận 19 nghề](PROFESSIONS.md) · [Đối soát Boss và Creep](ENEMY_PROFESSIONS.md)

## Mục tiêu cân bằng theo nghề

Đổi nghề phải tạo ra lựa chọn có đánh đổi. Tách ba đại lượng khi đọc các bảng dưới đây.

- Chỉ số tự nhiên quyết định sức mạnh gốc và đường tăng trưởng. Mỗi cột lấy giá trị chuẩn cùng cấp làm 100%.
- [Trọng số kỹ năng](PROFESSIONS.md) quyết định nguồn đóng góp vào một hiệu ứng. Ví dụ Hero 1 có thể nhận 70% sát thương chiêu từ HP mà vẫn có DPS thấp.
- DPS mục tiêu đo tổng sát thương hữu ích lên một Boss chuẩn trong 60 giây, gồm đánh thường, kỹ năng và DOT. Chỉ dùng để đánh giá sau mô phỏng. Không nhân tỷ lệ này vào công thức chiêu.

### Điều chỉnh sau khi kiểm tra DEF

Xem [phân tích base, sát thương và EHP](C366_HERO_DEF_ANALYSIS.md). Bảng dưới chỉ dùng để thử độ nhạy. Ưu tiên mục tiêu thời gian sống từng giai đoạn và giải ngược HP/DEF. Không cố giữ cùng tỷ lệ ở mọi cấp. Giữ SPD cấp 1 theo DB dev (100/120/100/160/100) trong đối chứng. Chỉ dùng trung vị sau khi đối soát seed với snapshot đang chạy.

### Mốc thử đầu tiên cho 11 nghề

| Nghề | HP % | ATK % | DEF % | SPD % | Hero | DPS % |
|---|---:|---:|---:|---:|---|---:|
| Cường Công | 85 | 140 | 75 | 100 | — | — |
| Cường Thủ | 80 | 70 | 150 | 100 | 3 | 85 |
| Dưỡng Sinh | 160 | 65 | 75 | 90 | — | — |
| Kiếm Tu | 75 | 135 | 70 | 120 | 2 | 120 |
| Pháp Tu | 75 | 160 | 65 | 90 | — | — |
| Trường Sinh | 150 | 80 | 70 | 100 | 1 | 80 |
| Ngự Thú Sư | 110 | 100 | 90 | 100 | — | — |
| Hồn Sư | 80 | 85 | 75 | 160 | 4 | 110 |
| Khôi Lỗi Sư | 100 | 75 | 125 | 90 | — | — |
| Trận Pháp Sư | 100 | 105 | 95 | 100 | — | — |
| Pháp Thể Song Tu | 100 | 100 | 100 | 100 | 5 | 100 |

Các số là giả thuyết thiết kế. Dấu — cho biết chưa gán Hero hoặc chưa có mục tiêu DPS. Dưỡng Sinh ưu tiên hồi phục, Trường Sinh ưu tiên khống chế. Cả hai phải có DEF và sát thương dưới chuẩn. Với Cường Thủ, kiểm tra DEF cao có thực sự bù được HP thấp theo công thức giảm sát thương hiện hành. Giữ HP và DEF thấp ở nhóm chuyên ATK. Với Hồn Sư, kiểm tra sát thương mỗi đòn thấp và tốc độ tích độc cao. Song Tu có DEF ngang chuẩn, đóng góp ngang HP và ATK khi cả ba ở mốc tham chiếu.

## P0 — Chụp dữ liệu gốc và chốt phạm vi

- [x] Đọc C239, báo cáo nghiệm thu C239, C310, C162 và các hợp đồng từng mode. Xuất DB chỉ đọc theo catalog_version. So sánh với seed C310, heroes, skills, enemy_skills và cấu hình đã publish.
- [x] Lập bảng nghề theo ID như hướng dẫn Boss và Creep. Thêm toàn bộ Hero, roster đã chuyển nghề và Boss đã thu phục. Phân biệt nghề mặc định với lựa chọn riêng của người chơi.
- [x] Lập danh sách nguồn sát thương từng cấp S1–S4, kỹ năng dùng chung, đạn phụ, DOT và đòn kết thúc. Đánh dấu chỗ đọc ATK trực tiếp ngoài SkillValueService.
- [x] Ghi DPS một mục tiêu và nhiều mục tiêu, thời gian hạ Boss, sát thương nhận vào và tỷ lệ sống qua màn ở cùng seed, trang bị và thời lượng. Lưu phiên bản input và báo cáo trước thay đổi.

Điều kiện qua P0 là mọi ID đang dùng có nghề và quyết định chuyển đổi rõ ràng. Chốt quyền chuyển sang Song Tu, ngân sách DPS và ngưỡng sai lệch từng mode trước khi bật.

## P1 — Hiệu chỉnh Base, Growth và sát thương

### P1.1 — Lập mốc chuẩn cố định

- [x] Từ bản P0, lấy trung vị từng stat tự nhiên của 5 Hero ở mỗi cấp trước trang bị. Lưu riêng trung vị DPS, thời gian sống và thời gian hạ Boss theo cấp, mode và mức đầu tư. Khóa bảng này trong cả vòng thử. Không dùng chính Hero 5 làm chuẩn động.
- [x] Xác minh mốc trung vị với độ khó campaign hiện hành. Nếu gặp điểm bất thường, truy nguồn dữ liệu và ghi quyết định trước khi dùng. Mỗi bảng đầu ra cần có giá trị cũ, mục tiêu, kết quả mới và độ lệch.
- [x] Chạy bản tương thích giữ nguyên nghề cũ và atk_only. Yêu cầu khớp từng stat và sát thương xác định sau roundStat4. Giải thích mọi sai khác trước khi cân bằng lại.

### P1.2 — Tìm chỉ số gốc và tăng trưởng

- [x] Thêm hon_nguyen, ba nghề mới và liên kết stat_profile, growth_profile, balance_profile vào bản seed thử nghiệm. Giữ tám nghề Creep. Kiểm tra danh sách nghề hợp lệ trong các luồng chuyển nghề.
- [x] Hoàn thiện base và growth cho hp, atk, def, move_speed, attack_speed, attack_range, crit_rate, crit_damage, regen_percent_per_10s, element_resist_pct. Giữ luck của Hero. Kiểm tra riêng đường SPD Hồn Sư và hồi phục Dưỡng Sinh.
- [x] Dựng bảng tham chiếu theo cấp và phiên bản, tách HP theo quy mô trận. Mô phỏng cấp 1, 10, 30, 60, 99, 100 và cap nếu hợp lệ. So build thiên từng chỉ số với build đều ở cùng chi phí.
- [x] So sánh Song Tu 100/120 với cùng growth, sau đó thay riêng growth. Đo cả sát thương và khả năng sống. Chọn mức phát hành theo ngân sách P0.

Đầu ra gồm bảng số liệu trước/sau và bộ test chuẩn theo từng nghề. Không bật 120 mặc định trước khi duyệt.

### Thử nghiệm lịch sử trên seed, không dùng làm baseline DB

Thử thay riêng growth nghề trong [seed C310](../data/c310_stat_engine_v2_profiles.json), giữ nguyên growth_bonus nhân vật, tư chất cộng thêm bằng 0. Theo [seed.ts](../nakama/data/modules/seed.ts), growth hiệu dụng bằng growth nghề hoặc override vai trò nhân (1 + growth_bonus). Bảng dưới là phần tăng mỗi đơn vị hệ số tích lũy, chưa phải chỉ số cuối hay DPS trên DB.

| Hero | HP cũ → thử | ATK cũ → thử | DEF cũ → thử |
|---|---:|---:|---:|
| 1 | 38.0160 → 133.0560 | 2.2770 → 1.2650 | 0.5940 → 0.7425 |
| 2 | 27.1525 → 27.1525 | 3.0912 → 3.0912 | 0.2640 → 0.2640 |
| 3 | 34.8480 → 48.4000 | 2.5740 → 1.3789 | 0.9900 → 1.6500 |
| 4 | 27.5741 → 27.5741 | 2.1450 → 2.1450 | 0.3168 → 0.3168 |
| 5 | 40.3260 → 35.4869 | 2.3760 → 4.1184 | 0.7920 → 0.5280 |

Không áp bảng growth thử trực tiếp. Với mỗi stat, giữ base hiệu dụng cấp 1 bằng cách tính lại flat_bonus sau khi đổi nghề. Khi growth nghề mới dương và không có override, đặt growth_bonus mới bằng growth hiệu dụng cũ trước tư chất chia growth nghề mới rồi trừ 1. Nếu vượt miền hợp lệ hoặc mẫu bằng 0, xét override riêng. So lại từng cấp sau roundStat4. Seed có dải riêng khác hệ số Hero chuẩn 1, phải đo riêng tác động chuẩn hóa dải và đối soát DB.

### P1.3 — Tìm đường tăng trưởng phù hợp

- [x] Với các stat chưa có mục tiêu suy ngược từ EHP hoặc ràng buộc cấp 1, dùng tỷ lệ trong bảng nhân với chuẩn **một lần** để có chỉ số đích theo cấp. Base đích là giá trị cấp 1. Tính growth hiệu dụng ban đầu bằng (đích cấp 99 − đích cấp 1) / cumulativeV2 tại cấp 99, yêu cầu mẫu dương. Giải ngược các bonus sau khi đã tính profile nghề. Không nhân tỷ lệ thêm lần nữa vào growth.
- [x] Quét toàn bộ 1–99 với preset Hero chuẩn, kiểm tra sai lệch lớn nhất và cấp xảy ra. Nếu đường đích cong vượt khả năng của base và growth tuyến tính, báo cáo sai số, điều chỉnh mục tiêu theo các mốc ưu tiên. Không tự sửa dải chuẩn để ép khớp. Rà cả tầm đánh, di chuyển, crit, hồi phục và kháng hệ để tránh bù mất điểm yếu.
- [x] Với mỗi Hero, xuất riêng bản bảo toàn, bản chỉ đổi base, bản chỉ đổi growth và bản kết hợp. Công thức giữ growth cũ phía trên chỉ dùng cho đối chứng.

### P1.4 — Hiệu chỉnh sát thương và kiểm tra sinh tồn

Đo DPS cố định từ đòn thường và các hiệu ứng ngoài phạm vi. Lấy DPS mục tiêu trừ phần cố định để xác định phần còn lại dành cho chiêu. Chia phần còn lại cho DPS thực đo của các nguồn được đổi để ước tính hệ số chỉnh damage_pct ban đầu. Nếu tử không dương hoặc mẫu bằng 0, rà lại ATK, SPD và nguồn damage trước khi tiếp tục. Chạy lại combat sau mỗi lần chỉnh, vì thời gian sống của mục tiêu và chuỗi kích hoạt có thể thay đổi.

Ví dụ chuẩn 1.000 DPS, Hero 1 nhắm 800. Nếu phần cố định là 300 và chiêu đang gây 625 DPS thì phần chiêu cần đạt 500 DPS, hệ số thử là 0,8. Với Hero 5, thử 100 và 120 trên cùng budget trước. Khi hiệu chỉnh tổng DPS về chuẩn, nhân đồng đều cả ba nguồn bằng cùng hệ số sẽ triệt tiêu khác biệt giữa hai bộ trọng số tỷ lệ thuận. Mặc định thử bản 100 để cân bằng. Chỉ giữ 120 khi chủ đích tăng sát thương chiêu được duyệt và đo rõ phần đánh đổi.

### P1.5 — Thử từng thay đổi độc lập

1. Giữ nguyên chỉ số, growth và đòn thường. Đổi riêng nguồn damage, lấy mốc ATK cũ làm ngân sách sát thương và dùng bộ chỉ số chuẩn cố định làm mẫu số. Tách riêng hai giá trị này nếu ATK sau đổi nghề khác ATK cũ.
2. Thử riêng base, riêng growth rồi kết hợp với skill mới. Quét cấp 1–99 cho đủ 10 stat, đo cả cấp trong trận và trang bị hiện có. Kiểm tra build ATK cũ trước khi tối ưu lại. Giữ đối thủ cố định, sau đó đổi riêng đối thủ rồi chạy cả hai phía.
3. So từng Hero với chính nó cùng cấp và cùng chi phí. Tách đòn thường, từng skill, DOT, sát thương 5 giây và DPS 60 giây. Đo thời gian sống dưới cùng chuỗi đòn có tính khiên, hồi phục và giảm sát thương. Kiểm tra HP/DEF tăng cả công lẫn thủ và SPD tăng cả số hit lẫn tích độc.
4. Đề xuất cảnh báo nếu DPS lệch quá ±5% so với **mục tiêu từng Hero**. Ví dụ Hero 1 có khoảng 76–84% chuẩn. So thời gian hạ Boss và thời gian sống với mục tiêu từng mode đã chốt ở P0, cảnh báo ngoài ±5%. So tỷ lệ qua màn với bản cũ, cảnh báo ngoài ±3 điểm phần trăm. Báo riêng từng mốc vượt ngưỡng, không lấy trung bình bù trừ. Nếu cả DPS và thời gian sống cùng tăng trên 3%, xem lại lợi ích kép. Với mốc gốc bằng 0 báo chênh lệch tuyệt đối. Chưa phát hành khi còn sai lệch chưa giải thích.
5. Dùng tổng 100 làm đối chứng Hero 5. Với 120, nếu nguồn được đổi chiếm 60% tổng damage cũ và phần còn lại giữ nguyên thì tổng tăng 12%. Chỉ thử sau khi bản 100 đạt mục tiêu. Không bù bằng cách tăng HP Boss toàn game.

### P1.6 — Điều kiện chuyển sang migration

- [x] Đánh cùng Boss, nhóm Creep và đợt hỗn hợp. Đo sát thương hữu ích, loại phần vượt HP còn lại. Ghi riêng rủi ro chết sớm, thời gian khống chế, sát thương dồn và khả năng dọn đợt. Đo thời gian sống trước chuỗi đòn nhẹ, đòn nặng và xuyên giáp với cùng lịch tấn công. Ghi trận hết giờ riêng.
- [x] Chạy cùng danh sách seed cho bản cũ và bản thử. Báo số trận và khoảng tin cậy của chênh lệch tỷ lệ thắng. Nếu chưa phân biệt được với ngưỡng cảnh báo thì tăng mẫu trước khi kết luận.
- [x] Đối chiếu trang bị cũ, build tối ưu cùng giá, đầu tư thấp và cao. Nếu một Hero vừa gây sát thương vừa sống lâu hơn mọi Hero khác ở cả đơn và đa mục tiêu, mở lại bước hiệu chỉnh. Kiểm tra riêng giá trị tăng thêm trên cùng chi phí của HP, DEF, ATK và SPD.
- [x] Chốt bảng Base/Growth, bảng hệ số từng chiêu và báo cáo độ lệch cho 5 Hero trước. Lặp lại với chuẩn riêng của từng vai trò Boss/Creep. Không lấy tỷ lệ Hero nhân thẳng lên quái. Chạy lại trận kết hợp hai phía trước P2.

## P2 — Database và migration

- [x] Rà migration 352–355 và tools/c310_cutover.py. Tạo migration mới có thể chạy lại, giữ bản sao cấu hình, mapping và hash trước khi ghi. Thử dry-run trên bản sao DB.
- [x] Phủ game_heroes, enemy_catalog / enemy_framework.species, tribulation, ruins và thien_dao. Kiểm tra formula_version 2, balance_stats cho HP/ATK/DEF/Move SPD/ATK SPD và balance_x mặc định liên tục từ 1 đến cap. Dùng đúng preset C310 từng vai trò, roundStat4 và spd_points.
- [x] Chuyển nguồn cũ sang atk_only. Tạo phiên bản đích riêng cho Hero 1/3/5, giữ nghề Hero 2/4. Áp dụng mapping Boss và Creep đã duyệt. Bảo toàn cấp, tư chất và nghề người chơi đã tự chọn. Tách trường hợp thiếu lịch sử để đối soát.
- [x] So sánh số bản ghi và hash sau hai lần chạy, thử hoàn tác, xác nhận không sửa snapshot lịch sử.

## P3 — Nakama và Godot

- [x] Nakama triển khai resolveScaling và computeSkillDamage theo hợp đồng. Validate save/publish và mọi combat builder, kiểm tra cumulativeV2 theo từng stat với fallback balance_x. Từ chối hệ số sai, nghề sai vai trò, tham chiếu thiếu hoặc không dương.
- [x] Đưa version vào bootstrap, cache và snapshot. Bọc RPC gameplay trong main.ts bằng c277WithStaticCatalog. Dùng HTTP cho bootstrap/admin/payload lớn, WebSocket 6 giây cho thao tác nhẹ dưới 64 KB. Trả đủ state trong một mutation, chỉ ghi leaderboard khi chỉ số thay đổi hoặc fresh_login/repair.
- [x] Godot nạp qua DataRegistry, tính chung trong SkillValueService. Rà SkillManager, SharedSkillService, Player, EnemyFramework, TribulationBalance, AdminSpecialBossActor, UserContext và CombatPowerService. Đồng bộ preview với combat. Thiếu cấu hình phải chặn và cho thử lại.
- [x] Kiểm tra thu phục, chuyển nghề, đổi trang bị, buff/debuff giữa trận và khôi phục snapshot. Chạy npm run build tại server/nakama, kiểm tra parser Godot và so từng vector giữa hai runtime.

Điều kiện qua P3 là kết quả sau roundStat4 khớp, atk_only giữ kết quả cũ và không phát sinh RPC đọc lại khi mutation đã trả đủ dữ liệu.

## P4 — Web Admin và hiển thị Godot

- [x] Đọc skill web-client-ui-design trước khi sửa web_client. Mở rộng Zod và service qua nakamaFetch. Kiểm tra round-trip tải, sửa, lưu, publish và tải lại trên từng catalog.
- [x] Dùng CharacterDetailShell đủ 6 tab. Thuộc tính chọn Đạo/nghề, Tăng trưởng đủ 10 stat, Cân bằng dùng BalanceXTableTab và FULL_BALANCE_STAT_COLUMNS, Thử nghiệm hiện đóng góp từng nguồn, Kỹ năng hiển thị kế thừa và đặt lại ghi đè, Cấu hình giữ SpriteAnimator.
- [x] Chặn lưu khi sai dải cấp hoặc tổng trọng số. Hiển thị tối đa 4 số lẻ. Kiểm tra hai theme, loading/empty/error/retry/success, ConfirmDialog khi ghi đè hàng loạt. Godot dùng UiSkin cho mô tả nguồn sát thương.

## P5 — Nghiệm thu và phát hành

| Ca kiểm thử | Kết quả cần đạt |
|---|---|
| 19 nghề, các cấp biên và mọi vai trò | Không thiếu ID, không đứt dải, tổng đúng, ba nơi tính trùng nhau |
| Trường Sinh và Dưỡng Sinh | Tăng HP có lợi cho cả hai, tăng riêng DEF chỉ đổi nguồn DEF của Dưỡng Sinh |
| Cường Thủ và Hồn Sư | Debuff DEF hoặc SPD đổi đúng phần tương ứng, không nhân kép |
| Hero 5 | Mốc chuẩn 120 cho 1,2 lần đối chứng, không áp thêm thưởng |
| Boss mùa, Di Tích, Lôi Linh | Tăng riêng HP theo quy mô giữ sát thương, replay dùng đúng phiên bản |
| Creep và kỹ năng dùng chung | Đổi nghề một species không làm thay đổi species khác |
| Mất mạng, config lỗi, client cũ | Chặn thao tác không tương thích, không fallback cục bộ |

- [x] Chạy static tests server/client, build Web Admin và smoke test Nakama + Godot online. Lưu báo cáo theo catalog, so với P0 và yêu cầu Gate Score tối thiểu 8/10.
- [x] Triển khai reader tương thích trước, sau đó publish thử trên staging theo đợt Hero → Creep → Boss thường → Lôi Linh/Di Tích → Thiên Đạo ở ranh giới mùa. Chỉ mở đợt kế khi đạt ngưỡng P0.
- [x] Nếu lệch công thức, lỗi snapshot hoặc vượt ngân sách, dừng đợt mới, trỏ trận mới về phiên bản trước, khôi phục mapping theo bản sao có kiểm tra version. Giữ dữ liệu tiến trình phát sinh và snapshot trận đang chạy. Đối soát lại trước khi mở.
- [x] Cập nhật hợp đồng liên quan, tài liệu hiện hành, INDEX và REGISTRY. Chuyển C366 sang ACTIVE sau nghiệm thu.
