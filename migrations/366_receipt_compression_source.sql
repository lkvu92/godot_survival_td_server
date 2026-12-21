BEGIN;

-- No policy rows are seeded. Only a DBA can opt in a new receipt source.
-- Roll back a source by deleting its policy row, retaining the dual reader.
CREATE TABLE IF NOT EXISTS log_economy.receipt_compression_source (
 source text PRIMARY KEY CHECK (source IN (
   'use_consumable','talisman_action','checkin_claim','tribulation_start','tribulation_finish'
 ))
);
REVOKE ALL ON log_economy.receipt_compression_source FROM PUBLIC;
GRANT SELECT ON log_economy.receipt_compression_source TO PUBLIC;

CREATE OR REPLACE FUNCTION log_economy.pack_receipt_insert() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE payload text; compressed bytea;
BEGIN
 IF NEW.result IS NULL OR pg_column_size(NEW.result)<1024 THEN RETURN NEW; END IF;
 IF NOT EXISTS (
   SELECT FROM log_economy.resource_operation o
   WHERE o.operation_id=NEW.operation_id
     AND (o.source IN (
       'mail_claim','combat_pouch','match_settle','match_start',
       'tower_start','tower_prepare','tower_finish','talisman_cast',
       'ruins_start','ruins_prepare','ruins_finish','sweep_transition'
     ) OR EXISTS (
       SELECT FROM log_economy.receipt_compression_source p WHERE p.source=o.source
     ))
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
