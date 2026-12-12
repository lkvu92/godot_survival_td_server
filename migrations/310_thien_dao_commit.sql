-- C308 verified contribution commit. Caller must run boss-mode sanity first.
BEGIN;

CREATE OR REPLACE FUNCTION public.thien_dao_commit_verified(
  p_fight_id UUID,
  p_character_id UUID,
  p_report JSONB,
  p_verdict TEXT,
  p_validated_damage BIGINT,
  p_reason_codes TEXT[]
) RETURNS JSONB LANGUAGE plpgsql AS $commit$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_boss public.thien_dao_boss_instances%ROWTYPE;
  v_benefits JSONB;
  v_hash TEXT;
  v_claimed BIGINT;
  v_verdict TEXT := p_verdict;
  v_reasons TEXT[] := COALESCE(p_reason_codes,'{}'::text[]);
  v_validated BIGINT := p_validated_damage;
  v_applied BIGINT := 0;
  v_regenerated BIGINT;
  v_new_hp BIGINT;
  v_passed BOOLEAN := false;
  v_result JSONB;
BEGIN
  IF p_report IS NULL OR jsonb_typeof(p_report)<>'object' OR octet_length(p_report::text)>262144
     OR jsonb_typeof(p_report->'claimed_damage')<>'number'
     OR p_verdict NOT IN ('accepted','flagged','rejected')
     OR p_validated_damage IS NULL OR p_validated_damage<0
     OR cardinality(v_reasons)>20 OR EXISTS(SELECT 1 FROM unnest(v_reasons) code WHERE code !~ '^[A-Z0-9_]{2,64}$') THEN
    RAISE EXCEPTION 'BOSS_REPORT_INVALID';
  END IF;
  v_claimed := (p_report->>'claimed_damage')::bigint;
  IF v_claimed<0 OR v_validated>v_claimed OR (p_verdict<>'accepted' AND v_validated<>0) THEN
    RAISE EXCEPTION 'BOSS_REPORT_INVALID';
  END IF;
  v_hash := encode(sha256(convert_to(p_report::text,'UTF8')),'hex');

  -- Lock order is server -> fight -> boss for all boss commit operations.
  PERFORM 1 FROM public.game_servers s JOIN log_economy.thien_dao_fight f
    ON f.server_id=s.server_id AND f.generation=s.generation
    WHERE f.fight_id=p_fight_id AND f.character_id=p_character_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id FOR UPDATE;
  IF v_fight.status='settled' THEN
    IF NOT EXISTS (SELECT 1 FROM log_economy.thien_dao_damage_receipt
      WHERE fight_id=p_fight_id AND sequence=1 AND report_hash=v_hash) THEN
      RAISE EXCEPTION 'BOSS_REPORT_CONFLICT';
    END IF;
    RETURN v_fight.result;
  END IF;
  IF v_fight.status='expired' OR v_fight.expires_at<=v_now THEN
    v_verdict := 'rejected'; v_validated := 0;
    v_reasons := array_append(v_reasons,COALESCE(to_jsonb(v_fight)->>'cancellation_reason','FIGHT_EXPIRED'));
  END IF;
  SELECT * INTO v_boss FROM public.thien_dao_boss_instances
    WHERE server_id=v_fight.server_id AND generation=v_fight.generation
      AND season_id=v_fight.season_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_INSTANCE_NOT_FOUND'; END IF;

  IF v_verdict='accepted' AND v_boss.status='active' THEN
    v_regenerated := LEAST(v_boss.max_hp::numeric,
      v_boss.hp::numeric+v_boss.regen_hp_per_second::numeric*
      GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (v_now-v_boss.last_regen_at)))))::bigint;
    v_applied := LEAST(v_validated,v_regenerated);
    v_new_hp := v_regenerated-v_applied;
    v_passed := v_new_hp=0;
    IF v_new_hp<>v_boss.hp OR v_passed THEN
      IF v_passed THEN
        v_benefits := v_fight.snapshot->'rules'->'pass_benefits';
        IF v_benefits IS NULL OR (v_benefits->>'exp_multiplier_bps')::integer NOT BETWEEN 10001 AND 100000
           OR (v_benefits->>'level_cap')::integer<>200 OR v_benefits->>'heavenly_map'<>'true' THEN
          RAISE EXCEPTION 'BOSS_BENEFITS_CONFIG_INVALID';
        END IF;
      END IF;
      UPDATE public.thien_dao_boss_instances SET hp=v_new_hp,last_regen_at=v_now,
        hp_version=hp_version+1,updated_at=v_now,
        status=CASE WHEN v_passed THEN 'passed' ELSE status END,
        passed_at=CASE WHEN v_passed THEN v_now ELSE passed_at END,
        finisher_id=CASE WHEN v_passed THEN p_character_id ELSE finisher_id END
        WHERE server_id=v_fight.server_id AND generation=v_fight.generation AND season_id=v_fight.season_id
        RETURNING * INTO v_boss;
      IF v_passed THEN
        UPDATE public.game_servers SET
          exp_multiplier_bps=GREATEST(exp_multiplier_bps,(v_benefits->>'exp_multiplier_bps')::integer),
          level_cap=GREATEST(level_cap,(v_benefits->>'level_cap')::integer),
          revision=revision+1,
          season_unlocks=season_unlocks||jsonb_build_object('heavenly_map',true,
            'heavenly_heroes',(v_benefits->>'heavenly_heroes')::boolean,'season_1_passed',true)
          WHERE server_id=v_fight.server_id AND generation=v_fight.generation;
      END IF;
      INSERT INTO log_economy.thien_dao_outbox
        (server_id,generation,season_id,hp_version,event_type,payload)
        VALUES (v_fight.server_id,v_fight.generation,v_fight.season_id,v_boss.hp_version,
          CASE WHEN v_passed THEN 'boss_passed' ELSE 'hp_changed' END,
          jsonb_build_object('hp',v_boss.hp::text,'max_hp',v_boss.max_hp::text,
            'hp_version',v_boss.hp_version::text,'status',v_boss.status));
    END IF;
  END IF;

  v_result := jsonb_build_object('success',true,'fight_id',p_fight_id,'verdict',v_verdict,
    'claimed_damage',v_claimed::text,'validated_damage',v_validated::text,
    'applied_global_damage',v_applied::text,'boss_hp',v_boss.hp::text,
    'boss_status',v_boss.status,'hp_version',v_boss.hp_version::text,
    'community_victory',v_boss.status='passed','finisher',v_passed,'reason_codes',v_reasons);
  INSERT INTO log_economy.thien_dao_damage_receipt
    (fight_id,sequence,report_hash,verdict,claimed_damage,validated_damage,
     applied_global_damage,hp_version,reason_codes,result)
    VALUES (p_fight_id,1,v_hash,v_verdict,v_claimed,v_validated,v_applied,v_boss.hp_version,v_reasons,v_result);
  UPDATE log_economy.thien_dao_fight SET status='settled',settled_at=v_now,
    verdict=v_verdict,result=v_result WHERE fight_id=p_fight_id;
  RETURN v_result;
END;
$commit$;

COMMIT;
