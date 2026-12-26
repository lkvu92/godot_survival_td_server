'use strict';
// Sync all local test accounts (test.*@lkvustudio.com) so every account owns hero_1..hero_8 at its matching account level.
const crypto = require('node:crypto');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { literal } = require('./enemy_catalog_db.cjs');
const { query, runtime } = require('./local_test_accounts.cjs');

const PG_CONTAINER = 'ttl-data-dev-postgres-1';
const jsonb = (x) => literal(JSON.stringify(x)) + '::jsonb';

function runSql(input) {
  return cp.execFileSync(
    'docker',
    ['exec', '-i', PG_CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    { input, encoding: 'utf8', maxBuffer: 100 * 1024 * 1024 }
  ).trim();
}

function main() {
  const ctx = runtime();
  const cache = new Map();
  const nk = {
    sqlQuery(text, args = []) {
      const key = JSON.stringify([text, args]);
      if (!cache.has(key)) cache.set(key, query(text, args));
      return JSON.parse(JSON.stringify(cache.get(key)));
    },
  };

  const prog = query("SELECT value FROM game_config WHERE key = 'progression'")[0].value;
  const maxHeroLevel = Number(prog?.persistent_leveling?.max_hero_level || 99);
  const allHeroIds = query('SELECT id FROM game_heroes ORDER BY id').map((r) => r.id);
  assert(allHeroIds.includes('hero_8'), 'Missing hero_8 in game_heroes');

  const rows = query(`
    SELECT u.id AS user_id, u.email, s.key, s.value, s.version,
           COALESCE((p.value->>'level')::int, 1) AS profile_level,
           rps.scope AS economy_scope
    FROM users u
    JOIN storage s ON s.user_id = u.id AND s.collection = 'player_heroes'
    LEFT JOIN storage p ON p.user_id = u.id AND p.collection = 'player_profiles'
      AND p.key = replace(s.key, ':states', ':main')
    LEFT JOIN log_economy.resource_profile_scope rps
      ON rps.user_id = u.id AND rps.storage_key = replace(s.key, ':states', ':main')
    WHERE u.email LIKE 'test.%@lkvustudio.com'
    ORDER BY u.email, s.key
  `);

  const sqlParts = ['BEGIN;'];
  const summary = [];

  for (const row of rows) {
    const emailMatch = row.email.match(/lv(\d+)@|td(\d+)\./);
    const emailLevel = emailMatch ? Number(emailMatch[1] || emailMatch[2]) : 1;
    const isMainServer = row.key.startsWith('s0000:g1:');
    const targetLevel = Math.max(1, Math.min(maxHeroLevel, isMainServer ? Math.max(Number(row.profile_level || 1), emailLevel) : Number(row.profile_level || 1)));

    const val = row.value && typeof row.value === 'object' ? row.value : { heroes: [], _iap_reward_ids: [] };
    const existingList = Array.isArray(val.heroes) ? val.heroes : [];
    const byId = new Map(existingList.map((h) => [h.hero_id, h]));

    const nextHeroes = allHeroIds.map((hid) => {
      const prev = byId.get(hid);
      const lvl = prev && Number(prev.level) > targetLevel ? Math.min(Number(prev.level), maxHeroLevel) : targetLevel;
      const nextExp = ctx.progressionNextHeroExp(nk, lvl);
      const attrs = ctx.progressionHeroAttributes(nk, hid, lvl);
      assert(attrs && Object.keys(attrs).length > 0, `Empty attributes for ${hid} lv${lvl}`);
      return Object.assign({}, prev || {}, {
        hero_id: hid,
        owned: true,
        level: lvl,
        exp: prev ? Number(prev.exp || 0) : 0,
        next_level_exp: nextExp,
        current_attribute: attrs,
      });
    });

    val.heroes = nextHeroes;
    if (row.economy_scope) {
      for (const hid of allHeroIds) {
        sqlParts.push(`
          INSERT INTO log_economy.resource_balance (user_id, scope, asset_type, asset_id, balance)
          VALUES (${literal(row.user_id)}::uuid, ${literal(row.economy_scope)}, 'hero', ${literal(hid)}, 1)
          ON CONFLICT (user_id, scope, asset_type, asset_id) DO UPDATE SET balance = 1;
        `);
      }
    }
    const newVersion = crypto.randomUUID().replaceAll('-', '');
    sqlParts.push(`
      UPDATE storage
      SET value = ${jsonb(val)}, version = ${literal(newVersion)}, update_time = NOW()
      WHERE user_id = ${literal(row.user_id)}::uuid AND collection = 'player_heroes' AND key = ${literal(row.key)};
    `);
    summary.push(`${row.email} (${row.key}): ${nextHeroes.length} heroes @ lv${targetLevel}`);
  }

  sqlParts.push('COMMIT;');
  runSql(sqlParts.join('\n'));
  console.log(`[OK] Updated ${rows.length} test account player_heroes records (${allHeroIds.join(', ')}):`);
  for (const line of summary) console.log('  ' + line);
}

main();
