# C239 Levelled enemies and shared skill atlas

Version: 1.10.1 | Status: ACTIVE | Date: 2026-12-29

## Changelog
| Version | Change |
| --- | --- |
| 1.10.1 | Regenerate Arc 1–7 migration catalogs with current V2 species, visual set references and migration 390 stage levels (+3 epic, +5 legend). Preserve the 388 awakened roster, pools, V2 pilot stats and external mode skills. Publish canonical native skills and bindings from creep_boss_skill_atlas.json. |
| 1.10.0 | Arc 1–6 creep levels, independent awakened variants and staged element pools. V2 stats use the existing published bands. See [migration 388](../reports/C239_ARC_BALANCE_388.md). No RPC, account gate, boss or reward change. |
| 1.9.2 | Offline C239 build/load for Arcs 1-7 resolves species_id and authorized presentation_id, preserving explicit exp. Validate Arcs 8-10 against C287/C301. Unknown references fail locally. No runtime RPC, DB or C310 changes. |

## Early creep stat curve (1.8.3)

The authoritative `enemy_framework.creep_early_level_scale` object carries
`factor: 0.85`, `full_through_level: 30`, and `restore_at_level: 40`.
For non-boss species only, compile HP, ATK and DEF as the existing
`base + (level - 1) * growth`, multiplied by 0.85 through level 30.
From levels 31-39 the multiplier is `0.85 + 0.15 * (3t² - 2t³)`, where
`t = (level - 30) / 10`; it is 1 at level 40 and above. Missing curve data
preserves the old linear result for historical snapshots. Bosses, levels,
skills, waves, rewards, other stats and account gates are unchanged.
Validate this catalog field before publication; no client-only fallback.

## Arc 2 Snow Mage attack cadence (1.8.1)

Snow Mage uses 0.80 attacks per second (80 SPD, 1.25 seconds per basic attack) with zero attack-speed growth. Comparable Arc 1, 3, 5 and 7 campaign rangers use 1.05 attacks per second. This species-specific reduction gives players more time between ranged attacks in Arc 2. The catalog and authenticated progression snapshot carry the value through the existing schema.

## Arc 1-10 growth and boss movement (1.8.0)

For every authored campaign species in Arc 1-10, multiply the current `growth_per_level.hp` by 1.30 and `growth_per_level.atk`/`def` by 1.15 exactly once. Multiply each boss species `base_attributes.move_speed` by 1.15; speed growth remains unchanged. Preserve level-1 HP/ATK/DEF, attack speed, skills, levels, rewards, waves and elemental baselines. This is a balance change; clear rates need live measurement. Ruins Bach Trach follows C285 separately.

## Enemy growth increase (1.7.6)

Increase `growth_per_level.hp`, `.atk`, and `.def` by 15% for every creep and boss species in Arc 1–8. Apply the factor once to the current authored values, and publish the matching C259 catalog through a revision-guarded, backed-up local operation. Keep level-1 base attributes, boss element base attributes, levels, skills, rewards, movement and attack speed, wave contents, logging, and server run validation unchanged. The effective stat at level L remains `base + (L - 1) * growth`. This is a balance change; live clear rates require gameplay measurement.

## Difficulty loadout replacement (1.7.5)

An override may supply exactly one of skills, skills_by_element or
loadout_template_id. That selection replaces the inherited loadout source;
clear the other inherited loadout fields before merging. A level-only override
inherits its original source. Conflicting explicit selections are rejected.
Apply the same rule in client compilation/preloading, C259 projection/validation,
C269 resolution and C277 frozen catalog collection. Otherwise a Normal template
can silently shadow an explicitly authored Epic/Legend skill list. No base
stats, levels, count, EXP, spawn schedules, elements, rewards or Normal loadouts
change. This corrects resolution of the author's selected per-mode source.

## Authoring regression alignment (1.7.4)

Canonical Arc 2–7 migration builders and committed migration inputs currently
use Epic +5 and Legend +10 enemy levels relative to Normal. The campaign
integrity regression checks those exact authored offsets, while retaining
stage/count/timing/EXP/species/loadout checks. This corrects stale test offsets
of +1/+2; it does not change migration data, runtime difficulty or live stages.

## Explicit production campaign rollout (1.7.1)

The authorized rollout imports the target production catalog through C259 and enables the 70 canonical Arc 1–7 stages in one transaction with catalog publication. It is not a generic seed or a local DB copy. Plan against a consistent target snapshot; require CAS on stage/wave/config/catalog inputs, backup and a tested rollback. Preserve target species/skills/baselines, stage levels, unlocks, loot, recommendations, count, EXP and spawn timing. Clear only legacy stage boss skill selectors, replace wave entries with validated canonical v2 loadouts, and install v2 stage rules while retaining target required_user_level. Two compatibility stages stay legacy. Keep the existing v2 scheduler until each stage is explicitly saved through C269; opening Stage Designer must not change pacing or element policy. All three difficulties must validate, and authenticated bootstrap must admit the published snapshot. Existing runs retain version admission rules; no client fallback or player-state writes.

|Version|Date|Change|
|---|---|---|
|1.8.3|2026-12-12|Apply a server-authored 0.85 HP/ATK/DEF multiplier to v2 creeps through level 30, easing back to 1 by level 40; bosses and old snapshots unchanged.|
|1.8.1|2026-12-12|Reduce Arc 2 Snow Mage basic attack speed from 1.05 to 0.80 APS.|
|1.8.0|2026-12-08|Increase Arc 1-10 HP/ATK/DEF growth by 30%/15%/15%, and boss move speed by 15%.|
|1.7.6|2026-12-05|Increase Arc 1–8 creep and boss HP/ATK/DEF growth by 15%; preserve base stats and non-growth systems.|
|1.7.5|2026-12-05|Replace inherited loadout sources when a difficulty explicitly chooses skills/template/map; align compiler, projection and frozen skill collection.|
|1.7.4|2026-11-24|Align campaign integrity regression with existing authored +5/+10 difficulty offsets; no gameplay changes.|
|1.7.3|2026-11-20|Reduce move_speed of all current enemies (creeps, bosses, boss element baselines, and legacy definitions) by 20% (factor 0.8) across authoring seeds and local C259 catalog release.|
|1.7.2|2026-11-12|Guarded local cluster wrapper for the existing target-derived 70-stage rollout, protected hashes, PostgreSQL rehearsal and Stage Designer admission.|
|1.7.1|2026-11-06|Explicit target-derived C259 import and atomic 70-stage production rollout, protected by backup/CAS/readback and rollback.|

## Local cluster rollout wrapper (1.7.2)

`tools/initialize_campaign_v2_local.py` exposes the existing 1.7.1 target-derived rollout planner to the local develop DB over loopback. Default is a consistent read-only plan; --apply explicitly imports/publishes all 70 canonical stages atomically. Snapshot, plan and CAS rollback artifacts are retained under ignored nakama/backups/c239-local-v2. Refuse an already managed catalog; preserve existing account/profile/identity/seed-marker/registry hashes and target compatibility stages. No generic seed guard bypass, legacy installer or automatic switch to the designer scheduler. Source snapshot CAS and catalog revision guards remain required.

Disposable-schema SQL acceptance covers full publication and rollback on late failure. Offline admission validates 70 Stage Designer documents and 210 difficulty plans. This is technical readiness, not live application, production cutover or balance acceptance.

## Scope and authority
Version 2 is opt-in per stage.stage_rules.enemy_framework_version. Legacy stages retain their original spawn/stat generation. Damage resolution for every stage is shared under C240. Authoritative catalog is progression.enemy_framework, transported by the existing authenticated config bootstrap RPC (request {table:"all"}; response progression includes enemy_framework). Existing game_config progression seed path is reused. No new RPC, local gameplay fallback, profile mutation or production publication. Test-only fixtures may load explicit server data in the existing harness.

## Schema
enemy_framework = {version:2,max_level:200,species:{id:{visual_definition_id,base_attributes,growth_per_level}},skill_atlas:{id:{id,element,kind,levels:[{level,damage_multiplier,cooldown,range,radius,slow_percent,slow_duration,hp_multiplier}]}}}. Species have no element or learnable-skill list. Species attributes use base+(level-1)*growth. Visual references provide presentation only; rewards are explicit on species. Stage entries have species_id, level, elements OR random_elements:{pool,weights,count}, skills:[{skill_id,level}], count, interval, start_delay and optional difficulty_overrides keyed normal/epic/legend. No stat overrides or legacy combat multipliers on v2 entries. Growth never derives from hero stats.

## Interfaces and combat
EnemyFramework.compile_stage(stage, catalog, enemy_definitions, difficulty, seed) returns {ok,waves,error}; invalid data blocks admission. compile_entry creates a spawn descriptor per individual during loading. SharedSkillService.learnable filters the global atlas solely by element; resolve and cast accept any combat actor, skill ID and level. Skills have fixed element and damage=live caster ATK*level coefficient. Passive max_hp and direct/area damage with optional slow are initial executors. Native legacy skills resolve through their existing specialized Enemy adapters; no species skill allowlist.

Elements use the C240 global damage pipeline and immutable 32x32 lookup built from the authoritative server matrix. Defender selects its safest element; fixed-element skills use their own singleton attack mask. Neutral basic attacks use 1.0 and no elemental affinity modifiers. Empty defenders receive 1.3 from five-element attacks; all-five defenders receive 1.0. Damage rules apply to all actors/modes, independent of stage framework version. Only levelled spawning/catalog admission remains opt-in.

Random elements use a private seeded RNG, unique weighted draws per spawn. Compile metadata stores stage seed and individual descriptor for resume. Resume re-resolves descriptors against current server catalog, never trusts cached attributes or skill payload. Pooled actors clear v2 fields/cooldowns. No node preallocation for the complete stage. Stat buffs remain live.

## Pilot and acceptance
Test fixture clones stage_7_05 into a separate test arc with equivalent formation/count/timing/EXP. Three difficulty levels replace legacy multipliers. Seed profiles exercise empty, singleton, dual and all-five elements. No campaign arc or recommended_power is migrated. Compare baseline and pilot on 5 heroes x 3 difficulties x 5 seeds (150 total), mortal full20 waves, ordinary offered cards, deterministic kite policy and Lv60 no gear/affinity. Additional level -5/+5 lanes establish level sensitivity. Target: level increases monotonically increase authored HP/ATK/DEF, runtime lane effects reported rather than assumed; no invalid configuration/runtime errors or timeouts; clear rate and timing differences reported, no claim of equivalent balance without evidence. Performance: compile <250 ms and peak process memory/frame statistics compared observationally, headless accelerated runs do not certify mobile budgets.

## Gates
Unit/runtime tests cover growth, invalid input, all 1024 element pairs, skill element overrides, shared player/enemy casts, deterministic random selection, difficulty exactly once, pooling and resume. Both static suites and backend build required. Acceptance report records failures and leaves status IN_PROGRESS if global gates or balance acceptance remain unresolved. No bulk migration before report review.

## Creep/boss atlas migration 1.2

Canonical authoring input is server/data/creep_boss_skill_atlas.json, transported inside progression.enemy_framework.skill_atlas with enemy_skill_bindings. All inline attacks, boss casts/passives and generic traits are catalogued and deduplicated by complete behavior plus fixed element. Existing enemy JSON fields are generated compatibility projections, checked against the canonical source; they are not independent balance sources. Bindings contain skill_id/level and preserve legacy executor IDs. Runtime resolves bindings before Enemy setup. Native executor payloads preserve targeting, windup, projectile, passive/trigger and multi-component behavior. No production publication, automatic stage-v2 migration, hero migration or pet-learning UI. Missing references/unsupported payloads reject admission, never silently use stale projections.

Native atlas entries use kind=native, executor=enemy_cast|enemy_trait, fixed element, and explicit levels with payload dictionaries. Existing authored behavior is level 1; levels 2-5 increase direct damage coefficients by 10% per level while preserving geometry/cooldown/control timing. Traits without damage remain unchanged until separately tuned. Legacy bindings stay level 1. Native skills can be equipped by v2 stage references and materialize into the existing actor adapters; stat/damage math still uses C240. Player/pet learning UI and actor-specific passive execution adapters remain separately scoped. All generic neutral traits are universally eligible.

Acceptance requires exact level-1 projection parity for every enemy, deduplication, deterministic regeneration, negative reference/level/element tests, native v2 compile routing, runtime boss regressions, both static suites and backend build. Generated metadata and local fixtures must never change player state.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.4.0 | 2026-10-30 | Complete Arc 1 local migration, independent species growth, random primary element plus 10% dual-element creeps, explicit element loadouts, native basic casts, persistent inline icons, lifecycle and UI evidence. Balance is a later phase per user instruction. |
| 1.2.0 | 2026-10-30 | Migrate all creep/boss definitions into a canonical shared atlas with explicit level bindings, native executor adapters and verified compatibility projections. |
| 1.1.0 | 2026-10-30 | C240 supersedes pilot-only damage policy: global server-matrix lookup, confirmed neutral basics; spawn v2 remains opt-in. |
| 1.0.0 | 2026-10-30 | New levelled species, shared element-filtered skill atlas, compiled spawn descriptors, multi-element lookup and isolated runtime pilot. |

## Acceptance 2026-10-30
Runtime 1,097 checks PASS; client/server static suites PASS; backend build PASS; 150 paired benchmark + 30 sensitivity cases technical PASS with source fingerprints. See [acceptance](../reports/C239_ACCEPTANCE.md). ACTIVE covers the opt-in framework and isolated pilot; broad migration remains REVIEW_REQUIRED. No production/DB writes. Optional PostgreSQL suites were not configured.

## Migration acceptance 2026-10-30

165 deduplicated native definitions, 305 enemy bindings and 99 projected enemy definitions; all have five levels. Element correction: ice skills use water. Existing legacy bindings may differ from actor element; stage-v2 admission enforces eligibility. Native execution currently targets Enemy adapters; pet/hero adapters remain future work. Production publication and stage rollout are separate. See `docs/reports/C239_ATLAS_MIGRATION.md`.

## 1.3 pilot rollout

Use migrated native skill bindings in the real pilot, preserve count/timing/EXP, validate species roles, show every defensive element, rerun 150 paired cases plus 30 sensitivity cases before tuning and single-stage rollout. Production publication remains a separate release.

## Arc 1 migration 1.4

Scope: all 10 stages of order-1 arc `arc_flame_frontier` (`stage_flame_frontier`, `stage_2_02`..`stage_2_10`). Canonical migration authoring input `server/data/c239_arc1_migration.json` contains explicit species and complete stage wave definitions; local installer transports these into game_config.progression and game_stages/game_stage_waves. Existing legacy seed waves remain reference inputs for count/timing/EXP parity, not runtime fallback. No new RPC. Preserve other arcs, stage IDs, unlocks, loot, EXP, recommended_power and player data. Local publication is authorized; production excluded.

Creeps choose a uniformly random primary five-element at loading; independently 10% choose one distinct secondary element. `random_elements.second_element_chance` is a per-individual probability, not a guaranteed quota per wave. `skills_by_element` explicitly selects equipped IDs/levels/slots by primary element; no automatic skill recoloring or species allowlists. Native basic is neutral and explicit. Bosses retain fixed authored fire loadouts; HP/ATK/DEF use independent base+(level-1)*growth. Difficulty changes levels and skill levels only.

Technical gates: 10 stages x 3 difficulties compile/spawn/resume, seed reproducibility and isolation, probability distribution, field validation, pool reset, all fixed-element skills eligible, live ATK damage, basic cast once, local DB readback and authenticated config admission, inline icon screenshot evidence including dual-element and boss. Balance/clear rate is observational and must not block migration (user instruction supersedes old pilot balance gates). Server EXP cap must account for explicit v2 entry.exp.

## Arc 1 acceptance 2026-10-30

Arc 1 local migration: technical PASS, 10 stages / 185 authored waves, 28,289 mechanism checks, 30/30 full-wave technical runs, authenticated config admission and rendered Main/HUD screenshot. See `docs/reports/C239_ARC1_ACCEPTANCE.md` and `C239_ARC1_RUNTIME.json`. ACTIVE here certifies the implemented framework and Arc 1 local rollout; other arcs and production remain separately scoped. User instruction defers balance to the final phase, superseding older pilot balance gates.

## UI and early-arc correction 1.4.1

Per user correction: preserve the original creep HP bar and primary element anchor. Extra icons extend LEFT on the same baseline. Boss primary stays in its existing HUD badge; extra owned elements form one horizontal row immediately below the boss HP bar. Do not add a world-space boss element bubble. Arc 1 creeps are single-element with their prior element distribution; dual-element spawning is allowed only from campaign order 6. The previous 1.4 uniform/10%-dual Arc 1 rollout and screenshots are superseded by this correction.

Correction acceptance: see docs/reports/C239_UI_ELEMENT_CORRECTION.md. Arc 1 preserves the exact legacy 70%-arc/30%-authored distribution (all current Arc 1 species are fire), with zero dual creeps. Restored creep anchors and boss secondary HUD rows have rendered evidence.

## Compact element groups 1.4.2

User-requested AvatarGroup-small style spacing: 30px icons overlap by 12px (18px center step). Creep extras extend left from the unchanged primary anchor; boss extras remain a horizontal group below the HP bar. No data, spawn or damage change.

## Boss secondary element anchor 1.4.3

Align secondary elements to the left under the boss HP fill, following the user annotated reference. Keep the primary badge unchanged and retain compact 18px icon steps.

## Half-overlap element groups 1.4.4

User requests 50% overlap: 30px element icons use a 15px center step. Creep extras remain left of the original primary anchor; boss extras retain the approved left-aligned position below its HP bar.

## Campaign arcs 2-7 migration 1.5

Migrate all 60 stages of campaign orders 2-7 using ARC_CREATION_WORKFLOW.md. Each stage preserves its wave structure, counts, timing, EXP, loot and unlocks, with independent species growth and fixed-element atlas skills. Arcs 2-5 use one element with legacy distribution; Arc 6-7 may use independent 10% dual-element creeps. Keep boss-specific executors and neutral basic rules. Validate each arc across three difficulties, native execution, resume, pooling, server EXP and UI before local installation. No production publication; balance is a separate later phase.

### Campaign authoring and transport details

Arc 1?5 use separate generators; Arc 6?7 share `arc67_levelled_catalog.cjs`. Explicit `loadout_template_id` references deduplicated fixed-element skill maps in `enemy_framework.loadout_templates`; every branch is validated before configuration admission. Arc 6 reuses the same species base and growth as earlier arcs and selects only catalog-whitelisted `presentation_variants`. Native B?ch H? skills remain metal and Chu T??c skills remain fire; a boss element change must use separately authored compatible skills, never recolor a skill.

Local installers are scoped to one arc and update the shared framework catalog. The authenticated `--campaign` readback checks all 70 stages. Full-wave immortal runs are technical evidence only; balance and production deployment remain separate.

## C239 1.6 ? Role baselines and multi-element boss stats

Campaign enemy balance uses a server-authored immutable role baseline and a fixed-element boss baseline; these are initially derived from the five hero level-1 values agreed by the user, but are stored independently and never read hero attributes at runtime. Creep roles tank, damage, ranger, medium and runner use respectively HP/ATK/DEF/ATK SPD/SPD baselines (88,2.6,3,0.775,145), (18,6,0.25,0.725,147.5), (23.5,2.4,1.2,1.5,142.5), (48,2.3,1,0.75,224), (37,1.25,0.3,1.56,268). HP/ATK/DEF grow linearly as base ? level; attack speed, movement speed and range do not multiply with level. Species own role and presentation.

Boss baseline by element stores HP/ATK/DEF/ATK SPD/SPD: earth=(3520,5.2,22.5,1.86,290), fire=(2880,6,7.5,1.74,295), metal=(3760,4.8,18,1.8,285), water=(3840,4.6,15,1.8,280), wood=(2960,5,9,2.34,335). A boss with multiple elements takes the maximum per stat across its declared elements, independently of element order; then multiply HP/ATK/DEF by boss level. Fixed skill elements, C240 matchup, spawn policies and HUD remain unchanged. Boss baseline data are authoritative and validated; missing/neutral-only boss elements are invalid for this balance profile.

Creep levels increase every five waves. Boss base level is the maximum stage level of its arc; the boss level stays fixed at the arc maximum in all difficulties; skill levels still increase. Stage and required account levels are linearly interpolated and rounded over ten stages. This design is opt-in and does not change other game modes. Existing C239 incompatibilities in prior sections are superseded for campaign role balance only. Benchmark gameplay after implementation; technical acceptance is not a balance claim.

## Changelog 1.6.0 ? 2026-10-30

- Add independent role baselines and authoritative per-element boss baselines; multi-element bosses choose per-stat maxima.
- Migrate Arc 1?7 stage and account-level ranges, wave levels, fixed arc-max boss levels, local deployment and stage access checks.
- Local tests and observed boss timeout are documented in `docs/reports/C239_ROLE_BALANCE_LOCAL.md`; balance remains open.

## Changelog1.6.1 — 2026-11-02 seed compatibility fix

Generic legacy stages seed must preserve already-deployed v2 stage rows, waves and extension metadata rather than overwrite waves while leaving v2 rules. Report preserved_levelled in seed result; no automatic production migration. Recheck native stage lock inside the atomic seed transaction to reject a concurrent legacy downgrade. Explicit v2 authoring rejects legacy override fields in every difficulty branch before writes. Existing local catalog corruption is repaired from canonical migration inputs with backup/CAS; player and finance data untouched.

Changelog 1.6.2 (2026-11-03): C252 moves client bulk parse/validation to worker, pure element-matrix validation and opt-out of live matchup prepare for admission only. Gameplay/default compilation and authority rules unchanged; desktop regressions PASS.


## C259 authoring authority - 1.6.3 (2026-11-04)

For migrated catalogs, C259 supersedes JSON-first authoring and the earlier no-new-RPC/publication scope. Enemy tables and immutable releases author the existing progression.enemy_framework runtime projection. Optional species.element_baselines takes precedence over the initial global boss baseline; import copies identical values, preserving math. Optional catalog_version identifies the published snapshot. Stage species_id projection and C239/C240 combat behavior remain compatible. Client presentation_assets resolve only through registered AtlasRegistry sources. See [C259](C259_ENEMY_CATALOG_ADMIN.md) and [operator guide](../ENEMY_CATALOG_ADMIN.md).

Changelog 1.6.3 (2026-11-04): DB authoring authority, independent per-boss baseline override, published catalog version and registered presentation assets; baseline migration preserves all existing framework parameters and wave entries.


## Changelog 1.6.4 (2026-11-04)

C259 neutral presentation IDs receive empty legacy binding records and retain explicit v2 stage loadouts. Arc 7 legacy catalog admission runs only for legacy Arc 7 stages; v2 stages use the already-completed framework admission checks. Legacy regression still rejects a missing elemental compatibility definition. No combat math changes.

## C239 1.7 — Creep and boss 20% growth stat balance (2026-11-05)

- Reduce creep growth per level by 20% across all 5 roles (tank, damage, ranger, medium, runner): growth_per_level[stat] = 0.8 * base_attributes[stat] for HP, ATK, DEF. Base attributes at level 1 remain unchanged.
- Reduce boss baseline stats by 20% for HP, ATK, DEF across all 5 elements in boss_element_baselines (Earth: 2816/4.16/18.0; Fire: 2304/4.8/6.0; Metal: 3008/3.84/14.4; Water: 3072/3.68/12.0; Wood: 2368/4.0/7.2). Attack speed and movement speed remain unchanged.
- Alleviate campaign mid/late-game progression block and prevent boss timeout; preserves deterministic generation, level-1 creep baseline, schema bounds and online authority.

## C239 1.7.3 — Global 20% enemy move_speed reduction (2026-11-20)

- Reduce `move_speed` of all current enemies (creeps, bosses, boss element baselines, and legacy definitions) by 20% (factor `0.8`, rounded with `Number((v * 0.8).toFixed(6))`):
  - 5 creep role baselines (`c239_role_baselines.json`): tank `116 → 92.8`, damage `118 → 94.4`, ranger `114 → 91.2`, medium `179.2 → 143.36`, runner `214.4 → 171.52`.
  - 5 boss element baselines (`boss_element_baselines` and 13 `element_boss` species): earth `290 → 232`, fire `295 → 236`, metal `285 → 228`, water `280 → 224`, wood `335 → 268`.
  - Scope: all 50 `enemy_catalog` / `progression.enemy_framework.species` entries (`base_attributes.move_speed`, `growth_per_level.move_speed`, and per-species `element_baselines.*.move_speed`) and all 99 legacy definitions (`enemies.json` / `metadata.legacy_enemies` projected into `game_enemies.catalog_projection`).
- Invariants: HP, ATK, DEF, attack_speed, attack_range, skill multipliers, rewards, waves/stages, heroes, and player/run storage remain unchanged; schema bounds (`>= 0.001`) preserved.
- Local DB rollout uses guarded C259 `enemy_catalog_batch` + `enemy_catalog_publish` (with full backup, CAS revision check, and idempotency marker); production rollout is excluded unless separately requested.


## Campaign enemy Balance X (1.9.1)

Creep and boss species use inclusive level bands 1?20 ?0.85, 21?40 ?1, 41?70 ?1.25, and 71?100 ?1.5. Outside these bands the factor is 1. Attack speed, movement speed, critical rate and critical damage use ordinary level growth. Skill cooldowns retain their authored values. Elemental bosses apply the bands to HP, ATK and DEF through their existing baseline calculation.

## Balance X (1.9.0)

Optional per-character balance_x is an ordered array of objects with from_level, to_level, and factor. Endpoints are inclusive integers 1–10000. Bands may have gaps but cannot overlap. Factor is finite and in 0–1000000. An omitted or empty array uses legacy growth. For a configured character, a gap uses factor 1. Core stats with a growth value use base + level × growth × factor, including at level 1. Hero caps still apply. Configured creeps use Balance X in place of the legacy early-level multiplier.

Hero combat levels add the difference between curve values at the adjacent combat levels to the run's starting build. Persistent attributes are projected from the hero catalog. Enemy changes follow the existing draft and publish workflow. Admin hero balance writes use admin_hero_balance_x_save with hero_id, balance_x, and expected_balance_x and return the saved balance_x. Existing server bootstrap delivers the values. Missing server configuration continues to follow the existing online-only behavior.

Campaign creep and boss seed: 0.85 at levels 1–30, 1.00 at levels 31–50 and 1.15 at levels 51–10000. Elemental boss HP, ATK and DEF use the elemental baseline × level × Balance X. Their elemental movement and attack-speed baselines are fixed.

| Version | Change |
| --- | --- |
| 1.9.0 | Add per-character growth bands, runtime and preview calculation, and admin editing. |
