\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE sample ON COMMIT DROP AS
 SELECT r.operation_id,r.command_hash,d.result,r.created_at,o.user_id,o.scope,o.ref_id
 FROM log_economy.profile_command_receipt r JOIN log_economy.profile_receipt_decoded d USING(operation_id)
 JOIN log_economy.resource_operation o USING(operation_id)
 WHERE o.user_id=(SELECT id FROM users WHERE email='test.lv50@lkvustudio.com')
 AND o.source='mail_claim' AND o.created_at BETWEEN '2026-12-14 02:30+07' AND '2026-12-14 02:48:03.899006+07';
-- Reinsert the same receipts through the live writer inside this rolled-back transaction.
DELETE FROM log_economy.profile_command_receipt r USING sample x WHERE r.operation_id=x.operation_id;
INSERT INTO log_economy.profile_command_receipt(operation_id,command_hash,result,created_at)
 SELECT operation_id,command_hash,result::text::jsonb,created_at FROM sample;
CREATE TEMP TABLE expired ON COMMIT DROP AS
 SELECT r.operation_id,r.mail_snapshot FROM log_economy.profile_command_receipt r JOIN sample x USING(operation_id)
 WHERE r.mail_snapshot IN (SELECT z.mail_snapshot FROM log_economy.profile_command_receipt z JOIN sample y USING(operation_id)
 GROUP BY z.mail_snapshot HAVING count(*)>1) LIMIT 1;
DO $$ BEGIN
 IF (SELECT count(*) FROM sample)<>12 OR NOT EXISTS(SELECT FROM expired) THEN RAISE EXCEPTION 'sample mismatch'; END IF;
 IF EXISTS (SELECT FROM sample x WHERE x.result IS DISTINCT FROM log_economy.profile_command_result(x.user_id,x.scope,'mail_claim',x.ref_id,jsonb_build_object('mail_id',x.ref_id))) THEN RAISE EXCEPTION 'initial replay mismatch'; END IF;
END $$;
DELETE FROM log_economy.profile_command_receipt r USING expired e WHERE r.operation_id=e.operation_id;
DO $$ DECLARE x record; BEGIN
 SELECT s.* INTO STRICT x FROM sample s JOIN expired e USING(operation_id);
 BEGIN
  PERFORM log_economy.profile_command_result(x.user_id,x.scope,'mail_claim',x.ref_id,jsonb_build_object('mail_id',x.ref_id));
  RAISE EXCEPTION 'expired replay unexpectedly returned';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPERATION_RECEIPT_EXPIRED' THEN RAISE; END IF;
 END;
 IF EXISTS(SELECT FROM sample s WHERE s.operation_id<>x.operation_id AND s.result IS DISTINCT FROM log_economy.profile_command_result(s.user_id,s.scope,'mail_claim',s.ref_id,jsonb_build_object('mail_id',s.ref_id))) THEN RAISE EXCEPTION 'surviving replay mismatch'; END IF;
END $$;
GRANT SELECT ON sample,expired TO ttl_log_exporter;
SET LOCAL ROLE ttl_log_exporter;
DO $$ BEGIN
 IF (SELECT count(*) FROM log_economy.profile_receipt_decoded d JOIN sample x USING(operation_id) WHERE d.result=x.result)<>11 THEN RAISE EXCEPTION 'export mismatch'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
