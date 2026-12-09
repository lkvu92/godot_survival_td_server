# C301 — Thiên Ma Arc9/10 campaign

Version:0.4.0 | Status:IN_PROGRESS | Updated:2026-12-07

Boss-S2 presentation 0.4.0: DR2 gains sky-breach, contact-jet, crystalline-shatter and shockwave layers. EM2 gains inward-stream pulses, compressed core, distinct spatial rupture and shockwave aftermath. Seven new shared presentation sheets; authoritative skill counts, geometry, timings and damage remain unchanged. Unlaunched decorations cancel, released crystal impacts and a confirmed final burst finish their cosmetic aftermath. Local implementation evidence lives in workspace `output/skill-vfx/thien-ma-arc9-10/boss-s2-v2/`.

Presentation acceptance 0.3.0: retest every recipe/tier for release, collision, propagation, hit/miss, interruption, overlap and cleanup. Visuals must share authoritative impact points/travel time, repeated shockwaves must follow hit phases, status art follows its recipient and refreshed support art must not stack unintentionally. Server gameplay schemas and numbers remain unchanged. Evidence: workspace `output/asset-audit/arc9-10-skills/`.

Presentation correction 0.2.1: ordinary creeps display no ground snapshot. Boss active snapshots use registered texture assets only, without procedural outlines. Repeated damage ticks sharing the same immutable footprint share one warning node; timing/collision remain server-authored.

## Schema and scope

`arc_thien_ma_xam_lan` order9 Lv71–80; `arc_thien_ma_do_bo` order10 Lv81–90. Stages `stage_9_01..10`, `stage_10_01..10`, each20waves and normal/epic/legend. Twelve independent species reference twelve presentation sets. Thirty shared skill definitions expose six authored tiers: Arc9 tiers1–3 and Arc10 tiers4–6; base attacks neutral. Entry shape follows C239 `{species_id,level,elements,count,exp,skills:[{skill_id,level,slot?}],difficulty_overrides}`. Species own base/growth, not fixed elements or implicit skill lists. Epic/Legend add3/5 enemy levels with explicit skill tiers, no legacy stat multipliers. Stage5/10 bosses are MaLong/MaHoang; each equips three attack skills and one self passive.

Authoring input is versioned server data; published C259 tables and authenticated config snapshot remain authoritative. Presentation-only manifests live in client. Never create gameplay fallback JSON in client. Existing C239/C240 APIs and seven-argument damage protocol remain unchanged; damage uses ATK times current authored skill tier, fixed element forwarded exactly once.

## Interfaces and lifecycle

Existing `get_game_config({table:"all",app_version})` supplies validated arcs/stages/waves/progression. Existing campaign admission/save/settlement and `preview_sweep/start_sweep/get_sweep_status/finish_sweep/cancel_sweep` retain their schemas and character ownership. Missing config/network blocks start/mutation per C121. New stages participate in normal clear/mode prerequisite checks, server rewards and sweep checks; no local rewards or sweep bypass.

AtlasRegistry owns background, sweep panorama, body sheets and shared VFX. Cast snapshots lock origin/aim/shape/dimensions/all points at warning start; boss high-damage actives have a full2s lead. Collision and warning use the same immutable geometry. Interrupt consumes cooldown, stops unreleased/channel components and suppresses fake impacts; released independent hazards retain their declared lifecycle. Save/restore cannot rearm consumed hits/phases; pooling clears all timers/marks/shields/visuals. Basic-hit healing counts actual HP loss only; boss phases use own HP and capped self effects, no ally dependency.

## Release and acceptance

### Arc9/10 power measurement (2026-12-07)

Nullable-stage correction: optional legacy `boss_skill_ids:null` is normalized to an empty list in WaveManager. Explicit v2 skills are untouched. A measured boss-stage clear requires every authored boss in boss_timing with positive lifetime; runtime errors invalidate PASS. Preserve the invalid initial run and rerun with a new source fingerprint.
Read-only measurement may export selected arc orders 9/10 from the local DB and run the existing mortal Godot full-wave harness. Extend fixture export/recommender selection without changing the default Arc1–8 scope. Preserve current recommendations and player state. Report fixture revision/digest, hero/loadout policy, ordinary card offers, fixed seeds, hero-level cap99, deaths/timeouts and clear-rate threshold. Unsatisfied thresholds remain UNSOLVED, never substitute guessed power. Publication/calibration is a separate action after evidence. Benchmark-only fixtures are not client fallback.

Build deterministic catalog/projection and local rollout/rehearsal from target revision with backup and readback; preserve unrelated arcs, actors, economies and player state. Production publication is outside this task. Technical gates: metadata/alpha/linkage; all60stage-mode compilations; executable skill behaviours including self/support passives; warning hit/miss/CC/timing; resume/pool; unlock/sweep regressions; server build; applicable Godot/server static suites. Record real limitations; static checks do not establish balance or mobile performance. Contract becomes ACTIVE only after required implementation and evidence.

## Changelog

|Version|Date|Change|
|---|---|---|
|0.4.0|2026-12-07|Layered boss-S2 redesign: sky/crystal contact/shatter, intake/core compression/rupture, shockwaves and interruption-safe aftermath.|
|0.3.0|2026-12-07|Full skill/visual retest, presentation lifecycle/placement fixes; document remaining socket and alpha limits.|
|0.1.0|2026-12-07|Define two Thiên Ma chapters, twelve independent actors, thirty shared skills, all-mode stages and server-owned sweep integration.|

## Integration evidence (0.2.0)

Local develop publication completed: config35, release57, revision72209. Authenticated client validation compiled all60stage/mode combinations. Server assertions58295 and Godot combat assertions1241 passed. See server `docs/reports/C301_THIEN_MA_ACCEPTANCE.md` and workspace `output/skill-vfx/thien-ma-arc9-10/STAGE_PLAN.md`. Balance, mobile performance and the pre-existing Arc2 reproducibility failure remain explicit acceptance limits; status stays IN_PROGRESS.

|0.2.1|2026-12-07|Hide creep snapshots; boss snapshots use assets only; merge repeated ticks on identical footprints.|

## Alpha repair (0.2.2)

Audited96runtime PNGs; replaced Arc10 mage idle and VFX W04/A04/E01 with built-in imagegen edits/regeneration. Canonical runtime and production sources are synchronized. IDs/timing/gameplay unchanged. Full review and remaining faint-alpha padding warnings: workspace `output/asset-audit/arc9-10-alpha/REPORT.md`. Broad matte removal was visually checked on light/dark backgrounds; strict padding and comprehensive animation review are not claimed.

## Skill quality retest (0.3.0)

Thirty recipes across six tiers:528 logical branch cases passed,60 rendered variants/300 captures reviewed. Contact and explosion placement/timing, directional art, shockwave staggering, full one-shot playback, root following, recipient-owned support art, phase deduplication and dead-caster hazard completion are covered. Source sockets are still actor-root based rather than frame-authored mouth/hand sockets; alpha padding and full continuous motion/mobile acceptance remain open. Evidence: workspace `output/asset-audit/arc9-10-skills/REPORT.md` and `index.html`. No server gameplay changes or production publication.

## Boss-S2 implementation evidence (0.4.0)

Seven new canonical RGBA sheets are registered through AtlasRegistry; DR2 and EM2 use distinct contact/explosion/aftermath sequences. Full546case regression and focused60case tests pass; four Godot motion previews and36phase captures are saved in workspace `output/skill-vfx/thien-ma-arc9-10/boss-s2-v2/`. Authoritative gameplay and local published release are unchanged. Semantic VFX frame pivots and D03/E03/E04/E05 anchor corrections are presentation metadata. Padding and body-socket limits remain explicit; contract stays IN_PROGRESS for broader acceptance.
