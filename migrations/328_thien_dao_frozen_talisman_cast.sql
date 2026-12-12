BEGIN;

CREATE OR REPLACE FUNCTION public.thien_dao_cast_talisman(
  p_fight_id UUID,p_character_id UUID,p_server_id TEXT,p_generation INTEGER,
  p_cast_seq INTEGER,p_skill_id TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $cast$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_item JSONB;
  v_definition JSONB;
  v_inventory JSONB;
  v_equipped JSONB;
  v_next_inventory JSONB;
  v_max INTEGER;
  v_cost INTEGER;
  v_durability INTEGER;
  v_prior TEXT;
  v_count INTEGER;
  v_last_cast TIMESTAMPTZ;
  v_cooldown_ms INTEGER;
  v_skill JSONB;
  v_level INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_cast_seq IS NULL OR p_cast_seq NOT BETWEEN 1 AND 100
     OR p_skill_id IS NULL OR p_skill_id !~ '^[A-Za-z0-9_]{1,80}$' THEN
    RETURN jsonb_build_object('success',false,'reason','INVALID_CAST');
  END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id
      AND server_id=p_server_id AND generation=p_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'reason','FIGHT_NOT_FOUND'); END IF;
  SELECT skill_id INTO v_prior FROM log_economy.thien_dao_talisman_cast
    WHERE fight_id=p_fight_id AND cast_seq=p_cast_seq;
  IF FOUND THEN
    IF v_prior<>p_skill_id THEN RETURN jsonb_build_object('success',false,'reason','CAST_CONFLICT'); END IF;
    SELECT value INTO v_inventory FROM public.storage
      WHERE user_id=p_character_id AND collection='player_inventory'
        AND key=p_server_id||':g'||p_generation||':items';
    v_max := COALESCE((v_fight.snapshot->'item_definitions'->0->'attributes'->>'max_battle_uses')::integer,3);
    RETURN jsonb_build_object('success',true,'duplicate',true,'cast_seq',p_cast_seq,
      'uses_left',greatest(0,v_max-p_cast_seq),
      'inventory',COALESCE(v_inventory->'items','[]'::jsonb));
  END IF;
  IF v_fight.status<>'started' OR v_fight.expires_at<=v_now THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_CLOSED');
  END IF;
  SELECT value INTO v_item FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'equipped_items','[]'::jsonb))
    WHERE value->>'is_equipped'='true' LIMIT 1;
  SELECT value INTO v_definition FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
    WHERE value->>'id'=v_item->>'item_id' AND value->>'category'='talisman' LIMIT 1;
  IF v_item IS NULL OR v_definition IS NULL OR v_definition->'attributes'->>'skill_id'<>p_skill_id THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_NOT_EQUIPPED');
  END IF;
  v_max := COALESCE((v_definition->'attributes'->>'max_battle_uses')::integer,3);
  v_cost := COALESCE((v_definition->'attributes'->>'durability_cost_per_cast')::integer,1);
  IF v_max NOT BETWEEN 1 AND 100 OR v_cost NOT BETWEEN 0 AND 100 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_CONFIG_INVALID');
  END IF;
  SELECT count(*),max(cast_at) INTO v_count,v_last_cast
    FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
  IF p_cast_seq<>v_count+1 THEN RETURN jsonb_build_object('success',false,'reason','CAST_SEQUENCE_CONFLICT'); END IF;
  IF v_count>=v_max THEN RETURN jsonb_build_object('success',false,'reason','CAST_LIMIT_REACHED'); END IF;
  v_skill := v_fight.snapshot->'talisman_skill';
  IF v_skill IS NULL OR v_skill->>'id'<>p_skill_id
     OR lower(v_skill->>'skill_class')='passive' OR lower(v_skill->>'activation')='passive'
     OR jsonb_typeof(v_skill->'levels')<>'array' OR jsonb_array_length(v_skill->'levels')=0 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_SKILL_UNAVAILABLE');
  END IF;
  v_level := least(jsonb_array_length(v_skill->'levels')-1,
    greatest(0,((COALESCE((v_item->>'level')::integer,1)-1)/5)));
  v_cooldown_ms := greatest(0,ceil(COALESCE((v_skill->'levels'->v_level->'stats'->>'cooldown')::numeric,0)*350)::integer);
  IF v_last_cast IS NOT NULL AND v_now-v_last_cast < v_cooldown_ms*interval '1 millisecond' THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_COOLDOWN');
  END IF;
  SELECT value INTO v_inventory FROM public.storage
    WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items' FOR UPDATE;
  IF v_inventory IS NULL OR jsonb_typeof(v_inventory->'items')<>'array' THEN
    RETURN jsonb_build_object('success',false,'reason','INVENTORY_UNAVAILABLE');
  END IF;
  SELECT value INTO v_equipped FROM jsonb_array_elements(v_inventory->'items')
    WHERE value->>'item_id'=v_item->>'item_id' AND value->>'is_equipped'='true'
      AND (v_item->>'instance_id' IS NULL OR value->>'instance_id'=v_item->>'instance_id') LIMIT 1;
  IF v_equipped IS NULL THEN RETURN jsonb_build_object('success',false,'reason','TALISMAN_CHANGED'); END IF;
  v_durability := COALESCE((v_equipped->>'durability')::integer,0);
  IF v_durability<v_cost OR v_durability<=0 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_BROKEN');
  END IF;
  v_next_inventory := jsonb_set(v_inventory,'{items}',(
    SELECT jsonb_agg(CASE WHEN item.value=v_equipped THEN
      jsonb_set(item.value,'{durability}',to_jsonb(v_durability-v_cost))
      ELSE item.value END ORDER BY item.ordinality)
    FROM jsonb_array_elements(v_inventory->'items') WITH ORDINALITY item(value,ordinality)));
  UPDATE public.storage SET value=v_next_inventory,version=md5(v_next_inventory::text),
    update_time=v_now WHERE user_id=p_character_id AND collection='player_inventory'
      AND key=p_server_id||':g'||p_generation||':items';
  INSERT INTO log_economy.thien_dao_talisman_cast(fight_id,cast_seq,skill_id,cast_at)
    VALUES(p_fight_id,p_cast_seq,p_skill_id,v_now);
  RETURN jsonb_build_object('success',true,'duplicate',false,'cast_seq',p_cast_seq,
    'uses_left',v_max-v_count-1,'durability',v_durability-v_cost,
    'inventory',v_next_inventory->'items');
END;
$cast$;

COMMIT;
