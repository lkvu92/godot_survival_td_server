# C144 Stage grades and campaign sweep

Version: 1.6.3 | Status: ACTIVE | Date: 2026-12-14

## Vàng thưởng Campaign (1.6.3)

100 ải thuộc Arc 1–10 dùng vàng thưởng gốc `game_stage_levels.gold_reward`: Normal gấp 2 mức Normal trước bản này, Epic bằng 2,25 lần Normal mới và Legend bằng 3,5 lần Normal mới. Làm tròn đến vàng nguyên, nửa đơn vị làm tròn lên. Áp dụng cho thưởng hoàn thành, xem trước và càn quét theo cơ chế hạng hiện có. Các trận đã chốt snapshot thưởng giữ giá trị tại thời điểm vào trận. Loot, EXP và thể lực giữ quy tắc hiện hành. Dữ liệu và kết toán vẫn online-only.

## Authority and schema

Revision 1.4.4: Settlement persists non-multipliable campaign/tower ticket grants in `run.stage_reward.fixed_loot`. `stageRewardSummary.total_loot` includes these lines once both before and after ad claims. Only `base_loot` is multiplied or granted again. Older records without `fixed_loot` remain readable; never reconstruct or regrant missing historical rolls. Existing RPC payloads gain no required request fields; authenticated online settlement remains mandatory.

| Version | Date | Change |
|---|---|---|
| 1.6.1 | 2026-12-05 | Ignore catalog min_qty/max_qty on ordinary stone/item lines after quantity resolution; preserve min_qty only for fragment snapshots. Prevent MATCH_REWARD_RULES_INVALID at stage start. |
| 1.6.0 | 2026-12-05 | Roll reward categories independently; select at most one element within the stone category. Reduce Legend boss fragment chance to 30%, then roll 1/2/3 fragments at 70%/20%/10% and select one item type. |
| 1.5.0 | 2026-12-05 | Separate stone and Heavenly Crystal tiers by mode; author fixed boss-element talisman fragments for Legend stage 5/10 in arcs 1–8. |
| 1.4.4 | 2026-10-26 | Preserve ticket grants in result summaries without applying grade/ad multipliers or granting twice. |

No Redis. Server configuration owns grading (S >90%, A >80%, B >70%, C >60%, D otherwise on victory), quantity multipliers 1/.9/.8/.7/.6, fixed base quantities, 90-second rounds, one campaign ticket plus one stamina per successful round. Defeat has no grade. Best grades are keyed by stage and difficulty; historical ungraded clears never imply S. Current run grade determines ordinary rewards; only exact S mode permits sweep. Training/admin stages excluded. Grading HP is the current defended objective: existing campaign has no separate base actor and defeats on player death, so use hero remaining HP/max HP. Future base-defense content must explicitly configure its objective. HP report must be bounded and bound to the active run; existing client combat authority limitations must be documented.

Authoritative player storage holds sweep state, reservations, round receipts and activity lock. All reward/resource/activity mutations use version-checked atomic storage batches, including the shared profile fence. No cross-store distributed transaction. Scheduler index is recoverable projection only. Account/server scoping follows C143. Server timestamps determine eligibility and cancellation; cancellation settles rounds due at or before server cancellation time, releases unused reservations and unlocks only after settlement. Retry cannot duplicate a receipt. A worker crash before commit changes nothing; after commit retries return committed results.

Session: {session_id,request_id,stage_id,level_id,hero_id,total_rounds,completed_rounds,started_at_ms,next_due_at_ms,status,cancel_at_ms?,reserved_tickets,reserved_stamina,config_snapshot,state_version,receipts}. Terminal states completed/cancelled; blocked errors retain explicit recovery/cancellation path. One active session per user. Shared profile activity excludes every combat entry, including tribulation/admin. Concurrent combat/sweep starts fence on the same version; no read-only lock check. Closing app never abandons sweep.

## RPC and interfaces

Authenticated, version/account guarded RPCs: get_sweep_options {}, preview_sweep {stage_id,level_id,hero_id}, start_sweep {stage_id,level_id,hero_id,rounds,request_id}, get_sweep_status {}, cancel_sweep {session_id}. Responses {success,code?,message?,session?,server_time_ms,options?,preview?}. Start is idempotent by request ID. Worker RPC is server-secret protected, bounded batch, concurrency safe, and continues offline. Socket notification includes session/version; status RPC is recovery source. No local gameplay fallback.

Inventory and stamina mutation paths preserve reserved amounts. Ordinary clear rolls exclusive ticket outcomes 25% zero/60% one/15% two, never on sweep, never multiplied by grade/ads. Quantity floor(base_quantity*grade), min one only for an awarded positive item line; preserve item selection/drop probabilities. Sweep EXP is standard map hero/user EXP without first-clear bonus; modifier hook defaults to one. Configuration is snapshotted per session. Gold source counted once.

## Presentation

Entry at CharacterSelect beside deploy for exact selected stage/mode S and owned hero. Quantity-only dialog retains that context; default min available stamina/tickets/config cap. Home widget below rank is visible only for active/recovering sessions. Client locks all combat navigation while sweeping and before authoritative recovery. Mini-map uses AtlasRegistry backgrounds per arc, UiSkin controls, pooled hero run/attack and enemy run/death, 18 five-second encounters per 90-second round, boss last. Animation never grants rewards. Show progress/cancel/recovery and restore after reconnect.

## Acceptance

Old S/new A preserves best S and grants A quantities; exact-mode eligibility; strict HP boundaries; simultaneous combat/sweep has one winner; all combat routes blocked; worker pre/post-commit crashes; reconnect after missed notification; cancel at 90 seconds; reservations protected; final/cancel unlock; bounded-load processing without gameplay starvation. Backend build, client parser, static runners and focused integration tests required. Do not mark ACTIVE until evidence is recorded.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.6.2 | 2026-12-13 | Instant finish can retry one confirmed version conflict using fresh state and the original max_cost_gems. When a debit leaves full stamina, regeneration starts at the debit time. Instant-finish notifications report committed state. |
| 1.0.2 | 2026-10-20 | Daily packs grant 5/15 sweep tickets; gem-only shop offer 20 per ticket and dedicated ticket filter. |
| 1.0.0 | 2026-10-20 | Initial grade, sweep, atomic activity exclusion, scheduler and UI contract. |

## Validation and acceptance

Gate score: 9/10. Backend build/packaging, full server static with PostgreSQL, native disposable Nakama concurrent HTTP tests, standalone client static, Godot parser, TestSweepService and full TestSweepUI interactions PASS. See [acceptance evidence](../STAGE_SWEEP_ACCEPTANCE.md). Production was not deployed. Bounded-load checks establish batch/deadline limits, not production latency guarantees. Optional legacy cross-repository projectile assertion remains separately recorded.

## Restart upgrade compatibility (1.0.1)

Startup upgrades an existing published release missing stage_sweep by appending an immutable copy containing only the validated versioned server sweep defaults. Preserve all existing published settings and never publish unrelated pending drafts. Add the missing campaign ticket idempotently, without changing existing catalog tuning or player data. Existing custom published sweep rules remain untouched. Bootstrap validation failures are explicit actionable errors, not silent generic retry loops. Regression: old release restart upgrades once; repeat restart creates no release; published custom rules and pending drafts preserved; client accepts the migrated snapshot.

Changelog 1.0.1 (2026-10-20): repair Loading after restart against pre-C144 releases and missing ticket catalog.

## Campaign ticket commerce

Daily small daily_deal grants5 campaign sweep tickets per claim; large flash_sale grants15, each with daily_pack_days30 metadata. New purchase snapshots inherit updated rewards; existing entitlements/pending orders keep their purchase snapshot. Huyen Thien Cac sells1 campaign_sweep_ticket for20 gems only under the shared cards category (player label: Thẻ), item remains consumable with sweep/ticket tags. Server seed inputs own catalog prices; no client-local economic rules. Verify daily30-day totals150/450, replay/CAS and gem shop purchase/no gold offer.

## Card shop category correction (1.0.3)

Use cards as the shared offer category and Thẻ as its player label. Remove tickets category. Ticket offer must exist in live server progression, not only seed input; gem view includes the same gem-only20/quantity1 offer. Seed the local targeted offer and item without replacing unrelated configuration. Reconnect reloads server catalog.

Documentation: [Vietnamese feature guide](../../../client/docs/STAGE_SWEEP.md), [backend operations](../../../server/docs/STAGE_SWEEP.md). Current UI/commerce sections supersede historical layouts described in earlier changelog entries.

## Completion reward visibility (historical 1.0.4; current rates in 1.6.0 below)
Stage-level config includes completion_loot derived server-side from the same sweepRewardTable used by combat settlement, at S/base quantities, plus ordinary-combat-only ticket outcomes. Existing raw loot tables remain intact. Training/admin have no ticket or fragment preview. Ticket row exposes quantity_outcomes [{quantity:0,probability:.25},{quantity:1,probability:.60},{quantity:2,probability:.15}] from published sweep rules, drop_rate=.75, min_qty=0,max_qty=2. Ticket rewards remain independently rolled once only on ordinary victory, outside grade/ads and never sweep. Fragment preview exposes effective unconditional probability group_drop_rate*weight/sum(weight), preserving the 70% group roll and conditional 85/15 tier, 75/25 element distribution for final campaign boss Legend only. Client displays server completion_loot without local gameplay rules, with quantity/probability tooltip. Regression: real local catalog roll simulations and server config/settlement shared reward table, no tickets for losses/training/sweep, no fragments on normal/epic/nonfinal.

### 1.0.4 verification
PASS backend build/canonical packaging, server static regressions (including exact ticket boundaries and shared fragment table preview), client static, Godot parser and TestCompletionPreview with an actual local server catalog snapshot. Read-only local catalog audit: 150 campaign stage/mode previews include tickets; exactly five final-stage Legend previews include 25 eligible H?/Trung fragment candidates with total unconditional drop probability 0.7. Stratified 10,000 ticket rolls yield 2500/6000/1500; 20,000 production fragment rolls on the live local catalog yielded 13,879 drops (69.395%). Native isolated Nakama/PostgreSQL integration PASS for migration/reseed/config, ordinary/sweep concurrency and settlement. Local runtime restarted and healthcheck PASS. No player inventory mutated by probability simulations. Completion loot is a server-derived read projection, not a duplicated writable loot table.

## Instant finish (1.4.0, 2026-10-20)
Double-click/tap minimap opens UiDialog confirmation after authoritative status refresh. Response instant_finish quote contains unit_cost_gems=5, remaining_rounds and cost_gems. Due rounds are free; charge only rounds not yet due at server request time. finish_sweep {session_id,max_cost_gems} rejects costs above consent, insufficient gems, cancellation and blocked sessions. Server settles ALL remaining rounds with normal ticket/stamina and reward rules in one version-checked profile/inventory/heroes transaction including gem debit. No partial debit/grant; concurrent worker/cancel/purchases serialize via CAS. Completed session replay returns success without recharging. UI blocks duplicates, binds confirmation to session, recovers uncertain responses and refreshes balance; no offline fallback.

Changelog 1.4.0: minimap instant finish confirmation, server quote at 5 gems per outstanding timed round, atomic settlement and replay protection.

Validation 1.4.0: backend build/packaging and both static runners PASS. Atomic runtime regressions PASS: 3-round completion, due-round exclusion, quote consent cap, insufficient gems, pre/post-commit crash replay and worker CAS race. Godot project parser and TestSweepUI PASS: single click ignored, double-click confirmation quote15, explicit confirmation only, duplicate submit blocked and widget hidden on completion. Full isolated native Nakama/PostgreSQL integration PASS. Local runtime restarted and healthcheck PASS; no production deployment. Gate score 9/10.

## Loading regression fix (1.4.1)
Completion-loot projection must reuse read-only SQL results within the single stage-level catalog request, rather than re-query the published config for every reward quantity. Cache scope is the current projection only, never cross-request or writable gameplay data. Preserve identical probability/quantity output and online-only admission. Verify actual saved-session bootstrap and get_game_config before accepting.

Validation 1.4.1: reproduced saved-session Godot get_game_config timeout before fix; now actual LoadingScreen reaches MainMenu successfully. Live catalog HTTP latency 0.672s, identical decoded catalog before/after fix. Regression with150 stage levels asserts one rules decode and no repeated SQL; backend build, both static suites and sweep runtime tests PASS. Rebuilt local runtime active. Separate existing missing Home texture assets/ui/ui.png warning does not block loading.

## Client lifecycle patch 1.4.3 (2026-10-23)
Home and StageSelect disconnect sweep callbacks on exit and guard late callbacks before accessing SceneTree. No backend API, balance or persistence change. Canonical client contract: ../client/docs/contracts/C144_STAGE_SWEEP.md.

## C119 bootstrap authority (1.4.5, 2026-11-07)
Startup no longer invokes sweepMigratePublishedConfig or restores the campaign ticket. New DBs receive sweep defaults and ticket through the one-time initial transaction. Existing DBs keep their data; legacy sweep migration must be an explicit operator action. Deleted/disabled rules or items are never repaired from bundled defaults at restart.

Changelog 1.4.5: remove automatic content repair on startup under C119 v2.0.0.

## Legend boss fragments (historical 1.5.0; superseded by 1.6.0 below)

Normal stage loot uses low element stones and Thiên Tinh Hạ; Epic uses medium
element stones and Thiên Tinh Trung; Legend uses the existing `rune_*_high`
material consumed by high-level spirit-root upgrades and Thiên Tinh Thượng.
Legend no longer mixes medium stones into its exclusive rune group. Normal
Thiên Tinh remains restricted to the boss rows already configured. Existing
drop probabilities and quantities for Thiên Tinh are preserved when changing
the item IDs. Huyền Thiết is not added to stage loot. Campaign sweep ticket
probabilities remain 25% zero, 60% one and 15% two on ordinary victory only.
The completion-loot projection normalizes stone/rune weights across the
exclusive group before reporting each candidate's drop_rate; their authored
drop_rate fields can be relative weights and do not describe independent rolls.

For campaign arcs 1–8, only Legend stage 5 and stage 10 boss completion tables
contain talisman fragments. Arcs 1–5 use Hạ phẩm; arcs 6–8 use Trung phẩm.
Eligible fragment item IDs are authored from the boss's single fixed element in
the versioned stage authoring catalog. One group roll succeeds with probability
0.7, selects one eligible talisman by weight and grants a uniformly random
quantity from 1 through 3. The quantity is independent of combat grade; the
70% group chance is shared by ordinary victories and campaign sweeps. Preview
shows each candidate's unconditional probability and the 1–3 range.

The stage-level boss_loot_table is the source of these fragment rows. The old
runtime-generated final-boss pool and its cross-element/tier weights are
superseded. Existing accepted runs and sweep sessions retain their stored
reward snapshots. Catalog publication must update stage-level rows before
enabling this runtime; missing or invalid rows must not be silently restored.

## Independent item rolls (1.6.0)

Reward categories roll independently: element stone, campaign ticket, Heavenly
Crystal, talisman fragment and other item lines can appear in one successful
clear. Within the element-stone category, select exactly one element using the
authored weights; multiple stone elements cannot appear from one clear. Existing
stone `base_quantity` and grade multipliers are retained. Stone rows keep the
`group: rune` marker and weight in new and old frozen reward snapshots.

Legend boss fragments use one independent group roll at 30%. On success,
quantity is selected first: one at 70%, two at 20%, three at 10%. Then one
eligible talisman fragment item is selected by weight; all awarded fragments
have that single item ID. New snapshots carry the quantity outcomes on their
fragment rows. Old snapshots without outcomes retain the prior uniform 1–3
quantity roll and their snapshotted group chance. The read-only completion
preview displays each item's unconditional chance and the conditional quantity
distribution; it does not grant loot. Defeat still grants no stage loot.

## Raw catalog quantity bounds (1.6.1)

Authored stone and ordinary item rows may contain `min_qty`/`max_qty` as catalog
metadata. After `sweepRewardTable` resolves their grade-adjusted `quantity`, the
frozen match reward snapshot retains only the resolved quantity and roll fields.
Only fragment rows retain `min_qty`, because the fragment roll still needs a
conditional quantity range. Snapshot readers continue to reject `min_qty` on
non-fragment rows. Test snapshot compilation against the real campaign catalog,
including rows with authored bounds, before publishing a runtime build.

## Combat entry freshness & catalog wrapper (1.6.4, 2026-12-15)

`SweepService.ensure_combat_allowed()` reuses a recent clean `recover()` snapshot within a short freshness window (3 seconds, invalidated on context change, disconnect, socket notification `144`, and any sweep mutation) so `StageSelect → CharacterSelect → UserContext.try_start_stage` does not fire redundant `get_sweep_status` RPCs. Authoritative server `start_stage` / `start_trial_tower` / `tribulation_action(start)` remains the sole atomic fence on profile `activity`. `get_sweep_status` uses `c277WithStaticCatalog` on Nakama to avoid repeated uncached `remote_config_releases` queries.

## Idle polling suppression (1.6.5, 2026-12-15)

Client `SweepService` stops periodic 15s idle `get_sweep_status` polling when recovered with no active sweep, keeping 5s polling while active and resyncing on init, reconnect, context change, socket notification `144`, and `ensure_combat_allowed`.
