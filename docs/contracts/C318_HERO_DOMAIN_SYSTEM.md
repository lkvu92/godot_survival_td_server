# C318 · Hệ Thống Lĩnh Vực (`Hero Domain System`)

Version: 1.2.1 · Status: ACTIVE · Updated: 2026-12-18

## Contract

Hệ Thống Lĩnh Vực (`domain`) là tính năng bồi dưỡng và chiến đấu theo từng Hero (`hero_1`..`hero_5`), mở khóa khi **User đạt Lv.70** (không yêu cầu Pháp Tắc đạt cấp tối đa) và áp dụng cho các Hero đã sở hữu đạt **`hero.level >= 70`**. Toàn bộ cấu hình 30 cấp, 5 bộ kit Hero, tỷ lệ nâng cấp, pity tích lũy, RNG, kinh tế vật phẩm và Battle-Start Snapshot do Nakama & PostgreSQL làm nguồn chuẩn duy nhất; Client không có fallback offline (`C121`).

---

### 1. Mở khóa, Vật phẩm & Nguồn cung cấp

- **Feature Gate (`feature_unlocks.json` / `feature_unlocks.ts`)**:
  - `id: "domain"`, `required_user_level: 70`, `display_name: "Lĩnh Vực"`, `tour_id: "domain_v1"`.
- **Vật phẩm mới (`server/data/items.json` / `game_items`)**:
  1. `domain_stone` (**Ý Cảnh Chi Thạch**, `material`, `epic`, stackable):
     - **Ải Chiến dịch Lv.70+** (`Arc 9: stage_9_01..10` & `Arc 10: stage_10_01..10`): dòng rơi độc lập (không gộp `group: "rune"`) trong cả đánh thường và Càn Quét (`sweepRewardTable`): `Normal (30%, 2–5)`, `Epic (45%, 4–9)`, `Legend (65%, 6–15)`, Boss cuối `9_10`/`10_10` (`100%, 8–25`).
     - **Boss Thiên Đạo (`thien_dao.json` → `challenge_rewards`)**: Thua hợp lệ `50` viên, Thắng hợp lệ `200` viên (đồng bộ với `talisman_heavenly_crystal_high`, `rune_*_high`, `law_fragment_high`).
  2. `domain_enhance_charm` (**Ý Cảnh Phù**, `consumable`, `rare`, stackable, `attributes: { upgrade_context: "domain", success_rate_multiplier: 1.5, can_sell: false }`):
     - **Huyền Thiên Các (`store_materials`, tab `charms`)**: **`75,000` Gold** hoặc **`300` Gems** / 1 phù (giá bằng *Cường Hóa Phù*, *Ngộ Đạo Phù*, *Pháp Tắc Phù*). Tiêu hao dù nâng cấp thành công hay thất bại.

---

### 2. Quy tắc 30 Cấp, Kinh tế & Pity

- **3 Tầng × 10 cấp**: Tầng 1 (`Lv.1–10`), Tầng 2 (`Lv.11–20`), Tầng 3 (`Lv.21–30`).
- **Đá cần mỗi cấp mục tiêu `L`**: Khởi điểm `4` viên ở `Lv.1`, bước tăng theo cụm 3 cấp tăng dần (`+1 → +2 → +3 → +4 → +5 → +6 → +7 → +8 → +10 → +12`) lên `177` viên ở `Lv.30` (tổng `1,912` viên).
- **Vàng mỗi lần đập**: Khởi điểm `20,000`, bước tăng theo cụm 3 cấp tăng dần (`+3k → +4k → +6k → +8k → +11k → +14k → +18k → +24k → +32k → +41k`) lên `500,000` ở `Lv.30` (tổng `4,893,000` Vàng).
- **Tỷ lệ gốc (`base_rate_pct`) & Pity (`pity_step_pct = base_rate_pct`)**:
  - `1–3: 100%`, `4–6: 90%`, `7–9: 80%`, `10–12: 70%`, `13–15: 60%`, `16–18: 50%`, `19–21: 37.5%`, `22–24: 25%`, `25–27: 15%`, `28–30: 7.5%`.
  - `effective_rate_pct = min(100.0, base_rate_pct * (1 + fail_count) * (use_charm ? 1.5 : 1.0))`.
  - Thành công: `level = L`, `fail_count = 0`. Thất bại: giữ `level`, `fail_count += 1`.
- **Khuếch đại Lĩnh Vực (`domain_amp_pct`)**: Bước tăng tăng dần `+1% → +6%` (`2%..100%`).
- **Bán kính (`radius_px`)**: Bước tăng tăng dần `+2 → +13 px`, cân chỉnh theo viewport `720×1280`: `1..10: 250..280`, `11..20: 285..345`, `21..30: 353..450`.

---

### 3. Schema PostgreSQL

- `game_hero_domain_config`: `id TEXT PRIMARY KEY DEFAULT 'default'`, `unlock_user_level INT NOT NULL DEFAULT 70`, `unlock_hero_level INT NOT NULL DEFAULT 70`, `max_level INT NOT NULL DEFAULT 30`, `stone_item_id TEXT NOT NULL DEFAULT 'domain_stone'`, `charm_item_id TEXT NOT NULL DEFAULT 'domain_enhance_charm'`, `charm_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5`, `pulse_interval_sec DOUBLE PRECISION NOT NULL DEFAULT 1.5`, `version INT NOT NULL DEFAULT 1`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- `game_hero_domain_levels`: `level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 30)`, `tier INT NOT NULL CHECK (tier BETWEEN 1 AND 3)`, `stone_cost INT NOT NULL`, `gold_cost BIGINT NOT NULL`, `base_rate_pct DOUBLE PRECISION NOT NULL`, `pity_step_pct DOUBLE PRECISION NOT NULL`, `radius_px INT NOT NULL`, `domain_amp_pct DOUBLE PRECISION NOT NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- `game_hero_domain_kits`: `hero_id TEXT PRIMARY KEY`, `domain_id TEXT NOT NULL`, `display_name TEXT NOT NULL`, `element TEXT NOT NULL`, `description TEXT NOT NULL`, `self_stats JSONB NOT NULL`, `tier_effects JSONB NOT NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- `player_hero_domains`: `user_id TEXT NOT NULL`, `hero_id TEXT NOT NULL`, `level INT NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 30)`, `fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0)`, `attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0)`, `unlocked_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `PRIMARY KEY (user_id, hero_id)`. *(Lưu trữ scoped theo character/server generation nhất quán với C286/C308).*
- `player_hero_domain_mutations`: `user_id TEXT NOT NULL`, `client_mutation_id TEXT NOT NULL`, `response JSONB NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `PRIMARY KEY (user_id, client_mutation_id)`.
- `hero_domain_admin_audit`: `id BIGSERIAL PRIMARY KEY`, `actor TEXT NOT NULL`, `action TEXT NOT NULL`, `revision TEXT NOT NULL`, `details JSONB NOT NULL DEFAULT '{}'::jsonb`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

Overlay cấu hình vào `progression.hero_domains` trong `get_config_bootstrap`, `get_game_config` và `C277StaticCatalog`.

---

### 4. RPC Payloads & Quy tắc Vận hành

1. **`get_hero_domain_state`** (WebSocket, authenticated, version-gated, feature-gated `"domain"`, bọc `c277WithStaticCatalog`):
   - Request: `{}`
   - Response: `{ success: true, config_version, config, levels, kits, heroes, domain_stone_count, domain_charm_count, gold }` *(mỗi entry trong `heroes` gồm `domain_amp_pct`, `element_affinity`, `effective_domain_amp_pct`, `self_stats`, `next_quote`, ...)*
2. **`attempt_hero_domain_upgrade`** (WebSocket, authenticated, version-gated, feature-gated `"domain"`, bọc `c277WithStaticCatalog`):
   - Request: `{ hero_id: string, use_charm: boolean, client_mutation_id: string }`
   - Response: `{ success: true, replayed: boolean, hero_id, upgraded: boolean, rolled_rate_pct, level, fail_count, attempts, next_quote, domain_stone_count, domain_charm_count, gold, combat_power }`
   - Error codes: `FEATURE_LOCKED`, `INVALID_REQUEST`, `HERO_NOT_OWNED`, `HERO_LEVEL_TOO_LOW`, `MAX_LEVEL_REACHED`, `INSUFFICIENT_MATERIALS`, `INSUFFICIENT_GOLD`, `INSUFFICIENT_CHARM`, `CONFLICT`.
   - Idempotency: kiểm tra `player_hero_domain_mutations` trước khi trừ tài nguyên hoặc roll RNG; `log_economy` C277 (`economyProfileBegin` / `economyProfileCommit`) khi `LOG_ECONOMY_ENABLED=true`.
   - Leaderboard guard: chỉ gọi `writePlayerLeaderboardRecords` khi `upgraded === true` (thực sự đổi `combat_power`).
3. **`admin_hero_domain_get`** / **`admin_hero_domain_save`** (HTTP, admin-only, CAS `expected_revision`, audit log, invalidate `C277StaticCatalog`).

---

### 5. Tích hợp Combat, Áp chế & C308 Thiên Đạo

- **Quy tắc Áp chế (`DomainRules`)**:
  - Uy áp thực chiến của mỗi chủ thể (`EffectiveAmp`, dùng chung cho cả A và B):
    $$\text{EffectiveAmp} = \text{round4}\!\left(\text{domain\_amp\_pct} \times \left(1 + \frac{\operatorname{clamp}(\text{element\_affinities}[el],\; 0,\; 400)}{500}\right)\right)$$
  - Battle-Start Snapshot & RPC state trả kèm `domain_amp_pct` (gốc), `element_affinity` (tư chất hệ tương ứng đã clamp `[0, 400]`) và `effective_domain_amp_pct` (`EffectiveAmp`); Tâm Ma Tháp tính `demon_domain_amp_pct` bằng `EffectiveAmp` theo hệ Tâm Ma.
  - Chủ thể $A$ (`EffectiveAmp = A`) đánh mục tiêu $B$ trong vùng giao thoa (`B = EffectiveAmp(B)` nếu đang bật Lĩnh vực và nằm trong bán kính giao thoa `dist <= radius_A + radius_B`, ngược lại `B = 0`):
    - `B == 0`: `100%` sát thương & `100%` thời gian hiệu ứng.
    - `A > B > 0`: $r = (A - B) / A \Rightarrow \text{damage} = \max(1.0,\; \text{c240\_dmg} \times r)$, $\text{duration} = \text{base\_dur} \times \max(0.10,\; r)$.
    - `A <= B`: $\text{damage} = 1.0$, $\text{duration} = \text{base\_dur} \times 0.10$.
- **5 Kit Hero**:
  - `hero_1` (`water`): Làm chậm → 3 Hàn Ấn Đóng băng `0.6s` → Vỡ băng nổ lan `+18%` ST Thủy.
  - `hero_2` (`fire`): Xung nhiệt + Tích **Hỏa Ấn (max 3)** khi trúng đòn trực tiếp trong vực (ICD `0.25s`), rời vực sau `2.0s` reset ấn & kích thiêu `số_ấn × (25→40% ATK)` (trần `120% ATK`, ICD `4s`) → Tầng 2 (`>= 2 ấn`) giảm `12→20% DEF` + nổ Hỏa Ấn dưới chân (`55→85% ATK`, không hoa sen) → Tầng 3 (`3 ấn`) Steal HP `1.0% → 5.5%` sát thương thực (`+0.5%/cấp`, gộp cửa sổ `0.20s`, trần `10% Max HP/s`).
  - `hero_3` (`earth`): Kiếm áp đẩy lùi `25px` → Địa Kiếm `Bleed` + `30%` Choáng `0.45s` → Găm `1 Tàn Ảnh Kiếm` S4 + `+15%` ST Thổ.
  - `hero_4` (`wood`): Chướng khí + `1 Độc` (S3) → Giảm `ATK_SPD` & `DEF` → Thực Hồn Độc Bạo `1.5% Max HP` + Lá Chắn Độc.
  - `hero_5` (`metal`): Phật quang + `Weaken` → Phật Chung `Root 0.7s` + đẩy lùi → Thanh tẩy mỗi `6s` + Trụ Quang `+1.2→2.0% Max HP`.
- **Battle-Start Snapshot Freeze & C308 Verifier**:
  - Đóng băng `domain_snapshot` lúc vào trận cho Chiến dịch, Thiên Kiếp, Tâm Ma Tháp (Tâm Ma tầng 70+ mang `demon_base_domain_amp_pct` `30% → 90%` và `demon_domain_amp_pct` đã tính `EffectiveAmp` theo hệ Tâm Ma), Di Tích và **Thiên Đạo (`arena_build`, Boss S5 mang `domain_amp_pct = 60%`)**.
  - Cập nhật `C308` `build-envelope verifier` trên Nakama để cộng `self_stats` và trần DPS Lĩnh Vực vào ngưỡng xác thực, ngăn false-positive `flagged`.
  - Cập nhật `combat_power.ts` & `CombatPowerService.gd` (`breakdown.domain` khớp 1:1 theo `C118`).

---

## Changelog

- **1.0.0** (`2026-12-18`): Khởi tạo Contract `C318` (Schema DB PostgreSQL, vật phẩm `domain_stone` & `domain_enhance_charm`, nguồn rơi Arc 9–10 & Thiên Đạo, kinh tế 30 cấp + pity `7.5%` cấp 30, RPCs `get_hero_domain_state`/`attempt_hero_domain_upgrade`/`admin_hero_domain_*`, quy tắc Áp chế, 5 kit Hero và tích hợp C308/Combat Power).
- **1.0.1** (`2026-12-18`): Hoàn tất **M1 Backend & PostgreSQL**: Thêm `hero_domains.json`, `domain_stone` & `domain_enhance_charm` (`items.json` / shop `progression.json`), drop Arc 9–10 (`c301_thien_ma_authoring.json`) & Thiên Đạo (`50/200` + Boss S5 `domain_amp_pct=60`), feature gate Lv.70; triển khai `hero_domain_rpc.ts`, gắn `domain_snapshot` vào Campaign/Trial Tower/Ruins/Tribulation/Thiên Đạo, cập nhật `combat_power.ts` & `verifyThienDaoEnvelopeReport`; `npm run build` + `verify_runtime.cjs` PASS, `node server/tests/test_c318_hero_domain.cjs` PASS, đồng bộ PostgreSQL local (`apply_c318_hero_domain_local.cjs`) verified.
- **1.0.2** (`2026-12-18`): Hoàn tất **M2 Client Core**: Triển khai `DomainRules.gd`, `DomainService.gd`, `DomainRuneEmitter2D.gd`, `DomainFieldEffect2D.gd` v2 (`C307` + Adaptive LOD), `DomainCombatController.gd` (Area2D-free 10 Hz + 1.5s pulse + Clash + 5 kit Hero), `CombatPowerService.gd`, tích hợp `Player.gd`/`Enemy.gd`/`SkillManager.gd`/Thiên Đạo/Tháp/Di Tích; Godot headless compile & `run_static_tests.ps1` PASS.
- **1.0.3** (`2026-12-18`): Hoàn tất **M3 Assets & AtlasRegistry**: Sinh & chuẩn hóa RGBA `alpha=0` toàn bộ 35 PNG Lĩnh Vực + Item UI, đăng ký `AtlasRegistry.gd` & `atlas_registry.json` (`spritesheet_vfx` + `get_vfx_frames`), Godot headless reimport + `ATLAS_CHECK missing=0` + `run_static_tests.ps1` PASS.
- **1.0.4** (`2026-12-18`): Hoàn tất **M4 Godot UI & Navigation**: Tạo `DomainInfoDialog.gd`, `DomainScreen.tscn/.gd` (đủ 4 trạng thái Loading/Empty/Error/Success, lọc Hero Lv.70+, preview live `DomainFieldEffect2D` 3 Tầng, Upgrade Card 3 slot + `UpgradeCharmSlot` + `ForgeButtonUI`), gắn nút `LĨNH VỰC` ở `MainMenu.gd`, routing `InventoryScreen.gd`, cập nhật `HuyenThienCacInfoDialog.gd`; smoke test & `run_static_tests.ps1` PASS.
- **1.0.5** (`2026-12-18`): Hoàn tất **M5 Web Admin Hero Domains**: Triển khai `web_client/src/modules/hero-domains/`, `HeroDomainsManager.tsx` (4 tab, `react-hook-form`+`zodResolver`, `ConfirmDialog`, optimistic lock `expected_version`, 4 trạng thái UI), `/dashboard/hero-domains` và `DashboardSidebar.tsx`; `typecheck` (0 errors) & `lint` (0 warnings) PASS.
- **1.0.6** (`2026-12-18`): Hoàn tất **M6.1 Hitbox & Combat Logic**: `test_c318_hitbox_and_combat.gd` (`42/42` checks PASS, 0 error) xác minh biên hitbox `r-1`/`r+2` khớp `get_world_radius()`, ma trận Áp chế Clash (`60v40`, `60v30`, `30v60`, `60v60`, `60v0`), toàn bộ 5 kit Hero (gồm Hero 2 Hỏa Ấn 3 tầng & Steal HP `1.0–5.5%`); `test_c318_hero_domain.cjs` PASS.
- **1.0.7** (`2026-12-18`): Hoàn tất **M6.2 UI Accuracy**: Chạy `test_c318_ui_capture.gd` (`414×869` & `720×1280`, 16 ảnh), kiểm tra trực quan toàn bộ PNG, khắc phục layout `_card` (`PanelContainer`), đệm góc phải & hiển thị `display_name` Tướng, chụp lại đạt chuẩn không tràn/chồng chữ.
- **1.0.8** (`2026-12-18`): Hoàn tất **M6.3 VFX Quality**: Chạy `test_c318_vfx_capture.gd` (5 Hero × 3 Tầng, 5 Attack Bursts + Hỏa Ấn, 2-Hero Clash & Ring-vs-Hitbox overlay `285.0 px`), kiểm tra trực quan toàn bộ 5 PNG: alpha sạch, không trùng hoa sen/màu C316–C317, viền vòng ngoài khớp chính xác elip hitbox.
- **1.1.0** (`2026-12-18`): Hoàn tất **M6.4 Performance & Nghiệm thu `ACTIVE`**: `test_c318_performance.gd` (`50/100` creeps × `1x/2x/3x` + Clash) đạt `avg 0.60–3.06 ms` (`< 16.6 ms`), `0 Area2D`, `7–12` draw calls, LOD bật chuẩn; toàn bộ 6 cổng xác minh (`server build`, `test_c318_hero_domain.cjs`, `run_static_tests.ps1`, `test_c318_hitbox_and_combat.gd`, `web typecheck`, `web lint`) PASS 100%, xuất `output/c318-qa/C318_ACCEPTANCE_REPORT.md` và nâng cấp C318 lên `1.1.0 ACTIVE`.
- **1.1.1** (`2026-12-18`): **Redesign bộ 6 asset VFX Hero 1 v2** theo chuẩn chibi 2D tu tiên linh khí băng tinh phát quang (`output/skill-vfx/hero-domains/hero_1_v2/`, `client/assets/domain/hero_1/`), tách alpha rỗng thoáng 100% và xác minh lại Hitbox/VFX/UI PASS.
- **1.1.2** (`2026-12-18`): **Đồng bộ `remote_config_releases` (`v66`), quyền `ttl_game_runtime` & SQL Migration `361`**: Khắc phục lỗi `"Thiếu cấu hình chức năng."` trên cụm Nakama `sv1`/`sv2` — bổ sung `server/migrations/361_c318_hero_domain_system.sql`, cập nhật `apply_c318_hero_domain_local.cjs` (publish `remote_config_releases` kèm `system.feature_unlocks.features.domain`, `GRANT` cho `ttl_game_runtime` trên đủ 6 bảng + sequence, gắn trigger `c277`), tương thích ngược `featureValidateConfig` trong `feature_unlocks.ts`, build runtime & restart `ttl-sv1-nakama-1` / `ttl-sv2-nakama-1`.
- **1.1.3** (`2026-12-18`): Hero 3 tách địa chấn 3×3 và kiếm cắm xuống từ T2. Hai lớp dùng chung thời gian và một suất `domain_hit`.
- **1.1.4** (`2026-12-18`): **Mở rộng bán kính Lĩnh Vực `320 → 548 px` & thêm `CheckboxUI` Hiện Tướng**: Cập nhật `server/data/hero_domains.json`, `361_c318_hero_domain_system.sql`, DB local với bán kính 3 Tầng (`320→374`, `392→455`, `476→548 px`), mở rộng khung preview `DomainScreen` theo tầng và bổ sung tiện ích `CheckboxUI.gd` bật/tắt hiển thị Tướng.
- **1.1.9** (`2026-12-18`): **Tách khoảng trống đồng tâm các tầng VFX Lĩnh Vực & mở rộng độ tỏa Shockwave**: Tinh chỉnh `DomainFieldEffect2D.gd` + `domain_ring_band_{add,mix}.gdshader` tách rõ khoảng trống giữa Tâm Nhãn, Ring 1..3 và mở rộng sóng xung kích Shockwave tỏa xa ra ngoài biên vực (`1.26× → 2.08×`).
- **1.2.0** (`2026-12-18`): **Chuẩn hóa Tham số 30 Cấp theo bước tăng tăng dần & Bán kính `250 → 450 px`**: Thay toàn bộ bước nhảy đều nhau ở `stone_cost` (`4 → 177`), `gold_cost` (`20k → 500k`), `domain_amp_pct` (`2% → 100%`) và `radius_px` (`250 → 450 px`) bằng bước tăng tăng dần theo bậc (`T1: 250→280`, `T2: 285→345`, `T3: 353→450 px`), vừa đạt quy mô Lĩnh Vực phủ tới tầm đánh `hero_2 = 450 px` vừa tránh phình quá cỡ như `548 px`.
- **1.2.1** (`2026-12-18`): **Cộng hưởng Linh Căn vào Uy áp / Áp chế Lĩnh Vực (`EffectiveAmp`, mẫu số `500`)**: Áp dụng $\text{EffectiveAmp} = \text{round4}(\text{domain\_amp\_pct} \times (1 + \operatorname{clamp}(\text{element\_affinities}[el], 0, 400) / 500))$ đồng bộ trên `hero_domain_rpc.ts`, `progression_rpc.ts` (Tâm Ma Tháp), `DomainRules.gd`, `DomainCombatController.gd`, `Player.gd`, `ThienDaoBattle.gd`, `DomainScreen.gd`, `DomainInfoDialog.gd` và test suites C318.
