-- 0000_roles_and_extensions.sql
-- Baseline v1: Required PostgreSQL extensions and service roles (idempotent).
-- Note: Role passwords are NOT stored here; set them via ALTER ROLE / secret manager or deploy script.

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS "plpgsql" WITH SCHEMA public;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    EXECUTE 'CREATE ROLE ttl_game_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_compactor') THEN
    EXECUTE 'CREATE ROLE ttl_log_compactor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_exporter') THEN
    EXECUTE 'CREATE ROLE ttl_log_exporter LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_log_query') THEN
    EXECUTE 'CREATE ROLE ttl_log_query LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'c277_financial_export_reader') THEN
    EXECUTE 'CREATE ROLE c277_financial_export_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'c277_financial_hold_operator') THEN
    EXECUTE 'CREATE ROLE c277_financial_hold_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;
