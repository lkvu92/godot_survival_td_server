# C277 — Quy tắc Thời gian, Tiếp nối Wave, Progression Choice & Chính sách Verdict (G2.09–G2.11)

Version: 1.0.0 | Ngày: 2026-11-22 | Trạng thái: VERIFIED_LOCAL

Tham chiếu: [Thiết kế Log, Sanity Check và Truy vấn](LOG_SANITY_QUERY_DESIGN.md#54-cu%E1%BB%91i-tr%E1%BA%ADn-server-ki%E1%BB%83m-tra-m%E1%BB%99t-l%E1%BA%A7n-os%E1%BB%91-wave-x-s%E1%BB%91-skill) · [Checklist G2.09–G2.11](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md#L441-L445) · [Semantics combat G2.08](C277_COMBAT_SANITY_SEMANTICS.md)

Tài liệu này chốt quy tắc thuần cho các lớp kiểm tra thời gian trận đấu (`G2.09`), chọn thẻ nâng cấp trong trận (`G2.10`) và phân loại/đáp ứng verdict (`G2.11`), triển khai tại [resource_rpc.ts](../nakama/data/modules/resource_rpc.ts).

## 1. Thời gian trận, Pause/Resume, `time_scale`, Hash Chain & Thưởng server (G2.09)

- **Nguồn client**:
  - `WaveManager.gd` cộng dồn `_campaign_game_seconds += delta` trong lúc chạy trận (`running == true`, cây không pause) và lưu mốc `start_ms` / `end_ms` nguyên vào `MatchWaveCounters` ([WaveManager.gd:338, 840, 968](../../client/src/managers/WaveManager.gd#L338)).
  - `HUD.gd` chỉnh `Engine.time_scale` theo tốc độ trận `1x`, `2x` và `3x` khi đủ quyền VIP (`speed_3x` qua `GameplayAccessPolicy`, [HUD.gd:1595-1599](../../client/src/ui/HUD.gd#L1595-L1599)).
  - `CardChoiceOverlay.gd` đặt `get_tree().paused = true` khi mở chọn thẻ (`_on_card_choices_ready`, [#L265](../../client/src/ui/CardChoiceOverlay.gd#L265)) và bỏ pause khi chọn xong ([#L499](../../client/src/ui/CardChoiceOverlay.gd#L499)); pause dừng `game_time_ms` nhưng đồng hồ `wall_time_ms` của server vẫn tiếp tục chạy.
- **Quy tắc chuẩn trên server**:
  - **Cận thời gian thắng tối thiểu (`TIME_TOO_SHORT`)**: Khi `won === true` và `min_win_duration_ms > 0` từ snapshot đóng băng, bắt buộc `total_game_ms >= min_win_duration_ms` và `wall_time_ms >= max(0, floor(min_win_duration_ms / max_time_scale) - clock_skew_ms)`.
  - **Đối chiếu đồng hồ thực & `time_scale` (`TIME_MISMATCH`)**: `active_wall_ms = max(0, wall_time_ms - pause_ms)`. Cho phép `wall_time_ms >> game_time_ms` khi người chơi tạm dừng/ngắt kết nối rồi resume, nhưng flag `TIME_MISMATCH` nếu `total_game_ms > (active_wall_ms + clock_skew_ms) * max_time_scale` (`max_time_scale = 2.0` mặc định, `3.0` khi `allow_speed_3x === true`, `clock_skew_ms = 5000` mặc định).
  - **Chuỗi băm liên tục wave & checkpoint (`HASH_CHAIN_BROKEN`)**: `computeWaveHashChain(match_id, decoded)` sử dụng SHA-256 thuần `sanitySha256Hex`:
    - `h[-1] = sha256("c277-wave-chain-v1:" + match_id)`
    - `h[w] = sha256(h[w-1] + "|" + [w, kills, spawns, dmg_total, dmg_max_hit, gold_gain, hp_lost, leaks, start_ms, end_ms, ...casts].join(","))`
    - Khớp từng `wave_hashes[w]`, `final_hash` và `checkpoint_hash` tại `checkpoint_wave_index`.
  - **Thưởng server tự tính (`GOLD_SPIKE`)**: Vàng/EXP/loot nhận sau trận hoàn toàn do planner server tính từ `snapshot.reward_rules` và `snapshot.wave_inputs` (`prepareStageSettlement`, `server_reward_uses_client_gold: false`). `totals.gold_gain` chỉ là telemetry quan sát; nếu vượt `floor(max_stage_bounty * max_gold_multiplier)` sẽ đánh cờ `GOLD_SPIKE`.

## 2. Xác thực Progression theo Offer, Seed, Budget & Mốc Wave (G2.10)

- **Không thêm RPC mỗi hit / mỗi frame**: Toàn bộ lựa chọn thẻ trong trận (`choices`) được gửi kèm lúc settlement hoặc checkpoint và kiểm tra một lượt `O(choices)` bằng `evaluateMatchProgressionChoices`.
- **Sinh offer xác định (`deriveMatchChoiceOffer`)**:
  - `CardManager.gd` tăng `current_offer_seq` theo từng lượt mở chọn thẻ và đếm số lượt reroll (`ad_card_rerolls_used` tối đa theo `card_reroll_ad.run_limit`).
  - Từ `seed` của phiên (`match_session`), `offer_seq`, `reroll_count` và tập `eligiblePool` tại thời điểm đó (các skill thỏa `current_level < max_level` và `min_wave <= wave_index`, sắp xếp cố định), dùng SHA-256 (`"c277-offer-v1:" + seed + ":" + offer_seq + ":" + reroll_count`) để chọn ra tối đa `offer_size` (mặc định `3`) lựa chọn không trùng.
- **Các điều kiện kiểm tra**:
  - `PROGRESSION_BUDGET_EXCEEDED`: số lựa chọn `choices.length` vượt `earned_choices` tính từ `combatProgressionAdvance(combat_leveling, initial, { exp: total_wave_exp, direct_levels: 0 })` đóng băng trong snapshot.
  - `PROGRESSION_REROLL_EXCEEDED`: tổng `reroll_count` vượt `max_ad_rerolls`.
  - `PROGRESSION_WAVE_ORDER_INVALID`: `offer_seq !== idx + 1` hoặc `wave_index` ngoài `[1, wave_count]` hoặc đi lùi (`wave_index < prevWaveIndex`).
  - `SKILL_LOCKED`: `skill_id` không có trong `skill_pool` của phiên, đã chạm `max_level` hoặc chưa mở ở `wave_index < min_wave`.
  - `PROGRESSION_OFFER_INVALID`: `skill_id` hợp lệ trong catalog nhưng không thuộc offer sinh từ `(seed, offer_seq, reroll_count, eligiblePool)`.

## 3. Phân loại Verdict, Receipt & Che giấu ngưỡng phía Client (G2.11)

- **Phân loại vi phạm (`classifyMatchSanityVerdict`)**:
  - **Vi phạm cứng (`COMBAT_SANITY_HARD_VIOLATIONS`)**: `WAVE_COUNT_MISMATCH`, `KILL_TOTAL_MISMATCH`, `KILLS_EXCEED_SPAWN`, `DMG_MAX_HIT`, `DMG_TOO_LOW`, `SKILL_CD_VIOLATION`, `SKILL_LOCKED`, `TIME_TOO_SHORT`, `HASH_CHAIN_BROKEN`, `PROGRESSION_BUDGET_EXCEEDED`, `PROGRESSION_OFFER_INVALID`, `PROGRESSION_WAVE_ORDER_INVALID`, `PROGRESSION_REROLL_EXCEEDED`, `STATS_MISMATCH`, và **mọi mã lạ không nằm trong danh sách mềm** (fail-closed).
  - **Cờ mềm (`COMBAT_SANITY_SOFT_FLAGS`)**: `TIME_MISMATCH`, `GOLD_SPIKE`, `DMG_TOTAL`, `RATE_LIMIT`.
  - **Cấm hạ cấp vi phạm cứng**: Trong chế độ `enforce`, bất kỳ vi phạm cứng nào luôn trả `decision = 'rejected'`, `allow_reward = false` — tuyệt đối không chuyển thành `flagged` dù bộ đếm `daily_rejected_count` cao. Chỉ khi không có vi phạm cứng và có cờ mềm hoặc `daily_rejected_count >= daily_flag_threshold` mới chuyển thành `flagged` (`allow_reward = true`, `manual_review = true`).
  - **Chế độ `shadow`**: `enforcement_decision = 'accepted'`, `allow_reward = true`; `observed_verdict` lưu riêng (`'accepted' | 'flagged' | 'rejected_candidate'`).
- **Thông báo chung cho client (`sanitizeMatchVerdictClientResponse`)**:
  - Khi `rejected`: chỉ trả `{ success: false, code: 'MATCH_SETTLEMENT_REJECTED', message: 'Không thể xác nhận kết quả trận đấu. Hãy thử lại.' }`, không trả `reason_codes` hay ngưỡng.
  - Khi `accepted` / `flagged`: xóa sạch các khóa nội bộ (`reason_codes`, `reason_detail`, `thresholds`, `observed_verdict`, `enforcement_decision`, `hard_violations`, `soft_flags`, `shadow`, `manual_review`) khỏi payload trả về client.
- **Receipt cho cả 3 trạng thái (`buildMatchVerdictReceipt`)**:
  - Mọi kết quả `accepted`, `flagged` và `rejected` đều tạo receipt chuẩn gắn `match_id`, `rule_version`, `report_hash`, `decision`, `reward_granted`, `reason_codes`, `asset_deltas` và `settled_at_ms`. Nếu `decision === 'rejected'` mà có `asset_deltas.length > 0` thì ném `REJECTED_REWARD` (khớp guard SQL ở [277_match_profile.sql:263, 283](../migrations/277_match_profile.sql#L263)).

## 4. Kiểm chứng local

- [test_logging_match_timing_continuity.cjs](../tests/test_logging_match_timing_continuity.cjs) · [Báo cáo G2.09](reports/C277_MATCH_TIMING_CONTINUITY_TESTS.json)
- [test_logging_match_progression_choices.cjs](../tests/test_logging_match_progression_choices.cjs) · [Báo cáo G2.10](reports/C277_MATCH_PROGRESSION_CHOICES_TESTS.json)
- [test_logging_verdict_policy.cjs](../tests/test_logging_verdict_policy.cjs) · [Báo cáo G2.11](reports/C277_VERDICT_POLICY_TESTS.json)
