# C137 - Layered talisman skills 16, 26-30

Version: 1.3.1 | Status: ACTIVE | Updated: 2026-12-16

## Authority

`server/data/skills.json` owns all balance and cast timelines. `client/data/atlas_registry.json` registers the exact files declared by each `client/assets/skill_vfx/skill_phap_bao/skill_talisman_*/skill_components.json`; runtime accesses them only through `AtlasRegistry`. `LayeredTalismanCast` validates every required field before casting, and `levels[].cast_config` may override presentation or balance.

Each real impact owns one damage phase and per-target ledger. Effects that are expressly visual-only (formations, rifts, dust, vines, ash, scroll and aura) never damage. The sum of normal phase ratios remains the configured `damage_pct` for the cast; 28 remains an incoming-damage conversion skill.

## Current assembly and damage

| Skill         | Asset assembly and timing                                                                                                                                                                                                                                           | Damage budget                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 26 Tru Tien   | Uses `main_xuanyuan_sword.png`, `main_effect.png`, `ground_rift_effect.png`, and `sword_intent_particles_effect.png`. 4–6 swept slashes (0.20s apart, final straight slash 1.5x scale; `width` 62–78px, `duration` 1.6–2.0s) reaching full viewport diagonal.       | Equal split across `slash_count`: total 160/200/240/280/320% ATK (L1–L5). Ignores 100% DEF; executes non-boss creeps at <=12–20% HP when shield <= 0. Bosses and player opponents receive only normal slash damage.            |
| 27 Hon Don    | `stasis_formation_effect.png` appears beneath target first. `main_effect.png` descends once (`bell_radius` 115–155px); phantom scale 1.155. Three `time_ripple_ring_effect.png` instances expand (`ring_radius` 420–540px, 0.35s apart).                            | Bell 40%; each ripple 20%. Total 140/175/210/245/280% ATK; ripples apply `stasis_duration` 2.0–3.2s.                                          |
| 28 Am Duong   | `taiji_ground_formation_effect.png` + `yin_yang_fish_aura_effect.png` (scale 1.2) follow Hero; incoming absorbed hits spawn `healing_reversal_effect.png` and `counterattack_spikes_effect.png` (`counter_range` 200–280px).                                        | `stats.damage_pct = 0` & `cast_config.damage_pct = 0` (no free damage or phantom CP DPS). Duration 6–10s, absorb 60–80%, true counter 25–45%. |
| 29 Hoa Trung  | `main_effect.png` scroll; looping `creation_vortex_effect.png` pulls toward the viewport center sampled in world coordinates at cast time for `1.0–1.4s` within `r=200–260px`; `mountain_mirage_effect.png` rises once; transient `life_drain_vines_effect.png` binds only visually.                                                         | Vortex 3x 20% + mountain 40% = 200/245/290/335/380% ATK total. Permanent 15–25% ATK & speed reduction (non-stacking).                         |
| 30 Khai Thien | `main_effect.png` (1200x1200, 400px/frame; `coordinate_size: 400`, `pivot: [200, 200]`) descends to target feet + screen shake; `primordial_void_rift_effect.png`; 3 scaled `fire_pillar_effect.png` eruptions (`r=140–180px`) with `100–140px` knockback chaining. | Axe 60% + 3 pillars 40% = 160/200/240/280/320% True Damage (`burn_dps_pct = 0`). Shields/invulnerability apply.                               |

SkillManager also requires a target for 26, 27, 29 and 30; only the self-field 28 can cast without one. The talisman manifest presentation now shows the equipped talisman icon and display name together.

## Lifecycle and verification

`TalismanLayer` advances every 3x3 frame for both one-shot and looping sheets. Attached freeze overlays follow freeze status; transient vine overlays expire with their own layer duration; pooled enemies cannot inherit an old visual because generation is checked. Long physics steps still resolve every crossed phase once.

Run from `client` when a Godot executable is available:

```
Godot --headless --path . --scene res://tests/TestLayeredTalismans.tscn -- <absolute-server-data-directory>
```

Also run `powershell -ExecutionPolicy Bypass -File tests/run_static_tests.ps1` and from `server`, `node tests/test_layered_talisman_config.cjs`.

## Changelog

| Version | Date       | Change                                                                                                                                                                                                              |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.3.1   | 2026-12-16 | C311.1 Visual Polish: upgraded `#27` Đông Hoàng Hỗn Độn Chung `main_effect.png` to `1200×1200` (`coordinate_size: 400`, `pivot: [200, 322]`, `duration/cycle: 2.15s`, `hold: false`); `#16` 4-pulse multi-point glacier sword drops (`r=220–308px`); `#29` `r=480–620px` + 5 mountains; `#30` double shockwave ring + 5 pillars. |
| 1.3.0   | 2026-12-16 | C311 Full Talisman Overhaul: relaxed optional `bonus_layers`, multi-pillar `#30` (5 pillars), multi-ray `#28` (8–12 rays + active Yin-Yang pulse), Boss-capped `damage_scaling` (`DEF%`/`MaxHP%`), expanded radii, and shared impact/shockwave VFX. See [C311_TALISMAN_OVERHAUL.md](C311_TALISMAN_OVERHAUL.md). |
| 1.2.1   | 2026-12-02 | Restricted #26 execution to non-boss creeps and anchored #29 to the viewport center at cast time. |
| 1.2.0   | 2026-11-19 | 5-tier progression on #16, #26–#30 (`Lv.1/6/11/16/21` unlock mapping); #28 `damage_pct = 0`; #30 `axe` `coordinate_size: 400`, `pivot: [200, 200]`; explicit `frame_width`/`frame_height` in `atlas_registry.json`. |
| 1.1.5   | 2026-10-27 | C230 integration: ice uses normalized 400px coordinates with compensated world scale; shared layer pivot supports actual frame sizes. Six existing gameplay budgets remain unchanged.                               |
| 1.1.4   | 2026-10-19 | Reduced bell phantom by 30%; skill 30 now strikes target feet with screen shake and chains scaled fire pillars through directed knockback.                                                                          |
| 1.1.3   | 2026-10-19 | Skill 26 now uses four 0.20s sweeps, with a 1.5x final straight slash that reaches the whole viewport.                                                                                                              |
| 1.1.2   | 2026-10-19 | Centered skill 28 aura exactly on the Hero foot anchor and increased its scale by 1.5x.                                                                                                                             |
| 1.1.1   | 2026-10-19 | Recalibrated skill 28 aura to the Hero anchor and made counter VFX follow the Hero during its burst.                                                                                                                |
| 1.1.0   | 2026-10-19 | Corrected component-to-runtime assembly, target-centric stasis, phase hitboxes and fixed damage budgets for skills 26-30; added talisman cast name.                                                                 |
| 1.0.0   | 2026-10-18 | Initial layered talisman implementation.                                                                                                                                                                            |

## C230 integration note (2026-10-27)

Mid-tier behaviors 17–25 are implemented separately by MidTierTalismanCast, inheriting shared helpers. Existing six C137 gameplay budgets remain unchanged. Ice layers now declare 400px source coordinates after asset normalization, with pivot and world-scale compensation; the static foot overlay stays 256px. See C230_MID_TIER_TALISMAN_SKILLS.md for source-scoped effects and validation.
