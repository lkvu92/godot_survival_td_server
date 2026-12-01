# C121 mandatory app update acceptance

Date: 2026-11-25. Contract: C121 server 1.4.0 / client 1.5.0. Gate score: 9/10.

## Result

Publishing a minimum app version above the client's version denies gameplay RPCs
before server/feature admission and business writes. The common account guard
covers legacy handlers as well as individually version-gated handlers. Bootstrap
and RPC rejections include platform-specific store URLs and code 426.
Administrative operations, account recovery/discovery and trusted provider
callbacks retain their existing authorization and remain available.

The client latches the rejection, revokes config/catalog readiness, rejects new
gameplay calls, suppresses late successes, invalidates catalog generations and
routes to the loading blocker through a deferred scene change. Catalog/profile
errors cannot overwrite the update action. Routing clears pause/time scaling.
Missing URLs are shown explicitly; opening a store keeps gameplay blocked.
Normal in-flight RPCs no longer starve the 15-second bootstrap heartbeat.

## Evidence

- Backend build and verify_runtime.cjs: PASS.
- server/tests/run_static_tests.ps1: PASS, including 144 Python CLI regressions.
- server/tests/test_force_update.cjs: PASS (legacy RPC denial before admission,
  malformed SemVer, platform URLs/fallback, policy change between bootstrap and
  catalog, no handler writes, exemptions).
- server/tests/test_force_update_native.cjs: PASS on isolated PostgreSQL 16 and
  Nakama 3.24.2. Authenticated requests exercise an actual new release, old app
  denial on seven registered RPCs, unchanged player Storage, Android/iOS URLs,
  minimum/latest boundary and admin/session access. Generated containers and
  network are removed in finally; no existing environment is changed.
- client/tests/run_force_update.ps1: PASS on Godot 4.6.3. Includes mocked SDK
  in-flight success, bulk rejection, platform metadata, readiness/generation
  revocation, heartbeat under concurrent RPCs, old response suppression, explicit
  URL removal, persistent blocker, session reset and deferred paused-scene routing.
- client/tests/run_static_tests.ps1: PASS.
- C274 bounded gateway fallback runtime: PASS.
- C252 catalog admission runtime with external catalog fixture: PASS.

## Limits

The broader pre-existing test_multiserver_runtime.cjs progressed through scoped
trial tower tests but failed in its Google merge SQL fixture because
log_economy.match_session was not installed. It is not reported as passing.
The independent force-update native suite above passes without that fixture.

No production deployment, config publication or Android/iOS device acceptance
was performed. Existing clients need the new client build for the improved UI
and local latch; deploying the backend enforces server-side denial. Heartbeat is
polling, deferred during background/ads/billing; there is no realtime push and
no attempt to undo already committed transactions. A new login revalidates policy.
