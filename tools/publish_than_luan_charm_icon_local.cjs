/* Scoped local item icon publication with CAS and release readback. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']}).trim();
const pg='ttl-data-dev-postgres-1',node='ttl-sv1-nakama-1';
const inspect=name=>JSON.parse(docker(['inspect',name]))[0];
const db=inspect(pg),runtime=inspect(node);
assert.equal(db.Config.Labels['com.docker.compose.project'],'ttl-data-dev');
assert.equal(runtime.Config.Labels['com.docker.compose.project'],'ttl-sv1');
assert(db.State.Running&&runtime.State.Running);
const env=Object.fromEntries(db.Config.Env.map(v=>{const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)];}));
const run=q=>docker(['exec','-i',pg,'psql','-XAtq','-U',env.POSTGRES_USER,'-d','nakama','-v','ON_ERROR_STOP=1'],q);
const read=()=>JSON.parse(run(`SELECT json_build_object('item',(SELECT to_jsonb(i) FROM game_items i WHERE id='than_luan_boost_charm'),
 'release',(SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1))`));
const seed=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/items.json'),'utf8')).find(i=>i.id==='than_luan_boost_charm');
assert.equal(seed.icon_id,'than_luan_charm');
const before=read();assert(before.item&&before.release);
const mode=process.argv.includes('--apply')?'apply':process.argv.includes('--verify')?'verify':'check';
const done=before.item.icon_id==='than_luan_charm';
if(mode==='verify')assert(done,'Local item icon not published');
if(mode!=='apply'||done){console.log(JSON.stringify({status:done?'ALREADY_APPLIED':'READY',mode,mutation:false,icon_id:before.item.icon_id,config_version:before.release.config_version}));process.exit(0);}
assert.equal(before.item.icon_id,'divine_wheel_boost','Unexpected current icon');
const backup=path.resolve(__dirname,'../../tmp/c178-charm-icon-local',String(Date.now()));fs.mkdirSync(backup,{recursive:true});
fs.writeFileSync(path.join(backup,'before.json'),JSON.stringify(before,null,2)+'\n');
const version=before.release.config_version+1;
run(`BEGIN; SET LOCAL lock_timeout='5s';
LOCK TABLE game_items,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF (SELECT to_jsonb(i) FROM game_items i WHERE id='than_luan_boost_charm') IS DISTINCT FROM '${JSON.stringify(before.item)}'::jsonb
 OR (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1) IS DISTINCT FROM '${JSON.stringify(before.release)}'::jsonb
 THEN RAISE EXCEPTION 'C178_CONCURRENT_ITEM_CHANGE'; END IF;
END $$;
UPDATE game_items SET icon_id='than_luan_charm' WHERE id='than_luan_boost_charm';
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
 SELECT ${version},snapshot,min_app_version,latest_app_version,store_url,'C178_LOCAL_CHARM_ICON' FROM remote_config_releases WHERE config_version=${before.release.config_version};
DO $$ BEGIN
 IF (SELECT icon_id FROM game_items WHERE id='than_luan_boost_charm') IS DISTINCT FROM 'than_luan_charm'
 OR (SELECT snapshot FROM remote_config_releases WHERE config_version=${version}) IS DISTINCT FROM '${JSON.stringify(before.release.snapshot)}'::jsonb
 THEN RAISE EXCEPTION 'C178_POSTCHECK_FAILED'; END IF;
END $$; COMMIT;`);
const after=read();assert.equal(after.item.icon_id,'than_luan_charm');assert.equal(after.release.config_version,version);
const unchanged={...before.item,icon_id:'than_luan_charm'};assert.deepEqual(after.item,unchanged);
assert.deepEqual(after.release.snapshot,before.release.snapshot);
fs.writeFileSync(path.join(backup,'after.json'),JSON.stringify(after,null,2)+'\n');
console.log(JSON.stringify({status:'PASS',target:'local-shared-db',config_version:version,icon_id:after.item.icon_id,backup}));
