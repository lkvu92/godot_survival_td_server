# C313 — Special Bosses Skill Impact, Shockwave & Arc 0 Stage 2 Sandbox Integration

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-17

## 1. Scope & Authority

Extends the multi-layer Impact, Ground Crater, Shockwave, Hit-Confirm Shatter, and Screen-Shake VFX architecture (`C311` / `C312`) across all **6 Special Bosses** (**26 active/basic skills + 4 form passives/domains**):
1. **Thiên Đạo Hư Ảnh (`thien_dao_hu_anh` / `C308`)**: 6 slots `s0..s5` (`thien_chi`, `thien_uy_bat_kha_pham`, `thien_luat_phong_cam`, `van_phap_thien_vu`, `thien_dao_than_phat`, `thien_luat_linh_vuc`).
2. **Bạch Trạch (`bach_trach` / Di Tích)**: 4 skills (`thien_mon_kim_trao`, `thien_nhan_lam_quang`, `van_vu_thien_tru`, `cuu_thien_bach_trach_an`).
3. **Bộ Tứ Lôi Linh Độ Kiếp (`tribulation_loi_linh_1..4` / `C304`)**: 4 evolved forms (`Tử Điện Lôi Linh`, `Cửu Tiêu Lôi Kiếp`, `Ngũ Hành Thần Lôi`, `Tử Tiêu Thiên Phạt`), 16 distinct kit skills + 4 form passives (`charged_basic`, `anchors`, `marks`, `phase_shift`).

Additionally integrates all 6 Special Bosses into **Arc 0 Stage 2 (`stage_0_admin_test` — Phòng Thử Skill Admin)** in both **Test 1 (Direct Boss Skill Tab)** and **Test 3 (Real Boss AI Combat & Damage Measurement)** while preserving 100% backward compatibility with `C142` and `C173`.

- **Server Data Authority & Online-Only (`C121`)**: No local JSON gameplay fallback in shipped runtime. When `admin_test_access` grants entry (`allowed: true`), the server returns `special_boss_sandbox` (`thien_dao` combat snapshot + `ruins` Bạch Trạch stage/grade snapshot from `game_content_configs`, `< 8 KB`), combined with `DataRegistry.get_tribulation_config()`. Editor/headless `preview_mode` tests inject `server/data/*.json` fixtures explicitly.
- **Shared Damage Pipeline (`C240`)**: Unchanged; every boss hit routes through 7-arg `take_damage` with explicit fixed attack element.
- **AtlasRegistry Only**: 100% of boss sheets and composable `talisman_shared_*` layers resolve through `AtlasRegistry`.

## 2. Server Transport Extension (`admin_test_access`)

- **Endpoint**: `admin_test_access` (`player_rpc.ts`, `< 8 KB` UTF-8).
- **Non-admin response**: `{ "success": true, "allowed": false }` (unchanged; zero internal boss config leaked to non-admin users).
- **Authorized admin response**:
  ```json
  {
    "success": true,
    "allowed": true,
    "special_boss_sandbox": {
      "thien_dao": {
        "boss_id": "thien_dao_ha_gioi",
        "boss_level": 100,
        "boss_combat": { "...": "..." },
        "boss_character": { "...": "..." },
        "boss_stats_reference": { "level_100_attributes": { "...": "..." } }
      },
      "ruins": {
        "arcs": [ { "...": "..." } ]
      }
    }
  }
  ```
- Read-only; writes zero player profile, inventory, quota, or economy rows.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-17 | Initial C313 contract: BossVfxDirector multi-layer impact/crater/shockwave upgrade across 6 Special Bosses + read-only `special_boss_sandbox` snapshot on `admin_test_access` for Arc 0 Stage 2 testing. |
