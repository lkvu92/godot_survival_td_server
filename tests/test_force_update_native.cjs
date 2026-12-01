// Opt-in native Nakama smoke. Creates and removes only its own ephemeral Docker resources.
const fs=require('fs'),path=require('path'),assert=require('assert'),{execFileSync}=require('child_process');
const root=path.resolve(__dirname,'..'),suffix=Date.now()+'-'+process.pid;
const network='c121-test-'+suffix,pg='c121-pg-'+suffix,app='c121-nakama-'+suffix;
for(const name of [network,pg,app])if(!/^c121-[a-z0-9-]+$/.test(name))throw Error('Invalid test resource name');
const created={network:false,pg:false,app:false};
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options}).trim();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sql=text=>docker(['exec','-i',pg,'psql','-X','-q','-A','-t','-U','postgres','-d','nakama','-v','ON_ERROR_STOP=1','-f','-'],{input:text});
let base='';
async function http(route,body,authorization){
  const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const text=await response.text();if(!response.ok)throw Error('HTTP '+response.status+': '+text);return text?JSON.parse(text):{};
}
const keepAlive=setInterval(()=>{},1000);
(async()=>{try{
  console.log('Native smoke: provisioning isolated PostgreSQL and Nakama 3.24.2');
  docker(['network','create',network]);created.network=true;
  docker(['run','-d','--name',pg,'--network',network,'--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine']);created.pg=true;
  let ready=false;
  for(let i=0;i<30;i++){try{docker(['exec',pg,'pg_isready','-U','postgres','-d','nakama']);ready=true;break;}catch(_e){await sleep(500);}}
  assert(ready,'test PostgreSQL readiness');
  docker(['run','--rm','--network',network,'--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','migrate','up','--database.address','postgres@'+pg+':5432/nakama']);
  const startNakama=(environmentArgs=[])=>docker(['run','-d','--name',app,'--network',network,'-p','127.0.0.1::7350','--mount','type=bind,src='+path.join(root,'nakama/data')+',dst=/nakama/data,readonly',
    '--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','--name','c143test','--database.address','postgres@'+pg+':5432/nakama',
    '--socket.max_request_size_bytes','8388608','--runtime.path','/nakama/data','--runtime.js_entrypoint','build/index.js','--runtime.env','MULTI_SERVER_ENABLED=true',
    '--runtime.env','CONFIG_ADMIN_USER_ID=00000000-0000-0000-0000-000000000143','--runtime.env','MONETIZATION_MODE=mock',
    ...environmentArgs,
    '--runtime.http_key','c121-test-key','--runtime.env','MONETIZATION_VERIFIER_SECRET=c121-test-secret',
    '--runtime.env','ADMOB_REWARDED_UNIT_ID_DEVELOP=c121-test-unit','--logger.level','WARN']);
  startNakama();created.app=true;
  const port=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  assert(/^\d+$/.test(port));base='http://127.0.0.1:'+port;
  ready=false;for(let i=0;i<40;i++){try{await http('/healthcheck');ready=true;break;}catch(_e){if(i>2&&docker(['inspect','-f','{{.State.Running}}',app])!=='true')break;await sleep(500);}}
  if(!ready)throw Error('Nakama did not initialize: '+docker(['logs',app]));
  const runSeed=()=>execFileSync('python',['-B',path.join(root,'nakama/seed_all.py')],{encoding:'utf8',timeout:120000,
    env:{...process.env,NAKAMA_URL:base,NAKAMA_SEED_URL:'',NAKAMA_HTTP_KEY:'c121-test-key',NAKAMA_SEED_TIMEOUT:'90'}});
  assert(runSeed().includes('committed atomically'),'initialize fresh test DB before installing migration/player fixtures');
  console.log('Native smoke: runtime initialized; verifying authenticated scoped RPCs');
  sql(`INSERT INTO users(id,username,custom_id) VALUES('00000000-0000-0000-0000-000000000143','c143admin','c121-native-${suffix}')`);
  const auth=await http('/v2/account/authenticate/custom?create=true',{id:'c121-native-'+suffix},'Basic '+Buffer.from('defaultkey:').toString('base64'));
  const claims=JSON.parse(Buffer.from(auth.token.split('.')[1],'base64url').toString());
  const uid=claims.uid;assert(/^[a-f0-9-]{36}$/.test(uid));
  const call=async(id,body)=>{const response=await http('/v2/rpc/'+id,JSON.stringify({app_version:'999.0.0',config_version:1,...body}),'Bearer '+auth.token);return JSON.parse(response.payload);};
  sql(`INSERT INTO game_servers(server_id,display_name,status,allow_new_characters) VALUES('s001','Force update fixture','open',TRUE);
    INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${uid}','s001',1,'ready');`);
  const scope={server_id:'s001',generation:1,platform:'android',app_version:'1.1.0'};
  const before=await call('get_config_bootstrap',scope);
  assert(['ok','soft_update'].includes(before.status),JSON.stringify(before));
  const version=Number(sql('SELECT MAX(config_version) FROM remote_config_releases'))+1;
  sql(`INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url)
    SELECT ${version},jsonb_set(snapshot,'{system}',(snapshot->'system')||'{"min_app_version":"1.2.0","latest_app_version":"1.3.0","store_urls":{"android":"https://play.google.com/current","ios":"https://apps.apple.com/current"}}'::jsonb),'1.2.0','1.3.0','https://play.google.com/fallback'
    FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;`);
  const fingerprint=()=>sql("SELECT md5(COALESCE(string_agg(value::TEXT||version,',' ORDER BY collection,key,user_id),'')) FROM storage");
  const state=fingerprint();
  for(const id of ['set_player_avatar','prepare_combat_items','settle_combat_items','forfeit_combat_items','get_element_upgrade_state','get_game_config','start_stage']) {
    const result=await call(id,{...scope,table:'all',avatar_url:'hero_2'});
    assert.equal(result.status,'force_update',id+': '+JSON.stringify(result));
    assert.equal(result.code,426);assert.equal(result.store_url,'https://play.google.com/current');
    assert.equal(result.config_version,version);assert.equal(result.config,undefined);
  }
  assert.equal(fingerprint(),state,'Rejected requests cannot mutate player Storage');
  for(const platform of ['android','ios']) {
    const result=await call('get_config_bootstrap',{...scope,platform});
    assert.equal(result.status,'force_update');assert.equal(result.code,426);
    assert.equal(result.store_url,platform==='ios'?'https://apps.apple.com/current':'https://play.google.com/current');
  }
  assert.equal((await call('get_config_bootstrap',{...scope,app_version:'1.2.0'})).status,'soft_update');
  assert.equal((await call('get_config_bootstrap',{...scope,app_version:'1.3.0'})).status,'ok');
  assert.equal((await call('admin_config_get',{app_version:'1.1.0'})).success,true,'Admin can still correct config');
  assert.equal((await call('session_status',{app_version:'1.1.0'})).success,true);
  console.log('PASS native force update: authenticated Nakama, published-release race, legacy and gated RPCs, no Storage writes, Android/iOS URLs, minimum/latest boundary, admin/session exemptions');
}finally{
  clearInterval(keepAlive);
  // Exact generated names only. No existing project/container/volume is removed.
  for(const [flag,name] of [['app',app],['pg',pg]])if(created[flag])docker(['rm','-f',name]);
  if(created.network)docker(['network','rm',network]);
}})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
