'use strict';
// C316: Atomic local loopback sync for the 5 redesigned Hero skills + hero_4_skill_1 cleanup + Hero 1..4 lore.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const PG_CONTAINER = 'ttl-data-dev-postgres-1';
const NAKAMA_CONTAINERS = ['ttl-sv1-nakama-1', 'ttl-sv2-nakama-1'];
const TARGET_SKILL_IDS = [
  'hero_1_skill_1',
  'hero_1_skill_3',
  'hero_2_skill_4',
  'hero_3_skill_4',
  'hero_4_skill_1',
  'hero_4_skill_2',
  'hero_4_skill_3',
  'hero_4_skill_4',
  'hero_5_skill_2',
];
const TARGET_HERO_IDS = ['hero_1', 'hero_2', 'hero_3', 'hero_4', 'hero_5'];
const SKILL_TABLE_COLS = new Set([
  'id', 'display_name', 'category', 'skill_class', 'activation', 'skill_type',
  'element', 'description', 'positioning', 'deployment', 'vfx_frames',
  'cast_config', 'description_rows', 'criteria_unlock', 'createria_unlock',
  'hero_level_unlock', 'levels', 'nakama_sync_note'
]);

const q = (val) => "'" + String(val).replace(/'/g, "''") + "'";

function docker(args, input) {
  return cp.execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function runSql(sql) {
  return docker(
    ['exec', '-i', PG_CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    sql
  );
}

function buildMetadata(skill) {
  const meta = {};
  for (const [k, v] of Object.entries(skill)) {
    if (!SKILL_TABLE_COLS.has(k)) {
      meta[k] = v;
    }
  }
  return meta;
}

function main() {
  const target = JSON.parse(docker(['inspect', PG_CONTAINER]))[0];
  assert(
    target.State.Running &&
      (target.NetworkSettings.Ports['5432/tcp'] || []).some(
        (p) => p.HostIp === '127.0.0.1'
      ),
    'Only local loopback develop Postgres is permitted'
  );

  const allSkills = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/skills.json'), 'utf8')
  );
  const allHeroes = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/heroes.json'), 'utf8')
  );

  const skills = TARGET_SKILL_IDS.map((id) => {
    const found = allSkills.find((s) => s.id === id);
    assert(found, 'Missing skill in skills.json: ' + id);
    assert.equal(found.levels.length, 5, 'Expected 5 levels for ' + id);
    return found;
  });
  const heroes = TARGET_HERO_IDS.map((id) => {
    const found = allHeroes.find((h) => h.id === id);
    assert(found, 'Missing hero in heroes.json: ' + id);
    return found;
  });

  const sqlParts = ['BEGIN;'];
  for (const s of skills) {
    const meta = buildMetadata(s);
    sqlParts.push(`
      UPDATE game_skills SET
        display_name = ${q(s.display_name)},
        category = ${q(s.category || 'combat')},
        skill_class = ${q(s.skill_class || 'active')},
        activation = ${q(s.activation || 'auto')},
        skill_type = ${q(s.skill_type || '')},
        element = ${q(s.element || '')},
        description = ${q(s.description || '')},
        positioning = ${q(JSON.stringify(s.positioning || {}))}::jsonb,
        deployment = ${q(JSON.stringify(s.deployment || {}))}::jsonb,
        vfx_frames = ${q(JSON.stringify(s.vfx_frames || []))}::jsonb,
        cast_config = ${q(JSON.stringify(s.cast_config || {}))}::jsonb,
        description_rows = ${q(JSON.stringify(s.description_rows || []))}::jsonb,
        criteria_unlock = ${q(JSON.stringify(s.createria_unlock || s.criteria_unlock || {}))}::jsonb,
        hero_level_unlock = ${Math.max(1, Number(s.hero_level_unlock ?? 1))},
        levels = ${q(JSON.stringify(s.levels || []))}::jsonb,
        metadata = ${q(JSON.stringify(meta))}::jsonb,
        updated_at = NOW()
      WHERE id = ${q(s.id)};
    `);
  }

  for (const h of heroes) {
    sqlParts.push(`
      UPDATE game_heroes SET
        description = ${q(h.description || '')},
        updated_at = NOW()
      WHERE id = ${q(h.id)};
    `);
  }

  // Bump remote_config_releases version if table has rows
  sqlParts.push(`
    INSERT INTO remote_config_releases(config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
    SELECT config_version + 1, snapshot, min_app_version, latest_app_version, store_url, 'local:C316:1.0.0'
    FROM remote_config_releases
    ORDER BY config_version DESC
    LIMIT 1;
  `);
  sqlParts.push('COMMIT;');

  runSql(sqlParts.join('\n'));

  // Verify readback
  const verifySql = `
    SELECT id || '|' || display_name || '|' || skill_class || '|' || skill_type || '|' || COALESCE(metadata->>'ui_description','')
    FROM game_skills
    WHERE id IN (${TARGET_SKILL_IDS.map(q).join(',')})
    ORDER BY id;
  `;
  const readback = runSql(verifySql).split('\n').filter(Boolean);
  assert.equal(readback.length, TARGET_SKILL_IDS.length, 'Readback row count mismatch');
  console.log('DB READBACK OK:\n' + readback.join('\n'));

  // Restart local Nakama containers to flush static catalog cache
  for (const c of NAKAMA_CONTAINERS) {
    try {
      docker(['restart', c]);
      console.log('Restarted', c);
    } catch (e) {
      console.warn('Could not restart', c, e.message);
    }
  }
}

main();
