# C303 — Local test accounts, 2026-12-07

Created the three explicitly requested accounts on **local develop / s0000 generation1**. Shared password is the one supplied by the user; no plaintext password is saved here or in operator code. Level99 is at the Season1 cap with EXP0, per the user's confirmation.

|Level|Email|Campaign stages cleared within required level|Normal/Epic/Legend records|
|---:|---|---:|---:|
|80|test.lv80@lkvustudio.com|90|270|
|90|test.lv90@lkvustudio.com|100|300|
|99|test.lv99@lkvustudio.com|100|300|

Each new account has **100,000,000 gold,1,000,000 gems,VIP9**,1000 of each of100stackable item types and one complete, unique instance of each of30talisman types. All five owned heroes have their account level (80/90/99), EXP0 and attributes recomputed by production progression functions. No additional claimed purchase reward or simulated commercial payment was created. Scoped VIP uses the same explicitly labeled `dev_fixture` sandbox credit pattern as the existing test accounts; profile.vip alone does not determine effective VIP.

The eight existing named test accounts were also updated additively with all available campaign-mode clears at or below their current level, with S grades for sweep testing. Their original EXP,resources,VIP,breakthrough history and inventory were preserved. Existing clears above that range were not erased. `next_level_exp` was refreshed from live99-cap rules; this corrects the old lv70 cap's stale0threshold.

|Existing account level|Eligible stages|Eligible mode clears|
|---:|---:|---:|
|1|1|3|
|10|11|33|
|20|24|72|
|30|34|102|
|40|44|132|
|50|54|162|
|60|65|195|
|70|80|240|

Eligibility uses `max(arc.level_min, stage.stage_rules.required_user_level ?? stage.level)`, excludes arc0, and derives allowed advanced modes from the actual production arc prerequisites. Thus enemy level and displayed chapter labels are not substituted for required user level. Partial arcs can retain their normal/epic/legend completion records while advanced mode entry still follows the normal global arc-clear rules.

## Local prerequisite rollout

Before this operation, live local progression capped user/hero levels at70. Existing C302 authoring was used to merge only99-cap `persistent_leveling`,nine-gate tribulation config and realm milestone mail config through90 into the current live state. Current enemy catalog and unrelated progression fields remained unchanged. Remote release moved from35 to36. Reviewed config and grant transactions were rehearsed with ROLLBACK, then applied using locks and CAS. Only the two loopback local Nakama nodes were rebuilt/restarted; production was not touched.

## Verification

- SQL readback passed for all11accounts;20targeted gameplay Storage writes.
- C303 acceptance test passed: exact allowlist, preserved old resources/EXP,100stackables,90distinct complete talisman instances across the three new accounts, cap99 and zeroEXP at cap.
- Real email login → enter_server → load_player_profile passed for all3newaccounts. Returned VIP9,correct level,EXP0,100million gold and1million gems. Returned clear counts270/300/300.
- Runtime build/postbuild packaging and feature-unlock regression passed.
- Existing persistent-leveling fixture test currently fails `Converted legacy EXP table must match canonical progression.json`: source99cap and old legacy conversion fixture differ. This was recorded rather than changing unrelated legacy rules or claiming the whole server suite passed.

Operator: `tools/local_test_accounts.cjs`; test: `tests/test_local_test_accounts.cjs`. Sensitive local backup/review SQL and detailed readbacks stay in workspace `tmp/test-accounts-extension/`; no passwords/tokens belong in reports.

## Remaining first-login requirement

All three new accounts return `PHONE_VERIFICATION_REQUIRED` from the real `compliance_access` RPC and therefore **cannot enter combat until phone verification is completed**. No phone/KYC/consent profile was copied or fabricated. Email activation is labeled as local operator fixture creation, not a claimed real email challenge. The public registration/auth hooks and combat compliance gates remain enforced.

Account creation,requested resources and campaign-clear grants are complete; this report does not claim combat admission. Complete the normal phone-verification flow on each new account before testing battles.
