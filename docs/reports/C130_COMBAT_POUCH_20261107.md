# C130 v2 combat item pouch ? local acceptance 2026-11-07

Implemented for campaign and tribulation. Server issues/reserves only configured
combat consumables under canonical item_id keys. Inventory stack positions are
never part of the protocol. Entries retain immutable quantity/effect/cooldown.
The general inventory debit and pouch creation share a CAS batch; no stock is
available to another inventory action while carried in the pouch.

Client taps apply the issued effect immediately, decrement pouch quantity and
persist an atomic-replace transaction journal before effect application. No tap
RPC, global pause or slot rebuild. Simulation-time cooldowns stop on pause and
support the existing x1/x2/x3 battle clock. A dirty journal is checkpointed every
30 simulation seconds; a checkpoint transport error retains it without marking
the entire HTTP transport offline. Authentication failures retain the normal
session invalidation behavior. A final close waits for an in-flight checkpoint,
validates/refunds once, then progression/exit may run. Ads remain verified online;
ad revive flushes item usage before checking the shared revive limit.

Server rejects missing/extra IDs, negative/fractional/string balances, excessive
usage, non-contiguous or changed acknowledged events, cooldown/time violations,
and excess inventory/ad revives. Invalid open reports invalidate the pouch and
cannot subsequently qualify for rewards. Final report replays cannot refund twice.
New start requests require combat_items_protocol=1 before entry fees; existing
legacy issued runs retain their original settlement policy. No new-client legacy
per-tap use is permitted against a reserved pouch.

Crash/relogin journals reconcile the interrupted run without restoring gameplay
or granting its result. Only server-calculated unused quantities are returned.
If the journal is missing/corrupt or the pouch is invalid, forfeit consumes the
reserved stock and cannot qualify for rewards. Character/server/generation scope
is enforced in storage, local journal paths and account-link migration/guards.

The consumable runtime fixture previously crashed at ScrollBarUI._sync_navigation.
Navigation now waits for a subsequent process frame before a layout retry rather
than repeatedly filling the same deferred queue. The fixture now completes.
This is not proof that the separate Android VkThread crash is fully resolved.

Validation:
- npm run build in server/nakama: PASS, runtime packaging verified.
- server/tests/run_static_tests.ps1: PASS, including new pouch regressions and
  existing server/seed CLI suites (68 Python checks).
- test_combat_item_pouch.cjs: PASS; multi-stack filtered reservation, exact
  balance/type/key validation, journal prefix, 5s boundary, CAS rollback,
  campaign/tribulation, shared revive limit, abandoned-run recovery, forfeit,
  idempotent final refund and reward gate rejection.
- test_character_repository.cjs: PASS including pouch server/generation isolation.
- test_stage_start_plan.cjs: PASS including unsupported pouch protocol before debit.
- Godot 4.6.3 TestConsumableUse: PASS; real immediate heal, zero tap RPC/pause,
  durable journal, stable slot, delayed checkpoint concurrent with next use,
  timeout retaining journal without offline/routing, combat effects and revive UI.
  The timeout warning is an intentional fake transport result, not a live request.
- Godot TestCombatItemInput and test_transport_recovery: PASS.
- client/tests/run_static_tests.ps1 and git diff --check for both repos: PASS.

Local gate score: 8/10. Contract/index/registry and implementation/runtime gates
pass; existing skin/assets are reused. No Android export/install, live purchase/ad,
production network-chaos or live backend deployment is claimed. Roll out the
backend runtime and compatible client together. Existing unrelated workspace
changes (including C271 work and export settings) are preserved.

Security boundary: HP/combat remain client simulated as before. This protocol
validates inventory accounting and acknowledged journal consistency; it does not
prove every actual simulated hit, heal or omitted pre-checkpoint event occurred.
Full combat anti-cheat would require authoritative simulation/attestation beyond
this inventory protocol.
