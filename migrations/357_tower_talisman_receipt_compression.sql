BEGIN;

-- Extend C277 profile_command_receipt zlib compression trigger (migration 341) to also cover
-- Trial Tower, Talisman Cast, Ruins, and Sweep receipts so both v1 legacy clients and large
-- initial run payloads (e.g. tower_start ~52 KB) compress automatically in PostgreSQL.
CREATE OR REPLACE FUNCTION log_economy.pack_receipt_insert() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE payload text; compressed bytea;
BEGIN
 IF NEW.result IS NULL OR pg_column_size(NEW.result)<1024 THEN RETURN NEW; END IF;
 IF NOT EXISTS (
   SELECT FROM log_economy.resource_operation o
   WHERE o.operation_id=NEW.operation_id
     AND o.source IN (
       'mail_claim','combat_pouch','match_settle','match_start',
       'tower_start','tower_prepare','tower_finish','talisman_cast',
       'ruins_start','ruins_prepare','ruins_finish','sweep_transition'
     )
 ) THEN RETURN NEW; END IF;
 payload:=NEW.result::text;
 compressed:=public.pgp_sym_encrypt(payload,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0');
 IF octet_length(compressed)+100<pg_column_size(NEW.result) THEN
  NEW.packed_result:=compressed;
  NEW.result:=NULL;
 END IF;
 RETURN NEW;
END $$;

COMMIT;
