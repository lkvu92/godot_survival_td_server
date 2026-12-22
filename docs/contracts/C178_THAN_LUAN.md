# C178 — Pháp Tắc

Version: 2.4.2 | Status: ACTIVE | Date: 2026-12-22

## Shared Pháp Bảo material rule 2.3.2

Pháp Tắc starts at free level 1. Upgrading from current level L=1..49 to L+1 consumes `4 × L` of the existing tier's law fragment: low for targets 2..10, medium for 11..20, high for 21..50. Gold, success rate, stats, charm and server authorization stay unchanged. Database level rows and initial seed mirror the same rule.

## Presentation item icon 2.3.1

The Pháp Tắc Phù catalog item now advertises `than_luan_charm`, a dedicated client-registered icon. No item effect, inventory, upgrade, purchase or RPC rule changes.

## Gate 1: agreed contract
Feature `laws` is Pháp Tắc. Character/server scoped, shared by owned heroes. Free level 1, maximum 50. Profile/config/RPC retain the legacy compatibility key `than_luan`; it is an internal identifier and must not be shown as a second feature name. Profile `than_luan={level:int,revision:int}`; immutable balances/stats are never accepted from clients. Missing state is reconciled on server only. Config `progression.than_luan={schema_version:2,unlock_level:35,max_level:50,charm_item_id:than_luan_boost_charm,charm_multiplier:1.5,levels:[{level,aura_id,stats,success_rate,cost:{item_id,quantity,gold}}]}`. Runtime stats are fractions: persistent_damage_reduction=.003L, dot_damage_reduction=.006L, control_duration_reduction=.008L. Level 0 grants zero.

## RPC and service interfaces
`get_than_luan_state {}` and `upgrade_than_luan {request_id,expected_level,expected_revision,use_charm}` use account/character/version/feature guards. Response `{success,state:{level,revision,stats,aura_id,next,materials,gold_owned,charm_item_id,charm_multiplier},profile,inventory,attempted,consumed,upgraded,charm_consumed,success_rate,previous_level,new_level}`. `success=true` means the attempt was committed; only `upgraded=true` increases the level. Every paid attempt increments revision, including failures. A replay returns the stored original outcome with the latest authoritative state, without RNG or another debit. Upgrade checks authentic level and release, consumes configured fragments, gold and optionally one selected charm, and atomically commits profile, inventory and durable request receipt. Request identity binds level, revision and charm selection. Replays are free, conflicting expected level fails. Client retries an uncertain upgrade with the same request ID. No local profile, reward or gameplay config fallback; malformed/missing config blocks actions. `ThanLuanService.changed` refreshes UI from confirmed responses and profile updates.

Dedicated consumable `than_luan_boost_charm` (Pháp Tắc Phù), rare, stackable 999999, context `than_luan`, multiplier 1.5, icon `than_luan_charm`. Ngộ Đạo Phù remains exclusive to Linh Căn; it cannot substitute or be consumed here. The shared picker only offers ads for explicitly registered item placements.

## Economy
For target T=2..50, consume `4 × (T−1)` law fragments. Targets 2..10 use low, 11..20 medium, and 21..50 high. Gold per target T (aligned with Pháp Bảo at Lv.2..30 and continuing `+20,000`/level up to Lv.50): 2..10 = `(10 + 4(T-1)) × 1,000` (`14,000..46,000`); 11..20 = `(50 + 10(T-11)) × 1,000` (`50,000..140,000`); 21..50 = `(200 + 20(T-21)) × 1,000` (`200,000..780,000`). Failure consumes all selected costs, leaves level/stats unchanged, and never downgrades. No conversion or separate breakthrough. Base chance at target T is talisman success_rates_by_current_level[floor((T-2)*29/48)] for T=2..50, snapshotted into authoritative per-level rows. Selected dedicated Pháp Tắc Phù multiplies base by 1.5, rounded half-up and capped at 100. Fragment totals are the all-success minimum, not a guaranteed farm duration after failures. Existing tower rewards remain unchanged.

## Battle integration 2.2
Campaign, breakthrough and tower bind an immutable server-issued aura row at battle entry, including an explicitly empty row for locked users. Breakthrough stores its row in the authoritative encounter state and returns it on start. Shared HUD shows aura level and all three active reductions from the actor snapshot; BattleStatsDialog includes aura level and cosmetic visibility. Hiding the visual does not disable permanent stats. Actor halo uses hero-head geometry (diameter 1.17H, center 0.12H below the top), independent of facing. No demon inherits the player aura.

## Combat
Snapshot at activity entry, never add to persisted hero base stats, never reapply on draft/level changes. Player campaign/tower/tribulation receive stats, demon does not. Add optional trailing `is_dot=false` to Player.take_damage; only burn/poison/poison_percent/bleed ticks set it. General and DOT reduction multiply before shields; true damage bypasses both. Resolve harmful canonical control duration then shorten exactly once, including refresh/extend. Existing RNG resistance remains independent. EHP rating includes only general reduction via 1/(1-r), with client/server parity and separate breakdown; conditional stats are visible, not scored.

## Presentation
Use AtlasRegistry + UiSkin. Levels 1..10 use tl_1_{1,2,3}; 11..20 tl_2; 21..30 tl_3;31..40 tl_4;41..50 tl_5. Normalize tl_2-3.png to tl_2_3.png. Outer +24deg/s, middle -34deg/s, core 0, first sheet frame only. 768x768 cells 256x256; tl_4_2 768x750 cells256x250. Preserve existing than_luan demon animation. Shared DynamicAura and HeroAuraUI render behind portraits/actors; do not mirror with facing. Device visibility preference affects cosmetics only. Screen: preview five tiers, current/next stat rows, balances/cost, upgrade, tower source routing, lock/pending/error/max states. Integrate home/selection/profile/preparation/combat; stop hidden animations and cache textures.

## Acceptance / rollout
Test all level/tier boundaries, authoritative unlock/reconcile, every cost, duplicate/conflicting/concurrent request, insufficient materials, profile/server isolation; non-true/direct/DOT/true damage and shields; controls/defaults/aliases/refresh, no duplicate snapshot or demon stats; five tier renders/nonrotating core/resize/visibility; rating parity. Backend build, Godot parser/runtime and required static suites. Deploy config/runtime/client before enabling feature. Never reseed players. Live deployment requires its normal release procedure; do not claim live acceptance from local tests.

## Changelog
| Version | Date | Change |
|---|---|---|
|2.4.2|2026-12-22|Fix missing `× 1,000` scale on Pháp Tắc upgrade gold costs (`14..780` → `14,000..780,000`, matching Pháp Bảo at Lv.2..30 and continuing `+20,000`/level to Lv.50) across `progression.json`, `seed_than_luan_v2.sql`, migration `376_than_luan_gold_cost_scale_1000.sql`, and live `game_than_luan_levels`.|
|2.3.2|2026-12-14|Set law-fragment quantity to four times current level, matching Pháp Bảo.|
|2.3.1|2026-12-14|Point Pháp Tắc Phù to its dedicated client icon `than_luan_charm`; gameplay unchanged.|
|2.3.0|2026-10-27|Standardize the player-facing and documentation name as Pháp Tắc. Preserve `than_luan` in storage, config, RPC, service/class/file names and snapshots for compatibility; no progression or combat formula changes.|
|2.2.0|2026-10-23|Complete shared gameplay HUD aura status, encounter-frozen breakthrough snapshot, and head-relative actor aura placement across campaign, breakthrough and tower.|
|2.1.0|2026-10-23|Use separate Pháp Tắc Phù with provided divine_wheel_boost icon; preserve Ngộ Đạo Phù exclusively for Linh Căn. No shared ad reward placement.|
|2.0.0|2026-10-23|User replaces guaranteed/free-gold upgrades with talisman-style chance: per-target-level gold cost and success rate, optional existing Ngộ Đạo Phù multiplies rate by 1.5 capped at 100. All selected costs are consumed on failure; level/stats never downgrade. RPC binds expected_revision/use_charm and returns success=true for committed attempts plus upgraded/attempted/consumed/outcome fields; durable receipt preserves original result on replay without reroll. UI uses inventory rarity slot frames for fragment, charm and gold.|
|1.2.0|2026-10-23|Match the supplied reference layout: outer ornamental frame and title, left framed hero/aura with previous/next preview and owned badge, right attribute panel, horizontal materials/100%-success/upgrade band, lower rules panel. Level/50 bar is cultivation progress, not a new upgrade resource. No new stats, currencies or failure chance.|
|1.1.0|2026-10-23|Replace the modal with an independent ThanLuan screen: shared scenic background, back/header/info controls, large hero showcase, five visual-tier cards, framed current/next attributes and material row, fixed upgrade/source actions. Preserve approved halo geometry and server-only upgrade flow. Home enters the scene; Back/Escape returns Home. Scope changes safely leave the screen; late callbacks are ignored.|
|1.0.5|2026-10-23|Move the UI halo center down by 0.12 hero heights so the head covers its center; preserve overall diameter 1.17H. Reduce middle layer another 10% (0.65025 to 0.585225) and core another 20% (0.392 to 0.3136).|
|1.0.4|2026-10-23|Reduce the previous overall diameter by 10% (1.3H to 1.17H), middle layer by another 15% (0.765 to 0.65025), and core by another 20% (0.49 to 0.392). Retain the hero-head anchor.|
|1.0.3|2026-10-23|Increase owned Pháp Tắc aura overall diameter by 30% while retaining the head-centered anchor; reduce middle-layer scale by 10% (0.85 to 0.765) and core scale by 30% (0.7 to 0.49). Reserve preview space for the enlarged radius.|
|1.0.2|2026-10-23|Correct UI geometry: hero height H gives halo radius H/2 with center at the hero's top edge; vertical span is 0.5H to 1.5H measured from the feet. Supersedes the 150%-diameter interpretation.|
|1.0.1|2026-10-23|UI halos share a diameter of 150% of hero bounds, centered on the hero, including upgrade preview and portrait consumers.|
|1.0.0|2026-10-23|Initial agreed Pháp Tắc implementation contract.|

## Gate 4 acceptance (local)
Score: 9/10. Backend build and canonical runtime packaging pass. Both required static suites pass, including 44 Python regressions. The feature suite passes all 49 paid upgrades, exact material totals, malformed/forged requests, duplicate receipts, same-request and conflicting CAS races, low-level lock, migration and character/server isolation. Godot passes shared server/client power fixtures across 11 aura levels and all five heroes; ordinary/DOT/true/shield damage; default/alias/refresh control durations; real hero entry and repeated loadout snapshots; cosmetic hiding; all five three-layer renders and the 256x250 golden frame. Existing dynamic aura, battle stats (desktop/mobile), tower combat parity, tower UI and feature unlock regressions pass. Battle stats regression expectations were corrected to the existing additive DEF-bonus formula (180 instead of 190); DEF gameplay was not changed.

OpenGL screenshots inspected: workspace `tmp/than_luan_ui.png` (maximum) and `tmp/than_luan_ui_upgrade.png` (current/next stats and material cost). Device safe-area scaling uses the existing UiDialog implementation. Real mobile hardware and live Nakama deployment remain release checks; no live player state or production configuration was changed.

Run: `node server/tests/test_than_luan.cjs` from the workspace, then `client/tests/run_than_luan_tests.ps1 -GodotExe <Godot console executable>`. The runner imports assets and executes six Godot regression scenes, using only explicit external server fixtures. Server and client retain their respective `tests/run_static_tests.ps1` entrypoints.

## Release order
Publish the mandatory `progression.than_luan` subtree before deploying the new runtime (profile reconciliation validates it), retain existing progression and all player records, then release the supporting client. Publish the `laws` display/tour/release definition last using the existing config-release workflow and compatibility gate. The seed file represents the final enabled state, not permission to reseed players. `items.json` updates only fragment descriptions. No SQL schema migration is required. Missing or invalid progression blocks bootstrap/upgrades instead of supplying local defaults.

## Screen acceptance 1.1.0
Independent `scenes/ui/ThanLuan.tscn` uses `ThanLuanScreen` and replaces the former dialog class. Home navigates directly to the scene, Back/Escape returns Home, content scrolls separately from fixed actions, and source requests fence late callbacks by character scope and scene membership. Presentation reuses DamageBG with its decorative character disabled, UiBanner, UiTiledBorderCard, ButtonUI, UiSkin and AtlasRegistry assets. Approved hero/halo geometry is unchanged. The reference attachment was entirely black, so the design follows existing cultivation screens.

Godot import and six runtime regressions pass, including the independent-screen/fixed-action assertions and shared aura/stat/battle tests. Client static suite passes. OpenGL screenshot reviewed at `tmp/than_luan_screen.png`. No backend gameplay/config deployment was required for this presentation change.

## Reference-layout acceptance 1.2.0
The second supplied reference replaces the earlier vertically stacked design: independent screen with outer frame, two-column hero and attribute area, inline material/success/upgrade band and lower rules. Preview arrows wrap across the five aura tiers and preserve all approved layer proportions and head-relative placement. Badge indicates owned versus preview. The level/50 progress bar is presentation only. Only the actual next-level fragment cost is shown; no gold/charm costs or 80% chance were introduced.

Godot feature regression passes, including left/right preview wrapping and upgrade-band placement; rendered OpenGL screenshot inspected at `tmp/than_luan_reference_screen.png`. Client static suite passes. No backend changes or publication needed.

## Chance-upgrade acceptance 2.0.0
Backend build and feature regressions pass: failure with and without charm, gold/fragment/charm consumption, no level/stat downgrade, 100% cap, durable replay preserving outcome without RNG, changed charm identity rejection, revision fences, insufficient gold/charm and CAS rollback. Godot suite passes all six runtime scenes; the upgrade screen validates base and boosted chance, gold price, inventory rarity frames, and retains all aura/rendering checks. Client static suite passes. Full server static suite now passes, including 44 Python regressions. Two stale test expectations were aligned with existing C182: flash_sale has eight instant attachments, and one-hour boost-card shop pricing uses 500:1 while ordinary legacy pricing remains 250:1. Event-only bonus cards are excluded from the legacy directly priced valuation. No package or pricing gameplay data was changed by these test corrections.

Local development only: mandatory schema-v2 progression subtree and charm description were synced without changing player balances/levels; active release version advanced, Nakama restarted healthy, and upgrade RPC authentication verified. Production untouched. Updated illustrative screenshot: tmp/than_luan_chance_upgrade.png.

Final local acceptance: 9/10; schema-v2 chance/cost/charm behavior, complete backend and client static suites, six Godot feature/regression scenes, and rendered slot/chance UI pass. Production deployment remains outside this local test update.

## Combat integration acceptance 2.2.0
Backend build, both required static suites (44 Python regressions) and all six Godot feature scenes pass. New checks cover immutable server snapshot copies, level-34 lock, head-relative actor geometry, encounter-specific breakthrough rows, explicit empty campaign snapshots, shared HUD level/reduction and inspector level. Rendered HUD inspected at workspace tmp/aura_combat_hud.png; status remains above the HP frame. Local runtime restarted healthy; no player balances or progress changed. Cosmetic visibility continues to preserve permanent stats. Production was not deployed.

---

## Addendum v2.4.0 — Direct PostgreSQL Configuration & Web Admin Dashboard (Single Wheel)

Pháp Tắc (Thần Luân) giữ nguyên mô hình **1 vòng duy nhất** (`profile.than_luan { level, revision }` không đổi), đồng thời chuyển toàn bộ cấu hình từ JSON tĩnh sang bảng PostgreSQL để chỉnh sửa trực tiếp trên DB & Web Dashboard mà không cần can thiệp file `progression.json` hay rebuild server.

### 1. Schema PostgreSQL
- **`game_than_luan_config`** (`id = 'default'`): `unlock_level` (1..500), `max_level` (1..100), `charm_item_id`, `charm_multiplier` (1.0..10.0), `updated_at`.
- **`game_than_luan_levels`** (`level` PK 1..100): `aura_id` (`tl_1`..`tl_5`), `gold_cost` (BIGINT/DECIMAL string), `success_rate` (0..100), `materials_json` (`[{ item_id, quantity }]`, hỗ trợ nhiều nguyên liệu mỗi cấp), `persistent_damage_reduction`, `dot_damage_reduction`, `control_duration_reduction` (cap `0..0.95` bảo toàn EHP).
- **`than_luan_admin_audit`**: lịch sử thao tác quản trị (who, payload, timestamp).
- Migration & Stored Proc: `server/tools/refactor_than_luan_tables.sql`, `server/tools/migrate_than_luan_v2.js`, `server/tools/seed_than_luan_v2.sql`.

### 2. Backend Nakama & Overlay
- `than_luan_admin_rpc.ts`: khởi tạo schema qua `createThanLuanTables(nk)` và expose 3 RPC quản trị (`admin_than_luan_get`, `admin_than_luan_save`, `admin_than_luan_material_list`).
- `progression_rpc.ts` & `config_rpc.ts`: `thanLuanConfig(nk)` đọc ưu tiên từ bảng quan hệ (vẫn fallback về `game_config['progression']` cho test độc lập khi bảng chưa tồn tại); `tlOverlayProgression` đồng bộ live config vào `get_game_config` (`progression` và `all`); `upgradeThanLuan` kiểm tra và trừ đa nguyên liệu động (`materials[]`), đồng bộ `max_level` và `unlock_level`.
- `combat_power.ts` & `CombatPowerService.gd`: thay ngưỡng cứng `>= 35` thành đọc động từ `progression.than_luan.unlock_level` (mặc định `30`).

### 3. Godot Client & Web Dashboard
- **Godot Client**: `ThanLuanRules.gd` và `ThanLuanScreen.gd` hỗ trợ động `unlock_level`, `max_level`, `charm_item_id`, `charm_multiplier` và hiển thị đa nguyên liệu (`materials[]`); vẫn giữ `VALID_AURAS = ["tl_1".."tl_5"]` và trần giảm sát thương/khống chế `<= 0.95`.
- **Web Admin (`/dashboard/than-luan`)**: `ThanLuanManager.tsx`, `modules/than-luan/*`, tích hợp `LevelFormulaDialog` (`supportsThanLuanStats`) để nhập công thức theo cấp `x` cho Vàng, Tỷ lệ %, 3 chỉ số kháng (%), và danh sách nguyên liệu.

### 4. Addendum v2.4.1 — Static Catalog Cache & Leaderboard Guard (2026-12-15)
- Wrap `get_than_luan_state` and `upgrade_than_luan` with `c277WithStaticCatalog` in `main.ts` so `thanLuanConfig`, `game_heroes`, `game_spirit_roots`, `game_meridian_*`, and `game_talismans` are served from the per-VM C277 static catalog cache instead of re-querying DB tables per request.
- `upgradeThanLuanPlan` only invokes `writePlayerLeaderboardRecords` when `upgraded === true`, avoiding synchronous Combat Power recalculation and 5 leaderboard writes on failed upgrade rolls.

