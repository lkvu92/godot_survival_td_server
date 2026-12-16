# C281 - Evolving tribulation spirits

Version: 2.0.0. Status: ACTIVE. Date: 2026-12-16.

## Scope and authority
Supersedes C111 form, unlock and skill-level scheduling only. Four existing 3x3 character sheets are presentation assets accessed through AtlasRegistry. Existing cultivation milestones, encounter counts (maximum nine), boss stat profiles, settlement, rewards and authenticated snapshot transport remain unchanged. No client gameplay fallback, new RPC or storage table.

## Schema
server/data/tribulation_config.json adds evolution_version=1, forms [{id,display_name}], wave_loadouts [{wave,form_level,skill_levels:[s1,s2,s3,s4]}] and five level dictionaries in each existing skill definition. Zero means unequipped. Each level merges over its skill definition; all coefficients, counts, warnings and statuses are authoritative server data. Invalid or incomplete evolution configuration blocks snapshot admission.

Wave table: 1=(1;1,0,0,0), 2=(1;2,0,0,0), 3=(1;3,0,0,0), 4=(2;4,1,0,0), 5=(2;5,2,0,0), 6=(3;5,3,1,0), 7=(3;5,4,2,0), 8=(4;5,5,3,1), 9=(4;5,5,4,3), 10+=(4;5,5,5,5). The tenth row defines future behavior without changing existing encounter counts.

## Interfaces and behavior
TribulationEvolution.validate(config), resolve(config,wave), skills(config,wave). Boss resolves its form and equipped level dictionaries once at setup. Highest newly available skill is cast first; subsequent choices preserve weighted anti-repeat scheduling. Hazard lifetimes cover complete sequential strikes and warnings. Skill announcements include level, boss HP label includes spirit name. Atlas frame/count APIs accept optional form_level.

Five levels: Thi?n Ph?t grows 1/1/2/2/3 strikes; L?i V?c grows to two zones with slow and a final pulse; L?i V?ng grows 3/3/4/4/5 deterministic hits with configured status effects; Cu?ng L?i grows 1/1/2/2/3 dragons with deterministic aftershocks. Damage remains explicit thunder through the C240 actor pipeline. No unannounced homing or overlapping independent casts. New mechanics retain distinct warnings.

## Verification
Validate wave boundary table, all five levels per skill, malformed remote data rejection, frame dimensions/counts for every form, scheduler entry cast, hazard sequencing/status/damage; run client static checks and backend build. Balance and mobile performance require separate playtesting. Live server synchronization must use backup/CAS/readback; editing seed alone does not update an existing DB.

## Changelog
| Version | Date | Change |
|---|---|---|
| 2.0.0 | 2026-12-16 | Unify the 4 Tribulation Spirits (`tribulation_loi_linh_1..4`) as first-class character entities (`balance_version = 4`) with `base_attributes` (`hp`, `atk`, `def`), `growth_per_level` (`hp`, `atk`, `def`), and `balance_x` ranges. Runtime stat formula is `stat = base + level * growth * balance_x(level)` via shared `StatBalance` (where `level = cultivation_level + wave - 1`), superseding the 9-row `boss_profiles` + wave-step table across server RPC (`admin_tribulation_get`/`publish`), client `TribulationBalance.gd`, seed JSON, DB, and Admin UI `TribulationManagementView`. |
| 1.0.0 | 2026-11-25 | Four spirit forms and server-authored five-level skill progression by ??o. |

Acceptance: [C281 report](../reports/C281_ACCEPTANCE.md).
