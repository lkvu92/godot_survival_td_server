BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE log_economy.profile_command_receipt
 ADD COLUMN IF NOT EXISTS mail_resources JSONB;

CREATE OR REPLACE FUNCTION log_economy.share_mail_receipt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shared JSONB; body TEXT; key BYTEA;
BEGIN
 IF NEW.result IS NULL OR NOT (NEW.result ?& ARRAY['heroes','profile']) THEN RETURN NEW; END IF;
 IF jsonb_typeof(NEW.result->'profile') IS DISTINCT FROM 'object'
    OR NOT (NEW.result->'profile' ? 'resources') THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT FROM log_economy.resource_operation
                WHERE operation_id=NEW.operation_id AND source='mail_claim') THEN RETURN NEW; END IF;
 shared:=jsonb_build_object('heroes',NEW.result->'heroes',
                            'profile',(NEW.result->'profile')-'resources');
 body:=shared::text;
 IF octet_length(body)<2048 THEN RETURN NEW; END IF;
 key:=sha256(convert_to(body,'UTF8'));
 UPDATE log_economy.mail_receipt_snapshot SET refs=refs+1 WHERE digest=key;
 IF NOT FOUND THEN
  INSERT INTO log_economy.mail_receipt_snapshot AS s VALUES
   (key,public.pgp_sym_encrypt(body,'c277-receipt-v1',
      'compress-algo=2,compress-level=6,s2k-mode=0'),1)
   ON CONFLICT(digest) DO UPDATE SET refs=s.refs+1;
 END IF;
 NEW.mail_snapshot:=key;
 NEW.mail_resources:=NEW.result->'profile'->'resources';
 NEW.result:=NEW.result-'heroes'-'profile';
 RETURN NEW;
END $$;

CREATE OR REPLACE VIEW log_economy.profile_receipt_decoded WITH (security_invoker=true) AS
 SELECT r.operation_id,r.command_hash,
 CASE
  WHEN r.mail_snapshot IS NULL THEN
   coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
  WHEN r.mail_resources IS NULL THEN
   coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
   || public.pgp_sym_decrypt(s.payload,'c277-receipt-v1')::jsonb
  ELSE
   coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
   || jsonb_set(public.pgp_sym_decrypt(s.payload,'c277-receipt-v1')::jsonb,
                '{profile,resources}',r.mail_resources,true)
 END AS result,r.created_at
 FROM log_economy.profile_command_receipt r
 LEFT JOIN log_economy.mail_receipt_snapshot s ON s.digest=r.mail_snapshot;
COMMIT;
