-- Requires 277_economy.sql. Additive foundation; no session rewrites or GC.
BEGIN;
CREATE TABLE IF NOT EXISTS log_economy.roadmap_catalog (
 roadmap_sha256 TEXT PRIMARY KEY,
 roadmap JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 CHECK(roadmap_sha256=encode(sha256(convert_to(roadmap::text,'UTF8')),'hex')),
 CHECK(jsonb_typeof(roadmap)='object' AND octet_length(roadmap::text)<=196608),
 CHECK(roadmap->'version'='1'::jsonb),
 CHECK(jsonb_typeof(roadmap->'arcs')='array'
   AND jsonb_typeof(roadmap->'stages')='array'
   AND jsonb_typeof(roadmap->'levels')='array'),
 CHECK(roadmap ?& ARRAY['version','arcs','stages','levels']
   AND roadmap-ARRAY['version','arcs','stages','levels']='{}'::jsonb),
 CHECK(jsonb_array_length(roadmap->'arcs') BETWEEN 1 AND 128
   AND jsonb_array_length(roadmap->'stages') BETWEEN 1 AND 2048
   AND jsonb_array_length(roadmap->'levels')<=6144)
);
CREATE OR REPLACE FUNCTION log_economy.reject_roadmap_catalog_mutation()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
BEGIN
 RAISE EXCEPTION 'IMMUTABLE_ROADMAP_CATALOG';
END $$;
DROP TRIGGER IF EXISTS roadmap_catalog_immutable ON log_economy.roadmap_catalog;
CREATE TRIGGER roadmap_catalog_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
 ON log_economy.roadmap_catalog FOR EACH STATEMENT
 EXECUTE FUNCTION log_economy.reject_roadmap_catalog_mutation();

CREATE OR REPLACE FUNCTION log_economy.register_roadmap_catalog(document JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_ROADMAP_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 INSERT INTO log_economy.roadmap_catalog(roadmap_sha256,roadmap)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT roadmap INTO stored FROM log_economy.roadmap_catalog WHERE roadmap_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'ROADMAP_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;
REVOKE ALL ON TABLE log_economy.roadmap_catalog FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.register_roadmap_catalog(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.reject_roadmap_catalog_mutation() FROM PUBLIC;
COMMIT;
