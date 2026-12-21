-- Disposable test database only. Keep existing rows inline, enforce common operation PK.
BEGIN;
ALTER TABLE log_economy.settlement_event_attribution RENAME TO event_detail;
CREATE TABLE log_economy.event_plan (
 digest bytea PRIMARY KEY,
 plans jsonb NOT NULL CHECK(jsonb_typeof(plans)='array' AND octet_length(plans::text)<=1048576),
 CHECK(digest=sha256(convert_to(plans::text,'UTF8')))
);
REVOKE ALL ON log_economy.event_plan FROM PUBLIC;
ALTER TABLE log_economy.event_detail ALTER COLUMN plans DROP NOT NULL,
 ADD COLUMN plan_digest bytea REFERENCES log_economy.event_plan(digest),
 ADD CHECK ((plans IS NULL) <> (plan_digest IS NULL));
CREATE INDEX event_detail_plan ON log_economy.event_detail(plan_digest) WHERE plan_digest IS NOT NULL;

CREATE VIEW log_economy.settlement_event_attribution AS
 SELECT d.operation_id,coalesce(d.plans,p.plans) plans,d.applied
 FROM log_economy.event_detail d LEFT JOIN log_economy.event_plan p ON p.digest=d.plan_digest;
REVOKE ALL ON log_economy.settlement_event_attribution FROM PUBLIC;

CREATE FUNCTION log_economy.share_event_plan() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE key bytea;
BEGIN
 IF NEW.plans IS NULL OR octet_length(NEW.plans::text)<256 THEN
   INSERT INTO event_detail(operation_id,plans,applied) VALUES(NEW.operation_id,NEW.plans,NEW.applied);
 ELSE
   key:=sha256(convert_to(NEW.plans::text,'UTF8'));
   INSERT INTO event_plan VALUES(key,NEW.plans) ON CONFLICT DO NOTHING;
   PERFORM FROM event_plan WHERE digest=key AND plans::text=NEW.plans::text FOR KEY SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'C277_PLAN_MISMATCH'; END IF;
   INSERT INTO event_detail(operation_id,plan_digest,applied) VALUES(NEW.operation_id,key,NEW.applied);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER save_event_plan INSTEAD OF INSERT ON log_economy.settlement_event_attribution
 FOR EACH ROW EXECUTE FUNCTION log_economy.share_event_plan();
COMMIT;
