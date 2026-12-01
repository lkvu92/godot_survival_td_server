# C153 local combat leveling repair

Date: 2026-11-17. Scope: local develop database shared by sv1/sv2; authenticated client verification against sv1 at 127.0.0.1:7350.

## Cause and change

The active database progression lacked combat_leveling while the updated client required it. Canonical server/data/progression.json already contained the version-1, cap-50 rule. The running server reads database content rather than that source file.

Applied tools/install_combat_leveling_local.cjs --apply after its read-only READY check. The migration saved before/after snapshots under workspace tmp/c153-combat-leveling-local/1794909439843, locked config/release tables, compared complete captured progression/release state and added only the missing rule. The new release clones the previous snapshot and app/store settings; config version changes 4 -> 5 to invalidate client caches. No player, stage, reward or other progression fields were changed. No service restart or runtime deployment was needed.

## Validation

| Check | Before | After |
|---|---|---|
| Database combat_leveling | Missing | Matches canonical rule exactly |
| Config version | 4 | 5 |
| Other progression fields | Captured | Deep-equal to captured values |
| Release snapshot/app/store settings | Captured | Deep-equal to captured values |
| Normal authenticated Godot admission | Failed at catalog: Missing combat_leveling server rules | PASS through bootstrap, full catalog and nonempty profile |
| Repeat migration | Not applied | ALREADY_APPLIED, mutation=false, version remains 5 |
| C153 exact-wave regression | — | PASS: 70 stages, 1385 waves, 210 modes |
| Server static suite | — | PASS, exit 0; includes 128 Python tests and campaign regressions |
| Migration syntax / changed-file whitespace | — | PASS |

Godot 4.6.3 headless diagnostic exited 0 with no script errors or warnings. It used normal saved-session authentication and did not start a stage. Client evidence: client/docs/reports/C278_ADMISSION_STEPS_20261117.json; workspace log: tmp/c153_admission_after.log. This verifies configuration admission only; no FPS, CPU or RAM performance gain is claimed.
