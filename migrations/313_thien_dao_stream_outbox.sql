-- C308 bounded, leased, per-boss WebSocket delivery. Apply after 312.
BEGIN;

CREATE TABLE IF NOT EXISTS log_economy.thien_dao_stream_delivery (
  server_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  season_id TEXT NOT NULL,
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  leased_version BIGINT,
  has_pending BOOLEAN NOT NULL DEFAULT FALSE,
  last_sent_version BIGINT NOT NULL DEFAULT 0 CHECK (last_sent_version >= 0),
  last_sent_at TIMESTAMPTZ,
  PRIMARY KEY(server_id,generation,season_id),
  FOREIGN KEY(server_id,generation,season_id)
    REFERENCES public.thien_dao_boss_instances(server_id,generation,season_id)
);
CREATE INDEX IF NOT EXISTS thien_dao_outbox_scope_pending
  ON log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version DESC)
  WHERE dispatched_at IS NULL;
CREATE INDEX IF NOT EXISTS thien_dao_stream_delivery_ready
  ON log_economy.thien_dao_stream_delivery(last_sent_at,server_id,generation,season_id)
  WHERE has_pending;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_stream_enqueue()
RETURNS TRIGGER LANGUAGE plpgsql AS $enqueue$
BEGIN
  INSERT INTO log_economy.thien_dao_stream_delivery(server_id,generation,season_id,has_pending)
    VALUES(NEW.server_id,NEW.generation,NEW.season_id,TRUE)
    ON CONFLICT(server_id,generation,season_id) DO UPDATE SET has_pending=TRUE;
  RETURN NEW;
END $enqueue$;
DROP TRIGGER IF EXISTS thien_dao_stream_enqueue ON log_economy.thien_dao_outbox;
CREATE TRIGGER thien_dao_stream_enqueue AFTER INSERT ON log_economy.thien_dao_outbox
  FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_stream_enqueue();
INSERT INTO log_economy.thien_dao_stream_delivery(server_id,generation,season_id,has_pending)
  SELECT DISTINCT server_id,generation,season_id,TRUE
  FROM log_economy.thien_dao_outbox WHERE dispatched_at IS NULL
  ON CONFLICT(server_id,generation,season_id) DO UPDATE SET has_pending=TRUE;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_stream_claim(p_token UUID,p_limit INTEGER)
RETURNS SETOF JSONB LANGUAGE plpgsql AS $claim$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_scope log_economy.thien_dao_stream_delivery%ROWTYPE;
  v_event log_economy.thien_dao_outbox%ROWTYPE;
BEGIN
  IF p_token IS NULL OR p_limit NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'BOSS_STREAM_CLAIM_INVALID';
  END IF;
  FOR v_scope IN
    SELECT d.* FROM log_economy.thien_dao_stream_delivery d
    WHERE d.has_pending AND (d.lease_until IS NULL OR d.lease_until<=v_now)
    ORDER BY d.last_sent_at NULLS FIRST,d.server_id,d.generation,d.season_id
    LIMIT p_limit FOR UPDATE OF d SKIP LOCKED
  LOOP
    SELECT * INTO v_event FROM log_economy.thien_dao_outbox
      WHERE server_id=v_scope.server_id AND generation=v_scope.generation
        AND season_id=v_scope.season_id AND dispatched_at IS NULL
      ORDER BY hp_version DESC,created_at DESC LIMIT 1;
    IF NOT FOUND THEN
      UPDATE log_economy.thien_dao_stream_delivery SET has_pending=FALSE
        WHERE server_id=v_scope.server_id AND generation=v_scope.generation
          AND season_id=v_scope.season_id;
      CONTINUE;
    END IF;
    UPDATE log_economy.thien_dao_stream_delivery SET
      lease_token=p_token,lease_until=v_now+interval '5 seconds',leased_version=v_event.hp_version
      WHERE server_id=v_scope.server_id AND generation=v_scope.generation
        AND season_id=v_scope.season_id;
    UPDATE log_economy.thien_dao_outbox SET attempts=attempts+1
      WHERE event_id=v_event.event_id;
    RETURN NEXT jsonb_build_object('server_id',v_scope.server_id,
      'generation',v_scope.generation,'season_id',v_scope.season_id,
      'hp_version',v_event.hp_version::TEXT,'event_type',v_event.event_type,
      'payload',v_event.payload);
  END LOOP;
  RETURN;
END $claim$;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_stream_ack(p_token UUID,p_items JSONB)
RETURNS INTEGER LANGUAGE plpgsql AS $ack$
DECLARE
  v_item JSONB;
  v_version BIGINT;
  v_count INTEGER := 0;
BEGIN
  IF p_token IS NULL OR jsonb_typeof(p_items)<>'array'
    OR jsonb_array_length(p_items)>20 THEN RAISE EXCEPTION 'BOSS_STREAM_ACK_INVALID'; END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF COALESCE(v_item->>'server_id','') !~ '^[a-z][a-z0-9_]{0,31}$'
      OR COALESCE(v_item->>'season_id','') !~ '^[a-z][a-z0-9_]{0,63}$'
      OR COALESCE(v_item->>'generation','') !~ '^[1-9][0-9]{0,8}$'
      OR COALESCE(v_item->>'hp_version','') !~ '^[1-9][0-9]{0,18}$' THEN
      RAISE EXCEPTION 'BOSS_STREAM_ACK_INVALID';
    END IF;
    v_version:=(v_item->>'hp_version')::BIGINT;
    UPDATE log_economy.thien_dao_stream_delivery SET
      last_sent_version=GREATEST(last_sent_version,v_version),last_sent_at=clock_timestamp()
      WHERE server_id=v_item->>'server_id' AND generation=(v_item->>'generation')::INTEGER
        AND season_id=v_item->>'season_id' AND lease_token=p_token
        AND leased_version=v_version AND lease_until>clock_timestamp();
    IF FOUND THEN
      UPDATE log_economy.thien_dao_outbox SET dispatched_at=clock_timestamp()
        WHERE server_id=v_item->>'server_id' AND generation=(v_item->>'generation')::INTEGER
          AND season_id=v_item->>'season_id' AND hp_version<=v_version
          AND dispatched_at IS NULL;
      UPDATE log_economy.thien_dao_stream_delivery d SET
        lease_token=NULL,lease_until=NULL,leased_version=NULL,
        has_pending=EXISTS(SELECT 1 FROM log_economy.thien_dao_outbox o
          WHERE o.server_id=d.server_id AND o.generation=d.generation
            AND o.season_id=d.season_id AND o.dispatched_at IS NULL)
        WHERE d.server_id=v_item->>'server_id' AND d.generation=(v_item->>'generation')::INTEGER
          AND d.season_id=v_item->>'season_id' AND d.lease_token=p_token;
      v_count:=v_count+1;
    END IF;
  END LOOP;
  RETURN v_count;
END $ack$;

COMMIT;
