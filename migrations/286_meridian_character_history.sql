BEGIN;
CREATE OR REPLACE FUNCTION log_economy.read_meridian_character_history(owner UUID, character_scope TEXT)
RETURNS TABLE(node_id TEXT, unlocked BOOLEAN, fail_count INTEGER, attempts INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT receipt.result->>'node_id',
         bool_or((receipt.result->>'unlocked')::boolean),
         count(*) FILTER (WHERE receipt.result->>'unlocked' = 'false')::integer,
         count(*)::integer
  FROM log_economy.resource_operation AS operation
  JOIN log_economy.profile_command_receipt AS receipt USING (operation_id)
  WHERE operation.user_id = owner AND operation.scope = character_scope
    AND operation.source = 'attempt_meridian_unlock'
    AND receipt.result->>'attempted' = 'true'
    AND receipt.result->>'unlocked' IN ('true', 'false')
    AND receipt.result->>'node_id' IS NOT NULL
  GROUP BY receipt.result->>'node_id'
$$;
REVOKE ALL ON FUNCTION log_economy.read_meridian_character_history(UUID,TEXT) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT EXECUTE ON FUNCTION log_economy.read_meridian_character_history(UUID,TEXT) TO ttl_game_runtime;
  END IF;
END
$grant$;
COMMIT;
