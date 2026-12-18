# C317 — Hero 5 Skill 2 Rework: Cửu Phẩm Kim Liên

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-18

## 1. Scope & Motivation

Replaces the underwhelming flat ground formation of Hero 5's Skill 2 (*Lục Tự Đại Minh Ấn*, `r = 80–140px` with `1.0s` delay before delayed rune ticks at `1.5/2.0/2.5s`) with **Cửu Phẩm Kim Liên** (`hero_5_skill_2`, keeping `skill_type = "buddha_six_syllable"` and `element = "metal"` for maximum compatibility).

## 2. Three-Phase Kit Specification (Lv1 → Lv5)

1. **Phase 1 — Kim Liên Khai Nở & Hút Gom Trấn Áp (`t = 0s`):**
   - Spawns a colossal 3/4 volumetric **Nine-Tier Golden Lotus** (`hero_5_skill2_golden_lotus.png`, `vfx_scale = 1.05→1.50`) at the priority target (Boss/Elite first within `range = 760→840px`).
   - **Inward Pull (`pull_radius = 220→300px`, `pull_distance = 70→100px`):** Smoothly pulls surrounding enemies toward the lotus center using collision-safe `knockback_light` vector movement.
   - **Opening Burst:** `85 / 100 / 115 / 130 / 150% ATK` (`radius = 150→220px`) + **100% `holy_stun` (`0.40→0.60s`)** + **`weaken` (`-15→25%` enemy ATK for `3.0s`)**.
2. **Phase 2 — Lục Tự Liên Quang (`t = 0.55s, 0.95s, 1.35s`):**
   - Emits **3 expanding Golden Lotus Dharma Waves** (`hero_5_skill2_lotus_wave.png`, `wave_radius = 190→280px`), each dealing `30 / 36 / 42 / 48 / 55% ATK` + `0.4 / 0.6 / 0.8 / 1.0 / 1.2% Max HP` + `weaken` (`-15→25%` ATK, `3s`) + `35%` `holy_stun` (`0.15s`).
3. **Phase 3 — Liên Hoa Độ Thế (`t = 1.50s`):**
   - Light radial knockback (`40→60px`, `0.16s`) on bloom finale.
   - **Golden Lotus Shield (`shield_min_targets = 3`):** If the cast hit **at least 3 unique enemies**, grants Hero 5 a scoped shield (`scope_key = "hero_5_skill_2"`, `4 / 5 / 6 / 7 / 8% Max HP`, `4.0s`) + golden `shield_nova`.

## 3. Assets (`client/assets/hero/hero_5/` — No New Subfolders)

- `hero_5_skill2_golden_lotus.png` (`1200×1200` RGBA, `3×3`, `400×400`/frame, halo-free)
- `hero_5_skill2_lotus_wave.png` (`1200×1200` RGBA, `3×3`, `400×400`/frame, halo-free)
- `hero_5_skill2_icon_v2.png` (`512×512` isolated floating RGBA icon, `corner_a = 0`)

## 4. Changelog

| Version | Date | Summary |
|---|---|---|
| 1.0.0 | 2026-12-18 | Initial C317 implementation of Cửu Phẩm Kim Liên (`hero_5_skill_2`), `Enemy.gd` native `weaken` ATK multiplier hook, 3 RGBA assets in `client/assets/hero/hero_5/`, local DB sync, and PvP AI support. |
