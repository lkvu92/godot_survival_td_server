BEGIN;
SET LOCAL lock_timeout='3s';
-- Derive the invoker helper from the installed ledger function. Fail on source drift
-- instead of installing an older copy of the validation or projection logic.
DO $migration$
DECLARE
 ledger regprocedure:='log_economy.apply_operation_with_rule(text,uuid,text,text,text,jsonb,jsonb,text)'::regprocedure;
 writer regprocedure:='log_economy.commit_profile_operation_with_rule(uuid,text,text,text,jsonb,text,jsonb,jsonb,jsonb,text)'::regprocedure;
 helper text:=replace(pg_get_functiondef(ledger),chr(13),'');
 body text:=replace(pg_get_functiondef(writer),chr(13),'');
 original text:=$old$PERFORM log_economy.apply_operation_with_rule(op,owner,character_scope,origin,request,changes,operation_summary,ledger_rule);
  UPDATE log_economy.resource_operation SET command_hash=command_digest
   WHERE operation_id=op AND command_hash IS NULL;$old$;
 fast text:=$fast$IF current_setting('c277.insert_command_hash',true)='on' THEN
   PERFORM log_economy.apply_profile_operation_with_hash(op,owner,character_scope,origin,request,changes,operation_summary,ledger_rule,command_digest);
  ELSE
   $fast$ || original || E'\n  END IF;';
BEGIN
 IF strpos(helper,'apply_operation_with_rule(op text,')=0
    OR strpos(helper,'ledger_rule text)')=0
    OR strpos(helper,'op_date,result,ledger_entry_count)')=0
    OR strpos(helper,'operation_day,response,jsonb_array_length(changes))')=0
    OR (SELECT prosecdef FROM pg_proc WHERE oid=ledger)
 THEN RAISE EXCEPTION 'C277_LEDGER_WRITER_DRIFT'; END IF;
 helper:=replace(helper,'apply_operation_with_rule(op text,','apply_profile_operation_with_hash(op text,');
 helper:=replace(helper,'ledger_rule text)','ledger_rule text, supplied_command_hash text)');
 helper:=replace(helper,'op_date,result,ledger_entry_count)','op_date,result,ledger_entry_count,command_hash)');
 helper:=replace(helper,'operation_day,response,jsonb_array_length(changes))',
                         'operation_day,response,jsonb_array_length(changes),supplied_command_hash)');
 EXECUTE helper;
 REVOKE ALL ON FUNCTION log_economy.apply_profile_operation_with_hash(text,uuid,text,text,text,jsonb,jsonb,text,text) FROM PUBLIC;
 IF strpos(body,fast)>0 THEN RETURN; END IF;
 IF strpos(body,original)=0 OR strpos(body,'apply_profile_operation_with_hash')>0
 THEN RAISE EXCEPTION 'C277_PROFILE_WRITER_DRIFT'; END IF;
 EXECUTE replace(body,original,fast);
END $migration$;
COMMIT;
