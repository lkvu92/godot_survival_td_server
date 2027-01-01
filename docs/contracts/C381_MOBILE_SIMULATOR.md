# C381 Mobile simulator
Version 1.0.0 ACTIVE

## Changelog
|Version|Change|
|---|---|
|1.0.0|Separate Android and iOS update policy, editor device profiles and local provider regression tests.|

## Interfaces
PlatformService.current(), is_mobile(), version(), store_url() select presentation and RPC metadata. Only editor development sessions on loopback may load tests/mobile providers via --mock-native --platform=ios or android. Real OS and server verification remain authoritative. Exports exclude test scripts.
get_config_bootstrap, session_status and authenticated requests use {platform: android|ios, app_version: string}. Return existing status and force_update fields with platform-specific minimum and store_url. Existing Android defaults remain compatible. Admin settings carry independent platform versions.
Device preview models viewport, safe area and keyboard. Local identity, challenge, ad and analytics fixtures model success, cancellation and failure. Store fixtures feed verified test envelopes into the real fulfillment path with purchase order, transaction, account, server and generation. Duplicate deliveries and C271 refunds are idempotent. No production mock trust.
Offline or invalid config blocks gameplay and rewards. Retry via online bootstrap only.

## Acceptance
Verify device layouts, provider outcomes, release exclusion, independent updates, Android regressions, SQL fulfillment and recovery, refund replay and tenant isolation. Native Apple SDK validation remains a separate device gate.

## Chạy trên Windows

Đặt biến môi trường C381_GODOT tới Godot 4.6.3 bản console hoặc truyền đường dẫn bằng -Godot. Chạy từ thư mục cha của client và server. Cài dependencies của Nakama và Web Admin trước khi chạy toàn bộ. Docker Desktop cần chạy Linux containers.

```powershell
# Kiểm thử giao diện, provider và tình huống mất mạng, không cần Docker
& ./client/tests/run_mobile_simulator.ps1 -LocalOnly

# Build Nakama, test policy, PostgreSQL 16 + Nakama 3.24.2 tạm, Godot và Zod
& ./client/tests/run_mobile_simulator.ps1

# Mở Login với server tạm, đóng game để thu hồi container
& ./client/tests/run_mobile_simulator.ps1 -Preview ios
& ./client/tests/run_mobile_simulator.ps1 -Preview android
```

Khi dùng server phát triển riêng đã cấu hình loopback và được phép dùng dữ liệu test, có thể chạy trực tiếp.

```powershell
& $env:C381_GODOT --path client -- --mock-native --platform=ios --app-version=4.0.0 --build=42
```

- F9 mở bảng điều khiển. Chọn thiết bị, vùng khuyết, thanh Home, bàn phím, mạng, background/resume, kết quả xác thực và giao dịch. Kích thước và vùng khuyết là mô phỏng theo pixel màn hình dọc. Để kiểm tra đúng tỷ lệ, tắt chế độ nhúng cửa sổ vào editor.
- F10 chụp cửa sổ có renderer vào user:// và ghi danh sách nút cần xem lại vào console. Chỉ chụp dữ liệu thử nghiệm. Bộ kiểm tra dùng hình chữ nhật của nút, có thể báo cả thành phần đang chuyển cảnh.
- Trong tab chức năng ở Login, LOCAL Apple và LOCAL Google dùng định danh ngẫu nhiên riêng trên máy. Link local providers mô phỏng dùng chung tài khoản đã đăng nhập trong phiên hiện tại. Reset local link trả về hai định danh gốc. Không ghép tài khoản thật theo email. Simulator không đọc, lưu hoặc xóa token đăng nhập thông thường.
- Chọn pending để giữ giao dịch, sau đó chọn purchased và bấm Restore để chấp thuận. Unfinished được thử lại khi chọn nhân vật, kết nối lại hoặc resume. Nhật ký user://c381_local_orders.cfg tách theo nền tảng, tài khoản, server và generation. Refund / revoke last chỉ áp dụng cho đơn mock cuối cùng của đúng nhân vật. Chọn revoked để mô phỏng thu hồi. Xác nhận thưởng và xử lý đơn đều cần server.
- Các cờ APP_ENVIRONMENT=develop, MONETIZATION_MODE=mock, C381_LOCAL_SIMULATOR=true chỉ dành cho Nakama test cách ly. Runner tạo và dọn container riêng trong finally. Không cấu hình các cờ này trên cụm dùng dữ liệu thật. Dev server thông thường thiếu một trong ba điều kiện sẽ từ chối đơn Apple giả lập.
- Các request iap_claim của simulator dùng receipt nội bộ c381:purchased, c381:unverified, c381:refunded hoặc c381:revoked. Server suy ra giao dịch từ đơn, khóa theo chủ sở hữu, server và generation. Nhánh Production chưa có StoreKit verifier, iOS vẫn bị chặn. Test nợ C271 dùng dữ liệu thương mại giả trong DB tạm vì đơn mock được miễn tạo nợ.
- Web Admin giữ min_app_version và latest_app_version cho Android. Hai khóa system.ios_min_app_version và system.ios_latest_app_version phải cùng tồn tại và có thứ tự hợp lệ. Release cũ thiếu cả hai sẽ kế thừa mức Android. URL iOS ở system.store_urls.ios, để trống khi chưa phát hành. Chỉ mở liên kết https://apps.apple.com/. Lưu nháp và xuất bản là hai bước riêng.
- Phạm vi này không xác thực chữ ký Apple, không gọi Firebase hoặc SDK quảng cáo iOS và không thay đổi điều kiện Play Integrity trên Production. Kiểm tra StoreKit sandbox, App Attest, OAuth thật, hiệu năng, ký và TestFlight cần máy Mac cùng thiết bị Apple.

## Nghiệm thu 2027-01-01

Điểm tự đánh giá cho phạm vi Windows mock là 9/10. Giao diện đã kiểm tra tự động tại Login. Những màn hình cần nhân vật có tiến độ vẫn cần xem trên từng thiết bị trước khi phát hành.

| Phase | Bằng chứng |
|---|---|
| 1 | Hai phiên Godot 4.6.3 headless, chặn host ngoài loopback, từ chối fixture production, kiểm tra 5.445 tệp trong export ZIP Windows không có tests/mobile. |
| 2 | Bootstrap HTTP qua Nakama, gate RPC, fallback release cũ, ba bài Zod. Kiểm tra form và lưu nháp giả lập trong Chrome sáng/tối ở 375 và 1280 px. |
| 3 | Login trên bảy profile với bàn phím bật/tắt, kiểm tra vùng nút và thay đổi inset. |
| 4 | Auth custom trên server tạm, identity status, alias cục bộ, email ẩn, hủy, khóa, hết hạn, nonce sai phiên/phát lại, chọn server và bootstrap thật. |
| 5 | Giao dịch thật trong DB tạm với biên nhận mô phỏng, gói vĩnh viễn, quỹ tăng trưởng, đặc quyền, Ngọc và nạp đầu. Giữ quy tắc từ chối weekly_card và monthly_card của server. |
| 6 | Pending, unfinished, duplicate, thu hồi, No-Ads hai server và hai nền tảng. SQL C271 kiểm tra tiêu 0, 400, 1000 trên 1000 Ngọc và replay. |
| 7 | Trạng thái quảng cáo, chặn khi background, xác nhận lặp không cộng thêm thể lực, ghi sự kiện đã lọc vào bộ nhớ. |
| 8 | Static client/server, build và đóng gói Nakama, matrix PostgreSQL, lint và typecheck Web Admin. |
