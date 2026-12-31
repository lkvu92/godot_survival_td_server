# C378 • Ưu tiên hiệu ứng và xuyên đòn 1.1.1

Dữ liệu từ game_skills.levels qua get_game_config và release hiện hành. Không dùng cấu hình offline. Mỗi tầng có thể khai báo effect_policies theo khóa chỉ số thời lượng. Mỗi giá trị chứa resistance_policy (normal mặc định hoặc unresistable), chance (0..1, mặc định 1) và uncleansable (boolean, mặc định false). Effect trực tiếp nhận các trường này ở cấp effect.

EffectService.status_lands kiểm tra tỷ lệ một lần. Không thể kháng bỏ qua kháng bất lợi, miễn khống chế và giảm thời lượng, vẫn phải trúng mục tiêu hợp lệ. Thanh tẩy là bước riêng. Kháng khống chế 100% loại bỏ khống chế thường trước khi ghi trạng thái. Lĩnh vực giảm tốc di chuyển theo phần kháng còn thiếu. Giảm DEF và sát thương theo thời gian không phải khống chế.

## Quy tắc khiên

game_skills.levels[].pierce_policy nhận normal (mặc định) hoặc unblockable. Khiên chỉ dừng đường đánh hoặc lan truyền, không làm creep miễn sát thương. Đọc chính sách từ tầng đang dùng. shield_note chứa mô tả vi/en/zh cho thẻ kỹ năng, policy_note dùng cho các tương tác chỉnh được trên Admin. Không tăng số mục tiêu của đạn đơn. Dữ liệu release cũ thiếu trường vẫn dùng normal.

## Cấu hình và đồng bộ

- Web Admin → Nhân vật → Kỹ năng. Mở dòng chính sách ở từng tầng để chỉnh tỷ lệ, kháng, thanh tẩy và khả năng xuyên khiên cho các lần tác động được khai báo. Hero 1 S3, Hero 5 S2/S4, Hero 6 S3, Hero 7 S4, Hero 9 S4 hỗ trợ chỉnh tại đây.
- HTTP admin_skill_policy_save yêu cầu CONFIG_ADMIN_USER_ID và nhận id, level, expected_note, effect_policies, pierce_policy. Trả success và note. Bản nháp có kiểm tra xung đột. Dùng publish_config_release để áp dụng. policy_note.vi và policy_note.en đi cùng tầng trong release.
- Băng Bạo và Băng Chùy dùng effects. Pháp bảo 16 và 27 dùng cast_config.control_policy. Pháp bảo 20 và 25 dùng cast_config.effect_bindings cho choáng. Các lần đẩy lùi và làm chậm vẫn theo mặc định.
- DB hiện có dùng `server/db/migrations/0014_c378_shield_priority.sql`, sau đó xuất bản cấu hình và release V4. Migration cập nhật theo ID và tầng, giữ các chỉ số đã có và bổ sung trường hợp trận bị thiếu của H6 S3. Không sửa release cũ.
- Riêng DB dev, chạy `node server/tools/apply_c378_local.cjs` để thử trong giao dịch rollback. Thêm `--apply` để ghi migration và xuất bản. Nếu bị gián đoạn sau khi ghi, dùng `--apply --republish`.
- DB trắng chạy `db_lifecycle.py migrate` rồi `seed`. Catalog khởi tạo trong `server/db/init_data/01_game_catalog.sql` đã chứa 150 tầng cùng release V4 chuẩn hóa về phiên bản 1. Bản dev 136 tương ứng với bản init rel_1_1_fcb81ed7.
- Kiểm thử bằng node server/tests/test_c378_effect_priority.cjs sau khi build và godot --headless --path client res://tests/c378_effect_priority.tscn.

## Ma trận chặn đòn Arc 7–10

Áp dụng khi khiên C376 đang bật và đường đánh gặp creep có khiên. **Chặn** là dừng phần đòn đánh tương ứng tại creep, creep vẫn chịu đòn. **Qua** là khiên không can thiệp. Dấu — giữ hành vi hiện tại ngoài phạm vi đợt này.

| Hero | S1 | S2 | S3 | S4 |
|---|---|---|---|---|
| H1 Băng Tuyết Thánh Nữ | Chặn | Qua (vùng) | Qua (liên kết) | — |
| H2 Liệt Diễm Tiễn Tôn | Chặn | Qua (vùng) | Chặn lan truyền | Qua |
| H3 Vô Cực Kiếm Tôn | Chặn | Qua (vùng) | Chặn | — |
| H4 U Ảnh Độc Tôn | Chặn | Chặn | — | Qua |
| H5 Vạn Tượng Quán Âm | Chặn | Qua (vùng) | Qua (vùng) | Chặn từng quyền |
| H6 Cơ Kim Tuyền | Chặn lan truyền | — | — | — |
| H7 Linh Cơ | — | — | — | — |
| H8 Bạch Linh Nữ | Chặn nảy | Qua | Qua | Qua |
| H9 Xích Vũ | Chặn | Qua (vùng) | Qua (vùng) | Qua (vùng) |
| H10 Bạch Thanh | Qua | Qua (vùng) | Qua (vùng) | Chặn từng tia |

### Xử lý va chạm

1. H1 S3 giữ mục tiêu neo ban đầu khi có khiên đứng giữa. H2 S2 và S4, H4 S4 (kể cả kim độc), H9 S3 (cả năm Hỏa Long tự động) bỏ qua khiên. Giữ H9 S4 xuyên khiên.
2. H2 S3 là nội tại của S1. Khi tên chạm khiên đang bật, dừng tên và không sinh nhánh tiếp từ điểm chặn. H6 S1 và H8 S1 dừng chuỗi tại khiên, kể cả khi creep mang khiên là mục tiêu đầu tiên hoặc mục tiêu nảy. Kiểm tra khiên trước khi gây sát thương để đòn kết liễu vẫn dừng chuỗi.
3. H5 S4 và H10 S4 chỉ dừng quyền hoặc tia gặp khiên. H10 S1 giữ quy tắc trúng mục tiêu đầu tiên như khi khiên tắt. Không tự tăng số mục tiêu xuyên. Giữ nguyên đánh thường, Pháp Bảo, các ô — và quy tắc kháng hiệu ứng.
4. H1 S3 giữ chính sách đóng băng khi vỡ kính. H2 S3 kiểm tra khiên lúc tên chạm địch. H8 S1 kiểm tra đoạn từ điểm xuất phát đến mục tiêu tại thời điểm trúng của từng nhánh. Mỗi nhánh đã phóng xử lý độc lập.

### Nghiệm thu

- Kiểm tra 30 ô đã chỉ định (13 chặn, 17 qua) với khiên bật và tắt trên Arc 7–10. Đặt mục tiêu phía sau khiên và một mục tiêu ngoài đường chặn. Đối chiếu sát thương, điểm neo, số nhánh và số lần nảy.
- Thử nhiều tia đồng thời, khiên bật hoặc tắt giữa hai lần va chạm, hai khiên liên tiếp và đòn kết liễu. Đòn vùng và liên kết phải chọn mục tiêu giống ca đối chứng khi tắt khiên.
- Xác nhận các ô — giữ nguyên và test C378 về kháng hiệu ứng vẫn đạt.

## Changelog
|Version|Change|
|---|---|
|1.1.1|Đồng bộ mô tả hiệu ứng không thể kháng của pháp bảo 16, 20, 25 và 27 trong dữ liệu vật phẩm, pháp bảo và bản dịch.|
|1.1.0|Áp dụng ma trận khiên cho 30 kỹ năng, migration 0014 và đồng bộ dữ liệu khởi tạo.|
|1.0.1|Bổ sung kế hoạch chặn đòn Arc 7–10. Chưa thay đổi runtime hoặc dữ liệu.|
|1.0.0|Tách tỷ lệ, kháng, thanh tẩy và chặn đòn. Chuyển các lần choáng chắc chắn và đóng băng khi vỡ kính sang không thể kháng. Giữ các lần có tỷ lệ ở chế độ thường.|
