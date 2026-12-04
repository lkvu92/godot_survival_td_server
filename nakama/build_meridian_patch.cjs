// Generates idempotent PostgreSQL migration server/migrations/286_meridian_system.sql
// from server/data/meridian.json and server/data/feature_unlocks.json.
const fs = require("fs");
const path = require("path");

const dataDir = path.resolve(__dirname, "..", "data");
const outDir = path.resolve(__dirname, "..", "migrations");
fs.mkdirSync(outDir, { recursive: true });

const meridian = JSON.parse(fs.readFileSync(path.join(dataDir, "meridian.json"), "utf8"));
const featureUnlocks = JSON.parse(fs.readFileSync(path.join(dataDir, "feature_unlocks.json"), "utf8"));
const meridianFeature = featureUnlocks.features.meridian;

const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const lines = [
  "-- C286: Khai Khiếu (Chu Thiên Tinh Đồ) schema, seed & feature_unlocks patch",
  "BEGIN;",
  "",
  `CREATE TABLE IF NOT EXISTS game_meridian_config (
  id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  unlock_level INT NOT NULL DEFAULT 5 CHECK (unlock_level BETWEEN 1 AND 500),
  material_item_id TEXT NOT NULL DEFAULT 'aperture_stone',
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE TABLE IF NOT EXISTS game_meridian_constellations (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  primary_stat TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon_key TEXT NOT NULL DEFAULT '',
  label_key TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE TABLE IF NOT EXISTS game_meridian_nodes (
  id TEXT PRIMARY KEY,
  constellation_id TEXT NOT NULL,
  parent_id TEXT,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('root', 'main', 'branch', 'terminal')),
  tier INT NOT NULL DEFAULT 0,
  cost_tier INT NOT NULL DEFAULT 0,
  stone_cost INT NOT NULL DEFAULT 0 CHECK (stone_cost >= 0),
  gold_cost BIGINT NOT NULL DEFAULT 0 CHECK (gold_cost >= 0),
  base_success_rate DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (base_success_rate > 0 AND base_success_rate <= 1.0),
  pity_step DOUBLE PRECISION NOT NULL DEFAULT 0.0 CHECK (pity_step >= 0 AND pity_step <= 1.0),
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  pos_x DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  pos_y DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  order_index INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE TABLE IF NOT EXISTS player_meridian_nodes (
  user_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  unlocked BOOLEAN NOT NULL DEFAULT FALSE,
  fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  unlocked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, node_id)
);`,
  `CREATE TABLE IF NOT EXISTS player_meridian_mutations (
  user_id TEXT NOT NULL,
  client_mutation_id TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, client_mutation_id)
);`,
  `CREATE TABLE IF NOT EXISTS meridian_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  "",
  `INSERT INTO game_meridian_config (id, unlock_level, material_item_id, version, updated_at)
VALUES ('default', ${Number(meridian.config.unlock_level)}, ${lit(meridian.config.material_item_id)}, ${Number(meridian.config.version || 1)}, NOW())
ON CONFLICT (id) DO NOTHING;`,
  "",
];

for (const c of meridian.constellations) {
  lines.push(
    `INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES (${lit(c.id)}, ${lit(c.display_name)}, ${lit(c.primary_stat)}, ${lit(c.description)}, ${lit(c.icon_key)}, ${lit(c.label_key)}, ${Number(c.order)}, ${c.enabled ? "TRUE" : "FALSE"}, NOW())
ON CONFLICT (id) DO NOTHING;`
  );
}

lines.push("");

for (const n of meridian.nodes) {
  const parentSql = n.parent_id ? lit(n.parent_id) : "NULL";
  lines.push(
    `INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES (${lit(n.id)}, ${lit(n.constellation_id)}, ${parentSql}, ${lit(n.display_name)}, ${lit(n.role)}, ${Number(n.tier)}, ${Number(n.cost_tier)}, ${Number(n.stone_cost)}, ${Number(n.gold_cost || 0)}, ${Number(n.base_success_rate)}, ${Number(n.pity_step)}, ${lit(JSON.stringify(n.stats))}::jsonb, ${Number(n.pos_x)}, ${Number(n.pos_y)}, ${Number(n.order_index)}, NOW())
ON CONFLICT (id) DO NOTHING;`
  );
}

if (meridianFeature) {
  lines.push("");
  lines.push(`DO $patch$
BEGIN
  IF EXISTS (SELECT 1 FROM remote_config_settings WHERE module = 'system' AND key = 'feature_unlocks') THEN
    UPDATE remote_config_settings
    SET value = jsonb_set(
      value::jsonb,
      '{features,meridian}',
      COALESCE(value::jsonb #> '{features,meridian}', ${lit(JSON.stringify(meridianFeature))}::jsonb),
      TRUE
    )::text,
    updated_at = NOW()
    WHERE module = 'system' AND key = 'feature_unlocks';
  END IF;

  IF to_regclass('remote_config_releases') IS NOT NULL THEN
    UPDATE remote_config_releases
    SET snapshot = jsonb_set(
      snapshot,
      '{system,feature_unlocks,features,meridian}',
      COALESCE(snapshot #> '{system,feature_unlocks,features,meridian}', ${lit(JSON.stringify(meridianFeature))}::jsonb),
      TRUE
    )
    WHERE config_version = (SELECT MAX(config_version) FROM remote_config_releases)
      AND (snapshot #> '{system,feature_unlocks,features}') IS NOT NULL;
  END IF;
END $patch$;`);
}

lines.push("", `DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      game_meridian_config,
      game_meridian_constellations,
      game_meridian_nodes,
      player_meridian_nodes,
      player_meridian_mutations,
      meridian_admin_audit
    TO ttl_game_runtime;
    GRANT USAGE, SELECT ON SEQUENCE meridian_admin_audit_id_seq TO ttl_game_runtime;
  END IF;
END $$;`);

lines.push("", "COMMIT;", "");

const outPath = path.join(outDir, "286_meridian_system.sql");
fs.writeFileSync(outPath, lines.join("\n"), "utf8");
console.log("Generated", outPath, "nodes:", meridian.nodes.length);
