BEGIN;
LOCK TABLE remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  active remote_config_releases%ROWTYPE;
  prices constant jsonb := '[22,30,40,50,75]';
  materials jsonb;
  filtered jsonb;
BEGIN
  SELECT * INTO STRICT active FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
  SELECT value #> '{talisman_system,store,materials}' INTO STRICT materials
    FROM game_config WHERE key='progression' FOR UPDATE;
  SELECT jsonb_agg(item ORDER BY ord) INTO filtered
    FROM jsonb_array_elements(materials) WITH ORDINALITY AS t(item,ord)
    WHERE (item->>'item_id'='energy_elixir' AND item->>'currency' IN ('gold','gems')) IS NOT TRUE;
  IF filtered IS NULL OR active.snapshot #> '{system,stamina_purchase_prices}' IS NULL THEN
    RAISE EXCEPTION 'Expected store and stamina settings';
  END IF;
  IF filtered <> materials THEN
    UPDATE game_config SET value=jsonb_set(value,'{talisman_system,store,materials}',filtered),
      updated_at=now() WHERE key='progression';
  END IF;
  UPDATE remote_config_settings SET value=prices::text,updated_at=now(),updated_by='migration_363',
    description=replace(description,'30' || chr(8594) || '70','22' || chr(8594) || '75')
    WHERE module='system' AND key='stamina_purchase_prices' AND is_active AND value::jsonb<>prices;
  IF NOT EXISTS (SELECT 1 FROM remote_config_settings WHERE module='system'
    AND key='stamina_purchase_prices' AND is_active AND value::jsonb=prices) THEN
    RAISE EXCEPTION 'Missing active stamina price setting';
  END IF;
  IF active.snapshot #> '{system,stamina_purchase_prices}' <> prices THEN
    INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
    VALUES(active.config_version+1,jsonb_set(active.snapshot,'{system,stamina_purchase_prices}',prices),
      active.min_app_version,active.latest_app_version,active.store_url,'migration_363');
  END IF;
END $$;
COMMIT;
