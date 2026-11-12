// Fresh native Nakama + PostgreSQL. Only creates/removes its own ephemeral resources.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),suffix=Date.now()+'-'+process.pid;
const network='seed-once-net-'+suffix,pg='seed-once-pg-'+suffix,app='seed-once-app-'+suffix;
const made={network:false,pg:false,app:false};
for(const name of [network,pg,app])assert(/^seed-once-[a-z]+-\d+-\d+$/.test(name));
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true,stdio:['pipe','pipe','pipe'],...options}).trim();
const sql=text=>docker(['exec','-i',pg,'psql','-XAtq','-U','postgres','-d','nakama','-v','ON_ERROR_STOP=1'],{input:text});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let base='';const keepAlive=setInterval(()=>{},1000);
async function ready(){for(let i=0;i<60;i++){try{if((await fetch(base+'/healthcheck',{signal:AbortSignal.timeout(1000)})).ok)return;}catch{}await delay(250);}throw Error('Nakama startup failed: '+docker(['logs','--tail','15',app]));}
const cli=()=>execFileSync('python',['-B',path.join(root,'nakama/seed_all.py')],{encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024,windowsHide:true,env:{...process.env,NAKAMA_URL:base,NAKAMA_SEED_URL:'',NAKAMA_HTTP_KEY:'seed-once-test',NAKAMA_CONFIG_PUBLISH_TOKEN:'',NAKAMA_CONFIG_ADMIN_TOKEN:''}});
const fingerprint=()=>sql("SELECT md5(jsonb_build_array((SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM game_items x),(SELECT jsonb_agg(to_jsonb(x) ORDER BY module,key) FROM remote_config_settings x),(SELECT jsonb_agg(to_jsonb(x) ORDER BY config_version) FROM remote_config_releases x),(SELECT jsonb_agg(to_jsonb(x) ORDER BY root_id,level) FROM game_spirit_root_levels x))::TEXT)");
(async()=>{try{
 docker(['network','create',network]);made.network=true;
 docker(['run','-d','--name',pg,'--network',network,'--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine']);made.pg=true;
 let pgReady=false;for(let i=0;i<60;i++){try{docker(['exec',pg,'pg_isready','-U','postgres','-d','nakama']);pgReady=true;break;}catch{}await delay(250);}assert(pgReady);
 docker(['run','--rm','--network',network,'--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','migrate','up','--database.address','postgres@'+pg+':5432/nakama']);
 docker(['run','-d','--name',app,'--network',network,'-p','127.0.0.1::7350','--mount','type=bind,src='+path.join(root,'nakama/data')+',dst=/nakama/data,readonly','--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','--name','seedonce','--database.address','postgres@'+pg+':5432/nakama','--socket.max_request_size_bytes','8388608','--socket.write_timeout_ms','120000','--runtime.path','/nakama/data','--runtime.js_entrypoint','build/index.js','--runtime.http_key','seed-once-test','--logger.level','WARN']);made.app=true;
 base='http://127.0.0.1:'+docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);await ready();
 assert.equal(sql('SELECT count(*) FROM game_seed_initialization'),'0','new runtime has no completion marker');
 assert.equal(sql('SELECT count(*) FROM remote_config_settings'),'0','startup does not seed defaults');
 assert.equal(sql('SELECT count(*) FROM remote_config_releases'),'0','startup does not publish');
 assert(cli().includes('committed atomically'),'fresh runtime initializes through actual HTTP CLI');
 assert.equal(sql("SELECT state FROM game_seed_initialization WHERE id='initial_data'"),'initialized');
 assert.equal(sql('SELECT count(*) FROM game_spirit_root_levels'),'150');
 assert.equal(sql('SELECT count(*) FROM remote_config_releases'),'1');
 sql("UPDATE game_spirit_root_levels SET gold_cost=54321 WHERE root_id='fire' AND level=1; UPDATE game_items SET display_name='Admin edited' WHERE id='stone_fire_low'; DELETE FROM game_items WHERE id='campaign_sweep_ticket'; DELETE FROM remote_config_settings WHERE module='game_play' AND key='element_upgrade_stones'");
 const before=fingerprint();assert(cli().includes('0 seed rows written'));assert.equal(fingerprint(),before,'repeat CLI preserves edits and removals');
 docker(['restart',app]);
 base='http://127.0.0.1:'+docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
 await ready();
 assert.equal(fingerprint(),before,'restart cannot restore deleted default or sweep ticket');
 assert(cli().includes('0 seed rows written'));assert.equal(fingerprint(),before);
 console.log('PASS native Nakama: schema-only fresh startup, complete one-time HTTP initialization, repeated CLI skip, edited/deleted data preserved across restart');
}catch(error){console.error(error.message);if(made.app)console.error(docker(['logs','--tail','12',app]));process.exitCode=1;}
finally{if(made.app)docker(['rm','-f',app]);if(made.pg)docker(['rm','-f',pg]);if(made.network)docker(['network','rm',network]);clearInterval(keepAlive);}})();
