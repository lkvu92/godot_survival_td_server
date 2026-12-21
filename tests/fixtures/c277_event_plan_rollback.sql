-- Reverse the isolated experiment, including all writes made through the view.
BEGIN;
LOCK TABLE log_economy.event_detail,log_economy.event_plan IN ACCESS EXCLUSIVE MODE;
DROP VIEW log_economy.settlement_event_attribution;
DROP FUNCTION log_economy.share_event_plan();
UPDATE log_economy.event_detail d SET plans=p.plans,plan_digest=NULL
 FROM log_economy.event_plan p WHERE p.digest=d.plan_digest
 AND p.digest=sha256(convert_to(p.plans::text,'UTF8'));
ALTER TABLE log_economy.event_detail ALTER COLUMN plans SET NOT NULL, DROP COLUMN plan_digest;
ALTER TABLE log_economy.event_detail RENAME TO settlement_event_attribution;
DROP TABLE log_economy.event_plan;
COMMIT;
