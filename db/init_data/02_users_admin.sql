-- 02_users_admin.sql
-- Extracted from ttl-data-dev-postgres-1/nakama on 2026-12-25T10:14:22.645875+00:00
BEGIN;
SET LOCAL client_min_messages = warning;

-- Nakama console admin users
INSERT INTO public.console_user (id, username, email, password, role, metadata, mfa_required) VALUES ('00000000-0000-0000-0000-000000000000'::uuid, 'admin', 'admin@nakama', decode('243261243130246633502e466973595a347452315a2f456648507a492e43445656576e4659526b78736862716737746b7845725950644830362f736d', 'hex'), 1, '{}'::jsonb, FALSE) ON CONFLICT (username) DO NOTHING;

-- Game user accounts (clean; no historical server/player/payment data)
INSERT INTO public.users (id, username, display_name, avatar_url, lang_tag, location, timezone, metadata, wallet, email, password, verify_time) VALUES ('20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c'::uuid, 'lkvu92', '', '', 'en', '', 'Asia/Ho_Chi_Minh', '{}'::jsonb, '{}'::jsonb, 'lkvu92@gmail.com', decode('24326124313024306a554f5730656f6c5132374e4e676e6f4a75616b657774525939444944566e686e7971627975435966794a4a4c335a4f57726743', 'hex'), '1970-01-01T00:00:00+00:00'::timestamptz) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.account_link_state (user_id, status, active_requests, merged_into) VALUES ('20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c'::uuid, 'active', 0, NULL) ON CONFLICT (user_id) DO NOTHING;

COMMIT;
