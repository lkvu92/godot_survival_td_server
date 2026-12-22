-- Update unified boss/PK battle timer limit to 6 minutes (360s) and enrage to 240s.
-- Clock widget appears at minute 4 (240s elapsed / 120s remaining).
-- Idempotent migration.

BEGIN;

INSERT INTO remote_config_settings (module, key, value_type, value, description, is_active, updated_at, updated_by)
VALUES
  (
    'game_play',
    'boss_time_limit_sec',
    'int',
    '360',
    'Giới hạn thời gian (giây) của wave Boss / trận PK (mặc định 360s = 6 phút)',
    TRUE,
    NOW(),
    'migration_387'
  ),
  (
    'game_play',
    'boss_enrage_after_sec',
    'int',
    '240',
    'Thời gian (giây) từ lúc Boss xuất hiện đến khi kích hoạt trạng thái Cuồng Nộ (mặc định 240s cho mọi Boss)',
    TRUE,
    NOW(),
    'migration_387'
  )
ON CONFLICT (module, key) DO UPDATE SET
  value_type = EXCLUDED.value_type,
  value = EXCLUDED.value,
  description = EXCLUDED.description,
  is_active = TRUE,
  updated_at = NOW(),
  updated_by = EXCLUDED.updated_by;

WITH latest AS (
  SELECT config_version
  FROM remote_config_releases
  ORDER BY config_version DESC
  LIMIT 1
)
UPDATE remote_config_releases r
SET snapshot = jsonb_set(
  r.snapshot,
  '{game_play}',
  COALESCE(r.snapshot->'game_play', '{}'::jsonb) || jsonb_build_object(
    'boss_time_limit_sec', 360,
    'boss_enrage_after_sec', 240
  ),
  TRUE
)
FROM latest l
WHERE r.config_version = l.config_version;

COMMIT;
