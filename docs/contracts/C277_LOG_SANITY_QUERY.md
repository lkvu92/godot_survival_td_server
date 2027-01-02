# C277 — Log, Sanity Check, Ledger V4 & Audit Contract (Server)

Version: 2.0.2 | Status: ACTIVE_V4 | Updated: 2027-01-02

> **Kiến trúc chuẩn duy nhất (Pure V4):** Bản hợp đồng này thay thế toàn bộ các phiên bản lịch sử `v1.0–v1.192` (`snapshot_version = 1..3`, `campaign_wave_pack_catalog`, `snapshot_pack_catalog`). Tài liệu kiến trúc chi tiết: [CONTENT_RELEASE_SNAPSHOT_V4.md](../CONTENT_RELEASE_SNAPSHOT_V4.md) · Thiết kế hệ thống: [LOG_SANITY_QUERY_DESIGN.md](../LOG_SANITY_QUERY_DESIGN.md) · Combat Sanity: [C277_COMBAT_SANITY_SEMANTICS.md](../C277_COMBAT_SANITY_SEMANTICS.md) · Dự toán 24 tháng: [C277_V4_BUDGET.md](../reports/C277_V4_BUDGET.md).

---

## 1. Bất biến cốt lõi (Invariants)

1. **Tầng A — Giao dịch tài sản nguyên tử (`log_economy`)**: Mọi thay đổi tiền tệ, vật phẩm, thể lực, thưởng trận, thư, sự kiện, nâng cấp bắt buộc đi qua hàm SQL `SECURITY DEFINER` nguyên tử (cập nhật Storage + `resource_balance` + `resource_operation` + `resource_ledger` + `profile_command_receipt` trong **1 transaction**).
2. **Không resume gameplay (`No Gameplay Resume`)**: Thoát trận kết thúc lượt tham gia; mọi RPC resume/checkpoint công khai trả `MATCH_RESUME_DISABLED`. Đăng nhập lại chỉ đối soát túi vật phẩm (`player_combat_items`) và đóng phiên cũ qua `abandonDurableCampaign`.
3. **Immutable Content Release V4 (`release_id + ID`)**: Không nhúng dữ liệu tĩnh (Hero, Boss, Creep, Skill, Talisman, Rules, Stage Waves) vào từng trận đấu (`match_session`, `thien_dao_fight`). Mọi phiên trận chỉ tham chiếu `release_id` bất biến trong `log_economy.content_release*`.
4. **Fail-Closed & Tuân thủ NĐ 147**:
   - Mọi thao tác mutate trên `content_release`, `content_release_blob`, `content_release_entity`, `content_release_stage` bị chặn cứng bởi trigger (`IMMUTABLE_CONTENT_RELEASE`).
   - Mọi bản ghi `match_session` và `thien_dao_fight` lưu cứng `formula_version`, `speed_version`, `catalog_version`, `release_id`; hàm `log_economy.c310_audit_history_record(source, id)` đối soát qua `content_release*` và không bao giờ thay công thức mới vào kết quả gốc.
   - Quyền runtime tách biệt: `ttl_game_runtime` chỉ có `SELECT` & `EXECUTE` hàm `SECURITY DEFINER`, không có quyền `DDL`/`DELETE` trực tiếp trên `log_economy`.

---

## 2. Schema chuẩn V4 (`log_economy`)

### 2.1. Content Release Store (Migration 401 & 403)
- `content_release`: header bất biến theo `release_id` (`rel_<cfg>_<content>_<hash8>`), gắn `roadmap_sha256` & SHA-256 của 4 bộ rule (`combat_rules`, `combat_leveling`, `talisman_rules`, `than_luan`).
- `content_release_blob`: kho thực thể deduplicate toàn cục theo `blob_sha256` (`hero`, `hero_skill`, `talisman`, `item_grant`, `spirit_root`, `spirit_root_template`, `enemy_species`, `enemy_skill`, `loadout_template`, `native_defaults`, `enemy_skill_binding`, `combat_rules`, `combat_leveling`, `talisman_rules`, `than_luan`, `thien_dao_boss`, `ruins_boss`, `tribulation_boss`, `tower_floor`).
- `content_release_entity`: ánh xạ `(release_id, entity_kind, entity_id) → blob_sha256`.
- `content_release_stage`: lát cắt `(release_id, stage_id, difficulty_id)` chỉ chứa `stage_doc` đã chuẩn hóa `loadout_template_id`, `reward_rules`, `total_count`, `total_exp`, `min_win_duration_ms`, `stamina_cost`, `stage_sha256`.
- `content_release_active`: con trỏ singleton `id = 1 → release_id` (gắn vào `C277_CATALOG_STAMP_SQL` để mọi node Nakama đồng bộ tức thì).

### 2.2. Match & Mode Snapshots V4
- **`log_economy.match_session`** (`snapshot_version = 4`, cột `release_id`):
  - `snapshot` ~1.7 KB chỉ gồm `release_id`, `stage_id`, `difficulty_id`, `seed`, `stage_sha256`, `source_versions`, `player_ref` (`hero_id`, `hero_blob_sha256`, `equipped_talisman`, `boosts`, `than_luan_level`, `root_levels`), `summary` (`wave_count`, `total_count`, `max_stage_base_exp`, `min_win_duration_ms`, `stamina_cost`, `formula_version`, `speed_version`).
  - Kết toán (`prepareStageSettlement`) và Combat Sanity (`observeCampaignWaveCounters`) hydrate bất biến từ `content_release*` (có VM LRU cache).
- **`log_economy.thien_dao_fight`** (`snapshot_version = 2`, cột `release_id`):
  - Hàm `public.thien_dao_compact_snapshot_v2(fight_id, release_id)` rút gọn snapshot từ `~122 KB → ~2.5 KB` (`-98%`) bằng cách tách `hero_definition`, `hero_skills`, `rules`, `boss_combat`, `item_definitions`, `draft_catalog` sang `content_release*`.
- **Các mode khác**: `ruins`, `tribulation_action(start)`, `start_trial_tower` trả kèm `release_id` đang active.

### 2.3. Sổ Cái Tài Sản V4 & Khóa Chống Replay TTL 90 Ngày (Migration 404)
- **4 bảng từ điển V4**: `dict_scope`, `dict_source`, `dict_asset`, `dict_rule` + hàm `intern_*`.
- **`resource_operation` V4**: trigger `compact_operation_v4()` ánh xạ `scope_id`, `source_id`, lưu `result_sha256_bin BYTEA(32)` và rút gọn JSONB boilerplate (`350–450 B → ~8 B {"v":4}`). View `v_resource_operation_decoded` giải mã đầy đủ cho worker Parquet & đối soát.
- **`resource_ledger` V4**: partition theo tuần (`ensure_week`, `fillfactor = 95`), trigger `intern_ledger_v4()` gắn `asset_code`, `rule_id`; view `v_resource_ledger_decoded` phục vụ export & DuckDB.
- **`retired_operation_v4`**: khóa chống replay nhị phân cố định (`op_hash BYTEA(32)`, `packed BYTEA(32|64)`), **partition theo tháng (`retired_key_YYYYMM`)**, dọn tức thì qua `log_economy.drop_expired_retired_keys(90)` (`DROP TABLE`, 0 WAL bloat).

---

## 3. Giao thức RPC & Compact Wire (`< 64 KB` WebSocket)

| RPC | Transport | Quy chuẩn V4 |
|---|---|---|
| `get_config_bootstrap` / `get_game_config` | HTTP | Trả kèm `release_id` active để client xác thực disk-cache `user://catalog_release_cache.json` (C121 online-only). |
| `load_player_profile` | WS / HTTP | Hỗ trợ `compact_profile: true` (`stage_progress_v2`: `{ "<stage_id>": "SSS" }`) và `compact_inventory: true` (`inventory_v2`: `{ version: 2, stackables, instances }`). |
| `start_stage` | WS (`< 64 KB`) | Hỗ trợ `omit_full_inventory: true` (bỏ `combat_items_inventory` & `spirit_roots` tĩnh), `compact_profile: true`, và `release_id`. Inline `encounter_plan` nếu `< 48 KB`, ngược lại trả `wave_pack_ref`. |
| `get_stage_plan` / `get_release_match_bundle` | HTTP | Fast-path đọc trực tiếp `content_release_stage` / `content_release_entity`. |
| `admin_publish_content_release` / `admin_content_release_status` / `admin_history_audit_list` | HTTP (Admin) | Quản trị Content Release V4 và xuất biên bản đối soát NĐ 147 (`snapshot_version`, `release_id`, `c310_audit_history_record`) trên Web Admin Dashboard. |

---

## 4. Vòng đời nóng/lạnh, Backup & PITR
- **Giữ nóng trên PostgreSQL**: `profile_command_receipt` `7 ngày`, `resource_export_member` `7 ngày` (sau compaction), `match_session` `14 ngày`, `resource_ledger`/`resource_operation` `60 ngày` (hoặc `30 ngày` khi duyệt chính sách), `retired_operation_v4` `90 ngày` (partition tháng `DROP TABLE`).
- **Lưu lạnh S3 Parquet (Zstd)**: `logging_cold_archive_worker.py` & `logging_regulatory_export_worker.py` đọc qua `v_resource_operation_decoded` / `v_resource_ledger_decoded`, verify SHA-256 + manifest trước khi mark/retire.
- **Backup & PITR (`pgBackRest`)**: mã hóa `aes-256-cbc` + nén `zst`, giữ tối thiểu 2 chuỗi Full tuần + Incremental ngày + WAL archive liên tục. Không cắt ngắn chuỗi PITR.

## 5. Changelog
- **2.0.2 (2027-01-02)** Bắt buộc publish V4 sau thay đổi nội dung và chạy `tools/check_content_release.sql` theo AGENTS.md trước khi mở gameplay. Giữ nguyên API và schema.
- **2.0.0 (2026-12-25)**: Hợp nhất toàn bộ chuẩn Log/Sanity/Query sang kiến trúc thuần V4 (Migrations `401`, `403`, `404`), bỏ schema pack V3 (`campaign_wave_pack_catalog`, `snapshot_pack_catalog`), bổ sung Ledger V4 dictionaries, slim `resource_operation.result`, `retired_operation_v4` partition tháng + TTL 90 ngày, Compact Wire (`stage_progress_v2`, `inventory_v2`, `omit_full_inventory`) và `c310_audit_history_record` hỗ trợ V4.


### Changelog 2.0.1

Capture both Thần Luân critical stats in the bounded loadout SQL. Static catalog and snapshot readers use the same projection. No wire or RPC changes.
