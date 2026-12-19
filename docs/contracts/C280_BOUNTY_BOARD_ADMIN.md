# C280 — Huyền Thưởng Bảng (Bounty Board) Relational DB & Admin Management

Version: 1.0.1 | Status: ACTIVE | Updated: 2026-12-19

## Nhiệm vụ định kỳ

- **Đánh Di tích 2 lần** mở từ 00:00 thứ Hai đến trước 00:00 thứ Hai kế tiếp theo giờ Việt Nam. Server ghi tiến độ cùng giao dịch chốt trận thắng hoặc càn quét Di tích. Người chơi vẫn xem tiến độ và nhận thưởng sau khi phụ bản đóng nếu kỳ nhiệm vụ còn hiệu lực. Lượt vào Di tích tuân theo lịch từng phụ bản. Phần thưởng cơ bản là 1 `aperture_stone`, áp dụng quy tắc VIP hiện hành. Đây là nhiệm vụ hệ thống `weekly_ruins_clear`, định nghĩa trong runtime.
- **Đánh ải chỉ định 3 lần** reset lúc 00:00 hằng ngày theo giờ Việt Nam. Server bốc ngẫu nhiên một cặp ải Campaign và độ khó từng vượt, rồi cố định cho nhân vật trong ngày. Kết quả thắng và mỗi lượt càn quét thành công của đúng cặp được tính, kể cả khi dùng hoàn tất ngay. Người chưa có ải đủ điều kiện thấy hướng dẫn mở nhiệm vụ. Nút Tham gia chọn đúng ải và độ khó được giao. Phần thưởng cố định là 5 `campaign_sweep_ticket`.
- Hai nhiệm vụ dùng lịch hệ thống của runtime. Nhiệm vụ ngày trả `assigned_stage_id` và `assigned_difficulty_id` qua `event_list` để Godot điều hướng.

## 1. Authority & Scope

1. **Relational Authority**:
   - Event campaigns and quests for **Huyền Thưởng Bảng** (`event_list`, `event_claim`, `eventPrepareProgressPlans`, `eventRecord`) are migrated from the monolithic JSONB row `game_content_configs (id = 'events')` into dedicated PostgreSQL tables:
     - `game_event_campaigns`
     - `game_event_quests`
     - `admin_event_campaign_audit`
   - Scope is cluster-global (`server_id = '__global__'`), with the column reserved for future per-server overrides.
   - Schema and legacy JSONB migration run only through `migrations/364_event_campaign_schema.sql` using the migration identity before runtime deployment. Admin and player RPCs never issue schema DDL or migrate legacy rows.
   - **Backward-Compatible Projection**: Every admin mutation (`save`, `toggle`, `delete`) atomically updates the relational tables and refreshes the JSONB projection in `game_content_configs (id = 'events')`. `eventConfig(nk)` reads directly from `game_event_campaigns` + `game_event_quests` (falling back to `game_content_configs` only if the relational table is empty).
2. **Daily Ad Mission Integration**:
   - The top card of Huyền Thưởng Bảng (`daily_mission_talisman_fragment_ad`) is backed by `system.rewarded_ads` (`placements.daily_mission_talisman_fragment_ad` and `daily_mission`).
   - `admin_event_daily_ad_save` updates `remote_config_settings (module = 'system', key = 'rewarded_ads')`, validates that `game_items` contains at least one `talisman_fragment` matching `attributes->>'quality' = fragment_quality`, and publishes a new `remote_config_releases` snapshot when `publish_now !== false`.
3. **C277 & C224 Invariants Preserved**:
   - Player event progress key remains `${event_id}_v${version}_${occurrence_id}` (`<= 120` chars, scoped `<= 128` chars).
   - `occurrence_id` remains `String(currentStartMs)` computed in fixed timezone `Asia/Ho_Chi_Minh` (`UTC+07:00`).
   - Both `normal` and `vip` reward tracks remain subject to C224 linear VIP scaling `floor(base_amount * (1 + VIP_level * 0.10))` and single-claim-per-quest-per-occurrence semantics.
   - Structural changes to an active campaign's quests or time anchor support explicit `bump_version: true` (`version -> version + 1`) so C277 storage keys cleanly isolate new progress without triggering `EVENT_STATE_CONFLICT`.

---

## 2. PostgreSQL Schema

```sql
CREATE TABLE IF NOT EXISTS game_event_campaigns (
    event_id            TEXT PRIMARY KEY CHECK (event_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
    server_id           TEXT NOT NULL DEFAULT '__global__',
    version             INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    active              BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order          INT NOT NULL DEFAULT 0,
    title               TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
    subtitle            TEXT NOT NULL DEFAULT '',
    banner_title        TEXT NOT NULL DEFAULT '',
    description         TEXT NOT NULL DEFAULT '',
    route_id            TEXT NOT NULL DEFAULT '',
    required_level      INT NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    required_vip        INT NOT NULL DEFAULT 0 CHECK (required_vip >= 0),
    timezone            TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    starts_at           TIMESTAMPTZ NOT NULL,
    ends_at             TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
    recurrence_interval TEXT NOT NULL DEFAULT 'none' CHECK (recurrence_interval IN ('none', 'week', 'month', 'year')),
    revision            BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    created_by          TEXT NOT NULL DEFAULT 'system',
    updated_by          TEXT NOT NULL DEFAULT 'system',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS game_event_quests (
    id                  BIGSERIAL PRIMARY KEY,
    event_id            TEXT NOT NULL REFERENCES game_event_campaigns(event_id) ON DELETE CASCADE,
    quest_id            TEXT NOT NULL CHECK (quest_id ~ '^[A-Za-z0-9_.-]{1,96}$'),
    sort_order          INT NOT NULL DEFAULT 0,
    name                TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    quest_type          TEXT NOT NULL CHECK (quest_type IN (
        'stage_clear', 'enemy_kill', 'specific_stage_clear', 'element_upgrade',
        'talisman_enhance', 'profile_complete', 'user_level_reached', 'stamina_spent', 'item_earned'
    )),
    target              INT NOT NULL CHECK (target >= 1),
    icon_type           TEXT NOT NULL DEFAULT 'pack' CHECK (icon_type IN ('ui', 'pack', 'extra')),
    icon_key            TEXT NOT NULL DEFAULT 'gem_pouch',
    filters             JSONB NOT NULL DEFAULT '{}'::jsonb,
    normal_rewards      JSONB NOT NULL DEFAULT '[]'::jsonb,
    vip_required_level  INT NOT NULL DEFAULT 1 CHECK (vip_required_level >= 0),
    vip_rewards         JSONB NOT NULL DEFAULT '[]'::jsonb,
    UNIQUE (event_id, quest_id)
);

CREATE TABLE IF NOT EXISTS admin_event_campaign_audit (
    id                  BIGSERIAL PRIMARY KEY,
    event_id            TEXT NOT NULL,
    actor               TEXT NOT NULL,
    action              TEXT NOT NULL,
    reason              TEXT NOT NULL DEFAULT '',
    details             JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 3. Admin RPC Contracts (`isConfigAdmin` Enforced)

All RPCs return `{ success: true, data: ... }` or `{ success: false, code: number, message: string }`.
All 64-bit integers (`revision`, `server_time_ms`, `starts_at_ms`, `ends_at_ms`, `duration_ms`) are serialized as decimal strings.

### 3.1. `admin_event_campaign_list`
- **Request**: `{ phase?: "all" | "active" | "upcoming" | "scheduled" | "expired" | "disabled", recurrence?: "all" | "none" | "week" | "month" | "year", search?: string }`
- **Response `data`**:
  - `server_time_ms: string`
  - `timezone: "Asia/Ho_Chi_Minh"`
  - `stats: { total: number, active_now: number, upcoming_24h: number, scheduled_future: number, expired: number, disabled: number, total_quests: number }`
  - `campaigns: EventCampaignSummary[]`
  - `daily_ad_mission: DailyAdMissionConfig`
  - `reference_options: { stages: StageRefOption[], talismans: TalismanRefOption[] }`

### 3.2. `admin_event_campaign_get`
- **Request**: `{ event_id: string }`
- **Response `data`**:
  - `server_time_ms: string`
  - `item: EventCampaignDetail` (includes `quests[]` enriched with item catalog metadata, `upcoming_occurrences[]` previewing up to 5 windows, and `audits[]` latest 15 audit logs).

### 3.3. `admin_event_campaign_save`
- **Request**:
  - `is_create?: boolean`
  - `expected_revision?: string` (required when updating existing `event_id`)
  - `bump_version?: boolean` (when `true` on update, increments `version = existing.version + 1`)
  - `reason?: string`
  - `campaign`: `{ event_id, version?, active, sort_order, title, subtitle, banner_title, description, route_id, required_level, required_vip, starts_at, ends_at, recurrence_interval, quests: EventQuestInput[] }`
- **Validation**:
  - `starts_at < ends_at`; `duration < interval` (`< 7d` for `week`, `< 28d` for `month`, `< 365d` for `year`).
  - C277 storage key length `${event_id}_v${version}_${occurrence_id} <= 120`.
  - Every `item` and `random_item.pool` ID exists in `game_items`.
  - Every `filters.stage_ids` entry exists in `game_stages`.
  - Every `filters.talisman_ids` entry exists in `game_talismans`.
  - CAS check on `revision` returns HTTP/code `409` on mismatch.
- **Response `data`**: `{ server_time_ms: string, item: EventCampaignDetail }`

### 3.4. `admin_event_campaign_toggle`
- **Request**: `{ event_id: string, expected_revision: string, active: boolean, reason?: string }`
- **Response `data`**: `{ server_time_ms: string, item: EventCampaignDetail }`

### 3.5. `admin_event_campaign_delete`
- **Request**: `{ event_id: string, expected_revision: string, reason?: string }`
- **Response `data`**: `{ deleted_event_id: string }`

### 3.6. `admin_event_daily_ad_save`
- **Request**: `{ enabled: boolean, amount: number, daily_limit: number, completion_count: number, fragment_quality: "low" | "medium" | "high", publish_now?: boolean, reason?: string }`
- **Response `data`**: `{ server_time_ms: string, daily_ad_mission: DailyAdMissionConfig }`

---

## 4. Changelog

| Version | Date | Description |
| :--- | :--- | :--- |
| 1.0.1 | 2026-12-19 | Move schema setup and legacy row migration out of request handling into migration 364; grant table and sequence DML to the restricted runtime role. |
| 1.0.0 | 2026-11-22 | Initial relational DB schema (`game_event_campaigns`, `game_event_quests`, `admin_event_campaign_audit`), idempotent migration from `game_content_configs (id='events')`, dual-projection sync, 6 admin RPCs (`admin_event_campaign_*` & `admin_event_daily_ad_save`), and `/dashboard/events` web_client workspace. |
