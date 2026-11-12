# C119 Config and seed integrity

Version: 2.0.2
Status: ACTIVE
Updated: 2026-11-12

## Schema and interfaces

Add nullable columns for hero basic_attack_range; arc boss_skill_ids and
enemy_visual_scale_multiplier; stage boss_skill_ids, boss_skill_entry_indexes,
fragment_drop, spawn_sequence and stage_rules; card min_hero_level,
selection_weight, support_family and TEXT tier; talisman item_id, skill_id,
category, quality, stat_growth and durability/repair fields. Nullable additions
preserve existing records; later changes use admin/API or explicit migrations. Skills preserve
extension fields in metadata JSONB, flattened by processSkill; canonical fields
take precedence. Existing aliases (order/name/createria_unlock) remain supported.

## RPC

Public `seed_game_data` accepts one complete initial `{table:"bundle",requests:[...]}`. The bundle includes all five spirit roots and initial remote settings/default release. `{table:"status"}` returns `{success:true,table:"status",one_time:true,seed_state:"pending"|"initialized"|"adopted_existing"}`; it may adopt existing DBs without changing content. CLI requires this handshake before reading source files or submitting a bundle. Single-table and partial initialization are rejected on an empty DB. The internal compiler is not an RPC and cannot bypass the bootstrap guard through request fields.

One operational row in `game_seed_initialization` (key `initial_data`, state `initialized` or `adopted_existing`, actor, completed_at) records initialization, not a gameplay version. The PostgreSQL apply function uses the shared advisory lock (143,2), locks all existing authoritative catalog/config tables in deterministic order, rechecks the marker and table contents, executes compiled statements and inserts the marker in the SAME transaction. Failed validation/SQL/readback leaves no data or marker. Concurrent callers yield exactly one initialization; others skip.

Any existing catalog/config content without a marker is adopted without modifying content. A marker always blocks reseeding, even if rows or every catalog row were later deleted. No force/reset/replace flag bypass. Existing data missing entries must be repaired through admin/API or an explicit migration, never seed. Startup creates schema and adopts existing DBs; it does not insert or restore gameplay defaults. Bootstrap defaults and initial remote release are part of the full initial seed transaction.

Response when initialized: `{success:true,table:"bundle",atomic:true,skipped:false,seed_state:"initialized",results:[{success:true,table,inserted}]}`. Repeated/existing database calls: `{success:true,table,atomic:true,skipped:true,seed_state:"initialized"|"adopted_existing",inserted:0,results:[]}`. Authentication is checked before SQL: HTTP-key calls without user session or CONFIG_ADMIN_USER_ID only. Errors remain `{error,code}`. No public compiler or SQL execution RPC.

CLI loads all initial sources before one full bundle, accepts the explicit skip response as success without fake readback, and never retries uncertain commits automatically. Deprecated --replace-all, --content-only and --settings-only are rejected: use admin/API or explicit migration. --settings is initial data only. Publication remains explicit and separate; if requested after a skip, it publishes current DB draft, never file contents. No seed automatically publishes or enables ads/payments.

## Explicit local catalog repair (2.0.1)

`tools/initialize_empty_local_catalog.py` is an operator-only migration for the diagnosed local cluster: schema and account/compliance records exist, every authoritative catalog/config table is empty, and seed marker is adopted_existing. Default is read-only planning; --apply is explicit. It does not change the public seed guard, remove storage, remove/change the marker, recreate users, grant verification or activate monetization.

Require APP_ENVIRONMENT=develop, loopback DB access, explicit expected account UUID and matching existing username. Reject any existing catalog/config, server registry/characters, financial data, managed enemy release or non-profile/audit storage. Compile the complete initial source bundle and defaults using existing internal seed compilers, validate full input, lock and recheck emptiness under the shared (143,2) advisory lock, execute all writes/readbacks and record an independent migration audit in one transaction. Preserve complete account/profile/identity rows by hash comparison; failures roll back. Publication is a subsequent explicit operator RPC using DB drafts. No arbitrary SQL/public compiler endpoint or general reset/reseed override is introduced. Existing initialized databases and partial catalogs are rejected.

## Bootstrap coverage (2.0.2)

Initial remote input now includes privacy_consent.json alongside feature_unlocks, realm_milestones and campaign_wave_pressure; compiled bootstrap defaults still provide the other system settings. No optional processing is enabled by consent defaults. Existing DBs still skip seed before source reads. `tools/audit_bootstrap_local.py` is read-only by default; --apply-missing-settings is a develop/loopback-only additive repair of these specific missing draft keys, never an overwrite, catalog reseed, gift import or publication. Release validation runs in the repair transaction and an independent operator audit records the source hash. Existing drafts/admin edits are preserved.

Giftcodes, game-server registry and target-derived enemy/stage migrations remain explicit provisioning steps; generic seed must never import private gift secrets or enable campaigns implicitly.

## Offline and presentation

No Godot/UI/assets change. Client gameplay has no local JSON fallback; fixed presentation manifests and pending verification journals remain local. Online
seeding failure exits nonzero, stops subsequent steps and never reports complete.
Scripts support endpoint configuration and timeouts; no live seed/deploy in tests.

## Acceptance (v2.0.0)

Validate public RPC permissions, full empty-DB initialization including roots,
late failure rollback of defaults/catalog/marker, existing DB adoption, unchanged
admin edits/timestamps, deleted-row and empty-catalog preservation, and two real
concurrent initializers. Test CLI handshake, old-runtime refusal, no file reads on
skip, strict readback/skip envelopes, and publication isolation. Internal compiler
tests cover field mappings and fixture migrations; they are not a public update API.

Backend build/packaging, server/client static suites, CLI unit tests, disposable
PostgreSQL and native Nakama acceptance are recorded in
[C119 acceptance](../reports/C119_SEED_ONCE_ACCEPTANCE.md). Presentation gate is
not applicable; no UI or client gameplay behavior was changed. No production
database was seeded, migrated or deployed. Gate score: 9/10.

| Version | Date | Change |
|---|---|---|
| 2.0.2 | 2026-11-12 | Include missing privacy-consent initial setting; add read-only bootstrap coverage audit and additive local missing-setting repair, preserving existing drafts and explicit publication. |
| 2.0.1 | 2026-11-12 | Explicit guarded local migration for empty catalogs with existing account/profile storage; preserve adopted marker and all account records; public seed guard unchanged. |
| 2.0.0 | 2026-11-07 | One-time atomic bootstrap, preserve/adopt existing DB, never restore removed rows; schema-only startup. |
| 1.1.1 | 2026-11-05 | HTTP write timeout 120s and seed client timeout 180s for atomic full-catalog requests; uncertain commit diagnostics, no automatic retry. |
| 1.1.0 | 2026-10-23 | Persistent VPS publisher credential, required sweep validation, active release checks and actionable CLI errors. |
| 1.0.0 | 2026-10-16 | Preserve config fields, atomic validated seeding, explicit remote settings and reliable CLI. |

## VPS publication (1.1.0)

### Atomic seed response budget (1.1.1)

The public Nakama socket config sets `write_timeout_ms: 120000`; the seed CLI defaults to 180 seconds, overridable by NAKAMA_SEED_TIMEOUT. A full atomic seed may commit after the previous default 10s HTTP response deadline, leaving the caller with RemoteDisconnected. Transport failure does not prove rollback: diagnose DB/readback before retry; CLI never automatically retries or publishes after a failed seed response. Restart Nakama to load socket changes. No RPC, SQL transaction or publication authorization changes.

configure_runtime.py creates a persistent 256-bit publish credential in
nakama/<output>.publish-token (0600), injects CONFIG_PUBLISH_TOKEN into the
private runtime config and supplies it to the CLI through the environment.
Never commit, print or send it in command arguments. Rotation requires replacing
the token and recreating Nakama. HTTP-key plus this separate credential authorize
operator_config_release; user sessions are rejected on this endpoint. It bypasses
game session/version gates, while the existing UUID admin endpoint remains.
Request: {publish_token, check_active?:boolean, store_url?:string}.
Response: {status:ok,config_version} or {status:error,code,message}.
check_active is read-only. Publication requires valid tower_sweep and stage_sweep
using the runtime validators, plus existing typed checks; invalid drafts never
create releases. CLI errors show only sanitized server codes/messages. No offline
fallback, automatic draft publication or automatic monetization activation.
After startup and seeding, deploy checks the active snapshot and exits nonzero
if it is incompatible. This detects failure after startup; it is not a zero
downtime rollout or automatic rollback. Operators publish a reviewed valid draft.

Validation for 1.1.0: backend build and runtime packaging PASS; full server static
suite PASS, including 44 Python tests and operator authorization/publication
regressions. Gate score 9/10. PostgreSQL integration and live VPS rollout were
not executed for this revision. Presentation gate is not applicable.
