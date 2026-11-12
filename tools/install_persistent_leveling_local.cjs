// Explicit local migration: convert game_config.progression.persistent_leveling from legacy formula/cumulative table to explicit DB per-level tables.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { fromLegacy } = require('./persistent_leveling_legacy.cjs');

const root = path.resolve(__dirname, '..');
const pg = 'survival_td_local-postgres-1', nk = 'survival_td_local-nakama-1';
const docker = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true }).trim();

for (const name of [pg, nk]) {
  const info = JSON.parse(docker(['inspect', name]))[0];
  assert.equal(info.Config.Labels['com.docker.compose.project'], 'survival_td_local');
  assert(info.State.Running);
  if (name === nk) assert.equal(info.NetworkSettings.Ports['7350/tcp'][0].HostIp, '127.0.0.1');
}

const dbInfo = JSON.parse(docker(['inspect', pg]))[0];
const env = Object.fromEntries(dbInfo.Config.Env.map(s => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }));
const sql = q => docker(['exec', '-i', pg, 'psql', '-XAtq', '-U', env.POSTGRES_USER, '-d', env.POSTGRES_DB, '-v', 'ON_ERROR_STOP=1'], q + ';');

const readState = () => JSON.parse(sql(`SELECT json_build_object(
  'progression', (SELECT value FROM game_config WHERE key='progression'),
  'release', (SELECT snapshot FROM remote_config_releases ORDER BY config_version DESC LIMIT 1)
)`));

const before = readState();
assert(before.progression && typeof before.progression === 'object', 'Missing game_config.progression');
assert(before.release && typeof before.release === 'object', 'Missing active remote_config_releases snapshot');

const currentRules = before.progression.persistent_leveling || {};
const alreadyMigrated = Array.isArray(currentRules.user_exp_required) && Array.isArray(currentRules.hero_exp_required);

if (!process.argv.includes('--apply')) {
  console.log(JSON.stringify({
    target: 'local',
    already_migrated: alreadyMigrated,
    max_user_level: currentRules.max_user_level,
    max_hero_level: currentRules.max_hero_level
  }));
  process.exit(0);
}

(async () => {
  const backupDir = path.resolve(root, '../tmp/persistent-leveling-local', String(Date.now()));
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'before.json'), JSON.stringify(before, null, 2));

  const nextRules = alreadyMigrated ? currentRules : fromLegacy(before.progression, before.release);
  const expectedFileRules = require('../data/progression.json').persistent_leveling;
  assert.deepEqual(nextRules, expectedFileRules, 'Converted DB persistent_leveling must match canonical server/data/progression.json');

  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/progression_rpc.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/resource_rpc.js'), 'utf8'), ctx);
  ctx.rules = nextRules;
  ctx.system = before.release.system;
  vm.runInContext('persistentLevelingValue(rules); staminaConfigValue(system);', ctx);

  const quote = s => "'" + String(s).replace(/'/g, "''") + "'";
  sql(`BEGIN;
    LOCK TABLE game_config IN SHARE ROW EXCLUSIVE MODE;
    UPDATE game_config
       SET value = jsonb_set(value, '{persistent_leveling}', ${quote(JSON.stringify(nextRules))}::jsonb, true),
           updated_at = NOW()
     WHERE key = 'progression';
    COMMIT`);

  const after = readState();
  assert.deepEqual(after.progression.persistent_leveling, expectedFileRules);
  fs.writeFileSync(path.join(backupDir, 'after.json'), JSON.stringify(after, null, 2));

  docker(['restart', nk]);
  const nkInfo = JSON.parse(docker(['inspect', nk]))[0];
  const port = nkInfo.NetworkSettings.Ports['7350/tcp'][0].HostPort;
  const keepAlive = setInterval(() => {}, 1000);
  let ready = false;
  try {
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/healthcheck`, { signal: AbortSignal.timeout(1500) })).ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 500));
    }
  } finally {
    clearInterval(keepAlive);
  }
  assert(ready, 'Local Nakama healthcheck failed after reload');
  console.log(JSON.stringify({
    status: 'PASS',
    target: 'local',
    already_migrated: alreadyMigrated,
    max_user_level: nextRules.max_user_level,
    max_hero_level: nextRules.max_hero_level,
    user_exp_entries: nextRules.user_exp_required.length,
    hero_exp_entries: nextRules.hero_exp_required.length,
    backup: backupDir
  }));
})().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
