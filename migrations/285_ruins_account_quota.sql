BEGIN;

-- Existing C277 databases have the original two-mode pouch guard.
DO $ruins_pouch$
DECLARE
    guard regprocedure := to_regprocedure('log_economy.write_profile_metadata(uuid,text,jsonb,text,jsonb)');
    definition text;
    old_clause text := $old$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation')$old$;
    new_clause text := $new$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins')$new$;
    extended_clause text := $extended$COALESCE(command->>'mode','') NOT IN ('campaign','tribulation','ruins','trial_tower','thien_dao')$extended$;
BEGIN
    IF guard IS NULL THEN RETURN; END IF;
    definition := pg_get_functiondef(guard);
    IF strpos(definition, new_clause) > 0 OR strpos(definition, extended_clause) > 0 THEN RETURN; END IF;
    IF strpos(definition, old_clause) = 0 THEN
        RAISE EXCEPTION 'Unrecognized C277 combat pouch guard';
    END IF;
    EXECUTE replace(definition, old_clause, new_clause);
END;
$ruins_pouch$;

CREATE TABLE IF NOT EXISTS public.admin_ruins_config_audit (
    revision TEXT PRIMARY KEY,
    previous_revision TEXT,
    actor TEXT NOT NULL,
    previous_config JSONB,
    published_config JSONB NOT NULL,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ruins_weekly_usage (
    account_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    week_start_ms BIGINT NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND 10),
    PRIMARY KEY (account_id, week_start_ms)
);

CREATE TABLE IF NOT EXISTS public.ruins_entry_ledger (
    account_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    receipt_key TEXT NOT NULL,
    week_start_ms BIGINT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
    PRIMARY KEY (account_id, receipt_key)
);

CREATE OR REPLACE FUNCTION public.ruins_weekly_used(owner UUID, week_ms BIGINT)
RETURNS INTEGER LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $sql$
    SELECT COALESCE((SELECT attempts FROM public.ruins_weekly_usage
        WHERE account_id=owner AND week_start_ms=week_ms), 0)
$sql$;

CREATE OR REPLACE FUNCTION public.ruins_charge_weekly_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $sql$
DECLARE
    usage JSONB;
    amount INTEGER;
    week_ms BIGINT;
    current_week BIGINT;
BEGIN
    IF NEW.collection <> 'player_item_requests'
        OR NEW.key !~ '^([a-z][a-z0-9_]{0,31}:g[1-9][0-9]*:)?ruins_(start|sweep):[a-zA-Z0-9_-]{8,64}$'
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
    IF NEW.key ~ '(^|:)ruins_start:' AND amount <> 1 THEN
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

DROP TRIGGER IF EXISTS c285_ruins_weekly_receipt ON public.storage;
CREATE TRIGGER c285_ruins_weekly_receipt AFTER INSERT ON public.storage
FOR EACH ROW WHEN (NEW.collection='player_item_requests' AND NEW.value ? 'ruins_usage')
EXECUTE FUNCTION public.ruins_charge_weekly_receipt();

REVOKE ALL ON public.ruins_entry_ledger, public.ruins_weekly_usage FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.ruins_charge_weekly_receipt() FROM PUBLIC;
COMMIT;
