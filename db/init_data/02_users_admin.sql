-- 02_users_admin.sql
-- Extracted from ttl-data-dev-postgres-1/nakama on 2026-12-29T14:57:05.023716+00:00
BEGIN;
SET LOCAL client_min_messages = warning;

-- Nakama console admin users
INSERT INTO public.console_user (id, username, email, password, role, metadata, mfa_required) VALUES ('00000000-0000-0000-0000-000000000000'::uuid, 'admin', 'admin@nakama', decode('24326124313024667a786c6476384766796c33386841454d565a66416556436e56547973785336736b775a614a72634742317259494d317348376d61', 'hex'), 1, '{}'::jsonb, FALSE) ON CONFLICT (username) DO NOTHING;

-- Game user accounts (clean; no historical server/player/payment data)
INSERT INTO public.users (id, username, display_name, avatar_url, lang_tag, location, timezone, metadata, wallet, email, password, verify_time) VALUES ('20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c'::uuid, 'lkvu92', 'Tài Vũ', 'https://lh3.googleusercontent.com/a/ACg8ocIoNLnEDFt5IHPkHos4au-vHDo93o_FbHXizN_2kbpotn_0W6GF=s96-c', 'en', '', 'Asia/Ho_Chi_Minh', '{}'::jsonb, '{}'::jsonb, 'lkvu92@gmail.com', decode('24326124313024306a554f5730656f6c5132374e4e676e6f4a75616b657774525939444944566e686e7971627975435966794a4a4c335a4f57726743', 'hex'), '1970-01-01T00:00:00+00:00'::timestamptz) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.account_link_state (user_id, status, active_requests, merged_into) VALUES ('20f3bb1e-ac78-44f4-a9ac-a0c7ce2a591c'::uuid, 'active', 0, NULL) ON CONFLICT (user_id) DO NOTHING;

COMMIT;
