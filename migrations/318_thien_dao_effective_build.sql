-- C308 server-computed effective combat build. Defines a new admission function alongside 317.
BEGIN;

CREATE OR REPLACE FUNCTION public.thien_dao_admit_fight_built(
  p_character_id UUID,
  p_server_id TEXT,
  p_generation INTEGER,
  p_season_id TEXT,
  p_hero_id TEXT,
  p_request_id TEXT,
  p_granted_max INTEGER,
  p_required_exp BIGINT,
  p_build JSONB
) RETURNS JSONB LANGUAGE plpgsql AS $admit$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_week_start_ms BIGINT;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_profile JSONB;
  v_hero JSONB;
  v_inventory JSONB;
  v_equipped JSONB;
  v_item_definitions JSONB;
  v_hero_definition JSONB;
  v_skill_definitions JSONB;
  v_progression JSONB;
  v_skill_count INTEGER;
  v_build_field TEXT;
  v_bad_boss_skills INTEGER;
  v_boss_slots TEXT[];
  v_existing log_economy.thien_dao_fight%ROWTYPE;
  v_quota public.thien_dao_weekly_attempts%ROWTYPE;
  v_fight_id UUID := gen_random_uuid();
  v_snapshot JSONB;
  v_config JSONB;
  v_hash TEXT;
BEGIN
  IF p_request_id !~ '^[A-Za-z0-9_-]{8,100}$' OR p_hero_id !~ '^[a-z][a-z0-9_]{0,79}$'
     OR p_granted_max < 3 OR p_granted_max > 100 OR p_required_exp < 1 THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_REQUEST');
  END IF;

  -- Shared lock fences a lifecycle change; character lock serializes retries,
  -- different request IDs and weekly debit for this account/server.
  PERFORM 1 FROM public.game_servers
    WHERE server_id=p_server_id AND generation=p_generation AND status='open' AND opens_at<=v_now
    FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','SERVER_UNAVAILABLE'); END IF;
  PERFORM 1 FROM public.player_characters
    WHERE account_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='ready'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','CHARACTER_NOT_READY'); END IF;

  SELECT * INTO v_existing FROM log_economy.thien_dao_fight
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND season_id=p_season_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_existing.snapshot->>'hero_id' <> p_hero_id THEN
      RETURN jsonb_build_object('success',false,'reason','REQUEST_ID_CONFLICT');
    END IF;
    RETURN jsonb_build_object('success',true,'replayed',true,'fight_id',v_existing.fight_id,
      'status',v_existing.status,'expires_at_ms',floor(extract(epoch FROM v_existing.expires_at)*1000)::bigint,
      'snapshot',v_existing.snapshot,'result',v_existing.result);
  END IF;

  SELECT value INTO v_profile FROM public.storage
    WHERE user_id=p_character_id AND collection='player_profiles'
      AND key=p_server_id||':g'||p_generation||':main' FOR SHARE;
  IF v_profile IS NULL OR COALESCE((v_profile->>'level')::integer,0)<>99
     OR COALESCE((v_profile->>'exp')::bigint,0)*10000 < p_required_exp*9999 THEN
    RETURN jsonb_build_object('success',false,'reason','ASCENSION_NOT_READY');
  END IF;

  SELECT hero INTO v_hero FROM public.storage s,
    LATERAL jsonb_array_elements(COALESCE(s.value->'heroes','[]'::jsonb)) AS heroes(hero)
    WHERE s.user_id=p_character_id AND s.collection='player_heroes'
      AND s.key=p_server_id||':g'||p_generation||':states'
      AND hero->>'hero_id'=p_hero_id AND hero->>'owned'='true' LIMIT 1;
  IF v_hero IS NULL THEN RETURN jsonb_build_object('success',false,'reason','HERO_NOT_OWNED'); END IF;
  SELECT value INTO v_inventory FROM public.storage
    WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items' FOR SHARE;
  IF jsonb_typeof(v_inventory->'items') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(item),'[]'::jsonb) INTO v_equipped
    FROM jsonb_array_elements(v_inventory->'items') item
    WHERE item->>'is_equipped'='true' AND COALESCE((item->>'quantity')::integer,1)>0;
  IF jsonb_array_length(v_equipped)>1 THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'category',i.category,
    'attributes',i.attributes)),'[]'::jsonb) INTO v_item_definitions
    FROM public.game_items i
    WHERE i.category='talisman' AND i.id IN
      (SELECT item->>'item_id' FROM jsonb_array_elements(v_equipped) item);
  IF jsonb_array_length(v_item_definitions)<>jsonb_array_length(v_equipped) THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_LOADOUT_UNAVAILABLE');
  END IF;

  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id FOR SHARE;
  IF NOT FOUND OR v_boss.status<>'active' THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_NOT_ACTIVE');
  END IF;
  SELECT payload INTO v_config FROM public.game_content_configs WHERE id='thien_dao' AND active=TRUE;
  IF v_config IS NULL OR v_config->>'season_id'<>p_season_id
     OR v_config->>'boss_id'<>v_boss.boss_id THEN
    RETURN jsonb_build_object('success',false,'reason','BOSS_CONFIG_UNAVAILABLE');
  END IF;
  IF (v_config->>'boss_level')::integer IS DISTINCT FROM 100
     OR jsonb_typeof(v_config->'boss_stats_reference'->'level_100_attributes') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_config->'boss_combat'->'skills') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_hero->'current_attribute') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_SNAPSHOT_UNAVAILABLE');
  END IF;
  SELECT array_agg(skill->>'slot' ORDER BY skill->>'slot'),
    count(*) FILTER (WHERE skill->>'kind' IS NULL OR skill->>'id' IS NULL
      OR skill->>'element' IS NULL OR (
        skill->>'kind'<>'passive_domain' AND
        (COALESCE((skill->>'cooldown_ms')::integer,0) NOT BETWEEN 500 AND 60000 OR
         COALESCE((skill->>'damage_multiplier_bps')::integer,0) NOT BETWEEN 1000 AND 100000)))
    INTO v_boss_slots,v_bad_boss_skills
    FROM jsonb_array_elements(v_config->'boss_combat'->'skills') skill;
  IF v_boss_slots IS DISTINCT FROM ARRAY['s0','s1','s2','s3','s4','s5']::text[]
     OR v_bad_boss_skills<>0
     OR jsonb_array_length(COALESCE(v_config->'boss_combat'->'defensive_elements','[]'::jsonb))<>5
     OR COALESCE((v_config->'boss_combat'->'skills'->5->>'base_damage_resistance_bps')::integer,0) NOT BETWEEN 0 AND 5000
     OR v_config->'boss_combat'->'arena'->'world_size' IS NULL
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>0)::integer,0) NOT BETWEEN 720 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->'world_size'->>1)::integer,0) NOT BETWEEN 1280 AND 10000
     OR COALESCE((v_config->'boss_combat'->'arena'->>'edge_margin')::integer,0) NOT BETWEEN 1 AND 400
     OR COALESCE((v_config->'boss_combat'->'arena'->>'spawn_gap')::integer,0) NOT BETWEEN 1 AND 2000
     OR (v_config->'boss_combat'->'enrage'->>'starts_after_seconds')::integer IS DISTINCT FROM 90 THEN
    RETURN jsonb_build_object('success',false,'reason','ARENA_RULES_UNAVAILABLE');
  END IF;
  SELECT jsonb_build_object('id',id,'element',element,
    'auto_basic_attack',auto_basic_attack,'attributes',attributes,
    'level_up_stats',level_up_stats,'starting_skills',starting_skills,
    'skill_pool',skill_pool) INTO v_hero_definition
    FROM public.game_heroes WHERE id=p_hero_id;
  SELECT value INTO v_progression FROM public.game_config WHERE key='progression';
  IF v_hero_definition IS NULL OR jsonb_typeof(v_hero_definition->'skill_pool') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_hero_definition->'skill_pool')=0
     OR jsonb_typeof(v_progression->'element_combat') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_speed') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_progression->'combat_power') IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;
  SELECT count(*) INTO v_skill_count FROM jsonb_array_elements_text(v_hero_definition->'skill_pool');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'element',s.element,
    'skill_class',s.skill_class,'activation',s.activation,'skill_type',s.skill_type,
    'positioning',s.positioning,'deployment',s.deployment,'cast_config',s.cast_config,
    'levels',s.levels) ORDER BY s.id),'[]'::jsonb) INTO v_skill_definitions
    FROM public.game_skills s
    WHERE s.id IN (SELECT value FROM jsonb_array_elements_text(v_hero_definition->'skill_pool'));
  IF jsonb_array_length(v_skill_definitions)<>v_skill_count THEN
    RETURN jsonb_build_object('success',false,'reason','COMBAT_CATALOG_UNAVAILABLE');
  END IF;
  IF p_build IS NULL OR jsonb_typeof(p_build) IS DISTINCT FROM 'object'
     OR octet_length(p_build::text)>131072
     OR p_build->'hero_state' IS DISTINCT FROM v_hero
     OR p_build->'hero_definition' IS DISTINCT FROM v_hero_definition
     OR p_build->'equipped_items' IS DISTINCT FROM v_equipped
     OR p_build->'element_profile' IS DISTINCT FROM jsonb_build_object(
       'affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
       'levels',COALESCE(v_profile->'elements','{}'::jsonb))
     OR p_build->'law_state' IS DISTINCT FROM COALESCE(v_profile->'than_luan','{}'::jsonb)
     OR p_build->'meridian_progress' IS DISTINCT FROM COALESCE(v_profile->'meridian_progress','{}'::jsonb)
     OR p_build->'combat_power_rules' IS DISTINCT FROM v_progression->'combat_power'
     OR jsonb_typeof(p_build->'element_combat_rules') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'combat_speed_rules') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'attributes') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'attributes'->'hp') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_build->'attributes'->'atk') IS DISTINCT FROM 'number'
     OR COALESCE((p_build->'attributes'->>'hp')::numeric,0) NOT BETWEEN 1 AND 1000000000000
     OR COALESCE((p_build->'attributes'->>'atk')::numeric,0) NOT BETWEEN 1 AND 1000000000000
     OR jsonb_typeof(p_build->'skill_levels') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'meridian_snapshot') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_build->'than_luan_snapshot') IS DISTINCT FROM 'object' THEN
    v_build_field := CASE
      WHEN p_build->'hero_state' IS DISTINCT FROM v_hero THEN 'hero_state'
      WHEN p_build->'hero_definition' IS DISTINCT FROM v_hero_definition THEN 'hero_definition'
      WHEN p_build->'equipped_items' IS DISTINCT FROM v_equipped THEN 'equipped_items'
      WHEN p_build->'element_profile' IS DISTINCT FROM jsonb_build_object(
        'affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
        'levels',COALESCE(v_profile->'elements','{}'::jsonb)) THEN 'element_profile'
      WHEN p_build->'law_state' IS DISTINCT FROM COALESCE(v_profile->'than_luan','{}'::jsonb) THEN 'law_state'
      WHEN p_build->'meridian_progress' IS DISTINCT FROM COALESCE(v_profile->'meridian_progress','{}'::jsonb) THEN 'meridian_progress'
      WHEN p_build->'combat_power_rules' IS DISTINCT FROM v_progression->'combat_power' THEN 'combat_power_rules'
      ELSE 'shape' END;
    RETURN jsonb_build_object('success',false,'reason','COMBAT_BUILD_UNAVAILABLE','field',v_build_field);
  END IF;
  IF (SELECT count(*) FROM jsonb_each(p_build->'skill_levels'))<>1
     OR NOT EXISTS (SELECT 1 FROM jsonb_each(p_build->'skill_levels') skill
       WHERE skill.value='1'::jsonb AND skill.key IN
         (SELECT value FROM jsonb_array_elements_text(v_hero_definition->'starting_skills')))
  THEN RETURN jsonb_build_object('success',false,'reason','COMBAT_BUILD_UNAVAILABLE'); END IF;

  UPDATE log_economy.thien_dao_fight SET status='expired'
    WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation
      AND status='started' AND expires_at<=v_now;
  IF EXISTS (SELECT 1 FROM log_economy.thien_dao_fight
      WHERE character_id=p_character_id AND server_id=p_server_id AND generation=p_generation AND status='started') THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_ALREADY_ACTIVE');
  END IF;

  v_week_start_ms := floor(extract(epoch FROM (
    date_trunc('week',v_now AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'
  ))*1000)::bigint;
  INSERT INTO public.thien_dao_weekly_attempts
    (server_id,generation,season_id,week_start_ms,character_id,max_attempts)
    VALUES (p_server_id,p_generation,p_season_id,v_week_start_ms,p_character_id,p_granted_max)
    ON CONFLICT (server_id,generation,season_id,week_start_ms,character_id)
    DO UPDATE SET max_attempts=GREATEST(thien_dao_weekly_attempts.max_attempts,EXCLUDED.max_attempts),
      revision=thien_dao_weekly_attempts.revision+
        CASE WHEN EXCLUDED.max_attempts>thien_dao_weekly_attempts.max_attempts THEN 1 ELSE 0 END;
  UPDATE public.thien_dao_weekly_attempts
    SET used_attempts=used_attempts+1,revision=revision+1,updated_at=v_now
    WHERE server_id=p_server_id AND generation=p_generation AND season_id=p_season_id
      AND week_start_ms=v_week_start_ms AND character_id=p_character_id AND used_attempts<max_attempts
    RETURNING * INTO v_quota;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','WEEKLY_ATTEMPTS_EXHAUSTED'); END IF;

  v_snapshot := jsonb_build_object('server_id',p_server_id,'generation',p_generation,
    'season_id',p_season_id,'boss_id',v_boss.boss_id,'boss_level',100,
    'combat_snapshot_version',1,'combat_seed',gen_random_uuid()::text,
    'boss_attributes',v_config->'boss_stats_reference'->'level_100_attributes',
    'boss_combat',v_config->'boss_combat',
    'hero_definition',v_hero_definition,'hero_skills',v_skill_definitions,
    'element_profile',jsonb_build_object('affinities',COALESCE(v_profile->'element_affinities','{}'::jsonb),
      'levels',COALESCE(v_profile->'elements','{}'::jsonb)),
    'element_combat_rules',v_progression->'element_combat',
    'combat_speed_rules',v_progression->'combat_speed',
    'combat_power_rules',v_progression->'combat_power',
    'equipped_items',v_equipped,'item_definitions',v_item_definitions,
    'law_state',COALESCE(v_profile->'than_luan','{}'::jsonb),
    'meridian_progress',COALESCE(v_profile->'meridian_progress','{}'::jsonb),
    'arena_build',p_build,
    'boss_config_version',v_boss.config_version::text,'shared_max_hp',v_boss.max_hp::text,
    'regen_hp_per_second',v_boss.regen_hp_per_second::text,'hero_id',p_hero_id,'hero',v_hero,
    'user_level',99,'user_exp',v_profile->'exp','rules',v_config,
    'week_start_ms',v_week_start_ms,'quota_revision',v_quota.revision::text);
  v_hash := encode(sha256(convert_to(jsonb_build_object('hero_id',p_hero_id,
    'server_id',p_server_id,'generation',p_generation,'season_id',p_season_id)::text,'UTF8')),'hex');
  INSERT INTO log_economy.thien_dao_fight
    (fight_id,server_id,generation,season_id,character_id,week_start_ms,request_id,
     request_hash,config_version,snapshot,started_at,expires_at)
    VALUES (v_fight_id,p_server_id,p_generation,p_season_id,p_character_id,v_week_start_ms,p_request_id,
      v_hash,v_boss.config_version,v_snapshot,v_now,
      v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer));
  RETURN jsonb_build_object('success',true,'replayed',false,'fight_id',v_fight_id,
    'status','started','expires_at_ms',floor(extract(epoch FROM
      (v_now+make_interval(secs=>(v_config->'boss_combat'->>'arena_duration_seconds')::integer)))*1000)::bigint,
    'snapshot',v_snapshot,'attempts',jsonb_build_object('max',v_quota.max_attempts,
      'used',v_quota.used_attempts,'remaining',v_quota.max_attempts-v_quota.used_attempts,
      'revision',v_quota.revision::text));
END;
$admit$;

COMMIT;
