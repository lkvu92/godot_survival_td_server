# C368 — Item Synthesis System (`Ghép Vật Phẩm`)

- **Contract ID:** `C368_ITEM_SYNTHESIS`
- **Version:** `1.0.0`
- **Status:** `ACTIVE`
- **Updated:** `2026-12-26`

## 1. Scope & Goals
Hệ thống **Ghép Vật Phẩm (`Synthesis`)** cho phép người chơi ghép 1 chiều từ bậc thấp lên bậc cao theo tỷ lệ cố định `3 -> 1` với xác suất thành công/thất bại và phí Vàng (Gold) do server toàn quyền quyết định:
- **3 nhóm nguyên liệu (14 công thức, KHÔNG bao gồm Thiên Tinh)**:
  1. **Linh Căn Thạch (`linh_can`)** — 5 hệ (`earth`, `fire`, `metal`, `water`, `wood`):
     - Hạ → Trung (`80%`, `2,500 Gold`): `stone_{elem}_low` × 3 → `stone_{elem}_medium` × 1
     - Trung → Thượng (`70%`, `5,000 Gold`): `stone_{elem}_medium` × 3 → `rune_{elem}_high` × 1
  2. **Huyền Thiết (`huyen_thiet`)**:
     - Hạ → Trung (`80%`, `2,500 Gold`): `huyen_thiet_ha` × 3 → `huyen_thiet_trung` × 1
     - Trung → Thượng (`70%`, `5,000 Gold`): `huyen_thiet_trung` × 3 → `huyen_thiet_thuong` × 1
  3. **Mảnh Vỡ Pháp Tắc (`phap_tac`)**:
     - Hạ → Trung (`80%`, `2,500 Gold`): `law_fragment_low` × 3 → `law_fragment_medium` × 1
     - Trung → Thượng (`70%`, `5,000 Gold`): `law_fragment_medium` × 3 → `law_fragment_high` × 1
- Hỗ trợ ghép **1 lượt hoặc nhiều lượt** (`1 <= count <= max_batch`), mỗi lượt roll độc lập trên server. Thất bại vẫn tiêu hao `3` nguyên liệu nguồn và phí Vàng của lượt đó.
- Giao diện 1 màn hình duy nhất (`SynthesisDialog.gd` kế thừa `UiDialog`), KHÔNG tách tab `Ghép Cơ Bản / Ghép Nhanh`.

## 2. Config Schema (`progression.synthesis`)
Server phân phối qua `get_game_config` (`progression.synthesis` overlay từ `game_config` key `'synthesis'` hoặc `DEFAULT_SYNTHESIS_CONFIG`):
```json
{
  "version": 1,
  "max_batch": 999,
  "categories": [
    { "id": "linh_can", "label_key": "synthesis_cat_linh_can" },
    { "id": "huyen_thiet", "label_key": "synthesis_cat_huyen_thiet" },
    { "id": "phap_tac", "label_key": "synthesis_cat_phap_tac" }
  ],
  "recipes": [
    {
      "id": "synth_stone_earth_low",
      "category": "linh_can",
      "source_item_id": "stone_earth_low",
      "target_item_id": "stone_earth_medium",
      "tier_step": "low_to_medium",
      "input_qty": 3,
      "output_qty": 1,
      "success_rate": 0.8,
      "gold_cost": 2500,
      "enabled": true
    }
  ]
}
```

## 3. RPC Contract (`synthesize_item`)
- **Transport:** Persistent **WebSocket** (`< 64 KB` UTF-8), single-call response trả đủ `inventory`, `profile`, `result` để client không cần reload RPC thừa.
- **Guards:** Bọc `c277WithStaticCatalog`, `accountGuardedRpc`, `invokeWithVersionGate`.
- **Request:**
  ```json
  {
    "recipe_id": "synth_stone_earth_low",
    "source_item_id": "stone_earth_low",
    "count": 5,
    "request_id": "synth_1700000000_12345"
  }
  ```
- **Success Response:**
  ```json
  {
    "success": true,
    "duplicate": false,
    "inventory": [],
    "profile": {},
    "result": {
      "recipe_id": "synth_stone_earth_low",
      "category": "linh_can",
      "source_item_id": "stone_earth_low",
      "target_item_id": "stone_earth_medium",
      "tier_step": "low_to_medium",
      "attempts": 5,
      "success_count": 4,
      "fail_count": 1,
      "consumed_qty": 15,
      "granted_qty": 4,
      "gold_spent": 12500,
      "success_rate": 0.8
    },
    "receipt_id": "synth_1700000000_12345"
  }
  ```
- **Error Codes:**
  - `RECIPE_NOT_FOUND`: Công thức không tồn tại, bị tắt hoặc chiều ngược.
  - `INVALID_COUNT`: `count` không phải số nguyên an toàn hoặc ngoài `[1, max_batch]`.
  - `NOT_ENOUGH_MATERIALS`: Không đủ nguyên liệu nguồn (`owned < 3 * count`). Kèm `{ required, owned }`.
  - `INSUFFICIENT_GOLD`: Không đủ Vàng (`gold < gold_cost * count`). Kèm `{ required_gold, owned_gold }`.
  - `REQUEST_CONFLICT`: Replay cùng `request_id` nhưng khác `fingerprint`.

## 4. Audit Logging & Telemetry (NĐ 147)
- **Economy Ledger:** Atomic qua `economyProfileBegin(ctx, nk, 'synthesize_item', payload, command)` → `economyProfileCommit(...)` với `asset_changes` đầy đủ (âm `source_item_id`, dương `target_item_id` nếu `success_count > 0`, âm `gold` nếu `gold_spent > 0`).
- **Optimistic Lock:** Kiểm tra `version` cho cả `player_profiles/main` và `player_inventory/items`.
- **Telemetry:** Ghi `recordTelemetryEvent` (`eventName: "item_synthesis"`, `eventKey: requestId`).
- **Structured Log:** `logger.info` chứa `user_id`, `request_id`, `recipe_id`, `attempts`, `success_count`, `fail_count`, `gold_spent` (không chứa PII).

## 5. Online-Only & Asset Rules (C121 / AssetImportService)
- Không có local synthesis fallback khi offline; nút mở & nút `Ghép` bị khóa khi mất kết nối.
- Assets `client/assets/ui/synthesis/synthesis_bg.png` và `synthesis_slot_anim.png` quản lý qua `client/tools/asset_pipeline_config.json` + đăng ký qua `AtlasRegistry.gd`. Cắt frame sheet 3×3 động theo kích thước texture.

## 6. Changelog
| Version | Date | Description |
|---|---|---|
| `1.0.0` | `2026-12-26` | Khởi tạo contract C368: 14 công thức ghép 3→1 một chiều (Linh Căn Thạch 5 hệ, Huyền Thiết, Mảnh Vỡ Pháp Tắc; loại Thiên Tinh), tỷ lệ 80%/70%, phí vàng 2,500/5,000, RPC `synthesize_item`, economy ledger & telemetry. |
