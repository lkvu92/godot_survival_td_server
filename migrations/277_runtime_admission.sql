BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.runtime_admission_policy (
 singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
 onboarding_since TIMESTAMPTZ NOT NULL, enabled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS log_economy.runtime_legacy_scope (
 user_id UUID NOT NULL,scope TEXT NOT NULL,reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 256),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(user_id,scope)
);
REVOKE ALL ON log_economy.runtime_admission_policy,log_economy.runtime_legacy_scope FROM PUBLIC;
CREATE OR REPLACE FUNCTION log_economy.scope_admission_state(owner UUID,character_scope TEXT,profile_key TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path=pg_catalog,log_economy AS $$
DECLARE boundary TIMESTAMPTZ; image public.storage%ROWTYPE;
BEGIN
 IF owner IS NULL OR character_scope IS NULL OR profile_key IS DISTINCT FROM
  (CASE WHEN character_scope='legacy' THEN 'main' ELSE character_scope||':main' END)
 THEN RAISE EXCEPTION 'ECONOMY_SCOPE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_profile_scope
  WHERE user_id=owner AND scope=character_scope AND storage_key=profile_key AND projection_guard_enabled)
 THEN RETURN 'ledger'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.runtime_legacy_scope WHERE user_id=owner AND scope=character_scope)
 THEN RETURN 'legacy'; END IF;
 SELECT onboarding_since INTO boundary FROM log_economy.runtime_admission_policy WHERE singleton AND enabled;
 IF NOT FOUND THEN RETURN 'blocked'; END IF;
 IF EXISTS(SELECT 1 FROM log_economy.resource_profile_scope WHERE user_id=owner AND scope=character_scope)
 THEN RETURN 'blocked'; END IF;
 SELECT * INTO image FROM public.storage WHERE user_id=owner AND collection='player_profiles' AND key=profile_key;
 IF FOUND THEN RETURN CASE WHEN image.create_time>=boundary THEN 'onboard' ELSE 'blocked' END; END IF;
 IF character_scope='legacy' AND EXISTS(SELECT 1 FROM public.users WHERE id=owner AND create_time>=boundary)
 THEN RETURN 'onboard'; END IF;
 IF character_scope<>'legacy' AND EXISTS(SELECT 1 FROM public.player_characters
  WHERE account_id=owner AND server_id||':g'||generation=character_scope AND created_at>=boundary)
 THEN RETURN 'onboard'; END IF;
 RETURN 'blocked';
END $$;
CREATE OR REPLACE FUNCTION log_economy.onboard_profile_resources(owner UUID,character_scope TEXT,profile_key TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE state TEXT; version TEXT; result JSONB;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(owner::text||':'||character_scope,277));
 state:=log_economy.scope_admission_state(owner,character_scope,profile_key);
 IF state='ledger' THEN RETURN jsonb_build_object('imported',true,'duplicate',true); END IF;
 IF state<>'onboard' THEN RAISE EXCEPTION 'ECONOMY_ONBOARDING_NOT_ADMITTED'; END IF;
 SELECT s.version INTO version FROM public.storage s
  WHERE user_id=owner AND collection='player_profiles' AND key=profile_key FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ECONOMY_ONBOARDING_PROFILE_MISSING'; END IF;
 IF EXISTS(SELECT 1 FROM public.storage WHERE user_id=owner AND collection='player_combat_items'
  AND key=CASE WHEN profile_key='main' THEN 'active' ELSE character_scope||':active' END
  AND value->'closed' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'POUCH_RECOVERY_REQUIRED'; END IF;
 result:=log_economy.import_profile_resources(owner,character_scope,profile_key,version);
 PERFORM log_economy.enable_projection_guard(owner,character_scope);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION log_economy.scope_admission_state(UUID,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.onboard_profile_resources(UUID,TEXT,TEXT) FROM PUBLIC;
COMMIT;
