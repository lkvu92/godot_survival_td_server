/* C153: explicit state-checked local migration; never a full JSON reseed. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const pg = 'ttl-data-dev-postgres-1', nk = 'ttl-sv1-nakama-1';
const docker = (args, input) => execFileSync('docker', args, {
  input, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'pipe']
}).trim();
const inspect = name => JSON.parse(docker(['inspect', name]))[0];
const db = inspect(pg), node = inspect(nk);
assert.equal(db.Config.Labels['com.docker.compose.project'], 'ttl-data-dev');
assert.equal(node.Config.Labels['com.docker.compose.project'], 'ttl-sv1');
assert(db.State.Running && node.State.Running);
assert(node.NetworkSettings.Ports['7350/tcp'].some(p => p.HostIp === '127.0.0.1' && p.HostPort === '7350'));
const env = Object.fromEntries(db.Config.Env.map(s => {const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)];}));
const nodeEnv = Object.fromEntries(node.Config.Env.map(s => {const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)];}));
assert.equal(nodeEnv.APP_ENVIRONMENT, 'develop');
const database = nodeEnv.POSTGRES_DB;
assert.equal(database, 'nakama');
const sql = q => docker(['exec', '-i', pg, 'psql', '-XAtq', '-U', env.POSTGRES_USER || 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], q);
const read = () => JSON.parse(sql(`SELECT json_build_object(
  'progression', (SELECT value FROM game_config WHERE key='progression'),
  'release', (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1))`));
const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/progression.json'), 'utf8')).combat_leveling;
assert.deepEqual(Object.keys(rules).sort(), ['exp_required', 'max_level', 'version']);
assert.equal(rules.version, 1); assert(Number.isSafeInteger(rules.max_level) && rules.max_level >= 1 && rules.max_level <= 500);
assert.equal(rules.exp_required.length, rules.max_level);
rules.exp_required.forEach((v, i) => assert(Number.isSafeInteger(v) && (i === rules.max_level - 1 ? v === 0 : v > 0)));
const before = read();
assert(before.progression && before.release && Number.isSafeInteger(before.release.config_version));
const exists = Object.hasOwn(before.progression, 'combat_leveling');
if (exists) assert.deepEqual(before.progression.combat_leveling, rules, 'Existing combat_leveling conflicts; refusing overwrite');
if (!process.argv.includes('--apply') || exists) {
  console.log(JSON.stringify({status: exists ? 'ALREADY_APPLIED' : 'READY', target: 'local-shared-db', config_version: before.release.config_version, mutation: false}));
  process.exit(0);
}
const backup = path.resolve(__dirname, '../../tmp/c153-combat-leveling-local', String(Date.now()));
fs.mkdirSync(backup, {recursive: true});
fs.writeFileSync(path.join(backup, 'before.json'), JSON.stringify(before, null, 2) + '\n');
const quote = s => "'" + String(s).replace(/'/g, "''") + "'";
const json = v => quote(JSON.stringify(v)) + '::jsonb';
const desired = {...before.progression, combat_leveling: rules};
const version = before.release.config_version + 1;
sql(`BEGIN;
SET LOCAL lock_timeout='5s';
LOCK TABLE game_config, remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(before.progression)}
 OR (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1) IS DISTINCT FROM ${json(before.release)}
 THEN RAISE EXCEPTION 'C153_CONCURRENT_CONFIG_CHANGE'; END IF;
END $$;
UPDATE game_config SET value=jsonb_set(value, '{combat_leveling}', ${json(rules)}, true), updated_at=NOW() WHERE key='progression';
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
 SELECT ${version},snapshot,min_app_version,latest_app_version,store_url,'C153_LOCAL_MISSING_RULE_MIGRATION'
 FROM remote_config_releases WHERE config_version=${before.release.config_version};
DO $$ BEGIN
 IF (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(desired)}
 OR (SELECT snapshot FROM remote_config_releases WHERE config_version=${version}) IS DISTINCT FROM ${json(before.release.snapshot)}
 THEN RAISE EXCEPTION 'C153_POSTCHECK_FAILED'; END IF;
END $$;
COMMIT;`);
const after = read();
assert.deepEqual(after.progression, desired);
assert.equal(after.release.config_version, version);
for (const key of ['snapshot', 'min_app_version', 'latest_app_version', 'store_url']) assert.deepEqual(after.release[key], before.release[key]);
fs.writeFileSync(path.join(backup, 'after.json'), JSON.stringify(after, null, 2) + '\n');
console.log(JSON.stringify({status: 'PASS', target: 'local-shared-db', previous_version: before.release.config_version, config_version: version, backup, scope: 'combat_leveling only; unchanged release settings; no player writes'}));
