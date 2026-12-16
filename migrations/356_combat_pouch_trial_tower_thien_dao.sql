BEGIN;

-- Allow combat_pouch ledger escrow metadata for trial_tower and thien_dao in addition to
-- campaign, tribulation, and ruins (matching server/nakama/data/modules/inventory_rpc.ts).
DO $pouch_modes$
DECLARE
    guard regprocedure := to_regprocedure('log_economy.write_profile_metadata(uuid,text,jsonb,text,jsonb)');
    definition text;
    old_clause_3 text := $old$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins')$old$;
    old_clause_2 text := $old2$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation')$old2$;
    new_clause text := $new$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins','trial_tower','thien_dao')$new$;
BEGIN
    IF guard IS NULL THEN RETURN; END IF;
    definition := pg_get_functiondef(guard);
    IF strpos(definition, new_clause) > 0 THEN RETURN; END IF;
    IF strpos(definition, old_clause_3) > 0 THEN
        EXECUTE replace(definition, old_clause_3, new_clause);
    ELSIF strpos(definition, old_clause_2) > 0 THEN
        EXECUTE replace(definition, old_clause_2, new_clause);
    ELSE
        RAISE EXCEPTION 'Unrecognized C277 combat pouch guard in log_economy.write_profile_metadata';
    END IF;
END;
$pouch_modes$;

COMMIT;
