# C277 — Implementation evidence

Updated: 2026-11-24 | Status: IN_PROGRESS, all full gates remain open.

## 2026-11-24 — Confirmed gates and local cleanup/reject trial

User explicitly confirmed existing Lv1 card gates and a local object store.
Stale cross-repository assertions now follow existing authored gates, weighted
eligible card categories and shared rewarded-action UI; numeric talisman scale
comparison no longer depends on JSON formatting 1 versus 1.0. Skills JSON hash
is unchanged since the gate question. Default server full static and client/server
cross static PASS; optional SQL gates are separate from the default static run.

Added explicit Campaign enforcement for the two existing counter contradictions.
Missing counters fail without rewards; rejected reports produce one terminal
SQL receipt with unchanged assets, empty progress and a private observation.
Open pouch/foreign activity and incomplete flags cannot fall back to legacy.
The runtime renderer and node Compose now forward seven C277 flags, default
false, and validate dependent adapters. Focused enforcement and renderer tests PASS.

Native proof starts a fresh coherent Campaign (not a copied session identity),
rejects the inconsistent report over 12 concurrent retries with one operation and
zero ledger reward, preserves assets and rejects an edited report. Receipt replay
works after disabling enforcement. Early new-fixture attempts were corrected for
packed roadmap admission, snapshot identity and test-account context; assertions
were retained. The final native suite PASS has matching runtime hashes.

Local Redis/SQLite/Parquet/Moto cleanup executes --cleanup-apply on verified ACKed
fixture spool, preserving receipts/archive and blocking corrupt copies. These
are finite local activation trials, not a persistent service or sv1/sv2 activation.
The two shared dev scopes remain unimported, runtime DB role remains superuser,
and remaining writer/owner/cutover work is incomplete. No shared dev flags or
ledger partitions were changed. [Exact scope/evidence](C277_LOCAL_ACTIVATION_20261124.json).

## 2026-11-24 — Priorities 3–6 and additive dev preparation

Installed the 17 C277 additive migrations on named local dev in one transaction,
with both Nakama nodes' C277 flags still unset. A full backup was restored into
a disposable PostgreSQL before application. The intentional late failure was
reached (nontransactional sequence witness), rolled back, then the migrations
ran twice against the restored data. Public table row digests remained equal
during the real dev install. Both dev healthchecks return HTTP 200.

Initial rehearsal attempts failed before touching dev: first the SQL fingerprint
capture quoting, then temporary PostgreSQL initialization readiness. The tool
now uses dollar-quoted dynamic SQL and waits for the final TCP listener.
Four admission tests cover active flags, unavailable nodes, remote Docker and
changed migration transaction boundaries. All 138 Python tests PASS. Private
full backups are ignored by git. The final safety-only Docker endpoint guard
was tested in plan mode after the successful apply; execution/current tool
hashes are recorded separately.

Fresh writer audit: 262 files, 257 candidates, 223/223 source/bundle RPC parity.
Native multi-server/link tests PASS; links with C277 state stay blocked rather
than transferring ownership unsafely. Sweep and non-Campaign mode Storage
writers, payment/admin boundaries and atomic link owner/receipt transfer remain
open. Dev census finds 2 profile scopes, 0 imported/ready, and no C277
operations, ledger or sessions. Runtime database role remains superuser.

163 Nakama and 72 Godot SDK HTTP checks PASS, with all 23 recorded module hashes
matching. This is fixture transport/transaction proof, not actual dev gameplay.
74 Redis/spool/archive and 110 worker/export/restore/PITR groups PASS in isolated
fixtures. Real provider/IAM, host scheduling/reboot, owner alert delivery, actual
gameplay, cutover, cleanup and reject are not accepted. No asset import or flags
were enabled. [Evidence and exact status per step](C277_PRIORITY_3_6_20261124.json).

## 2026-11-24 — Priorities 1–2

Campaign integrity now checks canonical Epic +5/Legend +10 instead of stale
+1/+2, retaining count/timing/EXP and all loadout assertions. A subsequent
Arc7 failure exposed the generator overwriting authored names/descriptions.
The generator now preserves presentation fields on matching IDs and skill
levels. Catalog equality remains strict; a regression proves edited text is
retained, detached and does not change generated gameplay fields. Arc7 --check
reports zero changed files. No gameplay seed or live data was changed.

Build, targeted Campaign/Arc7, 134 Python tests, 31 remaining server Node
suites and client standalone static PASS. Full server static still stops at
Hero4 combat unlock (1 versus 15). Hero3 cross-repository failure has the same
cause: existing local Hero3/4/5 skill edits set combat gates to level1 while
contracts/tests retain 5/10/15. The user has been asked which intent to preserve;
neither data nor gate expectations were overwritten pending that answer.

Dev policy now specifies retention minima, indefinite replay/hold protection,
RAM/disk/request budgets and numeric false-positive criteria. Owner remains
the user; S3 provider and actual host/workload acceptance are not assumed.
No cleanup, enforcement, cutover or migration on shared dev was performed.
[Evidence and pending decisions](C277_PRIORITY_1_2_20261124.json).

## 2026-11-23 — Revalidation and local dev acceptance

User selected local dev and accepted operational ownership. The
[dev acceptance record](../C277_DEV_ACCEPTANCE.md) defines rehearsal thresholds,
retention without cleanup and outstanding full G0.07/G0.08 decisions.

Fresh build, 26 standalone C277 Node suites, 1,275 JSONB comparisons, 30 Python
unit tests, 110 worker/query/health/restore groups, 163 native Nakama checks,
72 Godot HTTP checks, multi-server/link guard integration and client standalone
static PASS. Event progress fixture now stubs eventConfig directly; the prior
relational lookup swallowed a SQL assertion and inflated the call count.
Compaction heartbeat verification polls up to 20 seconds for an actual renewal
instead of assuming connection setup plus its 10-second interval fits 11 seconds.
The renewal assertion remains. All 23 recorded native module hashes and four
worker/query/compaction/health hashes match current files.

Full server static FAILS in test_campaign_levelled.cjs (expected 11, actual 15).
Cross-repository static FAILS on Hero 3 skill level gates. No gameplay data or
expectations were changed to force these gates green. Native HTTP injects fixture
readiness/session; actual bootstrap/login/combat acceptance has not run.

Read-only dev preflight finds zero C277 tables and all five C277 runtime flags
unset. A schema-only dev clone accepts 17 migrations twice, with no fixture
Storage/operation/receipt/session rows. No live dev migration, cutover, flag,
cleanup or enforcement was changed. Account linking with C277 state remains
blocked, not an atomic owner-transfer implementation. Full writer coverage,
real gameplay, provider/IAM, host schedules/alerts and rollout observation remain
open. [Report and source hashes](C277_REVALIDATION_20261123.json).

## Authoritative artifacts

### 2026-11-18 — v1.78 coherent frozen roadmap

Settlement policy v2 adds bounded arc/stage/level rows from the same SQL snapshot.
A private view runs unchanged completion/arc-mode/level-unlock algorithms, rejects
unknown roadmap SQL case-insensitively and preserves other query scope. Start
rechecks arc/mode eligibility. Legacy policy v1 reads do not invent a roadmap;
client v1.12 admits both. Node final settlement now restores real cultivation,
level reconciliation and completion; item grants remain isolated. Native proves
real roadmap reconciliation after live arc threshold drift.
Roadmap 5, settlement 13, SQL 162, native 103, Godot reader 129, HTTP 44 + scripted
25 and build/static both sides PASS with source/report hashes verified.
[Current scoped proof](C277_ROADMAP_ACCEPTANCE.json).
[Seed sizing probe](C277_ROADMAP_SIZE_PROBE.json): 8 arcs/73 stages/215 levels encode
as 24,808-byte JSONB value; at an assumed 100,000 sessions/day, copies model 2.31
GiB/day before compression and other data/index/WAL/backup. This is not measured
production disk or TOAST usage. Shared immutable catalog/ref dedup is required
before public rollout; functional PASS does not certify capacity.
Item definition binding/full native settlement, routing, atomic source progress,
SQL error redaction and remaining operational gates stay open. No live cutover.


### 2026-11-18 — v1.77 frozen cultivation law reconciliation

Cultivation and level reconciliation use existing law_inputs unlock/max limits
through a private Nakama view; ordinary RPCs retain full current config. No new
snapshot block/table is stored. The internal frozen path rejects unreconciled
cultivation/talent and regressed law state before legacy talent reroll/defaulting.
New Node tests restore actual cultivation/preview/level reconciliation functions:
free law level uses the frozen threshold, milestone EXP stops correctly and
preview rolls exactly once. Arc rows remain empty and completion/item grants
remain isolated, so this is not complete roadmap acceptance. Native checks the
JSONB law helper against live unlock drift and revision semantics.
Growth/cultivation 12, SQL 161, native 102, Godot reader 125, HTTP 44 + scripted
faults 25 and build/server full-static PASS; source/report hashes verified.
[Current evidence](C277_CULTIVATION_ACCEPTANCE.json).
Full native business settlement, roadmap binding, public session routing, source
progress atomicity, SQL error-argument redaction and operational gates stay open.
No production deployment or complete gate claim is made.


### 2026-11-18 — v1.76 settlement DB-clock fence

V3 accepted/flagged settlement now binds stored/current boost state and reported
multipliers against DB time before core mutation and after all core asset locks
and writes. It preserves profile lock ordering with an unlocked versioned read
followed by existing CAS. Final session expiry is checked before terminal write;
committed receipt replay remains first. Rejected no-reward settlement needs no
multiplier report. Expiry failures roll back every financial/run/receipt write.
The initial legacy lock-wait test observed RUN_MISMATCH from the existing run
guard, rather than the new final fence. The suite now tests that guard separately
and adds a receipt trigger that verifies profile/ledger writes, sleeps across
expiry, and proves the final fence rolls those applied writes back.
SQL 161, native 101, Godot reader 125, HTTP 44 + scripted faults 25 and build/server
full-static PASS; recorded source/report hashes verified.
[Current evidence](C277_SETTLEMENT_CLOCK_ACCEPTANCE.json).
The DB check is a transaction authorization point, not a physical WAL-flush-time
guarantee. Cultivation/unlock, public session routing, source progress atomicity
and internal Nakama SQL error-argument redaction remain open. Complete settlement
business planner is not yet natively exercised. No deployment or full gate claim.


### 2026-11-18 — v1.75 campaign v3 boost/stamina snapshot

New snapshots capture CAS-bound timed boost state plus stamina limits from the
same released SQL row as reward policy. Internal settlement checks unchanged
boost state, evaluates expiry at one server planning timestamp and uses frozen
stamina limits for level refill without silently lowering valid stored energy.
V1/v2 readers do not synthesize the new block. SQL progression and owned client
read models accept v2/v3; client rejects malformed/missing v3 inputs.
Nine growth/boost/stamina, 16 snapshot, 17 equipment, 155 SQL, 101 native, 125
Godot reader and 44 actual HTTP + 25 scripted fault checks PASS; build/static
both sides PASS and recorded source/report hashes match. SDK report versions
now come from registries (included in hashes), replacing stale hardcoded metadata.
[Current evidence](C277_SNAPSHOT_V3_ACCEPTANCE.json).
Final DB-clock boost expiry fencing, cultivation/unlock binding, public SQL
routing and atomic source progress remain open. Complete settlement business
planner remains Node-only with isolated dependencies. SDK setup still injects
readiness/session and successful-reply loss is not TCP reconnect proof. No actor
restoration, deployment or complete gate is claimed.


### 2026-11-18 — v1.74 frozen persistent growth

The internal settlement planner binds stored hero inputs through a private
Nakama scope: persistent caps/EXP use stored arrays, hero attributes use the
existing growth function with fresh stored base definitions on every call.
Other queries retain the original scope. Incompatible caps/EXP/identity, level
regression and unreconciled legacy state fail closed before commit.
Six Node groups execute actual growth settlement preparation with isolated
cultivation/unlock/stamina/item grant dependencies. Native verifies JSONB scope,
stored caps/curves, unchanged growth after SQL hero catalog drift and wrong hero
rejection. Equipment 17, SQL 155, native 98 and build/full-static PASS; all listed
source hashes verified. Static did not overwrite the optional equipment report,
so it was regenerated explicitly before assembling the aggregate.
[Current evidence](C277_FROZEN_GROWTH_ACCEPTANCE.json).
[Mechanism and remaining integration](../C277_FROZEN_SETTLEMENT_INPUTS.md).
Complete business settlement is not yet natively exercised. Boost, cultivation,
unlock/stamina bindings, public session routing and atomic source progress remain
open. SDK HTTP NOT_RUN; no deployment or complete gate is claimed.


### 2026-11-18 — v1.73 frozen equipment durability

Start and settlement share the admitted talisman projection. The read-only wear
planner binds run identity/costs to the frozen equipment, validates the current
instance and computes remaining durability from current inventory, preserving
cast wear. Explicit zero defaults remain zero; defeat doubles custom cost.
Node executes actual settlement preparation with frozen equipment and rejects
current config reads. Native verifies the helper using PostgreSQL JSONB, win,
defeat, zero, changed and duplicate instances. The first native fixture attempt
omitted parseJsonb on the aggregate; the corrected full run passed unchanged
financial assertions. Equipment 17 groups, SQL 155, native 97, server build and
full-static PASS; source/report hashes verified.
[Current combined proof](C277_FROZEN_DURABILITY_ACCEPTANCE.json).
Complete settlement business preparation is not yet exercised natively; Node
still isolates cultivation/unlock catalogs. Growth/boost/unlock bindings, public
session routing and atomic source progress remain open; SDK HTTP NOT_RUN. No
live deployment, retention acceptance or complete gate is claimed.


### 2026-11-17 — v1.72 actual settlement preparation and frozen rewards

awardStageProgression now delegates reward/progression/durability calculation to
prepareStageSettlement, commits its four-object CAS bundle, then emits ordered
observations and updates leaderboard. Tests verify planning has no writes or
postcommit effects, failed CAS emits nothing, and terminal legacy replay has no
effects. Added internal frozen reward input binds route and uses stored grading,
EXP multiplier/cap/time, training flag, loot and ticket rules without current
reward catalog/release reads. The first test fixture omitted drop_rate; it was
corrected to an explicit guaranteed reward without changing sweepRoll semantics.
Existing first-clear/EXP/training and real ad reward regression suites PASS.
Default server static/build, 155 SQL groups and 96 native groups PASS with fresh
source hashes. [Current evidence](C277_SETTLEMENT_PREPARATION_ACCEPTANCE.json).
Node settlement tests still isolate cultivation/unlock/event catalogs; native
only verifies existing kernel/prepared-start paths, not this settlement planner.
Persistent growth, boosts, durability and unlock/cultivation session bindings,
public SQL routing and atomic source progress remain open. SDK HTTP NOT_RUN;
no deployment or full gate completion is claimed.


### 2026-11-17 — v1.71 prepared campaign start through native Nakama

The native full-snapshot start fixture now uses economyCampaignPrepareStart,
which invokes real prepareStageStart admission/run planning before coherent
snapshot capture and CAS commit. It no longer manufactures a minimal campaign
run. Native asserts stamina cost 5, remaining 45, returned encounter and exact
receipt retry. The older transport-only start fixture now declares its frozen
cost explicitly, as required by v1.69; the first native attempt exposed this
missing fixture field and failed, then the corrected complete run passed.
Seven preparation groups, 96 native groups and default server static/build PASS.
The prior 155-group SQL report still matches all 21 recorded source hashes.
[Current combined evidence](C277_CAMPAIGN_PREPARED_START_ACCEPTANCE.json).
Public start/settlement routing, atomic source progress and client actor restore
remain open. Godot SDK HTTP was NOT_RUN for this native pass; older SDK evidence
is historical. No flags/deployment/retention or full gate completion is claimed.


### 2026-11-17 — v1.70 actual start preparation

The actual startStage callback now calls prepareStageStart, then commits its
CAS write bundle before emitting source observations. Preparation returns no
writes for errors or active-run replay. Regression executes both helper and
handler, verifies no durable writes during planning, broken plan and sandbox
authorization gates, failed CAS without progress, and replay without a second
observation. The fixture is self-contained and runs in default static checks.
Build/server full-static and start/lifecycle regressions PASS; see
[C277_START_PREPARATION_ACCEPTANCE.json](C277_START_PREPARATION_ACCEPTANCE.json).
This prepares actual business admission for the SQL route; it does not connect
session start/settlement, and native/SDK verification remains historical v1.68.
All full gates stay open.


### 2026-11-17 — v1.69 profile-backed start cost admission

The start SQL primitive now validates the locked profile CAS before opening a
session, and requires a nonnegative safe-integer frozen stamina cost. Start may
only debit that amount; resources, account level/EXP and roots remain unchanged.
Optional response cost/remaining fields must agree. Receipt replay still runs
first, including historical receipts with no newly admitted snapshot. The
separate C277_START_COST_SQL_TESTS.json records the full disposable SQL suite;
155 groups PASS and all 21 recorded source hashes matched after execution. Prior v1.68 native
and SDK evidence remains historical and has not been rerun for this migration.
Legacy campaign handlers and production rollout remain open.


### 2026-11-17 — C277 server v1.63 / client v1.7 actual SDK HTTP

Fixed a real integration defect: PlayerService's context provider referenced
`ConfigService.config_loaded`, which is not a service property. It now uses
`ConfigService.is_ready() and DataRegistry.is_ready()`. The earlier adapter suite
checked the standalone transport and only method existence on PlayerService;
it did not execute that provider. The expanded unit suite executes the provider
and all four readiness combinations, and the real HTTP leg calls the public
PlayerService method rather than substituting its sender.

[Actual Godot SDK HTTP report](C277_GODOT_HTTP_TESTS.json): 13 checks pass through
PlayerService → NK.send_rpc_result → vendored SDK/HTTP adapter → registered
resume_match_session → SQL reader. The returned identity/revision/state/snapshot
and metadata match the native projection; unknown match rejects without fallback,
retry succeeds, profile and revision remain unchanged, request leases drain and
no token file is created. [Native suite](C277_NAKAMA_BRIDGE_TESTS.json): 81 groups
with the opt-in Godot leg. [Adapter/readiness suite](C277_CLIENT_RESUME_TESTS.json):
121 Godot checks using the newly exported native fixture. Build/packaging and
client/server static passed; rebuilt runtime hashes match the native execution.

The child process receives a fresh task-owned account JWT by a temporary file,
never command line/report. APPDATA/XDG directories are private; the scene verifies
its actual user-data path and loopback endpoint before attaching a session.
Session attachment avoids token persistence. The helper validates temporary paths
stay inside the server workspace and verifies private directories are removed
after exit. Final HTTP log has no errors or warnings. Fixture readiness flags
are injected and unrelated health/support/compliance pollers disabled; full
bootstrap/login UI is outside this scoped proof. No production service/data changed.

The first runner attempt placed the HTTP leg before its expected response was
assigned; that setup error was moved after route verification. An initial passing
HTTP run also exposed unrelated fixture-missing background endpoints; the final
scene flushes startup callbacks while offline and disables unrelated processing,
while leaving the real NK/SDK path intact. Logs:
`tmp/C277_GODOT_HTTP_TEST.log`, `tmp/C277_v163_godot_resume.log`,
`tmp/C277_v163_native.log`, `tmp/C277_v163_build.log`,
`tmp/C277_v163_client_static.log`, `tmp/C277_v163_static.log`.

Still open: actor/wave/choice restoration from frozen server inputs, durable match
start identity capture, server-authorized awards and actual campaign start/
settlement integration, full bootstrap acceptance, load/mobile/retention/rollout.
All full G0–G5 gates remain open; no live flag/deployment was enabled.

### 2026-11-17 — C277 server v1.62 / client v1.6 resume read model

Added `MatchSessionClient.gd` and `PlayerService.resume_match_session` using
standard `NK.send_rpc_result`. The request sends only match_session_id; NK owns
version/server metadata. The adapter fences account/profile identity, server
scope and login/endpoint/context epochs across await, limits duplicate pending
reads, and releases the guard on failed/stale responses for explicit retries.
It admits bounded JSON envelope/source/route/rule/EXP/time bindings and normalized
progression from the frozen combat curve. No current DataRegistry repair, local
save fallback, actor application or reward/profile mutation is performed.

[Client evidence](C277_CLIENT_RESUME_TESTS.json): 116 actual Godot checks against
the [native response fixture](C277_RESUME_CLIENT_FIXTURE.json), exported after the
registered Nakama endpoint passed its 80-group suite. The native report records
fixture/runner/runtime hashes; those were checked against the worktree. Godot
tests cover wrong types and bindings, wire/tree limits, frozen vs current release,
cap/initial state, error redaction, eight async identity/context changes, pending
duplicate reads, failed transport retry and no offline fallback. Standard client
autoloads including the modified PlayerService compile in the test scene.

Build/packaging, client static and server full-static passed. Rebuild produced
identical native runtime hashes, so the tested callback code remained unchanged.
The initial snapshot-equality test exposed Godot's default float serialization
rounding the fixture before admission; full-precision fixture serialization fixes
the test input and preserves the native snapshot's values. Final Godot log has
no script/error lines. Logs: `tmp/C277_v162_build.log`,
`tmp/C277_v162_godot_resume.log`, `tmp/C277_v162_client_static.log`,
`tmp/C277_v162_static.log`, `tmp/C277_v162_native.log`.

Scope is native endpoint → credential-free fixture → actual Godot admission with
an isolated fake sender. It does not prove a live Godot SDK HTTP round trip or
gameplay restoration. Full client combat-block compilation, actor/wave checkpoint
and choice restoration, durable start identity capture, authorized awards and
actual campaign handler cutover remain open. No live flag/deployment; all full
G0–G5 gates remain open.

### 2026-11-17 — C277 v1.61 guarded registered resume RPC

Registered `resume_match_session` in the server artifact through the named static
production callback, existing account/server admission and version middleware.
Request shape and 4096-byte UTF-8 limit are checked before guard parsing; owner,
EXP, state and snapshot injection fields reject. The active release metadata
does not rewrite the frozen snapshot release. Wrapper DB exceptions are redacted.
No client execution, match award endpoint, live deployment or flag activation.

Evidence on the final build:

- [Callback/guard tests](C277_RESUME_RPC_TESTS.json): 5 groups use the actual
  production callback, strict handler and guards; only the separately tested read
  primitive is stubbed in this unit suite. Restore/login/account/identity and
  server/generation/character admission, malformed/oversize/forged input, old
  app, disabled flags, unauthenticated calls and private DB errors fail closed.
- [Native Nakama](C277_NAKAMA_BRIDGE_TESTS.json): 80 groups. Actual login hooks
  issue/check generation; the registered production callback reaches the real
  SQL reader. Twelve concurrent reads agree; restore block, archived account,
  replaced login, old app, disabled flags and field injection reject. Scoped
  admission cannot read a legacy session; it reads an explicitly scoped fixture,
  then maintenance/reset deny access. Account/server request counters return
  to zero, profile stays unchanged, expired resume rejects.
- [SQL](C277_ECONOMY_SQL_TESTS.json): 111 groups including 595 fresh runtime
  parity cases. [JSONB byte bound](C277_JSONB_SIZE_TESTS.json): 1275 PostgreSQL
  comparisons after the UTF-8 helper extraction. Build, full-static and ten
  component suites passed. Runtime/migration/runner and fixture execution hashes
  were verified against this worktree; no production data was mutated.

The native runner intentionally uses fixture account-link/server guard tables
and fixture config, not the full finance/account-merge bootstrap. Its first
expanded bootstrap failed on missing finance tables; the fixture now supplies
only the guard tables it exercises. Including main.js also exposed Nakama's AST
lookup selecting the production InitModule before the fixture bootstrap. The
runner renames only that unused bootstrap declaration; production callbacks and
guard code are unmodified, and both original and execution hashes are recorded.
The real production bootstrap remains unchanged and is not certified by this run.

Logs: `tmp/C277_v161_build.log`, `tmp/C277_v161_static.log`,
`tmp/C277_v161_native.log`, `tmp/C277_v161_sql.log`. Full campaign start/settlement,
client restoration, authorized awards/choices/envelope, providers, load/mobile,
retention and rollout remain open. Reports at fixed paths contain the latest
run; earlier dated entries retain historical coverage/counts.

### 2026-11-17 — C277 v1.60 owned progression resume

Added private SQL/runtime resume readers. Shared session locking prevents a
concurrent award/settlement/expiry from producing a mixed state/revision view.
Owned profile-backed v2 campaign sessions must still be active and unexpired;
DB clock is checked after lock acquisition and again before return. No-award
state is virtual at revision 0, without writes. A stored state must agree with
its latest receipt; missing sidecar/receipt or conflicting evidence fails closed.
The runtime admits the complete frozen snapshot and state, checks rule identity
and bounds decoded UTF-8 response bytes; it never repairs from current config.

Current evidence: [SQL suite](C277_ECONOMY_SQL_TESTS.json), 111 groups including
595 fresh kernel parity cases; [native Nakama](C277_NAKAMA_BRIDGE_TESTS.json),
77 groups; [snapshot/reader](C277_CAMPAIGN_SNAPSHOT_TESTS.json), 15 groups;
[private award transport](C277_MATCH_PROGRESSION_TESTS.json), 5 groups.
SQL tests observe resume waiting on an uncommitted award and then reading its
committed state/revision together. A separate observed lock wait crosses expiry
and blocks both a new award and resume. Native tests cover another-account
rejection, virtual initial state without INSERT, persisted state with the original
snapshot after live config drift, and expiry rejection while old award replay
continues to work. Build, default full-static and seven related component suites
passed; native runtime/migration and SQL source hashes matched the worktree.

Logs: `tmp/C277_v160_build.log`, `tmp/C277_v160_sql.log`,
`tmp/C277_v160_native.log`, `tmp/C277_v160_static.log`. The first SQL launch
occurred before the new fixture Postgres was ready and terminated before creating
a database; after `pg_isready` confirmed readiness the full suite passed. The
UTF-8 oversize fixture was corrected to actually exceed the byte budget; the
reader rejects both decoded-object and JSON-string variants before admission.

No production resume RPC/client path, award authorization, skill/card consumption,
full envelope or live flag was enabled. All full gates remain open. See
[resume mechanism and verification](../C277_MATCH_PROGRESSION.md).

### 2026-11-17 — C277 v1.59 durable private progression

Added `277_match_progression.sql`: bounded mutable state/revision and immutable
request receipts alongside the frozen session. `apply_match_progression` locks
the owned session first, replays an identical command before status/expiry,
rejects changed request intent and reused source/ref, then atomically advances
state and inserts its receipt. It derives transitions from frozen snapshot rules;
no externally supplied next-state, permanent EXP, wallet or ledger mutation.
The internal TypeScript helper is flag/scope guarded and is not a production RPC.

Verification on the current built runtime:

- [Economy SQL suite](C277_ECONOMY_SQL_TESTS.json): 108 groups, including 595
  freshly generated pure-kernel parity cases, concurrent identical/distinct
  awards and source/ref races, state/receipt rollback, replay after terminal/
  expiry, revision budget, immutable snapshot and rerunnable migration. The
  expiry test observes an actual PostgreSQL lock wait before rejecting a command
  whose session expires while blocked. Task-owned container removed afterward.
- [Native Nakama suite](C277_NAKAMA_BRIDGE_TESTS.json): 74 groups, including
  actual persisted v2 snapshot, frozen curve after config drift, concurrent
  receipt replay, conflicts, profile preservation and expiry behavior.
- [Private helper suite](C277_MATCH_PROGRESSION_TESTS.json): 5 groups, including
  native JSONB decoding, parameterized owner/scope, flags, input/receipt bounds
  and redacted stable errors. Included in default full-static, which passed.
- Build/packaging and eight component suites passed; current runtime/migration
  hashes in native and SQL evidence were checked against the worktree.

See [mechanism and verification commands](../C277_MATCH_PROGRESSION.md). Logs:
`tmp/C277_v159_build.log`, `tmp/C277_v159_sql.log`, `tmp/C277_v159_native.log`,
`tmp/C277_v159_static.log`. The full SQL run initially exposed ordering of a
synthetic fixture relative to the pre-existing profile-classification migration
test; it was moved after that test. The first lock-observation assertion used a
comment on the wrong psql statement; the marker now identifies the actual sleep
statement, and the observed holder/waiter test passes without relaxing expiry.

Still open: real server authorization of wave/item awards, owned resume,
choice offers/consumption, active skill/buff state, full envelope and actual
handler/client routing. No live migration, RPC exposure, config publication,
cleanup or enforcement flag activation. All full G0–G5 gates remain open.

### 2026-11-17 — C277 v1.58 snapshot storage admission

The campaign compiler previously accepted up to 1 MiB while the existing
match_session JSONB constraint allows 262144 bytes. New compilation now checks
a conservative JSONB text bound, including UTF-8, structural separator spaces
and exponent expansion, before returning a snapshot. No storage limit increase,
extra DB round trip, live migration or feature-flag activation was performed.
The reader retains its previous budget for compatibility.

Evidence: [snapshot tests](C277_CAMPAIGN_SNAPSHOT_TESTS.json), 13 groups;
[PostgreSQL size comparison](C277_JSONB_SIZE_TESTS.json), 1275 cases against an
isolated Postgres 16 container, including exact 256-KiB boundaries, Unicode and
numeric exponents. Container removed after successful verification. Server build,
full-static (`tmp/C277_v158_static.log`), seven related component suites and
the native Nakama bridge suite passed on this worktree.

This closes a compiler/storage limit mismatch only. Durable progression,
authorized awards, handler/client routing, load/mobile/provider/retention and
the full G0–G5 acceptance scope remain open.

- [Contract](../contracts/C277_LOG_SANITY_QUERY.md)
- [Checklist](../LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md)
- [Source inventory](C277_SOURCE_BASELINE.json): 166 syntactic writer candidates;
  manual classification, dynamic SQL/operator coverage still required.
- [Isolated aggregate baseline](C277_ISOLATED_PG_BASELINE.json): PostgreSQL 16.14,
  synthetic empty database. Not the running game database, not a capacity result.
- [Economy SQL tests](C277_ECONOMY_SQL_TESTS.json): 24 covered assertions/groups,
  including 16 concurrent identical retries and concurrent distinct spends.

## Completed implementation, limited coverage

`tools/logging_baseline.py` fingerprints source files and reports candidate writer
locations without copying source payloads or credentials. Its optional PostgreSQL
snapshot uses a read-only repeatable-read transaction and statement timeout.
Unit tests cover redaction on failure, argument validation, inventory redaction
and read-only query construction; all four pass.

`migrations/277_economy.sql` creates an additive, explicit SQL target store with
operations, per-asset balances, weekly partitioned ledger, partition provisioning
and one transaction function. PUBLIC access is revoked. No production DB is
modified and no RPC has been redirected. This is a foundation for G1, not full
G1 acceptance or proof that all assets are logged.

Tests use a task-specific PostgreSQL container `ttl-c277-test-pg` with no exposed
ports and no network, synthetic UUIDs only. The repeatable test runner creates
and drops its own randomly named database. Initial manual smoke fixtures remain
in that disposable container's postgres database; it must not be treated as a
game deployment or a baseline of player data.

## Reproduction

From server repository root:

```powershell
python -m unittest discover -s tests -p test_logging_baseline.py -v
python tools/logging_baseline.py --output docs/reports/C277_SOURCE_BASELINE.json
python tests/test_logging_economy.py --container ttl-c277-test-pg --output docs/reports/C277_ECONOMY_SQL_TESTS.json
```

The container is an isolated test prerequisite. Do not replace its name with a
production DB without an explicit operational decision. The SQL runner creates
a new disposable database and does not migrate existing game tables.

## Remaining before full gate acceptance

G0: classify inventory, verify deployed runtime/DB and measure real workload,
approve policy/retention/SLO and transaction/cutover approach by asset.

G1: migrate all Storage asset paths, opening balances, grant/RPC-specific
authorization and runtime integration; include item-instance semantics,
account-link/reset workers and operational writer protections. Test real runtime
transactions, API load and failure recovery before cutover.

G2–G5: match sessions/telemetry/envelopes, verified exports/compaction/query,
audit/support/caches/debug quotas, monitoring, load/restore/retention rehearsals
and live observation/production acceptance remain unfinished.

No production rollout, no cleanup/drop, no anti-cheat enforcement enabled.

## Follow-up evidence: durable sessions and client quota

- `migrations/277_match_sessions.sql`: bounded immutable start requests,
  per-character active-session limit, durable snapshot, locked settlement plus
  economy operation in one transaction, report/decision conflict detection and
  bounded expiry. No existing mode RPC is cut over yet.
- Isolated SQL suite now covers 12 concurrent start retries and 16 concurrent
  settlements, rollback of session/reward on CAS failure, rejected/expired reward
  denial and terminal retry receipts. 24 total checks/groups pass.
- `C277_LOCAL_DB_BASELINE.json` now records aggregate metrics from the running
  local Nakama DB using a read-only transaction. This supersedes the earlier
  statement that no real local DB was available; no production DB was queried.
- Client `TowerLogBudget.gd` and `TowerCombatLog.gd` enforce opt-in debug quota:
  12 owned files, 32 MiB owned-file total, 4 MiB recording, 20,000 rows. Old owned
  files prune at open. Budget exhaustion closes the file and stops recorder
  lookups, snapshots/status collection and accumulated detail growth.
- Godot 4.6.3 headless `res://tests/TestTowerLogBudget.tscn`: PASS. Client static
  tests: PASS. Mobile performance and applied container rotation remain open.
- Server `npm run build`: PASS including runtime packaging verification.
  Full server static suite currently stops in the unchanged
  `tests/test_enemy_framework.cjs:7`: `persistentLevelingValue is not defined`.
  Reproduces after a clean successful runtime build. That harness loads only
  seed.js and omits the progression validator dependency; fixture also omits
  mandatory persistent_leveling. No full-suite PASS is claimed.

Next integration requirement remains G1 cutover of actual Storage writers and
G2 mode adapters; SQL foundation tests are not proof of runtime coverage.

## Follow-up evidence: first runtime bridge integration

`277_storage_bridge.sql` provides explicit profile-scope import/opening ledger
and one atomic debit/Storage-projection/command-receipt transaction. The enabled
`spend_resource` path uses this function, derives scope from admission, validates
bounded request IDs and fails closed on missing import or projection drift.
LOG_ECONOMY_ENABLED is NOT enabled on running game scopes: other writers are not
migrated yet. No live profile was imported and no live assets were mutated.

The SQL suite covers 35 checks/groups, including 16 concurrent bridge commands,
projection write failure rolling back balance/ledger/receipt, command conflicts,
unimported scope and legacy-writer drift. This extends the earlier SQL-only
foundation; remaining RPCs/workers still lack integration coverage.

[Real Nakama bridge evidence](C277_NAKAMA_BRIDGE_TESTS.json): disposable Nakama
3.24.2 and PostgreSQL, compiled resource_rpc/config_rpc (including the real
JSONB byte decoder), actual authenticated custom user, native storageWrite and
storageRead. PASS for import, debit/retry, subsequent native CAS write, changed
command rejection and drift rejection. Fixture endpoints exist only in the
throwaway test module and are never added to the game runtime.

Compatibility source inspected:
https://github.com/heroiclabs/nakama/blob/v3.24.2/server/core_storage.go
(opaque MD5 versions and SQL-backed reads). Passing live-runtime fixture tests
support this one unindexed collection path, not all Storage/index-hook behavior.

Commands from server root:

```powershell
python tests/test_logging_economy.py --container ttl-c277-test-pg --output docs/reports/C277_ECONOMY_SQL_TESTS.json
node tests/test_logging_resource_rpc.cjs
python tests/test_logging_nakama_bridge.py
```

The real-runtime runner creates a dedicated Docker network, PostgreSQL and Nakama
containers with random names and one random loopback-only HTTP port, then removes
them in finally; it does not reuse the local game DB or publish fixture tokens.

Build and C277 RPC tests PASS. The enemy-framework/hero-growth harnesses were
updated to provide their existing mandatory persistent-leveling dependency and
fixtures; both now PASS without changing gameplay validation. Full static server
suite progresses further and currently stops in test_arc7_backend.cjs with
CONFIG_UNAVAILABLE: progression (fixture missing game_config row). Full-suite
acceptance remains open; the prior persistentLevelingValue blocker is resolved.

## Follow-up evidence: atomic stamina purchase and client retry identity

`277_profile_commands.sql` adds trusted-server generic profile command lookup and
commit. Deltas are derived from the locked old/new profile, never supplied by a
player RPC. Currency and stamina update SQL balances, ledger, native Storage
projection/version and exact command receipt in one transaction. Stamina is
imported as energy/stamina. Legacy profiles already imported without a stamina
opening balance cannot be silently adopted: drift fails closed.

`purchase_stamina` checks its receipt before config/date/limit validation, then
uses the existing server pricing/cap calculation and CAS commit. The enabled
path never falls back to an unlogged Storage write. The unchanged legacy path
still passes test_persistent_leveling_and_stamina.cjs. Public flag remains OFF.

SQL integration now has 42 passing checks/groups. Real disposable Nakama tests
also cover first/second stamina purchases and replaying the first receipt after
the daily limit is exhausted, with unchanged current balances. The stamina
config in that harness is explicitly deterministic fixture data, not evidence
of full remote-config bootstrap coverage. C277 node RPC tests cover replay
before config reads and malformed receipts failing closed.

Client PlayerService now supplies stable request IDs for spend/stamina, retains
them after transport/unknown-backend/malformed responses, blocks concurrent
identical sends, rejects late responses from a changed session/context, and
refuses to evict unresolved commands when its bounded queue fills. Godot 4.6.3
TestProfileCommandRetry passes without runtime/parser errors. The queue is
memory-only: restart recovery remains incomplete. Client static checks PASS.

The Arc6/Arc7 fixture missing progression rows have been corrected and their
focused tests pass. Full server static advances further but stops at the existing
breakthrough-preview fixture: unexpected remote_config_releases SELECT (missing
mandatory stamina config fixture). No full-suite green claim is made. C277 RPC
and baseline tests are now included in the server static runner. Baseline unittest
output is directed to stdout to avoid PowerShell treating normal stderr output
as a NativeCommandError under ErrorActionPreference Stop.

## Follow-up evidence: durable client outbox and hero bundle

The earlier memory-only limitation is superseded for spend/stamina/hero command
IDs: ProfileCommandOutbox now flushes/read-verifies bounded checksummed snapshots
before sending, and durably removes confirmed IDs before returning success.
It requires both initialized slots, refuses corrupt/missing/checksum-invalid
snapshots, and never silently resets/evicts unresolved commands. Only fingerprint
hashes and request IDs are persisted; no raw account IDs, balances or payloads.

Godot TestProfileCommandRetry PASS: new-object disk reload, persisted ACK,
pre-send disk failure (no transport), ACK disk failure retaining original ID,
corrupt/checksum-invalid/missing slot, queue capacity, concurrency and context
change. New-object reload demonstrates actual filesystem persistence; physical
power-loss and mobile storage acceptance are not claimed. Client static PASS.
[Recovery procedure](../C277_COMMAND_OUTBOX_RECOVERY.md) requires authenticated
server reconciliation before any manual clearing; no generic delete-files repair.

Generic profile commit now supports a single trusted player_heroes write with
CAS, owned-hero delta extraction and Nakama-compatible lock order. Scope import
includes existing owned heroes. Enabled purchase_hero checks receipt before
catalog/ownership and uses the original server price/level/VIP eligibility logic.
Currency and hero ownership, both native Storage projections, ledger and receipt
commit together; no live scope import or flag activation was performed.

SQL suite now has 47 passing checks/groups, including 16 concurrent hero bundles,
opening ownership, forced hero-projection failure rolling back the whole bundle,
and rejection of arbitrary bundle collections. Real disposable Nakama tests
PASS for paid/free hero unlock, repeat receipt before already-owned check, and
no second debit on a new already-owned purchase. Stamina/VIP/catalog inputs in
that harness remain explicit fixtures. C277 node RPC tests/build PASS.

Full static server has progressed past the repaired breakthrough-preview remote
stamina fixture. It currently stops at test_feature_unlocks.cjs:9 because its
isolated defaultPlayerProfile harness omits progressionNextUserExp. That is not
a full-suite PASS; fixing fixture dependencies remains outstanding.

Current integrated guarded paths: spend_resource, purchase_stamina, purchase_hero.
All remaining item/reward/mail/payment/admin/worker writers, mode settlement,
archive pipeline and rollout/observation gates are still open. LOG_ECONOMY_ENABLED
remains OFF on live scopes. SQL API foundation is not complete asset coverage.

## Follow-up evidence: inventory bundle and first consumable paths

Inventory extraction/import now captures aggregate item totals and distinct
item_instance ownership. These dimensions must not be summed together. It
rejects fractional/negative/unsafe totals, duplicate instance IDs and invalid
instance quantities. This is count/ownership coverage, not complete equipment
attribute/upgrade-history acceptance. Opening inventories exceeding 256 assets
use bounded child operations within one parent SQL transaction.

Profile bundles now accept distinct registered heroes/inventory projections,
lock in Nakama collection order and derive inventory deltas under CAS. Import
includes inventory opening balances. SQL suite now has 57 passing checks/groups:
stack grouping, instance validation, inventory write rollback, 16 simultaneous
consumption bundles, a 257-asset opening import, and forced second-chunk failure
rolling back every prior opening operation/balance and scope binding.

Enabled use_consumable first covers outside-combat gold and stamina effects.
It checks the durable command receipt before another use, and commits profile,
inventory, ledger and receipt together. Unsupported effect/combat variants
explicitly return ECONOMY_PATH_NOT_MIGRATED under the new flag; they do not
silently fall back to an unlogged mutation. The flag must remain OFF on live
scopes until those variants and all other writers are migrated.

Real disposable Nakama tests PASS for gold/stamina consumable rewards, exact
retry, insufficient quantity without grant and blocked unmigrated variant.
Legacy test_consumable_use.cjs PASS after adding explicit required remote stamina
fixture; all original boost/EXP/combat assertions remain. Client outside-combat
UserContext transport now uses the durable outbox. Godot request-retry test
includes consumable request identity restored from actual files; client static
checks PASS. Combat transport remains unchanged on its existing run/pouch path.

Feature-unlocks/run-lifecycle/tower-sweep harness dependencies were repaired with
real compiled progression/config modules and explicit stamina fixtures matching
30/200 caps, 300s regeneration and existing seed purchase prices. Their original
behavior assertions now pass; no gameplay validation was weakened. Full server
static advances to test_operator_publish.cjs:19 and fails on an undefined release
version vs expected 6. Full-suite acceptance remains open.

Remaining integration still includes other consumables/equipment/store/mail,
financial and admin/worker writers, match telemetry/envelope/settlement integration,
verified archive/query/retention, load/restore and observation gates. Current
SQL/runtime evidence does not close any full checklist gate.

## 2026-11-13 — Expanded consumable bundle and talisman adapter

This section supersedes the earlier gold/stamina-only and blocked-variant
limitations. Enabled use_consumable now commits EXP/level, boost, affinity,
legacy stage-run and tribulation effects with inventory/profile/ledger/receipt.
The shared feature planner also commits generated private mail/delivery metadata;
notification pushes remain post-commit hints. Modern combat-pouch endpoints and
other writer families remain pending.

Long-lived generic operation results now contain a bounded summary and SHA256
of the full hot receipt using postgres-jsonb-text-v1. The full response is stored
once in profile_command_receipt. Cold receipt replay and cleanup are not yet
implemented; no hot receipt deletion is authorized by this change.

Talisman mutations now use the same gated command adapter. Request identity binds
the action and its relevant inputs before reads/randomness. Inventory metadata,
currency costs, feature planning and the exact outcome commit atomically. Quotes
remain read-only; legacy Storage receipts are honored. A consumed failed upgrade
is stored as an outcome, so retry does not consume or roll again. Client durable
talisman transport and coverage of every talisman action remain open.

Current evidence:

- npm run build: PASS, including the concurrently modified runtime modules.
- test_logging_nakama_bridge.py: PASS, 24 named checks; disposable real Nakama
  3.24.2/PostgreSQL with artifact and migration hashes recorded in
  C277_NAKAMA_BRIDGE_TESTS.json. New coverage: repair currency/inventory exact
  retry, equip metadata, changed-command conflict and missing identity.
- test_logging_talisman.cjs: PASS; deterministic failed enhancement consumes
  once, exact replay precedes Storage/randomness, CAS failure produces no commit.
  This isolated adapter test does not certify real-runtime upgrade configuration.
- test_consumable_store.cjs, test_consumable_use.cjs,
  test_logging_resource_rpc.cjs and test_daily_pack_entitlements.cjs: PASS.
- C277_ECONOMY_SQL_TESTS.json retains PASS evidence for 64 SQL checks/groups;
  no SQL migration changed in this increment.
- Full server static: NOT PASS; current run reaches test_than_luan.cjs:37,
  where getThanLuanState success is false. That feature has concurrent relational
  configuration changes; those changes were preserved. Full-suite acceptance
  remains open, irrespective of the focused C277 passes.

No live imports, flag activation, retention deletion or enforcement rollout was
performed. No complete checklist gate is closed by this increment.

## 2026-11-13 — Durable client talisman/store transport

Client C277 v1.4 routes mutating talisman actions through the durable two-slot
outbox. Caller-generated transient IDs are removed from the fingerprint, so
reloading the process and recreating a UI request does not replace an unresolved
operation. Quotes remain read-only. buy_material retains the explicit-currency
store_purchase v2 endpoint.

Successful store responses are checked against protocol/item/currency/quantity
before the pending ID is durably acknowledged. Mismatches fail with
RESPONSE_MISMATCH and preserve the ID. Definitive consumed failed enhancements
are acknowledged as outcomes; the client does not invent a local reward/result.

Evidence: Godot 4.6.3 TestProfileCommandRetry.tscn PASS, including actual file
reload, changed caller ID, failed consumed upgrade outcome, wrong currency and
wrong quantity echoes, exact retry and no operation for quotes. Standalone client
tests/run_static_tests.ps1 PASS. C129 static assertion now recognizes the shared
pre-ACK validator; runtime mismatch tests preserve the behavior requirement.

This supersedes the earlier pending-client-outbox limitation only. All-action
real-runtime coverage, remaining asset writer families and G0–G5 operational
acceptance are still open; no live flag was enabled.

## 2026-11-13 — Real runtime enhancement, store and craft coverage

Expanded disposable Nakama fixture now exercises the production store/talisman
planners and SQL commit with explicit inexpensive configuration and catalog.
Nakama freezes Math.random; the fixture does not replace or mutate its RNG.
Configured 0% and 100% outcomes exercise failure/success deterministically.
Production enhancement now compares random < probability, fixing the prior
boundary where random exactly zero could succeed at 0%. The VM boundary test
also covers exactly-zero RNG and the upper [0,1) boundary.

test_logging_nakama_bridge.py PASS: 29 named checks. New evidence includes
explicit store protocol/currency/quantity and retry/conflict, consumed failed
enhancement with exactly one committed operation, successful enhancement and
exact retry, replay of the old failed outcome after configuration changes, craft
fragment/currency consumption and instance creation with exact receipt replay,
and read-only craft quote. Artifact/migration hashes are stored in the report.
The fixture eventRecord is explicitly a no-op: event-service integration is not
certified by these tests. Reroll/fragment purchase and other writer families still
need their own coverage.

npm run build, test_logging_talisman.cjs and test_consumable_store.cjs PASS.
No migration changed, no live data/flag was modified, and the full server static
failure last recorded for Than Luan remains unresolved. No complete gate closed.

## 2026-11-13 — Mail claim adapter and shared arc planning

Enabled mail claims now derive a durable operation ID from owner/scope/mail ID,
look up the receipt before reading mutable mail/profile state, and commit rewards,
claim/delivery metadata and weekly shared marker in the profile SQL transaction.
The mailbox handler passes authenticated context through both single and bulk
claim paths. Bulk retains independently atomic per-mail operations; it is not a
page-wide transaction. Existing claimed/weekly markers are honored at cutover.
The outer RPC summary remains current; the stored claim-body response is exact.

Registered private weekly markers are SQL-CAS writes after profile/run locks,
while mail/delivery markers lock before profile, matching native collection order.
The private metadata helper is not executable by PUBLIC. It checks mail expiry
using database time inside the transaction. Failure rolls back all preceding
metadata, assets, operation and receipt.

Factored mailCombatPrepareWriteBatch out of native mailCombatRuntime. Both native
Storage and the SQL adapter now plan arc-unlock mail before the shared feature
planner, preserving generated mail and post-commit notification behavior without
issuing native writes inside the SQL path.

Evidence:

- npm run build PASS.
- test_logging_economy.py PASS: 68 checks/groups, including expired-mail denial,
  weekly-marker write failure rolling back mail/assets, 16 concurrent retries
  producing one scoped private marker and receipt replay after source deletion.
- test_logging_nakama_bridge.py PASS: 33 named checks, now loading real compiled
  monetization/weekly helpers. New tests grant currency/item/EXP/hero together,
  claim weekly mail with exactly one shared marker, replay after mail deletion,
  and create arc-unlock mail exactly once through the SQL planner. Current module
  and migration hashes are recorded in C277_NAKAMA_BRIDGE_TESTS.json.
- test_mailbox_runtime.cjs, test_feature_unlocks.cjs,
  test_daily_pack_entitlements.cjs, test_logging_resource_rpc.cjs,
  test_logging_talisman.cjs and test_consumable_use.cjs PASS.

Full mailbox bulk/pagination behavior under the enabled SQL flag and contention
against the legacy weekly RPC still need end-to-end coverage. The legacy weekly
reward endpoint itself is not yet migrated to ledger. Other financial/admin/mode
writers, archive/query/retention and load/restore/observation remain open. The last
full-static failure is still unresolved; no full gate or live cutover is claimed.

## 2026-11-13 — Weekly reward endpoints share mail operation

Both the legacy weekly reward RPC and the server/generation-scoped variant now
use economyClaimWeeklyMail when LOG_ECONOMY_ENABLED is true. They resolve the
canonical weekly mail and reuse its mail_claim receipt/weekly marker instead of
performing another native asset write. Missing mail is durably delivered from
the stored immutable award before claiming. The existing weekly response shape
is projected from the claim receipt. The original disabled path is preserved.

Period identity is normalized before deriving mail/marker IDs: leading-zero
aliases cannot create a second identity for one numeric award. Existing pre-flag
weekly markers return already_claimed without granting, including when the award
is no longer present. Receipt retries precede award/mail reads, surviving their
deletion. This does not authorize receipt/tombstone cleanup.

Verification:

- npm run build PASS.
- test_logging_nakama_bridge.py PASS: 40 named checks. The latest two independent
  runs after the fixture correction passed an expanded contention matrix: 3
  awards per scope, legacy plus s001:g1, 12 concurrent calls per award, 6 client
  threads (72 calls total per run). Each award has exactly one gold ledger entry
  with delta 2 across direct weekly and mailbox endpoints.
- Native tests also cover direct delivery when no mail exists, retry after both
  award and mail deletion, leading-zero aliases, missing/expired awards and
  pre-cutover markers without an award. Real characterRuntime/server_weekly
  modules are loaded; compiled artifact hashes and fixture runtime flag are saved.
- test_weekly_leaderboard_config.cjs and test_mailbox_runtime.cjs PASS.
- The standalone test_weekly_leaderboard.cjs could not start without its required
  SEED_TEST_PSQL/SEED_TEST_PORT harness; no pass is claimed for that command.
- Source baseline refreshed: 206 syntactic writer candidates; not semantic
  certification that every writer is migrated.

During contention testing the old fixture mutated ctx.env on every request and
produced intermittent failures, including a Nakama process exit. It now sets the
flag once with --runtime.env at startup and never writes request context env.
The diagnostic error override was removed before the two final passing runs.
No production environment map or live flag was modified.

This supersedes the earlier unmigrated-weekly-endpoint limitation. Mailbox bulk
integration and other writer families still require coverage; archive/query,
retention, load/restore/observation and the prior full-static failure remain open.
No full checklist gate has been closed.

## 2026-11-16 — Bulk claim acceptance and ledger export SQL

The enabled actual claim_all handler has native evidence on both legacy and
character scopes: 29 claimable fixture mails, expired/information mails, bounded
25-row pages, a forced failure updating one mail, continued success for the other
28, then full-page restart recovering only the failed mail. A further restart
adds no grants. The fixture now loads the actual server_context module.

Validation follow-up: the pre-relational Than Luan fixture explicitly models
missing relational tables. Its original invalid-config assertion exposed null
coercion into a zero stat. A single validation expression now requires numeric
finite reduction stats; null/boolean/string assertions pass. Concurrent feature
changes were otherwise preserved. Legacy pack, new-profile, hero admin EXP and
first-clear fixtures now supply required config modules/persisted leveling/
stamina policy; original gameplay assertions remain. No fallback/balance changed.

Added explicit migration 277_resource_export.sql and operator protocol document.
It fixes UTC-date membership and hashes, leases/fencing, immutable object identity,
read-back attestation and atomic verified-only marking. Member update/delete is
forbidden. Mark recomputes membership digest and compares current ledger content;
repeat marking with the final owner/fence is idempotent. No upload or cleanup.

Current verification on the rebuilt runtime:

- npm run build PASS.
- C277_NAKAMA_BRIDGE_TESTS.json PASS: 44 checks, including bulk handler and the
  72-call weekly contention matrix. Current artifact hashes recorded.
- C277_ECONOMY_SQL_TESTS.json PASS: 68 checks/groups in disposable PostgreSQL.
- C277_EXPORT_SQL_TESTS.json PASS: 11 export groups, including disjoint claims,
  immutable members, verified-only mark, object/count/digest mismatch, expiry and
  fencing, content drift, late mark rollback, lower-ID late commit, no empty batch
  and no PUBLIC worker execution. Migration hashes recorded.
- test_than_luan.cjs, test_daily_pack_rewards.cjs, test_new_profile_inventory.cjs,
  test_hero_exp_test.cjs and test_first_clear_exp.cjs focused runs PASS.
- Full server static NOT PASS: unittest discovery stops at existing
  test_campaign_v2_local rehearsal (SystemExit 1), after passing the prior fixture
  failures. The rehearsal uses local campaign/environment inputs; it was not
  skipped or reported green. Full-suite acceptance remains open.
- Source inventory refreshed to 216 syntactic candidates, not complete semantic
  writer coverage.

Docker Desktop was stopped on resumption. Started it and the task-owned isolated
PostgreSQL container (postgres:16-alpine, no published ports). Export/economy tests
created and dropped only random fixture databases. No live schema install,
opening import, flag activation, cleanup or enforcement occurred.

Parquet/S3 read-back worker, Redis pipeline, compaction/query, other asset writers
and operational rollout/observation remain required. No full gate is closed by
this manifest SQL foundation.

## 2026-11-16 — Ledger Parquet/S3 worker

Added tools/logging_export_worker.py with pinned worker/test dependencies and
one-batch CLI. It claims only fixed DB manifests, autocommits before I/O, uses a
separate connection for lease renewal, and persists fsynced atomic spool files.
Cross-process quota locking prevents concurrent reservations exceeding the
configured byte quota. Partial/corrupt planned spool blocks instead of being
silently regenerated. POSIX spool permissions are private; Windows ACL acceptance
remains a deployment task.

Parquet schema 1 has typed int64 assets, date/UTC timestamp columns, original
payload text/hash and DB-canonical tuple text, compressed with ZSTD. Read-back
checks schema/count, all typed values and keys, duplicate/missing/extra rows,
payload hashes and manifest digest. Compressed download, uncompressed metadata
and Thrift parsing have bounds. PostgreSQL fractional timestamps are padded for
Python 3.10 parsing without changing the original bytes/hash.

The S3 adapter conditionally creates content-addressed batch objects and a compact
manifest. Existing objects are independently downloaded/verified, never overwritten
by retry. SQL-bound object identity wins after spool loss. Verify/mark is called
only after both remote objects validate; old fencing tokens cannot finalize even
if their upload completes. Error JSON excludes DSN, credentials and player payloads.

Evidence: C277_EXPORT_WORKER_TESTS.json PASS, 14 named checks, using a newly
created PostgreSQL container and Moto 5.2.5 HTTP S3 emulator on random loopback
ports with synthetic credentials. Real PyArrow 25.0.1 ZSTD round-trip preserves
9007199254740991 exactly. Tests cover conditional PUT, typed/duplicate/payload
tamper, quota/locking, corrupt spool/object, crash after upload and after verify,
bound-object recovery, takeover fencing, heartbeat, idle operation and redacted
CLI failure. Worker source SHA256 and dependency versions are recorded.
The harness removes only its own container/spool; no leftover worker containers
were observed. Dependencies were installed in a task-local excluded virtualenv.

Docker Hub and Quay MinIO image pulls were unavailable; no real MinIO/AWS/provider
acceptance is claimed. The worker uses the real Boto3 S3 client over HTTP in the
emulator tests. Actual provider conditional-write behavior/IAM/TLS/encryption,
machine power-loss and load/deployment remain unverified.

The worker currently keeps marked spool files. It stops at the configured quota;
marked-spool grace cleanup and scheduling are still required for continuous
operation. No source/object cleanup, compaction, resolver/query, Redis export,
live flag or production config was added. The existing campaign-rehearsal static
failure remains open. No complete G3 or overall checklist gate is closed.

## 2026-11-16 — Opt-in marked spool grace cleanup

Added local cleanup to the one-batch CLI, disabled unless an explicit grace is
supplied. Dry-run reads eligibility and emits a bounded plan without claiming a
batch, initializing S3 transport, deleting files or changing DB records. Actual
opt-in cleanup runs before claiming the next batch.

Eligibility uses database marked_at/time and requires marked plus verified
metadata. Under the shared quota lock, canonical direct UUID files are checked
against DB-bound Parquet SHA256 and complete compact manifest identity. Resolved
parents, inode/size/mtime are rechecked before unlink. All eligibility queries
finish before deletion; DB failure leaves every file intact. Unknown entries,
missing DB rows, young/unmarked/missing-verification batches and corrupt/mismatch
copies are retained. Partial pairs from interrupted cleanup are idempotent.
The result reports candidate/deleted batches/files/bytes, retained batches and
unknown-entry count, without player payloads or credential details.

Evidence: C277_EXPORT_WORKER_TESTS.json PASS, now 19 named checks. The added
fixtures cover DB failure, function/CLI dry-run without claims, grace boundaries,
missing verification, changed file hash/manifest, unknown ID/file, an unfinished
batch, partial-pair cleanup and repeat no-op. DB tables and HTTP S3 object
snapshots remain identical across cleanup. The final worker hash matches evidence.
Existing upload/crash/fencing/quota tests remain passing in the same runner.

This supersedes the earlier missing-marked-spool-cleanup limitation only. Grace
and disk budget still require an operator decision based on measured recovery
and growth; no live cleanup flag was enabled. No ledger/member/operation/receipt
or remote object was deleted. Source retention, provider/IAM acceptance,
compaction/query, Redis export, scheduling/load and the existing full-static
campaign failure remain open. No complete checklist gate is closed.

## 2026-11-16 — Active catalog and audited owner-focused query

Added 277_archive_query.sql: immutable compaction revisions and normalized source
coverage, same-day marked-source validation, root/count attestation, previous-
revision CAS and an atomic active pointer. Previous coverage cannot regress;
replaying a superseded ID cannot reactivate it. Active outputs replace covered
raw inputs; late raw batches remain visible exactly once. No object is deleted.
The actual production compaction uploader/scheduler is still pending; integration
fixtures create/read back real Parquet outputs before publishing the catalog.

Added logging_archive_query.py: bounded fixed owner/scope/date query, explicit DB
principal grants, repeatable-read plans, principal-bound read leases/audit, hot
entry references and verified Arrow input to DuckDB with external access disabled.
Queries accept no arbitrary SQL. Results omit user_id/payload/hash internals;
failures do not emit partial financial results. Query IDs support audit lookup.
Audit stores references/hashes/counts rather than copied financial payloads.

Planning now prunes unrelated batches using indexed immutable member ownership,
and prunes optional compacted user ranges. Member transfer is byte-bounded in SQL
before fetch; object/decode/display/day/source limits apply too. Exact expected
owner membership prevents wrong range hints from silently omitting entries.
This avoids loading the whole day's other-user membership/payloads into the client.
It does not certify large-load latency or a full production memory envelope.

Export members now copy typed owner/scope from the immutable original payload,
independent of the operation table. The explicit paused-worker upgrade backfills
earlier member rows atomically, validates ownership and preserves fixed hashes.
Digest tuple sorting is explicit binary COLLATE C, with Unicode/punctuation cases.

Evidence:

- C277_EXPORT_WORKER_TESTS.json PASS: 38 integration checks on ephemeral real
  PostgreSQL, real ZSTD Parquet/DuckDB and Moto HTTP S3 emulator. The evidence now
  records worker/query/migration hashes and DuckDB/timezone versions.
- Coverage includes owner-only planning/no unrelated I/O, hot/export snapshot
  race, publication during a query, active input/output exclusion, late arrival,
  user-range pruning, invalid range omissions, source-state corruption, revision
  CAS/coverage/immutability, corrupted objects, truncation/budgets, read leases,
  private least-privilege DB functions, temp-schema authorization shadowing and
  real query CLI serialization/redacted failure. Prior worker/GC cases still pass.
- Synthetic removal of archived hot ledger rows and operation rows preserves
  query results via member ownership/archive files. This is compatibility evidence
  only, not authorization for production tombstone deletion or a retention gate.
- C277_EXPORT_SQL_TESTS.json PASS: 13 groups, including existing-member ownership
  upgrade and rejection of owner metadata missing typed original payload fields.
- No TypeScript gameplay source changed in this increment. The previous full
  static campaign-rehearsal failure remains open; it has not been skipped.

Query currently retains and reads full member payload snapshots in PostgreSQL.
Their pruning/archive and query-audit retention are not implemented. Hot ledger
removal alone therefore does not prove final DB size reduction. Real provider/IAM,
remote CS authentication, compaction upload/scheduling, retention, query/load and
recovery/observation still require work. No live schema/grant/flag or cleanup was
applied and no full G3/G5/overall gate is closed.

## 2026-11-16 — C277 v1.13 compaction source-root scaling

New compaction revisions commit fixed export batch manifests with a
`batch-root-v2` hash over sorted batch UUID/date/count/member-root tuples.
The publisher no longer constructs a day-sized JSONB aggregate of ledger
members. Per-output content verification remains required; SQL does not inspect
S3 and the uploader/scheduler is still unimplemented.

The additive migration tags existing revision roots `entry-root-v1` without
changing stored root/request bytes or active pointers. The isolated integration
suite passed 39 checks, including a pre-v2 stored-shape upgrade, old-root read
and replay, subsequent v2 publication and replay of a superseded revision without
reactivation. Evidence: C277_EXPORT_WORKER_TESTS.json records the migration hash.
No live migration, deletion, retention or flag change was applied. G3/G5 remain
open, as do provider/IAM, workload and other full-checklist acceptance requirements.

## 2026-11-16 — C277 v1.14 verified compaction object builder

Implemented `tools/logging_compaction_worker.py`: fixed catalog groups enter
bounded per-file checksum/schema/member-root verification, then a private SQLite
stage with hard page quota and indexed owner/scope/key ordering. Duplicate ledger
identities are rejected. Bounded Parquet parts use immutable conditional PUT,
full GET checksum and exact member verification before descriptors are returned.
The builder does not publish or delete sources. SQLite is explicitly closed on
all paths so Windows cleanup preserves the actual failure code.

The PostgreSQL/Parquet/DuckDB/HTTP S3 emulator suite passed 41 checks. New evidence
includes crash after upload followed by deterministic retry, rejected oversized
member, corrupt source and output, duplicate identity and actual SQLite disk
quota exhaustion. Real multi-part builder outputs enter the existing publisher
and query tests. The report records the builder source hash.

Durable fixed-plan/job orchestration, deployment-wide concurrent staging quota,
scheduler, real provider/IAM, recovery/load/retention and the previously recorded
full-static campaign issue remain open. No live flags/schema or source cleanup
were applied; no full G3/G5 gate is closed.

## 2026-11-16 — C277 v1.15 durable compaction jobs

Added `277_compaction_jobs.sql`: fixed immutable day/base/input/config plans,
one pending job per day, renewable leases and monotonically increasing fences.
Claims bound catalog aggregation before network I/O. Expired jobs resume the
same revision; stale-base jobs become obsolete. Completion atomically publishes
the revision and marks the job published; NULL/stale credentials fail closed.
Job tables/functions have no PUBLIC access.

`run_compaction` now connects durable claim, separate-connection heartbeat,
verified builder and atomic publication. Builder hash/Arrow version, namespace,
prefix and limits are bound in the plan. A cross-process staging-directory lock
serializes jobs; unexplained leftovers block work rather than exceed the quota.
No archive source is deleted.

The integration suite passed 45 checks, recorded with source/migration hashes in
`C277_EXPORT_WORKER_TESTS.json`. It exercises crash after upload, identical fixed-plan takeover,
renewal, stale/NULL fence rejection, late raw arrival followed by next revision,
obsolete base and unresolved staging. A real 11-second wait verifies heartbeat
extension through its separate connection. CLI/scheduler deployment, real
provider/IAM, power loss, retention and full operational acceptance remain open.
No live migration/flags/cleanup and no full gate closure are claimed.

## 2026-11-16 — C277 v1.16 compaction operator CLI

Added a one-job CLI with explicit UTC day, bucket/prefix, staging directory,
lease and bounded resource limits. DB connection uses C277_COMPACTION_DSN;
provider credentials remain in standard AWS resolution. Endpoint credentials,
query strings and fragments are rejected. Failures return redacted JSON without
raw SQL/provider exceptions. No schema, flags, scheduler or cleanup are installed.

Job limits are validated before claim and normalized to explicit defaults.
The fixed config also pins the export-helper source hash. Retry with an explicit
default value succeeds against a job created with implicit defaults.

The isolated integration suite passed 47 checks, including real subprocess CLI
publication followed by idle, redacted invalid DSN failure and invalid limits
rejected before database access. C277_EXPORT_WORKER_TESTS.json records the
current builder/migration hashes. Existing concurrency/crash/query cases pass.
Scheduler deployment must cover late raw arrivals on older days; provider/IAM,
alerting, power-loss, load, retention and the full-static issue remain open.
No full checklist gate is closed by this increment.

## 2026-11-16 — C277 v1.17 bounded compaction backlog runs

Implemented private candidate selection for an explicit bounded UTC date range:
expired plans and uncovered marked batches old enough for the settle interval,
with current live leases and covered batches excluded. Candidate selection is
advisory; existing per-day claims/fences/CAS arbitrate concurrent schedulers.
The CLI now accepts from-day/through-day, max-jobs and min-age-seconds. Each
selected day is attempted once; errors are redacted and other selected days
continue, while aggregate exit remains nonzero if any failed.

The integration suite passed 49 checks. New evidence uses actual old-day ledger
fixtures/export files, verifies settle age/day bounds/live-lease exclusion,
injects one provider failure while another day publishes, then expires the failed
lease and resumes its fixed plan through the real backlog CLI subprocess.
Evidence/source hashes: C277_EXPORT_WORKER_TESTS.json. This does not install or
certify a host timer, provider IAM, production load, power-loss recovery or
retention. All broader operational/full-static gates remain open.

## 2026-11-16 — C277 v1.18 read-only pipeline health

Added `277_pipeline_health.sql` and `tools/logging_pipeline_health.py` for scoped
aggregate observations: pending ledger/export age, expired leases, pending and
stale-base compaction, unfinished query leases, raw backlog, invalid marked
metadata, and all-date physical log-schema table/index/TOAST bytes. A dedicated
monitor needs only schema usage and execute on the fixed-search-path private
security-definer function, not SELECT on player/member tables.

Collection uses a repeatable-read read-only transaction and bounded statement
timeout. Explicit maximum thresholds produce alert exit 2; collection failure
is exit 1; observations without exceeded supplied thresholds exit 0. No default
SLO is invented. The CLI loads only psycopg/stdlib, without Arrow/DuckDB/S3 SDK.
Runbook and metric scopes are documented in C277_PIPELINE_HEALTH.md.

The integration suite passed 51 checks, with source/migration hashes recorded in
C277_EXPORT_WORKER_TESTS.json. Evidence includes least-privilege access, actual pending/expired and
invalid-marked fixtures, empty date window, equality/exceeded threshold semantics,
real CLI exit/redaction and unchanged DB/S3 snapshots. Broader API/Redis/client
metrics, host alert delivery/scheduling, provider/IAM and load acceptance remain
open; this component does not close G4.09 or any full operational gate.

## 2026-11-16 — C277 v1.18.1 server static acceptance repaired

The prior campaign failure was reproduced: its initial-import planner expected
revision 0, while the current local catalog was revision 2. Added a compressed
test-only pre-import gameplay/asset fixture (147601 bytes, provenance documented
under tests/fixtures). It round-trips through the disposable schema before the
actual planner runs. Private replacement sequences now follow copied IDs.
The injected projection failure is asserted by exact known diagnostic, so an
unrelated SQL failure cannot falsely satisfy the rollback test. Successful
70-stage/9766-entry publication, protected hashes, compatibility stages, schema
rollback and live catalog before/after checks remain intact.

After that fix, full-static reached its final tower test and exposed a separate
stale SQL mock: it treated persisted leveling config reads as hero skill reads.
The fixture now supplies explicit progression data, parses its JSON and rejects
unexpected SQL, preserving all five heroes by 30 floors and independent AI draft
assertions. No runtime/gameplay fallback or live catalog reset was introduced.

`npm run build` and packaging PASS; the default full-static script then PASS on
that build, including 109 Python discovery tests and 150 tower cases. Evidence:
C277_STATIC_ACCEPTANCE.json includes source/fixture/runtime hashes and conditional
SEED_TEST_* coverage status. Optional seed PostgreSQL checks were not enabled in
this run. This resolves the previously recorded full-static blocker; historical
sections above describe earlier states. Full C277 runtime/writer coverage,
provider/IAM, load, restore, retention and operational gates remain open.

## 2026-11-16 — C277 v1.18.2 optional SQL acceptance

Added a reproducible disposable PostgreSQL runner for the six existing gated SQL
scripts. The initial run exposed missing sandbox dependencies: real admin and
account guards plus persisted leveling/stamina validators. Tests now load those
compiled modules; sweep uses the real guard tables and checks request counters
return to zero. Assertions for permissions, bounds, retry, frozen rewards,
publication, atomic rollback and concurrent initializers remain in place.

All six scripts PASS on fresh PostgreSQL 16.14; combined script duration 95.33s.
The public seed test reports 190 checks/960 SQL calls and two real processes;
weekly covers 1500 awards/concurrent finalization. The runner waits for TCP
readiness and removes only its owned labelled container. Additional real safety
checks cover a busy test port and Docker missing from PATH: failure evidence is
written, the holding container is unchanged and no orphan is left.

Evidence: C277_OPTIONAL_SQL_ACCEPTANCE.json and C277_OPTIONAL_RUNNER_SAFETY.json,
with source/runtime/runner hashes. Instructions: C277_SQL_ACCEPTANCE.md. Default
static/build evidence remains a separate report; its earlier optional-enabled
flag correctly records that run, supplemented by this six-script run. No live
deployment or full checklist gate closure is claimed. Redis producer/stream
export, remaining asset writers/runtime modes and operational gates remain open.

## 2026-11-16 — C277 v1.19 best-effort match Stream producer

Added a trusted-service Python producer and Lua enqueue protocol, with a pinned
redis-py requirement. Match transport schema whitelists IDs/versions, terminal
result, separate observed verdict/enforcement, bounded numeric measurements and
wave summaries; rejected/flagged detail completeness is explicit. Canonical JSON
is incrementally bounded to 64 KiB before Redis I/O. Arbitrary/free-text fields
and invalid values are rejected. Caller still owns authentication, admission,
after-commit timing and stable persisted event fields; no Nakama adapter exists.

Lua prevalidates key types and counters, appends with approximate MAXLEN and
keeps expiring ID/hash fingerprints plus daily metrics. Native Redis 7.4.12
integration PASS: 10 groups, including 20 concurrent same-ID calls producing one
entry, content conflict, dedup TTL not renewed, expiry allowing duplicates,
trimmed events still matching dedup fingerprints, schema/byte quotas, preflight
state preservation, noeviction OOM, real timeout/circuit opening and recovery.
Evidence: C277_STREAM_PRODUCER_TESTS.json records source hashes. Fixture is removed.

The test explicitly demonstrates bounded best-effort guarantees: a duplicate
response cannot prove retention/archive, and Lua runtime failure is not rollback.
Local uncertain/loss counters are distinct from Redis-side metrics. Dedup-key RAM
must be budgeted separately from stream MAXLEN. Instructions/primary references:
C277_STREAM_PRODUCER.md. Runtime auth/commit bridge, producer metrics collection,
durable Stream manifests/Parquet worker, DLQ/reclaim, archive dedup and actual
deployment/load/power-loss acceptance remain open. No full gate is closed.

## 2026-11-16 — C277 v1.20 durable match Stream spool

Added fixed-membership SQLite manifests and input snapshots, local cross-process
directory locking, hard metadata page quota plus separate file budget/journal
headroom. Plans fix source/archive namespaces, group, exact stream/event IDs and
canonical content hashes in one transaction; conflicts/reassignments roll back.
SQLite guards prevent membership/fingerprint, bound identity and state mutation.

Parquet preparation preserves full canonical event content and typed identity,
checks schema/count/bounded decode against original members, fsyncs the file and
durably binds checksum/object key. Existing orphans are verified before adoption;
missing bound files need exact verified restoration. Checkpoints permit only
planned/uploaded/verified with exact identity. No ACK API or source cleanup exists.

Native Redis/SQLite/Parquet suite PASS: 11 groups, including reopen/replay,
source/event conflicts, direct SQLite mutation guards, orphan/bound-file recovery,
actual file/metadata disk quota failures, and a second process blocked by the
directory lock. Real Redis pending count and source stream remain unchanged
through all checkpoints/failures. C277_STREAM_SPOOL_TESTS.json records versions
and component/helper hashes. Instructions: C277_STREAM_SPOOL.md.

Redis-wide leases/fencing/reclaim, DLQ, actual upload/read-back and companion
manifest, verified-only XACK, ACK/grace cleanup, runtime integration, archive
dedup/query and operational power-loss/load acceptance still require work. No
live service or flag was enabled; no G3 or overall checklist gate is closed.

## 2026-11-16 — C277 v1.21 match immutable upload/read-back

Added logging_stream_archive.upload_batch: fixed namespace/key/hash validation,
conditional PUT, uploaded checkpoint, bounded full Parquet GET verification and
canonical companion manifest PUT/GET before verified. Network calls occur outside
SQLite transactions/directory locks. An injected guard is checked around I/O and
checkpoints; no Redis claim or ACK is granted by this component.

Missing local bound files recover from matching remote bytes. If the remote key
is absent, explicit regeneration must match the original encoder version and
exact file checksum; alternate valid Parquet bytes cannot replace the binding.
Remote corruption and non-404 errors never cause overwrite/rebinding. Historical
local verified state is not treated as current remote health on retry.

The combined native Redis/SQLite/Parquet/HTTP S3 emulator suite PASS: 17 groups,
covering all upload/read-back/manifest/verified crash boundaries, exact replay,
local file loss before/after remote upload, real alternate encoding, corrupt
existing objects/manifests, guard loss and namespace conflicts. All original
quota/identity cases remain passing; Redis source and pending stay unchanged.
Evidence: C277_STREAM_SPOOL_TESTS.json with component/helper hashes and versions.

Redis-wide lease/fencing/reclaim, malformed-event DLQ, actual consumer/ACK
orchestration, grace cleanup, runtime producer admission and real provider/IAM,
load, retention, power-loss and observation acceptance remain open. No live
service/flag/cleanup or full gate closure is claimed.

## 2026-11-16 — C277 v1.22 Redis fenced verification/ACK

Added immutable prepared batch registration and per-group source reservation.
Initial claims validate pending/source event/hash identity; lease deadlines use
Redis TIME, a fresh acquisition UUID and increasing fence. Takeover preserves the
exact descriptor and invalidates old verification. Heartbeat/guard integrate
with the uploader. A Python lease object cannot recycle its acquisition nonce.

Fresh proof binds Parquet key/hash, membership root/count and companion manifest
hash. Atomic Lua ACK checks live ownership/verification and all assignments before
XACK of stored IDs; never XDEL. Completed replay returns the receipt. Lua partial
failure is not rollback: archive is verified first, and incomplete metadata can
need retry/fresh verification after takeover.

Combined Redis/SQLite/Parquet/HTTP S3 emulator suite PASS: 23 groups. Native cases
cover busy/expired/stale workers, actual heartbeat and wall-clock expiry, old-proof
invalidation, verified ACK/replay, immutable completed identity, registered trim
recovery versus initial trim failure, and wrong-type/proof/member tamper ACKing
nothing. Evidence: C277_STREAM_SPOOL_TESTS.json with component/helper hashes. The
original archive group/source remains unchanged; ACK cases use separate groups.

Discovery/reclaim, trim-loss metrics, DLQ, local acked/grace lifecycle, global
Redis metadata cleanup, runtime admission and real provider/IAM/load/power-loss/
retention acceptance remain open. No live service/flag enabled or full gate closed.

## 2026-11-16 — C277 v1.23 prepared batch worker and local ACK receipts

Joined prepared batch processing through Redis claim, heartbeat/guard, verified
upload/read-back, fenced proof/ACK and immutable local completion receipt.
Redis completion is read for the exact registration; local validation binds its
registration hash, object/hash, member root/count, manifest hash and completion
fence/time/count. Completed batches leave local pending. Offline replay validates
the durable receipt without Redis/S3; it does not certify current remote health.

Post-ACK/pre-local-commit crashes reconcile from the completed Redis receipt,
without another upload or ACK. A peer spool with the same plan/output can also
reconcile. Busy claims perform no object I/O. Additive SQLite receipt migration
preserves existing manifests/bindings and checks required JSON capability before
work. Generic checkpoint still cannot manufacture an ACK transition.

Integration suite PASS: 26 groups, including full prepared-worker completion,
offline/peer replay, crashes after claim/PUT/global verification/Redis ACK/local
receipt, immutable receipt rejection and pre-receipt SQLite upgrade. A Windows
fixture migration connection leak was corrected with explicit close. The old
failed fixture directory was retained because automatic approval review rejected
its recursive cleanup with "blocked by policy"; the successful rerun used a new
fixture and removed its own resources normally.

Evidence: C277_STREAM_SPOOL_TESTS.json with current component/helper hashes.
Consumer discovery/reclaim/DLQ, initial trim-loss recovery, ACK/grace cleanup,
global Redis metadata lifecycle, runtime producer admission, provider/IAM and
operational load/restore/power-loss/retention remain open. No live deployment or
full G3/overall gate closure is claimed.

## 2026-11-16 — C277 v1.24 redacted invalid-message DLQ

Added a classifier/DLQ utility that refuses valid match sources and emits only
source/group, normalized event ID or unknown, reason code and SHA256 of the
bounded visible-field snapshot. No raw body, arbitrary field names or free text
is copied. A Lua snapshot guard checks current pending consumer and rejects any
registered batch assignment before append/dedup/XACK. Per-source TTL prevents
one active group's new errors from indefinitely retaining all dedup history.

Retry reuses the same metadata, can recover a trimmed DLQ record while its
binding remains, and never fabricates completion after the receipt expires.
Initial trim gaps and >1 MiB/ambiguous sources still need consumer/operator
recovery. SHA1 is only the Redis optimistic guard; SHA256 is the diagnostic
snapshot identifier, and neither substitutes for tier-A evidence.

Combined integration suite PASS: 32 groups. New cases include redaction,
write-before-ACK/replay/TTL, snapshot/consumer changes, protected assignments,
wrong-type destination, OOM, valid-source rejection, oversize and binary input.
A real Redis ACL permits DLQ writes but denies XACK: earlier Lua writes persist,
source remains pending, and authorized retry ACKs without a duplicate append.
Evidence: C277_STREAM_SPOOL_TESTS.json with current component/helper hashes.

Consumer discovery/reclaim/trim metrics, validated repair replay, grace/global
metadata cleanup, runtime admission, real provider/IAM and deployment/load/
power-loss/retention acceptance remain open. No live service/flag enabled and no
complete G3 or overall gate claimed.

## 2026-11-16 — C277 v1.25 bounded own-pending/new consumer pass

Added route-indexed local resume before XREADGROUP of own pending, then new input
only when own pending is empty. Group creation is a separate explicit operation
with a required start ID; existing cursors are not reset. Valid source input is
partitioned by UTC hour and staged under row/input limits; invalid input uses the
guarded redacted DLQ. One call processes at most one archive batch plus bounded
quarantine work. No NOACK or blocking group read is used.

Source assignments are checked locally and in Redis before new planning.
Known local manifests resume unchanged. Foreign registered plans, conflicting
routes, resurrected completed pending IDs and initial trim gaps are surfaced
without reassignment or ACK. Redis 7 COUNT is reduced conservatively from the
producer's 64 KiB cap; arbitrary oversized raw writers are not claimed to have
a strict wire/decode bound. Admission/server limits still need deployment tests.

Combined integration suite PASS: 37 groups, including hour partition/own-pending
priority, crash after read or durable plan, mixed invalid binary DLQ and valid
archive, foreign-registration preservation and message/byte budget checks.
Evidence: C277_STREAM_SPOOL_TESTS.json with updated component/helper hashes.

Dead-consumer reclaim, registered-plan recovery, trim-loss metrics, repair replay,
grace/global metadata cleanup, CLI/runtime admission and provider/load/restore/
power-loss/retention acceptance remain open. No live service/flag was enabled;
no complete G3 or overall gate is claimed.

## 2026-11-16 — C277 v1.26 registered batch recovery

Added exact registered-batch recovery after loss of the local spool. Validate
canonical registration, route, integer schema version, ordered membership/root
and bound output path before object I/O. Active leases return busy. Recovery
prefers original checksum-verified Parquet; only HTTP 404 permits fetching all
original Stream members and exact regeneration under the original encoder.
Missing source, encoder drift, corrupt objects or changed identity fail safely.
The bounded consumer invokes this path for registered assignments without a
local plan; normal fenced verification/ACK/receipt processing remains mandatory.

Combined integration: 40 groups PASS using real Redis, SQLite/Arrow and HTTP S3
emulator. Cases cover intact source before upload, original archive after source
trim, active foreign lease, corrupt object, wrong route, altered key/member root
and boolean schema version rejected before object I/O. Evidence and helper
hashes: [C277_STREAM_SPOOL_TESTS.json](C277_STREAM_SPOOL_TESTS.json).

Dead-consumer discovery/reclaim, global Redis-state loss, initial trim-gap
accounting, repair replay, grace cleanup, runtime admission and continuous
deployment/provider/load/restore/retention acceptance remain open. No live flags
or services were enabled and no full G3 or overall gate is closed.

## 2026-11-16 - C277 v1.27 bounded pending reclaim

Added explicit idle PEL scan/claim with a bounded count and exclusive continuation
cursor. Atomic Lua checks source existence before XCLAIM JUSTID; missing source
IDs remain pending and are returned as diagnostics. No ACK, source deletion or
group reset occurs. Normal consumer processing retains batch membership and
lease/fencing protections. Idle is a scheduling criterion, not proof of death.

Combined integration: 42 groups PASS on real Redis/SQLite/Parquet and HTTP S3
emulator, including active pending exclusion, cursor continuation, retained
trimmed source and successful archive/ACK of intact reclaimed messages. Evidence:
C277_STREAM_SPOOL_TESTS.json with helper hashes. Scheduled sweep/idle policy,
missing-source accounting/repair, global Redis loss and deployment acceptance
remain open; no live service or flag enabled and no full gate closed.

## 2026-11-16 — C277 v1.28 durable reclaim cycle

Added run_cycle: one validated processing pass, then one reclaim page for the
next pass. SQLite stores route/consumer-scoped cursor and missing-source journal
in the same quota-bound FULL-durability transaction. Compare-and-set rejects
stale checkpoints; network calls occur outside that transaction. Missing IDs
contain no payload and remain pending, requiring later repair/lifecycle policy.

Corrected the previous reclaim implementation's work bound: XPENDING IDLE COUNT
can inspect many active entries before returning enough idle entries. The new
script obtains a bounded raw PEL page first, then filters idle time. Active
entries advance the explicit cursor; source check/claim remain atomic.

Combined integration PASS: 47 groups on real Redis/SQLite/Parquet and HTTP S3
emulator. Added reopen/cursor continuation, gap isolation/persistence, stale
checkpoint rollback, crash before/after checkpoint and validation-before-I/O.
See C277_STREAM_SPOOL_TESTS.json for current source/helper hashes. No full-static
or unrelated subsystem tests were rerun for these Python worker-only changes.

Host scheduler/cadence, idle policy/alerts, repair, global Redis loss, grace
cleanup, runtime admission, real provider/IAM, load/power-loss/restore/retention
and full checklist acceptance remain open. No live service or flag was enabled.

## 2026-11-16 — C277 v1.29 bounded Stream CLI

Added logging_stream_runner.py with explicit source/target route, spool quota,
finite cycle budget, reclaim threshold and DLQ bounds. Environment supplies
Redis URL/S3 endpoint and SDK credentials. URL query overrides are rejected;
connection timeouts, pool size and retries are bounded. Archive namespace is
derived from endpoint/bucket identity. A separate process lock prevents two
commands on the same spool without holding metadata locks during network I/O.

The command never creates/resets groups or deletes source/metadata. Structured
cycle counts omit raw payload, credentials, URLs and SDK messages. Operational
failure returns 1; retained missing-source/needs_recovery diagnostics return 2;
otherwise 0, without claiming the whole backlog drained. Groups must be
provisioned explicitly and scheduling remains an external deployment step.

Integration PASS: 51 groups, including real subprocess CLI upload/ACK/idle,
restart without reset, overlap lock, rejected URL overrides before spool creation,
missing group failure and durable missing-source attention across processes.
Redis is native; S3 is an HTTP emulator, not provider/IAM certification. Current
source/helper hashes are recorded in C277_STREAM_SPOOL_TESTS.json. CLI --help
also runs without optional worker packages. No live service/flag was enabled;
scheduling/alerts, repair, cleanup, runtime admission and full acceptance remain
open. No full G3 or overall gate is claimed.

## 2026-11-16 — C277 v1.30 immutable runner binding

Runner spools now bind to source route and a credential-free Redis endpoint/DB
hash before connecting. Changed source namespace, group, prefix, bucket/endpoint
or Redis identity fails before network I/O. Consumer names and credentials may
rotate. First adoption validates existing batch plans, reclaim cursors and gaps;
SQLite triggers prevent binding updates/deletion. Redis database URL syntax is
validated before filesystem changes. Binding does not detect data replacement
at an unchanged endpoint; generation policy and explicit migration remain needed.

Integration PASS: 54 groups on native Redis/SQLite/Parquet and HTTP S3 emulator.
Added real CLI route/endpoint drift rejection, credential-independent identity,
invalid database paths and compatible/incompatible historical plan adoption with
SQLite deletion protection. Missing-group and gap CLI fixtures now use separate
spools, preserving their intended error/attention paths under the new binding.
Current source/helper hashes: C277_STREAM_SPOOL_TESTS.json. No live endpoint,
service or flag changed; scheduler/alerts, repair, cleanup, runtime admission,
provider/IAM and full checklist acceptance remain open.

## 2026-11-16 — C277 v1.31 scheduled Linux deployment artifacts

Added deployment/log-worker service/timer, environment example and installation,
stop/upgrade/rollback runbook. The opt-in oneshot runs finite CLI cycles under a
dedicated account with private StateDirectory, strict filesystem protection and
example CPU/memory/runtime bounds. A monotonic timer schedules after completion;
attention/failure stays nonzero for host monitoring rather than being hidden.
No automatic group creation, state reset, cleanup, notifier or live install.

Native systemd-analyze verify PASS (252.39-1~deb12u2) in an ephemeral Debian
container. Verification used installed mode-0644 copies to avoid Windows bind
mount permissions; the final run produced no unit warnings. All service command
environment substitutions exist in the example. Artifact hashes and acceptance
limits: C277_STREAM_SYSTEMD_VALIDATION.json. No worker code changed, so the prior
54-group native Redis/SQLite/Parquet/HTTP S3 integration evidence remains current.

Target-host scheduling/reboot, resource limits under load, timeout/OOM/recovery,
credential/provider/IAM, alert delivery, journal retention and production rollout
remain unverified. No service/flag was installed or enabled; full checklist gates
remain open.

## 2026-11-16 — C277 v1.32 correlated worker status

Added invocation UUID, UTC observation timestamp and monotonic elapsed duration
to successful and failed runner records. Completed cycles also expose duration,
processing mode and receipt size; receipt size is not unique throughput because
replay/reconciliation may return existing receipts. Failures identify only a
fixed operational stage, preserving redaction of URLs/credentials/SDK text.

Native integration PASS: 54 groups with expanded real subprocess assertions for
same-run correlation, new UUID after restart, timestamps/durations, receipt size
and failure stages at configuration, overlap lock, binding and missing group.
Evidence hashes: C277_STREAM_SPOOL_TESTS.json. Worker protocol/ACK/lease/exit
semantics are unchanged; no unrelated subsystem/full-static rerun was needed.
No in-flight heartbeat or alert delivery is implemented by these fields. Host
process monitoring, SLO/alert thresholds, notifications and operational acceptance
remain open; no live service/flag changed and no full checklist gate closed.

## 2026-11-16 - C277 v1.33 registered missing-source repair

Cycles now attempt at most one registered repair batch after the ordinary
processing pass/reclaim checkpoint. Original archive-backed recovery performs
full route/content/membership verification and fenced ACK. A missing-source
diagnostic resolves only after its Redis pending entry is absent and a matching
local immutable ACK receipt proves original membership/route. Append-only
resolution records retain original diagnostics plus batch/receipt digest.
Unresolved queries and CLI attention counts exclude proven resolutions.

A separate durable compare-and-set repair cursor pages diagnostic IDs lexically,
advancing across unassigned/busy pages. This prevents an unassigned prefix from
permanently starving registered batches. Failure retains retryable diagnostics;
crash after ACK before resolution reconciles on retry. One cycle may process
one ordinary batch plus at most one repair batch; remaining work may need later
cycles. Missing/corrupt evidence and global Redis loss are not fabricated away.

Integration PASS: 59 groups on native Redis/SQLite/Parquet and HTTP S3 emulator.
New evidence covers full trimmed-source repair, post-ACK crash/reopen, retained
raw diagnostics and immutable resolutions, wrong-membership receipt rejection,
corrupt archive preserving pending/gaps and durable pagination past unassigned
source. Current hashes: C277_STREAM_SPOOL_TESTS.json. The unchanged systemd
artifacts retain their separate syntax-only evidence. No live service/flag
changed; raw repair/global-state recovery, cleanup, runtime admission and
production/provider/load/restore/alert acceptance remain open. No full gate closed.

## 2026-11-16 - C277 v1.34 verified local file cleanup

Added explicit single-batch cleanup with default dry-run. It requires an immutable
ACK receipt, Redis-server-time grace, fresh full original Parquet/companion
manifest verification, and locked local path/hash/typed-content verification.
Apply unlinks only the eligible Parquet and fsyncs the directory on POSIX.
SQLite membership/fingerprints/receipt/repair evidence and all Redis/S3 data remain
unchanged. No batch discovery, runner/timer integration or metadata GC yet.

Native integration PASS: 63 groups with HTTP S3 emulator. New cases verify fresh
ACK grace (real server time), dry-run and apply (server clock advanced in a test
adapter), corrupt remote/manifest/local retention, byte-identical SQLite after
apply, unchanged Redis source/pending/archive, offline receipt replay, repeated
absent cleanup and unacked/wrong-route/invalid-limit rejection before remote I/O.
Current product hashes: C277_STREAM_SPOOL_TESTS.json. The report's not_covered
label now distinguishes scheduled cleanup/metadata lifecycle from this tested
single-batch primitive; this label-only correction did not rerun product tests.
No production file, source data, service or flag changed. Actual provider/IAM,
power-loss/restore, long-term metadata growth and full checklist acceptance
remain open. No full G3 or overall gate is closed.

## 2026-11-16 - C277 v1.35 bounded cleanup discovery and CLI

Added indexed exact-route acknowledged batch discovery with exclusive UUID
cursor and 1-100 batch limit. cleanup_page independently verifies each selected
batch using the existing grace/archive/manifest/local-file protocol. Failure
retains the file, reports only fixed error code/type and permits later batches
to proceed. Results include next cursor, per-batch status and eligible/removed
bytes. Cursor is explicit, not a frozen snapshot or proof of removal; callers
retain failure IDs and wrap/retry in later sweeps. Metadata remains retained.

Runner --cleanup is mutually exclusive with --cycles, requires explicit grace
and defaults dry-run. --cleanup-apply is required for unlinking. The command uses
the same binding/process lock/connection settings but does not read/claim/ACK
Stream input. A single correlated JSON page is emitted; any failed batch returns
exit 1. The processing timer remains unchanged and does not enable cleanup.

Integration PASS: 66 groups on native Redis/SQLite/Parquet and HTTP S3 emulator,
including exclusive cursor/route isolation, corruption failure retaining its copy
while a later verified copy is removed, real CLI dry-run/apply retaining young
files, missing-grace validation and unchanged source/pending. Product hashes:
C277_STREAM_SPOOL_TESTS.json. No unrelated subsystem/full-static rerun or live
service/flag changes. Automated cleanup scheduling, metadata lifecycle, actual
provider/IAM, retention/restore/load and full checklist acceptance remain open.

## 2026-11-16 - C277 v1.36 read-only worker health evaluator

Added a standard-library JSONL health CLI with explicit stale/cycle/busy/future
clock thresholds, bounded input and redacted fail-closed errors. Fixed reason
codes cover missing processing status, stale/future time, latest failure, recovery
attention, slow cycle and sustained busy. Successful cleanup cannot refresh
processing health; exact duplicates cannot inflate a busy streak, and conflicting
duplicates fail validation. It reads one ordered single-service capture and
delivers no notifications. Host collection/process monitoring remains required.

Validation: 12 rule/reader/CLI tests PASS, including bounds, malformed secret
redaction, duplicate behavior, cleanup freshness isolation and exit codes.
Native Redis/SQLite/Parquet/HTTP S3 integration now PASS: 67 groups, with health
evaluation of real healthy and missing-source CLI output. Evidence/hashes:
C277_STREAM_HEALTH_TESTS.json and C277_STREAM_SPOOL_TESTS.json. No worker ACK,
cleanup, lease or service configuration changed. Collection scheduling, alert
delivery, accepted SLO/thresholds and production acceptance remain open; no live
service/flag enabled and no complete G4/G5 or overall gate closed.

## 2026-11-16 - C277 v1.37 bounded journal monitor

Added a combined standard-library journal collector and in-memory health check.
Explicit unit/identifier/lookback select journalctl without a shell. A bounded
reader caps retained output at 8 MiB, process timeout/termination are bounded,
stderr is discarded and raw capture is not persisted or echoed. Invalid
thresholds are rejected before spawning. Collection failure, timeout, oversize
and invalid JSON fail closed; empty input is an alert rather than healthy.

Validation PASS: 7 collector tests using real subprocesses for success/failure,
timeout and oversized output, plus selection validation and evaluation/redaction.
12 health tests PASS after extracting the shared bounded parser. Native worker
integration rerun PASS: 67 groups with current helper hashes. Isolated Debian
journalctl validation returned NO_PROCESSING_STATUS and exit 2, explicitly
asserted by the container shell; owned container was removed. Evidence:
C277_STREAM_MONITOR_TESTS.json, C277_STREAM_HEALTH_TESTS.json and
C277_STREAM_SPOOL_TESTS.json. Linux validation used an empty journal and does not
certify target-host permissions or collection of actual service output.

Monitor service scheduling, host journal access/retention, alert delivery,
accepted thresholds, provider/runtime/load/restore and full checklist acceptance
remain open. No live service, notification or flag was installed or sent.

## 2026-11-16 - C277 v1.38 separate monitor schedule artifacts

Added opt-in monitor systemd service/timer, separate example environment and
installation/stop/acceptance runbook. A dedicated account with journal-read
supplementary group runs the bounded collector in a private network with
read-only system protection and explicit runtime/CPU/memory budgets. It does
not load worker credentials. Distinct syslog identity avoids self-refreshing
worker health; exit 1/2 remain failures for external monitoring integration.

Native systemd-analyze verify PASS: all four worker/monitor units together using
mode-0644 installed copies, version 252.39-1~deb12u2, exit 0 with no unit warnings.
Monitor environment substitutions and separated identities/credential environment
were checked. Evidence hashes: C277_STREAM_MONITOR_SYSTEMD_VALIDATION.json.
Worker/health/collector code unchanged, so prior 67 native integration groups and
12+7 health/collector test evidence remain current without redundant reruns.
No service/notification/flag was installed or enabled. Host journal ACL/group,
timer/reboot/resource behavior, alert delivery and production acceptance remain
open; no full G4/G5 or overall gate is closed.

## 2026-11-16 - C277 v1.39 durable start intent replay

Runtime audit found startStage in resource_rpc.ts still charges stamina and
writes player_stage_runs through Storage, and awardStageProgression in
progression_rpc.ts still commits profile/heroes/inventory/run through Storage.
Neither uses match_session yet. Existing start retry checks current active run
after profile/config reads; settlement uses run receipts with bounded profile
history. This is not full G1/G2 cutover or authoritative snapshot settlement.

Added the necessary SQL start lookup before snapshot/config recomputation.
session_start_result binds owner/scope/request to a bounded canonical intent
hash; start_session_command serializes first creation and replays the original
start view when a competing planner computed newer state. Bound identity,
snapshot/rules and start/expiry times are immutable. Legacy unbound requests
cannot be adopted silently. Only a hash is added; no second snapshot copy is
stored. Start replay does not reopen a settled/expired session or grant rewards.

Disposable PostgreSQL integration PASS: 74 groups, including 12 concurrent intent
starts, pre-snapshot lookup, intent/scope/legacy conflicts, config-drift and
post-settlement replay, mutation guard and migration rerun with existing bound
rows. Existing economy/profile/inventory/mail/rollback checks also pass. Evidence
with current migration/test hashes: C277_ECONOMY_SQL_TESTS.json. The fixture used
a new random database on ttl-c277-test-pg and dropped only that owned database.

Next runtime work remains: combine campaign start cost/run/session and settlement
assets/run/session/receipt in the same transaction, lookup before randomness,
validate immutable snapshot/catalog/rule and client intent, then integrate
client durable IDs and per-mode shadow telemetry. No TypeScript/client files,
live schema/flag/service or production data changed in this increment. Full
writer/mode, latency/load and operational acceptance gates remain open.

## 2026-11-16 - C277 v1.40 atomic profile-backed start

Added 277_match_profile.sql after economy/sessions/Storage bridge/profile commands.
Trusted start_profile_session combines intent-bound session creation, profile
cost/ledger/receipt and active run projection in one SQL transaction. Run UUID
binds snapshot/activity/response and cannot be reused across new bound intents.
Stage/difficulty bind command; run projection receives durable match ID and DB
expiry. Existing-run CAS and active-run checks fail closed; committed retries
return the exact response before stale plan/version checks. No Redis/S3 call.

Disposable PostgreSQL integration PASS: 81 groups. New cases cover forced run
insert failure rolling back session/profile/cost/ledger/receipt, 12 concurrent
starts with one charge/session, run identity/DB expiry, stale-version replay,
changed intent/active run/CAS rejection and settled run UUID reuse rollback.
Profile-before-run locking matches the existing bridge; a separate fresh-scope
profile CAS fault proves newly created session and start cost both roll back.
Initial fixture owner overlapped an existing mail test scope; it was isolated
without weakening assertions. Final whole economy/profile/mail suite passes
with current migration/test hashes in C277_ECONOMY_SQL_TESTS.json.

No TypeScript/client RPC or live schema/flag changed. Runtime start integration,
atomic profile-backed settlement, per-mode snapshot/sanity, client durable IDs
and full G1/G2/operational acceptance remain open. The test used and removed only
a new owned random database, leaving developer databases intact.

## 2026-11-16 - C277 v1.41 atomic profile-backed settlement

Added pre-planning profile_settlement_result and trusted settle_profile_session.
Settlement binds owner/scope/report to the durable session, validates original
run/match/stage/difficulty/DB expiry and cleared activity, then commits profile,
hero/inventory/run/metadata bundle, ledger, receipt and terminal session together.
Committed retries return the original response before stale versions or changed
server reward plans are considered. Session stores only compact operation/hash
reference; full response remains in one profile receipt. Rejected settlement
rejects any ledger asset mutation with operation-date partition filtering.

Profile-backed starts are marked explicitly and snapshot stage/difficulty derive
from validated intent. The marker cannot be cleared; generic balance-only
settlement rejects marked sessions. Migration classifies older starts only from
matching durable successful profile receipts and preserves snapshots/terminal
results. Inconsistent historical terminal state fails closed for manual review.

Disposable PostgreSQL integration PASS: 89 groups. Added terminal-state fault
rolling back all profile/hero/item/run/ledger/receipt writes, 16 concurrent
settlements with one three-asset reward, pre-planning lookup and replay before
new reward inputs, report/scope/snapshot validation, compact receipt hash tamper,
rejected reward rollback then zero-reward rejected settlement, real DB expiry
and expiry sweep, generic-path/marker protection and migration reclassification
without rewriting snapshot/status/results. Evidence with current migration/test
hashes: C277_ECONOMY_SQL_TESTS.json. Only new owned random databases were used
and removed; no developer/live schema or data changed.

Runtime RPC/client adapters, authoritative per-mode snapshot/reward/sanity rules,
client durable IDs, shadow telemetry, producer bridge and operational/load/restore
acceptance remain open. No TypeScript or client code/flag was changed; no full
G1/G2 or overall checklist gate is closed.

## 2026-11-16 - C277 v1.42 Nakama match transport bridge

Added flag-gated trusted runtime helpers in resource_rpc.ts for campaign intent
validation/scope, pre-planning receipt lookup and parameterized SQL bundles.
Match flag requires economy/authenticated character context. Catalog version
uses the actual string protocol. Settlement resolves durable run identity and
snapshot independently of current Storage projection and binds strict report
facts. Fixed error codes redact SQL text. No production grant RPC is registered;
existing campaign handlers are not routed through these helpers yet.

Real isolated Nakama 3.24.2/PostgreSQL integration PASS: 49 groups. Fixture RPCs
use explicit server-owned plans and test 12 concurrent starts with one cost,
12 concurrent settlements with one reward, replay after active-run projection
deletion, intent/report conflict, invalid numeric input and disabled/dependency/
character-scope gates. Existing economy/mail/weekly regressions pass. No campaign
planner, feature-mail planning or event-service validation is inferred. Current
compiled module/migration hashes: C277_NAKAMA_BRIDGE_TESTS.json.

Build/packaging PASS; default full-static PASS after build, including 128 Python
discovery tests and 150 tower cases. Updated artifact/log hashes:
C277_STATIC_ACCEPTANCE.json. Log uses Windows PowerShell UTF-16 encoding.
Optional SQL environment-gated scripts were not rerun by default static. The
89-group SQL bundle evidence remains current. No live flag/schema/service or
client changed.

Remaining: campaign handler routing through complete authoritative snapshot/
reward/feature-mail planners, client durable protocol and per-mode shadow
telemetry. Transport flag alone does not enable those handlers. Full writer/mode,
provider/load/mobile/restore/observation/retention acceptance remains open; no
full G1/G2/G5 or overall gate is closed.

## 2026-11-16 - C277 v1.43 campaign reward/grading snapshot block

Added a detached versioned reward-rule compiler using existing sweepRewardTable
and publication grade/probability validation. All five grade tables are resolved
without RNG or writes; explicit EXP/time bounds, training/boss identity and ticket
probabilities/rate are retained. Arc/talisman reads are cached across grades with
row limits. Raw/expanded loot and UTF-8 serialized block are bounded. Only grant
fields remain; unknown persisted fields reject. Pure grade/ticket consumers do
not read current config. This is not the full hero/combat/item/progression block.

Node integration: 11 groups PASS using production shared helpers, including
legend fragments/gold/grade quantities, cached reads, config/run detachment,
strict grade/ticket boundaries, JSONB key ordering, byte arrays/typed views via
the shared decoder, invalid/bounded input, UTF-8 sizing and unexpected query
rejection. Native Nakama initially exposed SQL JSONB byte-array representation;
the compiler now uses parseJsonb, with dedicated regression assertions. Fixture
diagnostics also use UTF-8 output on Windows. No assertions were weakened.

Final real Nakama 3.24.2/PostgreSQL integration PASS: 51 groups, including native
compiler/JSONB roundtrip and unchanged old rule decisions after SQL gold reward
changes; a newly compiled block sees the new value. Build/packaging and default
full-static PASS after the final fix: 128 Python tests, 150 tower cases plus the
11-group compiler check added to the static runner. Product/test/log hashes:
C277_CAMPAIGN_REWARD_SNAPSHOT_TESTS.json, C277_NAKAMA_BRIDGE_TESTS.json and
C277_STATIC_ACCEPTANCE.json. Existing 89-group SQL evidence remains current.

No live flag, schema, service or client changed. Full authoritative combat/hero/
item-definition/progression snapshot, handler routing, feature-mail planning,
client protocol and shadow telemetry remain open. Actual SQL wire limits for
out-of-contract JSON, load/SLO and production acceptance are not proven by these
fixtures. No full G1/G2/G5 or overall checklist gate is closed.

## 2026-11-17 - C277 v1.57 pure combat progression transition

Added normalized version-1 combat state (level, EXP, earned choices) and a pure
transition for server-authorized EXP/direct-level awards. Positive direct levels
take precedence over EXP and reset partial EXP, exactly as Player's actual kill
callback. Every gained level earns one potential card choice; cap discards EXP.
The implementation avoids unsafe intermediate addition and bounds work by cap,
not award magnitude. Invalid/unnormalized states and awards reject; inputs are
not mutated and outputs are detached. No RNG, external reads or writes occur.

Validation PASS: 7 kernel groups, including exact thresholds, direct precedence,
MAX_SAFE_INTEGER awards, invalid shapes/states, split-EXP invariance and purity.
Generated 595 valid boundary cases and applied them through actual Godot
Player._on_enemy_killed with a real Enemy instance. Godot PASS: 1350 checks,
including exact state and emitted level-up signal counts (choice budget).
Native Nakama PASS: 72 groups; fixture reads owned stored session rules and
calculates the same states after current config drift, without changing profile.
Fixture-supplied state/award is test-only and is never persisted or granted.

Server build/packaging, full-static (128 Python tests/150 tower cases), client
static, C269 allocation (2122) and optional local start-plan regression pass.
Evidence: C277_COMBAT_PROGRESSION_TESTS.json and
C277_COMBAT_PROGRESSION_PARITY.json plus current native/static/compiler hashes.
Client production runtime is unchanged this turn; only parity tests were added.

This kernel does not authorize EXP or create offers. Durable sequence/CAS/
idempotency/expiry, server-validated match/wave award sources, skill/support
choice validation, actual RPC/client routing, envelope and all broader gates
remain open. No live config/schema/flags/services were changed.

## 2026-11-17 - C277 v1.56 server-owned in-run EXP curve

Audit found combat level/EXP in Player were local constants, separate from
persistent hero/account leveling. Added progression.combat_leveling server seed
and validator, preserving cap 50 and every historical threshold (including
level-20 threshold 1900 and round-half-up growth after level 19). Allocation
tooling now consumes the same server table rather than a duplicate formula.
Client admission requires valid rules; Player freezes a deep copy at setup,
uses it for EXP/direct levels/cap/resume, and has no local formula/table fallback.
Missing config blocks progression/setup; active thresholds survive config edits.

Campaign snapshot v2 captures the rule in its existing SQL statement and uses
campaign-v2 identity. The stored reader continues to accept v1 without inventing
missing rules. Persistent levels/stat growth, current curve values and card
selection behavior are unchanged. C153 contract/client registry/index updated;
C178/C278 work preserved. No live config/schema/flags were published or migrated.

Validation PASS: 11 coherent snapshot groups plus 62 other compiler groups;
native Nakama 71 groups with v2 rule persisted and read back; server build and
full-static (128 Python tests/150 tower cases), client static. Godot runtime:
160 rule/Player checks, all 70 stages/210 modes/4155 wave clears through 69324
kill callbacks, and 3 C240 scenes (shared/element/additive). Initial C153 runtime
failure was its stale 60-stage aggregate assertion; updated to the existing
70-stage catalog while preserving per-wave checks and original 50-stage checks.

Evidence: C277_COMBAT_LEVELING_TESTS.json and current component/native/static
reports. This is isolated seed/fixture proof, not live client bootstrap acceptance.
Publish additive combat_leveling server config before deploying this client;
the current live config was not modified. C277 per-run response wiring is still
pending, so current Player captures authenticated DataRegistry rules at setup.
Authoritative choices/buffs, durable progression updates, envelope, actual
handler/client routing and broad operational/writer gates remain open.

## 2026-11-17 - C277 v1.55 stored full-snapshot admission

Added detached full snapshot reader with exact root schema/version, aggregate
and child budgets. It validates all compiled blocks and cross-binds Storage
versions, hero/law profile/account levels, owned root maps, run/route/content,
arc, base EXP, minimum time and release-derived rule identity. Equipment v2 is
required for a full v1 snapshot. No current config, SQL, Storage or unseeded RNG
is used by the reader; invalid/partial/mixed data fails closed without repair.

Compiler returns an admitted full snapshot; start admits it before SQL and
checks the DB rule identity argument. Settlement still performs scoped report/
receipt lookup first and fully admits only a new settlement plan. A saved result
does not rerun the full reader, preserving replay-before-planning behavior.
Unversioned foundation/fixture compatibility paths remain explicitly limited.

Validation PASS: 9 coherent snapshot groups plus 62 existing compiler groups,
including binary/key-order readback, mixed/partial schemas, source/route/EXP/
time/release conflicts, start rejection before SQL and receipt-first settlement.
Native Nakama PASS: 71 groups, including stored full JSONB tamper rejection and
a fresh fixture owner using coherent snapshot -> atomic start -> exact receipt
retry -> immutable session readback -> full admission. This is an explicit
isolated server-plan fixture, not actual campaign handler cutover.

Build/packaging, C269 allocation (2122 checks), optional local start-plan fixture
and full-static PASS (128 Python tests/150 tower cases). Source/artifact hashes
are recorded in current component/native/static reports. No live flags/schema/
services or client code changed. In-match progression, authoritative envelope,
actual handlers/client and all remaining writer/operational gates remain open.

## 2026-11-17 - C277 v1.54 coherent campaign source capture

Added economyCampaignSnapshot wrapping the existing loadout SELECT inside one
materialized PostgreSQL statement with stage/difficulty/waves, enemy framework/
state, arc/talisman catalogs and the active reward release. Singleton/sentinel
limits, 100 waves, 512 talismans and a 2-MiB SQL transport budget apply; inner
loadout retains 256 KiB and the composed output is capped at 1 MiB. Enemy
framework/state/client-admitted content must agree. Existing C269 and reward
compilers operate only on captured rows. Reward compiler now accepts explicit
validated release rules, preserving old callers. Start cost/base EXP/time and
release identity are retained; no grants, profile writes or live-config rereads.

Validation PASS: 5 coherent snapshot groups plus 62 existing compiler groups.
Native Nakama PASS: 69 groups, including one SQL call for combined sources,
deterministic compile without profile mutation, changed wave/gold/release seen
by the next snapshot and old wave block readback remaining stable. Source setup
is explicit isolated fixture data, not actual campaign handler routing. First
native attempt failed module parsing due to JSON quoting in fixture SQL; fixed
by parameter binding. Runner now checks generated JS before containers and
stops health polling if Nakama has exited. No assertions were relaxed.

Build/packaging, C269 allocation (2122 checks), optional local start-plan fixture
and full-static PASS (128 Python tests, 150 tower cases). The loadout fixture
was extracted for reuse; current fixture/source hashes are retained by
C277_CAMPAIGN_SNAPSHOT_TESTS.json and static/native evidence. Backend/runtime
helpers remain behind their existing admission flow; no production RPC routing,
live schema/flags or client code changed.

Complete in-match progression, envelope verdicts, actual campaign/client
integration, all remaining writers and operational/retention/load acceptance
remain open. This component does not close an overall gate or certify latency
at target CCU. Historical partial-acceptance statements remain scoped to their
recorded version; current behavior/evidence is described here.

## 2026-11-17 - C277 v1.53 frozen campaign wave inputs

Added wave input compiler/reader using the existing C269 campaign resolver and
shared run-derived seed. The previous seed algorithm is unchanged and covered
by an equivalence test. Snapshot captures authored document and referenced
species/skills/templates, retaining native defaults and selected presentation
binding reference closure. It excludes unrelated catalog entries, is detached
and bounded to 1 MiB/200000 nodes/depth 16 plus C269 limits. Stored read resolves
only frozen data and checks identity/seed/count/EXP; no current config or
unseeded RNG is consulted. Start binds optional wave input to run/route/content
version/base EXP before SQL. No damage verdict or grant policy changed.

Validation PASS: 8 wave groups (difficulty/progression, seed parity, binary and
key-order JSONB, mutation, templates/native references and start admission),
all five existing compiler suites, build/packaging and full-static: 128 Python
tests/150 tower cases. Native Nakama PASS: 67 groups, including actual C269
wave resolve/JSONB readback and old catalog stability after source mutation.
Native wave source is an explicit isolated fixture, not actual campaign routing.

Additional C269 allocation regression PASS: 2122 checks. Optional start-plan
regression initially lacked the current persistent-leveling helper/config in
its sandbox. It now loads the real helper with explicit seed-leveling data and
stage/account level, preserving capability/debit/replay assertions; PASS using
the existing local tmp/c269 artifacts. That optional proof is fixture-scoped,
not independent CI or production evidence. Hashes recorded in
C277_STAGE_PLAN_REGRESSION.json and C277_CAMPAIGN_WAVE_INPUT_TESTS.json.

Wave/reward and loadout still need one coherent source capture, then complete
in-match progression, envelope and actual campaign/client integration. No live
flags/schema/services or client files changed and no overall gate is closed.

## 2026-11-17 - C277 v1.52 law inputs and SQL transport budget

Resumed the interrupted v1.52 work and completed loadout v3. The same SQL
statement captures authoritative relational Pháp Tắc config/levels. Existing
thanLuanConfig and thanLuanBattleSnapshot run over captured rows; only selected
level/aura and three reductions are retained, alongside profile version, level
and state revision. Locked users have null active input. Missing/zero state
after unlock rejects for server reconciliation; the compiler does not mutate
profile state. Runtime start binds profile version and account level.

Catalog construction is materialized and octet_length checked in PostgreSQL.
Over 256 KiB returns null catalog plus a boolean limit flag; runtime rejects
before decode and also retains its own admission check. This bounds result
transport, not PostgreSQL construction memory/CPU or a production latency SLO.

Validation PASS: 13 loadout groups, 7 combat-rule, 12 equipment, 11 hero and
11 reward groups. Native Nakama PASS: 65 groups, including relational locked/
active law snapshots, original snapshot readback after config change, start
persisting law input and oversized catalog returning null/limit on the real
wire. Build/packaging and full-static PASS: 128 Python tests/150 tower cases.
Initial attempts stopped because Docker Engine was offline after pause; Docker
Desktop was started and both suites reran successfully. No assertions were
relaxed and no developer/live schema, flags or player data were migrated.

Evidence: C277_CAMPAIGN_LOADOUT_INPUT_TESTS.json,
C277_NAKAMA_BRIDGE_TESTS.json and C277_STATIC_ACCEPTANCE.json with current
artifact hashes. C178 source behavior remains unchanged. Wave/reward and
in-match progression assembly, actual campaign/client routing, mode envelopes,
load/mobile/shadow/retention and other full-checklist gates remain open.

## 2026-11-16 - C277 v1.51 root/combat catalog consistency

Loadout v2 captures root masters/manual levels/shared templates and speed/
element combat config in the same PostgreSQL statement as hero/equipment/skills.
The actual srOverlayProgression runs against captured rows through the read-only
facade. No live query occurs during overlay/compilation. Root/template limits
use sentinel rows; malformed/missing/oversized sources reject. Explicit player
root levels must exist in the captured amplification map rather than silently
becoming zero. The aggregate catalog remains bounded to 256 KiB after driver
return; SQL wire-size bounding and production load acceptance remain separate.

Component PASS: 9 loadout groups including real manual/template overlay,
master multiplier, profile root admission and source limits. Native Nakama PASS:
63 groups, including actual root tables seeded from the repository, one SQL call
per loadout, dynamic template/master update, old combat block JSONB readback and
profile-backed start persisting equipment v2/root combat blocks in an immutable
session. Start fixture now uses the assembled loadout; it still supplies explicit
test plans rather than actual campaign reward/envelope planners.

Build/packaging and full-static PASS: 128 Python tests, 150 tower cases and all
five compiler suites (9/7/12/11/11). Current hashes are retained in the component,
native and static reports. The controlled planner replay regression from v1.50
also passes in this native run. No live flag/schema/service or client code changed.
Wave/reward/Thần Luân/progression assembly, actual handlers/client, shadow
telemetry and broad operational/writer gates remain open.

## 2026-11-16 - C277 v1.50 feature planner replay race

Found a reproducible race matching the prior generic contention symptom:
featurePrepareWriteBatch can observe a newly committed profile after Begin's
receipt lookup and throw FEATURE_PROFILE_CONFLICT before SQL reaches its replay
lookup. The adapter now rechecks the same scoped operation on that conflict and
returns an existing receipt. No receipt still fails CAS; changed command still
conflicts. The feature conflict maps to PROFILE_VERSION_CONFLICT rather than a
generic unavailable response. No grants are recomputed or committed on replay.

Node tests PASS: matching winner receipt, absent receipt, changed command and
wrong scope. A negative control removes only the new branch from the actual
compiled function and proves the same planner conflict throws without the fix.
Native Nakama PASS: 60 groups, including controlled legacy/character schedules
where the winner commits inside the loser's planner Storage read. Both return
identical receipts; loser SQL commits are zero; ledger count/delta is 1:2.
Initial controlled test placement ran after snapshot-fixture inventory overwrite
and correctly failed projection consistency; it was moved before that deliberate
corruption, preserving every assertion. Build/packaging and compiler suites pass.
Full-static completed with exit 0: 128 Python tests, 150 tower cases and all
five compiler suites. Current evidence: C277_PLANNER_REPLAY_TESTS.json and
C277_STATIC_ACCEPTANCE.json (v1.50 log and current hashes).

This demonstrates the repaired race, not forensic certainty about the exact
internal exception in the old generic error log. The historical observation and
both old log hashes are retained with that limitation. Overall writer coverage,
load/restore/production and all broader gates remain open; no live flag changed.

## 2026-11-16 - C277 v1.49 consistent loadout catalog

Added one-statement PostgreSQL catalog capture for selected hero, equipped
talisman, union of exact skill IDs and minimal leveling/durability config.
Singleton and skill row limits plus a 256-KiB catalog budget reject oversized
sources. Existing compilers run through a read-only facade with no live-query
fallback. This removes mixed hero/equipment catalog reads; Storage source CAS
is retained. It does not yet make wave/reward/root/Thần Luân content coherent.

Component PASS: 6 loadout groups, including a skill shared by hero/equipment,
binary JSONB, empty equipment and malformed/oversized sources. Native rerun
PASS: 58 groups; actual Goja/Postgres loadout path reports exactly one SQL call
and returns current hero/equipment definitions with bound source versions.
Build/packaging and full-static PASS: 128 Python tests, 150 tower cases and all
five compiler suites (6/7/12/11/11). Artifact hashes match the current worktree.

Initial native run failed BEFORE the new loadout test in existing weekly/mail
cross-endpoint contention: one mail request returned ECONOMY_UNAVAILABLE. The
separate rerun kept every assertion and passed, but the root cause is unknown.
Do not treat the rerun as proof the intermittent failure is fixed. Both log
hashes and the open observation are retained in
C277_NATIVE_RETRY_OBSERVATION.json; this remains follow-up work for broad G1/G5
acceptance. No overall gate is closed or live flag/schema/service changed.

## 2026-11-16 - C277 v1.48 combat rule inputs

Added pure compiler/reader for prepared server progression after spirit-root
overlay. The detached block retains the complete five-element matrix, root
amplification maps, affinity resistance/modifier/equipment cap and current speed
unit contract. Raw seed without root_levels rejects; scoring rules, legacy tier
fallback and unused defense_divisor are excluded. No damage formula is copied
or changed. Start validates an optional combat_rules block before SQL, preserving
it when hero/equipment blocks are also attached.

Component suite PASS: 7 groups using the actual srOverlayProgression function
and seed root/catalog fixtures behind a read-only SQL mock; includes missing
overlay, malformed units/matrix/root maps, stored schema, JSONB key order/bytes,
detached mutation and start admission. Native Nakama PASS: 57 groups, including
compiler and stored-reader SQL JSONB roundtrip with explicit prepared-root DB
fixture, plus catalog mutation proving the old block remains unchanged. This
does not certify a native full spirit-root catalog/overlay assembly. Runtime
module hashes match the build; all other three compiler suites pass (12/11/11).
Full-static completed with exit 0: 128 Python tests and 150 tower cases, including
all four compiler suites. C277_STATIC_ACCEPTANCE.json references the completed
v1.48 log and current artifact hashes; component evidence is recorded in
C277_CAMPAIGN_COMBAT_RULE_TESTS.json.

Coherent content revision, complete assembly, Thần Luân/progression policies,
mode envelopes, actual handler/client routing and shadow telemetry remain open.
No live flags/schema/services or client files changed; no overall gate closed.

## 2026-11-16 - C277 v1.47 equipment skill snapshot

Equipment compiler now emits version 2 with exactly the selected talisman skill
definition, using the same bounded query, gameplay field projection and schema
validator as hero skills. It retains fixed skill element independently from the
item element. Missing/duplicate/wrong-ID skill definitions and malformed level
arrays reject. Description fields are excluded. Existing v1 blocks remain
readable without importing new config or inventing missing skill definitions.

Component PASS: 12 equipment groups, 11 hero groups and 11 reward groups.
Native Nakama PASS: 56 groups, including stored equipment v2 JSONB roundtrip
and skill/catalog mutation proving old snapshot stability while a fresh compile
observes the change. Runtime build and packaging passed. Full-static completed
with exit 0: 128 Python tests, 150 tower cases and all three compiler suites.
C277_STATIC_ACCEPTANCE.json references the v1.47 log and current artifact hashes.
No damage formula,
live flag/schema/service or client code changed. Complete combat/progression
assembly, handler/client routing and all overall gates remain open.

## 2026-11-16 - C277 v1.46 owned equipment inputs

Added bounded equipment compiler/reader for a server-owned inventory Storage
object. It rejects multiple equipped items, duplicate instances, invalid owner/
scope/version and malformed item/cap/durability/stat inputs. Only the selected
talisman catalog row and the talisman_system config subtree are queried, both
with LIMIT 2. The detached block excludes descriptions, prices and crafting/
store metadata; inventory_version is bound by the runtime start transport.

The real seed has no talisman_system.durability_tiers. This is retained as null,
not filled from combat_power scoring tiers. Optional stats and instance skill/
use overrides are explicit null when absent; present overrides must match the
catalog. No stat aggregation, damage computation, RNG or mutation is performed
by the compiler. Full combat rules and talisman skill definitions remain open.

Equipment component suite PASS: 9 groups using the real seed catalogs, binary
JSONB roundtrip, immutable copies, invalid loadout/schema cases and source
version binding before SQL. Disposable native Nakama suite PASS: 55 groups,
including real Storage read, SQL JSONB bytes, stored block readback and old
snapshot stability after catalog mutation. Runtime module hashes match the
current build. Equipment report: C277_CAMPAIGN_EQUIPMENT_INPUT_TESTS.json.
Full-static then completed with exit 0: 128 Python tests, 150 tower cases and
all three input/compiler suites (9 equipment, 11 hero, 11 reward groups).
C277_STATIC_ACCEPTANCE.json records the v1.46 log and current artifact hashes.
No live flags/services/schema or client files changed. Handler/planner cutover,
full snapshot assembly and all overall gates remain open.

## 2026-11-16 - C277 v1.45 owned hero and skill inputs

Added a bounded, detached server-side hero/skill input compiler. It requires
explicit ownership, reads the selected hero and exact skill pool, includes the
neutral basic attack when configured, and retains source versions and leveling
rules. It excludes profile identity/resources, descriptions and cached hero
attributes. Stored JSONB can be read without consulting current configuration;
native driver byte values use the shared decoder. No combat formula or reward
grant is introduced by this compiler.

Start binds the selected hero and profile/hero source versions to the command
and snapshot. Settlement rejects a different hero before reward planning or
receipt lookup, including direct SQL requests against a started session. The
Nakama fixture now starts from real server-owned hero inputs; catalog mutation
does not alter an existing snapshot.

Validation PASS: 93 disposable PostgreSQL groups, 54 native Nakama groups,
11 hero-input groups and 11 reward-snapshot groups. Full-static completed with
exit 0, 128 Python tests and 150 tower cases. Runtime build/packaging passed.
Report source/artifact hashes were checked against the current worktree;
C277_STATIC_ACCEPTANCE.json now references the completed v1.45 log and current
artifacts. Evidence: C277_ECONOMY_SQL_TESTS.json,
C277_NAKAMA_BRIDGE_TESTS.json, C277_CAMPAIGN_HERO_INPUT_TESTS.json,
C277_CAMPAIGN_REWARD_SNAPSHOT_TESTS.json and C277_STATIC_ACCEPTANCE.json.

Equipment and complete combat/progression snapshot assembly, actual campaign
handler/client routing, mode-specific sanity and shadow telemetry remain open.
Native fixture transport is not evidence of production handler cutover. No live
flag/schema/service is changed; no overall G0–G5 gate is closed.

## 2026-11-16 - C277 v1.44 snapshot source consistency

Audit of hero/equipment inputs identified a start race: snapshot reads can become
stale before profile/session commit. Added source_versions for exact hero and
inventory Storage versions. New Nakama start commit requires the block; SQL
validates/locks sources before profile/run in bridge order, using character keys
derived from the imported scope. Missing/changed sources reject before creating
a session or charging cost. Committed intent replay still precedes stale source
checks. Tokens are retained in the immutable snapshot without extra data copies.
Older direct SQL foundation calls without tokens remain compatibility-only, not
sufficient evidence for complete mode snapshot cutover.

Validation PASS: 92 disposable PostgreSQL groups, including missing/changed/
invalid sources with no cost, replay after later source change and character
key selection rejecting matching legacy decoys. Real Nakama suite PASS: 51
groups with start fixture using versions from one real Storage read. Build and
full-static PASS after change: 128 Python tests/150 tower cases plus 11 compiler
groups. Current hashes: C277_ECONOMY_SQL_TESTS.json, C277_NAKAMA_BRIDGE_TESTS.json,
C277_STATIC_ACCEPTANCE.json and C277_CAMPAIGN_REWARD_SNAPSHOT_TESTS.json.

C239/C240 sources were reviewed: combat-power scoring is an estimate and will
not substitute for the authoritative combat envelope. Full hero/skill/equipment/
combat input compiler, progression policies, handler/client integration and
shadow telemetry remain open. No combat math, live flags/schema/services or
client files changed. No complete G1/G2/G5 or overall gate is closed.


## C277 v1.64 — Atomic daily check-in claims (2026-11-17)

Đã nối daily_checkin_claim và durable client outbox vào transaction marker/assets/ledger/receipt. Calendar kiểm tra theo DB UTC+7 trước và sau asset locks; new ID không nhận lại ngày đã claim, replay cũ qua config drift nhưng giữ account/server/version admission. Legacy marker được bảo toàn khi migrate.

Bằng chứng: 8 nhóm adapter, 123 nhóm SQL, 84 nhóm native Nakama, 22 SDK HTTP và 121 resume adapter PASS. Hash runtime/migration/runner/HTTP khớp worktree; các tổng suite bao gồm coverage trước đó. Fixture đã sửa constraint fault chỉ nhắm owner/key cần thử và so UserContext bỏ metadata feature_unlocks được middleware cập nhật hợp lệ. Không thay assertion tài sản/atomicity.

[Cơ chế và lệnh test](../C277_CHECKIN_CLAIMS.md), [report liên kết](C277_CHECKIN_ACCEPTANCE.json). Chưa deploy, bật flag hoặc cutover live; event writers, payment/admin còn lại, tải và vòng đời marker/receipt vẫn mở. Không đóng gate G1 từ adapter này.


## C277 v1.65 — Private atomic event-claim primitive (2026-11-17)

Thêm 277_event_claims.sql sau profile commands: receipt replay trước planning, natural marker lock/CAS, chỉ đổi một quest track, progress/processed receipt/claim khác bất biến, marker/assets/operation/ledger/receipt cùng transaction, DB-clock expiry trước và sau asset locks. Summary giữ event/occurrence/quest/track; PUBLIC không có EXECUTE.

134 nhóm SQL PASS, gồm 11 nhóm event/migration; source hashes khớp. Đã sửa hai lỗi fixture (đếm nhầm opening balance và nhận diện sai câu SQL đang sleep), giữ nguyên assertions concurrency/rollback/lock wait. [Audit writer và việc tích hợp còn lại](../C277_EVENT_CLAIMS.md). RPC/client event, durable source progress và load/cutover chưa triển khai/nghiệm thu trong bước này; mọi gate tổng thể giữ mở.


## C277 v1.66 — Public event claim and durable client outbox (2026-11-17)

Gated event_claim đọc receipt trước campaign/VIP/RNG, chọn chính xác event/version và commit marker/assets/operation/ledger/receipt nguyên tử. Client lấy version từ event view, kiểm identity và track trước ACK, giữ ID khi phản hồi sai/rỗng; không cấp quà cục bộ. Quest key __proto__ không sửa prototype. NK metadata dùng parser không tự ghi stack trace cho payload rỗng.

10 nhóm adapter, 134 nhóm SQL, 87 nhóm native, 31 kiểm tra HTTP thật + 11 ca phản hồi SDK giả lập, 121 resume adapter PASS; build/static hai phía PASS. Hash bằng chứng khớp bản cuối. [Acceptance](C277_EVENT_ACCEPTANCE.json). Chưa deploy/bật flag; progress event còn best-effort và logger SQL nội bộ có thể ghi query args. Các điểm này cùng writer/tải/retention còn lại giữ mọi gate tổng thể mở.


## C277 v1.67 — Source-bound talisman event progress (2026-11-17)

Thêm commit_profile_event_operation: khóa operation trước replay/plans, khóa marker theo thứ tự trước asset chain, derive progress dưới row lock, bảo toàn claim/receipt legacy, cap add/max, DB window trước/sau asset locks. Operation summary thêm hash/count gọn; không có full receipt thứ hai. Talisman upgrade sau LOG_EVENT_PROGRESS_ENABLED + LOG_ECONOMY_ENABLED gửi trigger nội bộ và bỏ post-commit eventRecord. Failed roll dùng amount 0 để cùng kiểm config/state/window, tránh chọn lọc chỉ commit lượt thất bại khi event hỏng.

7 nhóm adapter, 146 nhóm SQL, 92 nhóm native, 38 kiểm tra pha HTTP thật + 11 ca phản hồi giả lập, 121 resume adapter PASS; build/static hai phía PASS. Native đối chiếu quote 0% trước ca thiếu config; cả guaranteed success/failure không bị trừ tiền. SDK public RPC chặn level2, chấp nhận level20 và xử lý mất payload sau HTTP commit: retry cùng ID chỉ có một source op/debit/progress. Scope nội bộ cả legacy/character có proof; full scoped public admission/TCP reconnect/bootstrap chưa được suy rộng.

[Cơ chế và rollout](../C277_EVENT_PROGRESS.md), [acceptance hiện tại](C277_EVENT_PROGRESS_ACCEPTANCE.json). Đính chính stamina producer nằm trong startStage, không phải spendResource. Start/settlement, element/profile producers, redaction logger SQL, tải/retention và cutover live vẫn mở; mọi gate tổng thể giữ IN_PROGRESS.


## C277 v1.68 — Atomic element upgrades and durable owned intent (2026-11-17)

Nối upgrade_element vào core profile transaction và source progress: vàng/material/charm ledger, journal cấp trước/sau, profile/inventory/feature mail và receipt nguyên tử. SQL chỉ cho +1 hoặc giữ cấp đúng outcome, giữ root khác/currency/level/EXP/stamina, cấm tăng inventory và kiểm charm delta. Legacy Storage receipt được đọc trước catalog/RNG và có guard SQL sau inventory lock; không tạo charge/progress hồi tố. Client thay hint RAM bằng outbox bền vững; consumed-failure identity/type được kiểm trước ACK. Owner authenticated/profile/server phải khớp trước reserve; owner/scope/endpoint được kiểm sau await.

12 nhóm adapter, 153 nhóm SQL, 99 nhóm native, 44 kiểm tra pha HTTP thật + 25 ca giả lập, 121 resume adapter PASS; build/static hai phía PASS. Native có legacy receipt thiếu previous_level cả hai scope, concurrency, 0%/100% dưới event policy lỗi và late inventory rollback. SDK chứng minh reply loss sau commit chỉ một debit/level/progress; negative controls giữ ID khi disposition/identity/context sai. [Acceptance](C277_ELEMENT_ACCEPTANCE.json).

Sửa fixture/template isolation, global callback counter và cú pháp CASE; native Storage map được copy trước định nghĩa literal root keys. C273 giá/xác suất thực không thay đổi, chỉ fixture riêng dùng giá nhỏ. Chưa deploy/bật flag live; start/settlement/profile, admin/payment còn lại, redaction SQL, tải/retention và các gate tổng thể vẫn mở.

## C277 v1.119.0 — Đóng phiên Campaign khi bỏ trận (2026-11-20)

`abandon_run` đóng phiên Campaign, đánh dấu run bị bỏ và xóa hoạt động combat cùng transaction PostgreSQL. Pouch đang mở chặn abandon. Replay phiên cũ giữ nguyên hoạt động của trận mới. Cột `abandoned_at` phân biệt bỏ trận với phiên do worker phát hiện hết hạn.

Build Nakama, server static và [133 nhóm Nakama/PostgreSQL](C277_NAKAMA_BRIDGE_TESTS.json) PASS. Checklist đã đánh dấu G2.02 và tiểu mục abandon của G2.06. G2.06 còn nghiệm thu timer trên host đích và luồng disconnect, pause, resume trong gameplay công khai. Suite này chạy với tài khoản legacy cho ca abandon và không chạy Godot HTTP.
