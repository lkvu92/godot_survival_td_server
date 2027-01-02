- [C383 Arc 3-5 creep openers](contracts/C383_EARLY_CREEP_AI.md) v1.0.0
- [C370 Bạch Thanh S1–S4 và Lĩnh Vực](contracts/C370_HERO10_S1.md) v1.3.0 ACTIVE
- [C369 Hero 7: Linh Cơ (Khôi Lỗi Sư · Hệ Thổ)](contracts/C369_HERO7_LINH_CO.md) v1.0.0 ACTIVE: `hero_7` nghề `khoi_loi_su`, hệ `earth`, giá 5,500 Gem & Lv.50, bộ chiêu S0–S4, triệu hồi targetable `HeroSummonActor`, Lĩnh Vực `domain_hero_7` nhịp 2.0s kèm trần phá giáp Special/Season Boss.

- [C368 Item Synthesis (Ghép Vật Phẩm)](contracts/C368_ITEM_SYNTHESIS.md) v1.0.0 ACTIVE: 14 công thức 3→1 một chiều (Linh Căn Thạch 5 hệ, Huyền Thiết, Mảnh Vỡ Pháp Tắc), 80%/70%, phí vàng 2,500/5,000, RPC `synthesize_item`.

- [DB Baseline v1 & Lifecycle CLI](../db/README.md) · [Báo cáo nghiệm thu E2E v1](reports/DB_BASELINE_V1_ACCEPTANCE.md): migration chuẩn `0000`–`0004` (`server/db/`), init data sạch reset `version = 1` (`rel_1_1_2b938299`), CLI `server/tools/db_lifecycle.py` (`db.ps1` / `db.sh`), `public.bootstrap_game_server` và kiểm thử Docker E2E 7/7 PASS dưới `ttl_game_runtime`.

- [C366 v0.3.0](contracts/C366_PROFESSION_SKILL_SCALING.md) ACTIVE (Gate 9.5/10) · [Nghề nghiệp](PROFESSIONS.md) · [Boss và Creep](ENEMY_PROFESSIONS.md) · [Kế hoạch](C366_IMPLEMENTATION_PLAN.md) · [Nghiệm thu P5](reports/C366_P5_ACCEPTANCE.md)

- [C365 Usage limits](contracts/C365_USAGE_LIMITS.md) v1.0.0 IN_PROGRESS

- [C121 v1.6.2 Android release verification and lore packaging](contracts/C121_ONLINE_ONLY_CONFIG.md)
- [C318 Hero Domain System (Lĩnh Vực)](contracts/C318_HERO_DOMAIN_SYSTEM.md) v1.0.2 (IN_PROGRESS): mở khóa User/Hero Lv.70, 30 cấp / 3 tầng, vật phẩm `domain_stone` & `domain_enhance_charm`, Pity `7.5%` cấp 30; **M1 Backend & M2 Client Core hoàn tất** (`DomainCombatController`, Clash Áp chế, `C308` verifier & Godot compile PASS).
- [C311 Full Talisman Overhaul](contracts/C311_TALISMAN_OVERHAUL.md) v1.2.0 (ACTIVE): passive `%` stats, `spirit` amplification, `damage_scaling` multi-stat + Boss cap, Option A alignments, 9-sheet shared VFX pack, redesigned `c311_v2/` + `#18/#24/#27` (`1200×1200`) sheets, and multi-wave/shockwave upgrades across all 30 talismans.
- [C310 Stat Engine V2](contracts/C310_STAT_ENGINE_V2.md) v2.2.2

- [C239 v1.10.0 · Arc 1–6 creep balance, seed and migration 388](reports/C239_ARC_BALANCE_388.md)
- [C239 species migration](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.10.1

[C105 v2.3.0](contracts/C105_PROGRESSION.md) covers daily stamina purchases.

[C105 v2.2.0](contracts/C105_PROGRESSION.md) documents compact Campaign reward receipts and replay after an inventory change.

- [C238 Balance X](contracts/C238_HERO_GROWTH_BALANCE.md) v1.3.0
- [C259 Arc 2 creep presentation balance](contracts/C259_ENEMY_CATALOG_ADMIN.md) v1.2.1: four shared creep visual sets are scaled to 50% in every encounter using those IDs.

- [C018 Leaderboard](../../client/docs/contracts/C018_LEADERBOARD_SYSTEM.md) v1.5.0. Top 15, cached reads, current profile identity and bounded ingress traffic.
- [C304 Four tribulation kits](contracts/C304_FOUR_TRIBULATION_KITS.md) v0.2.0 IN_PROGRESS: local config37; four kits, eight raster sheets, technical tests pass; campaign regression/device acceptance pending.
- [C295 Enemy cast policy](contracts/C295_ENEMY_CAST_POLICY.md) v0.2.0 IN_PROGRESS:2s warning/lock and interruption, Z04 unchanged.
- [Chu Tước — mô tả bộ skill](CHU_TUOC_SKILLS.md): runtime Z01–Z04 và kế hoạch báo né/ngắt đã duyệt; Niết Bàn Trọng Sinh giữ nguyên, ngoại lệ2s/ngắt.
- [C294 Arc7 mode skills](contracts/C294_ARC7_MODE_SKILLS.md) v0.2.0 IN_PROGRESS:86 fixed-element payloads,18 behaviours, boss phases and two transparent marks; deployment/device/balance pending.
- [C293 Arc6 Ngũ Tổ Quy Khư mode skills](contracts/C293_ARC6_MODE_SKILLS.md) v0.2.0 (IN_PROGRESS): technical implementation verified; 138 payloads, 600-wave fixture, reused atlas VFX; publication/device/balance pending.
- [C292 Arc 5 difficulty skills](contracts/C292_ARC5_MODE_SKILLS.md) v0.3.0 (IN_PROGRESS): earth traits, gravity fields, damage-break shell and destroyable nodes.
- [C291 Arc 4 difficulty skill behaviours](contracts/C291_ARC4_MODE_SKILLS.md) v0.1.0 (IN_PROGRESS): twelve metal trait candidates, runtime and VFX gates pending.
- [C290 Arc 3 difficulty skill behaviours](contracts/C290_ARC3_MODE_SKILLS.md) v1.0.0 (ACTIVE_LOCAL): twelve wood additions; local release 37, authenticated readback and technical gates verified.
- [C289 Arc 2 difficulty skill behaviours](contracts/C289_ARC2_MODE_SKILLS.md) v1.0.0 (ACTIVE): twelve water/ice additions, no raw snapshot overlays; local release 30 and technical gates verified.
- [C288 Arc 1 difficulty skill behaviours](contracts/C288_ARC1_MODE_SKILLS.md) v1.0.1 (ACTIVE): Arc 1 local technical implementation verified; twelve additions, preserved Normal, counterplay/lifecycle/VFX; raster polish and balance deferred.
- [C239 early creep curve](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.8.3: v2 creep HP/ATK/DEF ×0.85 through level 30, smoothly restored by level 40; bosses unchanged.
- [C239 Arc 2 Snow Mage cadence](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.8.1 reduces Snow Mage basic attack speed to 0.80 APS.
- [C285_RUINS](contracts/C285_RUINS.md) v1.10.1 · Trừ vé đánh tay khi thắng.
- [C239 Arc 1-10 balance](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.8.0: HP/ATK/DEF growth +30%/+15%/+15%, boss movement +15%; [C285 Ruins](contracts/C285_RUINS.md) v1.8.0 includes Bach Trach.
- [C239 enemy growth and explicit difficulty loadouts](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.7.6: Arc 1–8 creep and boss HP/ATK/DEF growth increases 15%; explicit skill lists replace inherited Normal templates across compilation, projection and frozen run inputs.
- [C237 boss economy rebuild](contracts/C237_ARC7_VAN_YEU_CO_LINH.md) v1.8.3: preserve existing Legend boss rewards and authored-element fragments; no seed/DB reward changes.
- [C221 Arc 6 creep scale](contracts/C221_ARC6_NGU_TO_QUY_KHU.md) v1.1.3: halve the visual scale of Snow Skeleton and Snow Mage in Arc 6.
- [C221 reward fixture maintenance](contracts/C221_ARC6_NGU_TO_QUY_KHU.md) v1.1.2: backend tests use current explicit boss awards; no runtime or reward changes.
- [C286 Khai Khiếu (Chu Thiên Tinh Đồ)](contracts/C286_MERIDIAN_SYSTEM.md) v1.1.0 (ACTIVE)
- [C285 Di tích](contracts/C285_RUINS.md) v1.9.0 (IMPLEMENTING) có cẩm nang Di tích và cấu hình hạn mức quảng cáo trên màn hình Bạch Trạch.
- [C198 current combat gates](contracts/C198_HERO_SKILL_DOCS_CURRENT.md) / [C220 card eligibility](contracts/C220_TACTICAL_SUPPORT_CARDS.md): existing Lv1 source behavior; stale regressions aligned without gameplay changes.
- [C239 regression difficulty](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md) v1.7.4 và [C237 bảo toàn nội dung authored](contracts/C237_ARC7_VAN_YEU_CO_LINH.md) v1.8.2: kiểm đúng offset +5/+10 hiện có, giữ tên/mô tả đã chỉnh khi build Arc 7; không sửa gameplay hay publish catalog.
- [C280 Huyền Thưởng Bảng DB & Admin](contracts/C280_BOUNTY_BOARD_ADMIN.md) v1.0.1 (ACTIVE): relational DB tables (`game_event_campaigns`, `game_event_quests`, `admin_event_campaign_audit`), migration 364 from `game_content_configs (id='events')` outside RPCs, C277/C224 preservation, Daily Ad Mission integration, and `/dashboard/events` management UI.
- [C279 Campaign Spawn Density and Pacing](contracts/C279_SPAWN_DENSITY_AND_PACING.md) v1.0.0 (ACTIVE): formation-gated spawn timers, non-designer serial batching, spatial lane clearance, and Arc 1–5 wave interval/start_delay normalization (`campaign_spawn_pacing.cjs`, C259 publish).
- [C178 Pháp Tắc / Thần Luân](contracts/C178_THAN_LUAN.md): v2.4.2 direct PostgreSQL configuration (`game_than_luan_config`, `game_than_luan_levels`), Nakama live overlay, `/dashboard/than-luan` admin UI (1 vòng duy nhất), và chuẩn hóa vàng nâng cấp `14,000..780,000` (`>= Pháp Bảo`).
- [C277 Log/Sanity/Query (Pure V4)](contracts/C277_LOG_SANITY_QUERY.md): ACTIVE v2.0.2; [Content Release Store, Snapshot V4 & Ledger V4](CONTENT_RELEASE_SNAPSHOT_V4.md) (Migrations `401`/`403`/`404`, `retired_operation_v4` TTL 90 ngày, Compact Wire); [Thiết kế tổng thể](LOG_SANITY_QUERY_DESIGN.md); [Ngữ nghĩa Combat Sanity](C277_COMBAT_SANITY_SEMANTICS.md); [Chính sách Retention & NĐ 147](C277_PRODUCTION_RETENTION_POLICY.md); [Dự toán 24 tháng V4](reports/C277_V4_BUDGET.md); [Checklist nghiệm thu V4](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md).
- [Fresh-cluster bootstrap coverage audit](reports/BOOTSTRAP_COVERAGE_20261112.md): confirmed privacy-setting omission, complete core counts and private gift import workflow; live repair/publication remain explicit.
- [C239 fresh local cluster v2 readiness](reports/C239_LOCAL_CLUSTER_V2_PLAN.md): guarded 70-stage migration, rollback rehearsal and 210 encounter checks; live apply remains explicit.
- [C119 empty-local-catalog repair evidence](reports/C119_EMPTY_LOCAL_CATALOG.md): plan and disposable PostgreSQL rehearsal; local apply remains explicit.
- [C119 v2.0.1 guarded local catalog repair](contracts/C119_CONFIG_SEED_INTEGRITY.md): explicit migration for empty catalogs with existing profile storage; public one-time seed guard unchanged.
- [C274 v1.2 callback gateway audit](reports/C274_CALLBACK_GATEWAY_AUDIT.md): ingress inventory, fixes, focused tests and provider/key/deployment dependencies.
- [C276 Controlled DB failback](CONTROLLED_DB_FAILBACK.md): global hold, assisted single-writer handover, pinned restore; provider adapters/live acceptance pending.
- [C274 Three VPS deployment](contracts/C274_THREE_VPS_DEPLOYMENT.md) v1.3.2 IN_PROGRESS. Covers node deployment, bounded bootstrap fallback, callback ingress and worker lease acquisition and renewal.
- [Implementation plan đối chiếu mã C274](IMPLEMENTATION_PLAN.md): v1.1.0; hiện trạng ba VPS, commands/data_center mới và roadmap fallback có giới hạn, audit retry/identity trước triển khai; không coi N-node/instant failover là đã có.
- [C274 implementation evidence](reports/C274_DEPLOYMENT_ACCEPTANCE.md): scoped tests, environment blockers and remaining production acceptance.
- [C2741.1 bounded fallback evidence](reports/C274_BOUNDED_FALLBACK_ACCEPTANCE.md): configured candidates, transport-only verification, generation/fence checks; Gateway and Godot results, live acceptance pending.
- [Kế hoạch triển khai ba VPS](THREE_VPS_DEPLOYMENT_PLAN.md): IN_PROGRESS; sv1 ưu tiên, sv2 dự phòng, PostgreSQL/PgBouncer/Redis trên VPS 3, backup S3 và khôi phục DB lên sv2; mã triển khai có, nghiệm thu VPS thật còn pending.
- C268 v1.2 uses C310 per-hero base SPD and additive growth. Enemy catalogs use SPD points. Skill flight stays deferred.
- [C268 Canonical SPD engine](contracts/C268_CANONICAL_SPD_ENGINE.md): 100 SPD = 1 attack/sec; factory/basic/CP units first, skill flight deferred.
- [C316 Hero combo ranges](contracts/C316_HERO_SKILLS_ORIGINAL_REWORK.md) v1.3.0
- [C267 Hero skill travel SPD](contracts/C267_HERO_SKILL_TRAVEL_SPEED.md): server-authored SPD multiplier for hero projectiles only.
- [C263 Tra cứu và trích xuất dữ liệu người chơi](contracts/C263_PLAYER_DATA_EXPORT.md): contract IN_PROGRESS; chưa triển khai hoặc nghiệm thu production.
- C232 3.4.0: vô hiệu hóa cleanup gameplay tự động sau archive trong mã; cần áp dụng migration SQL và triển khai service, kiểm thử integration và đường hard delete/server riêng.
- [Store Packages & Purchase Models Admin](STORE_PACKAGES_ADMIN.md): mô hình 3 loại mua (1 lần duy nhất, giới hạn chu kỳ, vô hạn), authoritative RPCs, bộ lọc quản trị và đồng bộ Godot client.
- [Arc creation workflow - C239/C240](ARC_CREATION_WORKFLOW.md): species growth, shared skills, stage/waves, element rules, testing, local rollout and UI evidence.

C251 1.1.0: individual consent withdrawal without OTP; scoped tests pass. B7/D5 full acceptance remains open.

C252 1.0.0 ACTIVE (desktop scoped): responsive catalog/HTTP decode workers; ~8s CPU validation no longer blocks UI. See client/docs/reports/C252_LOADING_PROFILING.md from workspace; Android profiling pending.

C251 1.0.0 LOCAL / TESTED_SCOPED: profile consent + OTP receipt + withdrawal; KYC confirmation last. External optional processing disabled; production acceptance open.

C245 1.3.1: header/TabUI/mobile icons/transaction-only scroll correction; UI regression fixtures PASS.

C245 1.3.0: mockup-inspired parchment history UI using existing utilities/assets; portrait fixture evidence PASS.

C245 1.2.0: account history cards and shared inventory pagination restored; cursor API unchanged, UI fixtures PASS.

C232 3.1.0 / C250 1.0.0: protected archive operations TESTED_SCOPED; runtime local deployed, production acceptance pending.

C250 operations: [runbook](ARCHIVE_RECOVERY_RUNBOOK.md), contract 1.0.0 TESTED_SCOPED; production recovery/IAM/offsite acceptance remains open.

- [C239 v1.4.1 correction](reports/C239_UI_ELEMENT_CORRECTION.md): restored creep HP/icon anchor, leftward secondary icons, boss elements below HP bar and single-element Arc 1.
- C239 v1.4 Arc 1 local migration: all ten stages, random/dual elements and native skills; ACTIVE. [Acceptance and UI proof](reports/C239_ARC1_ACCEPTANCE.md).
- C239 v1.2: creep/boss canonical atlas migration and native executor bindings; ACTIVE.
- [C240 Shared combat damage](contracts/C240_SHARED_COMBAT_DAMAGE.md): v1.0.2 · Hero Skill 0 deals 52.5% ATK through the shared neutral damage pipeline. [Usage](COMBAT_DAMAGE.md), [acceptance](reports/C240_ACCEPTANCE.md).
- [C239 Levelled enemies and shared skill atlas](contracts/C239_LEVELLED_ENEMY_FRAMEWORK.md): v1.7.1 explicit target-derived production rollout for 70 stages, C259 import/publication and protected rollback; ACTIVE. [Acceptance](reports/C239_ACCEPTANCE.md).
- [C239 production stage migration](reports/C239_PRODUCTION_STAGE_MIGRATION.md): 70 stages / 1,385 waves, enemy release 2 / config 21, backup and tested rollback (2026-11-06).
- [C237 Chu Tước rework](contracts/C237_ARC7_VAN_YEU_CO_LINH.md) v1.6.1: six-angle feather shots converge on the locked snapshot center; retains Lv60 campaign progression.
- [C196 v1.5 Skill 1 H4](contracts/C196_HERO4_SKILL_REBALANCE.md): phục hồi sát thương trực tiếp 40/55/70/85/100% ATK sau C238; giữ nguyên độc và hồi chiêu.
- [C238 Hero growth balance](contracts/C238_HERO_GROWTH_BALANCE.md) v1.1.3: [Lv1/30/50/70 simulation and exact curves](HERO_STATS_CURRENT.md), approved H2/H4 growth, shared catalog integrity; [production rollout verified](reports/C238_PRODUCTION_ROLLOUT.md).
- [C237 Arc 7 Van Yeu Co Linh](contracts/C237_ARC7_VAN_YEU_CO_LINH.md) v1.4.1 ACTIVE: fixed Lv60 baseline, seven creeps, random elements, Bach Ho stage 5 and Chu Tuoc stage 10.
- [C234 Gift codes](contracts/C234_GIFT_CODES.md): server management, atomic mail redemption, welcome/opening/tester campaigns and Profile dialog. [Operations](GIFT_CODES.md) · [Validation](reports/C234_GIFT_CODES_VALIDATION.md).
- [C134 stamina storage cap](contracts/C134_RESULT_AD_SYSTEM_CONFIG.md) v1.0.2: storage 200, natural regeneration 30; daily-pack/current/legacy grants and regression expectations aligned.
- [C232 Verified account identity](contracts/C232_ACCOUNT_IDENTITY.md): Google signup collision protection, verified email registration and account deletion; v1.1.0 jade/gold production mail templates. [Validation and SMTP status](reports/C232_ACCOUNT_IDENTITY_VALIDATION.md).
- [Arc 6 Ngũ Tố Quy Khư plan](ARC6_NGU_TO_QUY_KHU_PLAN.md) and [C221](contracts/C221_ARC6_NGU_TO_QUY_KHU.md) v1.1.1: mixed-element campaign, per-stage Lv51–60 shared creep-stat curves, and Arc 2 ice variants rendered at their source size.
- [C220 Tactical support cards](contracts/C220_TACTICAL_SUPPORT_CARDS.md): three-tier support, status accuracy and healing reduction.
- [C176 local readiness](reports/C176_LOCAL_READINESS.md): local config v4 and native Nakama/PostgreSQL smoke PASS.

- [Kỹ năng 10 hero](HERO_SKILLS_CURRENT.md) · [Chỉ số V2](HERO_STATS_CURRENT.md) · 40 kỹ năng, thẻ chọn kỹ năng Việt, Anh, Trung cho 10 nhân vật và Lĩnh Vực.
- [C198 Current hero documentation](contracts/C198_HERO_SKILL_DOCS_CURRENT.md) v1.3.0: đối chiếu source và thay đường dẫn ưu tiên khỏi snapshot cũ.
- [Feature unlock operations](FEATURE_UNLOCKS.md): published settings, migration, system mail and tour ACK.
- [C176 Feature unlocks](contracts/C176_FEATURE_UNLOCKS.md): v1.0.1 ACTIVE. Profile loads check eligibility and delivery markers before scheduling reconciliation. A stable load does not write player storage. Actual changes use the existing versioned write and audit paths.

# Server documentation

- [C181 Tâm Ma Tháp V2](contracts/C181_TRIAL_TOWER_V2.md) v2.1.0 ACTIVE · [Nghiệm thu](reports/C181_V2_ACCEPTANCE.md) · Quản trị 30 tầng, tỷ lệ sát thương, Hero ID, Thần Luân, Lĩnh Vực và phần thưởng.
- [C181 Trial Tower 30 floors](contracts/C181_TRIAL_TOWER_30_FLOORS.md): three ten-floor fragment bands, 3.60× final scaling and server-authoritative 1–30 challenge/sweep.
- [C182 Reward boost-card shop](contracts/C182_REWARD_BOOST_CARD_SHOP.md): 1-hour 10%/25% EXP and Gold cards, Gem-to-Gold ratio 1:500, direct-shop whitelist and event-pack-only high cards.

- [C180 Hero 1 Ice Domain layers (historical, superseded by C316)](contracts/C180_HERO_1_ICE_DOMAIN_LAYERS.md): slot 3 support field, level-scaled duration/cooldown/radius/debuffs and owner-specific replacement (C189).

- [C177 Tower test entries](contracts/C177_TOWER_TEST_ENTRIES.md): protected admin grant capacity, standard daily recovery unchanged.
- [C179 Campaign tank HP](contracts/C179_CAMPAIGN_TANK_HP.md): tank base HP is 1.5x its arc grunt, including a 1.75x effective cap after spawn buffs.

- C171 v1.0.1: Sa Thạch Toái Kích flight speed 420 → 630 for both earth bosses.

- C158 v1.1.2: Eight skulls at distinct positions; sequential launches at 0.15s intervals.

- C158 v1.1.1: U Hồn Phệ Cốt uses eight skulls, 35% direct ATK and flight speed 540.

- [C162 Hero skill damage curves and dual descriptions](contracts/C162_HERO_SKILL_DAMAGE_CURVES.md) v1.2.0

- [C159 Inventory stack consolidation](contracts/C159_INVENTORY_STACK_CONSOLIDATION.md) v1.0.0: stack fungible items, consolidate scoped inventory and preserve instance equipment.

- [C158 Arc 3 wood creep skills](contracts/C158_CREEP_WOOD_SKILLS.md) v1.0.0: poison bolts, life-draining vines, poison swamp and homing skulls use server-authoritative skill data.

- [C157 Arc 2 ice creep skills](contracts/C157_CREEP_ICE_SKILLS.md) v1.0.0: ice claws, bolts, pillars, Cực Băng Tam Trọng Thiên and Băng Linh Lung use server-authoritative skill data.

- [C156 Campaign mode stat multipliers](contracts/C156_CAMPAIGN_MODE_STAT_MULTIPLIERS.md) v1.1.0: Normal/Epic/Legend apply `1.00× / 1.25× / 1.50×` to every enemy HP, ATK, and DEF.

- [C155 Arc 3–5 boss stat reduction](contracts/C155_ARC_3_5_BOSS_REDUCTION.md) v1.0.0: campaign boss HP, ATK, and DEF are reduced by 30%; timing, rewards, and EXP are unchanged.

- [C154 Unified defense curve](contracts/C154_UNIFIED_DEFENSE_CURVE.md) v1.0.0: live damage, tribulation, and combat power use `100 / (100 + DEF)`; talisman DEF is synchronized.

- [C143 Multi-server](contracts/C143_MULTI_SERVER.md): v1.5.3 IN_PROGRESS — realm naming catalog and authoritative selection names; scoped item-request dedupe included; operator-authorized VPS S1 cutover recorded in [migration runbook](S1_MIGRATION_RUNBOOK.md).

- [Kế hoạch triển khai nhiều server logic](MULTI_SERVER_IMPLEMENTATION_PLAN.md): DRAFT — định danh account/server, tích hợp backend/client, migration S1; mục 15 đặc tả API create/disable/reset/delete/cleanup, generation, dry-run và integration test.

- [C142 Admin skill test](contracts/C142_ADMIN_SKILL_TEST.md): read-only admin access RPC and no-reward Arc 0 test stage.

- [C121 Online-only configuration](contracts/C121_ONLINE_ONLY_CONFIG.md) v1.0.2: profile loading never grants Thanh Phong Kiếm to new or empty inventories.

- [C141 Hero skill 1 range](contracts/C141_HERO_SKILL1_RANGE.md) v1.1.0: every hero skill 1 is constrained to 60--70% of the design viewport height and at least 15% above basic attack range.

- [C138 Local deployment](contracts/C138_LOCAL_DEPLOYMENT.md) v1.0.0: isolated local Compose stack and `deploylocal.ps1`.

- [System Settings — quảng cáo nhận thưởng](SYSTEM_SETTINGS.md): trường cấu hình, mặc định, quota, ví dụ chỉnh và publish.

- [C134 Result ads and System config](contracts/C134_RESULT_AD_SYSTEM_CONFIG.md): v1.0.1, stamina ads +15 (three/day), victory x2 rewards (five/day) and centralized ad amounts/limits.

- [C109 Store catalog](contracts/C109_STORE_CATALOG_PURCHASE_ORDER.md) v1.1.2: Production verifier package and read-only Google credentials; resource rewards and 30 daily claim windows unchanged.

- [C133 Run lifecycle](contracts/C133_RUN_LIFECYCLE.md): explicit abandon and login recovery; refresh never ends combat.

- [C105 Progression](contracts/C105_PROGRESSION.md) v2.1.1: Diễn Võ Trường grants no permanent EXP; campaign Epic/Legend EXP is 2.25×/3.5× Normal, with User EXP thresholds x5 and first-clear EXP x2.

- [C131 Single login](contracts/C131_SINGLE_LOGIN.md) v1.1.0: signed login generations and realtime login-change push without polling.

- [C131 Single login](contracts/C131_SINGLE_LOGIN.md) v1.1.0: signed login generations and realtime login-change push without polling.

- [C132 Docker runtime build](contracts/C132_DOCKER_RUNTIME_BUILD.md) v1.0.0: build and verify Nakama runtime in Docker before deploy/start/restart.

- C129 v1.2.2: three upgrade charms published locally at 75,000 Gold or 300 Gems; store_purchase atomically settles 1â€“99 catalog bundles and binds replay to quantity; C130 v1.3.0: authoritative 24-hour EXP/Gold gameplay reward boosts with replacement confirmation.

- [C130 Consumable use](contracts/C130_CONSUMABLE_USE.md) v1.3.0 — transactional use, permanent cultivation sources, reward boosts and left vertical item rail. [Item guide](items/CONSUMABLES.md).

- [C129 Consumable store](contracts/C129_CONSUMABLE_STORE.md): item rarity/prices, Gold/Gem alternatives, item-paid renames and talent reroll.

- [C124 Public proxy network](contracts/C124_PUBLIC_PROXY_NETWORK.md) v1.0.0: shared Nginx network and stable game service aliases.

- [C119 Config and seed integrity](contracts/C119_CONFIG_SEED_INTEGRITY.md) — v2.0.0, one-time atomic initialization; preserve existing DB and deleted rows.
- [Repository split](../REPOSITORY_SPLIT.md).
- [Seed, remote settings and publication commands](SEEDING.md).

- [C121 Online-only gameplay config](contracts/C121_ONLINE_ONLY_CONFIG.md) - version 1.0.1; supersedes offline fallback.
- [C121 Online-only gameplay config](contracts/C121_ONLINE_ONLY_CONFIG.md) - version 1.0.0; supersedes offline fallback.

- [C123 Runtime secret binding](contracts/C123_RUNTIME_SECRET_BINDING.md) v1.0.0: use existing .env keys without logging or committing values.

- [C123 Account password setup](contracts/C123_ACCOUNT_PASSWORD.md) v1.1.0 IN_PROGRESS - Google proof, same account email login and Login-style UI.

- [C125 Player names](contracts/C125_PLAYER_NAMES.md) v1.2.0 - persistent Google game names, one-time rename and bilingual profanity filter.

- [C135 Weekly leaderboard rewards](contracts/C135_WEEKLY_LEADERBOARD_REWARDS.md) v2.0.0: dedicated `leaderboard_reward_lists` DB configuration per `(server_id, board_id)` across 6 boards, `active_date < now()` latest resolution, weekly snapshots and admin CRUD RPCs.

- [Weekly rewards operations and Settings](WEEKLY_LEADERBOARD_REWARDS.md): approved default reward table, dedicated DB management via `/dashboard/leaderboards`, legacy migration and scheduler installation.

- C135 v2.0.0: decoupled `leaderboard_rewards` from `remote_config_settings` / `remote_config_releases` into `leaderboard_reward_lists` & `leaderboard_reward_audit`.
- C135 v1.0.1: production users.display_name ambiguity regression and retryable weekly dialog errors.

- [C137 Layered talisman skills](contracts/C137_LAYERED_TALISMAN_SKILLS.md): skills 16, 26-30, phase damage, statuses and four-layer assets.

- [Stage campaign rules](STAGE_RULES.md): mở khóa arc/mode/stage, nhóm thưởng độc lập, một hệ đá mỗi lần clear và bảng tỷ lệ Legend boss. [C144 Stage sweep](contracts/C144_STAGE_SWEEP.md): v1.6.3 ACTIVE. Instant finish can retry one confirmed version conflict using fresh state and the original max_cost_gems. When a debit leaves full stamina, regeneration starts at the debit time. Instant-finish notifications report committed state.

- [Stage sweep operations](STAGE_SWEEP.md): worker deployment, recovery, queue diagnostics and HP authority.

- C144 v1.0.2: daily ticket rewards 5/15, Huyen Thien Cac 20 gems per ticket; dedicated Tickets filter. Build, daily entitlement/store replay/CAS and static checks PASS.

- C144 v1.0.3: shared cards shop category and live ticket offer correction.

- [Campaign sweep operations](STAGE_SWEEP.md): worker, catalog deployment, configuration and diagnostics. [Player guide](../../client/docs/STAGE_SWEEP.md).

- [C147 Mailbox](contracts/C147_MAILBOX.md) v1.2.0 ? atomic claims, expiry, campaigns, shared WebSocket, immediate VIP rights and mail-claimed pack rewards (ACTIVE).

- [Mailbox operations](MAILBOX_OPERATIONS.md): rollout, worker, settings, admin delivery, campaigns and validation.

- C144 v1.0.4: server-derived completion loot preview includes ticket outcomes and actual fragment probabilities.

- C144 v1.4.0: double-click sweep minimap to confirm instant completion, 5 gems per unfinished timed round, atomic server settlement.

- C144 v1.4.1: request-scoped completion-loot query reuse fixes configuration sync timeouts.

- [C148 Creep fire skills](contracts/C148_CREEP_FIRE_SKILLS.md): authoritative attack_skill JSONB migration, enemy seed roundtrip and config normalization.

- C148 v1.1.0: Arc 1 fire skills in normal/epic/legend, current-server restore and thirty campaign combinations.

- C148 v1.1.1: crop legacy ranged fireball sheets and animate legacy-config pyromancer presentation.

- C148 v1.1.2: fireball size x2, claw size x0.5, lava brute stomp/rings grounded at feet.

- C110 v2.2.0: progressive server-configured Thi?n Ki?p boss defense, base100 and15% per additional wave.

- [C149: Campaign wave role unlocks](contracts/C149_CAMPAIGN_WAVE_ROLE_UNLOCKS.md): wave1?3 no rushers/tankers;4?6 no tankers; all existing per-wave counts preserved.

- [C150: Deploy seed/publish forwarding](contracts/C150_DEPLOY_SEED_PUBLISH.md): `publish` shortcut seeds and publishes without restarting; optional reviewed settings.

- [C151: Progressive spawn cadence](contracts/C151_PROGRESSIVE_SPAWN_CADENCE.md): slower early batches, unchanged creep counts and EXP.

- [C152: Halve opening waves](contracts/C152_HALVE_OPENING_WAVES.md): halve wave1?3 creep totals across all five arcs, per-creep EXP retained.

- [C153: Exact campaign wave EXP](contracts/C153_EXACT_CAMPAIGN_WAVE_EXP.md): v1.1: unchanged exact wave EXP; in-run thresholds now come from server combat_leveling rules.
- [C167 Tower sweep](contracts/C167_TOWER_SWEEP.md): campaign/tower mutual exclusion, dynamic EXP, entry reservations and boss ticket drops.
- [C160 Trial Tower Status](contracts/C160_TRIAL_TOWER_STATUS.md) v1.1.0: scoped progress, 20 floors, reward-display curve and server daily tickets.
- [C161_TRIAL_TOWER_CHALLENGE](contracts/C161_TRIAL_TOWER_CHALLENGE.md) v1.4.0 · Trừ vé đánh tay khi thắng.
- [C161 Trial Tower Challenge](contracts/C161_TRIAL_TOWER_CHALLENGE.md): authenticated tower runs and atomic progress settlement.
- C161 v1.1.0: validated 19-pick builds, independent priority AI, five-second pre-combat countdown.
- C161 v1.2.0: validated large-world arena geometry included in issued tower runs.
- C161 v1.3.0: both tower builds use only the selected owned hero's persistent skill unlocks.
- [C163 Additive combat bonuses](contracts/C163_ADDITIVE_COMBAT_BONUSES.md): server-owned sources, shared base-relative client combat modifiers.
- [C164 Tower mirror and manual controls](contracts/C164_TOWER_MIRROR_AND_MANUAL_CONTROLS.md): authoritative mirror attributes/root snapshots, run rules v2.
- [C165 Tower floor balance](contracts/C165_TOWER_FLOOR_BALANCE.md) v1.1.0: separate10% stats/5% speed steps, first-floor70%, rules v4.
- [C166 — Contract tổng thể Tháp Thí Luyện](contracts/C166_TRIAL_TOWER_FEATURE.md): nguồn chuẩn liên client/server cho luật hiện hành và phần còn thiếu.

- [C168 Arc 4 Kim hệ](contracts/C168_CREEP_METAL_SKILLS.md)

- [C169 Arc 5 earth creep skills](contracts/C169_CREEP_EARTH_SKILLS.md)

- [C171 Arc 5 boss skills](contracts/C171_ARC5_BOSS_SKILLS.md)

- [C172 Primordial Wraith skills](contracts/C172_PRIMORDIAL_WRAITH_SKILLS.md)

- [C173 Currency pricing](contracts/C173_CURRENCY_PRICING.md)

- [C158 wood skills v1.1.0](contracts/C158_CREEP_WOOD_SKILLS.md): compact target-centered thorn ellipse and authoritative presentation dimensions.

- [C178 — Pháp Tắc](contracts/C178_THAN_LUAN.md): shared survival progression, five-tier aura, shared combat HUD and dedicated Pháp Tắc Phù icon; legacy internal key remains `than_luan`.
- [C183 Hero 3 falling seal](contracts/C183_HERO_3_FALLING_SEAL.md) v1.0.2: same three-wave mechanics, current skill2 cooldown8/7.5/7/6.5/6s under C195.
- C183 v1.0.1: halve Hero 3 Skill 2 sword-burst duration at all five levels.
- [C184 Hero 4 Venom Vortex](contracts/C184_HERO_4_VENOM_VORTEX.md) v1.0.1: C196 vortex2.5s/five ticks,20% stun and additive ATK poison capped5000 DPS.

- [C185 Hero 1 skill unlocks](contracts/C185_HERO_1_SKILL_UNLOCKS.md) v1.0.1: historical gate change; superseded by C189: persistent levels 1/10/20/30, combat levels 1/5/10/15.

- C158 v1.1.3: both boss swamps start at 3s/range 500; Hydra souls start at 3s/range 600 with 15% explosions; Hydra regeneration 0.5% max HP/s.

- [C186 Hero EXP cap and test](contracts/C186_HERO_EXP_CAP_TEST.md) v1.0.0: cap stored EXP; restricted two-account hero level test.

- [C187 Hero 2 skill 1 spread](contracts/C187_HERO_2_SKILL1_SPREAD.md) v1.0.0: adjacent rays 10 degrees; full three-ray cone 20 degrees.

- [C188 Hero 2 Phoenix](contracts/C188_HERO_2_PHOENIX_RANGE.md): radius 100/115/130/145/160; cast range 700, travel 1024.

- [C189 Hero 1 skill order](contracts/C189_HERO_1_SKILL_ORDER.md) — permanent gates 1/10/20/30. See C316 for slot 3 and the [current skill tables](heroes/HERO_1.md).

- [C192 Arc difficulty unlocks](contracts/C192_ARC_DIFFICULTY_UNLOCKS.md): clear all Normal in an arc for Epic and all Epic for Legend; each mode requires the previous stage in that mode.

- [C193 Feature milestones/tours](contracts/C193_FEATURE_MILESTONES_TOURS.md): v1.0.4 ACTIVE. Read-only profile reconciliation detects legacy state and missing breakthrough delivery markers. The same rules drive atomic entitlement, mailbox and tour writes.

C193 1.0.3: sweep tour stage focus takes precedence over latest-unlocked scroll.

C180 v1.0.1: support-only ice domain level curves and owner-specific recast cleanup.

C189 v1.0.1: Hero 1 projectile mastery rebalance, probabilistic freeze and lotus damage.

- [C194 Arc 5 creep roster](contracts/C194_ARC5_CREEP_ROSTER.md): four authored creeps, Amber replaces campaign wraith.

- [C195 Hero 3 skill rebalance](contracts/C195_HERO3_SKILL_REBALANCE.md): fixed-speed fan, new cooldown/damage curves and formation movement.

- [C196 Hero 4 rebalance](contracts/C196_HERO4_SKILL_REBALANCE.md): skill curves, capped traps and additive-ATK poison vortex.

- [C197 Hero 5 rebalance](contracts/C197_HERO5_SKILL_REBALANCE.md): finger explosion, delayed runes, palm/crack/propagating waves.

C197 v1.1.0: fixed golden phantom, 0.5s protection, actual-hit repeat damage and consecutive target marks.

- C197 v1.1.1 ACTIVE: Hero5 rune HP per pulse is 0.2/0.3/0.6/0.8/1 percent; all five levels confirmed.

- [C199 Hero5 asset grid](contracts/C199_HERO5_ASSET_GRID.md): canonical impact artwork, 3x3/400px frames and scoped normalization cache.

- [C200 Hero4 asset grid](contracts/C200_HERO4_ASSET_GRID.md): v1.1.0: six animation sheets at3x3/400px including the updated needle; UI icons stay whole-image.

- [C201 Hero5 finger display size](contracts/C201_HERO5_FINGER_DISPLAY_SIZE.md): compensate tiny legacy scale after400px frame normalization.

- [C202 Hero5 palm/mark size](contracts/C202_HERO5_PALM_MARK_SIZE.md): stage1 palm2x; initial target mark0.7x, all levels.

- [C203 Hero5 Skill3 double size/range](contracts/C203_HERO5_PALM_DOUBLE.md).

- C142 v1.0.2: Test 2 account allowlist includes lkvu921@gmail.com.

- C199 v1.1.0: Skill4 punches use skill4_effect1, play once and hold last frame.

- C203 v1.1.0: Skill3 visual scales reduced20%; combat ranges retained.

- C195 v1.1.0: Hero3 Skill1+30% speed; ordinary Skill3 swords-30%.

- C196 v1.1.0: Hero4 Skill3 artwork40% smaller.

- [C204 Law battle entry](contracts/C204_LAW_BATTLE_ENTRY.md): preserve run aura; remove CharacterSelect aura.

- C204 v1.1.0: tower, admin-test loadout and breakthrough Law coverage.

- C204 v1.2.0: visible world aura above map; remove Law HUD text.

- C204 v1.3.0: no Law effects on Home/Profile/Tower/hero-select avatars.
- [C218 Campaign wave pressure](contracts/C218_CAMPAIGN_WAVE_PRESSURE.md) v2.4.0 IN_PROGRESS: Arc 2 targets Normal Lv10–19 with runtime-corrected stage factors 0.45–0.85; benchmark v4 recommendations must be regenerated. [Kế hoạch triển khai](C218_CAMPAIGN_PRESSURE_IMPLEMENTATION_PLAN.md).

- [C130 v1.4.0](contracts/C130_CONSUMABLE_USE.md): Đột phá dùng vật phẩm chiến đấu và một Hồi Sinh Phù mỗi lượt; server kiểm tra encounter, cooldown, thời hạn và giao dịch chống trừ lặp.

- [C130 v1.5.0](contracts/C130_CONSUMABLE_USE.md): dialog bổ sung thể lực ưu tiên dùng nhanh Thể Lực Đan trong kho, mặc định tối đa 2 viên, chọn số lượng và xem trước thể lực nhận.

- C110 v2.2.1: shared EXP settlement initializes milestone breakthrough previews immediately, including sweep rewards.

- [C222 Boss skill ranges](contracts/C222_BOSS_SKILL_RANGE.md): skill 1 range 700, skill 2 range 550.

- C144 v1.4.4: result summaries preserve campaign/tower sweep ticket rewards separately from ad-multiplied loot.

- C196 v1.2.0: Hero4 Skill2 piercing and linear distance damage 100%?30%.

- [C223 VIP card Auto/Manual](contracts/C223_AUTO_CARD_PICK.md): VIP4 local preference and offered-card priority.

- C157 v1.0.1: ghost_medium (Arc2 final boss) receives both Water boss skills.

- C223 v1.1.0: horizontal utility actions, clean skill levels and centered cooldown labels.

- [C224 VIP benefits and milestone mail](contracts/C224_VIP_BENEFITS_MILESTONES.md): +10% per VIP, one-time gifts1–9 and Home preview.

- C224 v1.1.1: Home VIP handles paired mouse/touch release without closing its new dialog.

- C223 v1.1.1: gameplay actions use one aligned vertical column with equal spacing.
- C223 v1.1.2: card selection follows Settings without showing a redundant Auto/Manual control.

- [C225 Level 79](contracts/C225_LEVEL_70.md): persistent caps 79, aligned 8 realms (1–9 Luyện Khí .. 60–69 Bán Tiên, 70–79 Chân Tiên), max-level EXP accumulation and Home breakthrough spotlight.

- C196 v1.3.0: halve Skill1 poison, Skill2 art +30%, Skill4 combat unlock15 and ground vortex below hero.

- [C227 Ordered wave spawning](contracts/C227_ORDERED_WAVE_SPAWNING.md) v1.0.1: USER_VERIFIED_PASS 2026-11-04. Metadata/Arc6 tests PASS; full-suite and deployed revision verification remain open.

- [C015 v1.16.0 — Cân bằng Hạ phẩm ID 2–15](contracts/C015_TALISMAN_EQUIPMENT_SYSTEM.md): baseline mới, tích hợp và nghiệm thu lần lượt bốn nhóm; IN_PROGRESS.
- [C130 Consumable effects](contracts/C130_CONSUMABLE_USE.md) v1.6.0: 5s healing cooldown and shared hero buff icons with actual remaining lifetime.

- C015 v1.16.1: xác nhận 15 asset pháp bảo 1200×1200, 9 frame 400×400; atlas và region đã đồng bộ.

- C015 v1.16.2: Hấp Huyết Thứ Hạ phẩm dùng dây gai 400px/frame, hit/heal một lần ở 0.21s.

- Trung phẩm ID 16–25: [kế hoạch/data đề xuất 31 tầng theo asset thực tế](plans/MID_TIER_TALISMAN_SKILLS.proposed.json); giữ hệ catalog, DRAFT_NOT_SEEDED.
- [C218 runtime recommendations](contracts/C218_CAMPAIGN_WAVE_PRESSURE.md) v2.4.1: explicit Arc 6 calibration; default catalog write remains Arc 1–5 with fingerprint checks.

- [C230 Mid-tier talisman gameplay](contracts/C230_MID_TIER_TALISMAN_SKILLS.md): C015/C230 IDs 16-25 DONE per user confirmation 2026-11-04.
- [C218 historical recommendation DB update](contracts/C218_CAMPAIGN_WAVE_PRESSURE.md) v2.4.2: selective local Arc 1–5 power update with backups and unchanged active settings.
- [C196 Hero4 damage redistribution](contracts/C196_HERO4_SKILL_REBALANCE.md) v1.4.0: halve Skill1 direct hit; move half Skill2/3 direct damage into poison while preserving isolated raw budgets and Skill2 range falloff.

- C232 v1.2.1: validate email links before showing credentials; report registered email conflicts.

- C232 v1.2.2: login account-deletion/support buttons share the login action asset.

- C232 v1.2.3: VPS identity deploy command and explicit disabled-service diagnostics.

C164 v1.1.0: Tower elemental combat training cycle (water/fire/earth/wood/metal).

C015 v1.18.0: talisman and element enhancement gold x1000.

- [C237 Bach Ho rework](contracts/C237_ARC7_VAN_YEU_CO_LINH.md) v1.7.0 ACTIVE: triple punches, tracking claws, four directional kicks, player-HP-triggered Cuong Da; two new layered VFX sheets.
- C237 v1.7.1: reserve Cuong Da seal for HP-triggered B04; explicit outward wave expansion, six pulses; distinguish B02 speed buff.
- C237 v1.8.0: Cuong Da uses boss/caster HP below50%, activates through every control state immediately on nonlethal damage; supersedes player-HP interpretation.
- C237 v1.8.1: protect Phoenix Z04 lethal passive through control, exact four expanding waves and50% revival after4s; prevent duplicated wave0.

- C224 v1.3.2: one bounty claim and correct item display names from the server or item catalog; no raw item IDs in reward text.

- C173 v1.1.0: Gold Vault new-purchase reward is 2.5M Gold; existing paid snapshots preserved.

- C173 v1.2.0: exact 4/7 daily reward bundles and 2.5M Gold Vault; pricing revision 250002.

- C239 1.6: role baselines and multi-element boss stats (see contract).
- [C242 health reminders](contracts/C242_HEALTH_REMINDERS.md): account activity heartbeat and 30/60-minute reminders.
- [C243 Soft Gate 1.2.0 — account profile reminder](contracts/C243_SOFT_GATE.md): lobby preview, mock OTP/guardian and server time admission.
- [C244 payment reconciliation](contracts/C244_PAYMENT_RECONCILIATION.md): B1 read-only report and policy.
- [C245 Account history](contracts/C245_ACCOUNT_HISTORY.md): B2 customer lookup and server-authoritative summaries.
- [C246 Google financial records](contracts/C246_GOOGLE_FINANCIALS.md): v1.1.1 verified GPA binding and sandbox labels, trusted order totals/refunds, `is_test_purchase`/`accounting_class` separation, 10-year `ON DELETE RESTRICT` retention, Google Play settlement breakdown (`buyer_total`, `buyer_tax`, `base_price`, `platform_fee`, `estimated_payout`) and B1/B2 integration.
- [C247 Protected profile lifecycle](contracts/C247_PROFILE_LIFECYCLE.md): B3 owner lookup, masked phone, atomic audit and re-verification.

# C248 SpeedSMS OTP: [contract](contracts/C248_SPEEDSMS_OTP.md)

# C249 retention assessment: [contract](contracts/C249_RETENTION_ASSESSMENT.md)

- C232 v2.0.0 (LOCAL / TESTED_SCOPED): 14-day configurable soft delete, identity reservations, proof-based restoration and encrypted archive gate before operational purge; B6 acceptance still open.

- C232 v3.0.0 DESIGN: [archive lifecycle](ACCOUNT_ARCHIVE_LIFECYCLE.md),14-day soft delete → archive/release identity → gameplay cleanup after3 calendar months; runtime remains v2.0 pending implementation/evidence.

- C232 v3.0.1 core LOCAL/TESTED_SCOPED: native atomic archive/release, daily3-month gameplay cleanup retaining users/finance, native API/session guards, scoped host hold/retry; phase-v3 evidence. Production/legal/backup acceptance still open.

- C2391.6.1: seed preserves deployed v2 stage/wave metadata against legacy inputs; mixed-schema loading regression repaired locally and rechecked via DataRegistry.

# C250 archive operations/recovery

[Contract C250](contracts/C250_ARCHIVE_RECOVERY.md): protected expiry/key rotation/DB roles and isolated encrypted restore drill; production acceptance pending. [Seed/loading repair](reports/C239_SEED_LOADING_REPAIR.md) records C2391.6.1 regression verification.

C255: [Gameplay VIP config](contracts/C255_GAMEPLAY_VIP.md) - x3 speed and auto-card thresholds.

C256: [Inventory tags](contracts/C256_INVENTORY_TAGS.md) - semantic multi-tag catalog and inventory filters.

[Enemy attack speed reduction](reports/ENEMY_ATTACK_SPEED_REDUCTION.md) - 30% creep/boss rate reduction, local release 88.

- C109 v1.2.0: pending catalog rollover preserves original receipts and scoped checkout uniqueness; client retains RPC transport errors.

- C245 v1.4.0: exact numbered history pagination, five transactions/page and one content scroll without sticky summary.

- [C259 Enemy catalog admin](contracts/C259_ENEMY_CATALOG_ADMIN.md): DB authoring, per-table admin RPC, assets, stage loadouts and versioned publication.

C259 local acceptance and operator guide: [Enemy catalog admin](../../server/docs/ENEMY_CATALOG_ADMIN.md), [acceptance](../../server/docs/reports/C259_ACCEPTANCE.md).

C259 1.1.0 ACTIVE: species master-detail workspace; neutral identical visual sets; local release 5/config 104. C239 1.6.4 scopes legacy admission to legacy stages.

C259 1.1.1 ACTIVE: explicit retirement of the original eight obsolete pilot species; visual normalization never archives unused species. Local release 6/config 105; 42 authoring species.

C259 1.1.2 ACTIVE: explicit Chu Tuoc elemental runtime alias retirement; one neutral definition, unchanged stage-selected level/elements/skills. Local release 7/config 106.

C259 1.1.4 ACTIVE: guarded seed-preservation readback; isolated sprite preview and stat dialog with complete source growth data. C238 1.1.2 corrects Hero growth display notation only. Local generic seed publication verified at config 107, enemy release 7 unchanged.

[C260 Development config policy](contracts/C260_DEVELOPMENT_CONFIG_POLICY.md): local live settings and relaxed app/config compatibility checks; production strict.

C260 1.1.0: local validated enemy draft saves materialize atomically without release creation; production retains explicit publication.

C252 1.1.0: job-local admission validation cache and batched stage-wave transport; unchanged full catalog and battle compilation.

- C104/C233 2026-11-04: local UMP/reward/billing regressions and disposable PostgreSQL PASS; C233 1.0.1 adds consent rechecks and sandbox test geography. [Client evidence](../../client/docs/reports/C104_C233_20261104/README.md). Android/Google/provider E2E and release-console proof remain open.

- C015/C230 IDs 16-25: DONE per user confirmation 2026-11-04.

- C104 1.11.6 / C233 Android production 2026-11-04: release APK installed; Google license-test purchase/cancel/decline, mailbox claim and localized VND price verified scoped. Rewarded SDK earned but server remains prepared; pending resolution and financial sync remain open. [Device evidence](../../client/docs/reports/C104_C233_20261104/device-production/README.md).

- [C104 1.13.1 recovery](contracts/C104_MONETIZATION.md): signed empty SSV Console probes accept the probe unit without granting rewards; real reward callbacks retain the configured ad-unit allowlist. Pending/resume recovery and live acceptance remain in progress.
- [C104 native grant/callback investigation](reports/ADMOB_SSV_MISSING_CALLBACK_20261106.md): actual isolated Nakama/PostgreSQL direct grant and signed HTTP callback tests PASS; production Google reward callback remains missing.

- [C261 Boss speed reduction](contracts/C261_BOSS_SPEED_REDUCTION.md): attack speed x0.70 and movement speed x0.60 across all elements; local draft:431 TESTED_SCOPED; production pending.

- [C262 Login functions and Vietnam phone validation](contracts/C262_LOGIN_PHONE_AUDIT.md): three tabs, phone validation, forgot-password audit.

- C232 3.2.0: restoration requires privileged administrator review; local implementation pending verification and production rollout.

- C232 3.3.0: email password reset with atomic single-use and idempotent retry; isolated Nakama/PostgreSQL and browser checks passed; real SMTP, Android and production verification remain open.

- [C264 Support Tickets MVP](contracts/C264_SUPPORT_TICKETS.md) — ACTIVE v1.1.2.

- [C269 Stage Designer](contracts/C269_STAGE_DESIGNER.md) ? server encounter plans, serial batch pacing and dashboard (C269 v1.1, ACTIVE).

- [C257 Daily Pack Mail](contracts/C257_DAILY_PACK_MAIL.md) ? mail delivery/claim regression and full server static suite PASS (0.2.1).
- C232 v3.4.2: WEB_CLIENT_URL preserves the public web base path (/ttl) independently from the identity API origin.

- [C270 Workers admin data](contracts/C270_WORKERS_ADMIN_DATA.md): v1.1.0 — database-backed portal reads, Workers compatibility and `admin_accounting_settlement` (UTC+7 quarterly/monthly/yearly settlement & G2 virtual grant reconciliation); implementation and production validation pending.

# C271 payment delivery recovery

[C379 v1.0.0 · Admin Forced Rollback](contracts/C379_ADMIN_FORCED_ROLLBACK.md) · ACTIVE

[Đề xuất Admin Forced Rollback theo ticket](plans/C271_ADMIN_FORCED_ROLLBACK.md) · [Kiểm kê log chỉ đọc](../tools/c271_rollback_coverage_readonly.sql)

[Dev 1.4.2 và bằng chứng kiểm thử](reports/C271_REFUND_142.md) · [Kế hoạch refund](plans/C271_REFUND_DEBT.md) · [Kiểm kê nguồn tiền](plans/C271_NO_ADS_CURRENCY_AUDIT.md) · [Audit trước sửa](reports/C271_NO_ADS_CURRENCY_AUDIT.md)


[C271 v1.4.4](contracts/C271_PAYMENT_DELIVERY_RECOVERY.md) covers slow checkout, restart recovery, runtime/worker/admin, original-order review, Phase 0 audit, chargeback `orders.reviewrefund` CLI/outbox, Voided Purchases 15m reconciliation, C277/C404-integrated Gem lot/debt ledger (`observe` default & `enforce`), and player/admin refund appeal & policy workflows (IN_PROGRESS, 2026-12-31). [Operations](PAYMENT_DELIVERY_OPERATIONS.md) · [Deployment](reports/C271_DEPLOYMENT.md) · [Phase 0 Audit](reports/C271_REFUND_PHASE0.md).

C252 1.1.2: production bulk-catalog timeout; remove redundant server JSON round-trip and allow 30 seconds for the client catalog request.

- C104 1.13.2: real Android SSV fails raw-query signature verification; percent-decoded signed content matches Google reference and public key. Local fix, 14 verifier tests and isolated Nakama PASS; deployed runtime image with clean VPS checkout. New real device view automatically granted stamina 149 -> 164.
- C104 1.13.3: server returns durable permanent No Ads ownership; direct timed No Ads checkout is blocked after permanent ownership, while bundled duration remains additive and refundable.

- C180 1.0.3: Hero 1 ice-domain radius grows 10% per level with matching visuals and no top-only fade; server snapshot publishing required.

- C130 v2.0.0: reserved combat-only item pouch, immediate activation and strict batched reconciliation before results.
- C130 v2.0.1: canonical JSON comparison for acknowledged events and `final_report` (JSONB key-order safe), non-invalidating `POUCH_REFUND_FAILED` on server refund failure, warn logging on pouch failures, bounded 3x clock-drift slack (`3.05x + 15000ms`), integer-ms client cooldown sync, and client `_checkpoint_elapsed`/`_closing` resets.

- [C272 Admin creep performance](contracts/C272_ADMIN_CREEP_PERFORMANCE.md) - status presentation optimization and admin-only Arc 0 benchmark.

- [C273 — Quản lý Linh Căn trực tiếp](contracts/C273_SPIRIT_ROOT_MANAGEMENT.md) — v2.0.2: Đá Linh Căn theo 4 × cấp hiện tại, 0→1 không tốn Đá; Master Data + Bảng Lộ Trình Chung (`{element}`), không giới hạn số hệ, DB, API, Godot động & Công cụ nhập công thức `x = level` ([Hướng dẫn vận hành](SPIRIT_ROOT_MANAGEMENT.md)).
- [Quản lý Pháp Bảo v2](TALISMAN_MANAGEMENT.md) — Kiến trúc Master Data + Bảng Cấp Độ Chung (`{fragment}`), độ bền/tiêu hao chiến đấu & Công cụ nhập công thức `x = level`.

- C143 v1.6.0: tên server chỉ lấy từ DB, bỏ đồng bộ catalog JSON; mutation trả bản ghi DB và trạng thái job xóa thực tế.

C273 v1.0.1: DB-only runtime; explicit migration tool, no implicit reconstruction.

C119 v2.0.0: DB authority; one-time atomic bootstrap, existing DB adoption and no reseed.

C144 v1.4.5: initial seed only; no automatic sweep content repair on startup.

- [DB authority and seed](DB_AUTHORITY_AND_SEED.md) — DB/local boundaries and operator workflow.
- [C119 one-time seed acceptance](reports/C119_SEED_ONCE_ACCEPTANCE.md).

C225 v1.1.0: DB-only persistent caps/EXP arrays; strict config, explicit one-time migration.

- [C275 Infrastructure rehearsal](contracts/C275_INFRA_REHEARSAL_EVIDENCE.md): failover, backup/WAL/restore timing, resource metrics and console/client evidence; real execution required before PASS.
- [C153 local combat leveling repair](contracts/C153_EXACT_CAMPAIGN_WAVE_EXP.md): v1.1.1; guarded missing-field migration with backup/CAS, version invalidation and authenticated admission verification. [Local repair evidence](reports/C153_LOCAL_COMBAT_LEVELING_REPAIR_20261117.md).

- [C270 atomic admin update](contracts/C270_WORKERS_ADMIN_DATA.md) v1.3.0: SQL CAS/receipt and mandatory audit in one transaction.

- C121 1.4.0 (2026-11-25): mandatory app update, common gameplay RPC gate and persistent loading blocker; see [contract](contracts/C121_ONLINE_ONLY_CONFIG.md).
- [C121 forced-update acceptance, 2026-11-25](reports/C121_FORCE_UPDATE_20261125.md): backend/native/Godot checks and deployment limits.

- [C281 Evolving tribulation spirits](contracts/C281_EVOLVING_TRIBULATION_SPIRITS.md): four forms, five-level skills and wave loadouts.

- [C283 Interrupted tribulation recovery](contracts/C283_INTERRUPTED_TRIBULATION_RECOVERY.md).

- C283 v1.2 acknowledges stale journals when the server pouch is closed.
- C283 v1.1: interrupted legacy campaign ledger recovery and relogin lifecycle regression.

- [C284 Legacy talisman admission and duplicate reward conversion v1.3.0](contracts/C284_LEGACY_TALISMAN_ADMISSION.md).

- [C230 v1.2.0](contracts/C230_MID_TIER_TALISMAN_SKILLS.md) updates mid-tier skills 16-19 and 22.

- [C015 v1.20.0](contracts/C015_TALISMAN_EQUIPMENT_SYSTEM.md) retunes six low-tier effects and orbit contact.

- [C287 Ma Uyen campaign](contracts/C287_MA_UYEN_CAMPAIGN.md) - ACTIVE v1.1.1 (Arc 8 growth and Ma Linh Hạ scale balance).

- [C301 Thiên Ma campaign](contracts/C301_THIEN_MA_CAMPAIGN.md): Arc9/10, shared skills, stages and sweep integration; v0.4.0 layered boss-S2 redesign, quality retest and remaining source-socket limitations.
- [C300 Lĩnh Ngộ leaderboard](contracts/C300_ENLIGHTENMENT_LEADERBOARD.md) v1.0.0 (IMPLEMENTING): server-authoritative score and weekly gain with historical reward retention.
- [C302 Season 1 level 99](contracts/C302_SEASON1_REALM_99.md) v1.0.0 (IMPLEMENTING): level 99 EXP/caps, new tribulation bosses and realm milestones.

- [C303 Local test accounts](contracts/C303_LOCAL_TEST_ACCOUNTS.md): local lv80/90/99 fixtures and additive campaign clears.

- [C306 ? Arc 8?10 resilience](contracts/C306_LATE_ARC_RESILIENCE.md)

- C306 v0.2.1: Arc8 stealth excludes active targeting only; geometry and damage remain active.

- [C306 v0.2.1 stealth correction evidence](reports/C306_STEALTH_CORRECTION.md)

- C306 v0.3.0: shared boss elemental-resistance passive, Arc8/9/10 +25/+30/+40 percentage points.

- [C306 v0.3.0 boss resistance evidence](reports/C306_BOSS_RESISTANCE.md)

- C306 v0.3.3 composes the published 2026-12-19/20 ATK growth passes (`x1.10`, then creep `x1.15` / boss `x1.25`, 4-decimal rounded) in the Arc 8 seed regression without altering authored data.
- C306 v0.3.2 checks the Arc 8 seed after C239 growth, movement and Balance X changes.
- C306 v0.3.1 gives the Arc 10 assassin a forward blink toward its hero target.
- [C308 Thiên Đạo Season 1](contracts/C308_THIEN_DAO_SEASON1.md) v0.2.12 IN_PROGRESS: boss chung theo server, nhân vật boss có Balance X, lượt tuần, EXP/cap, thưởng thắng/thua trực tiếp, thư quà một lần khi boss chết và thông báo khiêu chiến; nghiệm thu end-to-end còn chờ.

- [C309 Production readiness](contracts/C309_PRODUCTION_READINESS.md) v0.32.0 IN_PROGRESS
- [C252 Responsive catalog bootstrap](contracts/C252_RESPONSIVE_BOOTSTRAP.md) v1.2.0 ACTIVE: opt-in `defer_stage_waves` for v2 campaign stages (omits ~19.75 MB wave rows when `LOG_CAMPAIGN_DURABLE_ENABLED=true`), live stamp-validated `C277StaticCatalog` serialized catalog cache, and single-query `buildStoreConfigs` rewards batching.
- [C281 Evolving tribulation spirits](contracts/C281_EVOLVING_TRIBULATION_SPIRITS.md) v2.0.0 ACTIVE: 4 Lôi Linh character stat model (`balance_version = 4`, `base_attributes + level * growth_per_level * balance_x` via shared `StatBalance`), replacing the 9-row `boss_profiles` table across server RPC, seed/DB, Godot client, and Admin UI.
- [C312 Hero skill impact and shockwave — Hero 1 layered meteors](contracts/C312_HERO_SKILL_IMPACT_SHOCKWAVE.md) v1.2.0
- [C313 Special Bosses Skill Impact, Shockwave & Arc 0 Stage 2 Sandbox Integration](contracts/C313_BOSS_SKILL_IMPACT_SHOCKWAVE_AND_SANDBOX.md) v1.0.0 ACTIVE: read-only `special_boss_sandbox` (`thien_dao` + `ruins` authoritative snapshots) attached to `admin_test_access` for admins, powering Arc 0 Stage 2 (`stage_0_admin_test`) 6-Boss testing alongside `BossVfxDirector` multi-layer impact/shockwave VFX upgrades.

- [C319.1 Boss Combat Runtime](contracts/C319_BOSS_COMBAT_RUNTIME.md)

- [C130 v3.0.0](contracts/C130_CONSUMABLE_USE.md) ? Combat inventory snapshots and incremental consumption.

- [C362 EXP 10 Arc](contracts/C362_ARC_EXP_PROGRESSION.md) v1.0.0. C?n b?ng EXP Chi?n d?ch ??n User Lv.99.
- [C367 Multi-Language Localization](contracts/C367_I18N_LOCALIZATION.md) v1.0.0 IN_PROGRESS: hệ thống đa ngôn ngữ `vi/en/zh` tách theo 15 module, 2 public HTTP RPC (`get_lang_manifest`, `get_lang_bundle`), 7 admin RPC (`admin_lang_*`), Web Admin Dashboard và Godot `Loc` autoload với APK default fallback.

- [C130 v3.0.1](contracts/C130_CONSUMABLE_USE.md): terminal recovery for ledger-backed Di Tich pouches after run abandonment or expiry.

- [C371 Xích Vũ](contracts/C371_XICH_VU_FIRE_SEALS.md) v1.3.0

- [C372 Bạch Linh Nữ](contracts/C372_BACH_LINH_BEAST_MARKS.md) v1.0.1

- [C373 Linh Cơ](contracts/C373_LINH_CO_COMMAND.md) v1.2.0

- [C374_KIM_ARRAYS](contracts/C374_KIM_ARRAYS.md)

- [C376 Creep passives](contracts/C376_CREEP_PASSIVES.md)

- [C377_PLAYER_ACTION_PROCESSES 1.1.0](contracts/C377_PLAYER_ACTION_PROCESSES.md)

- [C378_EFFECT_PRIORITY 1.1.1](contracts/C378_EFFECT_PRIORITY.md)

- [C381 Mobile simulator](contracts/C381_MOBILE_SIMULATOR.md) v1.0.0 ACTIVE
- [C382 Creep AI](contracts/C382_CREEP_AI.md) v1.0.0 ACTIVE
