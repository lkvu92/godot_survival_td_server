BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_talisman_cast (
  fight_id UUID NOT NULL REFERENCES log_economy.thien_dao_fight(fight_id),
  cast_seq INTEGER NOT NULL CHECK (cast_seq BETWEEN 1 AND 100),
  skill_id TEXT NOT NULL,
  cast_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (fight_id,cast_seq)
);

CREATE OR REPLACE FUNCTION public.thien_dao_cast_talisman(
  p_fight_id UUID,p_character_id UUID,p_server_id TEXT,p_generation INTEGER,
  p_cast_seq INTEGER,p_skill_id TEXT
) RETURNS JSONB LANGUAGE plpgsql AS $cast$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_item JSONB;
  v_definition JSONB;
  v_max INTEGER;
  v_prior TEXT;
  v_count INTEGER;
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
    RETURN jsonb_build_object('success',true,'duplicate',true,'cast_seq',p_cast_seq);
  END IF;
  IF v_fight.status<>'started' OR v_fight.expires_at<=clock_timestamp() THEN
    RETURN jsonb_build_object('success',false,'reason','FIGHT_CLOSED');
  END IF;
  SELECT value INTO v_item FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'equipped_items','[]'::jsonb))
    WHERE value->>'is_equipped'='true' LIMIT 1;
  SELECT value INTO v_definition FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
    WHERE value->>'id'=v_item->>'item_id' AND value->>'category'='talisman' LIMIT 1;
  IF v_item IS NULL OR v_definition IS NULL OR v_definition->'attributes'->>'skill_id'<>p_skill_id THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_NOT_EQUIPPED');
  END IF;
  v_max := COALESCE((v_item->>'max_battle_uses')::integer,(v_item->>'max_uses')::integer,3);
  IF v_max NOT BETWEEN 1 AND 100 OR COALESCE((v_item->>'durability')::integer,100)<=0 THEN
    RETURN jsonb_build_object('success',false,'reason','TALISMAN_UNAVAILABLE');
  END IF;
  SELECT count(*) INTO v_count FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
  IF p_cast_seq<>v_count+1 THEN RETURN jsonb_build_object('success',false,'reason','CAST_SEQUENCE_CONFLICT'); END IF;
  IF v_count>=v_max THEN RETURN jsonb_build_object('success',false,'reason','CAST_LIMIT_REACHED'); END IF;
  INSERT INTO log_economy.thien_dao_talisman_cast(fight_id,cast_seq,skill_id)
    VALUES(p_fight_id,p_cast_seq,p_skill_id);
  RETURN jsonb_build_object('success',true,'duplicate',false,'cast_seq',p_cast_seq,
    'uses_left',v_max-v_count-1);
END;
$cast$;

COMMIT;
