-- C271: project only a recorded enforcement operation. Never grant the raw ledger writer.
BEGIN;
CREATE OR REPLACE FUNCTION log_economy.commit_refund_projection(
 op text, owner_id uuid, target_scope text, origin text, reference text,
 changes jsonb, response jsonb, ledger_rule text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE delta_row jsonb; proof bigint; source_id text := substr(op,6);
BEGIN
 IF op NOT LIKE 'c271:%' OR op IS DISTINCT FROM reference OR ledger_rule IS DISTINCT FROM 'c271.refund.v1'
    OR origin IS NULL OR origin NOT IN ('refund_revocation','refund_appeal_restore')
    OR jsonb_typeof(changes) IS DISTINCT FROM 'array' OR jsonb_array_length(changes)=0
    OR EXISTS (SELECT FROM jsonb_array_elements(changes) x GROUP BY x->>'asset_type',x->>'asset_id' HAVING count(*)>1)
 THEN RAISE EXCEPTION 'C271_PROJECTION_INVALID'; END IF;
 FOR delta_row IN SELECT value FROM jsonb_array_elements(changes) LOOP
  IF delta_row->>'asset_type'='currency' AND delta_row->>'asset_id'='gems' THEN
   SELECT sum(delta_paid+delta_free) INTO proof FROM public.gem_ledger
    WHERE operation_id=source_id AND user_id=owner_id::text AND asset_id='gems'
     AND mode='enforce' AND case_id IS NOT NULL
     AND CASE WHEN target_server_id<>'' AND target_generation>0 THEN target_server_id||':g'||target_generation ELSE 'legacy' END=target_scope
     AND ((origin='refund_revocation' AND entry_type='refund_revocation')
       OR (origin='refund_appeal_restore' AND entry_type IN ('waive_system_fault','reverse_revoke')));
  ELSE
   SELECT sum(net_amount) INTO proof FROM public.asset_debt_ledger
    WHERE operation_id=source_id AND user_id=owner_id::text AND mode='enforce'
     AND asset_type=delta_row->>'asset_type' AND asset_id=delta_row->>'asset_id'
     AND CASE WHEN target_server_id<>'' AND target_generation>0 THEN target_server_id||':g'||target_generation ELSE 'legacy' END=target_scope
     AND case_id IS NOT NULL AND origin='refund_appeal_restore' AND entry_type IN ('waive_system_fault','reverse_revoke');
  END IF;
  IF proof IS NULL OR proof IS DISTINCT FROM (delta_row->>'delta')::bigint OR proof=0
     OR (proof<0) IS DISTINCT FROM (origin='refund_revocation')
  THEN RAISE EXCEPTION 'C271_PROJECTION_UNPROVEN'; END IF;
 END LOOP;
 RETURN log_economy.apply_operation_with_rule(op,owner_id,target_scope,origin,reference,changes,response,ledger_rule);
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_refund_projection(text,uuid,text,text,text,jsonb,jsonb,text) FROM PUBLIC;
DO $grant$
BEGIN
 IF to_regrole('ttl_game_runtime') IS NOT NULL THEN
  GRANT USAGE ON SCHEMA log_economy TO ttl_game_runtime;
  GRANT EXECUTE ON FUNCTION log_economy.commit_refund_projection(text,uuid,text,text,text,jsonb,jsonb,text) TO ttl_game_runtime;
  IF to_regprocedure('log_economy.resolve_canonical_owner(uuid)') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION log_economy.resolve_canonical_owner(uuid) TO ttl_game_runtime;
  END IF;
 END IF;
END $grant$;
COMMIT;
