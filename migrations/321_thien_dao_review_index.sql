-- C308: bounded review queue by server generation and season.
BEGIN;
CREATE INDEX IF NOT EXISTS thien_dao_flagged_review_queue
  ON log_economy.thien_dao_fight(server_id,generation,season_id,settled_at DESC,fight_id)
  WHERE verdict='flagged';
COMMIT;
