/* Publish only the three upgrade-charm offers to the shared local development DB. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {isDeepStrictEqual} = require('node:util');

const pgName = 'ttl-data-dev-postgres-1';
const nodeName = 'ttl-sv1-nakama-1';
const ids = ['talisman_enhance_charm', 'element_enlightenment_charm', 'than_luan_boost_charm'];
const docker = (args, input) => execFileSync('docker', args, {input, encoding:'utf8', windowsHide:true, maxBuffer:32*1024*1024, stdio:['pipe','pipe','pipe']}).trim();
const inspect = name => JSON.parse(docker(['inspect', name]))[0];
const pg = inspect(pgName), node = inspect(nodeName);
assert.equal(pg.Config.Labels['com.docker.compose.project'], 'ttl-data-dev');
assert.equal(node.Config.Labels['com.docker.compose.project'], 'ttl-sv1');
assert(pg.State.Running && node.State.Running);
assert.equal(Object.fromEntries(node.Config.Env.map(value => value.split('=', 2))).APP_ENVIRONMENT, 'develop');
const env = Object.fromEntries(pg.Config.Env.map(value => {const at=value.indexOf('=');return [value.slice(0,at),value.slice(at+1)];}));
const sql = query => docker(['exec','-i',pgName,'psql','-XAtq','-U',env.POSTGRES_USER,'-d','nakama','-v','ON_ERROR_STOP=1'], query);
const read = () => JSON.parse(sql(`SELECT json_build_object(
 'progression',(SELECT value FROM game_config WHERE key='progression'),
 'release',(SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1))`));
const source = JSON.parse(fs.readFileSync(path.join(__dirname,'../data/progression.json'),'utf8'));
const offers = source.talisman_system.store.materials.filter(offer => ids.includes(offer.item_id));
for (const id of ids) assert.deepEqual(offers.filter(offer => offer.item_id === id), [
 {item_id:id,category:'charms',currency:'gold',price:75000,quantity:1},
 {item_id:id,category:'charms',currency:'gems',price:300,quantity:1}
]);
const before = read();
assert(before.progression && before.release);
const current = before.progression.talisman_system.store.materials;
const desired = structuredClone(before.progression);
desired.talisman_system.store.materials = current.filter(offer => !ids.includes(offer.item_id)).concat(offers);
const same = isDeepStrictEqual(before.progression, desired);
const mode = process.argv.includes('--apply') ? 'apply' : process.argv.includes('--verify') ? 'verify' : 'check';
if (mode === 'verify') assert(same, 'Upgrade charm offers are not published');
if (mode !== 'apply' || same) {
 console.log(JSON.stringify({status:same?'ALREADY_APPLIED':'READY',mode,mutation:false,config_version:before.release.config_version,
  before:current.filter(offer => ids.includes(offer.item_id)),desired:offers}));
 process.exit(0);
}
const backup = path.resolve(__dirname,'../../tmp/c129-upgrade-charms-local',String(Date.now()));
fs.mkdirSync(backup,{recursive:true});
fs.writeFileSync(path.join(backup,'before.json'),JSON.stringify(before,null,2)+'\n');
const quote = value => "'"+String(value).replace(/'/g,"''")+"'";
const json = value => quote(JSON.stringify(value))+'::jsonb';
const version = before.release.config_version + 1;
sql(`BEGIN; SET LOCAL lock_timeout='5s';
LOCK TABLE game_config,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(before.progression)}
 OR (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1) IS DISTINCT FROM ${json(before.release)}
 THEN RAISE EXCEPTION 'C129_CONCURRENT_CONFIG_CHANGE'; END IF;
END $$;
UPDATE game_config SET value=${json(desired)} WHERE key='progression';
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
 SELECT ${version},snapshot,min_app_version,latest_app_version,store_url,'C129_LOCAL_UPGRADE_CHARMS' FROM remote_config_releases WHERE config_version=${before.release.config_version};
DO $$ BEGIN
 IF (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(desired)}
 OR (SELECT snapshot FROM remote_config_releases WHERE config_version=${version}) IS DISTINCT FROM ${json(before.release.snapshot)}
 THEN RAISE EXCEPTION 'C129_POSTCHECK_FAILED'; END IF;
END $$; COMMIT;`);
const after = read();
assert.deepEqual(after.progression,desired);
assert.equal(after.release.config_version,version);
assert.deepEqual(after.release.snapshot,before.release.snapshot);
fs.writeFileSync(path.join(backup,'after.json'),JSON.stringify(after,null,2)+'\n');
console.log(JSON.stringify({status:'PASS',target:'local-shared-db',previous_version:before.release.config_version,config_version:version,backup,offers}));
