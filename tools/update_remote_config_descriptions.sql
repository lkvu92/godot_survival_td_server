-- Idempotent backfill of standardized Vietnamese descriptions for remote_config_settings.
-- Updates only rows with empty or legacy placeholder descriptions so custom admin edits are preserved.
BEGIN;

WITH standardized(module, key, description) AS (
    VALUES
        ('game_play', 'boss_enrage_after_sec', 'Thời gian (giây) từ lúc Boss xuất hiện đến khi kích hoạt trạng thái Cuồng Nộ (chỉ áp dụng cho màn non-v2)'),
        ('game_play', 'boss_enrage_hero_atk_per_sec', 'Hệ số tăng ATK cho Boss mỗi giây sau khi Cuồng Nộ, nhân theo ATK hiện tại của Hero (0.01 = +1%/giây; màn non-v2)'),
        ('game_play', 'element_upgrade_stones', '[Legacy/Migration] Bảng số lượng đá nâng cấp linh căn cũ theo bậc; hiện chỉ dùng cho script migration, gameplay đọc từ game_spirit_root_levels'),
        ('game_play', 'exp_to_level', '[Legacy/Migration] Bảng EXP tích lũy theo cấp cũ (51 mốc); hiện chỉ dùng để quy đổi dữ liệu legacy sang progression.persistent_leveling'),
        ('game_play', 'regular_wave_warning_delay_sec', 'Thời gian ân hạn (giây) đếm ngược sau khi hiện cảnh báo timeout wave thường trước khi tự động ép sang wave tiếp theo'),
        ('game_play', 'regular_wave_warning_sec', 'Thời gian (giây) của một wave quái thường trước khi hiện cảnh báo sắp sang wave kế tiếp (bỏ qua ở wave Boss, wave cuối và màn designer)'),
        ('system', 'account_archive_operations', 'Chính sách vận hành kho lưu trữ tài khoản đã xóa (bật/tắt, batch_size và phê duyệt hết hạn/xóa dữ liệu định danh identity_expiry)'),
        ('system', 'account_deletion', 'Chính sách xóa tài khoản (bật/tắt, số ngày xóa mềm chờ khôi phục, TTL xác thực lại, cấu hình worker và chu kỳ xử lý từng nhóm dữ liệu)'),
        ('system', 'account_history', 'Cấu hình tra cứu lịch sử giao dịch & hoạt động tài khoản (số dòng/trang, trang tối đa, bộ lọc trạng thái hợp lệ và múi giờ hiển thị)'),
        ('system', 'ads_enabled', 'Cờ bật/tắt quảng cáo ở môi trường production (kiểm tra cả client AdGate và server confirmRewardedAd; môi trường dev tự cho phép test)'),
        ('system', 'ads_interval_sec', 'Thời gian chờ tối thiểu (giây) giữa 2 lần hiện quảng cáo xen kẽ (interstitial) ở client AdGate (hiện tại AdGate chỉ bật rewarded)'),
        ('system', 'campaign_wave_pressure', 'Quy tắc tăng áp lực quái thường theo wave cho ải chiến dịch legacy (arc order >= 1, non-v2): chu kỳ tăng HP, DEF và hồi chiêu quái'),
        ('system', 'compliance_policy', 'Chính sách tuân thủ pháp luật VN: xác thực KYC & OTP SĐT (SpeedSMS/mock), giới hạn SĐT giám hộ dưới 16 tuổi và hạn mức giờ chơi theo độ tuổi'),
        ('system', 'default_language', 'Mã ngôn ngữ mặc định trả về trong bootstrap config cho client (hiện là ''vi'' - Tiếng Việt)'),
        ('system', 'feature_unlocks', 'Cấu hình điều kiện mở khóa 15 tính năng (cấp độ yêu cầu, trạng thái phát hành, tour hướng dẫn và nội dung thư thông báo mở khóa)'),
        ('system', 'gameplay_vip', 'Yêu cầu cấp VIP tối thiểu để mở khóa tiện ích chiến đấu trong trận: tăng tốc x3 (speed_3x) và tự động chọn thẻ (auto_card_pick)'),
        ('system', 'latest_app_version', 'Phiên bản ứng dụng mới nhất (SemVer). Nếu client thấp hơn mức này nhưng >= min_app_version, bootstrap trả về soft_update để nhắc cập nhật'),
        ('system', 'leaderboard_rewards', 'Cấu hình phần thưởng Bảng xếp hạng tuần (cảnh giới, ải chiến dịch, lực chiến): bật/tắt từng bảng, hạn nhận (claim_days) và quà theo mốc hạng'),
        ('system', 'mailbox', 'Cấu hình Hộp thư: số giờ cảnh báo thư sắp hết hạn (warning_hours) và số ngày lưu trữ thêm sau khi hết hạn trước khi xóa (retention_days)'),
        ('system', 'min_app_version', 'Phiên bản ứng dụng tối thiểu (SemVer). Thiết bị có app_version thấp hơn sẽ bị chặn toàn bộ RPC và ép cập nhật (force_update, code 426)'),
        ('system', 'payment_enabled', 'Cờ bật/tắt tính năng nạp tiền & thanh toán IAP (kiểm tra khi tạo đơn hàng trên server và GooglePlayBillingProvider ở client)'),
        ('system', 'payment_financials', 'Chính sách đồng bộ dữ liệu tài chính/hoàn tiền từ Google Orders API cho đơn Android đã giao (bật/tắt, batch_size, chu kỳ retry/resync, lookback_days)'),
        ('system', 'payment_reconciliation', 'Tham số báo cáo đối soát thanh toán trên Admin Portal (số ngày tra cứu ngược lookback_days, thời gian ân hạn đơn pending và giao hàng)'),
        ('system', 'privacy_consent', 'Thông báo quyền riêng tư và danh sách mục đích xử lý dữ liệu tùy chọn (purposes) để người chơi xác nhận khi KYC hoặc rút lại trong hồ sơ'),
        ('system', 'realm_milestones', 'Nội dung thư chúc mừng và chỉ dẫn thiên đạo tự động gửi qua Hộp thư khi người chơi đạt các mốc đột phá cảnh giới (Lv.10–70)'),
        ('system', 'retention_assessment', 'Cấu hình cho công cụ đánh giá lưu trữ dữ liệu tuân thủ (retention_assessment.cjs): số tháng tối thiểu và trạng thái rà soát pháp lý (chỉ xuất báo cáo)'),
        ('system', 'rewarded_ads', 'Cấu hình các vị trí xem quảng cáo nhận thưởng (thể lực, mảnh bùa, đổi thẻ, hồi sinh, x2 quà ải, phù): phần thưởng, giới hạn ngày/trận và nhiệm vụ ngày'),
        ('system', 'stage_sweep', 'Quy tắc càn quét ải chiến dịch: bật/tắt, thời gian/lượt (ms), số lượt tối đa, tiêu hao vé/thể lực, hệ số thưởng hạng S–D và tỷ lệ rơi vé'),
        ('system', 'stamina_ad_reward', 'Số thể lực cộng thêm khi xem quảng cáo hồi thể lực trong hộp thoại mua thể lực (server cộng trực tiếp, giới hạn bởi stamina_storage_max)'),
        ('system', 'stamina_max', 'Ngưỡng thể lực tối đa có thể hồi phục tự nhiên theo thời gian (vẫn có thể nhận vượt ngưỡng từ mua/quảng cáo/đan dược đến stamina_storage_max)'),
        ('system', 'stamina_purchase_amount', 'Số thể lực nhận được cho mỗi lần mua bằng Ngọc Tiên (Gems) qua RPC purchase_stamina'),
        ('system', 'stamina_purchase_prices', 'Bảng giá Ngọc Tiên theo từng lượt mua thể lực trong ngày; độ dài mảng đồng thời là số lượt mua tối đa mỗi ngày (hiện 5 lượt: 30→70 Ngọc)'),
        ('system', 'stamina_regen_amount', 'Lượng thể lực hồi phục tự nhiên sau mỗi chu kỳ stamina_regen_interval_sec (khi thể lực hiện tại thấp hơn stamina_max)'),
        ('system', 'stamina_regen_interval_sec', 'Chu kỳ thời gian (giây) để tự động hồi 1 lần thể lực (stamina_regen_amount) theo đồng hồ server UTC (300 giây = 5 phút)'),
        ('system', 'stamina_storage_max', 'Trần tích trữ thể lực tối đa tuyệt đối khi nhận thêm từ mua bằng Ngọc, xem quảng cáo hoặc dùng đan dược'),
        ('system', 'supported_languages', 'Danh sách mã ngôn ngữ được công bố hỗ trợ trong bootstrap config cho client (hiện gồm ''vi'' và ''en'')'),
        ('system', 'tower_sweep', 'Quy tắc càn quét Tháp Thí Luyện: bật/tắt, thời gian/lượt, số lượt tối đa, tiêu hao (2 thể lực + 1 lượt tháp + 1 vé) và tỷ lệ rơi vé ở Boss cuối')
)
UPDATE remote_config_settings AS t
SET description = s.description
FROM standardized AS s
WHERE t.module = s.module
  AND t.key = s.key
  AND (
      COALESCE(TRIM(t.description), '') = ''
      OR t.description IN (
          'Bootstrap setting',
          'Initial server seed input',
          'Explicit missing initial setting repair',
          'Hộp thư: cảnh báo và lưu trữ',
          'Gameplay VIP requirements',
          'C167 tower sweep',
          'C251 scoped profile preference; all processing disabled',
          'C249 local report only; no deletion or legal approval'
      )
  );

COMMIT;

