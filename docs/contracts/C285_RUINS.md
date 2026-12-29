# C285 · Di tích

Version 1.10.2 · IMPLEMENTING

## 1.10.2 · Đồng bộ đếm ngược

Responses with a countdown run provide server_time_ms. Use a monotonic deadline after receipt. A valid active run before combat starts returns NOT_STARTED and retry_after_ms without writing the checkpoint. Keep the same pending revision for retry. Wrong run, phase and expiry remain terminal. No offline admission.

## 1.10.0 · Trừ vé khi thắng

Đánh tay cần còn ít nhất một vé và một lượt tuần khi bắt đầu. Trận mới lưu `charge_entry_on_win: true`. Khi `finish_ruins` xác nhận thắng, một vé và một lượt tuần của thời điểm kết toán được trừ cùng giao dịch cấp thưởng, xếp hạng và ghi biên nhận. Thua hoặc bỏ trận giữ nguyên vé và lượt tuần. Nếu hết vé hoặc lượt tuần khi kết toán, server từ chối lưu chiến thắng và cấp thưởng. Trận cũ giữ nguyên khoản đã trừ lúc vào. Càn quét tiếp tục trừ vé và lượt tuần khi giao thưởng. Payload RPC và quy tắc online-only giữ nguyên.

## 1.9.0 · Hạn mức quảng cáo và cẩm nang

`ruins.ads_weekly_limit` nhận số nguyên từ 0 đến 10, mặc định 4 khi đọc bản cấu hình cũ. Màn hình Bạch Trạch lưu giá trị qua `admin_ruins_publish`. Giá trị có hiệu lực ngay khi publish; các lần nhận trong tuần đã ghi vẫn được tính. `get_ruins_status` trả `ads_weekly_limit` và `ads_remaining`. Server dùng hạn mức này khi chuẩn bị và giao vé. Nút cẩm nang Di tích giải thích lịch mở, điều kiện càn quét, Cửa Tiệm và cách nhận vé qua quảng cáo.

## Kế hoạch cấp lượt theo tuần

Thay đổi dự kiến. Các đoạn contract bên dưới mô tả giao thức hiện hành cho tới khi triển khai xong migration và RPC.

- Một tuần mặc định bắt đầu lúc 00:00 thứ Hai theo giờ Việt Nam. Mỗi tài khoản được cấp 2 lượt miễn phí, nhận thêm tối đa 4 lượt qua quảng cáo hoặc quyền Bỏ Quảng Cáo và sử dụng tối đa 10 lượt tính chung đánh tay và càn quét. Lượt tích trữ có trần riêng là 10. Vé Cửa Tiệm được giữ trong túi và dùng khi hết lượt tích trữ. Tài khoản bắt đầu với số dư bằng 0 cần thêm 4 vé Cửa Tiệm để sử dụng đủ 10 lượt.
- Màn hình Bạch Trạch quản lý mốc reset, lượt miễn phí, trần tích trữ, hạn mức sử dụng và hạn mức quảng cáo. Publish dùng revision và audit hiện có. Áp dụng thay đổi mốc reset từ kỳ kế tiếp.
- Lịch mở của từng phụ bản quyết định thời điểm được vào trận và càn quét. Lịch cấp lượt và lịch nhiệm vụ Huyền Thưởng Bảng độc lập với lịch mở phụ bản.
- Ghi nhận lượt cấp và lượt tiêu theo tài khoản, duy trì biên nhận chống phát hoặc tiêu lặp qua retry và giữ nguyên vé Cửa Tiệm đã có. RPC trạng thái trả thời gian server, số dư lượt, số vé, hạn mức sử dụng, hạn mức quảng cáo và mốc cấp kế tiếp.
- Nội dung gói tài nguyên thứ Hai đang chờ xác định.

## Bach Trach balance (1.8.0)

Bach Trach keeps level-1 HP/ATK/DEF 4500/105/16. Growth is now HP 1235, ATK 5.75, DEF 1.725 per boss level. Movement speed is 299 (15% above the previous 260 default), supplied in the authoritative ruins run as `boss_attributes.move_speed`. Existing frozen runs retain their recorded attributes; new runs use the updated configuration. No attack-speed change.

## Contract

Di tích has its own Home entry and feature ID `ruins` at account level 5. Nakama is authoritative for admission, week counters and configuration. Scope and defaults are defined in the workspace plan `output/PLAN_DI_TICH.md`.

`get_ruins_status` is an authenticated, version-gated read. Request: empty object. On success: `success`, `server_time_ms`, `week_start_ms`, `week_end_ms`,  `tickets`, `attempts_remaining`, `ads_remaining`, and `arcs`. Each arc exposes `id`, `display_name`, `is_open`, `opens_at_ms`, `closes_at_ms` and `next_open_at_ms` (nullable times), and `stages` with the three grade IDs `low`, `medium`, `high`, account level and stone ranges. The weekly entry counter is read through `public.ruins_weekly_used(account, week_start_ms)` and is shared by all characters on the account. Closed or unavailable lists are distinct from transport errors. Server reads content config `ruins`. No client gameplay fallback.

Configuration contains an `arcs` array. Each item has a unique ID, display name, UTC anchor in epoch milliseconds, integer duration in milliseconds and cadence `once` or `weekly`. Weekly periods run for seven days from the anchor. Quota weeks start Monday 00:00 in Vietnam. Schedule intervals are start-inclusive and end-exclusive.

Structured runtime logs use event `ruins.status.config_invalid` for rejected configuration, and `ruins.status.weekly_invalid` for malformed quota state, excluding raw payloads and credentials. Implementation of mutation events must correlate server operation ID, stage/grade, week and outcome. Admission, sweep, ad reward and settlement events must identify the committed operation and log no duplicate monetary event on replay. Admin config changes require the existing admin audit path.

The Shop uses the existing `store_purchase` protocol and the `ruins` product category. `ruins_sweep_ticket` costs 50,000 gold or 200 gems per unit. Eligibility uses the `ruins` feature gate. The existing purchase receipt and economy write record the debit and the granted ticket under the original request ID. Replaying a request preserves its recorded outcome.

Rewarded placement `ruins_ticket_ad` grants one ticket after a verified video or immediately with an active No Ads entitlement. Both delivery sources consume one of three Vietnam-week slots shared across all characters on the account. Preparing or dismissing a video before completion does not claim a slot. The inventory write and `ruins_ad:<session>` receipt commit together. Retrying delivery resumes the same slot, while repeated delivery after commit does not grant or log another ticket. Runtime event `ruins.ad_reward.committed` records the session, week and quantity. Existing deployments need the rewarded-placement config patch and a published config revision to expose the placement.

## Chọn thẻ và nối lại

`checkpoint_ruins` stores a versioned combat checkpoint after the countdown. Godot submits it about every four combat seconds, covering hero and boss HP and positions, skill cooldowns, cast order, and the locked Bạch Trạch cast with its elapsed time and consumed hit indexes. Replayed revisions are idempotent. Older revisions cannot overwrite newer state. Resume uses the last acknowledged checkpoint. In-flight hero projectiles and transient effects are outside this snapshot.

`get_ruins_run` returns the current Di tích run for the signed-in character, or null. `pick_ruins_card` accepts `run_id`, zero-based `pick_index`, and `card_id`. Successful picks advance a persisted offer, update skill/support levels, and preserve the same offer across reconnects. A duplicate at an already filled index is idempotent if it matches the original choice. After 19 accepted choices, the server moves the run to countdown. The runtime logs the committed choice index and completion using the run ID.

## Changelog

- 1.10.1 (2026-12-15) Keep the previously read inventory in scope for the live settlement response after commit. Replay returns the stored outcome without stale profile or inventory snapshots. No reward, quota or offline changes.

- 1.8.2: Increase the shared card category weight for eligible skills from 55 to 70; buff becomes 20 and tactical effect 10. New runs snapshot these weights; existing runs retain their snapshot.

- 1.8.1: Apply No Ads to Di tích ticket claims; instant claims share the same weekly quota and receipt protection as verified ads.

- 1.8.0: Increase Bach Trach HP/ATK/DEF growth to 1235/5.75/1.725 and movement speed to 299 for new runs.

- 1.7.0 · Share the stage category policy (55 skill, 30 buff, 15 effect) with both Di tích modes. Snapshot weights on new runs. Existing runs retain the previous deterministic rule.

- 1.6.1 ? Share sweep admission checks and request receipts with Campaign and Trial Tower. Keep Di t?ch settlement immediate.

- 1.6.0 · Reopen admission and sweep with the campaign trust model. Share run identity, health, victory timing and combat-item validation. Preserve legacy ranks and settlement receipts.

- 1.5.0 · Pause admission and sweep until independent battle verification is available. Unverified victories close without grants or grade. Sweep uses verified grades only. Previously committed receipts remain replayable.

- 1.4.0 · Add stage gameplay_mode (default or pk), validate at publish, and freeze it on admission. Configs without a mode use default. Active runs from older versions resume as PK. Default anchors the hero below the boss, which advances from the top. Best grade and sweep eligibility continue to use the existing arc, stage and difficulty key.

`finish_ruins` accepts `run_id`, `result` (`win`, `loss`, `abandon`), and for combat results `player_hp_ratio` and `boss_hp_ratio` in [0,1]. Like the current tower protocol, this checks the server-issued phase and elapsed window along with reported final health. Victory rewards use the stored reward snapshot. Stamina is excluded. The response reports the grade, current best grade and actual grants. The receipt is keyed by run ID and retains the outcome, grade and asset deltas across retries. Runtime events contain the run ID, stage, grade and result without publishing player profile contents.

`sweep_ruins` takes the same selection and request ID as `start_ruins` plus an integer `quantity` of 1–10. It requires an open schedule, sufficient level, the selected owned hero, and an S grade for the exact arc, stage and grade. It consumes the same weekly counter and ticket as a manual victory. A successful batch immediately applies all rewards and records one receipt and one `ruins.sweep.committed` log. The existing sweep quantity dialog shows the result in Di tích and refreshes available tickets and attempts.

Admission RPC `start_ruins` accepts `arc_id`, `stage_id`, `grade_id`, `hero_id`, and `request_id`. It creates a server run with a frozen combat level, arena and elemental/boss selection. A seeded run starts in `preparing` at level 20. Direct runs begin in `countdown`. The active run and admission receipt commit together. The receipt has a stable run ID, and a repeat request with a different intent fails. It also emits `ruins.admission.committed` with run ID, request ID and grade metadata. Character-owned inventory and combat state remain scoped to the selected server. The shared account quota commits in the same PostgreSQL transaction.

- 1.3.0 · Set and freeze the boss cast interval per grade.
- 1.2.0 · Allow a catalog bonus item with quantity bounds and per-clear probability.
- 1.1.0 · Configure stage arena, combat level and preparation mode in the admission snapshot.
- 1.0.0 · Define schedule contract, authenticated status and integration requirements for admissions, settlements and configuration audit.
## Dashboard

The optional stage `waves` array is frozen on admission. Its entries are ordered, with up to seven creep waves followed by one final boss wave. A creep wave specifies catalog enemy IDs and counts, with up to twelve live enemies. A stage published without the field resolves to a single boss wave for compatibility. Checkpoints record the wave index and surviving creeps with positions and HP fractions.

Stage configuration can supply an `arena` with `world_size`, `edge_margin` and `spawn_gap`, a `combat_level` between 1 and 40, and `preparation_mode` of `draft` or `direct`. Omitted values preserve the tower arena, level 20 and drafting. A direct run skips card selection and begins with the regular countdown. The resolved settings are frozen on admission.

`admin_ruins_get` returns the config, its revision token and schedule previews. `admin_ruins_publish` accepts `config` and `expected_revision`. It validates supported boss/skills and item registry references, then changes the live config and appends the previous and new documents to `admin_ruins_config_audit` atomically. A stale revision fails without overwriting the newer config. Runtime logs `ruins.admin.published` with actor, revision and arc count. Fresh manual runs retain the config revision in their snapshot.


## Tri?n khai h?n m?c t?i kho?n

Apply `server/migrations/285_ruins_account_quota.sql` and `server/migrations/345_ruins_victory_quota.sql` to the shared PostgreSQL database before deploying the victory settlement runtime. A receipt trigger charges the account bucket in the same transaction as the ticket debit, run or sweep rewards, and receipt. It rejects an eleventh entry or a week change mid-operation, rolling back all associated writes. The ledger recognizes account + physical Storage receipt key when an archived receipt is restored. The status RPC is authoritative for the latest count after concurrent operations.

For an already seeded database, generate SQL with `node server/nakama/build_ruins_patch.cjs` from the workspace root and apply it with the deployment role. The patch adds missing item records, Shop offers, Bạch Trạch config, the feature definition and the ad placement while preserving existing definitions and player state. The target must have a progression store, feature config and rewarded ads schema v2. The patch leaves the new feature in its seed release state. Review the schedule and publish a remote config release through the normal operator workflow when enabling it.


Each grade may define `bonus_item` with `item_id`, `min`, `max` and `chance` in (0, 1]. It is rolled independently per successful clear, including each sweep entry. The result exposes the awarded item and quantity in `rewards.bonus_item`. The existing guaranteed stone ranges still apply.

Grades can set `cast_interval_ms` from 2500 to 30000. Admission freezes `boss_cast_interval_ms` for the battle. Existing config and older runs default to 3100 ms.

### Active-run & settlement state bundling (2026-12-15)
- `get_ruins_status` reads `player_stage_runs/active` in its existing storage batch and returns `active_run` directly so `RuinsDialog` avoids a sequential `get_ruins_run` RPC (retaining fallback when `active_run` is omitted).
- `finish_ruins` attaches authoritative `profile` and `inventory` snapshots on the live settlement response so `RuinsBattle` updates local state via `UserContext.apply_server_progression()` instead of triggering a secondary `load_player_profile` RPC.
