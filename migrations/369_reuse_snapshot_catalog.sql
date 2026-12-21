BEGIN;
SET LOCAL lock_timeout='3s';

-- Only immutable catalogs. Preserve the constraint-checked insert and the post-conflict
-- comparison when a digest is absent, including concurrent publication.
CREATE OR REPLACE FUNCTION log_economy.register_snapshot_pack_catalog(document JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_SNAPSHOT_PACK_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 IF current_setting('c277.reuse_snapshot_catalog',true)='on' THEN
  SELECT pack INTO stored FROM log_economy.snapshot_pack_catalog WHERE pack_sha256=digest;
  IF FOUND THEN
   IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'SNAPSHOT_PACK_CATALOG_CONFLICT'; END IF;
   RETURN digest;
  END IF;
 END IF;
 INSERT INTO log_economy.snapshot_pack_catalog(pack_sha256,pack)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT pack INTO stored FROM log_economy.snapshot_pack_catalog WHERE pack_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'SNAPSHOT_PACK_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;

CREATE OR REPLACE FUNCTION log_economy.register_roadmap_catalog(document JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,log_economy AS $$
DECLARE digest TEXT; stored JSONB;
BEGIN
 IF document IS NULL THEN RAISE EXCEPTION 'INVALID_ROADMAP_CATALOG'; END IF;
 digest:=encode(sha256(convert_to(document::text,'UTF8')),'hex');
 IF current_setting('c277.reuse_snapshot_catalog',true)='on' THEN
  SELECT roadmap INTO stored FROM log_economy.roadmap_catalog WHERE roadmap_sha256=digest;
  IF FOUND THEN
   IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'ROADMAP_CATALOG_CONFLICT'; END IF;
   RETURN digest;
  END IF;
 END IF;
 INSERT INTO log_economy.roadmap_catalog(roadmap_sha256,roadmap)
 VALUES(digest,document) ON CONFLICT DO NOTHING;
 SELECT roadmap INTO stored FROM log_economy.roadmap_catalog WHERE roadmap_sha256=digest;
 IF stored IS DISTINCT FROM document THEN RAISE EXCEPTION 'ROADMAP_CATALOG_CONFLICT'; END IF;
 RETURN digest;
END $$;

REVOKE ALL ON FUNCTION log_economy.register_snapshot_pack_catalog(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_economy.register_roadmap_catalog(JSONB) FROM PUBLIC;
COMMIT;
