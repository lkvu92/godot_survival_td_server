INSERT INTO public.users(id) VALUES
 ('00000000-0000-0000-0000-000000000001'),
 ('00000000-0000-0000-0000-000000000002'),
 ('00000000-0000-0000-0000-000000000003');
INSERT INTO public.game_servers(server_id,status,generation) VALUES ('s001','open',1);
INSERT INTO public.player_characters(account_id,server_id,generation,status) VALUES
 ('00000000-0000-0000-0000-000000000001','s001',1,'ready'),
 ('00000000-0000-0000-0000-000000000002','s001',1,'ready'),
 ('00000000-0000-0000-0000-000000000003','s001',1,'ready');
INSERT INTO public.storage(user_id,collection,key,value) VALUES
 ('00000000-0000-0000-0000-000000000001','player_profiles','s001:g1:main',
  '{"level":99,"exp":56961983}'::jsonb),
 ('00000000-0000-0000-0000-000000000001','player_heroes','s001:g1:states',
  '{"heroes":[{"hero_id":"hero_1","owned":true,"level":99},{"hero_id":"hero_2","owned":true,"level":99}]}'::jsonb),
 ('00000000-0000-0000-0000-000000000002','player_profiles','s001:g1:main',
  '{"level":99,"exp":56961983}'::jsonb),
 ('00000000-0000-0000-0000-000000000002','player_heroes','s001:g1:states',
  '{"heroes":[{"hero_id":"hero_1","owned":true,"level":99}]}'::jsonb),
 ('00000000-0000-0000-0000-000000000003','player_profiles','s001:g1:main',
  '{"level":99,"exp":56961983}'::jsonb),
 ('00000000-0000-0000-0000-000000000003','player_heroes','s001:g1:states',
  '{"heroes":[{"hero_id":"hero_1","owned":true,"level":99}]}'::jsonb);
INSERT INTO public.storage(user_id,collection,key,value)
  SELECT id,'player_inventory','s001:g1:items','{"items":[]}'::jsonb FROM public.users;
INSERT INTO public.game_content_configs(id,payload,active) VALUES ('thien_dao',
 '{"version":1,"season_id":"season_1","boss_id":"thien_dao_ha_gioi","eligibility":{"ascension_exp_required":56961983},"boss_combat":{"arena_duration_seconds":180,"shared_max_hp":100000000,"regen_hp_per_second":100},"pass_benefits":{"exp_multiplier_bps":15000,"level_cap":200,"heavenly_map":true,"heavenly_heroes":true}}'::jsonb,TRUE);
INSERT INTO public.thien_dao_boss_instances
 (server_id,generation,season_id,boss_id,status,hp,max_hp,regen_hp_per_second,config_version)
 VALUES ('s001',1,'season_1','thien_dao_ha_gioi','active',100000000,100000000,100,1);
UPDATE public.storage SET value=jsonb_set(value,'{heroes}',
  (SELECT jsonb_agg(hero||'{"current_attribute":{"hp":10000,"atk":1000,"def":100}}'::jsonb)
   FROM jsonb_array_elements(value->'heroes') hero))
  WHERE collection='player_heroes';
UPDATE public.game_content_configs SET payload=payload||
  '{"boss_level":100,"boss_stats_reference":{"level_100_attributes":{"hp":53097825,"atk":576842,"def":11311}},"boss_combat":{"arena_duration_seconds":180,"shared_max_hp":100000000,"regen_hp_per_second":100,"skills":[]}}'::jsonb
  WHERE id='thien_dao';
UPDATE public.game_content_configs SET payload=jsonb_set(payload,'{boss_combat}',
  (payload->'boss_combat')||'{"arena":{"world_size":[1800,3200],"edge_margin":96,"spawn_gap":720},
    "defensive_elements":["metal","wood","water","fire","earth"],
    "enrage":{"starts_after_seconds":90},
    "skills":[
      {"slot":"s0","id":"thien_chi","element":"neutral","kind":"basic","cooldown_ms":1500,"damage_multiplier_bps":10000},
      {"slot":"s1","id":"thien_uy_bat_kha_pham","element":"metal","kind":"active","cooldown_ms":12000,"damage_multiplier_bps":15000},
      {"slot":"s2","id":"thien_luat_phong_cam","element":"wood","kind":"active","cooldown_ms":16000,"damage_multiplier_bps":13000},
      {"slot":"s3","id":"van_phap_thien_vu","element":"water","kind":"active","cooldown_ms":20000,"damage_multiplier_bps":18000},
      {"slot":"s4","id":"thien_dao_than_phat","element":"fire","kind":"active","cooldown_ms":25000,"damage_multiplier_bps":22000},
      {"slot":"s5","id":"thien_luat_linh_vuc","element":"earth","kind":"passive_domain","base_damage_resistance_bps":1000}
    ]}'::jsonb)
  WHERE id='thien_dao';
INSERT INTO public.game_config(key,value) VALUES('progression',
  '{"element_combat":{"version":1},"combat_speed":{"version":1},"combat_power":{"version":1}}'::jsonb);
INSERT INTO public.game_heroes(id,element,auto_basic_attack,attributes,level_up_stats,starting_skills,skill_pool)
  VALUES('hero_1','water',true,'{"hp":100,"atk":10}'::jsonb,'{}'::jsonb,
    '["hero_1_skill_1"]'::jsonb,'["hero_1_skill_1"]'::jsonb),
    ('hero_2','fire',true,'{"hp":100,"atk":10}'::jsonb,'{}'::jsonb,
    '["hero_2_skill_1"]'::jsonb,'["hero_2_skill_1"]'::jsonb);
INSERT INTO public.game_skills(id,element,skill_class,activation,skill_type,positioning,deployment,cast_config,levels)
  VALUES('hero_1_skill_1','water','active','auto','damage','{}'::jsonb,'{}'::jsonb,
    '{"cooldown":3}'::jsonb,'[{"damage_multiplier":1}]'::jsonb),
    ('hero_2_skill_1','fire','active','auto','damage','{}'::jsonb,'{}'::jsonb,
    '{"cooldown":3}'::jsonb,'[{"damage_multiplier":1}]'::jsonb);
