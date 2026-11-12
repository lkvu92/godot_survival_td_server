# C273 — Quản lý Linh Căn trực tiếp
Version: 1.0.1
Status: ACTIVE
Updated: 2026-11-07

## Scope / authority
One current database configuration, edited directly. No draft, release, publish or config version workflow. Five supported IDs: metal, wood, water, fire, earth. Two domain tables: game_spirit_roots and game_spirit_root_levels; a separate append-only admin audit is operational evidence, not versioned content. No local gameplay fallback. Missing/invalid tables/config blocks upgrade/bootstrap.

## Schema
Root: {id,display_name,description,icon_id,max_level:1..100,active:boolean,sort_order:integer,levels:Level[]}.
Level: {level:1..max_level,gold_cost:decimalString,success_rate_bps:integer 0..10000,materials:[{item_id,quantity:positiveDecimalString}],attributes:[{code:"affinity_amplification_pct",value:nonnegativeFiniteNumber}]}.
Decimal strings are canonical nonnegative integers <= 9007199254740991 (existing gameplay numeric range). Level L describes L-1 -> L costs and TOTAL attributes at L. Exactly one amplification entry per level; no duplicates or unsupported attributes. Material IDs must be active catalog items; enlightenment charm is optional separately and cannot be a base material. Max 20 materials per level, max 100 levels. No ATK/HP/DEF additions.

Existing max cannot decrease (protect all saved player progress without scanning profiles). Existing roots cannot be physically removed; delete means disable. Disabled root retains combat values and saved progress but cannot upgrade. Only existing five elements are supported.

Migration is an explicit operator-only tool, never called by runtime reads or admin requests. Missing DB rows/levels block gameplay and are never reconstructed automatically. Seed once from effective DB progression and remote element_upgrade_stones plus legacy runtime gold/rate formulas. Preserve current material and gold consumption, including failure and charm rules. Seed is serialized, atomic per root, never overwrites saved admin edits. EXP is removed entirely per user instruction: no EXP field, currency, gating, grants or consumption.

## RPC contracts
All admin RPCs enforce isConfigAdmin before SQL; envelope {success:true,data:T} or {success:false,message,code}. Parameterized SQL; save transaction also appends audit with actor and changed root. Saves are serialized per root; last completed save wins intentionally, no revision.
- admin_spirit_root_list {} -> Root[] (bounded five roots, includes levels).
- admin_spirit_root_get {id} -> Root.
- admin_spirit_root_save Root -> Root. Validate all fields before an atomic replacement of root and levels. Invalid requests leave all rows unchanged.
- admin_spirit_root_delete {id} -> Root, sets active=false and records audit.
- admin_spirit_root_material_list {search?,cursor?,limit?:1..100} -> {items:[{id,display_name}],next_cursor}. Active item catalog; keyset cursor by ID, excludes optional charm.
- get_element_upgrade_state {element} -> {success:true,root:Root}; element="all" returns {success:true,roots:Root[]}; authenticated character required. Read every screen entry; no local fallback.
- upgrade_element {element,use_charm?,request_id?} -> existing result plus root. request_id 1..64 safe ASCII required by new client; old callers remain compatible. Receipt and profile/inventory writes are atomic with storage versions; duplicate request returns saved result, mismatched element/charm rejected. Zero percent always fails, 100 percent always succeeds; roll only after validation. Materials/gold/charm consumed on executed attempt. Invalid config/insufficient balances do not mutate. Existing feature/account gates remain.

get_game_config progression/all overlays current roots under progression.spirit_roots, element_upgrade.max_level (maximum of root caps), and element_combat.root_levels map. Existing global combat tiers stay as compatibility data for isolated old fixtures; live amplification reads root_levels when present. DB read is one SQL snapshot joining root and levels. No process cache. Client fetches current root on opening/changing selection and receives it on every attempted mutation; entering battles obtains current server snapshot through authenticated get_element_upgrade_state element="all" before combat RPCs. In-flight battles keep captured configuration.

## Interfaces and UI
Web /dashboard/spirit-roots: searchable list, active filter, metadata form, editable level table; level drawer for gold, percentage, material picker and amplification; add/copy final level up to100. Save confirmation and disable confirmation. Four data states, light/dark semantic tokens, RHF+Zod, hooks/services/nakamaFetch, cancellation, server admin enforcement. One save for entire root, no automatic publish.
Godot: UserContext per-element max/requirements/amplification from validated DB snapshot; RuneUpgrade shows level progress only; no EXP. Multiple materials displayed with AtlasRegistry and UiSkin. No invented grants/offline actions. Missing selected config disables upgrade. Existing combat math unchanged except data-driven amplification lookup, shared CombatDamageService remains authoritative kernel. Combat power client/server uses identical map.

## Acceptance
DB atomic seed/save/readback and invalid item rollback; nonadmin/malformed/duplicate levels/rate boundaries; multiple-material deduction and no partial debit; max/disabled gating; success/failure/charm/receipt/concurrency; per-element amplification parity; backend build/runtime packaging, web lint/typecheck/build, Godot parser + targeted regression/static suite. No production deployment implicit.

## Changelog
| Version | Date | Change |
|---|---|---|
|1.0.1|2026-11-07|Remove implicit migration from runtime; DB-only reads fail closed on missing data.|
|1.0.0|2026-11-07|Direct DB management, level cost/rate/material/amplification editor and authoritative gameplay integration.|

Acceptance: server/docs/reports/C273_ACCEPTANCE.md (workspace-relative).
