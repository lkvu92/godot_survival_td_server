-- ============================================================================
-- Migration 404: Ledger V4 (Dictionaries + Slim Operation Result)
--                & Partitioned Binary Anti-Replay Keys (TTL 90d)
-- ============================================================================

BEGIN;

-- 1. V4 Immutable Dictionary Tables (compact integer codes replacing repeated strings)
CREATE TABLE IF NOT EXISTS log_economy.dict_scope (
  scope_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope    TEXT NOT NULL UNIQUE CHECK (length(scope) BETWEEN 1 AND 160)
);

CREATE TABLE IF NOT EXISTS log_economy.dict_source (
  source_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source    TEXT NOT NULL UNIQUE CHECK (length(source) BETWEEN 1 AND 64)
);

CREATE TABLE IF NOT EXISTS log_economy.dict_asset (
  asset_code INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_type TEXT NOT NULL CHECK (length(asset_type) BETWEEN 1 AND 64),
  asset_id   TEXT NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 160),
  UNIQUE (asset_type, asset_id)
);

CREATE TABLE IF NOT EXISTS log_economy.dict_rule (
  rule_id      SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_version TEXT NOT NULL UNIQUE CHECK (length(rule_version) BETWEEN 1 AND 128)
);

REVOKE ALL ON log_economy.dict_scope, log_economy.dict_source, log_economy.dict_asset, log_economy.dict_rule FROM PUBLIC;
GRANT SELECT ON log_economy.dict_scope, log_economy.dict_source, log_economy.dict_asset, log_economy.dict_rule TO ttl_game_runtime;

CREATE OR REPLACE FUNCTION log_economy.intern_scope(p_scope TEXT)
RETURNS SMALLINT LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_id SMALLINT;
BEGIN
  SELECT scope_id INTO v_id FROM log_economy.dict_scope WHERE scope = p_scope;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_scope(scope) VALUES (p_scope) ON CONFLICT (scope) DO NOTHING;
  SELECT scope_id INTO v_id FROM log_economy.dict_scope WHERE scope = p_scope;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION log_economy.intern_source(p_source TEXT)
RETURNS SMALLINT LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_id SMALLINT;
BEGIN
  SELECT source_id INTO v_id FROM log_economy.dict_source WHERE source = p_source;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_source(source) VALUES (p_source) ON CONFLICT (source) DO NOTHING;
  SELECT source_id INTO v_id FROM log_economy.dict_source WHERE source = p_source;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION log_economy.intern_asset(p_type TEXT, p_id TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_code INT;
BEGIN
  SELECT asset_code INTO v_code FROM log_economy.dict_asset WHERE asset_type = p_type AND asset_id = p_id;
  IF FOUND THEN RETURN v_code; END IF;
  INSERT INTO log_economy.dict_asset(asset_type, asset_id) VALUES (p_type, p_id) ON CONFLICT (asset_type, asset_id) DO NOTHING;
  SELECT asset_code INTO v_code FROM log_economy.dict_asset WHERE asset_type = p_type AND asset_id = p_id;
  RETURN v_code;
END $$;

CREATE OR REPLACE FUNCTION log_economy.intern_rule(p_rule TEXT)
RETURNS SMALLINT LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_id SMALLINT;
BEGIN
  IF p_rule IS NULL OR length(p_rule) = 0 THEN RETURN NULL; END IF;
  SELECT rule_id INTO v_id FROM log_economy.dict_rule WHERE rule_version = p_rule;
  IF FOUND THEN RETURN v_id; END IF;
  INSERT INTO log_economy.dict_rule(rule_version) VALUES (p_rule) ON CONFLICT (rule_version) DO NOTHING;
  SELECT rule_id INTO v_id FROM log_economy.dict_rule WHERE rule_version = p_rule;
  RETURN v_id;
END $$;

-- 2. Partitioned Binary Anti-Replay Keys V4 (Monthly partitions + 90-day TTL via instant DROP TABLE)
CREATE TABLE IF NOT EXISTS log_economy.retired_operation_v4 (
  op_hash       BYTEA NOT NULL CHECK (octet_length(op_hash) = 32),
  packed        BYTEA NOT NULL CHECK (octet_length(packed) IN (32, 64)),
  retired_month DATE  NOT NULL,
  PRIMARY KEY (op_hash, retired_month)
) PARTITION BY RANGE (retired_month);

REVOKE ALL ON log_economy.retired_operation_v4 FROM PUBLIC;
GRANT SELECT ON log_economy.retired_operation_v4 TO ttl_game_runtime;

CREATE OR REPLACE FUNCTION log_economy.ensure_retired_month(p_day DATE DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')::date)
RETURNS DATE LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_month DATE := date_trunc('month', COALESCE(p_day, current_date)::timestamp)::date;
        v_next  DATE := (v_month + interval '1 month')::date;
        v_part  TEXT := 'retired_key_' || to_char(v_month, 'YYYYMM');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('retired-key-month:' || v_part, 404));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.retired_operation_v4 FOR VALUES FROM (%L) TO (%L) WITH (fillfactor = 95)',
    v_part, v_month, v_next
  );
  RETURN v_month;
END $$;

SELECT log_economy.ensure_retired_month((now() AT TIME ZONE 'UTC')::date);
SELECT log_economy.ensure_retired_month(((now() AT TIME ZONE 'UTC') + interval '1 month')::date);

CREATE OR REPLACE FUNCTION log_economy.drop_expired_retired_keys(p_ttl_days INT DEFAULT 90)
RETURNS TABLE(dropped_partition TEXT, month_start DATE)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_cutoff DATE := ((statement_timestamp() AT TIME ZONE 'UTC')::date - GREATEST(p_ttl_days, 30));
        v_rec RECORD;
        v_m DATE;
BEGIN
  FOR v_rec IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'log_economy'
       AND p.relname = 'retired_operation_v4'
       AND c.relname ~ '^retired_key_[0-9]{6}$'
     ORDER BY c.relname
  LOOP
    v_m := to_date(substring(v_rec.relname FROM 13 FOR 6) || '01', 'YYYYMMDD');
    IF (v_m + interval '1 month')::date <= v_cutoff THEN
      EXECUTE format('DROP TABLE IF EXISTS log_economy.%I', v_rec.relname);
      dropped_partition := v_rec.relname;
      month_start := v_m;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

-- Update anti-replay triggers & profile_command_result to use retired_operation_v4
CREATE OR REPLACE FUNCTION log_economy.remember_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_month DATE;
BEGIN
  IF OLD.request_hash ~ '^[a-f0-9]{64}$'
     AND (OLD.command_hash IS NULL OR OLD.command_hash ~ '^[a-f0-9]{64}$') THEN
    v_month := log_economy.ensure_retired_month(OLD.op_date);
    INSERT INTO log_economy.retired_operation_v4(op_hash, packed, retired_month)
    VALUES (
      sha256(convert_to(OLD.operation_id, 'UTF8')),
      decode(OLD.request_hash || coalesce(OLD.command_hash, ''), 'hex'),
      v_month
    )
    ON CONFLICT (op_hash, retired_month) DO NOTHING;
  ELSE
    INSERT INTO log_economy.retired_operation_key(operation_id, request_hash, command_hash)
    VALUES (OLD.operation_id, OLD.request_hash, OLD.command_hash)
    ON CONFLICT (operation_id) DO NOTHING;
  END IF;
  RETURN OLD;
END $$;

CREATE OR REPLACE FUNCTION log_economy.reject_retired_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_packed BYTEA;
        v_req TEXT;
BEGIN
  SELECT packed INTO v_packed
    FROM log_economy.retired_operation_v4
   WHERE op_hash = sha256(convert_to(NEW.operation_id, 'UTF8'))
   ORDER BY retired_month DESC
   LIMIT 1;
  IF FOUND THEN
    v_req := encode(substring(v_packed from 1 for 32), 'hex');
    IF v_req IS DISTINCT FROM NEW.request_hash THEN
      RAISE EXCEPTION 'OPERATION_CONFLICT';
    END IF;
    RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;

  SELECT request_hash INTO v_req
    FROM log_economy.retired_operation_key
   WHERE operation_id = NEW.operation_id;
  IF FOUND THEN
    IF v_req IS DISTINCT FROM NEW.request_hash THEN
      RAISE EXCEPTION 'OPERATION_CONFLICT';
    END IF;
    RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION log_economy.profile_command_result(
  owner UUID, character_scope TEXT, origin TEXT, request TEXT, command JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE op TEXT; op_digest BYTEA; receipt_hash TEXT; receipt_result JSONB;
  has_receipt BOOLEAN; has_operation BOOLEAN;
  op_hash TEXT; digest TEXT; candidates UUID[]; candidate UUID;
BEGIN
  IF command IS NULL OR jsonb_typeof(command) <> 'object' OR octet_length(command::text) > 8192 THEN
    RAISE EXCEPTION 'INVALID_PROFILE_COMMAND';
  END IF;
  digest := encode(sha256(convert_to(command::text, 'UTF8')), 'hex');
  IF to_regprocedure('log_economy.resolve_owner_aliases(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT log_economy.resolve_owner_aliases($1)' INTO candidates USING owner;
  ELSE
    candidates := ARRAY[owner];
  END IF;
  FOREACH candidate IN ARRAY COALESCE(candidates, ARRAY[owner]) LOOP
    op := log_economy.profile_command_key(candidate, character_scope, origin, request);
    op_digest := sha256(convert_to(op, 'UTF8'));
    SELECT r.operation_id IS NOT NULL, r.command_hash, r.result,
           (o.operation_id IS NOT NULL OR k.operation_id IS NOT NULL OR v4.v4_hash IS NOT NULL),
           coalesce(
             o.command_hash,
             k.command_hash,
             CASE WHEN v4.packed IS NOT NULL AND octet_length(v4.packed) = 64
                  THEN encode(substring(v4.packed from 33), 'hex') END
           )
      INTO has_receipt, receipt_hash, receipt_result, has_operation, op_hash
    FROM (VALUES (op)) AS lookup(operation_id)
    LEFT JOIN log_economy.profile_receipt_decoded r USING (operation_id)
    LEFT JOIN log_economy.resource_operation o USING (operation_id)
    LEFT JOIN log_economy.retired_operation_key k USING (operation_id)
    LEFT JOIN LATERAL (
      SELECT r4.op_hash AS v4_hash, r4.packed FROM log_economy.retired_operation_v4 r4
       WHERE r4.op_hash = op_digest ORDER BY r4.retired_month DESC LIMIT 1
    ) v4 ON TRUE;
    IF has_receipt THEN
      IF receipt_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
      RETURN receipt_result;
    END IF;
    IF has_operation THEN
      IF op_hash IS NOT NULL AND op_hash <> digest THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
      RAISE EXCEPTION 'OPERATION_RECEIPT_EXPIRED';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION log_economy.profile_command_result(UUID,TEXT,TEXT,TEXT,JSONB) TO ttl_game_runtime;

-- 3. Slim resource_operation V4 (dictionary IDs + binary result_sha256 + strip boilerplate JSONB keys)
ALTER TABLE log_economy.resource_operation
  ADD COLUMN IF NOT EXISTS scope_id SMALLINT,
  ADD COLUMN IF NOT EXISTS source_id SMALLINT,
  ADD COLUMN IF NOT EXISTS result_sha256_bin BYTEA CHECK (result_sha256_bin IS NULL OR octet_length(result_sha256_bin) = 32);

CREATE OR REPLACE FUNCTION log_economy.compact_operation_v4()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE v_sha TEXT;
        v_slim JSONB;
BEGIN
  NEW.scope_id := log_economy.intern_scope(NEW.scope);
  NEW.source_id := log_economy.intern_source(NEW.source);
  IF jsonb_typeof(NEW.result) = 'object' AND (NEW.result ? 'result_sha256') THEN
    v_sha := NEW.result->>'result_sha256';
    IF v_sha ~ '^[0-9a-f]{64}$' THEN
      NEW.result_sha256_bin := decode(v_sha, 'hex');
      v_slim := NEW.result - ARRAY['source', 'request_id', 'schema_version', 'result_hash_format', 'result_sha256'];
      IF v_slim = '{"success": true}'::jsonb THEN
        NEW.result := '{"v":4}'::jsonb;
      ELSE
        NEW.result := (v_slim - 'success') || jsonb_build_object('v', 4, 'ok', COALESCE((NEW.result->>'success')::boolean, true));
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_compact_operation_v4 ON log_economy.resource_operation;
CREATE TRIGGER trg_compact_operation_v4
  BEFORE INSERT ON log_economy.resource_operation
  FOR EACH ROW EXECUTE FUNCTION log_economy.compact_operation_v4();

-- Decoded view reconstructing full operation summary for workers & auditors
CREATE OR REPLACE VIEW log_economy.v_resource_operation_decoded AS
SELECT
  o.operation_id,
  o.user_id,
  COALESCE(ds.scope, o.scope) AS scope,
  COALESCE(dsrc.source, o.source) AS source,
  o.ref_id,
  o.request_hash,
  o.command_hash,
  o.op_date,
  o.created_at,
  o.ledger_entry_count,
  COALESCE(encode(o.result_sha256_bin, 'hex'), o.result->>'result_sha256') AS result_sha256,
  CASE
    WHEN o.result_sha256_bin IS NOT NULL THEN
      (o.result - ARRAY['v', 'ok']) || jsonb_build_object(
        'source', COALESCE(dsrc.source, o.source),
        'request_id', o.ref_id,
        'success', COALESCE((o.result->>'ok')::boolean, true),
        'result_sha256', encode(o.result_sha256_bin, 'hex'),
        'schema_version', 1,
        'result_hash_format', 'postgres-jsonb-text-v1'
      )
    ELSE o.result
  END AS result_decoded
FROM log_economy.resource_operation o
LEFT JOIN log_economy.dict_scope ds ON ds.scope_id = o.scope_id
LEFT JOIN log_economy.dict_source dsrc ON dsrc.source_id = o.source_id;

GRANT SELECT ON log_economy.v_resource_operation_decoded TO ttl_game_runtime;

-- 4. Optimize resource_ledger weekly partitions (fillfactor = 95) + dictionary interning
ALTER TABLE log_economy.resource_ledger
  ADD COLUMN IF NOT EXISTS asset_code INT,
  ADD COLUMN IF NOT EXISTS rule_id SMALLINT;

CREATE OR REPLACE FUNCTION log_economy.intern_ledger_v4()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
BEGIN
  NEW.asset_code := log_economy.intern_asset(NEW.asset_type, NEW.asset_id);
  NEW.rule_id := log_economy.intern_rule(NEW.rule_version);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_intern_ledger_v4 ON log_economy.resource_ledger;
CREATE TRIGGER trg_intern_ledger_v4
  BEFORE INSERT ON log_economy.resource_ledger
  FOR EACH ROW EXECUTE FUNCTION log_economy.intern_ledger_v4();

CREATE OR REPLACE FUNCTION log_economy.ensure_week(day DATE)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, log_economy AS $$
DECLARE start_day DATE := date_trunc('week', day::timestamp)::date;
BEGIN
  IF day IS NULL OR NOT isfinite(day) THEN RAISE EXCEPTION 'INVALID_PARTITION_DATE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('resource-ledger-week:' || to_char(start_day, 'YYYY-MM-DD'), 277));
  IF EXISTS(SELECT 1 FROM log_economy.resource_retired_week WHERE week_start = start_day)
    THEN RAISE EXCEPTION 'LEDGER_WEEK_RETIRED'; END IF;
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.resource_ledger FOR VALUES FROM (%L) TO (%L) WITH (fillfactor = 95)',
    'ledger_' || to_char(start_day, 'YYYYMMDD'), start_day, start_day + 7
  );
END $$;

CREATE OR REPLACE VIEW log_economy.v_resource_ledger_decoded AS
SELECT
  l.ledger_id,
  l.operation_id,
  l.entry_no,
  l.op_date,
  l.user_id,
  l.scope,
  COALESCE(da.asset_type, l.asset_type) AS asset_type,
  COALESCE(da.asset_id, l.asset_id) AS asset_id,
  l.asset_code,
  l.delta,
  l.balance_after,
  l.created_at,
  l.export_batch_id,
  l.exported_at,
  COALESCE(dr.rule_version, l.rule_version) AS rule_version,
  l.rule_id
FROM log_economy.resource_ledger l
LEFT JOIN log_economy.dict_asset da ON da.asset_code = l.asset_code
LEFT JOIN log_economy.dict_rule dr ON dr.rule_id = l.rule_id;

GRANT SELECT ON log_economy.v_resource_ledger_decoded TO ttl_game_runtime;

-- 5. Make hydrate_match_snapshot safe even after legacy V3 pack catalog tables are dropped
CREATE OR REPLACE FUNCTION log_economy.hydrate_match_snapshot(document JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, log_economy, pg_temp AS $$
DECLARE policy JSONB; roadmap JSONB; ref TEXT; pack_digest TEXT; packed JSONB;
BEGIN
  IF document IS NULL THEN RETURN NULL; END IF;
  IF document->'snapshot_version' = '4'::jsonb THEN
    RETURN document;
  END IF;
  IF document->'snapshot_version' = '3'::jsonb AND document ? 'pack_ref' THEN
    IF to_regclass('log_economy.snapshot_pack_catalog') IS NULL THEN
      RETURN document;
    END IF;
    pack_digest := document->>'pack_ref';
    EXECUTE 'SELECT c.pack FROM log_economy.snapshot_pack_catalog c WHERE c.pack_sha256 = $1'
      INTO packed USING pack_digest;
    IF packed IS NULL THEN RETURN document; END IF;
    document := (document - 'pack_ref') || jsonb_build_object(
      'combat_rules', packed->'combat_rules',
      'wave_inputs', (packed->'wave_pack') || jsonb_build_object(
        'run_id', document->'wave_inputs'->'run_id', 'seed', document->'wave_inputs'->'seed'),
      'hero_inputs', (document->'hero_inputs') || (packed->'hero_static'),
      'reward_rules', (document->'reward_rules') || (packed->'reward_static')
    );
  END IF;
  policy := document->'settlement_inputs';
  IF document->'snapshot_version' IS DISTINCT FROM '3'::jsonb
     OR policy->'version' IS DISTINCT FROM '3'::jsonb THEN RETURN document; END IF;
  ref := policy->>'roadmap_ref';
  SELECT c.roadmap INTO roadmap FROM log_economy.roadmap_catalog c WHERE c.roadmap_sha256 = ref;
  IF roadmap IS NULL THEN RETURN document; END IF;
  RETURN jsonb_set(document, '{settlement_inputs}', (policy - 'roadmap_ref') || jsonb_build_object('version', 2, 'roadmap', roadmap));
END $$;

COMMIT;
