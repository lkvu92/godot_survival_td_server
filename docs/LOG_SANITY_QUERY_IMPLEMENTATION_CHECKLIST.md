# Checklist Triển Khai & Nghiệm Thu Log, Sanity Check và Sổ Cái V4

Version: 2.0.0 | Updated: 2026-12-25 | Status: ACTIVE_V4 (Develop Verified)

> Bản checklist rút gọn chỉ giữ kiến trúc **thuần V4** hiện hành. Tài liệu tham chiếu: [C277_LOG_SANITY_QUERY.md](contracts/C277_LOG_SANITY_QUERY.md) · [CONTENT_RELEASE_SNAPSHOT_V4.md](CONTENT_RELEASE_SNAPSHOT_V4.md) · [LOG_SANITY_QUERY_DESIGN.md](LOG_SANITY_QUERY_DESIGN.md) · [C277_COMBAT_SANITY_SEMANTICS.md](C277_COMBAT_SANITY_SEMANTICS.md) · [C277_V4_BUDGET.md](reports/C277_V4_BUDGET.md).

---

## 1. Trạng thái các phân hệ cốt lõi (V4)

| Hạng mục | Migration / Mã nguồn | Trạng thái Develop | Bằng chứng kiểm chứng |
|---|---|---|---|
| **Phase 1 — Data Hygiene & Arc 7 Templates** | `phase1_cleanup_passives_and_arc7.py` | ✅ PASS | Gỡ 56 passive thừa + bù Stat Engine V2 (`round4`); 10 ải Arc 7 dùng 21 `arc7_tpl_*`; `stage_7_10` entries giảm `1.69 MB → 125.7 KB` (`-92.6%`), `skill_atlas` `350 → 294`. |
| **Content Release Store & Snapshot V4** | [401_content_release_v4_schema.sql](../migrations/401_content_release_v4_schema.sql) | ✅ PASS | `log_economy.content_release*` bất biến (`IMMUTABLE_CONTENT_RELEASE` trigger PASS); `303/303` stage×diff hợp lệ (`verify_all_stages_v4.py`); `match_session.snapshot` ~`1,722 B`. |
| **Mở rộng Mode khác (`thien_dao`, `ruins`, `tribulation`, `trial_tower`)** | [403_content_release_other_modes.sql](../migrations/403_content_release_other_modes.sql) | ✅ PASS | Thêm 4 `entity_kind` (`rel_105_142_b58a7041`: `736` entities, `615` blobs); `thien_dao_compact_snapshot_v2` nén `122 KB → ~2.5 KB`; `c310_audit_history_record` trả `verified_v2`, `recomputable = true` cho V4 & Thiên Đạo. |
| **Ledger V4 & Anti-Replay TTL 90 ngày** | [404_ledger_v4_schema.sql](../migrations/404_ledger_v4_schema.sql) | ✅ PASS | 4 bảng từ điển `dict_scope/source/asset/rule`; `compact_operation_v4()` rút gọn `result` JSONB + `result_sha256_bin BYTEA(32)`; `retired_operation_v4` partition tháng + `drop_expired_retired_keys(90)`; `v_resource_operation_decoded` & `v_resource_ledger_decoded` nối vào workers. |
| **Clear Logs DB Thuần V4 (Bỏ Pack V3)** | [clear_logs_v4_only.sql](../tools/clear_logs_v4_only.sql) | ✅ PASS | Drop `campaign_wave_pack_catalog` (`18 MB`) & `snapshot_pack_catalog` (`17 MB`); `log_economy` giảm `~115 MB → 13 MB`; opening-balance anchor giữ **`balance_mismatches = 0`**. |
| **Compact Wire & Client Disk-Cache (C121)** | `PlayerService.gd`, `UserContext.gd`, `ConfigService.gd`, `resource_rpc.ts`, `player_rpc.ts` | ✅ PASS | `load_player_profile`: `63.8 KB → 28.7 KB` (`-55%`); `start_stage(stage_7_10/legend)`: `62.9 KB → 7.6 KB` (`-87.9%`); `start_stage(stage_flame_frontier/normal)` inline `39.8 KB` (`< 64 KB` WS); `user://catalog_release_cache.json` qua C121 static guard. |
| **Web Admin Dashboard (Content Release & NĐ 147)** | `HistoryAuditPanel.tsx`, `statEngineService.ts`, `stat_engine_v2_rpc.ts` | ✅ PASS | Hiển thị trạng thái Content Release V4, nút Publish qua `ConfirmDialog`, cột `Snapshot / Release`, `admin_history_audit_list` PASS cả `match_session` & `thien_dao_fight`; `eslint` + `tsc --noEmit` 0 lỗi. |
| **Backup & PITR (`pgBackRest` + `pg_dump`)** | `ttl-data-dev-postgres-1` (`stanza: ttl`) | ✅ PASS | Safety dump `pre_clean_v4_only_20261225.dump` (`60.8 MB`); Full Backup thuần V4 `20261224-173537F` (`aes-256-cbc` + `zst`); `pgbackrest --stanza=ttl check` PASS. |

---

## 2. Bộ lệnh kiểm chứng chuẩn (Verification Gate)

1. **Build & runtime packaging**: `cd server/nakama && npm run build` (`verify_runtime.cjs` PASS).
2. **DB Content Release & Immutability**: `python server/tools/verify_all_stages_v4.py`.
3. **Live HTTP E2E (Campaign V4 + Compact Wire + Settlement)**:
   `docker run --rm --network ttl-sv1_default -e TEST_EMAIL=test.lv99@lkvustudio.com -e TEST_PASSWORD=<pass> -e TEST_PAIRS=stage_7_10:legend,stage_flame_frontier:normal -v e:/LKVU/survival_td_godot/server/tools:/work node:22-alpine node /work/verify_v4_live.cjs`.
4. **Combat Sanity & Stream Health**:
   - `node server/tests/test_logging_combat_sanity_semantics.cjs`
   - `node server/tests/test_logging_verdict_policy.cjs`
   - `node server/tests/test_c277_checkpoint_projection.cjs`
   - `python server/tests/test_logging_stream_health.py` & `test_logging_stream_monitor.py`
5. **Client Static & Web Admin**:
   - `powershell -ExecutionPolicy Bypass -File client/tests/run_static_tests.ps1`
   - `npm --prefix web_client run lint && npm --prefix web_client run typecheck`
6. **DB Health & Backup Integrity**:
   - `SELECT log_economy.admin_log_health_summary() - 'tables';` (`balance_mismatches = 0`)
   - `docker exec -u postgres ttl-data-dev-postgres-1 pgbackrest --stanza=ttl check`

---

## 3. Hạng mục mở trước khi lên Production
- Nghiệm thu tải thực tế (500–1.000 CCU) trên VPS staging với worker cold archive + retention (`C277_RETIRED_KEY_TTL_DAYS=90`) chạy liên tục 2–3 tuần để xác nhận tỷ lệ nén `full/DB` và `incr/full` thực tế.
- Phê duyệt chính sách giữ nóng `resource_ledger` (`60 ngày` hay `30 ngày`) từ Owner + Pháp lý tại [C277_PRODUCTION_RETENTION_POLICY.md](C277_PRODUCTION_RETENTION_POLICY.md).
- Bật tùy chọn **Sweep Batching 10×** (nếu muốn cắt thêm ~30% dung lượng sổ cái ở mốc 1.000–2.000 CCU).
