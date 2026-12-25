# Content Release Store & Snapshot V4 (`release_id + ID`)

Tài liệu thiết kế, kết quả nghiệm thu và runbook triển khai production cho đợt nâng cấp:
1. **Giai đoạn 1**: Dọn bỏ **56 skill nội tại thuần chỉ số / trùng lặp** (bù qua **Stat Engine V2**), chuẩn hóa 10 ải **Arc 7** sang `loadout_template_id`, gia cố dedup `skills_by_element` & đồng bộ `MAX_BYTES` client.
2. **Giai đoạn 2**: Xây dựng kho **Content Release bất biến (`log_economy.content_release*`)** theo SHA-256 deduplication và tích hợp vào luồng publish/bootstrap.
3. **Giai đoạn 3**: Triển khai **`snapshot_version = 4`** (chỉ lưu `release_id + ID + trạng thái động`, ~**1.2 KB/trận**) xuyên suốt Server SQL/TS và Godot Client, giữ tương thích ngược 100% cho `v2`/`v3` (NĐ 147 / replay).

---

## 1. Bối cảnh & 5 lỗi gốc đã audit (103 ải × 3 độ khó)

Sự cố khởi phát tại ải **`Chu Tước Huyết Sào` (`stage_7_10`)**:
- RPC `start_stage` trả `MATCH_WAVE_INPUTS_LIMIT` vì `economyCampaignWaveInputs()` chặn `doc > 1,048,576 B` (1 MiB).
- Nguyên nhân: toàn bộ **240 entry creep** trong `stage_7_10` inline trực tiếp `skills_by_element` (5 hệ × 4–5 skill) ở cả base lẫn `difficulty_overrides` (`distinct_tpls = 0`), đẩy `stage_7_10` lên **`1,585,239 B` JSON / `1,690,600 B` JSONB text**.

5 nhóm lỗi tương tự phát hiện trên toàn bộ 103 ải:
1. **10/10 ải Arc 7 (`stage_7_01`–`stage_7_10`)** vượt trần `1 MiB` (`1.58–1.70 MiB`) → `MATCH_WAVE_INPUTS_LIMIT`.
2. **Sát trần `128` skill/ải**: `stage_7_05` = `121/128`, `stage_7_10` = `120/128`, 8 ải còn lại = `115/128`.
3. **`frozen_loadout_*` bỏ qua `skills_by_element`** → `snapshot v3` của Arc 7 phình lên `~920–953 KiB` (> trần `512 KiB` → `MATCH_CAMPAIGN_SOURCE_LIMIT`).
4. **Lệch trần resume (`512 KiB` server vs `328 KiB` client)**: `stage_6_10` có tổng payload resume `~338–353 KB` (> `335,872 B` → `MATCH_RESPONSE_INVALID`).
5. **Nhân bản dữ liệu pack catalog**: `campaign_wave_pack_catalog` (**18 MB**) + `snapshot_pack_catalog` (**17 MB**) = **34.90 MB** do nhân bản theo tích Đề-các `stage × difficulty × hero`, và nhánh CTE fallback `2 MiB` chạm ~95% trần với Arc 3/9/10.

---

## 2. Giai đoạn 1 — Dọn 56 skill nội tại & chuẩn hóa Arc 7

Công cụ thực thi: [`server/tools/phase1_cleanup_passives_and_arc7.py`](file:///e:/LKVU/survival_td_godot/server/tools/phase1_cleanup_passives_and_arc7.py)
Báo cáo máy đọc: [`server/tools/phase1_report.json`](file:///e:/LKVU/survival_td_godot/server/tools/phase1_report.json)

### 2.1 Quy tắc bù chỉ số Stat Engine V2 (`base_attributes` & `growth_per_level`, làm tròn 4 chữ số thập phân)
Giữ nguyên `formula_version = 2`, `balance_stats`, `balance_x` và `attack_speed` (`spd_points`). Mỗi loài chỉ áp dụng 1 lần theo `(species_id, trait_id)` ở mức cấp cao nhất đang dùng:

| Nhóm | `trait_id` | Số skill | Cách bù Stat Engine V2 |
|---|---|---:|---|
| A | `max_hp_buff` | 4 | `base.hp`, `growth.hp` × `min(max_hp_multiplier, 1.35)` |
| A | `defense_buff` | 11 | `base.def`, `growth.def` × `min(def_multiplier, 1.5)`; `base.def` += `def_flat` |
| A | `regeneration` | 9 | `base.regen_percent_per_10s` += `percent_max_hp_per_sec * 10` (kẹp trần `[0, 0.1]` theo `Enemy.gd`) |
| A | `boss_elemental_resistance` | 1 | `base.element_resist_pct` += `element_resist_bonus_pct` (kẹp trần `75`) |
| B | `debuff_resistance` | 12 | Gỡ khỏi creep thường (Boss giữ `control_resistance_over_time`) |
| B | `beast_bloodline` | 3 | Uptime-weighted: `atk` × `(1 + (atk_mul-1)*hp_below_pct)`, `move_speed` × `(1 + (spd_mul-1)*hp_below_pct)` |
| B | `haste` | 7 | Uptime-weighted: `move_speed` × `(1 + (spd_mul-1)*hp_below_pct)` |
| B | `pierce_guard` | 3 | `hp` × `1.05`, `def` × `1.08` |
| B+ | `damage_reflect` | 6 | `hp` × `1.05`, `def` × `1.05` |
| **Tổng** | **9 loại** | **56** | **65 loài bị ảnh hưởng (55 loài đổi chỉ số)** |

Các skill giữ nguyên: toàn bộ `enemy_cast`, `area`, `direct`, `max_hp`, toàn bộ `AM2_*`–`AM7_*`, `damage_shield`, `defense_aura`, `invincible`, `control_resistance_over_time`, `ma_uyen_*`, `thien_ma_*`.

### 2.2 Danh sách đầy đủ 56 skill đã gỡ

#### `beast_bloodline` (3)
- `native_beast_bloodline_neutral_5cecf445f7f5a405` (Cổ Huyết Bạo Thể)
- `native_beast_bloodline_neutral_af0852ab25e68091` (Cổ Huyết Bạo Thể)
- `native_beast_bloodline_neutral_be584ae051e6b4e0` (Cổ Huyết Bạo Thể)

#### `boss_elemental_resistance` (1)
- `boss_elemental_resistance` (Ma Thể Kháng Pháp)

#### `damage_reflect` (6)
- `arc8_ma_linh_trung_lp` (Phản Chấn Ma Phủ)
- `native_damage_reflect_neutral_38646735580c9543` (Giáp Bào Tử)
- `native_damage_reflect_neutral_cdce6d2dcac3b5d7` (Phản Sát Thương)
- `native_damage_reflect_neutral_e678364841d61a34` (Phản Chấn Thép)
- `native_damage_reflect_neutral_f7de718395deaa57` (Phản Kích Khiên Tháp)
- `native_damage_reflect_neutral_fe55d00c3201c932` (Kim Cương Phản Chấn)

#### `debuff_resistance` (12)
- `arc8_ma_linh_trung_ep` (Chiến Ý Bất Khuất)
- `arc8_ma_quan_ep` (Ma Quân Định Hồn)
- `native_debuff_resistance_neutral_080b31c14d80709c` (Hổ Phách Hộ Thể)
- `native_debuff_resistance_neutral_0ea9c75134ef254e` (Thần Thể Nguyên Sơ)
- `native_debuff_resistance_neutral_1302c363ec98b923` (Kháng Hiệu Ứng)
- `native_debuff_resistance_neutral_245bb58e6c47adcf` (debuff_resistance)
- `native_debuff_resistance_neutral_3cc7030138e5b66e` (Hỗn Mang Vô Tướng)
- `native_debuff_resistance_neutral_42374ee27319892d` (Van Xả Áp)
- `native_debuff_resistance_neutral_4d0c3b1e22908f01` (Yêu Thể Bất Phược)
- `native_debuff_resistance_neutral_758605f793e3c72a` (Frozen Will)
- `native_debuff_resistance_neutral_b367749797ee9028` (Bộ Lõi Ổn Định)
- `native_debuff_resistance_neutral_b63f654902338c9d` (Hàn Lưu Vô Tướng)

#### `defense_buff` (11)
- `arc8_ma_tuong_ep` (Thiết Giáp Hộ Thể)
- `arc8_ma_vuong_ep` (Vương Giáp Hộ Thể)
- `native_defense_buff_neutral_03d4f97bf30beff6` (Gia Cố Giáp)
- `native_defense_buff_neutral_07624505061c0ef4` (Kim Cương Hộ Thể)
- `native_defense_buff_neutral_14ae1b449ceddab7` (Giáp Dung Nham)
- `native_defense_buff_neutral_158e823d2e82286d` (Địa Mạch Kiên Giáp)
- `native_defense_buff_neutral_4eb36cfeaef1181a` (Da Đá Titan)
- `native_defense_buff_neutral_82fd5ca898ecd67f` (Giáp Nham Thạch)
- `native_defense_buff_neutral_977064cbb09b1b44` (Giáp Bánh Răng)
- `native_defense_buff_neutral_bc85a6823fae7aec` (Thiết Mộc Kết Giáp)
- `native_defense_buff_neutral_f7f1a7bf75db2c44` (Dung Nham Kết Giáp)

#### `haste` (7)
- `arc8_ma_linh_ha_ep` (Huyết Ảnh Tốc Hành)
- `native_haste_neutral_167b1b3419b2359f` (Tăng Tốc)
- `native_haste_neutral_3232d777eb525451` (Lẩn Cát)
- `native_haste_neutral_aebeb991afc6f5ec` (Tàn Hỏa Bạo Phát)
- `native_haste_neutral_afca0c98416d36d6` (Tro Tàn Bùng Cháy)
- `native_haste_neutral_c1dbc68e2154845b` (Thợ Săn Đầm Lầy)
- `native_haste_neutral_d4a4528569e411ad` (Săn Đuổi Dung Nham)

#### `max_hp_buff` (4)
- `arc8_ma_thong_linh_ep` (Ma Kỳ Hộ Thân)
- `arc8_ma_tuong_lp` (Bất Hoại Ma Thân)
- `native_max_hp_buff_neutral_a3cf6d0a46cbb9d8` (Cường Hóa Sinh Lực)
- `native_max_hp_buff_neutral_c7c3f7effee6274f` (Lõi Hoa Cương)

#### `pierce_guard` (3)
- `native_pierce_guard_neutral_4d65fcde5bcc6a0d` (Hộ Thể Giảm Xuyên)
- `native_pierce_guard_neutral_a2f49feb636129d6` (Giáp Tấm Đan Xen)
- `native_pierce_guard_neutral_fb2390db69adcc51` (Giáp Thiết Hạm)

#### `regeneration` (9)
- `arc8_ma_linh_thuong_ep` (Tụ Khí Hồi Nguyên)
- `arc8_ma_thong_linh_lp` (Ma Kỳ Tục Mệnh)
- `native_regeneration_neutral_0768d7c3590ce32a` (Nhựa Cổ Thụ)
- `native_regeneration_neutral_145f57fe8ba2ee1a` (Tái Sinh Địa Mạch)
- `native_regeneration_neutral_6057f6793c47639c` (Hỗn Nguyên Tái Sinh)
- `native_regeneration_neutral_9ec3d0da5ae37a35` (Tam Thủ Tái Sinh)
- `native_regeneration_neutral_afb4e6140b2c0479` (Sinh Tức Bất Diệt)
- `native_regeneration_neutral_bbff74cb1e72d0ac` (Tái Tạo Địa Mạch)
- `native_regeneration_neutral_cb9ee5259b1124d8` (Hồi Phục)

### 2.3 Tác động Phase 1 (đo thực tế trên local DB)
- `skill_atlas`: `350` → **`294`** (`-56`)
- `enemy_framework` bytes: `1,395,546` → **`1,277,006`** (`-118,540 B`)
- `native_defaults.enemy_skills` gỡ 8 key (`haste`, `max_hp_buff`, `defense_buff`, `pierce_guard`, `regeneration`, `damage_reflect`, `beast_bloodline`, `debuff_resistance`)
- `enemy_skill_bindings`: `-140` refs; `loadout_templates`: `-735` refs
- `game_stage_waves` (994 rows) & `enemy_stage_entries` (6,606 rows): **`-98,833` refs** đồng bộ 1:1
- Arc 7 tạo **21 template dùng chung (`arc7_tpl_*`)**; `stage_7_10` entries giảm từ **`1,690,600 B` → `125,727 B` (-92.6%)**
- `enemy_catalog_releases`: `141` → **`142`**, `remote_config_releases`: `104` → **`105`**

---

## 3. Giai đoạn 2 & 3 — Kiến trúc `log_economy.content_release*` & `snapshot_version = 4`

SQL migration: [`server/migrations/401_content_release_v4_schema.sql`](file:///e:/LKVU/survival_td_godot/server/migrations/401_content_release_v4_schema.sql)

### 3.1 Schema bất biến (NĐ 147) & quyền `ttl_game_runtime`
- `log_economy.content_release`: header theo `release_id` (`rel_<cfg>_<content>_<manifest8>`), gắn `roadmap_sha256` & SHA-256 của 4 bộ rule (`combat_rules`, `combat_leveling`, `talisman_rules`, `than_luan`).
- `log_economy.content_release_blob`: kho thực thể deduplicate theo `blob_sha256` dùng chung xuyên suốt mọi release (sửa 1 Hero/Boss chỉ ghi thêm 1 blob).
- `log_economy.content_release_entity`: ánh xạ `(release_id, entity_kind, entity_id) → blob_sha256`.
- `log_economy.content_release_stage`: lát cắt bất biến theo `(release_id, stage_id, difficulty_id)` chỉ chứa `stage_doc` (không nhúng `species`/`skill_atlas`), `referenced_species`, `referenced_skills`, `referenced_templates`, `reward_rules`, `total_count`, `total_exp`, `min_win_duration_ms`, `stamina_cost`, `stage_sha256`.
- `log_economy.content_release_active`: con trỏ singleton `id=1 → release_id` (được đưa vào `C277_CATALOG_STAMP_SQL` để mọi Nakama node nhận bản mới ngay lập tức).
- Trigger `reject_content_release_mutation()` chặn mọi `UPDATE`/`DELETE` trên 4 bảng bất biến với mã `IMMUTABLE_CONTENT_RELEASE`.
- Role `ttl_game_runtime` được `GRANT SELECT` trên 5 bảng và `GRANT EXECUTE` trên các hàm `SECURITY DEFINER` (`register_content_release_blob`, `commit_content_release`, `start_profile_session_v4`, `c310_extract_version_meta`, `read_match_progression`).

### 3.2 Định dạng `match_session.snapshot` (`snapshot_version = 4`)
```json
{
  "version": 4,
  "snapshot_version": 4,
  "rule_version": "campaign-v4:105:142",
  "release_id": "rel_105_142_1833dd2f",
  "content_version": "142",
  "config_version": 105,
  "run_id": "<uuid>",
  "stage_id": "stage_7_10",
  "difficulty_id": "legend",
  "seed": 12345678,
  "stage_sha256": "<sha256>",
  "source_versions": {
    "player_heroes": "<ver>",
    "player_inventory": "<ver>",
    "player_profile": "<ver>"
  },
  "player_ref": {
    "hero_id": "hero_1",
    "hero_blob_sha256": "<sha256>",
    "user_level": 70,
    "hero_level": 1,
    "main_element": "...",
    "element_affinities": {},
    "root_levels": {},
    "than_luan_level": null,
    "than_luan_revision": null,
    "equipped_talisman": null,
    "boosts": { "exp": null, "gold": null }
  },
  "summary": {
    "wave_count": 20,
    "total_count": 320,
    "max_stage_base_exp": 12500,
    "min_win_duration_ms": 30000,
    "stamina_cost": 3,
    "formula_version": 2,
    "speed_version": 2
  }
}
```

### 3.3 Các điểm tích hợp Server & Client
- **Server**
  - [`progression_rpc.ts`](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/progression_rpc.ts): `publishContentRelease()` (chạy O(n), validate trực tiếp với `ecValidateEntry` + `skillLevelMap`, không tạo `frozen_loadout_*` giả), `economyCampaignSnapshotV4()`, `economyCampaignReadSnapshotV4()`, `economyCampaignHydrateV4ForSettlement()`, `economyGetReleaseMatchBundle()`, `rpc_admin_publish_content_release`, `rpc_get_release_match_bundle`.
  - [`config_rpc.ts`](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/config_rpc.ts): trả `release_id` trong `get_config_bootstrap` và `get_game_config(all)`; tự gọi `publishContentRelease()` khi `publishValidatedConfig()`.
  - [`enemy_catalog_rpc.ts`](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/enemy_catalog_rpc.ts): tự gọi `publishContentRelease()` khi `publish`/`rollback`; thêm fast-path đọc `content_release_stage` trong `getStagePlan`.
  - [`resource_rpc.ts`](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/resource_rpc.ts): nhánh `v4` cho `economyMatchStartCommit`, `economyCampaignPrepareStart` (inline `encounter_plan` nếu `< 48 KB`, ngược lại trả `wave_pack_ref = stage_sha256` để client gọi `get_stage_plan` qua HTTP), `economyMatchProgressionResume`, `economyMatchSettlementBegin` (không hydrate trong SQL với v4), `economyCampaignPrepareSettlement`.
  - [`main.ts`](file:///e:/LKVU/survival_td_godot/server/nakama/data/modules/main.ts): đăng ký `get_release_match_bundle` và `admin_publish_content_release`.
- **Client**
  - [`DataRegistry.gd`](file:///e:/LKVU/survival_td_godot/client/src/data/DataRegistry.gd): thêm `release_id`.
  - [`ConfigService.gd`](file:///e:/LKVU/survival_td_godot/client/src/services/ConfigService.gd): lưu `DataRegistry.release_id` từ `get_config_bootstrap`.
  - [`PlayerService.gd`](file:///e:/LKVU/survival_td_godot/client/src/services/PlayerService.gd): gửi `release_id` trong `start_stage` và đưa vào dedup key.
  - [`MatchSessionClient.gd`](file:///e:/LKVU/survival_td_godot/client/src/services/MatchSessionClient.gd): nâng `MAX_BYTES = 589824` (bảo vệ cả session v3 đang dở), hỗ trợ `snapshot_version = 4` (`_snapshot_v4_valid`, `_sha256`), thêm `fetch_release_bundle()`.
  - [`NakamaClient.gd`](file:///e:/LKVU/survival_td_godot/client/src/core/NakamaClient.gd): định tuyến `get_release_match_bundle` qua HTTP.

### 3.4 Công tắc Rollback tức thì
- Biến môi trường Nakama: **`MATCH_SNAPSHOT_V4_ENABLED=false`** → Server lập tức quay lại đường `snapshot_version = 3` mà không cần migration ngược hay mất dữ liệu. Các phiên `v4` đã tạo vẫn kết toán & replay bình thường.

---

## 4. Kết quả kiểm chứng thực tế

| Hạng mục | Trước (`v3`) | Sau (`v4` + Phase 1) |
|---|---:|---:|
| `stage_7_10` raw wave entries | `1,690,600 B` (lỗi `> 1 MiB`) | **`125,727 B` (-92.6%)** |
| `stage_7_10` snapshot trong DB | `~919,547 B` (lỗi `> 512 KiB`) | **`1,193 B` (-99.87%)** |
| `stage_6_10` resume payload | `~337,879 B` (lỗi `> 328 KiB`) | **`1,948 B` (-99.42%)** |
| `stage_10_10` snapshot trong DB | `~415,330 B` | **`1,194 B`** |
| Max `skills/stage` toàn game | `121 / 128` | **`109 / 128`** |
| Tổng dung lượng pack catalog DB | **`34.90 MB`** (`*_pack_catalog`) | **`4.58 MB`** (`content_release*`, **-86.9%**) |
| Số entity deduplicate | Nhân bản theo `stage × diff × hero` | **732 entities → 611 blobs duy nhất** |
| Kiểm tra 303 stage×diff playable | 30 tổ hợp Arc 7 lỗi | **0 lỗi, 0 skill đã xóa, 0 `frozen_loadout_*` giả** |
| Immutability trigger (`UPDATE`/`DELETE`) | — | **`PASS` (`IMMUTABLE_CONTENT_RELEASE`)** |
| Nakama build + `verify_runtime.cjs` | — | **`PASS` (92 ms)** |
| Godot `client/tests/run_static_tests.ps1` | — | **`PASS` (C121 + C129)** |
| Live `get_config_bootstrap` & `get_game_config` | Không có `release_id` | **`PASS` (`rel_105_142_1833dd2f`)** |

---

## 5. Runbook triển khai Production

1. **Backup DB bắt buộc**:
   ```bash
   pg_dump -U nakama -d nakama -Fc -f pre_v4_snapshot_YYYYMMDD.dump
   ```
2. **Chạy Phase 1 Data Hygiene** (đọc trước bằng `--dry-run`):
   ```bash
   python server/tools/phase1_cleanup_passives_and_arc7.py --dry-run --report phase1_report_dryrun.json
   python server/tools/phase1_cleanup_passives_and_arc7.py --apply --report phase1_report.json
   ```
3. **Áp dụng Migration 401** (`log_economy.content_release*` + triggers + grants cho `ttl_game_runtime`):
   ```bash
   psql -U nakama -d nakama -v ON_ERROR_STOP=1 -f server/migrations/401_content_release_v4_schema.sql
   ```
4. **Build & deploy Nakama runtime**:
   ```bash
   cd server/nakama && npm run build
   # Deploy index.js & restart các node Nakama
   ```
5. **Backfill Content Release đầu tiên** qua Nakama Console / admin RPC `admin_publish_content_release` (`{"body":"{}","user_id":"<CONFIG_ADMIN_USER_ID>"}`).

---

## 6. Mở rộng Đợt 1 – Đợt 3 (2026-12-24)

- **Đợt 1 (Băng thông & Admin UI)**:
  - **Slim `start_stage` (Track 2A)**: `attachCombatStartBundle` (`resource_rpc.ts`) bỏ `combat_items_inventory` khi `omit_full_inventory: true` (`PlayerService.gd` gửi mặc định ở Campaign & Độ Kiếp).
  - **Client Disk-Cache `get_game_config` (Track 4)**: `ConfigService.gd` lưu cache `user://catalog_release_cache.json` theo `(release_id, config_version, sha256)` chỉ sau khi `get_config_bootstrap` online xác thực (tuân thủ C121 online-only, tự xóa và fetch lại khi lệch hash/version).
  - **Web Client Admin (Track 5)**: thêm RPC `admin_content_release_status`, mở rộng `admin_history_audit_list` với `snapshot_version` & `release_id`, hiển thị thanh trạng thái Content Release V4 + nút Publish qua `ConfirmDialog` trên `HistoryAuditPanel.tsx`.
- **Đợt 2 (Thống nhất các mode khác — Track 3)**:
  - Áp migration [403_content_release_other_modes.sql](../migrations/403_content_release_other_modes.sql): mở rộng `entity_kind` cho `thien_dao_boss`, `ruins_boss`, `tribulation_boss`, `tower_floor`; thêm cột `log_economy.thien_dao_fight.release_id` và hàm `thien_dao_compact_snapshot_v2` nén snapshot Thiên Đạo (`122 KB → ~2.5 KB`, `-98%`); `thienDaoFinish` hydrate từ `content_release*` và giữ 100% tương thích ngược với các trận `v1` lịch sử.
  - `attachCombatStartBundle` gắn `release_id` cho `tribulation` và `trial_tower`.
- **Đợt 3 (Compact Wire Profile & Inventory — Track 1 & 2B)**:
  - `stage_progress_v2` (`{ "<stage_id>": "SSS" }`) thay 3 mảng `unlocked_stages`/`completed_stage_levels`/`stage_grades` trên wire khi `compact_profile: true` (`load_player_profile` & `start_stage`), giảm `~30.4 KB → ~2.2 KB` (`-92.8%`).
  - `inventory_v2` (`{ version: 2, stackables: { item_id: qty }, instances: [...] }`) khi `compact_inventory: true` trên `load_player_profile`.
  - `UserContext.gd`, `PlayerService.gd` và `CharacterProfileTab.tsx` hỗ trợ đọc song song cả v1 và v2.

---

## 7. Migration 404 — Ledger V4, Anti-Replay TTL 90 Ngày & Reset Thuần V4 (2026-12-25)

- **Migration [404_ledger_v4_schema.sql](../migrations/404_ledger_v4_schema.sql)**:
  - **4 bảng từ điển V4**: `dict_scope`, `dict_source`, `dict_asset`, `dict_rule` + hàm `intern_*`.
  - **`retired_operation_v4`**: khóa chống replay nhị phân cố định `BYTEA(32|64)`, **partition theo tháng (`retired_key_YYYYMM`)**, dọn tức thì qua `log_economy.drop_expired_retired_keys(90)` (`DROP TABLE`, 0 WAL bloat) được nối vào `logging_retention_worker.py` (`C277_RETIRED_KEY_TTL_DAYS=90`).
  - **Slim `resource_operation`**: trigger `compact_operation_v4()` rút gọn JSONB boilerplate (`350–450 B → ~8 B {"v":4}`) và lưu `result_sha256_bin BYTEA(32)`; view `v_resource_operation_decoded` và `v_resource_ledger_decoded` cấp dữ liệu giải mã chuẩn cho `logging_cold_archive_worker.py` & `logging_regulatory_export_worker.py`.
  - **`resource_ledger` weekly partitions**: `ensure_week()` tạo partition mới với `fillfactor = 95` + intern `asset_code`/`rule_id`.
- **Clear Logs DB thuần V4 ([clear_logs_v4_only.sql](../tools/clear_logs_v4_only.sql))**:
  - Drop vĩnh viễn 2 bảng pack di sản V3 (`campaign_wave_pack_catalog` `18 MB`, `snapshot_pack_catalog` `17 MB`).
  - Truncate toàn bộ log giao dịch cũ, giữ nguyên `content_release*`, `public.users`, `public.storage`, `resource_balance` và neo opening-balance double-entry (`balance_mismatches = 0`).
  - Chụp mốc pgBackRest Full Backup sạch (`20261224-173537F`).
- **Dự toán 24 tháng mới nhất**: xem [C277_V4_BUDGET.md](reports/C277_V4_BUDGET.md) (`500 CCU`: `53.6 GB SSD / 58.4 GB S3`; `1.000 CCU`: `84.8 GB SSD / 111.2 GB S3`).
   - Ghi nhận `release_id` trả về (ví dụ `rel_105_142_1833dd2f`).
6. **Chạy audit & smoke check sau deploy**:
   ```bash
   python server/tools/verify_all_stages_v4.py
   # (Tùy chọn với test account đã xác thực SĐT)
   docker run --rm --network ttl-sv1_default -e "MODE=prepare" -v $(pwd)/server/tools:/work node:22-alpine node /work/verify_v4_live.cjs
   ```
7. **Rollback khẩn cấp** (nếu phát hiện bất thường ở runtime v4): đặt `MATCH_SNAPSHOT_V4_ENABLED=false` và restart Nakama.
