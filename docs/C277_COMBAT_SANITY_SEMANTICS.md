# C277 — Quy tắc ngữ nghĩa Combat Sanity Check (G2.08)

Version: 1.0.0 | Ngày: 2026-11-22 | Trạng thái: VERIFIED_LOCAL

Tham chiếu: [Thiết kế Log, Sanity Check và Truy vấn](LOG_SANITY_QUERY_DESIGN.md#54a-%C4%91i%E1%BB%81u-ki%E1%BB%87n-%C4%91%E1%BB%83-envelope-kh%E1%BB%9Bp-gameplay-th%E1%BB%B1c-t%E1%BA%BF) · [Checklist G2.08](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md#L440) · [Client telemetry contract](../../client/docs/contracts/C277_LOG_SANITY_QUERY.md)

Tài liệu này chốt quy tắc tính cận và đánh giá cho 8 nhóm cơ chế gameplay trong `G2.08`, đối chiếu trực tiếp từ mã nguồn client và server hiện hành (`rule_version` semantics v1). Mọi rule dùng chung hàm thuần `evaluateCombatSanitySemantics` trong [resource_rpc.ts](../nakama/data/modules/resource_rpc.ts).

## 1. Damage thực nhận, raw damage và overkill

- **Nguồn ghi phía client**: [Enemy.gd](../..//client/src/actors/Enemy.gd#L1792-L1795) truyền `hp_before - hp` vào `campaign_damage_sink`; [WaveManager.gd](../../client/src/managers/WaveManager.gd#L948-L963) làm tròn nguyên bằng `roundi(amount)` và gọi `MatchWaveCounters.damage(...)` ([MatchWaveCounters.gd](../../client/src/combat/MatchWaveCounters.gd#L40-L45)).
- **Ngữ nghĩa chính thức**:
  - `dmg_total` và `dmg_max_hit` đo **sát thương thực tế trừ vào HP quái sau mitigation và clamp `maxf(hp - final_damage, 0.0)`**, **không** bao gồm phần overkill vượt quá `hp_before` và **không** bao gồm phần bị hấp thụ bởi `shield_hp` của quái ([Enemy.gd](../../client/src/actors/Enemy.gd#L1786-L1789)).
  - Trong nội bộ mỗi hàng wave, `dmg_max_hit <= dmg_total` luôn được kiểm tra ở bước giải mã envelope (`validateMatchWaveCounters` / `decodeMatchWaveCounters`).
  - **Cận trên một đòn (`DMG_MAX_HIT`)**: `totals.dmg_max_hit <= max_enemy_hp + 1` (dung sai `+1` bù làm tròn `roundi()` trên đòn kết liễu).

## 2. Kill ownership, quái tồn đọng và summon / split

- **Nguồn ghi phía client**: [WaveManager.gd](../../client/src/managers/WaveManager.gd#L894-L902) cộng `1` vào `Field.KILLS` khi `_on_enemy_killed` phát cho enemy hợp lệ thuộc `enemy_root` khi cửa sổ wave đang mở.
- **Ngữ nghĩa chính thức**:
  - Mọi nguồn kết liễu (đòn cơ bản, skill chủ động, DoT cháy/độc, bẫy `PoisonTrap`, AoE, phản đòn) quy về cùng một chủ sở hữu là phiên trận của player và ghi vào cửa sổ wave tại thời điểm quái chết.
  - Quái spawn ở wave `w` có thể sống sót sang wave `w+1` rồi mới bị tiêu diệt; vì vậy `kills[w] > spawns[w]` tại một wave đơn lẻ là **hợp lệ**.
  - Kiểm tra **theo tổng tích lũy từ wave 1 đến wave `w`**:
    - `cumulative_kills(w) <= cumulative_spawns(w) + summon_budget` với mọi `0 <= w < wave_count`
    - `totals.kills <= total_scheduled_spawns + summon_budget`
    - Vi phạm kích hoạt `KILLS_EXCEED_SPAWN`.
  - **Summon / Split**: Mặc định `summon_budget = 0` trong runtime hiện hành (`hero_2_skill_1_split` trong [SkillManager.gd](../../client/src/managers/SkillManager.gd#L976-L994) là đạn tách nhắm quái, không sinh thêm quái; `Enemy.gd` và `WaveManager.gd` chưa có cơ chế quái đẻ thêm quái con). Khi thêm boss/quái triệu hồi hoặc phân thân, `summon_budget` phải được cấp từ bảng quái trong snapshot đã đóng băng.

## 3. Sát thương theo thời gian (DoT) qua wave và AoE / re-hit

- **DoT qua wave**: Các hiệu ứng `burn`, `poison`, `PoisonTrap` ([SkillManager.gd](../../client/src/managers/SkillManager.gd#L1302-L1391)) và cháy từ ấn/khe nứt vẫn tiếp tục tick khi chuyển wave. Do đó **không** chặn `dmg_total` theo từng wave riêng lẻ; kiểm tra `DMG_TOTAL` và `DMG_TOO_LOW` được thực hiện trên **tổng tích lũy toàn trận**.
- **AoE / re-hit**: Một lần thi triển diện rộng hoặc đa hit (ví dụ volley, piercing wave, falling AoE) có thể đánh trúng nhiều mục tiêu cùng lúc hoặc nhiều tick lên một mục tiêu. Vì mỗi hit bị clamp theo HP còn lại của mục tiêu trước khi cộng vào `campaign_damage_sink`, cận trên tổng sát thương thực nhận của cả trận không phụ thuộc số lần tách hit mà bị chặn trên bởi tổng HP khả dụng của quái:
  - `totals.dmg_total <= max_enemy_hp_total + enemy_heal_budget + totals.kills` (mỗi lần giết có tối đa `+1` sai số làm tròn `roundi()`). Vượt cận này kích hoạt `DMG_TOTAL`.

## 4. Hồi máu, lá chắn, né tránh và thực thi bỏ qua HP

- **Phía Player** ([Player.gd](../../client/src/actors/Player.gd#L631-L645), [#L785-L857](../../client/src/actors/Player.gd#L785-L857)):
  - Player có thể hồi máu (`heal`, `heal_percent`, hồi từ đảo sát thương `talisman_reversal`), chặn sát thương bằng khiên (`item_shield_hp`, `talisman_shield_hp`, scoped shields), miễn nhiễm (`golden_body_timer`, `revive`) và né tránh (`dodge_rate`, cap `0.60`).
  - `hp_lost` ghi giá trị `maxf(hp_before - hp, 0.0)` làm tròn nguyên. Vì phòng thủ/khiên/hồi phục hợp lệ có thể giữ `hp_lost = 0` cả trận, **cấm dùng `hp_lost == 0` làm điều kiện flag/reject**.
- **Phía Quái / Boss** ([Enemy.gd](../../client/src/actors/Enemy.gd#L908-L931), [#L1000-L1002](../../client/src/actors/Enemy.gd#L1000-L1002)):
  - Boss/quái có thể kích hoạt `damage_shield`/`damage_block` (hấp thụ trước khi trừ HP nên không tăng `dmg_total`) và hồi HP (`heal_percent_max_hp`, `percent_max_hp_per_sec`). Lượng HP hồi tối đa của quái trong trận được cộng vào `enemy_heal_budget` ở vế phải của kiểm tra `DMG_TOTAL`.
- **Cận dưới sát thương (`DMG_TOO_LOW`)**:
  - Ở build thông thường không có cơ chế kết liễu bỏ qua HP (`has_hp_bypass_execute = false`): nếu `totals.kills > 0` và `killed_enemy_hp_min_total > 0`, bắt buộc `totals.dmg_total >= max(0, killed_enemy_hp_min_total - totals.kills)`; vi phạm kích hoạt `DMG_TOO_LOW`.
  - Khi trận/skill có hiệu ứng kết liễu bỏ qua HP (`has_hp_bypass_execute = true`), kiểm tra `DMG_TOO_LOW` được tắt để tránh báo sai.

## 5. Giảm hồi chiêu (CDR), reset cooldown và charge

- **Nguồn thực tế**:
  - `skill_cooldown_mul` từ pháp bảo và passive `cooldown_reduction` chặn sàn tại **`0.35`** (tức tối đa 65% CDR, [Player.gd:693](../../client/src/actors/Player.gd#L693), [Player.gd:1244](../../client/src/actors/Player.gd#L1244)).
  - `passive_cooldown_reduction` từ `cooldown_reduction_additive` chặn trần **`0.65`** ([Player.gd:698-702](../../client/src/actors/Player.gd#L698-L702)).
  - `get_skill_cooldown_multiplier()` nhân `base_multiplier * (1 - passive_reduction) * (1 - item_effect_value("cooldown"))` với sàn tuyệt đối **`0.1`** ([Player.gd:957-960](../../client/src/actors/Player.gd#L957-L960)).
  - Riêng `hero_2_skill_1` (qua `hero_2_skill_3`) và `hero_3_skill_2` (qua `hero_3_skill_4`) được giảm thêm tối đa `65%` cooldown riêng trên chiêu đó ([SkillManager.gd:329-340](../../client/src/managers/SkillManager.gd#L329-L340)).
- **Công thức kiểm tra (`SKILL_CD_VIOLATION`)**:
  - Mặc định trong evaluator `cdr_floor = 0.35`; với build hoặc rule cho phép cộng dồn nhiều nguồn CDR hoặc consumable cooldown, `rule`/`snapshot` cấp `cdr_floor` tương ứng (tối thiểu `0.1`) và `skill_min_cooldowns_sec[i]` đã tính giảm cooldown riêng của skill.
  - Thời lượng hiệu lực từng slot: `effective_cd = max(base_min_cd * cdr_floor, 0.05)` (giây).
  - Số lượt thi triển tối đa cho phép trong cả trận:
    `max_casts = floor((total_game_ms / 1000.0) / effective_cd) + 1 + charge_bonus`
    trong đó `total_game_ms = last_wave.end_ms - first_wave.start_ms`, `+1` cho lần cast đầu tiên khi cooldown sẵn sàng, và `charge_bonus` (`>= 0`) là tổng lượt nạp/reset cooldown hợp lệ của skill đó trong mode/build.
  - `talisman_cast` (hệ `faction == "talisman"`) được lọc khỏi bộ đếm skill hero trong [WaveManager.gd:956-958](../../client/src/managers/WaveManager.gd#L956-L958) và không nằm trong `wave_skill_ids`.

## 6. Progression hợp lệ theo mode

| Mode | Cơ chế progression trong trận | Phạm vi áp dụng sanity wave counters |
| --- | --- | --- |
| `campaign` | Lên cấp trong trận `1..50` theo bảng `combat_leveling` đóng băng; `wave_skill_ids` lấy cố định và sắp xếp từ `hero_inputs.definition.skill_pool` tối đa 32 slot. | Áp dụng đầy đủ envelope wave (`WAVE_COUNT_MISMATCH`, `KILLS_EXCEED_SPAWN`, `DMG_MAX_HIT`, `DMG_TOTAL`, `DMG_TOO_LOW`, `SKILL_CD_VIOLATION`). |
| `trial_tower` | Đấu 1v1 từng tầng với `TowerFighter` (`start_trial_tower` / `prepare_trial_tower` / `finish_trial_tower`), không có luồng chọn thẻ multi-wave của Campaign. | Trả `not_applicable` cho envelope multi-wave Campaign; kiểm soát riêng theo state tầng Tower. |
| `tribulation` | Encounter đột phá đơn + `player_combat_items` pouch (`tribulation_action`), không có wave progression nhiều đợt. | Trả `not_applicable` cho envelope multi-wave Campaign; đối soát qua encounter và pouch ledger. |

## 7. Kiểm chứng local

- Hàm thuần `decodeMatchWaveCounters` và `evaluateCombatSanitySemantics` trong [resource_rpc.ts](../nakama/data/modules/resource_rpc.ts) (deterministic, không RNG, không mutate input, giữ nguyên toàn bộ chữ ký `validateMatchWaveCounters` và `observeCampaignWaveCounters` tương thích constraint SQL hiện có).
- Suite hồi quy tự động: [test_logging_combat_sanity_semantics.cjs](../tests/test_logging_combat_sanity_semantics.cjs) · Báo cáo: [C277_COMBAT_SANITY_SEMANTICS_TESTS.json](reports/C277_COMBAT_SANITY_SEMANTICS_TESTS.json).

## 8. Tương thích `snapshot_version = 4` (`content_release*`, 2026-12-24)

Tham chiếu: [CONTENT_RELEASE_SNAPSHOT_V4.md](CONTENT_RELEASE_SNAPSHOT_V4.md).

- `observeCampaignWaveCounters` và `campaignWaveSkillIds` trong [resource_rpc.ts](../nakama/data/modules/resource_rpc.ts) nhận cả snapshot `v2`/`v3` (inline) lẫn `v4` (`release_id + ID`):
  - Với `v4`, trước khi tính cận `DMG_MAX_HIT`, `DMG_TOTAL`, `DMG_TOO_LOW`, `KILLS_EXCEED_SPAWN` và `SKILL_CD_VIOLATION`, server hydrate `wave_inputs` (lịch spawn + catalog quái/boss + skill atlas) và `hero_inputs.definition.skill_pool` từ bản bất biến `log_economy.content_release*` gắn với `snapshot.release_id`.
  - Mọi công thức 8 nhóm ngữ nghĩa (mục 1–6) giữ nguyên 100%; nếu không hydrate được `release_id`, nhánh sanity fail-closed thay vì dùng config live.
