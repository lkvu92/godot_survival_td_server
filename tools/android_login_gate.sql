ALTER TABLE player_login_sessions
  ADD COLUMN IF NOT EXISTS build_challenge text,
  ADD COLUMN IF NOT EXISTS challenge_until timestamptz,
  ADD COLUMN IF NOT EXISTS verified_build text,
  ADD COLUMN IF NOT EXISTS verified_until timestamptz;
