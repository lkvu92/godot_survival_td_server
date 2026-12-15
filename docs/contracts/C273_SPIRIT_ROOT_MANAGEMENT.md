# C273 — Quản lý Linh Căn trực tiếp
Version: 2.0.2
Status: ACTIVE
Updated: 2026-12-14

## Shared Pháp Bảo stone rule 2.0.2

The first Linh Căn target level (0→1) uses zero stones and retains its configured Gold cost. Each later target level T=2..30 requires `4 × (T−1)` stones. Target levels 2..10 use low stones, 11..20 medium, and 21..30 high. No fragments are added. The server's shared level template is authoritative; seed and legacy rows mirror it. Success rates, Gold, attributes and item IDs remain unchanged.

## Stone cost correction 2.0.1

For each tier (target levels 1–10 low, 11–20 medium, 21–30 high), stone quantities restart at 3, 6, then each subsequent target level uses the sum of the previous two quantities: 3, 6, 9, 15, 24, 39, 63, 102, 165, 267. All five foundational roots use the shared template. Only material quantities change; material IDs, Gold, success rates, effects and RPC shape remain unchanged. The current DB template is authoritative; seed JSON mirrors it for new databases. No remote config release is required for this direct-DB feature.

## Scope / authority
One current database configuration, edited directly. No draft, release, publish or config version workflow. Unlimited element IDs matching `^[a-z0-9_]{2,50}$` (`!== "all"`), while preserving the five foundational elements (`metal`, `wood`, `water`, `fire`, `earth`) required by runtime/progression bootstrap. Three domain tables: `game_spirit_roots`, `game_spirit_root_level_templates` (shared progression template), and `game_spirit_root_levels` (legacy per-root overrides for `use_template = FALSE` backward compatibility); plus append-only `spirit_root_admin_audit`. No local gameplay fallback. Missing/invalid tables/config blocks upgrade/bootstrap.

## Schema
Master Root (`use_template = TRUE`): `{id, display_name, description, icon_id, max_level: 1..100, active: boolean, sort_order: integer, material_prefix?: string, amplification_multiplier?: number (0..100), use_template: boolean, levels: Level[]}`.
Shared Level Template (`game_spirit_root_level_templates`): `{level: 1..100, gold_cost: decimalString, success_rate_bps: 0..10000, base_amplification_pct: 0..100000, materials: [{item_id, quantity: positiveDecimalString}]}`.
Template `item_id` supports `{element}` placeholder, resolved at read time by replacing `{element}` with `COALESCE(NULLIF(TRIM(material_prefix), ''), id)`. Effective level amplification is `ROUND(base_amplification_pct * amplification_multiplier * 100) / 100`.
Legacy per-root row (`use_template = FALSE`): keeps explicit `game_spirit_root_levels` rows for backward compatibility with existing fixtures/seeds.
Decimal strings are canonical nonnegative integers <= 9007199254740991. Level L describes L-1 -> L costs and TOTAL attributes at L. Material IDs must resolve to active catalog items; `element_enlightenment_charm` cannot be a base material. Max 20 materials per level, max 100 levels. No ATK/HP/DEF additions.

Existing max cannot decrease on saved roots, and shared template max count cannot shrink below `MAX(max_level)` of active `use_template = TRUE` roots. Roots cannot be physically removed; delete means disable (`active = false`). Disabled root retains combat values and saved progress but cannot upgrade.

Migration is an explicit operator-only tool (`server/tools/refactor_spirit_root_templates.sql` + `server/tools/migrate_spirit_roots_v2.js`), never called by runtime reads or admin requests. Missing DB rows/levels block gameplay and are never reconstructed automatically. EXP is removed entirely: no EXP field, currency, gating, grants or consumption.

## RPC contracts
All admin RPCs enforce `isConfigAdmin` before SQL; envelope `{success:true,data:T}` or `{success:false,message,code}`. Parameterized SQL; save transactions append `spirit_root_admin_audit`.
- `admin_spirit_root_list {}` -> `Root[]` (returns all configured roots ordered by `sort_order, id`, computing `levels[]` dynamically when `use_template = TRUE`).
- `admin_spirit_root_get {id}` -> `Root`.
- `admin_spirit_root_save` -> accepts Master Root (`use_template: true` via `spirit_root_save_v2`, omitting `levels[]`) or legacy full `Root` (`levels[]` present and `use_template !== true` via `spirit_root_save`) -> returns hydrated `Root`.
- `admin_spirit_root_delete {id}` -> `Root`, sets `active = false` and records audit.
- `admin_spirit_root_material_list {search?, cursor?, limit?: 1..100}` -> `{items: [{id, display_name}], next_cursor}`. Active item catalog excluding `element_enlightenment_charm`.
- `admin_spirit_root_level_template_list {}` -> `SpiritRootLevelTemplate[]` (1..100 ordered by `level`).
- `admin_spirit_root_level_template_save {levels}` -> `SpiritRootLevelTemplate[]`, validates template levels and active resolved items across all active template-driven roots, replaces `game_spirit_root_level_templates` atomically via `spirit_root_level_template_save_batch`, and records audit.
- `get_element_upgrade_state {element}` -> `{success: true, root: Root}`; `element="all"` returns `{success: true, roots: Root[]}`.
- `upgrade_element {element, use_charm?, request_id?}` -> reads `srCurrentRoots(nk)` (dynamically resolved from templates or legacy rows) and performs atomic CAS upgrade/receipt write.

`get_game_config` `progression`/`all` overlays current roots under `progression.spirit_roots`, `element_upgrade.max_level`, and `element_combat.root_levels` map (`{"0": 0, ...}`).

## Interfaces and UI
Web `/dashboard/spirit-roots`: 2-Tab interface:
1. **Danh Mục Linh Căn**: unlimited element list, **"+ Thêm Hệ Mới"**, master metadata form (`id`, `display_name`, `material_prefix`, `amplification_multiplier`, `max_level`, `sort_order`, `icon_id`, `active`, `description`), and realtime level preview computed from shared templates.
2. **Lộ Trình Cấp Độ Chung**: shared level table (`1..100`) with `{element}` quick-chips, `ItemSelectDialog`, add/remove trailing level, and **Nhập Nhanh Công Thức (`x = level`)** (`LevelFormulaDialog` backed by safe AST math parser `web_client/src/utils/formula.ts` — supporting `1000x + 2000`, rate %, `base_amplification_pct`, and per-material formulas). Save operations require `ConfirmDialog`.

Godot: `SpiritRootRules.valid_id()` accepts any slug `^[a-z0-9_]{2,50}$` (`!= "all"`), `valid_roots()` accepts `>= 5` roots while ensuring all five `IDS` are present. `RuneUpgrade._get_element_order()` reads active roots dynamically from `DataRegistry.get_progression().get("spirit_roots", [])` instead of a static 5-item grid.

## Acceptance
- Nakama module build (`npm --prefix server/nakama run build`) passes.
- Web client `typecheck`, `lint`, and `next build` pass cleanly with zero React Compiler / ESLint errors.
- Local PostgreSQL migration (`node server/tools/migrate_spirit_roots_v2.js`) migrated 5 roots (`use_template = true`) and 30 shared templates (`1..30`) with runtime RPCs `admin_spirit_root_level_template_list` and `admin_spirit_root_level_template_save` registered on Nakama.

## Changelog
| Version | Date | Change |
|---|---|---|
| 2.0.4 | 2026-12-15 | Memoize validated `srCurrentRoots(nk)` results inside `C277StaticCatalog.validatedSpiritRoots` when running under `c277WithStaticCatalog` (`get_element_upgrade_state` and `upgrade_element`). |
| 2.0.3 | 2026-12-15 | Bundle `spirit_roots` in `start_stage`, `start_trial_tower`, `prepare_trial_tower`, and `tribulation_action(start)` responses; client applies bundled roots with fallback to `get_element_upgrade_state` and wraps `get_element_upgrade_state`/`upgrade_element` with `c277WithStaticCatalog`. |
| 2.0.2 | 2026-12-14 | Apply Pháp Bảo's four-times-current-level material cost to Linh Căn; level 0→1 uses zero stones. |
| 2.0.1 | 2026-12-14 | Set per-tier stone quantities to 3, 6, 9, 15, 24, 39, 63, 102, 165, 267 and align seed/current templates. |
| 2.0.0 | 2026-11-13 | Master Data + Shared Level Templates (`game_spirit_root_level_templates`), unlimited element slugs, Godot dynamic list, Web 2-Tab dashboard & safe Formula Batch Generator (`x = level`). |
| 1.0.1 | 2026-11-07 | Remove implicit migration from runtime; DB-only reads fail closed on missing data. |
| 1.0.0 | 2026-11-07 | Direct DB management, level cost/rate/material/amplification editor and authoritative gameplay integration. |

Acceptance: `server/docs/reports/C273_ACCEPTANCE.md` (workspace-relative).
