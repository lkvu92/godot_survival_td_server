BEGIN;

-- Count new manual victories and keep legacy admission receipts replayable.
CREATE OR REPLACE FUNCTION public.ruins_charge_weekly_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $sql$
DECLARE
    usage JSONB;
    amount INTEGER;
    week_ms BIGINT;
    current_week BIGINT;
BEGIN
    IF NEW.collection <> 'player_item_requests'
        OR NEW.key !~ '^([a-z][a-z0-9_]{0,31}:g[1-9][0-9]*:)?ruins_(start|sweep|finish):[a-zA-Z0-9_-]{8,64}$'
        OR NOT (NEW.value ? 'ruins_usage') THEN
        RETURN NEW;
    END IF;
    usage := NEW.value->'ruins_usage';
    IF jsonb_typeof(usage->'week_start_ms') IS DISTINCT FROM 'number'
        OR jsonb_typeof(usage->'quantity') IS DISTINCT FROM 'number'
        OR usage->>'quantity' !~ '^([1-9]|10)$'
        OR usage->>'week_start_ms' !~ '^[0-9]{1,15}$' THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;
    week_ms := (usage->>'week_start_ms')::BIGINT;
    amount := (usage->>'quantity')::INTEGER;
    IF (NEW.key ~ '(^|:)ruins_(start|finish):' AND amount <> 1)
        OR (NEW.key ~ '(^|:)ruins_finish:'
            AND NEW.value->'response'->>'result' IS DISTINCT FROM 'win') THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.value->'asset_changes') AS change
        WHERE change->>'type'='item' AND change->>'id'='ruins_sweep_ticket'
        AND change->'delta'=to_jsonb(-amount)) THEN
        RAISE EXCEPTION 'RUINS_USAGE_INVALID';
    END IF;

    -- Archive restoration and retries may reproduce an already-counted receipt.
    INSERT INTO public.ruins_entry_ledger(account_id,receipt_key,week_start_ms,quantity)
    VALUES (NEW.user_id,NEW.key,week_ms,amount)
    ON CONFLICT (account_id,receipt_key) DO NOTHING;
    IF NOT FOUND THEN
        IF NOT EXISTS(SELECT 1 FROM public.ruins_entry_ledger WHERE account_id=NEW.user_id
            AND receipt_key=NEW.key AND week_start_ms=week_ms AND quantity=amount) THEN
            RAISE EXCEPTION 'RUINS_USAGE_CONFLICT';
        END IF;
        RETURN NEW;
    END IF;

    current_week := (extract(epoch FROM date_trunc('week', clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AT TIME ZONE 'Asia/Ho_Chi_Minh') * 1000)::BIGINT;
    IF week_ms <> current_week THEN
        RAISE EXCEPTION 'RUINS_WEEK_CHANGED';
    END IF;
    INSERT INTO public.ruins_weekly_usage(account_id,week_start_ms,attempts)
    VALUES (NEW.user_id,week_ms,amount)
    ON CONFLICT (account_id,week_start_ms) DO UPDATE
        SET attempts=ruins_weekly_usage.attempts+EXCLUDED.attempts
        WHERE ruins_weekly_usage.attempts+EXCLUDED.attempts <= 10;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RUINS_WEEKLY_LIMIT';
    END IF;
    RETURN NEW;
END
$sql$;

COMMIT;
