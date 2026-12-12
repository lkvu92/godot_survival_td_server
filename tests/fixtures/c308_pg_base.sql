-- Isolated PostgreSQL migration fixture. This is not a Nakama production schema.
CREATE SCHEMA log_economy;
CREATE TABLE log_economy.admin_audit_fixture (actor_id TEXT,request_id TEXT,action TEXT);
CREATE FUNCTION log_economy.record_admin_audit(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,JSONB,JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO log_economy.admin_audit_fixture(actor_id,request_id,action) VALUES($1,$7,$5);
 RETURN jsonb_build_object('success',true);
END $$;
CREATE TABLE public.users (id UUID PRIMARY KEY);
CREATE TABLE public.game_servers (
  server_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  generation INTEGER NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1,
  opens_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE public.player_characters (
  account_id UUID NOT NULL REFERENCES public.users(id),
  server_id TEXT NOT NULL REFERENCES public.game_servers(server_id),
  generation INTEGER NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (account_id,server_id)
);
CREATE TABLE public.storage (
  user_id UUID NOT NULL REFERENCES public.users(id),
  collection TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  version TEXT NOT NULL DEFAULT 'fixture',
  update_time TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id,collection,key)
);
CREATE TABLE public.game_content_configs (id TEXT PRIMARY KEY,payload JSONB NOT NULL,active BOOLEAN NOT NULL);
CREATE TABLE public.game_config (key TEXT PRIMARY KEY,value JSONB NOT NULL);
CREATE TABLE public.game_heroes (
  id TEXT PRIMARY KEY, element TEXT NOT NULL, auto_basic_attack BOOLEAN NOT NULL,
  attributes JSONB NOT NULL, level_up_stats JSONB NOT NULL,
  starting_skills JSONB NOT NULL, skill_pool JSONB NOT NULL);
CREATE TABLE public.game_skills (
  id TEXT PRIMARY KEY, element TEXT NOT NULL, skill_class TEXT NOT NULL,
  activation TEXT NOT NULL, skill_type TEXT NOT NULL, positioning JSONB NOT NULL,
  deployment JSONB NOT NULL, cast_config JSONB NOT NULL, levels JSONB NOT NULL);
CREATE TABLE public.game_items (id TEXT PRIMARY KEY,category TEXT NOT NULL,attributes JSONB NOT NULL);
