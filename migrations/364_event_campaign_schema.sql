-- C280: Provision the bounty-board schema and migrate the legacy JSON config.
-- Apply with the migration identity before deploying the runtime bundle.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS public.game_event_campaigns (
    event_id TEXT PRIMARY KEY CHECK (event_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
    server_id TEXT NOT NULL DEFAULT '__global__',
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INT NOT NULL DEFAULT 0,
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
    subtitle TEXT NOT NULL DEFAULT '',
    banner_title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    route_id TEXT NOT NULL DEFAULT '',
    required_level INT NOT NULL DEFAULT 1 CHECK (required_level >= 1),
    required_vip INT NOT NULL DEFAULT 0 CHECK (required_vip >= 0),
    timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
    recurrence_interval TEXT NOT NULL DEFAULT 'none' CHECK (recurrence_interval IN ('none','week','month','year')),
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    created_by TEXT NOT NULL DEFAULT 'system',
    updated_by TEXT NOT NULL DEFAULT 'system',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS game_event_campaigns_active_sort_idx
    ON public.game_event_campaigns (active, sort_order ASC, starts_at DESC, event_id ASC);

CREATE TABLE IF NOT EXISTS public.game_event_quests (
    id BIGSERIAL PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES public.game_event_campaigns(event_id) ON DELETE CASCADE,
    quest_id TEXT NOT NULL CHECK (quest_id ~ '^[A-Za-z0-9_.-]{1,96}$'),
    sort_order INT NOT NULL DEFAULT 0,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    quest_type TEXT NOT NULL CHECK (quest_type IN (
        'stage_clear','enemy_kill','specific_stage_clear','element_upgrade',
        'talisman_enhance','profile_complete','user_level_reached','stamina_spent','item_earned')),
    target INT NOT NULL CHECK (target >= 1),
    icon_type TEXT NOT NULL DEFAULT 'pack' CHECK (icon_type IN ('ui','pack','extra')),
    icon_key TEXT NOT NULL DEFAULT 'gem_pouch',
    filters JSONB NOT NULL DEFAULT '{}'::jsonb,
    normal_rewards JSONB NOT NULL DEFAULT '[]'::jsonb,
    vip_required_level INT NOT NULL DEFAULT 1 CHECK (vip_required_level >= 0),
    vip_rewards JSONB NOT NULL DEFAULT '[]'::jsonb,
    UNIQUE (event_id,quest_id)
);
CREATE INDEX IF NOT EXISTS game_event_quests_event_sort_idx
    ON public.game_event_quests (event_id, sort_order ASC, id ASC);

CREATE TABLE IF NOT EXISTS public.admin_event_campaign_audit (
    id BIGSERIAL PRIMARY KEY,
    event_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_event_campaign_audit_lookup_idx
    ON public.admin_event_campaign_audit (event_id, created_at DESC);

DO $migrate$
DECLARE
    legacy JSONB;
    campaign JSONB;
    quest JSONB;
    reward_tracks JSONB;
    event_key TEXT;
    quest_key TEXT;
    quest_kind TEXT;
    start_time TIMESTAMPTZ;
    end_time TIMESTAMPTZ;
    migrated_ids TEXT[] := ARRAY[]::TEXT[];
    campaign_index INT := 0;
    quest_index INT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.admin_event_campaign_audit WHERE action='legacy_migration') THEN
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.game_event_campaigns) THEN
        INSERT INTO public.admin_event_campaign_audit(event_id,actor,action,reason,details)
        VALUES ('__all__','system','legacy_migration','Table already populated',
                '{"skipped":true,"reason":"table_already_populated"}'::jsonb);
        RETURN;
    END IF;
    SELECT payload INTO legacy FROM public.game_content_configs WHERE id='events';
    IF jsonb_typeof(legacy->'events') IS DISTINCT FROM 'array'
       OR jsonb_array_length(legacy->'events')=0 THEN
        RETURN;
    END IF;

    FOR campaign IN SELECT value FROM jsonb_array_elements(legacy->'events') LOOP
        campaign_index := campaign_index + 1;
        event_key := trim(campaign->>'event_id');
        IF event_key IS NULL OR event_key !~ '^[A-Za-z0-9_.-]{1,64}$' THEN CONTINUE; END IF;
        BEGIN
            start_time := (campaign->>'starts_at')::timestamptz;
            end_time := (campaign->>'ends_at')::timestamptz;
        EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
            CONTINUE;
        END;
        IF start_time IS NULL OR end_time IS NULL OR end_time<=start_time THEN CONTINUE; END IF;

        INSERT INTO public.game_event_campaigns
            (event_id,server_id,version,active,sort_order,title,subtitle,banner_title,
             description,route_id,required_level,required_vip,timezone,starts_at,ends_at,
             recurrence_interval,revision,created_by,updated_by)
        VALUES
            (event_key,'__global__',greatest(1,coalesce((campaign->>'version')::int,1)),
             coalesce((campaign->>'active')::boolean,true),campaign_index,
             left(coalesce(nullif(trim(campaign->>'title'),''),event_key),160),
             coalesce(campaign->>'subtitle',''),
             coalesce(campaign->>'banner_title',campaign->>'title',event_key),
             coalesce(campaign->>'description',''),coalesce(campaign->>'route_id',''),
             greatest(1,coalesce((campaign#>>'{requirements,level}')::int,1)),
             greatest(0,coalesce((campaign#>>'{requirements,vip}')::int,0)),
             'Asia/Ho_Chi_Minh',start_time,end_time,
             CASE WHEN campaign#>>'{recurrence,interval}' IN ('none','week','month','year')
                  THEN campaign#>>'{recurrence,interval}' ELSE 'none' END,
             1,'migration','migration')
        ON CONFLICT(event_id) DO NOTHING;

        quest_index := 0;
        FOR quest IN SELECT value FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(campaign->'quests')='array' THEN campaign->'quests' ELSE '[]'::jsonb END)
        LOOP
            quest_index := quest_index + 1;
            quest_key := trim(quest->>'quest_id');
            quest_kind := quest->>'type';
            IF quest_key IS NULL OR quest_key !~ '^[A-Za-z0-9_.-]{1,96}$'
               OR quest_kind NOT IN ('stage_clear','enemy_kill','specific_stage_clear','element_upgrade',
                   'talisman_enhance','profile_complete','user_level_reached','stamina_spent','item_earned')
            THEN CONTINUE; END IF;
            reward_tracks := coalesce(quest->'rewards','{}'::jsonb);
            INSERT INTO public.game_event_quests
                (event_id,quest_id,sort_order,name,quest_type,target,icon_type,icon_key,
                 filters,normal_rewards,vip_required_level,vip_rewards)
            VALUES
                (event_key,quest_key,quest_index,
                 left(coalesce(nullif(trim(quest->>'name'),''),quest_key),200),quest_kind,
                 greatest(1,coalesce((quest->>'target')::int,1)),
                 CASE WHEN quest->>'icon_type' IN ('ui','pack','extra') THEN quest->>'icon_type' ELSE 'pack' END,
                 coalesce(nullif(trim(quest->>'icon_key'),''),'gem_pouch'),
                 CASE WHEN jsonb_typeof(quest->'filters')='object' THEN quest->'filters' ELSE '{}'::jsonb END,
                 CASE WHEN jsonb_typeof(reward_tracks->'normal')='array' THEN reward_tracks->'normal' ELSE '[]'::jsonb END,
                 CASE WHEN jsonb_typeof(reward_tracks->'vip')='array' THEN 1
                      ELSE greatest(0,coalesce(nullif((reward_tracks#>>'{vip,required_vip}')::int,0),1)) END,
                 CASE WHEN jsonb_typeof(reward_tracks->'vip')='array' THEN reward_tracks->'vip'
                      WHEN jsonb_typeof(reward_tracks#>'{vip,grants}')='array'
                      THEN reward_tracks#>'{vip,grants}' ELSE '[]'::jsonb END)
            ON CONFLICT(event_id,quest_id) DO NOTHING;
        END LOOP;
        migrated_ids := array_append(migrated_ids,event_key);
    END LOOP;
    INSERT INTO public.admin_event_campaign_audit(event_id,actor,action,reason,details)
    VALUES ('__all__','system','legacy_migration',
            'Auto-migrated from game_content_configs.events',
            jsonb_build_object('migrated_events',to_jsonb(migrated_ids)));
END $migrate$;

DO $grant$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ttl_game_runtime') THEN
        GRANT SELECT,INSERT,UPDATE,DELETE ON public.game_event_campaigns,public.game_event_quests,
            public.admin_event_campaign_audit TO ttl_game_runtime;
        GRANT USAGE,SELECT ON SEQUENCE public.game_event_quests_id_seq,
            public.admin_event_campaign_audit_id_seq TO ttl_game_runtime;
    END IF;
END $grant$;
COMMIT;
