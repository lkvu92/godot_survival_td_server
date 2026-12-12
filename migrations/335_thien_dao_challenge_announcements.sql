-- C308: durable, server-scoped personal challenge announcements.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_announcement_outbox (
  event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fight_id UUID NOT NULL REFERENCES log_economy.thien_dao_fight(fight_id),
  character_id UUID NOT NULL,
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('thien_dao_challenge_started','thien_dao_challenge_won')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  lease_id UUID,
  lease_until TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  UNIQUE (fight_id,event_type)
);
CREATE INDEX IF NOT EXISTS thien_dao_announcement_pending
  ON log_economy.thien_dao_announcement_outbox(created_at)
  WHERE dispatched_at IS NULL;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_announce_admission()
RETURNS TRIGGER LANGUAGE plpgsql AS $announce$
BEGIN
  IF NEW.status='started' THEN
    INSERT INTO log_economy.thien_dao_announcement_outbox
      (fight_id,character_id,server_id,generation,season_id,event_type)
    VALUES (NEW.fight_id,NEW.character_id,NEW.server_id,NEW.generation,NEW.season_id,
      'thien_dao_challenge_started') ON CONFLICT (fight_id,event_type) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$announce$;
DROP TRIGGER IF EXISTS thien_dao_announce_admission ON log_economy.thien_dao_fight;
CREATE TRIGGER thien_dao_announce_admission AFTER INSERT ON log_economy.thien_dao_fight
FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_announce_admission();

CREATE OR REPLACE FUNCTION log_economy.thien_dao_announce_personal_win()
RETURNS TRIGGER LANGUAGE plpgsql AS $announce$
DECLARE v_fight log_economy.thien_dao_fight%ROWTYPE;
BEGIN
  IF NEW.verdict='accepted' AND NEW.report->>'result'='win'
     AND (OLD.report IS NULL OR OLD.report IS DISTINCT FROM NEW.report) THEN
    SELECT * INTO v_fight FROM log_economy.thien_dao_fight WHERE fight_id=NEW.fight_id;
    IF FOUND THEN
      INSERT INTO log_economy.thien_dao_announcement_outbox
        (fight_id,character_id,server_id,generation,season_id,event_type)
      VALUES (v_fight.fight_id,v_fight.character_id,v_fight.server_id,v_fight.generation,
        v_fight.season_id,'thien_dao_challenge_won')
      ON CONFLICT (fight_id,event_type) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$announce$;
DROP TRIGGER IF EXISTS thien_dao_announce_personal_win ON log_economy.thien_dao_damage_receipt;
CREATE TRIGGER thien_dao_announce_personal_win AFTER UPDATE OF report
ON log_economy.thien_dao_damage_receipt FOR EACH ROW
EXECUTE FUNCTION log_economy.thien_dao_announce_personal_win();

CREATE OR REPLACE FUNCTION log_economy.thien_dao_announcement_claim(p_lease UUID,p_limit INTEGER)
RETURNS SETOF JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,log_economy AS $claim$
DECLARE row_data log_economy.thien_dao_announcement_outbox%ROWTYPE;
BEGIN
  IF p_lease IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'INVALID_ANNOUNCEMENT_CLAIM'; END IF;
  FOR row_data IN
    UPDATE log_economy.thien_dao_announcement_outbox o
      SET lease_id=p_lease,lease_until=clock_timestamp()+interval '15 seconds',attempts=attempts+1
      WHERE o.event_id IN (
        SELECT event_id FROM log_economy.thien_dao_announcement_outbox
        WHERE dispatched_at IS NULL AND (lease_until IS NULL OR lease_until<clock_timestamp())
        ORDER BY created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING o.*
  LOOP
    RETURN NEXT jsonb_build_object('event_id',row_data.event_id,'fight_id',row_data.fight_id,
      'character_id',row_data.character_id,'server_id',row_data.server_id,
      'generation',row_data.generation,'season_id',row_data.season_id,
      'event_type',row_data.event_type,'created_at_ms',floor(extract(epoch FROM row_data.created_at)*1000)::bigint);
  END LOOP;
END;
$claim$;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_announcement_ack(p_lease UUID,p_event UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,log_economy AS $ack$
BEGIN
  UPDATE log_economy.thien_dao_announcement_outbox
    SET dispatched_at=clock_timestamp(),lease_id=NULL,lease_until=NULL
    WHERE event_id=p_event AND lease_id=p_lease AND dispatched_at IS NULL;
  RETURN FOUND;
END;
$ack$;

COMMIT;
