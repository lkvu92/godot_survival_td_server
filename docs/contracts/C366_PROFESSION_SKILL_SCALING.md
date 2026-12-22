# C366 — Nghề nghiệp và sát thương đa chỉ số

Version: 0.3.0 · ACTIVE · Phụ thuộc [C310](C310_STAT_ENGINE_V2.md) và [C239](C239_LEVELLED_ENEMY_FRAMEWORK.md)

## Changelog

| Version | Ngày | Thay đổi |
|---|---|---|
| 0.3.0 | 2026-12-22 | Chuyên môn hóa Boss, cố định tham chiếu lúc sinh và giữ mốc HP mùa. |
| 0.2.1 | 2026-12-22 | Đồng bộ base, growth, reference và mô tả 5 Hero. Giữ budget_atk_curve và trọng số 100. |
| 0.2.0 | 2026-12-22 | Hoàn tất triển khai & nghiệm thu P0–P5 ([Báo cáo nghiệm thu](../reports/C366_P5_ACCEPTANCE.md)); tách DPS mục tiêu khỏi trọng số chiêu, chốt Song Tu 100 mặc định |
| 0.1.1 | 2026-12-22 | Tách ngân sách ATK cũ khỏi mẫu số ATK mới |
| 0.1.0 | 2026-12-22 | Đề xuất 19 nghề, dữ liệu tính sát thương, tương thích và kiểm thử |

[Bảng nghề](../PROFESSIONS.md) · [Kế hoạch](../C366_IMPLEMENTATION_PLAN.md)

## Điều kiện cân bằng

Áp dụng [quy trình P1](../C366_IMPLEMENTATION_PLAN.md) trước phát hành. Tỷ lệ chỉ số nghề chỉ dùng để thiết kế base và growth. DPS mục tiêu là đầu ra đo combat. Hai nhóm tỷ lệ này không phải hệ số nhân runtime. Đóng băng budget_atk theo mốc P0, hiệu chỉnh damage_pct theo từng nguồn sau khi đo đòn thường. Song Tu thử 100 trước, 120 là nhánh thử riêng.

## Dữ liệu đề xuất

Ví dụ phần mở rộng của snapshot chiến đấu đã giải quyết đầy đủ cấu hình cho một nguồn sát thương. Các giá trị tham chiếu chỉ dùng cho test.

```json
{
  "formula_version": 2,
  "scaling_version": 1,
  "profession_id": "truong_sinh",
  "dao": "luyen_khi",
  "mode": "weighted",
  "weights": {"atk":30,"hp":70,"def":0,"attack_speed":0},
  "reference": {"atk":1000,"hp":10000,"def":500,"attack_speed":100},
  "budget_atk": 1000,
  "damage_pct": 150
}
```

Lưu trọng số theo nghề, ghi đè tùy chọn theo nhân vật và theo từng nguồn sát thương ở cấp kỹ năng. Thứ tự ưu tiên từ cao xuống thấp là cấp kỹ năng, nhân vật, nghề. Mỗi ghi đè thay cả bộ bốn số và ràng buộc theo nghề. Khi đổi nghề phải giải lại, bỏ ghi đè thuộc nghề cũ. Dữ liệu hữu hạn, không âm, tối đa 4 chữ số thập phân, tham chiếu dương. Tổng đúng 100, riêng phap_the_song_tu cho phép 120 trong phiên bản thử nghiệm. Đối chứng 100 dùng 33.3334/33.3333/33.3333.

## Giao diện và phép tính

- `resolveScaling(catalogVersion, role, characterId, professionId, skillId, skillLevel, effectId, level)` trả mode, weights, reference và nguồn ghi đè. Đóng băng phiên bản cùng snapshot.
- `computeSkillDamage(snapshot, stats, damagePct)` trả sát thương thô và đóng góp theo nguồn. Server, Godot và preview dùng cùng vector kiểm thử.
- Với mỗi cấp, dựng R từ bộ chuẩn V2 cùng catalog, vai trò, nghề và nhân vật ở mức đầu tư chuẩn đã duyệt. Lưu ATK chuẩn trước chuyển đổi ở budget_atk dương. R.atk là ATK chuẩn sau chuyển đổi. Không lấy R từ build hiện tại. Lưu bảng chuẩn có phiên bản. S là chỉ số thực sau buff/debuff ở thời điểm chốt sát thương của chiêu, HP là Max HP người tung chiêu, SPD tính bằng điểm. Loại hệ số tăng HP riêng cho quy mô trận khỏi cả S và R trước khi tính.

```text
base = budget_atk × damage_pct / 100
part[i] = base × weights[i] / 100 × S[i] / R[i]
raw = roundStat4(sum(part))
```

Chỉ làm tròn tổng ở bước này. Giữ pipeline crit, giảm sát thương, kháng hệ hiện hành. Nếu S = R, ví dụ trên cho 450 + 1050 = 1500. Tăng riêng HP thêm 10% cho 1605. Với cùng mốc, Song Tu 40/40/40 cho 1800. Không chia lại cho 120.

Áp dụng một lần trên mỗi nguồn sát thương. Hit phụ, DOT hoặc nổ kế thừa damage đã tính chỉ nhân hệ số riêng. DOT có công thức độc lập cần khai báo nguồn riêng. Không đổi % máu mục tiêu, đòn thường, khiên, hồi phục, CC, số đạn hay tần suất đánh ở đợt đầu. Với chiêu có tần suất phụ thuộc SPD, chặn thêm trọng số SPD nếu chưa duyệt kiểm thử DPS.

## RPC và tương thích

Không thêm RPC. Giữ request bootstrap hiện hữu. Trong dữ liệu trả về, liên kết cấu hình nghề và bảng tham chiếu theo catalog_version, gửi một lần qua HTTP. Snapshot trận lưu phiên bản, ID và đầu vào đủ để tái tạo phép tính. Admin save/publish nhận phần mở rộng trên trong cấu hình tương ứng, trả bản đã kiểm tra hoặc lỗi chỉ rõ field. Không nhận hệ số do người chơi gửi.

Giữ request C310 `v2_change_profession` với `{"character_id":"hero_1","new_profession_id":"truong_sinh","level":10}` và `v2_capture_boss` với `{"character_id":"huyen_minh_kiem_de"}`. Giữ response hiện hành, bổ sung nghề đã giải quyết và phiên bản cấu hình trong snapshot khi thành công. Kiểm tra quyền nghề đặc biệt phía server, giữ cấp và tư chất. Từ chối nghề Creep cho roster.

Dữ liệu được chuyển đổi nhưng chưa bật dùng mode `atk_only` tường minh với công thức cũ. Không tự chuyển sang mode này khi thiếu cấu hình. Snapshot lịch sử đọc theo phiên bản cũ, V1 chỉ dành cho replay/audit. Online-only, thiếu mạng, cấu hình sai hoặc lệch phiên bản thì chặn trận và mutation, cho tải lại từ server. Không dùng JSON cục bộ.

## Hiệu chỉnh 0.2.1

Áp dụng cột thử của [bảng chỉ số](../reports/C366_HERO_LEVEL_COMPARISON.md) cho bốn stat và cập nhật cùng lúc hero_reference_curves. Cột damage thử giữ reference cũ chỉ là phép đo độ nhạy. Ở chỉ số tự nhiên sau đồng bộ, dùng cột damage DB. Giữ các dải hiện hành và cơ chế chuyển nghề. Seed V2 phải bảo toàn formula_version, balance_stats, combat_rates, profession_id, scaling_override và scaling_config. Không đổi wire format hay RPC.

## Boss v0.3.0

[Phạm vi và kiểm chứng](../ENEMY_PROFESSIONS.md). Boss dùng profession_id và scaling_mode weighted. Các giá trị đã tính theo V2 và hệ khi sinh là reference_override cho bốn chỉ số. budget_atk bằng ATK đầu trận. HP là HP tối đa, loại hệ số tăng theo quy mô khỏi cả tử và mẫu. Dùng cùng hàm resolve_scaling_c366 và compute_skill_damage_c366 trước nhân hệ số chiêu. Giữ đòn thường, phần trăm HP mục tiêu, sát thương cố định và hiệu ứng riêng. Khi không có buff, sức mạnh nguồn bằng ATK V2. Pháp Tu chỉ lấy ATK.

Giữ request hiện hành. Bản chụp Di Tích mới thêm boss_profession_id và boss_scaling_mode. Trận cũ thiếu mode tiếp tục đường ATK. Không thay đổi bản ghi trận, cấp nghề của người chơi hoặc catalog Creep. Không nạp JSON gameplay cục bộ khi mất kết nối.
