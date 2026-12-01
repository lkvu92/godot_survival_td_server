/* C281: explicit local migration, field-scoped CAS, backup and readback. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const pg = 'ttl-data-dev-postgres-1', nk = 'ttl-sv1-nakama-1';
const docker = (args, input) => execFileSync('docker', args, {input, encoding:'utf8', windowsHide:true, maxBuffer:32*1024*1024, stdio:['pipe','pipe','pipe']}).trim();
const inspect = name => JSON.parse(docker(['inspect', name]))[0];
const db = inspect(pg), node = inspect(nk);
assert.equal(db.Config.Labels['com.docker.compose.project'], 'ttl-data-dev');
assert.equal(node.Config.Labels['com.docker.compose.project'], 'ttl-sv1');
assert(db.State.Running && node.State.Running);
assert(node.NetworkSettings.Ports['7350/tcp'].some(p => p.HostIp === '127.0.0.1'));
const envOf = info => Object.fromEntries(info.Config.Env.map(s => {const i=s.indexOf('='); return [s.slice(0,i), s.slice(i+1)];}));
const env = envOf(db), nodeEnv = envOf(node);
assert.equal(nodeEnv.APP_ENVIRONMENT, 'develop');
assert.equal(nodeEnv.POSTGRES_DB, 'nakama');
const sql = q => docker(['exec','-i',pg,'psql','-XAtq','-U',env.POSTGRES_USER || 'postgres','-d',nodeEnv.POSTGRES_DB,'-v','ON_ERROR_STOP=1'],q);
const read = () => JSON.parse(sql(`SELECT json_build_object(
 'content',(SELECT to_jsonb(c) FROM game_content_configs c WHERE id='tribulation'),
 'release',(SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1),
 'others',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(c) ORDER BY id)::text,'')) FROM game_content_configs c WHERE id<>'tribulation'))`));
const seed = JSON.parse(fs.readFileSync(path.join(__dirname,'../data/tribulation_config.json'),'utf8'));
assert.equal(seed.evolution_version,1); assert.equal(seed.wave_loadouts.length,10);
for(const skill of [seed.skill_1,seed.phase_2.skill_2,seed.phase_2.skill_3,seed.phase_2.skill_4]) assert.equal(skill.levels.length,5);
const before=read(); assert(before.content?.active && before.release && Number.isSafeInteger(before.release.config_version));
const desired=structuredClone(before.content.payload);
// Preserve live stat profiles, rewards, attempt rules and operator-owned fields.
for(const key of ['evolution_version','forms','wave_loadouts']) desired[key]=seed[key];
desired.skill_1={...desired.skill_1, element:seed.skill_1.element, levels:seed.skill_1.levels};
desired.phase_2={...desired.phase_2,ruleset_version:seed.phase_2.ruleset_version};
for(const key of ['skill_2','skill_3','skill_4']) desired.phase_2[key]={...desired.phase_2[key],element:seed.phase_2[key].element,unlock_wave:seed.phase_2[key].unlock_wave,levels:seed.phase_2[key].levels};
const same=require('node:util').isDeepStrictEqual(before.content.payload,desired);
const mode=process.argv.includes('--apply')?'apply':process.argv.includes('--verify')?'verify':'check';
if(mode==='verify') assert.deepEqual(before.content.payload,desired,'Evolution migration not installed');
if(mode!=='apply'||same){console.log(JSON.stringify({status:same?'ALREADY_APPLIED':'READY',mode,mutation:false,config_version:before.release.config_version}));process.exit(0);}
const backup=path.resolve(__dirname,'../../tmp/c281-local',String(Date.now()));fs.mkdirSync(backup,{recursive:true});fs.writeFileSync(path.join(backup,'before.json'),JSON.stringify(before,null,2)+'\n');
const quote=s=>"'"+String(s).replace(/'/g,"''")+"'",json=v=>quote(JSON.stringify(v))+'::jsonb';
const version=before.release.config_version+1;
sql(`BEGIN; SET LOCAL lock_timeout='5s';
LOCK TABLE game_content_configs,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF (SELECT to_jsonb(c) FROM game_content_configs c WHERE id='tribulation') IS DISTINCT FROM ${json(before.content)}
 OR (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1) IS DISTINCT FROM ${json(before.release)}
 THEN RAISE EXCEPTION 'C281_CONCURRENT_CONFIG_CHANGE'; END IF;
END $$;
UPDATE game_content_configs SET payload=${json(desired)},updated_at=NOW() WHERE id='tribulation';
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
 SELECT ${version},snapshot,min_app_version,latest_app_version,store_url,'C281_LOCAL_EVOLUTION_MIGRATION' FROM remote_config_releases WHERE config_version=${before.release.config_version};
DO $$ BEGIN
 IF (SELECT payload FROM game_content_configs WHERE id='tribulation') IS DISTINCT FROM ${json(desired)}
 OR (SELECT snapshot FROM remote_config_releases WHERE config_version=${version}) IS DISTINCT FROM ${json(before.release.snapshot)}
 OR (SELECT md5(COALESCE(jsonb_agg(to_jsonb(c) ORDER BY id)::text,'')) FROM game_content_configs c WHERE id<>'tribulation') IS DISTINCT FROM ${quote(before.others)}
 THEN RAISE EXCEPTION 'C281_POSTCHECK_FAILED'; END IF;
END $$; COMMIT;`);
const after=read();assert.deepEqual(after.content.payload,desired);assert.equal(after.release.config_version,version);assert.equal(after.others,before.others);
for(const key of ['snapshot','min_app_version','latest_app_version','store_url']) assert.deepEqual(after.release[key],before.release[key]);
fs.writeFileSync(path.join(backup,'after.json'),JSON.stringify(after,null,2)+'\n');
console.log(JSON.stringify({status:'PASS',target:'local-shared-db',previous_version:before.release.config_version,config_version:version,backup,scope:'tribulation evolution fields only; stat profiles/rewards/player state preserved'}));
