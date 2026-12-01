-- Requires 277_economy.sql. Additive immutable content-addressed catalog for static campaign snapshot packs.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.snapshot_pack_catalog (
 pack_sha256 TEXT PRIMARY KEY,
 pack JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 CHECK(pack_sha256=encode(sha256(convert_to(pack::text,'UTF8')),'hex')),
 CHECK(jsonb_typeof(pack)='object' AND octet_length(pack::text)<=1048576),
 CHECK(pack->'version'='1'::jsonb),
 CHECK(pack ?& ARRAY['version','wave_pack','combat_rules','hero_static','reward_static']
   AND pack-ARRAY['version','wave_pack','combat_rules','hero_static','reward_static']='{}'::jsonb),
 CHECK(jsonb_typeof(pack->'wave_pack')='object'
   AND jsonb_typeof(pack->'combat_rules')='object'
   AND jsonb_typeof(pack->'hero_static')='object'
   AND jsonb_typeof(pack->'reward_static')='object')
);
CREATE OR REPLACE FUNCTION log_economy.reject_snapshot_pack_catalog_mutation()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
BEGIN
 RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT_PACK_CATALOG';
END $$;
DROP TRIGGER IF EXISTS snapshot_pack_catalog_immutable ON log_economy.snapshot_pack_catalog;
CREATE TRIGGER snapshot_pack_catalog_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
 ON log_economy.snapshot_pack_catalog FOR EACH STATEMENT
 EXECUTE FUNCTION log_economy.reject_snapshot_pack_catalog_mutation();

CREATE OR REPLACE FUNCTION log_economy.register_snapshot_pack_catalog(document JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_SNAPSHOT_PACK_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.snapshot_pack_catalog(pack_sha256,pack)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT pack INTO stored FROM log_economy.snapshot_pack_catalog WHERE pack_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'SNAPSHOT_PACK_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;
REVOKE ALL ON TABLE log_economy.snapshot_pack_catalog FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.register_snapshot_pack_catalog(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.reject_snapshot_pack_catalog_mutation() FROM PUBLIC;
COMMIT;
