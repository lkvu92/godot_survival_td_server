-- Run alongside the C365 runtime. Never rewrite player balances.
BEGIN;
DO $$
BEGIN
  UPDATE public.game_content_configs
     SET payload=jsonb_set(payload,'{daily_tickets}','2'::jsonb), updated_at=now()
   WHERE id='trial_tower' AND payload @> '{"daily_tickets":5,"ticket_cap":20}'::jsonb;
  IF NOT EXISTS (SELECT 1 FROM public.game_content_configs WHERE id='trial_tower'
      AND payload @> '{"daily_tickets":2,"ticket_cap":20}'::jsonb) THEN
    RAISE EXCEPTION 'Missing or unexpected Trial Tower configuration';
  END IF;
END $$;
COMMIT;
