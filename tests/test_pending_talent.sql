BEGIN;
DO $$
DECLARE
 u uuid:=gen_random_uuid();
 p jsonb:='{"resources":{}}';
 a jsonb:=jsonb_build_object('id',gen_random_uuid(),'status','pending','area_type','inventory','process_type','talent_reroll','target_id','player','new_value','{}'::jsonb,'metadata','{}'::jsonb);
 v text;
 r jsonb;
BEGIN
 INSERT INTO users(id,username) VALUES(u,u::text);
 INSERT INTO storage(collection,key,user_id,value,version) VALUES
 ('player_profiles','s1:g1:main',u,p,'p1'),
 ('player_inventory','s1:g1:items',u,'{"items":[{"item_id":"spirit_root_reset","quantity":1}]}','i1');
 PERFORM log_economy.import_profile_resources(u,'s1:g1','s1:g1:main','p1');
 r:=log_economy.commit_player_action(u,'s1:g1','talisman_action','start','{"action":"reroll_talent_batch"}','p1',p,
 '{"success":true}','[{"collection":"player_inventory","expected_version":"i1","value":{"items":[]}}]',a);
 ASSERT r->>'success'='true';
 ASSERT EXISTS(SELECT FROM public.player_action_processes a1 JOIN log_economy.resource_operation o ON o.operation_id=a1.ref_log_id
 WHERE a1.user_id=u AND a1.status='pending' AND a1.target_server_id='s1' AND a1.target_generation=1);
 ASSERT (SELECT value->'items' FROM storage WHERE user_id=u AND collection='player_inventory')='[]'::jsonb;
 SELECT version INTO v FROM storage WHERE user_id=u AND collection='player_profiles';
 BEGIN
  PERFORM log_economy.commit_player_action(u,'s1:g1','talisman_action','bad_version',
    jsonb_build_object('action','resolve_talent','process_id',a->>'id','decision','cancelled'),
    'invalid',p,'{"success":true}','[]',a);
  RAISE EXCEPTION 'Expected optimistic conflict';
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'PROFILE_VERSION_CONFLICT' THEN RAISE; END IF;
 END;
 ASSERT (SELECT status FROM public.player_action_processes WHERE user_id=u)='pending';
 r:=log_economy.commit_player_action(u,'s1:g1','talisman_action','confirm',
 jsonb_build_object('action','resolve_talent','process_id',a->>'id','decision','confirmed'),v,p||'{"main_element":"fire"}'::jsonb,
 '{"success":true}','[]',a);
 BEGIN
  PERFORM log_economy.commit_player_action(u,'s1:g1','talisman_action','late_cancel',
    jsonb_build_object('action','resolve_talent','process_id',a->>'id','decision','cancelled'),
    v,p,'{"success":true}','[]',a);
  RAISE EXCEPTION 'Expected single resolution';
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> 'OPERATION_CONFLICT' THEN RAISE; END IF;
 END;
 ASSERT (SELECT status FROM public.player_action_processes WHERE user_id=u)='confirmed';
 ASSERT (SELECT value->>'main_element' FROM storage WHERE user_id=u AND collection='player_profiles')='fire';
END $$;
ROLLBACK;
