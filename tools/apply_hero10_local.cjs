'use strict';
// Atomic local sync + publish (remote_config_releases + Content Release V4 + i18n + lore) + Nakama cluster restart for Hero 10 (Bach Thanh).
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');

const PG_CONTAINER = 'ttl-data-dev-postgres-1';
const NAKAMA_CONTAINERS = ['ttl-sv1-nakama-1', 'ttl-sv2-nakama-1'];
const SKILL_IDS = ['hero_10_skill_1', 'hero_10_skill_2', 'hero_10_skill_3', 'hero_10_skill_4'];
const SKILL_TABLE_COLS = new Set([
  'id', 'display_name', 'category', 'skill_class', 'activation', 'skill_type',
  'element', 'description', 'positioning', 'deployment', 'vfx_frames',
  'cast_config', 'description_rows', 'criteria_unlock', 'createria_unlock',
  'hero_level_unlock', 'levels', 'nakama_sync_note', 'scaling_config'
]);

const q = (val) => "'" + String(val).replace(/'/g, "''") + "'";
const qJson = (val) => q(JSON.stringify(val)) + '::jsonb';

function docker(args, input) {
  return cp.execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 * 1024,
  }).trim();
}

function runSql(sql) {
  return docker(
    ['exec', '-i', PG_CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    sql
  );
}

function sqlQueryJson(sql) {
  const out = runSql(`SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${sql}) t;`);
  return JSON.parse(out || '[]');
}

function buildMetadata(skill) {
  const meta = {};
  for (const [k, v] of Object.entries(skill)) {
    if (!SKILL_TABLE_COLS.has(k)) meta[k] = v;
  }
  return meta;
}

function literalSql(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'object') return q(JSON.stringify(val));
  return q(String(val));
}

function substituteParams(sql, args) {
  if (!args || !args.length) return sql;
  return sql.replace(/\$(\d+)/g, (_, idx) => literalSql(args[Number(idx) - 1]));
}

function stableJson(map) {
  const sorted = {};
  for (const k of Object.keys(map).sort()) sorted[k] = map[k];
  return JSON.stringify(sorted);
}

function buildVmRuntime() {
  const bundleCode = fs.readFileSync(path.resolve(__dirname, '../nakama/data/build/index.js'), 'utf8');
  const sandbox = { console, Math, JSON, Date, Number, String, Boolean, Array, Object, RegExp, Error, parseInt, parseFloat, isNaN, isFinite, Set, Map, Uint8Array };
  vm.createContext(sandbox);
  vm.runInContext(bundleCode, sandbox);
  const nk = {
    sqlQuery(sql, args = []) {
      return sqlQueryJson(substituteParams(sql, args));
    },
    sqlExec(sql, args = []) {
      runSql(substituteParams(sql, args) + ';');
      return { rowsAffected: 1 };
    },
    md5Hash(str) {
      return crypto.createHash('md5').update(String(str)).digest('hex');
    },
    sha256Hash(str) {
      return crypto.createHash('sha256').update(String(str)).digest('hex');
    },
    uuidv4() {
      return crypto.randomUUID();
    },
    leaderboardRecordWrite() {},
  };
  return { sandbox, nk };
}

function publishViaRuntime() {
  const { sandbox, nk } = buildVmRuntime();
  assert(typeof sandbox.publishValidatedConfig === 'function', 'publishValidatedConfig not found in runtime build');
  const resText = sandbox.publishValidatedConfig('operator:hero10:bach_thanh', nk, '{}');
  return JSON.parse(resText);
}

function syncAndPublishI18nAndLore() {
  const LOCALES = ['vi', 'en', 'zh'];
  const FILE_MODULES = ['hero', 'skill', 'cultivation'];
  const existing = sqlQueryJson('SELECT locale, module, version, content_hash FROM lang_module_versions');
  const existingMap = {};
  for (const r of existing) {
    existingMap[`${r.locale}:${r.module}`] = { version: Number(r.version || 0), hash: String(r.content_hash || '') };
  }

  const sqlParts = ['BEGIN;'];
  let syncedKeys = 0;

  for (const mod of FILE_MODULES) {
    const maps = {};
    for (const loc of LOCALES) {
      const p = path.resolve(__dirname, '../../client/localization', loc, `${mod}.json`);
      maps[loc] = JSON.parse(fs.readFileSync(p, 'utf8'));
    }
    const allKeys = new Set([...Object.keys(maps.vi), ...Object.keys(maps.en), ...Object.keys(maps.zh)]);
    for (const k of allKeys) {
      sqlParts.push(`
        INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
        VALUES (${q(mod)}, ${q(k)}, ${q(String(maps.vi[k] || ''))}, ${q(String(maps.en[k] || ''))}, ${q(String(maps.zh[k] || ''))}, 'hero10_i18n_sync', 'operator:hero10:bach_thanh', NOW())
        ON CONFLICT (module, key) DO UPDATE SET
          vi = EXCLUDED.vi,
          en = EXCLUDED.en,
          zh = EXCLUDED.zh,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW();
      `);
      syncedKeys++;
    }
    for (const loc of LOCALES) {
      const jsonStr = stableJson(maps[loc]);
      const nextHash = crypto.createHash('sha256').update(jsonStr).digest('hex');
      const prev = existingMap[`${loc}:${mod}`];
      const nextVersion = prev ? (prev.hash === nextHash ? prev.version : prev.version + 1) : 1;
      sqlParts.push(`
        INSERT INTO lang_module_versions (locale, module, version, content_hash, published_at)
        VALUES (${q(loc)}, ${q(mod)}, ${nextVersion}, ${q(nextHash)}, NOW())
        ON CONFLICT (locale, module) DO UPDATE SET
          version = EXCLUDED.version,
          content_hash = EXCLUDED.content_hash,
          published_at = NOW();
      `);
      sqlParts.push(`
        INSERT INTO lang_published_bundles (locale, module, version, payload, published_at)
        VALUES (${q(loc)}, ${q(mod)}, ${nextVersion}, ${qJson(JSON.parse(jsonStr))}, NOW())
        ON CONFLICT (locale, module) DO UPDATE SET
          version = EXCLUDED.version,
          payload = EXCLUDED.payload,
          published_at = NOW();
      `);
    }
  }

  // Publish 'lore' module directly from Postgres lang_keys (refusing empty bundle)
  const loreRows = sqlQueryJson("SELECT key, vi, en, zh FROM lang_keys WHERE module = 'lore' ORDER BY key");
  assert(loreRows.length > 0, "No rows found in lang_keys for module='lore'; refusing to publish empty lore bundle.");
  for (const loc of LOCALES) {
    const map = {};
    for (const row of loreRows) {
      map[row.key] = String(row[loc] || row.vi || '');
    }
    const jsonStr = stableJson(map);
    const nextHash = crypto.createHash('sha256').update(jsonStr).digest('hex');
    const prev = existingMap[`${loc}:lore`];
    const nextVersion = prev ? (prev.hash === nextHash ? prev.version : prev.version + 1) : 1;
    sqlParts.push(`
      INSERT INTO lang_module_versions (locale, module, version, content_hash, published_at)
      VALUES (${q(loc)}, 'lore', ${nextVersion}, ${q(nextHash)}, NOW())
      ON CONFLICT (locale, module) DO UPDATE SET
        version = EXCLUDED.version,
        content_hash = EXCLUDED.content_hash,
        published_at = NOW();
    `);
    sqlParts.push(`
      INSERT INTO lang_published_bundles (locale, module, version, payload, published_at)
      VALUES (${q(loc)}, 'lore', ${nextVersion}, ${qJson(JSON.parse(jsonStr))}, NOW())
      ON CONFLICT (locale, module) DO UPDATE SET
        version = EXCLUDED.version,
        payload = EXCLUDED.payload,
        published_at = NOW();
    `);
  }

  sqlParts.push('COMMIT;');
  runSql(sqlParts.join('\n'));
  console.log(`[OK] Synced ${syncedKeys} i18n keys (hero/skill/cultivation) and published lore bundle (${loreRows.length} keys x 3 locales).`);
}

function waitHealthy(containerName, timeoutSec = 90) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    try {
      const info = JSON.parse(docker(['inspect', containerName]))[0];
      const status = info.State?.Health?.Status || info.State?.Status;
      if (status === 'healthy' || (status === 'running' && !info.State?.Health)) {
        return status;
      }
    } catch (_) {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  }
  throw new Error(`Timed out waiting for ${containerName} to become healthy`);
}

function main() {
  const target = JSON.parse(docker(['inspect', PG_CONTAINER]))[0];
  assert(
    target.State.Running &&
      (target.NetworkSettings.Ports['5432/tcp'] || []).some((p) => p.HostIp === '127.0.0.1'),
    'Only local loopback develop Postgres is permitted'
  );

  const dataDir = path.resolve(__dirname, '../data');
  const allHeroes = JSON.parse(fs.readFileSync(path.join(dataDir, 'heroes.json'), 'utf8'));
  const allSkills = JSON.parse(fs.readFileSync(path.join(dataDir, 'skills.json'), 'utf8'));
  const allDomains = JSON.parse(fs.readFileSync(path.join(dataDir, 'hero_domains.json'), 'utf8'));
  const prog = JSON.parse(fs.readFileSync(path.join(dataDir, 'progression.json'), 'utf8'));

  const hero10 = allHeroes.find((h) => h.id === 'hero_10');
  assert(hero10, 'Missing hero_10 in server/data/heroes.json');
  const skills10 = SKILL_IDS.map((id) => {
    const found = allSkills.find((s) => s.id === id);
    assert(found, 'Missing skill in server/data/skills.json: ' + id);
    return found;
  });
  const domain10 = (allDomains.kits || []).find((k) => k.hero_id === 'hero_10');
  assert(domain10, 'Missing hero_10 kit in server/data/hero_domains.json');
  const char10 = prog?.stat_engine_v2?.characters?.hero_10;
  const curve10 = prog?.stat_engine_v2?.skill_scaling?.hero_reference_curves?.hero_10;
  assert(char10 && curve10, 'Missing hero_10 stat_engine_v2 character/curve in progression.json');

  const sqlParts = ['BEGIN;'];

  sqlParts.push(`
    INSERT INTO game_heroes (
      id, display_name, role, element, description,
      auto_basic_attack, visual_scale, price, require,
      attributes, level_up_stats, starting_skills, skill_pool,
      basic_attack_range, balance_x, formula_version, balance_stats,
      combat_rates, profession_id, scaling_override, updated_at
    ) VALUES (
      ${q(hero10.id)}, ${q(hero10.display_name)}, ${q(hero10.role)}, ${q(hero10.element)}, ${q(hero10.description)},
      ${hero10.auto_basic_attack !== false ? 'TRUE' : 'FALSE'}, ${Number(hero10.visual_scale ?? 0.88)},
      ${qJson(hero10.price)}, ${qJson(hero10.require)},
      ${qJson(hero10.attributes)}, ${qJson(hero10.level_up_stats)},
      ${qJson(hero10.starting_skills)}, ${qJson(hero10.skill_pool)},
      ${Number(hero10.basic_attack_range ?? 400)}, ${qJson(hero10.balance_x)},
      ${Number(hero10.formula_version ?? 2)}, ${qJson(hero10.balance_stats)},
      ${qJson(hero10.combat_rates)}, ${q(hero10.profession_id)}, ${qJson(hero10.scaling_override || {})},
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      display_name = EXCLUDED.display_name,
      role = EXCLUDED.role,
      element = EXCLUDED.element,
      description = EXCLUDED.description,
      auto_basic_attack = EXCLUDED.auto_basic_attack,
      visual_scale = EXCLUDED.visual_scale,
      price = EXCLUDED.price,
      require = EXCLUDED.require,
      attributes = EXCLUDED.attributes,
      level_up_stats = EXCLUDED.level_up_stats,
      starting_skills = EXCLUDED.starting_skills,
      skill_pool = EXCLUDED.skill_pool,
      basic_attack_range = EXCLUDED.basic_attack_range,
      balance_x = EXCLUDED.balance_x,
      formula_version = EXCLUDED.formula_version,
      balance_stats = EXCLUDED.balance_stats,
      combat_rates = EXCLUDED.combat_rates,
      profession_id = EXCLUDED.profession_id,
      scaling_override = EXCLUDED.scaling_override,
      updated_at = NOW();
  `);

  for (const s of skills10) {
    const meta = buildMetadata(s);
    sqlParts.push(`
      INSERT INTO game_skills (
        id, display_name, category, skill_class, activation, skill_type,
        element, description, positioning, deployment, vfx_frames,
        cast_config, description_rows, criteria_unlock, hero_level_unlock,
        levels, metadata, scaling_config, updated_at
      ) VALUES (
        ${q(s.id)}, ${q(s.display_name)}, ${q(s.category || 'combat')},
        ${q(s.skill_class || 'active')}, ${q(s.activation || 'auto')}, ${q(s.skill_type || '')},
        ${q(s.element || 'water')}, ${q(s.description || '')},
        ${qJson(s.positioning || {})}, ${qJson(s.deployment || {})}, ${qJson(s.vfx_frames || [])},
        ${qJson(s.cast_config || {})}, ${qJson(s.description_rows || [])},
        ${qJson(s.createria_unlock || s.criteria_unlock || {})}, ${Math.max(1, Number(s.hero_level_unlock ?? 1))},
        ${qJson(s.levels || [])}, ${qJson(meta)}, ${qJson(s.scaling_config || {})},
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        category = EXCLUDED.category,
        skill_class = EXCLUDED.skill_class,
        activation = EXCLUDED.activation,
        skill_type = EXCLUDED.skill_type,
        element = EXCLUDED.element,
        description = EXCLUDED.description,
        positioning = EXCLUDED.positioning,
        deployment = EXCLUDED.deployment,
        vfx_frames = EXCLUDED.vfx_frames,
        cast_config = EXCLUDED.cast_config,
        description_rows = EXCLUDED.description_rows,
        criteria_unlock = EXCLUDED.criteria_unlock,
        hero_level_unlock = EXCLUDED.hero_level_unlock,
        levels = EXCLUDED.levels,
        metadata = EXCLUDED.metadata,
        scaling_config = EXCLUDED.scaling_config,
        updated_at = NOW();
    `);
  }

  sqlParts.push(`
    INSERT INTO game_hero_domain_kits (
      hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at
    ) VALUES (
      ${q(domain10.hero_id)}, ${q(domain10.domain_id)}, ${q(domain10.display_name)},
      ${q(domain10.element)}, ${q(domain10.description)},
      ${qJson(domain10.self_stats)}, ${qJson(domain10.tier_effects)}, NOW()
    )
    ON CONFLICT (hero_id) DO UPDATE SET
      domain_id = EXCLUDED.domain_id,
      display_name = EXCLUDED.display_name,
      element = EXCLUDED.element,
      description = EXCLUDED.description,
      self_stats = EXCLUDED.self_stats,
      tier_effects = EXCLUDED.tier_effects,
      updated_at = NOW();
  `);

  sqlParts.push(`
    UPDATE game_config
    SET value = jsonb_set(
          jsonb_set(
            value,
            '{stat_engine_v2,characters,hero_10}',
            ${qJson(char10)},
            true
          ),
          '{stat_engine_v2,skill_scaling,hero_reference_curves,hero_10}',
          ${qJson(curve10)},
          true
        ),
        updated_at = NOW()
    WHERE key = 'progression';
  `);

  sqlParts.push('COMMIT;');
  runSql(sqlParts.join('\n'));
  console.log('[OK] Synced hero_10, hero_10_skill_1..4, domain_hero_10, and progression stat_engine_v2 to Postgres.');

  // Publish validated config release + Content Release V4
  const pub = publishViaRuntime();
  console.log('[OK] Published config & Content Release V4:', JSON.stringify(pub));
  assert.equal(pub.status, 'ok', 'Publish failed: ' + JSON.stringify(pub));

  // Sync hero/skill/cultivation i18n and publish lore bundles
  syncAndPublishI18nAndLore();

  // Restart Nakama cluster nodes and wait healthy
  for (const c of NAKAMA_CONTAINERS) {
    console.log(`[..] Restarting ${c}...`);
    docker(['restart', c]);
    const st = waitHealthy(c, 90);
    console.log(`[OK] ${c} is ${st}`);
  }

  // Readback verification from Postgres
  const verify = runSql(`
    SELECT 'HERO:' || id || '|' || display_name || '|' || element || '|' || profession_id || '|lv=' || (require->>'level') || '|gems=' || (price->>'gems') || '|gold=' || (price->>'gold') FROM game_heroes WHERE id = 'hero_10';
    SELECT 'SKILL:' || id || '|' || display_name || '|' || skill_type FROM game_skills WHERE id LIKE 'hero_10_%' ORDER BY id;
    SELECT 'DOMAIN:' || hero_id || '|' || domain_id || '|element=' || element || '|pulse=' || (tier_effects->'tier_1'->>'pulse_interval_sec') || '|resist_shred=' || (tier_effects->'tier_2'->>'element_resist_shred_pct') FROM game_hero_domain_kits WHERE hero_id = 'hero_10';
    SELECT 'CONFIG_RELEASE:' || config_version || '|' || published_by FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
    SELECT 'V4_ACTIVE:' || release_id FROM log_economy.content_release_active LIMIT 1;
    SELECT 'LANG:' || locale || ':' || module || '=v' || version || '|' || left(content_hash,8) FROM lang_module_versions WHERE module IN ('hero','skill','cultivation','lore') ORDER BY module, locale;
  `);
  console.log('=== DB READBACK ===\n' + verify);
}

main();
