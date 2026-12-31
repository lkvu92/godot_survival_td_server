-- Disposable schema dumps omit ACLs. Reproduce the restriction on the raw writer.
BEGIN;
REVOKE EXECUTE ON FUNCTION log_economy.apply_operation_with_rule(text,uuid,text,text,text,jsonb,jsonb,text) FROM PUBLIC;
SELECT set_config('fixture.owner_id', (SELECT id::text FROM users WHERE username='fixture'),true);
SELECT set_config('fixture.gems',coalesce((SELECT balance FROM log_economy.resource_balance
 WHERE user_id=current_setting('fixture.owner_id')::uuid AND scope='s002:g1' AND asset_id='gems' AND asset_type='currency'),0)::text,true);
INSERT INTO public.gem_ledger(operation_id,line_no,user_id,target_server_id,target_generation,entry_type,case_id,
 delta_paid,paid_after,free_after,debt_after,mode)
VALUES('waive:fixture:1',1,current_setting('fixture.owner_id'),'s002',1,'waive_system_fault','fixture',5,5,0,0,'enforce');
SET LOCAL ROLE ttl_game_runtime;
DO $$
DECLARE
 u uuid:=current_setting('fixture.owner_id')::uuid;
 op text:='c271:waive:fixture:1';
 amount int;
 s text;
BEGIN
 IF has_function_privilege(current_user,'log_economy.apply_operation_with_rule(text,uuid,text,text,text,jsonb,jsonb,text)','EXECUTE')
 THEN RAISE EXCEPTION 'raw writer accessible'; END IF;
 FOR amount,s IN VALUES(6,'s002:g1'),(5,'s0000:g1'),(5,'s002:g2'),(5,'s002:g1'),(5,'s002:g1') LOOP
  BEGIN
   PERFORM log_economy.commit_refund_projection(op,u,s,'refund_appeal_restore',op,
     jsonb_build_array(jsonb_build_object('asset_type','currency','asset_id','gems','delta',amount,
       'expected_balance',current_setting('fixture.gems')::bigint)),'{}','c271.refund.v1');
   IF amount<>5 OR s<>'s002:g1' THEN RAISE EXCEPTION 'accepted wrong proof'; END IF;
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'C271_PROJECTION_UNPROVEN' OR (amount=5 AND s='s002:g1') THEN RAISE; END IF;
  END;
 END LOOP;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT balance FROM log_economy.resource_balance WHERE user_id=current_setting('fixture.owner_id')::uuid
  AND scope='s002:g1' AND asset_id='gems' AND asset_type='currency') IS DISTINCT FROM current_setting('fixture.gems')::bigint+5
 THEN RAISE EXCEPTION 'projection mismatch'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS restricted role, wrong amount, alternate server, generation, exact projection and replay';
