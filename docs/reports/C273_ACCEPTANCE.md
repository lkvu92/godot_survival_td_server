# C273 — nghiệm thu quản lý Linh Căn

Date: 2026-11-07. Technical status: PASS. Gate score: 9/10.

## Kết quả

- Hai bảng domain cho linh căn và từng level; audit thao tác riêng. Chỉnh sửa trực
  tiếp, không draft/release/version cấu hình. Năm hệ hiện có, max level tối đa100.
- Bỏ EXP hoàn toàn theo yêu cầu. Migration bảo toàn nguyên liệu, vàng, tỷ lệ và
  khuếch đại đang có hiệu lực; Ngộ Đạo Phù và tiêu hao khi thất bại giữ nguyên.
- API admin, validate và lưu nguyên tử, không ghi đè dữ liệu admin khi đọc lại.
- Web `/dashboard/spirit-roots`: danh sách/lọc, editor, drawer level, nhiều
  nguyên liệu, tỷ lệ đến hai chữ số thập phân, khuếch đại tổng, thêm level,
  xác nhận lưu/tắt. Không tràn ngang document trên mobile.
- Godot đọc cấu hình DB cho preview và trước trận; nhiều material, thiếu material
  bất kỳ thì chặn nâng; server kiểm tra lại. Cùng snapshot cho combat power và
  công thức sát thương hiện có. Receipt dùng collection character-scoped sẵn có.

## Evidence

1. `server/tests/test_spirit_roots.cjs`: **487 checks PASS**, **66 SQL calls**,
   PostgreSQL16 disposable tại127.0.0.1:55473 (không phải database người chơi).
   Kiểm tra đủ150 level về mức tiêu hao/rate cũ, save/readback, seed không ghi đè,
   rollback khi item không hợp lệ, payload sai, audit, cursor, multi-material,
   0%/100%, charm, retry, CAS failure, tắt nâng và isolation qua characterRuntime
   thực với cùng request ID ở hai server.
2. `npm run build` trong server/nakama: compile và runtime packaging PASS.
3. `server/tests/run_static_tests.ps1`: PASS toàn bộ suite, gồm68 Python checks
   và các regression hiện có; `client/tests/run_static_tests.ps1`: PASS.
4. Web `npm run lint`, `npm run typecheck`, `npm run build`: PASS.
   `tests/spirit-roots-browser.mjs`: PASS với Nakama giả/session tổng hợp, lưu
   thất bại rồi retry thành công, hai material, vàng99, tỷ lệ42.25%, hai theme,
   viewport390px và loading/empty/error/success. Không mutate account thật.
   Ảnh kiểm tra: workspace `tmp/c273-browser/{list-light,list-dark,level-drawer,mobile}.png`.
5. `npm run preview`: OpenNext Worker build PASS, Wrangler ready tại8787;
   GET `/dashboard/spirit-roots` trả307 về login khi chưa có session.
6. Godot4.6.3 headless:
   - `TestSpiritRoots.tscn`: PASS, rules, per-element amplification/power,
     multi-material UI, precision, max/disabled gates.
   - `verify_element_upgrade_balance.tscn` với server progression fixture: PASS.
   - `TestElementCombatRuntime.tscn` với server progression fixture: PASS.
   - `TestSharedCombatDamage.tscn`: **611 checks PASS**.
   - Editor import/parser: không script/parse error.

## Giới hạn / rollout

Đã kiểm chứng source, SQL thật trong DB tách biệt, runtime VM + character adapter,
Godot và web mock qua proxy thật. Đã cài vào stack `survival_td_local`: runtime mới
khởi động thành công, đăng ký các RPC quản trị, healthcheck tại127.0.0.1:7350 trả200;
DB có5 linh căn/150 level và0 audit chỉnh sửa admin. Migration chỉ ghi các bảng
cấu hình mới, không sửa profile/inventory. Backup trước/sau tại workspace
`tmp/c273-local/1794044253514`; chạy lại bảo toàn dữ liệu hiện tại.

Chưa cập nhật production hoặc deploy web production. Khi rollout cần backend
và client cùng đợt vì bootstrap Godot mới bắt buộc snapshot root mới.

Không thiết kế lại cân bằng hoặc thêm ATK/HP/DEF. Giảm max level đã lưu bị chặn để
bảo toàn tiến trình. Không tuyên bố đã kiểm chứng gameplay trực tuyến production
hoặc cân bằng cho các level do admin tự thêm.


## C273 v1.0.1 - DB-only runtime
Removed automatic legacy migration from gameplay and admin reads. Legacy formulas and migration now live in an operator/test-only tool excluded from runtime packaging. Empty or missing roots remain missing; gameplay blocks and admin get returns 404. Explicit admin save can repair data. PostgreSQL regression PASS: 493 checks, 52 SQL calls, including no implicit seed and missing-root reconstruction prevention. Backend build/packaging and full server static suite PASS. No UI changes or production deployment. Gate score 9/10.
