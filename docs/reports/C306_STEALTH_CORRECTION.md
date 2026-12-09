# C306 v0.2.1 ? Arc8 stealth targeting correction

2026-12-08. Scoped correction: PASS.

Stealth is concealment from active selection/tracking. CombatRuntime.hostile now represents physical hostile/living actors; CombatRuntime.targetable adds both c306_veiled and legacy ma_uyen_stealthed exclusion. Nearest-one/multiple targets, manual focus/picking, AI intent, basic attacks, delayed acquisition, split-arrow selection and homing all use targetability. Radius, broad-radius and swept collision queries include concealed actors. Fixed-point damage, fan/line projectiles and DoT retain normal damage resolution.

LateArcResilience veil no longer absorbs direct damage or floors the activating hit at its threshold. A lethal hit can kill a veiling actor. Other blink/last-stand defensive behavior is preserved. Existing HP growth, skill durations and published catalog release58 remain unchanged; this fix is in client execution/selection code and requires restarting the running client.

Mid-tier talismans filter acquisition separately from physical footprints. Binding-net area capture stays geometric. Wraiths stop tracking concealed actors; new star shots cannot select them. Multi-strike lightning retains its last known point while the primary is concealed, checks footprint for its primary impact and still hits incidental hidden actors within its area.

## Evidence

- C306: 382 real runtime checks PASS, including 90 stage/mode compilations. Both the actual C306 veil activation and actual legacy ma_uyen_stealth activation are exercised. Tests cover nearest single/multi, manual focus and tap, player/basic/split acquisition, homing including unversioned targets, small/large AOE, off-path misses, line/fan incidental hits, full triggering damage, lethal triggering hits, expiry, resume and pool cleanup.
- C265 focus targeting PASS.
- Projectile phase probe PASS: hit order, status order, fixed element and damage preserved.
- C137 layered talismans PASS using server/data fixtures.
- C230 mid-tier talismans PASS using server/data fixtures, including six new assertions for concealed targets/locked lightning footprints across both stealth flags.
- Hero4 piercing PASS using server/data/skills.json: all swept targets, attenuation, return and pool behavior.
- Client static suite PASS; whitespace checks PASS for changed files.

Exploratory talisman tests first used the live campaign measurement fixture, which contains different DB-authored values; these were rerun with the suites' intended server/data fixtures and pass. The initial Hero4 test was passed a directory instead of its required skills.json file; the corrected run passes. An audio cleanup warning from the new lethal-death test was resolved by disabling battle audio only in the test harness, as the existing talisman tests do.

Two unrelated exploratory tests still fail: TestCampaignFocusInput's empty-world movement tap and TestHero3FallingSeal's no-guaranteed-stun expectation. Both failures were reproduced with the prior physical/stealth query semantics and involve no concealed targets. Logs are under workspace tmp/c306-focus-input-baseline.log and tmp/c306-hero3-baseline.log. No unrelated input/stun changes were made. The prior server static Arc2 generator drift also remains outside this correction.

This supersedes the old veil immunity/lethal-save statements and old veil expectations in C306 v0.2.0. Earlier six-run balance smoke measured the old behavior and is historical evidence, not a recalibration of the corrected veil.
