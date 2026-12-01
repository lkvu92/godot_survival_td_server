# C277 — Best-effort match Stream producer

Contract: [C277 v1.19](contracts/C277_LOG_SANITY_QUERY.md). This is a trusted-service
Python utility, not an exposed ingestion endpoint or an integrated Nakama adapter.
No live service/flag is enabled. Ledger, payment and durable audit evidence remain
in their PostgreSQL transactions, independently of Redis availability.

## Call boundary and schema

Call `StreamProducer.publish(event)` only after a successful durable settlement
commit. Persist/reuse the event ID and its canonical fields from that settlement;
retry must not replace server timestamp/result/version with current values. The
utility cannot infer or enforce the caller's commit boundary. It performs no
sanity enforcement or reward mutation and never authenticates client requests.

Envelope v1 has exactly event_id, type=match, schema_version=1, user_id, ts,
match_id, operation_id and payload. IDs are canonical UUID strings; operation_id
may be null or a bounded identifier. `ts` is the committed server epoch in
milliseconds. Required payload fields:

- mode, rule_version: bounded identifiers; duration_ms: nonnegative integer up to
  seven days (transport bound, not a gameplay rejection threshold).
- result: victory/defeat; verdict: accepted/rejected/flagged; enforcement:
  shadow/enforced, keeping observation separate from the actual decision.
- report_hash: lowercase SHA256 of the caller's normalized source report.

Optional content/build versions are bounded identifiers. Metrics admit only
kills, enemies_spawned, dmg_total, dmg_max_hit, gold_gain, hp_lost and leaks as
nonnegative safe integers. Reason codes are uppercase identifiers; detail rows
have only code/observed/limit with finite nonnegative measurements. Accepted
events carry no reasons. Rejected/flagged events require nonempty reasons,
wave_summary and a boolean detail_complete; empty/partial details must be
explicit rather than presented as complete evidence.

Wave summaries have exactly wave, t_start_ms, t_end_ms, metrics, casts and hash.
Each event admits at most 2048 wave records, at most 64 skill counters per wave
and at most 32 reason/detail rows, with bounded identifiers and safe numbers.
Full canonical UTF-8 JSON is capped at 65536 bytes using incremental encoding.
Unknown fields, arbitrary note/email fields, NaN, booleans in integer counters,
oversized bodies and nonterminal results are rejected before Redis I/O.
Identifiers still require caller discipline: do not put names, phone numbers,
credentials or arbitrary player text in an identifier. This is schema filtering,
not semantic PII detection or proof client-reported counters are truthful.

## Connection and enqueue behavior

Install `tools/logging_stream_requirements.txt`. Construct through
`StreamProducer.from_url` with an operator-provided redis/rediss URL, mandatory
maxlen and dedup_seconds, and optional bounded transport/circuit settings. Keep
credentials in the service secret mechanism. URL query options are prohibited
because redis-py allows them to override connection kwargs.

Factory defaults are 50 ms connect/read timeouts, no automatic command retry,
four pool connections, circuit opening after three errors for five seconds.
These are transport settings, not measured end-to-end API SLOs: DNS, scheduling,
serialization and connect/read phases still need workload measurements. A
timeout/command error yields a dropped/uncertain result rather than an exception
from publish. Inspect local counters and retain the returned status internally;
do not turn best-effort failure into gameplay failure.

The Lua script prevalidates bounded args, key types and numeric metric counters.
All three keys share `{match}` for same-slot operation:

- log:{match}:stream — XADD with approximate MAXLEN.
- log:{match}:event:UUID — SHA256/stream-ID fingerprint, fixed dedup TTL.
- log:{match}:metrics:YYYYMMDD — Redis-side attempted/enqueued/duplicate/conflict
  counters, expiring after configured metrics retention.

Same event ID plus canonical hash returns duplicate without appending or extending
dedup TTL. Different content returns conflict and leaves the original event.
After TTL expiry, the same event can append again. Even while TTL remains, the
original may have been trimmed: duplicate only means previously enqueued, not
currently retained or archived. Worker/archive dedup and conflict quarantine are
still mandatory. Approximate MAXLEN is not an exact memory/entry cap.

Lua isolation is not rollback after an unexpected command/OOM error. Append is
ordered before fingerprint and metric writes, so a later failure can create a
duplicate on retry rather than suppress an event never appended. The caller may
not know whether a timed-out command executed. `uncertain` is a conservative
bucket, not proof of either loss or successful delivery.

Process-local counters include attempted, enqueued, duplicate, dropped, conflict,
invalid, uncertain and circuit_open. They need external collection/persistence;
Redis counters miss producer validation failures and outages, so neither alone
proves whole-pipeline completeness. A successful enqueue does not mean archived.

## Memory and deployment limits

An operator can publish a specific committed Campaign shadow observation with
`python tools/logging_campaign_shadow_publish.py --match-id UUID --maxlen N --dedup-seconds N`.
Use the producer Redis connection in `C277_STREAM_REDIS_URL` and a dedicated
PostgreSQL role with schema usage and execute on
`log_economy.campaign_shadow_stream_envelope(uuid)`. The command uses a
read-only database connection and only publishes supported settled observations.
The event UUID is deterministic per Campaign observation. Flagged events
include reason codes and mark wave detail as incomplete.

For a dispatch pass, replace `--match-id` with `--since` (an ISO timestamp with
timezone) and optionally `--limit` (1–100). Use a fixed lower bound for the
deployment window and grant execute on
`log_economy.pending_campaign_shadow_stream(timestamptz,int)` and
`log_economy.record_campaign_shadow_stream(uuid,text)` to the dispatcher.
Each pass reads committed observations without holding a transaction during
Redis I/O. It records the Redis confirmation in PostgreSQL and reports producer
metrics. It stops the pass on a failed or uncertain publish. A retry after
Redis accepted the event but before the SQL receipt depends on the dedup TTL.
Host scheduling and raw wave export remain open.

Pass `--recent-cache` to opt in to match history. The key
`log:{match}:recent-v2:<uid>` shares the Stream hash slot. A single `SET EX`
stores at most 30 received entries and their 30-day inactivity TTL. The
reader also fills unused slots from the older list key
`log:{match}:recent:<uid>`. It deduplicates and sorts by the event timestamp
and returns event ID, timestamp, type and outcome. Cache failures are best-effort and do not
establish missing settlement or archive evidence.
If a cache command fails after Stream append and fingerprint write, the
published entry survives. A retry within the fingerprint TTL returns duplicate
and the cache can still omit the event. The script checks write-command ACLs
before mutation. If the fingerprint write fails after append, a retry can append
a duplicate with the same event ID.

The Redis 7.4 fixture validates a publisher principal limited to `EVAL`,
`TYPE`, `GET`, `HGET`, `XADD`, `SET`, `HINCRBY` and `EXPIRE` on the
match Stream, fingerprint, metrics and v2 cache key patterns. A separate
recent-history reader uses only `GET` on the v2 namespace and `LRANGE` on
the legacy namespace. Keep the reader behind account and scope admission,
since a cache credential can read more than one user's key.

Use dedicated/approved Redis with AOF everysec, noeviction, explicit maxmemory
and authentication/network isolation before deployment. There is no automatic
CONFIG change in the utility. Noeviction/OOM can drop logs; alerts must cover it.
Size Stream buffering from measured peak event rate and the recovery window.
Dedup keys add roughly event_rate × dedup_TTL keys, plus key/hash/allocator
overhead, separately from Stream payload bytes. Do not budget only MAXLEN.
Daily metrics use committed server time, not arbitrary client-chosen partitions.
The metric key uses the event timestamp's UTC day. The Campaign projection
assigns the PostgreSQL settlement timestamp. Every accounted enqueue, duplicate
or conflict refreshes the metric key TTL. After expiry that day's key starts a
new observation if a delayed event arrives. Process-local counters reset when
the dispatcher exits. Treat absent keys, restarts and incomplete accounting
after a connection failure as gaps in diagnostics. Keep sanction decisions
bound to server settlement evidence.

Runtime after-commit admission/auth bridge, producer metrics export, consumer
groups, durable manifests/spool, read-back-before-ACK, DLQ/reclaim, Parquet export,
archive event-ID dedup, load and power-loss recovery remain unimplemented or
unaccepted. No G3 gate is closed by this utility.

## Reproduce native integration

```powershell
python -m pip install -r tools/logging_stream_requirements.txt
python tests/test_logging_stream_producer.py --output docs/reports/C277_STREAM_PRODUCER_TESTS.json
```

The explicit fixture uses task-owned Redis 7.4.12 on a random loopback port with
AOF/noeviction and is removed afterward. It checks real concurrent dedup,
canonical content conflicts, TTL/trim limits, schema/byte quotas, wrong-type and
counter preflight, OOM, timeout uncertainty and circuit recovery. It does not
exercise live producer service admission or prove host power-loss durability.

Primary references: [Redis Lua execution](https://redis.io/docs/latest/develop/programmability/eval-intro/),
[XADD and approximate trimming](https://redis.io/docs/latest/commands/xadd/),
[pinned redis-py package](https://pypi.org/project/redis/6.4.0/).
