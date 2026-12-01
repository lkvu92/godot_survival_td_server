# Source-bound event progress

Contract: [C277 v1.85](contracts/C277_LOG_SANITY_QUERY.md). Event claims already have an atomic adapter; the gated source wrapper now covers talisman enhancement and [element upgrades](C277_ELEMENT_UPGRADES.md). Private campaign settlement now has the same atomic source boundary; public routing and start-stage progress remain open.

## Campaign settlement integration (v1.84)

`economyCampaignCommitSettlement` rechecks owned receipt before current event
config, requires the event-progress flag for new commits, derives triggers from
the admitted business plan and passes plans to `settle_profile_session_events`.
It does not invoke the legacy eventRecord callback. The nine-argument SQL API
retains compatibility through a NULL-plan delegate; public campaign RPC routing
has not changed.

The shared private `apply_source_event_progress` keeps existing validation,
marker key order, claim/counter preservation and bounded state. Settlement locks
its session, then markers, then assets. All source changes and terminal receipt
share one transaction; DB event time is checked after asset/receipt writes as
well. Rejected decisions cannot carry a nonempty plan. Only compact hash/counts
are added to the existing operation summary.

Install updated event_progress after profile_commands, then updated match_profile
and compatible runtime before enabling any new source path. Start still needs
marker acquisition before its early asset locks; do not turn on atomic public
start alone. Reconcile/drain old writers and receipts before cohort cutover.

Native legacy-scope win/empty-pouch fixture verifies clears=1, kills=4, tickets=2
and level=2 with one operation after 12 requests, rollback on late inventory
failure and blocking on invalid event config. SQL adds a scoped marker case and
an event-expiry-after-write case with a nontransactional sequence witness that
the asset phase was reached. These tests do not certify all gameplay writers,
sanity verdicts, production lock latency or source-history retention.

## Transaction boundary

Từ v1.87, helper nội bộ `economyCampaignCommitStart` tạo kế hoạch progress
từ quan sát tiêu hao thể lực của planner server. SQL kiểm receipt dưới khóa
scope, khóa marker trước hero/inventory/profile/run, rồi ghi progress cùng
ledger và session. Kiểm tra cửa sổ event bằng giờ DB sau khi ghi run giúp
rollback cả giao dịch nếu event hết hạn trong lúc chờ khóa. Legacy SQL giữ
chữ ký cũ. Public `startStage` vẫn đi theo routing trước cutover.

Từ v1.86, settlement có kế hoạch progress khác rỗng lưu thêm một dòng
`settlement_event_attribution` theo operation ID. Dòng chứa kế hoạch đã áp
dụng và giá trị trước/sau của từng quest, kể cả giá trị giữ nguyên vì chạm
trần. FK giữ liên kết với operation. Dữ liệu chỉ dành cho truy vấn nội bộ
và rollback cùng settlement. Các operation cũ có thể thiếu chi tiết này.
Archive và restore cần giữ bảng cùng operation trước khi bật cleanup.
Lịch sử cấu hình và căn cứ eligibility vẫn cần được lưu riêng.

`commit_profile_event_operation` wraps the existing profile command transaction. It locks/replays the source operation before examining current plans, then locks event markers in sorted key order before inventory/mail/profile. Progress is derived from the row under lock, preserving claim flags, unrelated counters and the legacy processed-receipt array. Two different source requests cannot count a source that failed profile CAS or asset persistence.

Each trusted runtime plan contains event/version/occurrence, exact key/window and quest changes with add/max mode, amount and target cap. Only the requested progress fields change. Counters saturate at target; old values already above target never decrease. Invalid legacy state blocks the mutation instead of resetting it. DB time checks the active occurrence before and after asset locks; expiry during a wait rolls back progress and the source mutation together.

The function delegates assets/ledger/receipt to `commit_profile_operation`. All markers, source asset changes, operation, ledger and receipt share one database transaction. No Redis/S3 call occurs inside it. Retrying a committed source returns its old receipt even when event config changes; it never applies a new plan to an old operation.

## Dedup and data growth

Existing global operation identity protects source replay. The compact operation summary gains only `event_progress: {schema_version, plan_sha256, markers, quests}`. There is no second full receipt or new per-event source-receipt row. `markers` and `quests` count planned markers/change entries, including saturated or zero-amount observations; they are not gain totals. New source IDs are not appended to the old 200-element processed-receipt array; old entries remain untouched for migration evidence.

The hash commits to the plan but cannot reconstruct its content. Event config/version history and source evidence are still needed for detailed attribution; this is not a claim that a hash replaces archived payloads. Source operations/tombstones must outlive every possible source replay, and event markers must remain while an event identity can be reused. Pruning ledger partitions does not authorize deleting those keys.

Limits: 64 markers per source transaction, 256 unique quest changes per marker, 1 MiB plan JSONB, 1 MiB resulting marker, non-negative safe-integer amounts and positive caps, exact ASCII identities and 128-character physical keys. These are bounds, not performance acceptance; measure config/VIP reads, marker/asset lock waits, WAL and summary/receipt growth with representative load.

## Gated producer coverage

`LOG_EVENT_PROGRESS_ENABLED=true` requires `LOG_ECONOMY_ENABLED=true`. For `talisman_action`, a successful upgrade supplies the internal trigger `talisman_enhance`, amount 1 and authoritative talisman ID. Campaign eligibility, quest type/filters and target come from server config. Failed upgrades send amount 0 through the same event/config/window/state checks. This prevents broken event policy from charging failed rolls while blocking successful rolls. Non-upgrade actions use empty plans; their event planner does not read event/VIP config. Missing planner/config/migration blocks an enabled source mutation. The client cannot supply progress or plan fields.

After an atomic source commit, the old post-commit `eventRecord` callback is skipped. With the flag off, the existing legacy path remains transitional. Deploy the migration after updated profile commands, then compatible runtime to all serving nodes before enabling a reconciled scope. Reconcile legacy progress/claim state before cutover; pre-cutover receipt replay cannot repair lost callbacks without historical source/config evidence. No live flag or migration is enabled by the local proofs.

| Producer | Current coverage |
| --- | --- |
| Successful talisman enhancement | Atomic source wrapper behind the additional flag |
| Failed enhancement | Zero-amount observation under the same event admission; consumed outcome commits without a positive increment |
| Repair/equip/craft and other talisman outcomes | Empty progress plan; no enhancement increment |
| Start-stage stamina spent | Legacy `startStage` producer still requires atomic session/source integration |
| Campaign stage clear, kills, account level and item-earned | Atomic private settlement commit with source plan; public legacy producers remain until coordinated routing/cutover |
| Element upgrade | Gated atomic assets/root journal/receipt and success/zero-observation progress; see [element adapter](C277_ELEMENT_UPGRADES.md) |
| Profile/compliance complete | Still requires source integration; read-time completion logic remains separate |

The audit previously named `spendResource` as the stamina producer; the actual call is in `startStage`. Do not add a second stamina trigger to `spendResource` based on that old label.

## Verification and remaining acceptance

Run only against a dedicated disposable PostgreSQL container:

```powershell
node tests/test_logging_event_progress.cjs --output docs/reports/C277_EVENT_PROGRESS_ADAPTER_TESTS.json
node tests/test_logging_talisman.cjs
python tests/test_logging_economy.py --container <disposable-postgres-container> --output docs/reports/C277_ECONOMY_SQL_TESTS.json
python tests/test_logging_nakama_bridge.py --godot-executable <godot-console-executable>
```

SQL tests cover 16 simultaneous retries, distinct-ID/profile-CAS races, scoped absent markers, add/max saturation, legacy state preservation, late source failure, pre-cutover receipts, empty plans, invalid plans and observed expiry during a profile-lock wait. Runtime tests use the actual talisman action and planner; the legacy enhancement callback throws in the fixture to detect accidental post-commit use. Native proofs include both scopes and late inventory failure on the account scope.

Public talisman feature admission at level 20 and rejection below level 20, plus an actual Godot enhancement with reply loss after commit and same-ID retry, are included in the SDK fixture. Native SQL must show one source operation/debit/progress increment. Full scoped public admission, all other producer routing, load/retention and production rollout still need acceptance. Existing SDK phases also cover resume/check-in/event claim regressions. Nakama internal SQL query-argument logging remains a separate G4 issue; bounded client errors do not certify internal log redaction.

## Acceptance snapshot (2026-11-17)

[Historical v1.67 acceptance](reports/C277_EVENT_PROGRESS_ACCEPTANCE.json):
7 source-progress adapter groups, 146 SQL groups, 92 native groups, 38 checks in
the real HTTP phase plus 11 separate scripted-response checks, and 121 resume
adapter checks PASS. Build and default server/client static also pass. Totals
include existing economy/claim/resume regressions.

Native verification includes a 0% quote before the failed-roll/config-outage
case: both guaranteed failure and guaranteed success are blocked without debit
when event config is unavailable. With valid config, a consumed failed outcome
commits a zero-amount observation, while success increments once. Source response
loss is injected by clearing the first successful SDK payload after real HTTP
completion; the retry uses the same durable ID. SQL confirms one debit, one source
operation and one progress increment. This is not TCP disconnect/reconnect or
full UI/bootstrap acceptance. Credentials/user data are private and removed.

Current combined evidence is [submitted-report and progress acceptance](reports/C277_SUBMITTED_REPORT_ACCEPTANCE.json); the earlier snapshots above are historical. Start-source integration, complete event-policy/eligibility/progress attribution history (canonical submitted settlement report is now retained; see C277_SUBMITTED_REPORT.md), nonempty-pouch writers and remaining producers still require work before overall acceptance.
