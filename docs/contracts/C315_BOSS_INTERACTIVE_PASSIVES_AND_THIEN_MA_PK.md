# C315 — Boss UI Upgrade, Interactive Anti-Punching-Bag Boss Passives (Arc 1–10) & Thiên Ma PK Skill Redesign (Arc 9–10)

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-17

## 1. Scope & Authority

Eliminates passive "punching-bag" Boss encounters across all 10 Campaign Arcs (`Arc 1` → `Arc 10`, including `Normal`, `Epic`, and `Legend`), resolves 6 live Boss UI visibility/callout/encoding defects, and completely redesigns the **Arc 9 & Arc 10 Thiên Ma Boss kits** (`Thiên Không Ma Long` `DR-B/1..4` & `Phệ Giới Ma Hoàng` `EM-B/1..4`) into multi-phase, tactical PK-combat encounters embodying **Ma Tộc + Thiên Ngoại Ma Đầu + Hư Không Chiến Binh**.

### Core Invariants Preserved
- **Online-Only & Server Data Authority (`C121`, `C259`, `C301`, `C306`)**: All Boss skill/passive definitions, cooldowns, event geometries, thresholds, and shield-break rules are authored on the server, validated identically in `seed.ts` and client schemas, and published into PostgreSQL `enemy_skill_catalog`, `enemy_stage_entries`, and `game_config.progression`. Zero local gameplay fallback JSON exists in `client/src/`.
- **Unified Combat Damage (`C240`)**: 100% of Boss direct, pulse, burst, and counter-nova damage routes through the 7-argument `take_damage(raw, source, kind, flat_pen, pct_pen, element, is_dot)` pipeline.
- **Fair 2.0s Warning Contract (`C295` / `C301`)**: Every high-damage Boss active skill (`DR-1..3`, `EM-1..3`) maintains `release_at - warning_at >= 2.0s` with exact world-locked snapshot geometry matching `MaUyenPattern.contains_hit`.
- **AtlasRegistry Only**: All 40 Thiên Ma VFX sheets (`36` existing + `4` new `C315` `1200×1200` `3×3` RGBA sheets `D09`, `D10`, `E11`, `E12`) and UI icons resolve exclusively through `AtlasRegistry`.

---

## 2. Boss UI Audit Fixes & Tactical HUD Extensions

1. **Unified Boss Shield Bar (`LayeredHealthBar.actor_shield`)**:
   - Aggregates `actor.shield_hp` + `actor.resilience.barrier` (`C306` `ward`/`carapace`) + `actor.arc_mode_combat` shell HP (`C288..C294`) + interactive Boss passive `boss_aegis_hp`, ensuring every Boss shield renders visibly on `BossHud` and overhead bars with `BREAK_FLASH` feedback.
2. **Tactical Boss Action, Shield-Break & Phase Strip (`HUD.gd`)**:
   - Adds `BossTacticalStrip` beneath `BossHud` (offset cleanly below `LayeredHealthBar` layer/shield counters and `BossSecondaryElements` with zero text overlap):
     - **Cast / Counter Progress Bar (`BossActionBar`)**: Displays active Boss skill telegraph countdown (`[NÉ CHIÊU]` / `[CÂM LẶNG NGẮT]`) or interactive shield window (`[PHÁ KHIÊN -> LỘ SƠ HỞ!]`) with remaining timer fill.
     - **Phase & Poise Badges (`BossPhaseBadge` + `BossStatusIconStrip`)**: Displays active Boss status icons, phase state (`[PHA 2]`, `[PHA 3]`, `[LỘ SƠ HỞ +25% ST]`), and adaptive CC poise (`[ĐỊNH LỰC X/3]` / `[BẤT KHUẤT]`).
3. **Complete Floating Skill Callouts (`GameEvents.skill_casted`)**:
   - Emits `GameEvents.skill_casted` for Arc 8 `Ma Uyên` Boss locked-area casts, Arc 9–10 `Thiên Ma` Boss active casts (`DR-1..3`, `EM-1..3`), `ArcModeCombat` replacement Boss casts, and Boss Phase / Shield-Break milestones.
4. **Live Enemy & Counterplay Inspection (`BattleStatsDialog.gd`)**:
   - Populates `skills` for live actors in `resolve_live_enemies` (covering `boss_skills`, `generic_skills`, `thien_ma_combat.skills`, and `boss_interactive_passive`) and appends concise Vietnamese counterplay hints for Bosses.
5. **UTF-8 Encoding Repair**:
   - Fixes `"Ma Th? Kh?ng Ph?p"` → **`"Ma Thể Kháng Pháp"`** across `server/data/c306_boss_resistance.json`, `server/data/c301_thien_ma_authoring.json`, and live PostgreSQL `enemy_skill_catalog` / `game_config`.

---

## 3. Interactive Anti-Punching-Bag Boss Passive System (All Campaign Bosses `Arc 1` → `Arc 10`)

Equipped via server-authored `boss_interactive_passive` (`enemy_trait`, scaling across `Normal` Lv1, `Epic` Lv2, `Legend` Lv3) alongside existing kit traits:

1. **Pillar 1 — Định Lực Vương Giả (Adaptive CC Poise & Cleanse Pulse)**:
   - Replaces the 60s zero-resistance deadzone: each hard CC (`stun`, `holy_stun`, `freeze`, `sleep`, `root`, `knockback`) grants `+1` Poise stack (decaying after `8.0s`) and `+18%/stack` duration reduction. At `3` stacks, the Boss triggers **Chấn Thoát Khống Chế** (cleanses active CC, emits a `r=155px` `75px` light pushback ring, and gains `3.5s` CC immunity). Rewards timing CC to interrupt 2.0s Boss casts rather than mindless CC-lock spam.
2. **Pillar 2 — Hộ Thể Phá Vây & Khiên Tương Tác (Interactive Shield-Break Risk/Reward)**:
   - Triggers at **HP Phase Thresholds (`65%` & `30%` HP)** or when burst `>= 22% MaxHP` within `3.5s` (`14s` ICD): Boss opens an element/clan-themed **Hộ Thể Linh Thuẫn** (`14% / 17% / 20% MaxHP` for `3.2s`, announced on `BossHud`).
   - **Counterplay Reward (Shield Broken in time)**: Triggers **Phản Phệ Lộ Sơ Hở** (`E12` core-shatter VFX, interrupts non-independent windup, `1.1s` stagger, and **`+25%` incoming damage vulnerability for `4.5s`**).
   - **Punish (Shield Expires Intact)**: Releases an element-matched `r=220px` **Xung Chấn Phá Vây** (`1.15×–1.35× ATK` via `C240` + `110px` pushback + element debuff) and empowers the Boss's next skill by `+20%–30%`.
3. **Pillar 3 — Huyết Mạch Chuyển Pha (65% & 30% HP Tempo Escalation)**:
   - At `65%` and `30%` HP, Bosses accelerate active skill cooldown recovery (`×1.18` at P2, `×1.32` at P3) and reduce post-cast idle recovery, keeping Boss fights dynamic from start to finish across all 10 Arcs (and fixing `manual_activation` consistency on Arc 7 `Bạch Hổ` / `Chu Tước`).

---

## 4. Arc 9 & Arc 10 Thiên Ma PK Boss Skill Redesign (`C301` Schema v9 Compatible + Extensions)

Cooldowns tighten from `18–28s` → **`10.5–16.5s`** (`recovery_seconds = 0.32s`) with multi-stage PK geometry, spatial movement (`teleport` / `blink` / `void_pull`), safe-zone inversion (`annulus` → `disk`), and 4 new `1200×1200` `3×3` RGBA sheets (`D09`, `D10`, `E11`, `E12`):

### 4.1. `Thiên Không Ma Long` (`arc9/10_thien_khong_ma_long`)
- **`DR-B` — Hư Không Liệt Trảo** (`CD 1.45s`, `range 360px`): Twin void-claw fan (`-9°, +9°` in Arc 9; triple `-15°, 0°, +15°` in Arc 10 `grand`), forcing micro-sidesteps instead of single-line facetanking.
- **`DR-1` — Phá Không Long Tức Trận** (`CD 11.5s`, `range 480px`): Phase 1 (`2.0s`) fires flanking angled void-breath beams (`±24°`, plus `±40°` in `grand`) applying `slow` to pinch lateral escape; Phase 2 (`2.42s`) blasts a wide central dragon-breath beam (`r=42/50, len=480`) + cross-rift burst (`D10`) down the center.
- **`DR-2` — Thiên Ngoại Vẫn Tinh Ngục** (`CD 13.5s`, `range 500px`): Phase 1 (`2.0s–2.45s`) drops 4 (`Arc 9`) or 6 (`Arc 10`) void meteors (`D06+D03+D07+D08`) in a **surrounding star/ring cage** (`forward_offset` + `lateral_offset` around target) rather than a flat row; Phase 2 (`2.85s`) Ma Long **spatial-dives (`teleport`)** through a sky rift onto the cage center (`disk r=100/120`, `D09` dragon-dive impact + `X01` double shockwave).
- **`DR-3` — Liệt Không Long Quyển Sát** (`CD 16.0s`, `range 520px`): Ultimate 3-stage PK combo: Stage 1 (`2.0s`) outer spatial storm `annulus` (`inner=110, outer=245/275`, `E11` + inward `void_pull`); Stage 2 (`2.40s–2.95s`) intersecting X-cross void tornadoes (`D04` + `D10` cross-slash); Stage 3 (`3.35s`) eye-of-the-storm dragon detonation (`disk r=140/168`, `stun 1.1s`).
- **`DR-4` — Nghịch Lân Hư Không** (`65%` & `35% HP` + interactive carapace/ward): Shield break staggers & exposes `+25%` vulnerability (`E12`); unshattered expiry triggers a **lateral spatial counter-blink (`165px`)** via `A03/A04` + `+25%` empowered strike, while HP phases flare void wings (`D05`) and accelerate cooldowns.

### 4.2. `Phệ Giới Ma Hoàng` (`arc9/10_phe_gioi_ma_hoang`)
- **`EM-B` — Ma Hoàng Phệ Hồn Chưởng** (`CD 1.50s`, `range 380px`): Piercing Demon Emperor palm (`E01`, `r=28, len=380`); `grand` adds twin flanking phantom palms (`±16°`).
- **`EM-1` — Di Tinh Hoán Ảnh Luân** (`CD 11.5s`, `range 470px`): Phase 1 (`2.0s`) launches 3 (`Arc 9`) or 5 (`Arc 10`) `E02` soul-devouring wheels in a fan; Phase 2 (`2.55s`) Ma Hoàng **teleports laterally (`A03/A04`)** to a flanking angle, recalls returning reverse wheels + sweeps a crescent void cleave (`sector r=170`, `A01`) at the arrival point.
- **`EM-2` — Luyện Hóa Vị Diện · Thôn Thiên Vực** (`CD 15.0s`, `range 460px`): Wide **Domain Inversion Puzzle** (`outer r=250` Arc 9 / `295` Arc 10): Stage 1 (`2.0s–3.5s`) outer `annulus` (`inner=105`, `E11` + `E04` + `E08` inward pull + `root/slow`) forces the Hero into the **Eye of the Domain** to duel Ma Hoàng; Stage 2 (`4.15s–4.85s`) core compression (`E09`) inverts the safe zone and detonates the inner core (`disk r=160/190`, `2.1×` final burst `E10 + X01`), rewarding a timely dash out as the outer ring collapses.
- **`EM-3` — Thiên Ma Liệt Giới Trảm** (`CD 16.5s`, `range 500px`): 3-beat Reality-Shatter Ultimate: Beat 1 (`2.0s`) 4-way X-rift slashes (`E06` + `D10`); Beat 2 (`2.50s`) rotated 4-way `+` rifts locking Beat-1 safe quadrants (+ outer `annulus` seal in `grand`); Beat 3 (`3.05s`) central Dimensional Collapse (`disk r=155/185`, `E10 + X01`, `stun 1.2s`).
- **`EM-4` — Phệ Giới Ma Hạch** (`70%` & `35% HP` + `15s` Devouring Core cycle): Opens a `18%–22% MaxHP` Devouring Core shield (`3.6s`). **Breaking the Core** triggers **Phản Phệ Hư Không** (`E12` shatter, `1.3s` stagger, `-4% MaxHP` backlash, `+30%` damage taken for `4.5s`). **Failing to break** triggers an inward devour heal (`3.5% MaxHP`), `r=235px` void shockwave pushback, and `+30%` ATK empowerment.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-17 | Initial C315 contract: Boss UI shield/cast/phase strip & live stats inspection, `"Ma Thể Kháng Pháp"` UTF-8 fix, Arc 1–10 interactive Boss passives, 4 new Thiên Ma VFX sheets (`D09`, `D10`, `E11`, `E12`), and full PK tactical skill redesign for `Thiên Không Ma Long` & `Phệ Giới Ma Hoàng`. |
