# C382 Creep AI

Version 1.0.0 · ACTIVE · 2027-01-01

| Changelog | Change |
| --- | --- |
| 1.0.0 | Arc 7–10 attack priority and approaches, using the equipped skill atlas. |

## Online contract

Existing get_game_config (HTTP) and content release V4 supply enemy_framework.skill_atlas. No extra RPC. An optional ai dictionary belongs on Arc 8 S1 skills or each native Arc 7 / Thiên Ma creep level's payload.params.

```json
{"version":1,"action":"jump","distance":260,"duration":0.55,"min_range":125,"opening":true}
```

Distances use world pixels and durations use seconds. Charge, jump, dash, teleport and step move the actor. Attack and pierce have no movement. Opening permits immediate eligibility without counting basics or using the legacy initial delay. A linked effect still requires its parent. Existing cooldown, warning, skill GCD, damage and passive rules apply. Old releases without ai stay readable. Never substitute offline data for missing online snapshots. No stat, profession, spawn role, boss or transport changes.

## Verification

Build Nakama with npm run build. Run node tools/apply_c382_local.cjs for read-only projection, role and validation checks. The explicit --apply option writes a backup, checks revisions, scopes changes to creep skills and lion templates, publishes the enemy catalog and verifies the active V4 release. Repeating the command repairs an interrupted V4 publication without republishing unchanged catalog data.

Local verification on 2027-01-01 passed for release `rel_140_153_ed501123` with all 120 Arc 7–10 stage and difficulty combinations present. The two local Nakama servers returned the new release and all 119 AI profiles. Compared to catalog 152, only 79 skills, two lion templates and the catalog version changed. A repeat plan found zero pending updates.
