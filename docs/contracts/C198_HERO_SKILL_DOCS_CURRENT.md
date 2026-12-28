# C198 Current hero skill documentation

Version: 1.3.1
Status: ACTIVE

## Current scope · 2026-12-28

HeroSkillCardText resolves the skill ID and offered level against DataRegistry. Keep the name and text keys for all 40 skills in the vi, en and zh skill bundles. Use numeric fields from the active level and mirror combat limits when reading older releases. The unlock level controls availability independently of the five combat levels.

Run `godot --headless --path client --script res://tests/hero_skill_cards.gd` from the workspace. To check another catalog, pass `--` followed by absolute paths to skill arrays. Check all 600 combinations per catalog and refresh the level tables from the seed. Record any differences from a running release separately.

## Historical alignment (2026-11-24)

Current skills.json has combat card criteria level 1 for all five hero pools;
persistent hero gates remain 1/10/20/30. Documentation and stale integration
assertions follow those existing values without editing gameplay JSON. This
supersedes older combat-card gate numbers in the historical hero contracts.

## Scope and interfaces
Documentation-only consolidation for all five heroes. Canonical entry point is
docs/HERO_SKILLS_CURRENT.md with docs/heroes/HERO_1.md through HERO_5.md,
mirrored in client/server repositories. Tables derive from current server
skills.json, while behavior is checked against client implementation.
Existing JSON schemas, seed/auth/config RPC request/response payloads, methods
and gameplay values are unchanged. C121 online-only/no-fallback rules remain.
Assets are only documented through existing AtlasRegistry IDs/manifest paths;
no textures, UiSkin styling or signal wiring change.

## Precedence and incomplete configuration
Older design contracts and dated snapshots point to the current pages and
explicitly retain their historical role. Update hero contract patch versions,
Changelog, contract registry and docs index. Reconcile stale fixed-domain,
HP-poison, hero skill slot and golden-body immunity claims.
Hero4 skill4 combat gate remains10 in the docs because config is unchanged.
Hero5 skill2 rune_hp_percent is now confirmed at0.002/0.003/0.006/0.008/0.01
under C197 v1.1.1. No missing values remain. Server publication is separate.

## Acceptance
Check per-skill stat table fingerprints against all20 authoritative rows,
verify links/assets/metadata and mirrored current pages. Run both repository
static suites. Source hashes before/after must prove no gameplay edits.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.1.0 | 2026-12-16 | Synchronize `HERO_SKILLS_CURRENT.md` and `HERO_1..5.md` with `C312` Option 2 AoE/knockback upgrades and Hero 1 S1/S2 9-frame `3x3` VFX sheets. |
| 1.0.2 | 2026-11-24 | Align documentation/regressions to existing Lv1 combat criteria, preserving persistent hero gates and gameplay data. |
| 1.0.1 | 2026-10-24 | Synchronize the five confirmed rune HP levels, removing pending notices. |
| 1.0.0 | 2026-10-24 | Consolidate current hero stats/behavior and distinguish historical docs and pending HP curve. |

Validation: PASS both complete repository static suites; checked40 skill sections (20 mirrored), every configured stat row and source fingerprint,54 relative page/source links, referenced PNG existence, revised contract/registry versions and unchanged gameplay source hashes. At documentation1.0.0, C197 awaited the HP curve; resolved by1.0.1. Gate score9/10. Documentation-only task complete; no seed/publication/deployment.


## Changelog

| Version | Change |
| --- | --- |
| 1.2.0 | 2026-12-22. S1 bolts travel straight after launch, including split arrows. H3 recall keeps dodge and haste. H4 darts grant 0.8% HP each capped at 20–40%. H4 S4 and H5 S2 pull without a final push. Lotus grants haste for three distinct hits. H5 S3 range and S4 target_radius use 800–950 px. try_cast rejects missing targets before consumption. Existing authenticated skills snapshot, no new RPC or offline fallback. |
| 1.2.1 | H5 S2 final wave adds 25–45% ATK per target in range, replacing haste. No minimum enemy count. |

| 1.3.0 | Add H6–10, tier descriptions and localized level rows. |
