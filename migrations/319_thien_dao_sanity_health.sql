-- C308: bounded, server-scoped operational summary for boss combat receipts.
BEGIN;
CREATE INDEX IF NOT EXISTS thien_dao_fight_scope_recent
  ON log_economy.thien_dao_fight(server_id,generation,started_at DESC,season_id);
COMMIT;
