-- C277 target SQL asset store. Additive, explicit install; no gameplay cutover.
BEGIN;
CREATE SCHEMA IF NOT EXISTS log_economy;
CREATE TABLE IF NOT EXISTS log_economy.resource_operation (
 operation_id TEXT PRIMARY KEY CHECK(length(operation_id) BETWEEN 1 AND 200),
 user_id UUID NOT NULL, scope TEXT NOT NULL CHECK(length(scope) BETWEEN 1 AND 160),
 source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64), ref_id TEXT NOT NULL,
 request_hash TEXT NOT NULL, op_date DATE NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 result JSONB NOT NULL,
 UNIQUE(operation_id,op_date)
);
CREATE INDEX IF NOT EXISTS resource_operation_owner_idx
 ON log_economy.resource_operation(user_id,scope,created_at DESC);
ALTER TABLE log_economy.resource_operation ADD COLUMN IF NOT EXISTS ledger_entry_count INT
 CHECK (ledger_entry_count BETWEEN 0 AND 256);
ALTER TABLE log_economy.resource_operation ADD COLUMN IF NOT EXISTS command_hash TEXT
 CHECK (command_hash IS NULL OR command_hash ~ '^[a-f0-9]{64}$');
CREATE TABLE IF NOT EXISTS log_economy.resource_balance (
 user_id UUID NOT NULL, scope TEXT NOT NULL,
 asset_type TEXT NOT NULL, asset_id TEXT NOT NULL,
 balance BIGINT NOT NULL CHECK(balance BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(user_id,scope,asset_type,asset_id)
);
CREATE TABLE IF NOT EXISTS log_economy.resource_ledger (
 ledger_id BIGINT GENERATED ALWAYS AS IDENTITY,
 operation_id TEXT NOT NULL, entry_no INT NOT NULL CHECK(entry_no>0),
 op_date DATE NOT NULL, user_id UUID NOT NULL, scope TEXT NOT NULL,
 asset_type TEXT NOT NULL, asset_id TEXT NOT NULL,
 delta BIGINT NOT NULL CHECK(delta BETWEEN -9007199254740991 AND 9007199254740991 AND delta<>0),
 balance_after BIGINT NOT NULL CHECK(balance_after BETWEEN 0 AND 9007199254740991),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 export_batch_id UUID, exported_at TIMESTAMPTZ,
 PRIMARY KEY(operation_id,entry_no,op_date),
 FOREIGN KEY(operation_id,op_date) REFERENCES log_economy.resource_operation(operation_id,op_date)
) PARTITION BY RANGE(op_date);
CREATE INDEX IF NOT EXISTS resource_ledger_owner_idx
 ON log_economy.resource_ledger(user_id,scope,created_at DESC);
CREATE INDEX IF NOT EXISTS resource_ledger_pending_idx
 ON log_economy.resource_ledger(ledger_id) WHERE exported_at IS NULL;

ALTER TABLE log_economy.resource_ledger ADD COLUMN IF NOT EXISTS rule_version TEXT;
ALTER TABLE log_economy.resource_ledger ALTER COLUMN rule_version SET DEFAULT 'c277.resource.v1';
DO $rules$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
  WHERE conrelid='log_economy.resource_ledger'::regclass AND conname='resource_ledger_rule_version_check') THEN
  ALTER TABLE log_economy.resource_ledger ADD CONSTRAINT resource_ledger_rule_version_check
   CHECK(rule_version IS NULL OR length(rule_version) BETWEEN 1 AND 128);
 END IF;
END $rules$;
CREATE OR REPLACE FUNCTION log_economy.ledger_archive_payload(row_value JSONB)
RETURNS JSONB LANGUAGE SQL IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT (CASE WHEN row_value->>'rule_version' IS NULL THEN row_value-'rule_version' ELSE row_value END)
        -'export_batch_id'-'exported_at';
$$;

CREATE TABLE IF NOT EXISTS log_economy.resource_retired_week (
 week_start DATE PRIMARY KEY CHECK(isfinite(week_start) AND extract(isodow FROM week_start)=1),
 retired_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 retired_by NAME NOT NULL DEFAULT SESSION_USER
);

CREATE OR REPLACE FUNCTION log_economy.ensure_week(day DATE) RETURNS VOID
LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE start_day DATE := date_trunc('week',day::timestamp)::date;
BEGIN
 IF day IS NULL OR NOT isfinite(day) THEN RAISE EXCEPTION 'INVALID_PARTITION_DATE'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('resource-ledger-week:'||to_char(start_day,'YYYY-MM-DD'),277));
 IF EXISTS(SELECT 1 FROM log_economy.resource_retired_week WHERE week_start=start_day)
  THEN RAISE EXCEPTION 'LEDGER_WEEK_RETIRED'; END IF;
 EXECUTE format('CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.resource_ledger FOR VALUES FROM (%L) TO (%L)',
  'ledger_'||to_char(start_day,'YYYYMMDD'),start_day,start_day+7);
END $$;

CREATE OR REPLACE FUNCTION log_economy.apply_operation_with_rule(
 op TEXT, owner UUID, character_scope TEXT, origin TEXT, reference TEXT,
 changes JSONB, response JSONB, ledger_rule TEXT
) RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE fingerprint TEXT; old_op log_economy.resource_operation%ROWTYPE;
 affected INT; entry JSONB; seq INT:=0; old_balance BIGINT;
 amount BIGINT; expected BIGINT; next_balance NUMERIC;
 operation_day DATE := (statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
 IF op IS NULL OR length(op) NOT BETWEEN 1 AND 200 OR owner IS NULL
  OR character_scope IS NULL OR length(character_scope) NOT BETWEEN 1 AND 160
  OR origin IS NULL OR length(origin) NOT BETWEEN 1 AND 64 OR reference IS NULL
  OR changes IS NULL OR jsonb_typeof(changes)<>'array'
  OR response IS NULL OR jsonb_typeof(response)<>'object' THEN
  RAISE EXCEPTION 'INVALID_OPERATION';
 END IF;
 IF jsonb_array_length(changes) NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'INVALID_ENTRIES'; END IF;
 IF ledger_rule IS NULL OR length(ledger_rule) NOT BETWEEN 1 AND 128
 THEN RAISE EXCEPTION 'INVALID_LEDGER_RULE_VERSION'; END IF;
 fingerprint:=encode(sha256(convert_to(jsonb_build_object('owner',owner,'scope',character_scope,
  'source',origin,'reference',reference,'changes',changes,'result',response)::text,'UTF8')),'hex');
 INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,ledger_entry_count)
 VALUES(op,owner,character_scope,origin,reference,fingerprint,operation_day,response,jsonb_array_length(changes))
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected=0 THEN
  SELECT * INTO old_op FROM log_economy.resource_operation WHERE operation_id=op;
  IF old_op.request_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
  RETURN old_op.result;
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(changes) e
   GROUP BY e->>'asset_type',e->>'asset_id' HAVING count(*)>1) THEN
  RAISE EXCEPTION 'DUPLICATE_ASSET';
 END IF;
 -- Stable lock order prevents opposite multi-asset requests from deadlocking.
 FOR entry IN SELECT value FROM jsonb_array_elements(changes)
  ORDER BY value->>'asset_type',value->>'asset_id'
 LOOP
  IF jsonb_typeof(entry)<>'object' OR entry->>'asset_type' IS NULL
   OR length(entry->>'asset_type') NOT BETWEEN 1 AND 64 OR entry->>'asset_id' IS NULL
   OR length(entry->>'asset_id') NOT BETWEEN 1 AND 160
   OR jsonb_typeof(entry->'delta') IS DISTINCT FROM 'number'
   OR jsonb_typeof(entry->'expected_balance') IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION 'INVALID_ASSET_ENTRY';
  END IF;
  IF (entry->>'delta')::numeric<>trunc((entry->>'delta')::numeric)
   OR abs((entry->>'delta')::numeric)>9007199254740991
   OR (entry->>'delta')::numeric=0
   OR (entry->>'expected_balance')::numeric<>trunc((entry->>'expected_balance')::numeric)
   OR (entry->>'expected_balance')::numeric NOT BETWEEN 0 AND 9007199254740991 THEN
   RAISE EXCEPTION 'INVALID_ASSET_AMOUNT';
  END IF;
  amount:=(entry->>'delta')::bigint; expected:=(entry->>'expected_balance')::bigint;
  INSERT INTO log_economy.resource_balance(user_id,scope,asset_type,asset_id,balance)
  VALUES(owner,character_scope,entry->>'asset_type',entry->>'asset_id',0) ON CONFLICT DO NOTHING;
  SELECT balance INTO old_balance FROM log_economy.resource_balance
   WHERE user_id=owner AND scope=character_scope AND asset_type=entry->>'asset_type'
    AND asset_id=entry->>'asset_id' FOR UPDATE;
  IF old_balance<>expected THEN RAISE EXCEPTION 'BALANCE_CONFLICT'; END IF;
  next_balance:=old_balance::numeric+amount;
  IF next_balance NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'BALANCE_RANGE'; END IF;
  UPDATE log_economy.resource_balance SET balance=next_balance::bigint
   WHERE user_id=owner AND scope=character_scope AND asset_type=entry->>'asset_type'
    AND asset_id=entry->>'asset_id';
  seq:=seq+1;
  INSERT INTO log_economy.resource_ledger(operation_id,entry_no,op_date,user_id,scope,asset_type,asset_id,delta,balance_after,rule_version)
   VALUES(op,seq,operation_day,owner,character_scope,entry->>'asset_type',entry->>'asset_id',amount,next_balance::bigint,ledger_rule);
 END LOOP;
 RETURN response;
END $$;
CREATE OR REPLACE FUNCTION log_economy.apply_operation(
 op TEXT, owner UUID, character_scope TEXT, origin TEXT, reference TEXT,
 changes JSONB, response JSONB
) RETURNS JSONB LANGUAGE SQL SET search_path=pg_catalog,log_economy AS $$
 SELECT log_economy.apply_operation_with_rule(op,owner,character_scope,origin,reference,changes,response,'c277.resource.v1');
$$;
-- No accidental public mutation/partition-management API.
REVOKE ALL ON SCHEMA log_economy FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA log_economy FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA log_economy FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.apply_operation(TEXT,UUID,TEXT,TEXT,TEXT,JSONB,JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.apply_operation_with_rule(TEXT,UUID,TEXT,TEXT,TEXT,JSONB,JSONB,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.ensure_week(DATE) FROM PUBLIC;
COMMIT;
