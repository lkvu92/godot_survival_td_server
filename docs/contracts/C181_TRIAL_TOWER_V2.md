# C181 — Tâm Ma Tháp V2

**2.1.0 · ACTIVE · 2026-12-30**
Phạm vi gồm Nakama, dữ liệu, Web Admin và Godot. [C181 v1](C181_TRIAL_TOWER_30_FLOORS.md) mô tả bản cũ để đối chiếu tương thích ngược. Biên bản nghiệm thu đầy đủ (server, web, Godot, benchmark 50% vs 30% và 8 ảnh chụp UI Godot SDK): [C181_V2_ACCEPTANCE.md](../reports/C181_V2_ACCEPTANCE.md).

## 1. Quyết định thiết kế

Mỗi tầng chỉ định trực tiếp `hero_id`. Từ ID này, server lấy hệ, chỉ số V2, kỹ năng khởi đầu, bộ kỹ năng và Lĩnh Vực của Tâm Ma. Bỏ `element_cycle`, tìm hero theo hệ và mọi phép suy ra hero từ số tầng. Có thể dùng cùng hero ở hai tầng liên tiếp. Người chơi không cần sở hữu hero đối thủ.

| Tầng | Hero mặc định | Thần Luân | Lĩnh Vực | Mảnh Pháp Tắc đánh lại |
|---|---|---|---|---|
| 1–10 | 1–5 | Tắt | Tắt | Hạ phẩm 7–16 |
| 11–20 | 1–5 | Theo user | Tắt | Trung phẩm 3–12 |
| 21–30 | 6–10 | Theo user | Theo hero Tâm Ma, cấp cố định | Thượng phẩm 1–10 |

Ba khoảng trên là dữ liệu khởi tạo. Admin có thể đổi từng tầng. Giữ sprite Tâm Ma. Không sao chép trang bị, Khai Khiếu hay Pháp Bảo của user. Giữ tiến độ, vé, quyền nhận thưởng và lịch sử giao dịch.

## 2. Dữ liệu khởi tạo 30 tầng

Hệ số và cấp Lĩnh Vực dưới đây là đề xuất để thử nghiệm. Hai cột hệ số lần lượt nhóm HP/ATK/DEF và tốc đánh/tốc hồi chiêu vì giá trị khởi tạo bằng nhau. Từng trường được lưu riêng. Các hệ số khác mặc định 1. Dấu — nghĩa là tắt.

| Tầng | hero_id | HP, ATK, DEF | Tốc đánh, hồi chiêu | Thần Luân | Lĩnh Vực |
|---:|---|---:|---:|---|---:|
| 1 | hero_1 | 0.70 | 0.70 | — | — |
| 2 | hero_2 | 0.80 | 0.75 | — | — |
| 3 | hero_3 | 0.90 | 0.80 | — | — |
| 4 | hero_4 | 1.00 | 0.85 | — | — |
| 5 | hero_5 | 1.10 | 0.90 | — | — |
| 6 | hero_1 | 1.20 | 0.95 | — | — |
| 7 | hero_2 | 1.30 | 1.00 | — | — |
| 8 | hero_3 | 1.40 | 1.05 | — | — |
| 9 | hero_4 | 1.50 | 1.10 | — | — |
| 10 | hero_5 | 1.60 | 1.15 | — | — |
| 11 | hero_1 | 1.70 | 1.20 | Theo user | — |
| 12 | hero_2 | 1.80 | 1.25 | Theo user | — |
| 13 | hero_3 | 1.90 | 1.30 | Theo user | — |
| 14 | hero_4 | 2.00 | 1.35 | Theo user | — |
| 15 | hero_5 | 2.10 | 1.40 | Theo user | — |
| 16 | hero_1 | 2.20 | 1.45 | Theo user | — |
| 17 | hero_2 | 2.30 | 1.50 | Theo user | — |
| 18 | hero_3 | 2.40 | 1.55 | Theo user | — |
| 19 | hero_4 | 2.50 | 1.60 | Theo user | — |
| 20 | hero_5 | 2.60 | 1.65 | Theo user | — |
| 21 | hero_10 | 2.70 | 1.70 | Theo user | 15 |
| 22 | hero_9 | 2.80 | 1.75 | Theo user | 17 |
| 23 | hero_7 | 2.90 | 1.80 | Theo user | 18 |
| 24 | hero_8 | 3.00 | 1.85 | Theo user | 19 |
| 25 | hero_6 | 3.10 | 1.90 | Theo user | 21 |
| 26 | hero_10 | 3.20 | 1.95 | Theo user | 23 |
| 27 | hero_9 | 3.30 | 2.00 | Theo user | 24 |
| 28 | hero_7 | 3.40 | 2.05 | Theo user | 25 |
| 29 | hero_8 | 3.50 | 2.10 | Theo user | 26 |
| 30 | hero_6 | 3.60 | 2.15 | Theo user | 27 |

## 3. Hợp đồng cấu hình

Trong [trial_tower.json](../../data/trial_tower.json), V2 có `schema_version = 2`, `settings`, `arena`, `preparation`, `combat_rules`, `reward_rules` và `floors[]`. Số tầng bằng độ dài danh sách. Server có thể trả `floor_count` cho client. Các hệ số tăng tuyến tính cũ chỉ phục vụ tạo dữ liệu trong editor.

| Nhóm | Giá trị ban đầu và quy tắc |
|---|---|
| settings | enabled, daily_tickets 2, ticket_cap 20. Tắt tháp chặn lượt mới, vẫn cho kết toán lượt đang chạy |
| arena | world_size [1800, 3200], edge_margin 96, spawn_gap 720 |
| preparation | combat_level 20, upgrade_count 19, countdown_sec 5. Giữ supports và điều kiện chọn thẻ |
| combat_rules | Tỷ lệ sát thương toàn tháp chỉnh được trên Web Admin, hiện tại 30% (`0.3`). Giữ cuồng bạo sau 90 giây và các hệ số tăng ATK, kháng, trần kháng trong seed |
| reward_rules | Giữ công thức EXP hiện hành. Cho phép chọn preset, hệ số, ngưỡng và bước làm tròn |
| floors | Tầng liên tục 1..N. Hero, cấp, 10 hệ số, tốc hồi chiêu, Thần Luân, Lĩnh Vực và hai nhóm thưởng |

### Tỷ lệ sát thương toàn tháp

Trong **Web Admin → Tâm Ma Tháp → Cấu hình → Luật chiến đấu**, thêm trường **Tỷ lệ sát thương (%)**. Mục tiêu là kéo dài giao tranh để người chơi thấy nhiều lượt thi triển kỹ năng hơn. Giữ 50% khi chuyển đổi dữ liệu hiện tại và dùng 30% làm mức thử nghiệm.

- Hiển thị giá trị đang chạy và bản nháp cạnh nhau. Cho nhập số hoặc chọn nhanh **30%**, **50%**, **100%**. Ghi chú ngay cạnh trường “30% nghĩa là giữ lại 30% sát thương đầu vào cho cả hai phe”.
- Dùng duy nhất `combat_rules.damage_multiplier` cho mọi tầng. Web hiển thị hệ số × 100 và chia 100 khi lưu. Ví dụ nhập 30% lưu `0.3`. Chỉ sửa trường này, giữ nguyên các luật cuồng bạo. Web và server chặn giá trị rỗng, không hữu hạn, ≤ 0% hoặc > 100%.
- Khi publish, hiển thị thay đổi **50% → 30%**. Server chốt hệ số theo release lúc bắt đầu trận. Trận đang đấu giữ giá trị cũ. Không thay đổi Di Tích, chế độ khác, phần thưởng hay càn quét.
- [TrialTowerBattle.gd](../../../client/src/ui/TrialTowerBattle.gd) gán cùng hệ số cho người chơi và Tâm Ma. [TowerFighter.take_damage](../../../client/src/actors/TowerFighter.gd) nhân sát thương đầu vào đúng một lần trước khi chuyển cho xử lý sát thương chung. Không nhân thêm vào ATK, hồi máu hoặc lượng khiên.

| Xem trước với một đòn đầu vào 1.000 | 50% hiện tại | 30% thử nghiệm |
|---|---:|---:|
| Sát thương chuyển sang bước xử lý chung | 500 | 300 |

Mức thử nghiệm giảm 40% sát thương đầu vào so với mức hiện tại. HP thực mất còn phụ thuộc phòng thủ, khiên và hiệu ứng. Không suy ra thời lượng trận chỉ từ tỷ lệ này.

### Ví dụ tầng 23

```json
{
  "floor": 23,
  "hero_id": "hero_7",
  "hero_level": {
    "mode": "mirror_player",
    "level": null
  },
  "stat_multipliers": {
    "hp": 2.9,
    "atk": 2.9,
    "def": 2.9,
    "move_speed": 1,
    "attack_speed": 1.8,
    "attack_range": 1,
    "crit_rate": 1,
    "crit_damage": 1,
    "regen_percent_per_10s": 1,
    "element_resist_pct": 1
  },
  "cooldown_speed_multiplier": 1.8,
  "than_luan": {
    "mode": "mirror_player",
    "level": null
  },
  "domain": {
    "mode": "fixed_level",
    "level": 18
  },
  "first_rewards": [
    {
      "kind": "exp",
      "label": "EXP theo cấp và tầng",
      "formula": "current_level_floor_percent"
    },
    {
      "kind": "gold",
      "amount": 250000,
      "label": "250K Vàng"
    },
    {
      "kind": "item",
      "item_id": "law_fragment_high",
      "amount": 3,
      "label": "3 Mảnh pháp tắc thượng phẩm"
    }
  ],
  "repeat_rewards": [
    {
      "kind": "exp",
      "label": "EXP theo cấp và tầng",
      "formula": "current_level_floor_percent"
    },
    {
      "kind": "gold",
      "amount": 50000,
      "label": "50K Vàng"
    },
    {
      "kind": "item",
      "item_id": "law_fragment_high",
      "amount": 3,
      "label": "3 Mảnh pháp tắc thượng phẩm"
    }
  ]
}
```

### Quy tắc mode và level

| mode | level trong cấu hình | Khi bắt đầu trận |
|---|---|---|
| disabled | 0 | Tắt chỉ số, logic và VFX. Chỉ dùng cho Thần Luân, Lĩnh Vực |
| mirror_player | null | Hero lấy cấp hero đang đánh. Thần Luân lấy cấp tài khoản. Lĩnh Vực lấy cấp của hero người chơi đang đánh |
| fixed_level | Số nguyên 1..max của catalog liên quan | Dùng cấp đã chọn, độc lập tiến độ sở hữu của user |

Chế độ theo user trả cấp 0 cho hệ thống bổ trợ chưa mở. Khi user dùng Hero 1 có Lĩnh Vực cấp 15 gặp Hero 7 ở chế độ mirror, Tâm Ma dùng **Thiên Cơ Khôi Lỗi Vực cấp 15**. Server chốt cấp thực chiến lúc start. Không thay đổi hồ sơ user. Phân biệt thiếu catalog (lỗi) với chưa mở khóa (cấp 0).

## 4. Tính chỉ số và chiến đấu

1. Dùng cấp nhân vật đã chốt và Hero Catalog cùng release. Bắt buộc `formula_version = 2`, phủ kín 1..cap, Lv.1 bằng Base. Cấp chiến đấu 20 dùng cho nâng cấp trong trận, độc lập cấp nhân vật.
2. Với từng chỉ số, tính `H = roundStat4(Base + Growth × cumulativeV2(balance_stats[stat] ?? balance_x, L, cap))`, sau đó `D = roundStat4(H × stat_multipliers[stat])`. Dùng SPD points, 100 SPD bằng một đòn/giây. Thời gian hồi bằng thời gian gốc chia cho `cooldown_speed_multiplier`.
3. Server áp dụng Thần Luân, sau đó thuộc tính tự thân Lĩnh Vực theo quy tắc catalog. Trả chỉ số đầu trận đã tính. Godot không nhân lại hệ số tầng hoặc cộng lại thuộc tính tự thân, kể cả lúc chuyển từ chuẩn bị sang đếm ngược. Sau đó áp dụng thẻ, hiệu ứng chiến đấu và cuồng bạo.
4. Giữ chính sách tương quan nguyên tố hiện hành với hệ lấy từ hero đối thủ. Lĩnh Vực lấy bậc, bán kính, khuếch đại, nhịp kích hoạt và hiệu ứng của bộ tương ứng. Bỏ đường xử lý khuếch đại giả lập và bán kính 280px cho V2. Hai bộ điều khiển xử lý tranh chấp, kể cả khi chỉ một phe mở Lĩnh Vực.
5. Godot khởi tạo Tâm Ma từ `demon_hero_id`, giữ ngoại hình riêng. AI chọn thẻ hợp lệ theo trọng số và ưu tiên. Kiểm tra trận pháp Hero 6, khôi lỗi Hero 7, linh thú Hero 8, áp sát và Hỏa Ấn Hero 9, chuỗi khống chế Hero 10. Triệu hồi kế thừa đúng phe, không nhân lại hệ số và được dọn khi kết thúc.

## 5. Phần thưởng và càn quét

- Thắng tầng mới nhận `first_rewards` đúng một lần. Đánh lại và càn quét dùng `repeat_rewards`. Hỗ trợ exp, gold, gems, item. Tra tên, icon và phẩm cấp qua catalog. Giữ cả các dòng thưởng mốc trùng ID vật phẩm.
- Preset `current_level_floor_percent` giữ phép tính trong [sweep_rpc.ts](../../nakama/data/modules/sweep_rpc.ts) là `ceil(nextExp × 0.005 × userLevel × floor / 100 / 5000) × 5000`. Các lựa chọn mới gồm EXP cố định và phần trăm EXP lên cấp. Dùng chung hàm cho xem trước, kết toán và càn quét.
- Chi phí và thời gian càn quét tiếp tục thuộc `system.tower_sweep`. Khóa release khi bắt đầu đợt. Giữ quy tắc trừ vé đánh tay khi thắng, đối soát giao dịch và chống nhận trùng theo run.

## 6. Web Admin

Route đề xuất `/dashboard/trial-tower`. Sáu tab chính dùng cùng bản nháp.

| Tab | Thao tác chính |
|---|---|
| Tổng quan | Xem số tầng, số hero, phân bố Thần Luân và Lĩnh Vực, đường tăng trưởng, tổng thưởng, lỗi và thay đổi chưa publish |
| Danh sách tầng | Lọc theo khoảng, hero, hệ, chế độ. Sửa, sao chép từng phần, thêm tầng kế tiếp |
| Cân bằng | Chỉnh 10 hệ số và tốc hồi chiêu. Gán, cộng, tăng theo %, tăng theo bước hoặc nội suy. Chọn theo tầng hoặc hero |
| Phần thưởng | Sửa hai nhóm thưởng, chọn vật phẩm, công thức EXP, xem trước số lượng từng tầng |
| Cấu hình | Vé, đấu trường, chuẩn bị, thẻ hỗ trợ, tỷ lệ sát thương toàn tháp (%), cuồng bạo và liên kết cấu hình càn quét |
| Lịch sử | Xem diff, người sửa, phiên bản, xuất bản và khôi phục |

Editor tầng gồm **Thông tin, Sức mạnh, Thần Luân, Lĩnh Vực, Phần thưởng, Mô phỏng**. Đổi hero cập nhật hệ, kỹ năng, chỉ số và bộ Lĩnh Vực. Giữ hệ số, chế độ và thưởng, báo lỗi nếu cấp cũ không hợp lệ. Chỉ cho nhập cấp ở fixed_level. Tách cấp giả lập khỏi dữ liệu lưu. Mô phỏng hiển thị đóng góp từng nguồn và so sánh tầng liền kề. Không suy ra tỷ lệ thắng từ bảng chỉ số.

Tái dùng module nhân vật chuẩn C310 để sửa chỉ số gốc. Form dùng Zod, react-hook-form, ItemSelectDialog, ItemQuantity, LevelFormulaDialog và ConfirmDialog. Theo dual-theme, token semantic và rarity dùng chung. Service qua nakamaFetch, AbortController, đủ loading/empty/error kèm retry/success.

## 7. Giao diện Nakama và Godot

Các trường chính dưới đây mô tả hợp đồng dự kiến, giữ các trường xác thực, đối soát và chống lặp của RPC hiện hành.

| RPC gameplay | Request | Response chính |
|---|---|---|
| get_trial_tower_status | {} | snapshot gồm tiến độ, vé, tầng, demon_hero_id, hệ suy ra, chế độ cấp và thưởng xem trước |
| start_trial_tower | floor, hero_id của người chơi, request_id | run_id, release_id, demon_hero_id, ba cấp thực chiến, chỉ số, dữ liệu chuẩn bị |
| prepare_trial_tower | run_id, picks | Lựa chọn AI, trạng thái đếm ngược và mốc bắt đầu |
| finish_trial_tower | run_id, result, player_hp, demon_hp | result, highest_cleared, rewards, duplicate và trạng thái sau kết toán |

Status không tự đoán cấp theo hero chưa chọn. UI Godot cập nhật xem trước khi đổi hero, dùng kết quả start làm chuẩn. Hiển thị hóa thân, hệ, kỹ năng, cấp bổ trợ và hai nhóm thưởng.

| RPC admin đề xuất | Request | Response chính |
|---|---|---|
| admin_get_trial_tower | {} | config, draft, revision, release_id |
| admin_save_trial_tower | config, expected_revision | draft, revision, issues |
| admin_validate_trial_tower | config | valid, errors, warnings theo đường dẫn trường |
| admin_preview_trial_tower | config, floor, player_input | cấp thực, chi tiết chỉ số và thưởng |
| admin_publish_trial_tower | expected_revision, reason | release_id, revision, diff |
| admin_trial_tower_history | cursor, limit | entries, next_cursor |
| admin_rollback_trial_tower | release_id, expected_revision, reason | release_id mới, revision |

Nakama dùng chung towerResolveFloor, towerResolveHeroLevel, towerResolveThanLuan, towerResolveDomain, towerBuildDemonAttributes và towerResolveRewards cho preview và runtime. Client không quyết định chỉ số hoặc thưởng. Admin qua HTTP có phân quyền. Gameplay nhẹ dưới 64 KB ưu tiên WebSocket, payload lớn và kết toán nặng qua HTTP. Bọc RPC đọc catalog bằng c277WithStaticCatalog. Mutation trả đủ trạng thái để tránh gọi đọc lại.

**Mất kết nối** — Không tạo trận, cấp thưởng hay publish cục bộ. Giữ draft chưa gửi, báo lỗi và cho thử lại. Khi mất phản hồi start, dùng lại request_id. Khi mất phản hồi finish, dùng lại run_id và cùng kết quả. Chỉ dùng cache sau xác minh bootstrap online.

## 8. Xuất bản và chuyển đổi

1. Sao lưu cấu hình đang phát hành. Dry-run chuyển đổi 30 tầng, so sánh từng dòng thưởng và tổng theo loại. Chạy lại không ghi đè bản admin đã sửa.
2. Thay kiểm tra bằng hằng số trong [progression_rpc.ts](../../nakama/data/modules/progression_rpc.ts) bằng kiểm tra cấu trúc. Chặn tầng trùng hoặc thiếu, hero và item không tồn tại, hệ số không hữu hạn, HP hay tốc độ không dương, thiếu kỹ năng mở đầu, thiếu thẻ hợp lệ, mode/level sai, thiếu bộ Lĩnh Vực đang bật và thưởng không hợp lệ.
3. So sánh revision để chặn ghi đè đồng thời. Hiển thị diff và cảnh báo biến động sức mạnh. Không giảm số tầng khi chưa có phương án bảo toàn tiến độ vượt trần mới. Publish nguyên tử, ghi người thao tác, thời điểm và lý do.
4. Phân biệt schema tháp V2 với snapshot trận V4. Lưu release_id, floor, ID hai hero, các cấp đã chốt và trạng thái động. Tra dữ liệu tĩnh từ release của trận. Không nhân bản catalog. Đọc tương thích snapshot V2/V3 và giữ công tắc MATCH_SNAPSHOT_V4_ENABLED.
5. Phát hành client tương thích trước khi bật luật mới. Trận cũ giữ luật cũ. Rollback từ bản đã lưu, bảo toàn vé, highest_cleared, inventory, receipt, lịch sử và các đợt càn quét đang chạy.

## 9. Kế hoạch bàn giao và nghiệm thu

| Pha | Đầu ra và điều kiện qua bước |
|---|---|
| 1 · Thiết kế | Rà soát contract, seed, công thức, tương thích client cũ và diff chuyển đổi |
| 2A · Nakama | Config, resolver, rewards, admin RPC, migration, release và test chống trùng |
| 2B · Godot | TrialTowerService, TrialTowerBattle, TrialTowerDemon, TowerFighter và controller hai phe. Kiểm tra sau prepare không mất hoặc nhân đôi chỉ số |
| 3A · Web | Sáu tab, editor, sửa hàng loạt, mô phỏng và lịch sử. Kiểm tra phân quyền, hai theme, typecheck, lint, build và preview |
| 3B · Game UI | Preview tầng, HUD, hiệu ứng, kiểm tra Android và dọn thực thể |
| 4 · QA | Báo cáo đối chiếu số liệu, cân bằng thực chiến, thử publish và rollback trước khi phát hành |

**Bộ kiểm thử tối thiểu**

- 10 hero người chơi × 30 tầng, chú ý 10→11, 20→21 và 29→30. Thử đổi tầng 23 sang Hero 9 rồi kiểm tra hệ Hỏa, kỹ năng, Lĩnh Vực và thưởng giữ nguyên.
- Chín tổ hợp chế độ Thần Luân/Lĩnh Vực, cấp 0, cấp tối đa, sai cấp, user chưa mở khóa. Đối chiếu Web, Nakama và Godot đến 4 chữ số thập phân với cùng đầu vào.
- Đấu cùng hero, Hero 7 gặp Hero 8 ở cả hai chiều, tranh chấp Lĩnh Vực, sát thương theo phe, giới hạn triệu hồi, cuồng bạo và timeout.
- Kiểm tra first/repeat/sweep cả 30 tầng, gửi lại kết toán, ngắt mạng, publish giữa trận, rollback, migration chạy hai lần và snapshot lịch sử. Không đổi tiến độ hay phát lại quà mốc.

- Thử lưu và đọc lại 30%, 50%, 100%. Chặn 0%, số âm và trên 100%. Kiểm tra cả hai chiều với đòn thường, kỹ năng, sát thương theo thời gian và đòn từ triệu hồi trúng nhân vật. Khi đổi 50% → 30% giữa trận, xác nhận trận cũ giữ 50%, trận mới dùng 30%.
- So sánh hai mức trên cùng đội hình, cấp, thẻ và trang bị ở tầng 10, 20, 30. Ghi thời gian trận trung vị, số lần tung chiêu, tỷ lệ chạm mốc cuồng bạo 90 giây, hết giờ và thắng trước khi chọn mức phát hành.

## Changelog

| Phiên bản | Ngày | Thay đổi |
|---|---|---|
| 2.1.1 ACTIVE | 2026-12-30 | Chuyển tỷ lệ sát thương toàn tháp (`combat_rules.damage_multiplier`) về **30% (`0.3`)** trên seed và bản xuất bản live |
| 2.1.0 ACTIVE | 2026-12-30 | Hoàn tất triển khai 4 lớp (Seed/Migration, Nakama V2 + 7 admin RPC, Godot combat/lobby, Web Admin 6 tab), nghiệm thu 8 case UI Godot SDK và benchmark cân bằng 50% vs 30% ([báo cáo](../reports/C181_V2_ACCEPTANCE.md)) |
| 2.1.0 DRAFT | 2026-12-30 | Cho chỉnh tỷ lệ sát thương toàn tháp trên Web Admin, xem trước và kiểm thử 50% → 30% |
| 2.0.0 DRAFT | 2026-12-30 | Hero ID từng tầng, hệ số từng chỉ số, Thần Luân và Lĩnh Vực theo mode/level, Web Admin, thưởng và release |
| 1.0.0 | 2026-10-23 | C181 mở rộng lên 30 tầng |
