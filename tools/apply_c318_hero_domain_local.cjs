"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const rootDir = path.resolve(__dirname, "../..");
const dataDir = path.join(rootDir, "server", "data");

function readJson(file) {
	return JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8"));
}

function sqlLit(str) {
	return "'" + String(str).replace(/'/g, "''") + "'";
}

function sqlJsonb(obj) {
	return sqlLit(JSON.stringify(obj)) + "::jsonb";
}

const heroDomains = readJson("hero_domains.json");
const itemsArr = readJson("items.json");
const progression = readJson("progression.json");
const featureUnlocks = readJson("feature_unlocks.json");
const thienDao = readJson("thien_dao.json");
const c301 = readJson("c301_thien_ma_authoring.json");

const targetItems = itemsArr.filter((i) => i.id === "domain_stone" || i.id === "domain_enhance_charm");
if (targetItems.length !== 2) {
	throw new Error("Expected domain_stone and domain_enhance_charm in server/data/items.json");
}

const stmts = [];
stmts.push("BEGIN;");

stmts.push(`CREATE TABLE IF NOT EXISTS game_hero_domain_config (
	id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
	unlock_user_level INT NOT NULL DEFAULT 70 CHECK (unlock_user_level BETWEEN 1 AND 500),
	unlock_hero_level INT NOT NULL DEFAULT 70 CHECK (unlock_hero_level BETWEEN 1 AND 500),
	max_level INT NOT NULL DEFAULT 30 CHECK (max_level BETWEEN 1 AND 100),
	stone_item_id TEXT NOT NULL DEFAULT 'domain_stone',
	charm_item_id TEXT NOT NULL DEFAULT 'domain_enhance_charm',
	charm_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (charm_multiplier >= 1.0 AND charm_multiplier <= 10.0),
	pulse_interval_sec DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (pulse_interval_sec >= 0.2 AND pulse_interval_sec <= 10.0),
	version INT NOT NULL DEFAULT 1,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`);

stmts.push(`CREATE TABLE IF NOT EXISTS game_hero_domain_levels (
	level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 100),
	tier INT NOT NULL CHECK (tier BETWEEN 1 AND 10),
	stone_cost INT NOT NULL CHECK (stone_cost >= 0),
	gold_cost BIGINT NOT NULL CHECK (gold_cost >= 0),
	base_rate_pct DOUBLE PRECISION NOT NULL CHECK (base_rate_pct > 0 AND base_rate_pct <= 100),
	pity_step_pct DOUBLE PRECISION NOT NULL CHECK (pity_step_pct >= 0 AND pity_step_pct <= 100),
	radius_px INT NOT NULL CHECK (radius_px BETWEEN 60 AND 1200),
	domain_amp_pct DOUBLE PRECISION NOT NULL CHECK (domain_amp_pct >= 0 AND domain_amp_pct <= 500),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`);

stmts.push(`CREATE TABLE IF NOT EXISTS game_hero_domain_kits (
	hero_id TEXT PRIMARY KEY,
	domain_id TEXT NOT NULL,
	display_name TEXT NOT NULL,
	element TEXT NOT NULL CHECK (element IN ('water','fire','earth','wood','metal')),
	description TEXT NOT NULL DEFAULT '',
	self_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
	tier_effects JSONB NOT NULL DEFAULT '{}'::jsonb,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`);

stmts.push(`CREATE TABLE IF NOT EXISTS player_hero_domains (
	user_id TEXT NOT NULL,
	hero_id TEXT NOT NULL,
	level INT NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 100),
	fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
	attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
	unlocked_at TIMESTAMPTZ,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (user_id, hero_id)
);`);

stmts.push(`CREATE TABLE IF NOT EXISTS player_hero_domain_mutations (
	user_id TEXT NOT NULL,
	client_mutation_id TEXT NOT NULL,
	response JSONB NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (user_id, client_mutation_id)
);`);

stmts.push(`CREATE TABLE IF NOT EXISTS hero_domain_admin_audit (
	id BIGSERIAL PRIMARY KEY,
	actor TEXT NOT NULL,
	action TEXT NOT NULL,
	revision TEXT NOT NULL DEFAULT '',
	details JSONB NOT NULL DEFAULT '{}'::jsonb,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`);

stmts.push(`DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON
			game_hero_domain_config,
			game_hero_domain_levels,
			game_hero_domain_kits,
			player_hero_domains,
			player_hero_domain_mutations,
			hero_domain_admin_audit
		TO ttl_game_runtime;
		GRANT USAGE, SELECT ON SEQUENCE hero_domain_admin_audit_id_seq TO ttl_game_runtime;
	END IF;
	IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'bump_static_catalog_version') THEN
		IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_cfg') THEN
			CREATE TRIGGER c277_bump_static_catalog_version_hd_cfg
			AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_config
			FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
		END IF;
		IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_lvl') THEN
			CREATE TRIGGER c277_bump_static_catalog_version_hd_lvl
			AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_levels
			FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
		END IF;
		IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'c277_bump_static_catalog_version_hd_kit') THEN
			CREATE TRIGGER c277_bump_static_catalog_version_hd_kit
			AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON game_hero_domain_kits
			FOR EACH STATEMENT EXECUTE FUNCTION bump_static_catalog_version();
		END IF;
	END IF;
END $$;`);

for (const it of targetItems) {
	stmts.push(`INSERT INTO game_items (id, display_name, description, category, rarity, icon_id, stackable, max_stack, sort_order, expires_after_hours, tags, attributes, active, updated_at)
	VALUES (${sqlLit(it.id)}, ${sqlLit(it.display_name)}, ${sqlLit(it.description || "")}, ${sqlLit(it.category || "material")}, ${sqlLit(it.rarity || "common")}, ${sqlLit(it.icon_id || it.id)}, ${it.stackable !== false}, ${Number(it.max_stack || 999999)}, ${Number(it.order || 0)}, ${Number(it.expires_after_hours || 0)}, ${sqlJsonb(it.tags || [])}, ${sqlJsonb(it.attributes || {})}, true, NOW())
	ON CONFLICT (id) DO UPDATE SET
		display_name = EXCLUDED.display_name,
		description = EXCLUDED.description,
		category = EXCLUDED.category,
		rarity = EXCLUDED.rarity,
		icon_id = EXCLUDED.icon_id,
		stackable = EXCLUDED.stackable,
		max_stack = EXCLUDED.max_stack,
		sort_order = EXCLUDED.sort_order,
		tags = EXCLUDED.tags,
		attributes = EXCLUDED.attributes,
		active = true,
		updated_at = NOW();`);
}

const cfg = heroDomains.config;
stmts.push(`INSERT INTO game_hero_domain_config (id, unlock_user_level, unlock_hero_level, max_level, stone_item_id, charm_item_id, charm_multiplier, pulse_interval_sec, version, updated_at)
VALUES ('default', ${cfg.unlock_user_level}, ${cfg.unlock_hero_level}, ${cfg.max_level}, ${sqlLit(cfg.stone_item_id)}, ${sqlLit(cfg.charm_item_id)}, ${cfg.charm_multiplier}, ${cfg.pulse_interval_sec}, ${cfg.version}, NOW())
ON CONFLICT (id) DO UPDATE SET
	unlock_user_level = EXCLUDED.unlock_user_level,
	unlock_hero_level = EXCLUDED.unlock_hero_level,
	max_level = EXCLUDED.max_level,
	stone_item_id = EXCLUDED.stone_item_id,
	charm_item_id = EXCLUDED.charm_item_id,
	charm_multiplier = EXCLUDED.charm_multiplier,
	pulse_interval_sec = EXCLUDED.pulse_interval_sec,
	updated_at = NOW();`);

for (const row of heroDomains.levels) {
	stmts.push(`INSERT INTO game_hero_domain_levels (level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at)
	VALUES (${row.level}, ${row.tier}, ${row.stone_cost}, ${row.gold_cost}, ${row.base_rate_pct}, ${row.pity_step_pct}, ${row.radius_px}, ${row.domain_amp_pct}, NOW())
	ON CONFLICT (level) DO UPDATE SET
		tier = EXCLUDED.tier,
		stone_cost = EXCLUDED.stone_cost,
		gold_cost = EXCLUDED.gold_cost,
		base_rate_pct = EXCLUDED.base_rate_pct,
		pity_step_pct = EXCLUDED.pity_step_pct,
		radius_px = EXCLUDED.radius_px,
		domain_amp_pct = EXCLUDED.domain_amp_pct,
		updated_at = NOW();`);
}

for (const kit of heroDomains.kits) {
	stmts.push(`INSERT INTO game_hero_domain_kits (hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at)
	VALUES (${sqlLit(kit.hero_id)}, ${sqlLit(kit.domain_id)}, ${sqlLit(kit.display_name)}, ${sqlLit(kit.element)}, ${sqlLit(kit.description || "")}, ${sqlJsonb(kit.self_stats)}, ${sqlJsonb(kit.tier_effects)}, NOW())
	ON CONFLICT (hero_id) DO UPDATE SET
		domain_id = EXCLUDED.domain_id,
		display_name = EXCLUDED.display_name,
		element = EXCLUDED.element,
		description = EXCLUDED.description,
		self_stats = EXCLUDED.self_stats,
		tier_effects = EXCLUDED.tier_effects,
		updated_at = NOW();`);
}

// Update game_config: progression + feature_unlocks
stmts.push(`INSERT INTO game_config (key, value, updated_at)
VALUES ('feature_unlocks', ${sqlJsonb(featureUnlocks)}, NOW())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();`);

// Update remote_config_settings (system.feature_unlocks) & publish remote_config_releases bump if domain is missing/outdated
const domainFeatureDef = featureUnlocks.features && featureUnlocks.features.domain;
if (!domainFeatureDef) {
	throw new Error("Missing features.domain in server/data/feature_unlocks.json");
}
stmts.push(`INSERT INTO remote_config_settings (module, key, value_type, value, description, is_active, updated_by)
VALUES ('system', 'feature_unlocks', 'json', ${sqlLit(JSON.stringify(featureUnlocks))}, 'C318 feature unlocks (+domain Lv.70)', TRUE, 'local:C318')
ON CONFLICT (module, key) DO UPDATE SET
	value = (
		jsonb_set(
			COALESCE(NULLIF(remote_config_settings.value, '')::jsonb, ${sqlJsonb(featureUnlocks)}),
			'{features,domain}',
			${sqlJsonb(domainFeatureDef)},
			true
		)
	)::text,
	value_type = 'json',
	is_active = TRUE,
	updated_at = NOW(),
	updated_by = 'local:C318';`);

stmts.push(`LOCK TABLE remote_config_releases IN EXCLUSIVE MODE;`);
stmts.push(`INSERT INTO remote_config_releases (config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
SELECT
	config_version + 1,
	jsonb_set(snapshot, '{system,feature_unlocks,features,domain}', ${sqlJsonb(domainFeatureDef)}, true),
	min_app_version,
	latest_app_version,
	store_url,
	'local:C318'
FROM remote_config_releases
WHERE config_version = (SELECT MAX(config_version) FROM remote_config_releases);`);

const charmOffers = (progression.talisman_system?.store?.materials || []).filter(
	(m) => m.item_id === "domain_enhance_charm"
);
stmts.push(`UPDATE game_config SET
	value = jsonb_set(
		jsonb_set(
			value,
			'{hero_domains}',
			${sqlJsonb(heroDomains)},
			true
		),
		'{talisman_system,store,materials}',
		COALESCE((
			SELECT jsonb_agg(elem) FROM jsonb_array_elements(COALESCE(value#>'{talisman_system,store,materials}', '[]'::jsonb)) elem
			WHERE elem->>'item_id' <> 'domain_enhance_charm'
		), '[]'::jsonb) || ${sqlJsonb(charmOffers)},
		true
	),
	updated_at = NOW()
WHERE key = 'progression';`);

// Update game_content_configs: thien_dao
stmts.push(`INSERT INTO game_content_configs (id, payload, active, updated_at)
VALUES ('thien_dao', ${sqlJsonb(thienDao)}, true, NOW())
ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, active = true, updated_at = NOW();`);

// Update Arc 9-10 game_stage_levels loot_table & boss_loot_table
const arc910 = (c301.stage_levels || []).filter((r) => /^stage_(9|10)_/.test(r.stage_id));
for (const sl of arc910) {
	stmts.push(`UPDATE game_stage_levels SET
		loot_table = ${sqlJsonb(sl.loot_table || [])},
		boss_loot_table = ${sqlJsonb(sl.boss_loot_table || [])},
		updated_at = NOW()
	WHERE stage_id = ${sqlLit(sl.stage_id)} AND level_id = ${sqlLit(sl.level_id)};`);
}

stmts.push("COMMIT;");
stmts.push(`SELECT
	(SELECT count(*) FROM game_hero_domain_config) AS hd_cfg,
	(SELECT count(*) FROM game_hero_domain_levels) AS hd_levels,
	(SELECT count(*) FROM game_hero_domain_kits) AS hd_kits,
	(SELECT count(*) FROM game_items WHERE id IN ('domain_stone','domain_enhance_charm')) AS hd_items,
	(SELECT count(*) FROM game_stage_levels WHERE stage_id ~ '^stage_(9|10)_' AND loot_table::text LIKE '%domain_stone%') AS arc910_drops;`);

const sql = stmts.join("\n");
const out = execFileSync(
	"docker",
	["exec", "-i", "ttl-data-dev-postgres-1", "psql", "-U", "nakama", "-d", "nakama", "-v", "ON_ERROR_STOP=1"],
	{ input: sql, encoding: "utf8" }
);
console.log(out);
