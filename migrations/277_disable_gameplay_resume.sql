-- User policy: leaving ends participation. Retain history for reconciliation.
BEGIN;
DO $$ DECLARE entry record; BEGIN
 FOR entry IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
 JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='log_economy' AND p.proname IN
 ('save_match_checkpoint','read_match_checkpoint','checkpoint_context','checkpoint_request_result','commit_validated_checkpoint') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',entry.signature);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='ttl_game_runtime') THEN
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM ttl_game_runtime',entry.signature);
  END IF;
 END LOOP;
END $$;
COMMIT;
