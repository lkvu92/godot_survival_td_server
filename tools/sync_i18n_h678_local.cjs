'use strict';
// Sync client/localization/{vi,en,zh}/{hero,skill,cultivation}.json into Postgres lang_keys + lang_module_versions + lang_published_bundles.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const PG_CONTAINER = 'ttl-data-dev-postgres-1';
const MODULES = ['hero', 'skill', 'cultivation'];
const LOCALES = ['vi', 'en', 'zh'];
const q = (val) => "'" + String(val).replace(/'/g, "''") + "'";

function runSql(sql) {
  return cp.execFileSync(
    'docker',
    ['exec', '-i', PG_CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    { input: sql, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 }
  ).trim();
}

function sqlQueryJson(sql) {
  const out = runSql(`SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${sql}) t;`);
  return JSON.parse(out || '[]');
}

function stableJson(map) {
  const sorted = {};
  for (const k of Object.keys(map).sort()) sorted[k] = map[k];
  return JSON.stringify(sorted);
}

const sqlParts = ['BEGIN;'];
const existing = sqlQueryJson('SELECT locale, module, version, content_hash FROM lang_module_versions');
const existingMap = {};
for (const r of existing) {
  existingMap[`${r.locale}:${r.module}`] = { version: Number(r.version || 0), hash: String(r.content_hash || '') };
}

let keyCount = 0;
for (const mod of MODULES) {
  const maps = {};
  for (const loc of LOCALES) {
    const p = path.resolve('client/localization', loc, `${mod}.json`);
    maps[loc] = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  const allKeys = new Set([...Object.keys(maps.vi), ...Object.keys(maps.en), ...Object.keys(maps.zh)]);
  for (const k of allKeys) {
    const vi = String(maps.vi[k] || '');
    const en = String(maps.en[k] || '');
    const zh = String(maps.zh[k] || '');
    sqlParts.push(`
      INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
      VALUES (${q(mod)}, ${q(k)}, ${q(vi)}, ${q(en)}, ${q(zh)}, 'h678_i18n_sync', 'operator:h678:i18n', NOW())
      ON CONFLICT (module, key) DO UPDATE SET
        vi = EXCLUDED.vi,
        en = EXCLUDED.en,
        zh = EXCLUDED.zh,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW();
    `);
    keyCount++;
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
      VALUES (${q(loc)}, ${q(mod)}, ${nextVersion}, ${q(jsonStr)}::jsonb, NOW())
      ON CONFLICT (locale, module) DO UPDATE SET
        version = EXCLUDED.version,
        payload = EXCLUDED.payload,
        published_at = NOW();
    `);
  }
}

sqlParts.push('COMMIT;');
runSql(sqlParts.join('\n'));

const verify = runSql(`
  SELECT locale || ':' || module || '=v' || version FROM lang_module_versions
  WHERE module IN ('hero', 'skill', 'cultivation') ORDER BY module, locale;
`);
console.log(`[OK] Synced ${keyCount} keys across hero/skill/cultivation to Postgres!\n` + verify);
