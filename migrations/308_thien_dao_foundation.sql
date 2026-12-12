-- C308 foundation. Apply only after game_servers and C277 migrations.
BEGIN;

ALTER TABLE public.game_servers
  ADD COLUMN IF NOT EXISTS exp_multiplier_bps INTEGER NOT NULL DEFAULT 10000
    CHECK (exp_multiplier_bps BETWEEN 10000 AND 100000),
  ADD COLUMN IF NOT EXISTS level_cap INTEGER NOT NULL DEFAULT 99
    CHECK (level_cap BETWEEN 99 AND 200),
  ADD COLUMN IF NOT EXISTS season_unlocks JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(season_unlocks) = 'object');

CREATE TABLE IF NOT EXISTS public.thien_dao_boss_instances (
  server_id TEXT NOT NULL REFERENCES public.game_servers(server_id),
  generation INTEGER NOT NULL CHECK (generation > 0),
  season_id TEXT NOT NULL CHECK (season_id ~ '^[a-z][a-z0-9_]{0,63}$'),
  boss_id TEXT NOT NULL CHECK (boss_id ~ '^[a-z][a-z0-9_]{0,79}$'),
  status TEXT NOT NULL DEFAULT 'locked'
    CHECK (status IN ('locked','active','paused','passed')),
  hp BIGINT NOT NULL CHECK (hp >= 0),
  max_hp BIGINT NOT NULL CHECK (max_hp > 0 AND max_hp <= 9007199254740991),
  regen_hp_per_second BIGINT NOT NULL DEFAULT 0 CHECK (regen_hp_per_second >= 0),
  last_regen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  hp_version BIGINT NOT NULL DEFAULT 1 CHECK (hp_version > 0),
  config_version BIGINT NOT NULL CHECK (config_version > 0),
  passed_at TIMESTAMPTZ,
  finisher_id UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (server_id,generation,season_id),
  CHECK (hp <= max_hp),
  CHECK ((status = 'passed') = (passed_at IS NOT NULL)),
  CHECK (status <> 'passed' OR hp = 0)
);

CREATE TABLE IF NOT EXISTS public.thien_dao_weekly_attempts (
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  week_start_ms BIGINT NOT NULL CHECK (week_start_ms >= 0),
  character_id UUID NOT NULL REFERENCES users(id),
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 3 AND 100),
  used_attempts INTEGER NOT NULL DEFAULT 0 CHECK (used_attempts >= 0),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (server_id,generation,season_id,week_start_ms,character_id),
  FOREIGN KEY (server_id,generation,season_id)
    REFERENCES public.thien_dao_boss_instances(server_id,generation,season_id),
  CHECK (used_attempts <= max_attempts)
);

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_fight (
  fight_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  character_id UUID NOT NULL REFERENCES users(id),
  week_start_ms BIGINT NOT NULL,
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 8 AND 128),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  config_version BIGINT NOT NULL CHECK (config_version > 0),
  snapshot JSONB NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) <= 262144),
  status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started','settled','expired')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  settled_at TIMESTAMPTZ,
  verdict TEXT CHECK (verdict IN ('accepted','flagged','rejected')),
  result JSONB,
  UNIQUE (character_id,server_id,generation,season_id,request_id),
  FOREIGN KEY (server_id,generation,season_id,week_start_ms,character_id)
    REFERENCES public.thien_dao_weekly_attempts(server_id,generation,season_id,week_start_ms,character_id),
  CHECK (expires_at > started_at),
  CHECK ((status = 'settled') = (settled_at IS NOT NULL AND verdict IS NOT NULL AND result IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS thien_dao_one_active_fight
  ON log_economy.thien_dao_fight(character_id,server_id,generation)
  WHERE status = 'started';
CREATE INDEX IF NOT EXISTS thien_dao_fight_expiry
  ON log_economy.thien_dao_fight(expires_at) WHERE status = 'started';

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_damage_receipt (
  fight_id UUID NOT NULL REFERENCES log_economy.thien_dao_fight(fight_id),
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  report_hash TEXT NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  verdict TEXT NOT NULL CHECK (verdict IN ('accepted','flagged','rejected')),
  claimed_damage BIGINT NOT NULL CHECK (claimed_damage >= 0),
  validated_damage BIGINT NOT NULL CHECK (validated_damage >= 0),
  applied_global_damage BIGINT NOT NULL CHECK (applied_global_damage >= 0),
  hp_version BIGINT,
  reason_codes TEXT[] NOT NULL DEFAULT '{}',
  result JSONB NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (fight_id,sequence),
  CHECK (validated_damage <= claimed_damage),
  CHECK (applied_global_damage <= validated_damage),
  CHECK (verdict = 'accepted' OR applied_global_damage = 0)
);

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_outbox (
  event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  hp_version BIGINT NOT NULL CHECK (hp_version > 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('hp_changed','boss_passed','benefits_changed')),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  dispatched_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  UNIQUE (server_id,generation,season_id,hp_version,event_type),
  FOREIGN KEY (server_id,generation,season_id)
    REFERENCES public.thien_dao_boss_instances(server_id,generation,season_id)
);
CREATE INDEX IF NOT EXISTS thien_dao_outbox_pending
  ON log_economy.thien_dao_outbox(created_at) WHERE dispatched_at IS NULL;

COMMIT;
