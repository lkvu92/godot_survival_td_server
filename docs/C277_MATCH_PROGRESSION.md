# C277 — Durable in-match progression

Status: server primitives and registered resume RPC, local verification only. Campaign start/settlement handlers,
client gameplay restoration, server-authorized wave awards and skill/card selection remain
open. See [contract v1.63](contracts/C277_LOG_SANITY_QUERY.md) and
[implementation checklist](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md).

## Storage and transaction

Apply `migrations/277_match_progression.sql` after `277_match_sessions.sql`.
It adds `match_progression` and `match_progression_receipt`; it does not rewrite
snapshots, change permanent EXP or grant assets. No live migration has been run.

The internal TypeScript helper `economyMatchProgressionApply` derives the
authenticated owner/scope and calls `apply_match_progression` with parameterized
SQL. The caller must already have established the award from server-owned
facts. Never expose this helper directly with client-supplied EXP/direct levels.
The native test RPC is loaded only by the isolated test runner.

The SQL function locks the session before any state mutation. After owner/scope
validation, an existing matching request returns its original receipt. A changed
command conflicts; reusing the same source/ref with another request also
conflicts. For a new command, started status and real DB time are checked after
the lock. Rules come from the frozen v2 campaign snapshot, not current config.

State starts at level 1, EXP 0 and zero earned choices. The SQL transition follows
the existing pure runtime kernel, including direct-level precedence, safe integer
bounds, normalized EXP and terminal cap. State upsert and receipt insert belong
to one transaction. Revision is serialized by the session lock; callers never
supply the next state. Settlement/expiry use the same first lock.

Receipts are capped at 4096 per match, each at most 1024 JSONB text bytes;
state is at most 512 bytes. These limits exclude row/index/WAL overhead. This is
an admission bound, not a measured capacity or approved retention budget.
Future producers should aggregate awards by server fact, such as a wave, rather
than write once per hit. No automatic receipt pruning is enabled; removing replay
evidence requires the full lifecycle/retention acceptance in G5.

## Read-only resume

`read_match_progression(match, owner, scope)` and the private runtime helper
`economyMatchProgressionResume` return the frozen snapshot/rule, state, revision
and fixed `expires_at_ms`.
The owner/scope comes from authenticated runtime context; no client save fields
are accepted. Flags disabled or missing authenticated scope block the helper.

The SQL read takes a shared session lock before reading state and latest receipt.
Award/settlement/expiry require an incompatible lock, so the result cannot mix
state from one revision with another revision's receipt. Session type/status and
DB-clock expiry are checked after obtaining the lock, and expiry is checked again
before returning. Existing state must match its latest receipt; missing or
inconsistent evidence fails closed. With no awards, revision 0 and initial state
are returned virtually; neither table gets a lazy insert.

The runtime fully validates the stored v2 snapshot and normalizes state against
its captured combat curve. It does not repair from current config, query Redis,
grant EXP or extend expiry. Native byte decoding and the decoded UTF-8 JSON
response are bounded at 270336 bytes. A resume result is a point-in-time view,
not a lease: later actions must still validate the live session and expiry in DB.
Expired/terminal sessions cannot resume, although a previously committed award
can still replay its own receipt through the separate award primitive.

## Registered resume RPC

`resume_match_session` is now registered in the server artifact. Its named static
callback uses the same account/server admission and client-version middleware as
the other authenticated RPCs. No live deployment or feature flag was enabled.

| Request field | Rule |
| --- | --- |
| match_session_id | Required lowercase UUID issued by the server |
| app_version | Standard client metadata; middleware enforces current minimum |
| config_version | Optional standard safe-integer metadata; frozen snapshot version is preserved independently |
| server_id / generation | Required by normal admission when multi-server mode is enabled; exact admitted scope is used |

The payload is limited to 4096 UTF-8 bytes and known fields before guard JSON
parsing. Client-provided owner, EXP, next state or snapshot fields are rejected.
The current release is returned as top-level `config_version`; the match's frozen
release stays at `snapshot.config_version`. The endpoint never substitutes
current gameplay rules for the captured snapshot.

Restore blocks, replaced login, archived/deleting accounts, old apps, unavailable
server/generation and unready characters are denied before match data is read.
Database exceptions from the wrapper are redacted. Core resume is read-only;
normal account/server request-lease counters still change and must return to zero.
This reads an already-issued session, does not start combat, and does not replace
the existing compliance/playtime checks for gameplay execution.

PlayerService now exposes an owned read-model call; gameplay restoration is still unfinished. Call this at reconnect/resume,
not per hit/frame. Full snapshot admission and the guard chain have a DB/CPU/byte
cost; production latency/load and client restoration still require measurement.

## Verification commands

Client C277 v1.7 provides `PlayerService.resume_match_session` through standard NK
transport. Its adapter captures account/profile ownership, server scope and
login/endpoint/context epochs across await, bounds duplicate in-flight reads and
rejects stale responses. It validates envelope bindings and frozen EXP state,
never current-config fallback. It does not apply actors/waves or local save data.
[Client evidence](reports/C277_CLIENT_RESUME_TESTS.json): 121 Godot checks using
the credential-free native response fixture, including adversarial scalar types,
async identity changes, duplicate reads, transport failure/retry and error redaction.
The adapter unit suite uses a fake sender. A separate
[actual SDK HTTP leg](reports/C277_GODOT_HTTP_TESTS.json) passes 13 checks through
PlayerService, NK, the vendored SDK and registered RPC. It uses fixture session/
readiness setup, private user data, and disables unrelated background pollers;
it does not certify full login/config bootstrap or gameplay restoration.

The real provider now uses `ConfigService.is_ready() and DataRegistry.is_ready()`.
The earlier `ConfigService.config_loaded` property did not exist. The unit suite
calls the provider itself and covers all four combinations of readiness flags.

Build before running tests:

```powershell
cd server/nakama
npm run build
cd ..
node tests/test_logging_match_progression.cjs --output docs/reports/C277_MATCH_PROGRESSION_TESTS.json
node tests/test_logging_resume_rpc.cjs --output docs/reports/C277_RESUME_RPC_TESTS.json
```

For SQL verification, use an isolated task-owned Postgres 16 container without
published ports. The economy runner creates and drops its own disposable
database; never pass a production container.

```powershell
docker run -d --name ttl-c277-progression-test -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine
docker exec ttl-c277-progression-test pg_isready -U postgres
# Continue only after PostgreSQL is ready.
python tests/test_logging_economy.py --container ttl-c277-progression-test --output docs/reports/C277_ECONOMY_SQL_TESTS.json
docker rm -f ttl-c277-progression-test
python tests/test_logging_nakama_bridge.py
```

To include actual Godot SDK HTTP verification, set `$GodotExe` to Godot 4.6.3
and run the opt-in native leg:

```powershell
python tests/test_logging_nakama_bridge.py --godot-executable $GodotExe
```

The runner drives `TestMatchResumeHTTP.tscn` while its isolated Nakama is alive.
It supplies a fresh fixture account token via a temporary file, redirects child
user-data directories, validates that isolation before attaching the session,
restricts the endpoint to the allocated loopback port and removes private data
after the child exits. No token is placed in command-line arguments or reports.
Without this option the native report explicitly records `godot_http: NOT_RUN`.

The native runner exports `docs/reports/C277_RESUME_CLIENT_FIXTURE.json` only
after successful verification, and records its SHA256 in the native report.
With `$GodotExe` pointing to Godot 4.6.3, run from `server/`:

```powershell
& $GodotExe --headless --path ../client --scene res://tests/TestMatchSessionClient.tscn --quit-after 1000 -- (Resolve-Path docs/reports/C277_RESUME_CLIENT_FIXTURE.json).Path
```

The test preserves full floating-point precision when serializing the native
fixture, so the entire returned snapshot can be compared without rounding it
before admission. No credentials or real player records are exported.

The SQL suite regenerates 595 parity cases from the actual built runtime and
compares the PostgreSQL transition results. It tests malformed input, concurrent
identical/distinct awards, ownership/scope, source/ref aliases, receipt budget,
rollback after state update, replay after terminal/expiry, snapshot preservation
and migration rerun. The expiry test observes a live row-lock wait and verifies
the command and resume read fail after obtaining the lock past expiry. Another
test holds an uncommitted award and observes resume waiting, then returning the
committed revision/state together. Corrupted state, missing current receipt and
orphan receipts are rejected. Current local suite: 111 SQL groups.

The native suite uses a fully compiled snapshot stored through atomic match
start. It changes live config, then verifies the old curve still applies,
concurrent replay yields one revision/receipt, profile stays unchanged and expiry
blocks new awards while allowing the old receipt to replay. This proves the
transport primitive, not authority for a real gameplay award or a complete mode.
The native suite also exercises the registered production callback through real
login generations, account leases, client-version gating and scoped server/
character admission. Fixtures explicitly supply config and the needed guard
tables; this is not a full finance/account-merge bootstrap acceptance.
The test renames only the unused production bootstrap declaration so Nakama's
AST registration lookup uses the single fixture InitModule; production callback
and guard code are unchanged, and original/executed hashes are recorded.
This matches the [Nakama 3.24.2 registration implementation](https://raw.githubusercontent.com/heroiclabs/nakama/v3.24.2/server/runtime_javascript_init.go).

Native coverage includes owned initial resume without writes,
another-account rejection, frozen snapshot/state read after config drift and
expiry rejection. The snapshot suite has 15 groups including resume admission,
transport bounds, malformed state and disabled-flag cases.
Current totals with the HTTP leg: 81 native groups, 13 real SDK HTTP checks,
121 adapter/readiness checks, 111 SQL groups, 15 snapshot/reader groups and
5 callback/guard groups. These counts describe their fixture scopes only.

## Rollback and remaining work

Keep callers disabled until server award derivation and the mode protocol are
verified. On a defect, stop new progression calls and preserve session/state/
receipts for investigation and safe retries; do not delete receipts to unblock
an ID. No live feature flag or deployed service was enabled here.

Still required: client actor/checkpoint restoration and durable start identity capture, authorized wave/item facts, choice
offers and consumption, active skill/buff state, complete envelope derivation,
actual handler/client integration, mode tests and load/retention acceptance.
