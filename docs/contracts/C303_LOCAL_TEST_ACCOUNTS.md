# C303 — Local test-account extension and campaign clears

Version: 1.0.0 | Status: ACTIVE | Updated: 2026-12-07

## Scope and interfaces

Explicit user-requested local develop operation only. Add `test.lv80@lkvustudio.com`, `test.lv90@lkvustudio.com`, `test.lv99@lkvustudio.com` on existing `s0000` generation1. Public registration correctly requires an email confirmation link. Operator creates only these named local fixture users, reusing the existing shared-password bcrypt hash after proving the supplied password can log in to lv1; records email activation source `operator_local_test_fixture_c303` rather than claiming a real email challenge occurred. Then use normal Nakama email login and create_character RPC. Passwords come from an environment variable and are never logged or persisted in repository reports. Never copy phone/KYC/consent verification. No public auth-hook bypass, grant RPC or production mutation.

New characters receive 100000000 gold,1000000 gems,VIP9,1000 of each currently configured stackable item,one complete instance of each of30active talisman types. Start from the existing lv1 test gameplay template, never copy compliance/identity verification, mail, purchases or receipts from another account. Regenerate instance IDs and recompute owned hero levels/attributes from authoritative live config. Level80/90 EXP0; user confirmed level99 at cap with EXP0. No level100.

VIP readback must use authoritative scoped credits, not just profile.vip. As with the existing eight accounts, provision one explicitly labeled `dev_fixture` / `mock:` sandbox VIP credit per new account (128000 EXP), scoped to s0000:g1. No real purchase/order, provider validation, charge or commercial revenue is created. This is an idempotent local fixture, not a copy of another user's receipt. Public monetization code and production data remain unchanged.

Prerequisite local rollout: live DB still caps70. Merge only C302 persistent_leveling (99), tribulation_config and realm_milestones from existing authored inputs into current live config, preserving unrelated progression/catalog and config values. Validate the coordinated compiled local runtime; CAS/rehearse/readback and increment config_version through the existing publication schema. Rebuild/restart only local Nakama nodes. This is necessary for the requested lv80/90/99 fixtures; production rollout remains excluded.

For all eleven named accounts, merge Normal/Epic/Legend completed records and S grades for campaign stages whose actual required user level is at or below the account's current level (stage_rules.required_user_level takes precedence over enemy level). Exclude administrative/training arc0. Preserve existing resources/items/clears and unrelated profile fields for the eight existing accounts. Reconcile unlocks via production progression functions; never globally disable level/feature gates. Clear records grant no simulated reward or EXP.

## Safety and validation

Operator script restricts DB to named loopback develop container/port, accounts to the exact email allowlist and storage to their s0000:g1 gameplay keys. Prepare dry-run and sensitive backup locally; transaction locks/CAS prevent overwriting concurrent profile changes. Refuse active combat/sweep/tribulation. Readback verifies resources,VIP,stack quantities,30unique talismans,level99 EXP ratio and all expected clears/Sgrades; authenticated login/profile checks confirm the new state. Missing config/network fails closed; no client fallback. Existing compliance onboarding remains unchanged.

## Changelog

|Version|Date|Change|
|---|---|---|
|1.0.0|2026-12-07|Local grants and authenticated readback complete; preserve phone verification gate and document pending onboarding.|
|0.1.0|2026-12-07|Authorize narrow local fixture creation and additive campaign clear repair for eleven test accounts.|

Acceptance: `docs/reports/C303_LOCAL_TEST_ACCOUNTS.md`. Three new accounts authenticate and return requested state; all11accounts have additive eligible clears. Local remote config36 supports cap99. Phone verification is still required for combat on new accounts; no claim of completed combat onboarding or whole-server regression pass.
