-- C277 P1.1. Disposable schema-only clones exclusively.
BEGIN;
CREATE TABLE log_economy.pouch_base (
    close_key text PRIMARY KEY,
    payload bytea NOT NULL,
    refs smallint NOT NULL DEFAULT 0 CHECK(refs BETWEEN 0 AND 2)
);
ALTER TABLE log_economy.profile_command_receipt
    ADD COLUMN pouch_key text REFERENCES log_economy.pouch_base(close_key);
CREATE INDEX pouch_reference ON log_economy.profile_command_receipt(pouch_key)
    WHERE pouch_key IS NOT NULL;

CREATE FUNCTION log_economy.pouch_expand(k text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE original jsonb; inventory jsonb; n int;
BEGIN
    SELECT public.pgp_sym_decrypt(payload,'c277-receipt-v1')::jsonb INTO STRICT original
    FROM log_economy.pouch_base WHERE close_key=k;
    IF jsonb_typeof(original->'inventory') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'POUCH_BASE_INVALID';
    END IF;
    IF body='{}' THEN RETURN original; END IF;
    n:=(body->>'length')::int;
    IF n IS NULL OR n<0 OR jsonb_typeof(body->'changes') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'POUCH_DELTA_INVALID';
    END IF;
    SELECT coalesce(jsonb_agg(coalesce(c.item,original->'inventory'->i) ORDER BY i),'[]')
      INTO inventory FROM generate_series(0,n-1) i
      LEFT JOIN (SELECT (v->>0)::int AS pos,v->1 AS item FROM jsonb_array_elements(body->'changes') v) c
      ON c.pos=i;
    IF jsonb_array_length(inventory)<>n OR inventory @> '[null]'::jsonb OR
       encode(sha256(convert_to(inventory::text,'UTF8')),'hex') IS DISTINCT FROM body->>'digest' THEN
        RAISE EXCEPTION 'POUCH_DELTA_MISMATCH';
    END IF;
    RETURN (body->'response')||jsonb_build_object('inventory',inventory);
END $$;

CREATE OR REPLACE VIEW log_economy.profile_receipt_decoded WITH (security_invoker=true) AS
 SELECT r.operation_id,r.command_hash, CASE
  WHEN r.pouch_key IS NOT NULL THEN log_economy.pouch_expand(r.pouch_key,
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb))
  WHEN r.mail_snapshot IS NULL THEN
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
  WHEN r.mail_resources IS NULL THEN
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
    || public.pgp_sym_decrypt(s.payload,'c277-receipt-v1')::jsonb
  ELSE
    coalesce(r.result,public.pgp_sym_decrypt(r.packed_result,'c277-receipt-v1')::jsonb)
    || jsonb_set(public.pgp_sym_decrypt(s.payload,'c277-receipt-v1')::jsonb,
                 '{profile,resources}',r.mail_resources,true)
 END AS result,r.created_at FROM log_economy.profile_command_receipt r
 LEFT JOIN log_economy.mail_receipt_snapshot s ON s.digest=r.mail_snapshot;

CREATE FUNCTION log_economy.pouch_pack() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE op record; response jsonb; prefix text; original jsonb; inv jsonb; body jsonb;
        changes jsonb; compressed bytea; candidate text;
BEGIN
    IF NEW.packed_result IS NULL THEN RETURN NEW; END IF;
    SELECT user_id,scope,ref_id INTO op FROM log_economy.resource_operation
     WHERE operation_id=NEW.operation_id AND source='combat_pouch';
    IF NOT FOUND THEN RETURN NEW; END IF;
    response:=public.pgp_sym_decrypt(NEW.packed_result,'c277-receipt-v1')::jsonb;
    inv:=response->'inventory';
    IF jsonb_typeof(inv) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
    IF response?'pouch' THEN
        prefix:=(response#>>'{pouch,mode}')||':'||(response#>>'{pouch,run_id}')||':';
        IF encode(sha256(convert_to(prefix||'reserve','UTF8')),'hex') IS DISTINCT FROM op.ref_id
            THEN RETURN NEW; END IF;
        candidate:=log_economy.profile_command_key(op.user_id,op.scope,'combat_pouch',
            encode(sha256(convert_to(prefix||'close','UTF8')),'hex'));
        INSERT INTO log_economy.pouch_base(close_key,payload) VALUES(candidate,NEW.packed_result)
            ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RETURN NEW; END IF;
        NEW.pouch_key:=candidate;
        NEW.result:='{}';
        NEW.packed_result:=NULL;
    ELSIF response->'closed'='true' THEN
        SELECT public.pgp_sym_decrypt(payload,'c277-receipt-v1')::jsonb INTO original
          FROM log_economy.pouch_base WHERE close_key=NEW.operation_id AND refs=1 FOR UPDATE;
        IF NOT FOUND THEN RETURN NEW; END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_array(pos-1,v) ORDER BY pos),'[]') INTO changes
          FROM jsonb_array_elements(inv) WITH ORDINALITY a(v,pos)
         WHERE v IS DISTINCT FROM original->'inventory'->(pos::int-1);
        body:=jsonb_build_object('response',response-'inventory','length',jsonb_array_length(inv),
               'changes',changes,'digest',encode(sha256(convert_to(inv::text,'UTF8')),'hex'));
        compressed:=public.pgp_sym_encrypt(body::text,'c277-receipt-v1',
            'compress-algo=2,compress-level=6,s2k-mode=0');
        IF octet_length(compressed)+pg_column_size(NEW.operation_id)+100>=octet_length(NEW.packed_result)
            THEN RETURN NEW; END IF;
        NEW.packed_result:=compressed;
        NEW.pouch_key:=NEW.operation_id;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION log_economy.pouch_reference_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        UPDATE log_economy.pouch_base SET refs=refs+1 WHERE close_key=NEW.pouch_key;
    ELSE
        UPDATE log_economy.pouch_base SET refs=refs-1 WHERE close_key=OLD.pouch_key;
        DELETE FROM log_economy.pouch_base WHERE close_key=OLD.pouch_key AND refs=0;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER pouch_pack AFTER INSERT ON log_economy.profile_command_receipt
    FOR EACH ROW WHEN (NEW.pouch_key IS NOT NULL) EXECUTE FUNCTION log_economy.pouch_reference_change();
CREATE TRIGGER pouch_release AFTER DELETE ON log_economy.profile_command_receipt
    FOR EACH ROW WHEN (OLD.pouch_key IS NOT NULL) EXECUTE FUNCTION log_economy.pouch_reference_change();
-- Sort after pack_receipt_insert. Disable this trigger alone to roll back new writes.
CREATE TRIGGER pouch_writer BEFORE INSERT ON log_economy.profile_command_receipt
    FOR EACH ROW EXECUTE FUNCTION log_economy.pouch_pack();
COMMIT;
