-- Use only the published target catalog. Never copy player checkpoint policies.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
DO $warm$
DECLARE doc JSONB; digest TEXT; stored JSONB;
BEGIN
 SELECT coalesce(jsonb_object_agg(id,to_jsonb(c)-'created_at'),'{}'::jsonb)
 INTO doc FROM public.game_cards c;
 IF doc='{}'::jsonb OR octet_length(doc::text)>262144 THEN
    RAISE EXCEPTION 'INVALID_CHECKPOINT_CARD_CATALOG';
 END IF;
 digest:=encode(sha256(convert_to(doc::text,'UTF8')),'hex');
 INSERT INTO log_economy.checkpoint_card_catalog(sha256,cards) VALUES(digest,doc)
 ON CONFLICT DO NOTHING;
 SELECT cards INTO stored FROM log_economy.checkpoint_card_catalog WHERE sha256=digest;
 IF stored IS DISTINCT FROM doc THEN RAISE EXCEPTION 'CHECKPOINT_CARD_CONFLICT'; END IF;
END $warm$;
COMMIT;
