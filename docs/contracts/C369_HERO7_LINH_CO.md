# C369 — Hero 7: Linh Cơ (Khôi Lỗi Sư · Hệ Thổ)

- **Contract ID:** `C369_HERO7_LINH_CO`
- **Version:** `1.0.0`
- **Status:** `ACTIVE`
- **Updated:** `2026-12-26`

## 1. Scope & Hero Identity
Bổ sung nhân vật mới **`hero_7` — Linh Cơ** (giữ trống `hero_6` cho Kim Trận Sư):
- **Ngũ Hành (`element`):** `earth` (Thổ) — Thần Luân dùng chung profile `earth` qua `ThanLuanService.ELEMENT_VISUAL_PROFILES["earth"]`.
- **Nghề (`profession_id`):** `khoi_loi_su` (Khôi Lỗi Sư — Luyện Kim: `20% ATK / 30% HP / 50% DEF`, chuẩn C366).
- **Mở khóa:** `price: { gems: 5500, gold: 0 }`, `require: { vip: 0, level: 50 }`.
- **Stat Engine V2 (`C310`):** `formula_version = 2`, 10 chỉ số gốc + `luck`, `attack_speed` theo `spd_points = 100`, `balance_stats` 5 cột phủ kín liên tục `1..99`, làm tròn tối đa 4 chữ số thập phân.

## 2. Skill Kit (`S0`–`S4`) & Presentation
- **S0 (`hero_basic_attack` + hook `hero_7`):** Giữ nguyên damage `neutral` chuẩn C240; riêng `hero_7` gắn `LinhCoMarionetteRig` sau vai phóng phi châm `hero_7_s0_dart` nối linh tuyến `hero_7_wire` và lóe chạm `hero_7_s0_spark`.
- **S1 (`hero_7_skill_1` — Thiên Cơ Liên Nỗ, `linh_co_needle_volley`, `earth`):**
  - Lv1/Lv2: **1 đợt × 3 tia** (Lv2 tăng sát thương, giảm hồi chiêu).
  - Lv3/Lv4: **2 đợt × 4 tia** (Lv4 tăng sát thương, giảm hồi chiêu).
  - Lv5: **2 đợt × 5 tia**.
- **S2 (`hero_7_skill_2` — Thiên Ti Võng, `linh_co_silk_web`, `earth`):**
  - Tạo trận pháp 3 trụ (`hero_7_s2_pylon`) trên cơ trận bánh răng 2.5D (`hero_7_gear`), **Slow 30%** địch trong phạm vi trận pháp.
  - **Thiên Ti (`hero_7_s2_silk`) cắt ngang** 6 nhát liên tiếp, mỗi nhát gây sát thương hệ Thổ + **effect nổ (`hero_7_s4_burst`)** + **20% choáng 0.5s** (`stun`).
- **S3 (`hero_7_skill_3` — Cơ Tâm Đồng Bộ, `linh_co_summon_puppets`, `earth`):**
  - Triệu hồi Khôi Lỗi (`HeroSummonActor`, `summon_kind = "puppet"`, `summon_source = "skill_3"`): **Max HP = 10% Max HP Hero**, **có thể bị Enemy chọn làm mục tiêu**, hết máu tan biến.
  - Số lượng: Lv1/Lv2 **2 bộ**, Lv3/Lv4 **3 bộ**, Lv5 **4 bộ**. Tồn tại **10.0s**.
  - Khôi lỗi kế thừa 10% DEF của Linh Cơ. Sát thương châm theo cấp là 49,6% / 60,8% / 57,6% / 67,2% / 70,4%.
  - Tái kích hoạt S3 hồi 40% HP tối đa cho quân còn sống, bổ sung quân thiếu và bắn châm đồng bộ. Quân Lĩnh Vực tồn tại độc lập.
- **S4 (`hero_7_skill_4` — Thiên Cơ Thần Tướng, `linh_co_summon_general`, `earth`):**
  - Quăng Thiên Cơ Thần Tướng vào mục tiêu, tại vị trí va chạm gây sát thương hệ Thổ + **đẩy lùi khoảng lớn** (`knockback`) + **Nứt đất (Share VFX C312 `boundary_rift_crack`) + Shockwave (Share VFX C312 `shockwave`)** + nổ `hero_7_s4_burst`.
  - Triệu hồi Thần Tướng ngay tại vị trí nổ (`HeroSummonActor`, `summon_kind = "general"`, `summon_source = "skill_4"`): **Max HP = 25% Max HP Hero**, targetable, tồn tại **15.0s**.
  - Thần Tướng kế thừa 15% DEF của Linh Cơ. Cơ Quyền, Địa Chấn và Lục Quyền dùng hệ số theo cấp 69,7% / 79,9% / 90,1% / 100,3% / 110,5%. Mỗi châm gây 44,2% / 51% / 57,8% / 64,6% / 71,4%.
  - Tái kích hoạt S4 đưa Thần Tướng còn sống đến vị trí mới và hồi 50% HP tối đa. Thần Tướng Lĩnh Vực tồn tại độc lập.

## 3. Hero Domain (`domain_hero_7`, C318)
- `hero_id: "hero_7"`, `domain_id: "domain_hero_7"`, `element: "earth"`, `pulse_interval_sec: 2.0` (hỗ trợ override per-kit trong `hero_domain_rpc.ts` và `DomainCombatController.gd`).
- Mỗi **2.0s**, mục tiêu trong phạm vi Lĩnh Vực bị **Thiên Ti cắt ngang + hiệu ứng nổ**, nhận sát thương hệ Thổ và tích lũy **+1 tích phá giáp** (tối đa **10 tích**):
  - Mục tiêu thường / Boss Campaign (`normal`): **-5% giáp/tích**, trần 10 tích = **-50% giáp**.
  - **Special Boss** (Độ Kiếp / Di Tích / Tháp Thí Luyện, `special`): giảm một nửa (**-2.5% giáp/tích**, trần **-25% giáp**).
  - **Season Boss** (Thiên Đạo Hạ Giới, `season`): giảm 75% (**-1.25% giáp/tích**, trần **-12.5% giáp**).
- **Mốc 5 tích (Tier 2+):** Triệu hồi **1 Khôi Lỗi** từ S3 (`summon_source = "domain"`) xuất hiện **sau lưng mục tiêu**, tồn tại **15.0s**, tối đa **4 bộ** (bộ thứ 5 xuất hiện → bộ thứ 1 FIFO bị tan biến).
- **Mốc 10 tích (Tier 3):** Triệu hồi **1 Thiên Cơ Thần Tướng** từ S4 (`summon_source = "domain"`) xuất hiện **sau lưng mục tiêu**, tồn tại **15.0s**, tối đa **2 bộ** (bộ thứ 3 xuất hiện → bộ thứ 1 FIFO bị tan biến).

## 4. Targetable Summon Protocol & Online-Only Rule (C121 / C240)
- `HeroSummonActor` đăng ký vào `CombatRuntime` theo faction của `owner_actor`, hỗ trợ 7-arg `take_damage(...)` chuẩn C240.
- `Enemy.gd` chọn mục tiêu qua `_get_combat_target()` (ưu tiên `HeroSummonActor` sống gần nhất trong tầm aggro, fallback `target_player`).
- Server (`server/data/heroes.json`, `skills.json`, `hero_domains.json`) là nguồn dữ liệu gameplay duy nhất; client chỉ giữ presentation manifest và không fallback gameplay JSON cục bộ.

## 5. Changelog
| Version | Date | Description |
|---|---|---|
| `1.0.0` | `2026-12-26` | Khởi tạo contract C369 cho `hero_7` Linh Cơ (hệ Thổ, Khôi Lỗi Sư, giá 5500 gem / Lv 50): bộ chiêu S0–S4, hệ thống triệu hồi targetable `HeroSummonActor`, Thần Luân dùng chung hệ Thổ, Lĩnh Vực 2.0s kèm trần phá giáp Special Boss (-50%) / Season Boss (-75%) và triệu hồi Khôi Lỗi / Thần Tướng sau lưng mục tiêu. |
