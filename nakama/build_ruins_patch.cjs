// Generates an additive upgrade for an already seeded database.
const fs = require("node:fs");
const path = require("node:path");

const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "../data", name + ".json"), "utf8"));
const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const itemIds = ["ruins_sweep_ticket", "aperture_stone"];
const items = read("items").filter((item) => itemIds.includes(item.id));
const offers = read("progression").talisman_system.store.materials.filter((offer) => offer.item_id === itemIds[0]);
const feature = read("feature_unlocks").features.ruins;
const ads = read("rewarded_ads");
if (items.length !== 2 || offers.length !== 2 || !feature || !ads.placements.ruins_ticket_ad)
  throw Error("Incomplete Di tích seed data");

const insertItems = items.map((item) => {
  const values = [item.id, item.display_name, item.description, item.category, item.rarity, item.icon_id].map(quote);
  values.push(item.stackable ? "TRUE" : "FALSE", item.max_stack, item.order, item.expires_after_hours, json(item.tags), json(item.attributes));
  return "(" + values.join(", ") + ")";
}).join(",\n");

process.stdout.write(`BEGIN;
LOCK TABLE game_config, remote_config_settings IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO game_items
  (id, display_name, description, category, rarity, icon_id, stackable, max_stack, sort_order, expires_after_hours, tags, attributes)
VALUES ${insertItems}
ON CONFLICT (id) DO NOTHING;

INSERT INTO game_content_configs (id, payload, active)
VALUES ('ruins', ${json(read("ruins"))}, TRUE)
ON CONFLICT (id) DO NOTHING;

DO $ruins$
DECLARE
  store jsonb;
  config jsonb;
BEGIN
  SELECT value #> '{talisman_system,store,materials}' INTO store FROM game_config WHERE key='progression';
  IF jsonb_typeof(store) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Valid progression store is required';
  END IF;
  UPDATE game_config
    SET value=jsonb_set(value,'{talisman_system,store,materials}',store || additions.offers), updated_at=NOW()
    FROM (SELECT jsonb_agg(incoming.offer) AS offers FROM jsonb_array_elements(${json(offers)}) AS incoming(offer)
          WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(store) AS current(offer)
                            WHERE current.offer->>'item_id'=incoming.offer->>'item_id'
                              AND current.offer->>'currency'=incoming.offer->>'currency')) AS additions
    WHERE key='progression' AND additions.offers IS NOT NULL;

  SELECT value::jsonb INTO config FROM remote_config_settings WHERE module='system' AND key='feature_unlocks';
  IF jsonb_typeof(config->'features') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Valid feature unlock configuration is required';
  END IF;
  IF NOT (config->'features' ? 'ruins') THEN
    UPDATE remote_config_settings SET value=jsonb_set(config,'{features,ruins}',${json(feature)})::text, updated_at=NOW()
    WHERE module='system' AND key='feature_unlocks';
  END IF;

  SELECT value::jsonb INTO config FROM remote_config_settings WHERE module='system' AND key='rewarded_ads';
  IF NOT FOUND THEN
    SELECT payload INTO config FROM game_content_configs WHERE id='rewarded_ads' AND active;
  END IF;
  IF config->>'schema_version' IS DISTINCT FROM '2' OR jsonb_typeof(config->'placements') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Rewarded ads schema v2 is required';
  END IF;
  IF NOT (config->'placements' ? 'ruins_ticket_ad') THEN
    config := jsonb_set(config,'{placements,ruins_ticket_ad}',${json(ads.placements.ruins_ticket_ad)});
  END IF;
  INSERT INTO remote_config_settings(module,key,value_type,value,description,is_active)
    VALUES('system','rewarded_ads','json',config::text,'Rewarded placements',TRUE)
    ON CONFLICT(module,key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()
    WHERE remote_config_settings.value::jsonb IS DISTINCT FROM EXCLUDED.value::jsonb;
END;
$ruins$;

COMMIT;
`);
