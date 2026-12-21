-- Disposable PostgreSQL clone only. Original decoded view remains the fallback for all ungrouped receipts.
CREATE TABLE log_economy.test_receipt_batch (
 bid int PRIMARY KEY, body text[] NOT NULL CHECK(cardinality(body) BETWEEN 1 AND 16)
);
ALTER TABLE log_economy.test_receipt_batch ALTER COLUMN body SET COMPRESSION pglz;
GRANT SELECT ON log_economy.test_receipt_batch TO ttl_game_runtime;
ALTER TABLE log_economy.profile_command_receipt
 ADD COLUMN bid int REFERENCES log_economy.test_receipt_batch,
 ADD COLUMN slot smallint,
 ADD COLUMN member_hash bytea,
 ADD UNIQUE(bid,slot),
 DROP CONSTRAINT receipt_one_result,
 ADD CONSTRAINT receipt_one_result CHECK(
  num_nonnulls(result,packed_result,bid)=1 AND
  ((bid IS NULL AND slot IS NULL AND member_hash IS NULL) OR
   (bid IS NOT NULL AND slot IS NOT NULL AND slot BETWEEN 0 AND 15 AND member_hash IS NOT NULL AND
    octet_length(member_hash)=32 AND mail_snapshot IS NULL)));
CREATE FUNCTION log_economy.test_checked_receipt(raw text,digest bytea,expected text)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
 BEGIN
  IF raw IS NULL OR digest IS NULL OR
     sha256(convert_to(to_jsonb(expected)::text||':'||raw,'UTF8')) IS DISTINCT FROM digest THEN
    RAISE EXCEPTION 'C277_BAD_BLOCK';
  END IF;
  RETURN raw::jsonb->0;
 END $$;
CREATE TEMP TABLE original AS
 SELECT d.operation_id, jsonb_build_array(d.result)::text raw,r.packed_result IS NOT NULL packed,
 (row_number() over(order by d.operation_id)-1)::smallint pos
 FROM log_economy.profile_receipt_decoded d
 JOIN log_economy.profile_command_receipt r USING(operation_id)
 JOIN log_economy.resource_operation o USING(operation_id)
 WHERE o.source='use_consumable' AND r.mail_snapshot IS NULL;
INSERT INTO log_economy.test_receipt_batch SELECT 1,array_agg(raw order by pos) FROM original;
UPDATE log_economy.profile_command_receipt r SET result=NULL,packed_result=NULL,bid=1,slot=o.pos,
 member_hash=sha256(convert_to(to_jsonb(r.operation_id)::text||':'||o.raw,'UTF8'))
 FROM original o WHERE o.operation_id=r.operation_id;
