BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE IF NOT EXISTS log_economy.mail_receipt_snapshot (
 digest bytea PRIMARY KEY,
 payload bytea NOT NULL,
 refs bigint NOT NULL CHECK (refs >= 0)
);
ALTER TABLE log_economy.profile_command_receipt ADD COLUMN IF NOT EXISTS mail_snapshot bytea
 REFERENCES log_economy.mail_receipt_snapshot(digest);
CREATE INDEX IF NOT EXISTS mail_receipt_snapshot_ref_idx
 ON log_economy.profile_command_receipt(mail_snapshot) WHERE mail_snapshot IS NOT NULL;

-- Runs before pack_receipt_insert (PostgreSQL sorts BEFORE triggers by name).
CREATE OR REPLACE FUNCTION log_economy.share_mail_receipt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shared jsonb; body text; key bytea;
BEGIN
 IF NEW.result IS NULL OR NOT (NEW.result ?& ARRAY['heroes','profile']) THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT FROM log_economy.resource_operation WHERE operation_id=NEW.operation_id AND source='mail_claim') THEN RETURN NEW; END IF;
 shared:=jsonb_build_object('heroes',NEW.result->'heroes','profile',NEW.result->'profile');
 body:=shared::text;
 IF octet_length(body)<2048 THEN RETURN NEW; END IF;
 key:=sha256(convert_to(body,'UTF8'));
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs+1 WHERE digest=key;
 IF NOT FOUND THEN
  INSERT INTO log_economy.mail_receipt_snapshot AS s VALUES
   (key,public.pgp_sym_encrypt(body,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0'),1)
   ON CONFLICT(digest) DO UPDATE SET refs=s.refs+1;
 END IF;
 NEW.mail_snapshot:=key;
 NEW.result:=NEW.result-'heroes'-'profile';
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION log_economy.share_mail_receipt() FROM PUBLIC;
CREATE OR REPLACE TRIGGER mail_receipt_share BEFORE INSERT ON log_economy.profile_command_receipt
 FOR EACH ROW EXECUTE FUNCTION log_economy.share_mail_receipt();

CREATE OR REPLACE FUNCTION log_economy.release_mail_receipt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs-1 WHERE digest=OLD.mail_snapshot;
 DELETE FROM log_economy.mail_receipt_snapshot WHERE digest=OLD.mail_snapshot AND refs=0;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION log_economy.release_mail_receipt() FROM PUBLIC;
CREATE OR REPLACE TRIGGER mail_receipt_release AFTER DELETE ON log_economy.profile_command_receipt
 FOR EACH ROW WHEN (OLD.mail_snapshot IS NOT NULL) EXECUTE FUNCTION log_economy.release_mail_receipt();

CREATE OR REPLACE VIEW log_economy.profile_receipt_decoded WITH (security_invoker=true) AS
 SELECT r.operation_id,r.command_hash,
 CASE WHEN r.mail_snapshot IS NULL THEN coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
 ELSE coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb) || public.pgp_sym_decrypt(s.payload,'c277-receipt-v1')::jsonb END AS result,r.created_at
 FROM log_economy.profile_command_receipt r LEFT JOIN log_economy.mail_receipt_snapshot s ON s.digest=r.mail_snapshot;
DO $$ DECLARE role_name name; BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE has_table_privilege(oid,'log_economy.profile_receipt_decoded','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON log_economy.mail_receipt_snapshot TO %I',role_name);
 END LOOP;
END $$;
COMMIT;
