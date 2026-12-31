# C367 — Multi-Language Localization System (`vi / en / zh`)

- **Contract ID:** `C367_I18N_LOCALIZATION`
- **Version:** `1.1.0`
- **Status:** `IN_PROGRESS`
- **Updated:** `2026-12-31`

## 1. Scope & Goals
Thiết lập hệ thống đa ngôn ngữ (`vi` mặc định, `en`, `zh`) chuẩn production theo kiến trúc:
- Tách JSON theo từng `module` (15 module: 5 Core + 10 Feature) để giảm kích thước tải và bộ nhớ RAM.
- Versioning độc lập theo từng cặp `(locale, module)` bằng số nguyên tăng dần (`version INT`) và `content_hash`.
- Client đóng gói sẵn bản default tại `res://localization/` (presentation only, không chứa gameplay balance).
- Client cache bản cập nhật tại `user://localization/` với atomic write (`.tmp` -> rename) và ưu tiên `max(user_version, apk_version)`.
- Tải `manifest` và `bundle` bắt buộc qua **HTTP** (không đi qua WebSocket).

## 2. Standard Locales & Modules
- **Locales:** `["vi", "en", "zh"]` (`vi` là default fallback).
- **Core Modules (tải ưu tiên pre-login):** `common`, `auth`, `error`, `hud`, `setting`.
- **Feature Modules (tải nền / lazy-load):** `hero`, `skill`, `item`, `combat`, `stage`, `boss`, `cultivation`, `shop`, `social`, `tutorial`.
- **Key Convention:** `snake_case`, duy nhất trong từng `module`. Dữ liệu catalog dùng `<entity>_<id>_<field>`.
- **Interpolation:** Luôn dùng named placeholder `{param}`. Cấm `%s` theo vị trí.

## 3. Database Schema
```sql
lang_keys (
  module      TEXT NOT NULL,
  key         TEXT NOT NULL,
  vi          TEXT NOT NULL,
  en          TEXT NOT NULL DEFAULT '',
  zh          TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (module, key)
);

lang_module_versions (
  locale       TEXT NOT NULL,
  module       TEXT NOT NULL,
  version      INT NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (locale, module)
);

lang_published_bundles (
  locale       TEXT NOT NULL,
  module       TEXT NOT NULL,
  version      INT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (locale, module)
);
```

## 4. RPC Contracts
### 4.1. Public HTTP RPCs
- **`get_lang_manifest`**
  - Request: `{}`
  - Response: `{ success: true, schema_version: 1, locales: { vi: { [module]: number }, en: { ... }, zh: { ... } } }`
- **`get_lang_bundle`**
  - Request: `{ locale: "vi" | "en" | "zh", modules?: string[] }`
  - Response: `{ success: true, locale, versions: { [module]: number }, bundles: { [module]: { [key]: string } } }`

### 4.2. Admin RPCs (Authenticated Admin Only)
- **`admin_lang_list`**: `{ module?, search?, missing_locale?, limit?, offset? }` -> `{ success, total, items, stats }`
- **`admin_lang_upsert`**: `{ module, key, vi, en?, zh?, note? }` -> `{ success, item, placeholder_warnings }`
- **`admin_lang_bulk_upsert`**: `{ items: Array<{ module, key, vi, en?, zh?, note? }> }` -> `{ success, upserted, errors }`
- **`admin_lang_delete`**: `{ module, key }` -> `{ success }`
- **`admin_lang_manifest`**: `{}` -> `{ success, schema_version, locales, modules }`
- **`admin_lang_publish`**: `{ modules?: string[], locales?: string[] }` -> `{ success, published, unchanged, manifest }`
- **`admin_lang_export_seed`**: `{}` -> `{ success, schema_version, manifest, bundles }`

## 5. Client API (`Loc` Autoload)
- `Loc.t(module_name: String, key: String, params: Dictionary = {}) -> String`
- `Loc.t_text(vi_text: String) -> String`
- `Loc.t_catalog(module_name: String, entity_id: String, field: String, fallback_vi: String = "") -> String`
- `Loc.t_rpc_error(res: Variant, fallback_module: String = "", fallback_key: String = "", fallback_params: Dictionary = {}) -> String`
- `Loc.has_key(module_name: String, key: String) -> bool`
- `Loc.get_locale() -> String`
- `Loc.set_locale(locale: String) -> void` (emits `language_changed(locale)`)
- `Loc.sync_with_server_async(core_only: bool = false) -> Dictionary`
- Fallback chain: `current_locale -> "vi" -> ("[module.key]" debug / key release)`.

## 5.1. RPC Error Localization Contract (`v1.1.0`)
- Error responses từ các player-facing RPC bổ sung cặp field **tương thích ngược**:
  - `error_code?: string` (`SNAKE_CASE`, ví dụ `INSUFFICIENT_GOLD`, `MISSING_MATERIAL_QTY`, `TOWER_PICKS_REQUIRED`).
  - `error_params?: Record<string, string | number>` (map phẳng khớp với named placeholder `{param}` trong `error.json`, cấm `%s`).
  - Giữ nguyên `code`, `reason`, `message` (tiếng Việt) hiện hữu để không phá vỡ client cũ hoặc luồng kiểm tra mã HTTP/logic.
- Quy ước key trong module `error`: ưu tiên `rpc_<error_code_lowercase>`, sau đó `<error_code_lowercase>`.
- Thứ tự giải mã của `Loc.t_rpc_error(res, fallback_module, fallback_key, fallback_params)`:
  1. Trích mã lỗi: `error_code` → `reason` → `code` (chỉ khi là chuỗi không phải số nguyên).
  2. Nếu tồn tại `error.rpc_<code_lower>` hoặc `error.<code_lower>`, format bằng `error_params` (kết hợp các field phổ biến top-level như `retry_after`, `seconds`, `required_level`, `current_level`, `level`, `count`, `amount`, `current`, `gold`, `gems`, `qty`, `item_id` và tự resolve `item` từ `t_catalog("item", item_id, "name", item_id)`).
  3. Fallback sang `Loc.t_text(message/error)` nếu chuỗi không rỗng.
  4. Fallback sang `Loc.t(fallback_module, fallback_key, fallback_params)`.

## 6. Online-Only & APK Default Rule
- Bản `res://localization/` chỉ chứa chuỗi văn bản giao diện (presentation manifest), tuyệt đối không chứa dữ liệu gameplay balance hay override offline.
- Gameplay config & authoritative state vẫn tuân thủ nghiêm ngặt C121 (Online-Only Resilience).

## 7. Changelog
| Version | Date | Description |
|---|---|---|
| `1.0.0` | `2026-12-22` | Khởi tạo contract C367: schema 3 bảng, 2 public HTTP RPC, 7 admin RPC, client `Loc` autoload và APK default fallback. |
| `1.1.0` | `2026-12-31` | Bổ sung RPC Error Localization Contract (`error_code` + `error_params`, tương thích ngược `code`/`reason`/`message`) và client helper `Loc.t_rpc_error()`. |
