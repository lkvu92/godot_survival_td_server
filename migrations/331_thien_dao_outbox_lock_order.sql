-- C308: acquire delivery before inserting outbox rows. The dispatcher holds
-- delivery then updates outbox; this preserves the same order in commit paths.
BEGIN;

CREATE OR REPLACE FUNCTION log_economy.thien_dao_stream_prelock()
RETURNS TRIGGER LANGUAGE plpgsql AS $prelock$
BEGIN
  PERFORM 1 FROM log_economy.thien_dao_stream_delivery
    WHERE server_id=NEW.server_id AND generation=NEW.generation AND season_id=NEW.season_id
    FOR UPDATE;
  RETURN NEW;
END;
$prelock$;

DROP TRIGGER IF EXISTS thien_dao_stream_prelock ON log_economy.thien_dao_outbox;
CREATE TRIGGER thien_dao_stream_prelock BEFORE INSERT ON log_economy.thien_dao_outbox
  FOR EACH ROW EXECUTE FUNCTION log_economy.thien_dao_stream_prelock();

COMMIT;
