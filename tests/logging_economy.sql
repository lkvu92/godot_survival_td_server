-- Run only on disposable PostgreSQL after migrations/277_economy.sql.
SELECT log_economy.ensure_week(current_date);
DO $$
DECLARE u UUID:='00000000-0000-0000-0000-000000000277';
 grants JSONB:='[{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":100},{"asset_type":"currency","asset_id":"gems","expected_balance":0,"delta":5}]';
 result JSONB; count_rows INT;
BEGIN
 result:=log_economy.apply_operation('test-opening',u,'s001:g1','opening','cutover',grants,'{"ok":true}');
 IF result<>'{"ok":true}'::jsonb THEN RAISE EXCEPTION 'bad result'; END IF;
 PERFORM log_economy.apply_operation('test-opening',u,'s001:g1','opening','cutover',grants,'{"ok":true}');
 IF (SELECT sum(balance) FROM log_economy.resource_balance WHERE user_id=u)<>105 THEN RAISE EXCEPTION 'duplicate credit'; END IF;
 IF (SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id='test-opening')<>2 THEN RAISE EXCEPTION 'missing multi asset entries'; END IF;
 BEGIN
  PERFORM log_economy.apply_operation('test-opening',u,'s001:g2','opening','cutover',grants,'{"ok":true}');
  RAISE EXCEPTION 'accepted changed scope';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPERATION_CONFLICT' THEN RAISE; END IF; END;
 BEGIN
  PERFORM log_economy.apply_operation('test-opening','00000000-0000-0000-0000-000000000276',
   's001:g1','opening','cutover',grants,'{"ok":true}');
  RAISE EXCEPTION 'accepted changed owner';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPERATION_CONFLICT' THEN RAISE; END IF; END;
 BEGIN
  PERFORM log_economy.apply_operation('test-opening',u,'s001:g1','opening','cutover',
   jsonb_set(grants,'{0,delta}','101'), '{"ok":true}');
  RAISE EXCEPTION 'accepted changed command';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'OPERATION_CONFLICT' THEN RAISE; END IF; END;
 IF (SELECT count(*) FROM log_economy.resource_balance)<>2
  OR (SELECT sum(balance) FROM log_economy.resource_balance WHERE user_id=u)<>105
  OR (SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id='test-opening')<>2
 THEN RAISE EXCEPTION 'conflict changed assets'; END IF;
 BEGIN
  PERFORM log_economy.apply_operation('test-rollback',u,'s001:g1','purchase','shop',
   '[{"asset_type":"currency","asset_id":"gems","expected_balance":5,"delta":-1},{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":-101}]','{}');
  RAISE EXCEPTION 'accepted overdraft';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'BALANCE_RANGE' THEN RAISE; END IF; END;
 IF EXISTS(SELECT 1 FROM log_economy.resource_operation WHERE operation_id='test-rollback')
  OR (SELECT sum(balance) FROM log_economy.resource_balance WHERE user_id=u)<>105 THEN RAISE EXCEPTION 'partial commit'; END IF;
 BEGIN
  PERFORM log_economy.apply_operation('test-cas',u,'s001:g1','purchase','shop',
   '[{"asset_type":"currency","asset_id":"gold","expected_balance":99,"delta":-1}]','{}');
  RAISE EXCEPTION 'accepted stale balance';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'BALANCE_CONFLICT' THEN RAISE; END IF; END;
 BEGIN
  PERFORM log_economy.apply_operation('test-fraction',u,'s001:g1','grant','fixture',
   '[{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":0.5}]','{}');
  RAISE EXCEPTION 'accepted fractional delta';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INVALID_ASSET_AMOUNT' THEN RAISE; END IF; END;
 BEGIN
  PERFORM log_economy.apply_operation('test-overflow',u,'s001:g1','grant','fixture',
   '[{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":9007199254740991}]','{}');
  RAISE EXCEPTION 'accepted overflow';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'BALANCE_RANGE' THEN RAISE; END IF; END;
 BEGIN
  PERFORM log_economy.apply_operation('test-repeated',u,'s001:g1','grant','fixture',
   '[{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":1},{"asset_type":"currency","asset_id":"gold","expected_balance":101,"delta":1}]','{}');
  RAISE EXCEPTION 'accepted repeated asset';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'DUPLICATE_ASSET' THEN RAISE; END IF; END;
 -- Deleting archived ledger must not reopen the operation for replay.
 DELETE FROM log_economy.resource_ledger WHERE operation_id='test-opening';
 PERFORM log_economy.apply_operation('test-opening',u,'s001:g1','opening','cutover',grants,'{"ok":true}');
 IF (SELECT sum(balance) FROM log_economy.resource_balance WHERE user_id=u)<>105 THEN RAISE EXCEPTION 'archive replay'; END IF;
 RAISE NOTICE 'PASS: multi-asset atomicity, identical retry, scope conflict, rollback, CAS, fractional/overflow rejection, duplicate asset, archived replay';
END $$;

BEGIN;
CREATE FUNCTION pg_temp.fail_after_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('c277.fail_table')=TG_ARGV[0] THEN
  RAISE EXCEPTION 'TEST_WRITE_FAULT' USING ERRCODE='Z0277';
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER test_write_fault AFTER INSERT ON log_economy.resource_operation
 FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_after_write('resource_operation');
CREATE TRIGGER test_write_fault AFTER UPDATE ON log_economy.resource_balance
 FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_after_write('resource_balance');
CREATE TRIGGER test_write_fault AFTER INSERT ON log_economy.resource_ledger
 FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_after_write('resource_ledger');
DO $$
DECLARE u UUID:='00000000-0000-0000-0000-000000000277';
 phase TEXT;
 debit JSONB:='[{"asset_type":"currency","asset_id":"gold","expected_balance":100,"delta":-1}]';
BEGIN
 FOREACH phase IN ARRAY ARRAY['resource_operation','resource_balance','resource_ledger'] LOOP
  PERFORM set_config('c277.fail_table',phase,true);
  BEGIN
   PERFORM log_economy.apply_operation('test-phase-fault',u,'s001:g1','purchase','shop',debit,'{}');
   RAISE EXCEPTION 'fault missing after %',phase;
  EXCEPTION WHEN SQLSTATE 'Z0277' THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM log_economy.resource_operation WHERE operation_id='test-phase-fault')
   OR EXISTS (SELECT 1 FROM log_economy.resource_ledger WHERE operation_id='test-phase-fault')
   OR (SELECT balance FROM log_economy.resource_balance
       WHERE user_id=u AND scope='s001:g1' AND asset_type='currency' AND asset_id='gold')
       IS DISTINCT FROM 100
  THEN RAISE EXCEPTION 'incomplete rollback after %',phase; END IF;
 END LOOP;
 PERFORM set_config('c277.fail_table','',true);
 PERFORM log_economy.apply_operation('test-phase-fault',u,'s001:g1','purchase','shop',debit,'{}');
 PERFORM log_economy.apply_operation('test-phase-fault',u,'s001:g1','purchase','shop',debit,'{}');
 IF (SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id='test-phase-fault')<>1
  OR (SELECT balance FROM log_economy.resource_balance
      WHERE user_id=u AND scope='s001:g1' AND asset_type='currency' AND asset_id='gold')
      IS DISTINCT FROM 99
 THEN RAISE EXCEPTION 'fault retry did not apply exactly once'; END IF;
END $$;
ROLLBACK;
