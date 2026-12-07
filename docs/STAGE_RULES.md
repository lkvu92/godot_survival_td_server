# Quy tắc stage chiến dịch

Tài liệu này mô tả quy tắc hiện hành của stage Normal, Epic và Legend. Dữ liệu gameplay được phát hành từ Nakama DB; `data/stage_levels.json` và gói tác giả Arc 8 là đầu vào phiên bản. Client chỉ hiển thị catalog và tiến trình do server trả về. Các trận đã được chấp nhận giữ snapshot phần thưởng tại thời điểm bắt đầu.

## Mở khóa

| Phạm vi | Điều kiện |
|---|---|
| Arc đầu tiên | Đạt cấp tối thiểu của arc. |
| Arc kế tiếp | Đạt cấp tối thiểu **và** thắng Normal ở toàn bộ stage của arc chiến dịch liền trước. |
| Normal stage N | Thắng Normal stage N−1 trong cùng arc; stage đầu tiên là điểm vào. |
| Epic stage 1 | Thắng Normal ở toàn bộ stage trong arc đó. |
| Epic stage N | Thắng Epic stage N−1 trong cùng arc. |
| Legend stage 1 | Thắng Epic ở toàn bộ stage trong arc đó. |
| Legend stage N | Thắng Legend stage N−1 trong cùng arc. |

Thứ tự N dựa trên thứ tự stage trong catalog, không suy từ chuỗi ID. Chỉ cần thắng; không cần hạng S để mở khóa. Điều kiện tính riêng cho từng arc; chiến thắng ở arc khác không thay thế được. Các ngưỡng tính năng cấp 10/22, thể lực và điều kiện sở hữu nhân vật vẫn áp dụng. Server từ chối cả bắt đầu trận lẫn càn quét nếu thiếu điều kiện, kể cả khi hồ sơ còn quyền mở cũ. Arc tập luyện và phòng admin có quy tắc riêng.

## Kết toán và nhóm thưởng

Chỉ thắng trận mới nhận loot stage. Nếu stage có boss và `boss_loot_table` không rỗng, bảng boss thay cho `loot_table`, không cộng hai bảng. Vàng và các **loại thưởng** được xét riêng: đá hệ, Thiên Tinh, vé càn quét, mảnh pháp bảo và các vật phẩm khác có thể xuất hiện cùng một lần clear. Trong **loại đá hệ**, chỉ chọn **một hệ** theo trọng số cấu hình; không nhận hai hệ đá từ cùng một lần clear. `drop_rate` của các dòng đá trong bảng tác giả là trọng số lựa chọn, không phải xác suất tung riêng từng hệ. Preview chuẩn hóa các trọng số này thành tỷ lệ chọn từng hệ.

| Mode | Vật phẩm đá hệ | Thiên Tinh |
|---|---|---|
| Normal | `stone_*_low` (đá hạ) | `talisman_heavenly_crystal` (Hạ) |
| Epic | `stone_*_medium` (đá trung) | `talisman_heavenly_crystal_medium` (Trung) |
| Legend | `rune_*_high` (phù văn/đá thượng) | `talisman_heavenly_crystal_high` (Thượng) |

Mỗi lần thắng stage chiến dịch có một lượt chọn đá hệ. Ở arc 1–5, hệ chính chiếm 75%, mỗi hệ còn lại 6,25%; ở arc 6–8, năm hệ chia đều 20% mỗi hệ. Legend chỉ chọn trong nhóm `rune_*_high`, không trộn đá trung. Huyền Thiết hiện không nằm trong phần thưởng stage.

### Tỷ lệ Thiên Tinh

| Mode | Stage thường | Boss stage 5 | Boss stage 10 |
|---|---:|---:|---:|
| Normal | 0% | 50% | 100% |
| Epic | 30% | 100% | 100% |
| Legend | 45% | 100% | 100% |

Thiên Tinh tung độc lập với lần chọn đá hệ. Số lượng đá và Thiên Tinh dùng `base_quantity` cùng hệ số hạng kết quả trong cấu hình; tài liệu này không đặt thêm phân bố số lượng cho chúng.

### Vé và vật phẩm khác

- Vé càn quét chiến dịch chỉ xét khi **thắng trận thường**: 25% không vé, 60% một vé, 15% hai vé. Càn quét, thua và tập luyện không sinh vé này.
- Vé càn quét tháp có tỷ lệ riêng ở boss stage 10 của arc 1–7 khi thắng trận thường: Normal 5%, Epic 7,5%, Legend 10%.
- Bùa tẩy điểm (`reset_talisman`) có tỷ lệ 5% ở boss stage 10 Legend của arc 1–8.
- Vàng là phần thưởng chắc chắn của trận thắng hợp lệ. Lượng vàng và vật phẩm theo cấu hình stage, mode và hệ số số lượng của hạng S/A/B/C/D: 100%/90%/80%/70%/60%. EXP có công thức riêng theo stage và mode, không dùng hệ số số lượng này. Hạng tốt nhất từng thắng và hạng trận hiện tại là hai dữ liệu khác nhau.

### Mảnh pháp bảo Legend

Chỉ boss stage **5 và 10**, mode **Legend**, trong arc **1–8** có nhóm mảnh pháp bảo. Arc 1–5 rơi mảnh Hạ phẩm; arc 6–8 rơi mảnh Trung phẩm. Danh sách mảnh phù hợp với **hệ cố định của boss** trong dữ liệu stage.

1. Tung một lần cho **nhóm mảnh**, xác suất trúng **30%**.
2. Nếu trúng, chọn số lượng: **1 mảnh 70%**, **2 mảnh 20%**, **3 mảnh 10%**.
3. Sau đó chọn **một loại mảnh** hợp lệ theo trọng số; toàn bộ số lượng ở bước 2 thuộc cùng loại đó.

Nhóm mảnh được tung độc lập với đá hệ, Thiên Tinh và vé. Tỷ lệ hiển thị của từng loại mảnh là xác suất 30% nhân trọng số loại đó trên tổng trọng số; 70/20/10 là phân bố số lượng **sau khi** trúng nhóm. Trận đã bắt đầu hoặc phiên càn quét đã chấp nhận trước khi thay đổi cấu hình giữ quy tắc trong snapshot cũ.

## Nguồn kiểm chứng

- [C192 mở khóa arc/mode](contracts/C192_ARC_DIFFICULTY_UNLOCKS.md) và [C144 kết toán/càn quét](contracts/C144_STAGE_SWEEP.md).
- `data/stage_levels.json`, `tools/stage_boss_fragments.cjs`, `nakama/data/modules/sweep_rpc.ts`, `nakama/data/modules/progression_rpc.ts`.
- `tests/test_arc_mode_unlocks.cjs`, `tests/test_stage_award_rules.cjs`, `tests/test_stage_sweep.cjs`.

Tài liệu này mô tả dữ liệu và logic trong repository. Thay đổi catalog ở DB có hiệu lực sau khi được phát hành; migration `migrations/288_stage_awards.sql` chưa tự chạy chỉ vì file đã được tạo.
