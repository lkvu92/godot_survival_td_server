-- Freeze one server victory mail award per ready character in the same transaction
-- that changes the boss to passed. Delivery may be retried independently.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_pass_mail_awards (
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.users(id),
  user_level INTEGER NOT NULL CHECK (user_level BETWEEN 1 AND 200),
  required_exp BIGINT NOT NULL CHECK (required_exp > 0),
  reward_exp BIGINT NOT NULL CHECK (reward_exp BETWEEN 1 AND 1000000000),
  reward_gold BIGINT NOT NULL CHECK (reward_gold BETWEEN 1 AND 1000000000),
  reward_gems BIGINT NOT NULL CHECK (reward_gems BETWEEN 1 AND 1000000000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (server_id,generation,season_id,user_id)
);

CREATE OR REPLACE FUNCTION log_economy.thien_dao_snapshot_pass_mail_awards()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,log_economy,pg_temp AS $award$
DECLARE v_basis BIGINT; v_ready BIGINT; v_inserted BIGINT;
BEGIN
  IF OLD.status='passed' OR NEW.status<>'passed' THEN RETURN NEW; END IF;
  SELECT (f.snapshot->'rules'->'eligibility'->>'ascension_exp_required')::BIGINT
    INTO v_basis FROM log_economy.thien_dao_fight f
    WHERE f.character_id=NEW.finisher_id AND f.server_id=NEW.server_id
      AND f.generation=NEW.generation AND f.season_id=NEW.season_id
    ORDER BY f.started_at DESC LIMIT 1;
  IF v_basis IS NULL THEN
    SELECT (payload->'eligibility'->>'ascension_exp_required')::BIGINT INTO v_basis
      FROM public.game_content_configs WHERE id='thien_dao' AND active;
  END IF;
  IF v_basis IS NULL OR v_basis<1 THEN RAISE EXCEPTION 'BOSS_PASS_MAIL_BASIS_MISSING'; END IF;
  SELECT count(*) INTO v_ready FROM public.player_characters c
    WHERE c.server_id=NEW.server_id AND c.generation=NEW.generation AND c.status='ready';
  INSERT INTO log_economy.thien_dao_pass_mail_awards
    (server_id,generation,season_id,user_id,user_level,required_exp,reward_exp,reward_gold,reward_gems)
  SELECT NEW.server_id,NEW.generation,NEW.season_id,c.account_id,p.level,p.required_exp,
    GREATEST(1,round(p.level::numeric*p.required_exp/100))::BIGINT,
    p.level::BIGINT*10000,p.level::BIGINT*10
  FROM public.player_characters c
  JOIN public.storage s ON s.user_id=c.account_id AND s.collection='player_profiles'
    AND s.key=NEW.server_id||':g'||NEW.generation||':main'
  CROSS JOIN LATERAL (SELECT (s.value->>'level')::INTEGER AS level,
    CASE WHEN (s.value->>'level')::INTEGER=99 THEN v_basis
      ELSE (s.value->>'next_level_exp')::BIGINT END AS required_exp) p
  WHERE c.server_id=NEW.server_id AND c.generation=NEW.generation AND c.status='ready'
    AND p.level BETWEEN 1 AND 99 AND p.required_exp>0
    AND p.level::numeric*p.required_exp/100<=1000000000
  ON CONFLICT (server_id,generation,season_id,user_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted<>v_ready THEN RAISE EXCEPTION 'BOSS_PASS_MAIL_SNAPSHOT_INCOMPLETE'; END IF;
  RETURN NEW;
END;
$award$;
DROP TRIGGER IF EXISTS thien_dao_snapshot_pass_mail_awards ON public.thien_dao_boss_instances;
CREATE TRIGGER thien_dao_snapshot_pass_mail_awards AFTER UPDATE OF status
ON public.thien_dao_boss_instances FOR EACH ROW
EXECUTE FUNCTION log_economy.thien_dao_snapshot_pass_mail_awards();

COMMIT;
