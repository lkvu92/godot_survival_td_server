// Opt-in native Nakama smoke. Creates and removes only its own ephemeral Docker resources.
const fs=require('fs'),path=require('path'),assert=require('assert'),{execFileSync}=require('child_process');
const root=path.resolve(__dirname,'..'),suffix=Date.now()+'-'+process.pid;
const {migrationSql}=require('../tools/migrate_s1.cjs');
const network='c271-test-'+suffix,pg='c271-pg-'+suffix,app='c271-nakama-'+suffix;
for(const name of [network,pg,app])if(!/^c271-[a-z0-9-]+$/.test(name))throw Error('Invalid test resource name');
const standby=app+'-standby';
const created={network:false,pg:false,app:false,standby:false};
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options}).trim();
const journalEnabled=process.env.C309_JOURNAL_TEST==='true';
const gap=journalEnabled||process.env.C309_WAL_GAP==='true';
const archive=gap||process.env.C309_WAL_TEST==='true'?require('./c309_payment_archive.cjs')(docker,pg,network):null;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sql=text=>docker(['exec','-i',pg,'psql','-X','-q','-A','-t','-U','postgres','-d','nakama','-v','ON_ERROR_STOP=1','-f','-'],{input:text});
let base='';
async function http(route,body,authorization,origin=base){
  const response=await fetch(origin+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const text=await response.text();if(!response.ok)throw Error('HTTP '+response.status+': '+text);return text?JSON.parse(text):{};
}
const keepAlive=setInterval(()=>{},1000);
(async()=>{try{
  console.log('Native smoke: provisioning isolated PostgreSQL and Nakama 3.24.2');
  docker(['network','create',network]);created.network=true;
  if(archive){
    docker(['volume','create',archive.volume]);
    created.volume=true;
    archive.init();
  }
  docker(['run','-d','--name',pg,'--network',network,'--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama',...(archive?archive.source:['postgres:16-alpine'])]);created.pg=true;
  let ready=false;
  for(let i=0;i<30;i++){try{docker(['exec',pg,'pg_isready','-h','127.0.0.1','-U','postgres','-d','nakama']);ready=true;break;}catch(_e){await sleep(500);}}
  assert(ready,'test PostgreSQL readiness');
  if(archive)archive.prepare();
  docker(['run','--rm','--network',network,'--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','migrate','up','--database.address','postgres@'+pg+':5432/nakama']);
  const startNode=(name,nodeId,database='nakama')=>docker(['run','-d','--name',name,'--network',network,'-p','127.0.0.1::7350','--mount','type=bind,src='+path.join(root,'nakama/data')+',dst=/nakama/data,readonly',
    '--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','--name',nodeId,'--database.address','postgres@'+pg+':5432/'+database,
    '--socket.max_request_size_bytes','33554432','--socket.write_timeout_ms','120000','--runtime.path','/nakama/data','--runtime.js_entrypoint','build/index.js','--runtime.env','MULTI_SERVER_ENABLED=true',
    '--runtime.env','CONFIG_ADMIN_USER_ID=00000000-0000-0000-0000-000000000143','--runtime.env','MONETIZATION_MODE=production',
    '--runtime.http_key','c271-test-key','--runtime.env','MONETIZATION_VERIFIER_SECRET=c271-test-secret',
    '--runtime.env','ADMOB_REWARDED_UNIT_ID_DEVELOP=c271-test-unit','--logger.level','WARN']);
  startNode(app,'c271test');created.app=true;
  const port=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  assert(/^\d+$/.test(port));base='http://127.0.0.1:'+port;
  ready=false;for(let i=0;i<40;i++){try{await http('/healthcheck');ready=true;break;}catch(_e){if(i>2&&docker(['inspect','-f','{{.State.Running}}',app])!=='true')break;await sleep(500);}}
  if(!ready)throw Error('Nakama did not initialize: '+docker(['logs',app]));
  console.log('Native smoke: runtime initialized; verifying authenticated scoped RPCs');
  sql(`INSERT INTO users(id,username,custom_id) VALUES('00000000-0000-0000-0000-000000000143','c143admin','c271-native-${suffix}')`);
  const auth=await http('/v2/account/authenticate/custom?create=true',{id:'c271-native-'+suffix},'Basic '+Buffer.from('defaultkey:').toString('base64'));
  const claims=JSON.parse(Buffer.from(auth.token.split('.')[1],'base64url').toString());
  const uid=claims.uid;assert(/^[a-f0-9-]{36}$/.test(uid));
  const call=async(id,body,origin=base)=>{const response=await http('/v2/rpc/'+id,JSON.stringify({app_version:'999.0.0',config_version:1,...body}),'Bearer '+auth.token,origin);return JSON.parse(response.payload);};

  sql(fs.readFileSync(path.join(root,'migrations/378_c366_profession_skill_scaling.sql'),'utf8'));
  const runSeed=()=>execFileSync('python',['-B',path.join(root,'nakama/seed_all.py')],{encoding:'utf8',timeout:120000,
    env:{...process.env,NAKAMA_URL:base,NAKAMA_SEED_URL:'',NAKAMA_HTTP_KEY:'c271-test-key',NAKAMA_SEED_TIMEOUT:'90'}});
  try {
    assert(runSeed().includes('committed atomically'));
  } catch (seedErr) {
    console.error('Nakama logs on seed failure:\n' + docker(['logs', '--tail', '40', app]));
    throw seedErr;
  }
  sql(`UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,payment_enabled}','false');
    INSERT INTO game_servers(server_id,display_name,status,allow_new_characters,config_version) SELECT 's001','C271 fixture','open',TRUE,MAX(config_version) FROM remote_config_releases;
    INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${uid}','s001',1,'ready');
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_profiles','s001:g1:main','${uid}','{"resources":{"gems":0}}','fixture',0,0);
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_inventory','s001:g1:items','${uid}','{"items":[]}','fixture',0,0),('player_heroes','s001:g1:states','${uid}','{"heroes":[]}','fixture',0,0); INSERT INTO game_store_products(product_id,pack_id,display_name,active) VALUES('c271pack','c271pack','Test pack',TRUE);`);
  const bridge=async body=>http('/v2/rpc/google_play_delivery?http_key=c271-test-key&unwrap=true',{verifier_secret:'c271-test-secret',...body});
  assert.equal((await bridge({action:'lease'})).success,true);
  const health=await bridge({action:'health'});
  assert.equal(health.success,true,JSON.stringify(health));
  assert.equal(Number(health.stats.review_count),0);
  assert.equal(Number(health.stats.outstanding),0);
  assert.equal(Number(health.stats.oldest_paid_seconds),0);
  const noSecret=await http('/v2/rpc/google_play_delivery?http_key=c271-test-key&unwrap=true',{action:'lease'});assert.equal(noSecret.code,403);
  // C309: fail at the transport boundary before the service handler runs.
  await assert.rejects(call('google_play_delivery',{action:'lease',verifier_secret:'c271-test-secret'}),/^Error: HTTP 403: .*Forbidden/);
  const {createHash}=require('crypto');
  const hash=n=>createHash('sha256').update('native-c271-'+n).digest('hex');
  const order=n=>'native-c271-order-'+n;
  const rollbackSmoke=process.argv.includes('--c379');
  if(rollbackSmoke){
    for(const name of ['277_economy.sql','277_storage_bridge.sql','425_c271_multi_asset_debt.sql','426_c379_forced_rollback.sql','427_c271_refund_projection.sql']){
      sql(fs.readFileSync(path.join(root,'migrations',name),'utf8'));
    }
    sql(`INSERT INTO c379.enrollment(owner_id,realm,gen,enabled) VALUES('${uid}','s001',1,true)`);
  }
  const verifyAnchors=n=>{
    const anchorOrder=typeof n==='number'?order(n):n;
    assert(/^[a-zA-Z0-9:_-]+$/.test(anchorOrder));
    const captured=JSON.parse(sql(`SELECT json_agg(kind ORDER BY id) FROM c379.snapshots
      WHERE owner_id='${uid}' AND scope='s001:g1' AND ref='${anchorOrder}' AND seal=c379.snapshot_seal(snapshots)`));
    assert.deepEqual(captured,['PRE_CHECKOUT','PRE_GRANT'],'one pair per recovered order '+n);
    assert.equal(sql(`SELECT count(*) FROM c379.capture_errors WHERE ref='${anchorOrder}'`),'0');
  };
  const make=async(n,status='pending')=>{
    sql(`UPDATE monetization_purchase_orders SET status='expired' WHERE status='pending'; INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,target_server_id,target_generation)
      VALUES('${order(n)}','${uid}','c271pack','${status}','[{"reward_type":"currency","reward_id":"gems","quantity":100},{"reward_type":"entitlement","reward_id":"no_ads_seconds","quantity":3600}]','consumable',500,'production','android','play.c271pack','s001',1)`);
    const r=await bridge({action:'enqueue',token_hash:hash(n),encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',package_name:'vn.fixture.test',product_id:'play.c271pack',expected_order_id:order(n),expected_user_id:uid});assert.equal(r.success,true,JSON.stringify(r));
  };
  const lease=async()=>{const r=await bridge({action:'lease',limit:20});assert.equal(r.success,true,JSON.stringify(r));return r.jobs;};
  const verified=n=>({state:'PURCHASED',package_name:'vn.fixture.test',product_id:'play.c271pack',order_id:order(n),user_id:uid,transaction_id:'GPA.fixture.'+n,quantity:1,test_purchase:false});
  const apply=async(job,v)=>bridge({action:'apply',token_hash:job.token_hash,lease_id:job.lease_id,verified:v});
  await make(1);
  const [j]=await lease();assert(j);
  assert.equal((await lease()).length,0,'live lease excluded');
  assert.equal((await apply({...j,lease_id:'stale'},verified(1))).code,409);
  const first=await apply(j,verified(1));assert.equal(first.delivered,true,JSON.stringify(first));
  const effects=()=>sql(`SELECT jsonb_build_array((SELECT COUNT(*) FROM monetization_purchases),(SELECT COUNT(*) FROM storage WHERE collection='player_purchase_grants'),(SELECT COUNT(*) FROM storage WHERE collection='player_mail' AND value->>'source_type'='purchase'),(SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${uid}'))`);
  const before=effects();
  // Abrupt process loss after committed delivery and before Google finalization.
  docker(['kill','--signal','KILL',app]);docker(['start',app]);
  base='http://127.0.0.1:'+docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  for(let i=0;i<40;i++){try{await http('/healthcheck');break;}catch(_e){await sleep(250);}}
  sql(`UPDATE payment_delivery_jobs SET lease_until=NOW()-INTERVAL '1 second'; UPDATE game_servers SET status='maintenance' WHERE server_id='s001';`);
  const [resumed]=await lease();assert.notEqual(resumed.lease_id,j.lease_id);
  assert.equal((await apply(j,verified(1))).code,409,'old worker fenced after restart');
  assert.equal((await apply(resumed,verified(1))).delivered,true,'delivered order can finalize during maintenance');
  assert.equal(effects(),before,'restart and replay cannot add effects or no-ads duration');
  assert.equal((await bridge({action:'finalized',token_hash:hash(1),lease_id:resumed.lease_id})).success,true);
  assert.equal((await lease()).length,0,'complete jobs are not leased');
  console.log('PASS native delivery, abrupt restart, expired lease fencing, finalization under maintenance and no repeated effects');
  sql(`UPDATE game_servers SET status='open' WHERE server_id='s001';`);
  await make(2);const [pending]=await lease();
  assert.equal((await apply(pending,{state:'PENDING',package_name:'vn.fixture.test'})).delivered,false);
  assert.equal(effects(),before,'PENDING has no rewards');
  assert.equal((await lease()).length,0,'PENDING respects retry backoff');
  const wake=await bridge({action:'enqueue',token_hash:hash(2),encrypted_token:pending.encrypted_token,package_name:'vn.fixture.test',product_id:'play.c271pack'});
  assert(wake.queued && !wake.created);
  const [woken]=await lease();
  assert.equal(woken.token_hash,hash(2),'fresh RTDN wakes pending job for verification');
  assert.equal((await apply(woken,{state:'PENDING',package_name:'vn.fixture.test'})).delivered,false);
  assert.equal(effects(),before,'notification alone cannot grant');
  assert.equal((await call('admin_order_fulfill',{order_id:order(2),reason:'support reviewed'})).code,409,'pending payment cannot be compensated');
  await make(3,'expired');const [expired]=await lease();assert.equal((await apply(expired,verified(3))).review,true);assert.equal(effects(),before);
  await make(4);const [bad]=await lease();assert.equal((await apply(bad,{...verified(4),user_id:'wrong-owner'})).review,true);assert.equal(effects(),before);
  await make(5);const [canceled]=await lease();await apply(canceled,{...verified(5),state:'CANCELED',test_purchase:true});assert.equal(effects(),before);
  assert.equal(sql(`SELECT accounting_class FROM monetization_purchase_orders WHERE id='${order(5)}' AND is_test_purchase`).trim(),'sandbox_test');
  await make(6);const [qty]=await lease();assert.equal((await apply(qty,{...verified(6),quantity:2})).review,true);assert.equal(effects(),before);
  console.log('PASS native PENDING/canceled/expired/wrong owner/multi-quantity: no extra effects; admin cannot bypass pending Google payment');
  // Requeue provider retry atomically with audit; request cannot select new rewards.
  await make(7);const [retry]=await lease();await bridge({action:'retry',token_hash:hash(7),lease_id:retry.lease_id,reason:'PROVIDER_RETRY'});
  assert.equal((await call('admin_order_fulfill',{order_id:order(7),reason:'x'})).code,400);
  const retryState=()=>sql(`SELECT to_jsonb(j)::text FROM payment_delivery_jobs j WHERE token_hash='${hash(7)}'`);
  const beforeRequeue=retryState();
  sql(`ALTER TABLE payment_delivery_audit ADD CONSTRAINT fixture_requeue_audit_failure CHECK (action <> 'admin_retry')`);
  try {
    await assert.rejects(call('admin_order_fulfill',{order_id:order(7),reason:'Verified support retry'}),/HTTP 500/);
    assert.equal(retryState(),beforeRequeue);
    assert.equal(sql(`SELECT COUNT(*) FROM payment_delivery_audit WHERE order_id='${order(7)}'`),'0');
  } finally {
    sql('ALTER TABLE payment_delivery_audit DROP CONSTRAINT fixture_requeue_audit_failure');
  }
  const queued=await call('admin_order_fulfill',{order_id:order(7),reason:'Verified support retry'});assert.equal(queued.success,true,JSON.stringify(queued));
  const updatedRetry=JSON.parse(retryState());
  assert.equal(updatedRetry.status,'queued');
  assert.equal(updatedRetry.revision,JSON.parse(beforeRequeue).revision+1);
  const retryAudit=JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('actor',actor,'action',action,'order_id',order_id,
    'token_hash',token_hash,'reason',reason,'job_revision',job_revision)) FROM payment_delivery_audit WHERE order_id='${order(7)}'`));
  assert.deepStrictEqual(retryAudit,[{actor:uid,action:'admin_retry',order_id:order(7),token_hash:hash(7),
    reason:'Verified support retry',job_revision:updatedRetry.revision}]);
  assert.equal(effects(),before);
  const [next]=await lease();
  const primaryBase=base;
  startNode(standby,'c309standby');created.standby=true;
  const secondaryPort=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',standby]);
  assert(/^\d+$/.test(secondaryPort));
  const standbyBase='http://127.0.0.1:'+secondaryPort;
  base=standbyBase;
  for(let i=0;i<40;i++){try{await http('/healthcheck');break;}catch{await sleep(250);}}
  await http('/healthcheck');
  base=primaryBase;
  // A loopback relay discards the acknowledgement only after the primary replies.
  let accepted=0,relayError;
  const relay=require('node:http').createServer(async(req,res)=>{
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(body.action,'apply');
      assert.equal((await bridge(body)).delivered,true);
      accepted++;
    }catch(e){relayError=e;}finally{res.destroy();}
  });
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve));
  try{
    await assert.rejects(fetch('http://127.0.0.1:'+relay.address().port+'/',{
      method:'POST',body:JSON.stringify({action:'apply',token_hash:next.token_hash,
        lease_id:next.lease_id,verified:verified(7)}),signal:AbortSignal.timeout(8000)
    }),e=>e.cause?.code==='UND_ERR_SOCKET'||e.cause?.code==='ECONNRESET');
    if(relayError)throw relayError;
    assert.equal(accepted,1);
  }finally{await new Promise(resolve=>relay.close(resolve));}
  const afterTwo=effects();
  assert.deepEqual(JSON.parse(afterTwo).slice(0,3),[2,2,2]);
  docker(['kill','--signal','KILL',app]);
  base=standbyBase;
  assert.equal(effects(),afterTwo);
  assert.equal((await apply(next,verified(7))).delivered,true);
  assert.equal(effects(),afterTwo,'standby reconciliation cannot duplicate committed effects');
  console.log('PASS committed acknowledgement lost, primary stopped, standby reconciled purchase, grant, mail and no-ads');
  // Reapplying same live lease (e.g. bridge response lost) stays idempotent.
  const parallel=await Promise.all([apply(next,verified(7)),apply(next,verified(7))]);assert(parallel.every(r=>r.delivered),JSON.stringify(parallel));assert.equal(effects(),afterTwo);
  if(rollbackSmoke){
    verifyAnchors(7);
    console.log('PASS C379 worker grant on primary, lost response and replay on standby keep one sealed anchor pair');
  }
  const inbox=await call('mail_list',{server_id:'s001',generation:1});assert.equal(inbox.success,true,JSON.stringify(inbox));
  const id=inbox.mails.find(m=>m.source_type==='purchase').id;
  const claimsResult=await Promise.all([call('mail_claim',{server_id:'s001',generation:1,id}),call('mail_claim',{server_id:'s001',generation:1,id})]);assert(claimsResult.some(r=>r.success),JSON.stringify(claimsResult));
  assert.equal((await call('mail_claim',{server_id:'s001',generation:1,id})).already_claimed,true);
  assert.equal(sql(`SELECT value->'resources'->>'gems' FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s001:g1:main'`),'100');

  docker(['start',app]);
  const recoveredPort=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  assert(/^\d+$/.test(recoveredPort));
  const recoveredBase='http://127.0.0.1:'+recoveredPort;
  assert.notEqual(recoveredBase,standbyBase);
  for(let i=0;i<40;i++){try{await http('/healthcheck',undefined,undefined,recoveredBase);break;}catch{await sleep(250);}}
  await http('/healthcheck',undefined,undefined,recoveredBase);
  const second=inbox.mails.find(m=>m.source_type==='purchase'&&m.id!==id);
  assert(second);
  const claim={server_id:'s001',generation:1,id:second.id};
  const both=[recoveredBase,standbyBase];
  // C309 T06. Hold the archive consumer so COPY overlaps both claims deterministically.
  const backup=process.env.C309_BACKUP_TEST==='true';
  const snapshot=`SELECT
    (SELECT count(*) FROM monetization_purchases),
    (SELECT count(*) FROM storage WHERE collection='player_purchase_grants'),
    (SELECT count(*) FROM storage WHERE collection='player_mail' AND value->>'source_type'='purchase'),
    (SELECT count(*) FROM storage WHERE collection='player_mail' AND value->>'source_type'='purchase' AND value->>'claimed_at_ms' IS NOT NULL),
    (SELECT value->'resources'->>'gems' FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s001:g1:main'),
    (SELECT sum(exp) FROM player_vip_credits WHERE user_id='${uid}')`;
  const copying=()=>sql("SELECT count(*) FROM pg_stat_progress_copy WHERE relid='c309_padding'::regclass AND command='COPY TO'")==='1';
  if(backup){
    assert.equal(sql(snapshot),'2|2|2|1|100|1000');
    sql("CREATE TABLE c309_padding AS SELECT repeat('x',4096) AS data FROM generate_series(1,2048)");
    docker(['exec','-d',pg,archive?'bash':'sh','-ec',`
      set -o pipefail
      pg_dump -U postgres -d nakama -Fc -Z0 | (
        dd bs=4096 count=512 iflag=fullblock of=/tmp/snapshot.dump
        for i in $(seq 1 300); do
          if test -f /tmp/resume; then exec cat >> /tmp/snapshot.dump; fi
          sleep 0.1
        done
        exit 1
      )
      touch /tmp/complete`]);
    for(let i=0;i<40&&!copying();i++)await sleep(100);
    assert(copying(),'pg_dump COPY must be active before claims');
  }
  const race=await Promise.all(both.map(origin=>call('mail_claim',claim,origin)));
  assert(race.some(r=>r.success&&!r.already_claimed),'one node must commit the grant');
  for(const origin of both){
    assert.equal((await call('mail_claim',claim,origin)).already_claimed,true);
  }
  assert.equal(sql(`SELECT value->'resources'->>'gems' FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s001:g1:main'`),'200');
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE user_id='${uid}' AND collection='player_mail' AND value->>'source_type'='purchase' AND value->>'claimed_at_ms' IS NOT NULL`),'2');
  assert.equal(sql(`SELECT SUM(exp) FROM player_vip_credits WHERE user_id='${uid}'`),'1000');
  assert.equal(effects(),afterTwo);
  if(backup){
    assert(copying(),'pg_dump COPY must still be active after claims');
    assert.equal(sql(snapshot),'2|2|2|2|200|1000');
    docker(['exec',pg,'touch','/tmp/resume']);
    docker(['exec',pg,'sh','-ec','for i in $(seq 1 150); do test ! -f /tmp/complete || exit 0; sleep 0.1; done; exit 1']);
    docker(['exec',pg,'createdb','-U','postgres','c309_restore']);
    docker(['exec',pg,'pg_restore','--exit-on-error','-U','postgres','-d','c309_restore','/tmp/snapshot.dump']);
    const restored=(statement=snapshot)=>docker(['exec',pg,'psql','-XAt','-U','postgres','-d','c309_restore','-c',statement]);
    assert.equal(restored(),'2|2|2|1|100|1000');
    assert.equal(sql(snapshot),'2|2|2|2|200|1000');
    console.log('PASS C309 backup overlapped claims, restored pre-claim state, live state intact');
    const recovery=app+'-restore';
    startNode(recovery,'c309restore','c309_restore');
    try{
      const port=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',recovery]);
      assert(/^\d+$/.test(port));
      const origin='http://127.0.0.1:'+port;
      for(let i=0;i<40;i++){
        try{await http('/healthcheck',undefined,undefined,origin);break;}catch{await sleep(250);}
      }
      await http('/healthcheck',undefined,undefined,origin);
      const restoredCall=(name,body)=>call(name,body,origin);
      const mailbox=await restoredCall('mail_list',{server_id:'s001',generation:1});
      assert.deepEqual(mailbox.mails.filter(m=>m.source_type==='purchase').map(m=>m.id).sort(),[id,second.id].sort());
      const keys="SELECT collection,key FROM storage WHERE collection='player_purchase_grants' OR (collection='player_mail' AND value->>'source_type'='purchase') ORDER BY collection,key";
      const expected=sql(keys);
      assert.equal(restored(keys),expected);
      assert.equal((await restoredCall('mail_claim',{...claim,id})).already_claimed,true);
      assert.equal(restored(),'2|2|2|1|100|1000');
      const replay=await restoredCall('mail_claim',claim);
      assert(replay.success&&!replay.already_claimed);
      assert.equal(restored(),'2|2|2|2|200|1000');
      assert.equal((await restoredCall('mail_claim',claim)).already_claimed,true);
      assert.equal(restored(keys),expected);
      assert.equal(restored(),sql(snapshot));
      assert.equal(sql(snapshot),'2|2|2|2|200|1000');
      console.log('PASS C309 restored Nakama replayed only the missing claim, retries preserved both grants and balances');
      // Simulate a trusted order journal by preserving the original fixture row before delivery.
      if(archive)archive.backup();
      await make(8);
      const journal=sql(`SELECT encode(convert_to(to_jsonb(o)::text,'UTF8'),'hex')
        FROM monetization_purchase_orders o WHERE id='${order(8)}'`);
      assert(/^[a-f0-9]+$/.test(journal));
      const recoveryBridge=body=>http('/v2/rpc/google_play_delivery?http_key=c271-test-key&unwrap=true',
        {...body,verifier_secret:'c271-test-secret'},undefined,origin);
      const enqueue={action:'enqueue',token_hash:hash(8),encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
        package_name:'vn.fixture.test',product_id:'play.c271pack',expected_order_id:order(8),expected_user_id:uid};
      const getJob=async()=>{
        const {jobs}=await recoveryBridge({action:'lease',limit:20});
        const matches=jobs.filter(j=>j.token_hash===hash(8));
        assert.equal(matches.length,1);
        return matches[0];
      };
      const deliver=job=>recoveryBridge({action:'apply',token_hash:hash(8),lease_id:job.lease_id,verified:verified(8)});
      const retryOrder=()=>restoredCall('admin_order_fulfill',{order_id:order(8),reason:'Fixture journal verified'});
      assert((await recoveryBridge(enqueue)).success);
      const missing=await getJob();
      const rejected=await deliver(missing);
      assert(rejected.review && !rejected.delivered);
      assert((await recoveryBridge(enqueue)).success);
      assert.equal(restored(`SELECT status,last_error,delivery_completed_at IS NULL FROM payment_delivery_jobs WHERE token_hash='${hash(8)}'`),
        'review|ORIGINAL_ORDER_NOT_FOUND|t');
      assert.equal((await retryOrder()).code,404);
      assert.equal(restored(),'2|2|2|2|200|1000');
      restored(`INSERT INTO monetization_purchase_orders SELECT * FROM jsonb_populate_record(
        NULL::monetization_purchase_orders,convert_from(decode('${journal}','hex'),'UTF8')::jsonb)`);
      const queued=await retryOrder();
      assert(queued.success,JSON.stringify(queued));
      assert.equal(restored(`SELECT count(*) FROM payment_delivery_audit WHERE order_id='${order(8)}' AND action='admin_retry'`),'1');
      const fresh=await getJob();
      assert.notEqual(fresh.lease_id,missing.lease_id);
      assert.equal((await deliver(missing)).code,409);
      assert((await deliver(fresh)).delivered);
      assert((await deliver(fresh)).delivered);
      assert.equal(restored(),'3|3|3|2|200|1500');
      assert((await recoveryBridge({action:'finalized',token_hash:hash(8),lease_id:fresh.lease_id})).success);
      assert((await recoveryBridge(enqueue)).success);
      assert.equal(restored(`SELECT status FROM payment_delivery_jobs WHERE token_hash='${hash(8)}'`),'complete');
      const latest=await restoredCall('mail_list',{server_id:'s001',generation:1});
      const newMails=latest.mails.filter(m=>m.source_type==='purchase' && ![id,second.id].includes(m.id));
      assert.equal(newMails.length,1);
      const lastClaim={...claim,id:newMails[0].id};
      const paid=await restoredCall('mail_claim',lastClaim);
      assert(paid.success&&!paid.already_claimed);
      assert.equal((await restoredCall('mail_claim',lastClaim)).already_claimed,true);
      assert.equal(restored(),'3|3|3|3|300|1500');
      assert.equal(sql(snapshot),'2|2|2|2|200|1000');
      console.log('PASS C309 missing post-snapshot order held for review, journal restored, audited retry delivered once');

    }finally{
      docker(['rm','-f',recovery]);
    }
  }
  console.log('PASS concurrent cross-node claim after failback, two receipts, two claimed mails, 200 gems and 1000 VIP');

  if(!backup){
    if(archive)archive.backup();
    await make(8);
  }
  sql(`CREATE FUNCTION c271_interrupt_ledger() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id='${order(8)}' THEN RAISE EXCEPTION 'fixture interruption'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER c271_interrupt BEFORE INSERT ON monetization_purchases FOR EACH ROW EXECUTE FUNCTION c271_interrupt_ledger();`);
  const [interrupted]=await lease();const partial=await apply(interrupted,verified(8));assert.equal(partial.delivered,false,JSON.stringify(partial));
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE collection='player_purchase_grants'`),'3','Storage grant commits before failed SQL ledger');
  assert.equal(sql(`SELECT COUNT(*) FROM monetization_purchases`),'2','failed SQL transaction rolls back');
  sql(`DROP TRIGGER c271_interrupt ON monetization_purchases; DROP FUNCTION c271_interrupt_ledger(); UPDATE payment_delivery_jobs SET next_attempt_at=NOW() WHERE token_hash='${hash(8)}';`);
  const [repair]=await lease();assert.equal((await apply(repair,verified(8))).delivered,true);
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE collection='player_mail' AND value->>'source_type'='purchase'`),'3','repair cannot send another mail');
  assert.equal(sql(`SELECT COUNT(*) FROM monetization_purchases`),'3');
  assert.equal(sql(`SELECT SUM(exp) FROM player_vip_credits WHERE user_id='${uid}'`),'1500','immutable VIP snapshot credited once per purchase');
  sql(`DELETE FROM player_vip_credits WHERE purchase_id=(SELECT id FROM monetization_purchases WHERE request_id='${order(8)}')`);
  assert.equal((await apply(repair,verified(8))).delivered,true,'VIP completion repaired before ack');
  if(rollbackSmoke){
    verifyAnchors(8);
    console.log('PASS C379 failed SQL phase, VIP repair, no second PRE_GRANT');
  }
  assert.equal(sql(`SELECT SUM(exp) FROM player_vip_credits WHERE user_id='${uid}'`),'1500');
  console.log('PASS native committed Storage / failed SQL repair and missing VIP credit repair without repeated mail');
  console.log('PASS native admin queue/audit, parallel reapply, exactly one mail claim, disabled checkout does not block paid recovery');
  if(!archive){
    const {enqueueNotification}=await import('../services/monetization-verifier/src/purchase_recovery.js');
    const key=require('node:crypto').randomBytes(32);
    const notify=(n,refundType)=>enqueueNotification({notification:{packageName:'vn.fixture.test',
      voidedPurchaseNotification:{productType:2,refundType,purchaseToken:'native-c271-'+n}},
      packageName:'vn.fixture.test',key,bridge});
    const retryRefund=n=>call('admin_order_fulfill',{order_id:order(n),reason:'Fixture recovery check'});
    const state=n=>sql(`SELECT status,last_error FROM payment_delivery_jobs WHERE token_hash='${hash(n)}'`);
    await make(10);
    const active=(await lease()).find(item=>item.token_hash===hash(10));
    assert(active);
    for(let i=0;i<2;i++)assert((await notify(10,2)).success);
    assert.equal(state(10),'review|PARTIAL_REFUND_REVIEW');
    assert.equal((await apply(active,verified(10))).code,409);
    assert.equal((await retryRefund(10)).code,409,'partial refund must remain under review');
    assert.equal(state(10),'review|PARTIAL_REFUND_REVIEW');
    assert.equal(sql(`SELECT count(*) FROM payment_delivery_audit WHERE order_id='${order(10)}'`),'0');
    const mail=()=>sql(`SELECT value->>'id' FROM storage WHERE collection='player_mail' AND value->>'source_id'='purchase:${hash(8)}'`);
    const lastId=mail();
    assert(lastId);
    const beforeVoid=JSON.parse(effects());
    assert((await notify(8,1)).success);
    const firstVoid=effects();
    assert.equal(beforeVoid[3]-JSON.parse(firstVoid)[3],3600);
    const version=()=>sql(`SELECT version FROM storage WHERE collection='player_mail' AND value->>'source_id'='purchase:${hash(8)}'`);
    const expiredVersion=version();
    for(const kind of [1,2])assert((await notify(8,kind)).success);
    assert.equal(version(),expiredVersion,'duplicate void must not reset mail expiry');
    assert.equal(state(8),'blocked|PAYMENT_REVOKED');
    assert.equal((await retryRefund(8)).code,409);
    assert.equal((await apply(repair,verified(8))).code,409);
    assert.equal((await call('mail_claim',{...claim,id:lastId})).code,'MAIL_EXPIRED');
    assert.equal(effects(),firstVoid);
    assert.equal(sql(`SELECT count(*) FROM server_financial_inbox WHERE event_id='void:${hash(8)}'`),'1');
    assert.equal(sql(snapshot),'3|3|3|2|200|1500');
    console.log('PASS C309 partial refund fences admin and stale worker, repeated void expires mail and revokes no-ads once');
    // A claimed consumable is routed to financial review, never deducted blindly.
    const claimedVersion=()=>sql(`SELECT version FROM storage WHERE collection='player_mail'
      AND value->>'source_id'='purchase:${hash(1)}' AND value->>'claimed_at_ms' IS NOT NULL`);
    const priorVersion=claimedVersion();
    assert(priorVersion);
    const priorExpiry=JSON.parse(effects())[3];
    for(const kind of [1,1,2])assert((await notify(1,kind)).success);
    assert.equal(priorExpiry-JSON.parse(effects())[3],3600);
    assert.equal(claimedVersion(),priorVersion);
    assert.equal(state(1),'blocked|PAYMENT_REVOKED');
    assert.equal(sql(`SELECT count(*) FROM server_financial_inbox WHERE event_id='void:${hash(1)}'
      AND reason='REVIEW_CONSUMABLE_REVOCATION'`),'1');
    assert.equal(sql(snapshot),'3|3|3|2|200|1500');
    console.log('PASS C309 late refund on claimed purchase preserves mail and sends one financial review');
    for(const n of [11,12]){
      const claimFirst=n===11;
      const priorNoAds=JSON.parse(effects())[3];
      await make(n);
      const job=(await lease()).find(j=>j.token_hash===hash(n));
      assert(job);
      assert((await apply(job,verified(n))).delivered);
      const row=`collection='player_mail' AND value->>'source_id'='purchase:${hash(n)}'`;
      const mailId=sql(`SELECT value->>'id' FROM storage WHERE ${row}`);
      assert(mailId);
      const attempt=()=>call('mail_claim',{...claim,id:mailId},recoveredBase);
      const refund=()=>notify(n,1);
      const owner='c309_mail_'+n;
      docker(['exec','-d','-e','PGAPPNAME='+owner,pg,'psql','-X','-U','postgres','-d','nakama','-c',
        `BEGIN; SELECT key FROM storage WHERE ${row} FOR UPDATE; SELECT pg_sleep(12); ROLLBACK;`]);
      const holder=`application_name='${owner}' AND wait_event='PgSleep'`;
      const until=async query=>{
        for(let i=0;i<10;i++){
          if(sql(query)==='t')return;
          await sleep(30);
        }
        throw Error('Missing PostgreSQL lock evidence: '+owner);
      };
      await until(`SELECT count(*)=1 FROM pg_stat_activity WHERE ${holder}`);
      const pending=[];
      try{
        // Require a real wait chain rooted at this fixture's mail lock.
        for(const fn of claimFirst?[attempt,refund]:[refund,attempt]){
          const request=fn();
          request.catch(()=>{});
          pending.push(request);
          await until(`WITH RECURSIVE chain(pid) AS (
            SELECT pid FROM pg_stat_activity WHERE ${holder}
            UNION SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid=ANY(pg_blocking_pids(a.pid))
          ) SELECT count(*)=${pending.length+1} FROM chain`);
        }
      }finally{
        assert.equal(sql(`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE ${holder}`),'t');
      }
      const results=await Promise.all(pending);
      const [claimed,revoked]=claimFirst?results:results.reverse();
      assert(revoked.success);
      const subsequent=await attempt();
      if(claimFirst){
        assert(claimed.success&&!claimed.already_claimed,JSON.stringify(claimed));
        assert.equal(subsequent.already_claimed,true);
      }else{
        assert.equal(claimed.code,'DATA_CHANGED',JSON.stringify(claimed));
        assert.equal(subsequent.code,'MAIL_EXPIRED');
      }
      assert.equal(state(n),'blocked|PAYMENT_REVOKED');
      assert.equal(JSON.parse(effects())[3],priorNoAds);
      assert.equal(sql(`SELECT count(*) FROM storage WHERE collection='player_mail_deliveries'
        AND value->>'source_id'='purchase:${hash(n)}' AND value->>'claimed_at_ms' IS NOT NULL`),claimFirst?'1':'0');
      assert.equal(sql(`SELECT status FROM monetization_purchases WHERE request_id='${order(n)}'`),'voided');
      assert.equal(sql(`SELECT count(*) FROM server_financial_inbox WHERE event_id='void:${hash(n)}'`),'1');
      assert.equal(sql(snapshot),claimFirst?'4|4|4|3|300|2000':'5|5|5|3|300|2500');
      console.log('PASS C309 concurrent refund and claim, first waiter:',claimFirst?'claim':'refund');
    }

  }

  // === C271 v1.2.0: Checkout Lifecycle, Truthful Enqueue, Granular Review, Sweep & TC01-TC13 ===
  if(!archive){
    // Enable payments in remote_config_releases so create_purchase_order can be tested natively.
    sql(`UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,payment_enabled}','true');`);
    // Ensure remove_ads_30d and remove_ads_permanent exist and are active in fixture DB.
    sql(`UPDATE game_store_products SET active=TRUE WHERE product_id IN ('remove_ads_30d','remove_ads_permanent');`);

    // TC01 + TC07: Concurrent create_purchase_order converges on 1 OPEN order, and retry <24h reuses it.
    const cpo=(product_id)=>call('create_purchase_order',{server_id:'s001',generation:1,product_id,platform:'android'});
    for(const id of ['monthly_card','weekly_card']){
      sql(`UPDATE game_store_products SET active=true WHERE product_id='${id}'`);
      const denied=await cpo(id);
      assert.equal(denied.message,'CARD_ENTITLEMENT_UNSUPPORTED',JSON.stringify(denied));
      assert.equal(sql(`SELECT count(*) FROM monetization_purchase_orders WHERE product_id='${id}'`),'0');
    }
    console.log('PASS unsupported card checkout blocked before payment');
    const concurrent=await Promise.all([cpo('remove_ads_30d'),cpo('remove_ads_30d'),cpo('remove_ads_30d'),cpo('remove_ads_30d')]);
    assert(concurrent.every(r=>r.status==='success'),JSON.stringify(concurrent));
    const openIds=new Set(concurrent.map(r=>r.data.purchase_order_id));
    assert.equal(openIds.size,1,'TC07: concurrent create_purchase_order must converge on one order');
    const firstOpenId=[...openIds][0];
    const reused=await cpo('remove_ads_30d');
    assert.equal(reused.status,'success');
    assert.equal(reused.data.purchase_order_id,firstOpenId,'TC01: valid <24h open checkout reused');
    assert.equal(reused.data.checkout_state,'OPEN');
    console.log('PASS TC01 & TC07: concurrent checkout convergence and valid <24h checkout reuse');

    // TC02: Expired checkout >24h with NO payment evidence is closed (EXPIRED) and replaced by 1 new OPEN order.
    sql(`UPDATE monetization_purchase_orders SET expires_at=NOW()-INTERVAL '2 hours' WHERE id='${firstOpenId}'`);
    const replacement=await cpo('remove_ads_30d');
    assert.equal(replacement.status,'success',JSON.stringify(replacement));
    const secondOpenId=replacement.data.purchase_order_id;
    assert.notEqual(secondOpenId,firstOpenId,'TC02: expired unpaid checkout must not be reused');
    assert.equal(sql(`SELECT status||'|'||checkout_state||'|'||checkout_close_reason FROM monetization_purchase_orders WHERE id='${firstOpenId}'`),
      'pending|EXPIRED|checkout_timeout','TC02: old order keeps status=pending and transitions checkout_state=EXPIRED');
    console.log('PASS TC02: expired unpaid checkout closed to EXPIRED and 1 fresh order opened');

    // TC03 (part A): Checkout >24h WITH active Google PENDING job must NOT expire or create a 2nd order.
    const pendingTokHash=hash('tc03-pending');
    const enqPend=await bridge({action:'enqueue',token_hash:pendingTokHash,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'remove_ads_30d',expected_order_id:secondOpenId,expected_user_id:uid,
      purchase_order_id:secondOpenId,initial_payment_state:'PENDING'});
    assert.equal(enqPend.success,true);assert.equal(enqPend.queued,true);assert.equal(enqPend.payment_state,'PENDING');
    sql(`UPDATE monetization_purchase_orders SET expires_at=NOW()-INTERVAL '3 hours' WHERE id='${secondOpenId}'`);
    const sweepProtected=await bridge({action:'expire_checkouts',limit:100});
    assert.equal(sweepProtected.success,true);
    assert.equal(sql(`SELECT checkout_state FROM monetization_purchase_orders WHERE id='${secondOpenId}'`),'OPEN','TC03: sweep must not expire checkout with active PENDING job');
    const retryWhilePending=await cpo('remove_ads_30d');
    assert.equal(retryWhilePending.status,'success');
    assert.equal(retryWhilePending.data.purchase_order_id,secondOpenId,'TC03: must not create second order during Google PENDING');
    assert.equal(retryWhilePending.data.payment_pending,true);
    assert.equal(retryWhilePending.data.payment_state,'PENDING');
    const history=await call('account_history',{page:1,limit:30,server_id:'s001',generation:1});
    assert(history.success,JSON.stringify(history));
    const protectedOrder=history.transactions.find(row=>row.reference==='order:'+secondOpenId);
    assert.equal(protectedOrder?.recovery_state,'pending',JSON.stringify(protectedOrder));
    assert(!JSON.stringify(history).includes(pendingTokHash));
    assert(!JSON.stringify(history).includes('encrypted_token'));

    // TC03 (part B) + TC13: Late Google PURCHASED on EXPIRED checkout (firstOpenId) still delivers & adds 30d,
    // and then secondOpenId settling PURCHASED adds another exact 30d!
    const noAdsBeforeTc13=Number(sql(`SELECT COALESCE(EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT,0) FROM player_monetization_entitlements WHERE user_id='${uid}'`));
    const lateTokHash=hash('tc03-late');
    const enqLate=await bridge({action:'enqueue',token_hash:lateTokHash,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'remove_ads_30d',expected_order_id:firstOpenId,expected_user_id:uid});
    assert.equal(enqLate.success,true);assert.equal(enqLate.queued,true);
    const tc03Batch=await lease();
    const lateJob=tc03Batch.find(x=>x.token_hash===lateTokHash);assert(lateJob);
    const firstPendPoll=tc03Batch.find(x=>x.token_hash===pendingTokHash);assert(firstPendPoll);
    // Simulate worker polling Google while secondOpenId is still PENDING -> keeps retry without granting.
    assert.equal((await apply(firstPendPoll,{state:'PENDING',package_name:'vn.fixture.test',order_id:secondOpenId,user_id:uid,product_id:'remove_ads_30d'})).delivered,false);
    const lateApplied=await apply(lateJob,{state:'PURCHASED',package_name:'vn.fixture.test',product_id:'remove_ads_30d',
      order_id:firstOpenId,user_id:uid,transaction_id:'GPA.tc03.late',quantity:1,test_purchase:false});
    assert.equal(lateApplied.delivered,true,'TC03: late PURCHASED on checkout_state=EXPIRED must still deliver original order');
    assert.equal(sql(`SELECT status||'|'||checkout_state FROM monetization_purchase_orders WHERE id='${firstOpenId}'`),'fulfilled|CLOSED');
    assert.equal((await bridge({action:'finalized',token_hash:lateTokHash,lease_id:lateJob.lease_id})).success,true);
    const noAdsAfterFirst30d=Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${uid}'`));
    assert(noAdsAfterFirst30d-noAdsBeforeTc13>=30*86400-5,'TC13: first 30d pack adds 30 days');

    // Settle secondOpenId from PENDING -> PURCHASED
    sql(`UPDATE payment_delivery_jobs SET next_attempt_at=NOW() WHERE token_hash='${pendingTokHash}'`);
    const pendJob=(await lease()).find(x=>x.token_hash===pendingTokHash);assert(pendJob);
    const pendApplied=await apply(pendJob,{state:'PURCHASED',package_name:'vn.fixture.test',product_id:'remove_ads_30d',
      order_id:secondOpenId,user_id:uid,transaction_id:'GPA.tc13.second',quantity:1,test_purchase:false});
    assert.equal(pendApplied.delivered,true);
    assert.equal((await bridge({action:'finalized',token_hash:pendingTokHash,lease_id:pendJob.lease_id})).success,true);
    const noAdsAfterSecond30d=Number(sql(`SELECT EXTRACT(EPOCH FROM no_ads_expires_at)::BIGINT FROM player_monetization_entitlements WHERE user_id='${uid}'`));
    assert.equal(noAdsAfterSecond30d-noAdsAfterFirst30d,30*86400,'TC13: consecutive 30d pack adds exact 30 days');
    if(rollbackSmoke){
      verifyAnchors(firstOpenId);
      verifyAnchors(secondOpenId);
      console.log('PASS C379 delayed purchases on expired and pending checkouts, reused order anchors');
    }
    console.log('PASS TC03 & TC13: PENDING >24h protected from double-charge, late PURCHASED on EXPIRED checkout delivered, consecutive 30d stacked cleanly');

    // TC06: Unique purchase (remove_ads_permanent) — 1st paid succeeds, create_purchase_order returns already_fulfilled,
    // 2nd distinct paid token goes to review DUPLICATE_UNIQUE_PURCHASE_PAID without double-granting.
    const permOrder1=(await cpo('remove_ads_permanent')).data.purchase_order_id;assert(permOrder1);
    const permTok1=hash('tc06-perm1');
    await bridge({action:'enqueue',token_hash:permTok1,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'remove_ads_permanent',expected_order_id:permOrder1,expected_user_id:uid});
    const permJob1=(await lease()).find(x=>x.token_hash===permTok1);assert(permJob1);
    assert.equal((await apply(permJob1,{state:'PURCHASED',package_name:'vn.fixture.test',product_id:'remove_ads_permanent',
      order_id:permOrder1,user_id:uid,transaction_id:'GPA.tc06.1',quantity:1,test_purchase:false})).delivered,true);
    assert.equal((await bridge({action:'finalized',token_hash:permTok1,lease_id:permJob1.lease_id})).success,true);
    const permRetryOrder=await cpo('remove_ads_permanent');
    assert.equal(permRetryOrder.data.already_fulfilled,true,'TC06: unique_purchase already owned returns already_fulfilled');
    // Simulate a 2nd paid order with a different token (e.g. race/legacy open order).
    const permOrder2='native-tc06-dup-order';
    sql(`INSERT INTO monetization_purchase_orders(id,user_id,product_id,status,checkout_state,reward_snapshot,fulfillment_type,vip_exp,vip_environment,platform,store_product_id,target_server_id,target_generation)
      VALUES('${permOrder2}','${uid}','remove_ads_permanent','pending','EXPIRED','[{"reward_type":"entitlement","reward_id":"no_ads_seconds","quantity":3153600000}]','non_consumable',1000,'production','android','remove_ads_permanent','s001',1)`);
    const permTok2=hash('tc06-perm2');
    await bridge({action:'enqueue',token_hash:permTok2,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'remove_ads_permanent',expected_order_id:permOrder2,expected_user_id:uid});
    const permJob2=(await lease()).find(x=>x.token_hash===permTok2);assert(permJob2);
    const dupRes=await apply(permJob2,{state:'PURCHASED',package_name:'vn.fixture.test',product_id:'remove_ads_permanent',
      order_id:permOrder2,user_id:uid,transaction_id:'GPA.tc06.2',quantity:1,test_purchase:false});
    assert.equal(dupRes.delivered,false);
    assert.equal(dupRes.review,true);
    assert.equal(dupRes.review_code,'DUPLICATE_UNIQUE_PURCHASE_PAID','TC06: 2nd paid unique purchase routed to review');
    assert.match(dupRes.review_case_id,/^REV-[A-F0-9]{10}$/);
    assert.equal(sql(`SELECT COUNT(*) FROM monetization_purchases WHERE user_id='${uid}' AND product_id='remove_ads_permanent'`),'1','TC06: only 1 permanent grant committed');
    console.log('PASS TC06: unique_purchase already_fulfilled & duplicate paid token routed to DUPLICATE_UNIQUE_PURCHASE_PAID');

    // TC10 + TC11: Truthful enqueue for review/complete/blocked + granular review_code + admin_recovery_jobs_list!
    const badState=sql(`SELECT status||'|'||review_code||'|'||(review_case_id ~ '^REV-[A-F0-9]{10}$') FROM payment_delivery_jobs WHERE token_hash='${hash(4)}'`);
    assert.equal(badState,'review|ORDER_USER_MISMATCH|true','TC11: wrong owner gets granular ORDER_USER_MISMATCH & review_case_id');
    const reEnqReview=await bridge({action:'enqueue',token_hash:hash(4),encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'play.c271pack',expected_order_id:order(4),expected_user_id:uid});
    assert.equal(reEnqReview.success,true);
    assert.equal(reEnqReview.queued,false,'TC10: re-enqueuing review job must NEVER return queued=true');
    assert.equal(reEnqReview.review,true);
    assert.equal(reEnqReview.job_status,'review');
    assert.equal(reEnqReview.review_code,'ORDER_USER_MISMATCH');
    assert.match(reEnqReview.review_case_id,/^REV-[A-F0-9]{10}$/);
    const reEnqComplete=await bridge({action:'enqueue',token_hash:permTok1,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'remove_ads_permanent',expected_order_id:permOrder1,expected_user_id:uid});
    assert.equal(reEnqComplete.queued,false,'TC10: complete job must return queued=false');
    assert.equal(reEnqComplete.already_complete,true);
    const reEnqBlocked=await bridge({action:'enqueue',token_hash:hash(8),encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'play.c271pack',expected_order_id:order(8),expected_user_id:uid});
    assert.equal(reEnqBlocked.queued,false,'TC12: blocked/voided job must return queued=false');
    assert.equal(reEnqBlocked.blocked,true);

    // Admin recovery queue lists orphan & review jobs independently of order_id without leaking encrypted_token.
    const orphanHash=hash('orphan-oct');
    await bridge({action:'enqueue',token_hash:orphanHash,encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
      package_name:'vn.fixture.test',product_id:'first_topup_pack',expected_order_id:'',expected_user_id:uid});
    const orphanJob=(await lease()).find(x=>x.token_hash===orphanHash);assert(orphanJob);
    const orphanRes=await apply(orphanJob,{state:'PURCHASED',package_name:'vn.fixture.test',product_id:'first_topup_pack',
      order_id:'missing-oct-order',user_id:uid,transaction_id:'GPA.orphan.1',quantity:1,test_purchase:false});
    assert.equal(orphanRes.review,true);
    assert.equal(orphanRes.review_code,'ORIGINAL_ORDER_NOT_FOUND');
    const queueList=await call('admin_recovery_jobs_list',{status:'review',limit:50});
    assert.equal(queueList.success,true,JSON.stringify(queueList));
    const foundOrphan=queueList.data.jobs.find(x=>x.token_hash===orphanHash);
    assert(foundOrphan,'orphan missing-order review job must be visible in admin_recovery_jobs_list');
    assert.equal(foundOrphan.has_original_order,false);
    assert.equal(foundOrphan.review_code,'ORIGINAL_ORDER_NOT_FOUND');
    assert.equal(foundOrphan.encrypted_token,undefined,'encrypted_token must never be returned to admin');
    assert.equal((await call('admin_recovery_job_reverify',{review_case_id:foundOrphan.review_case_id,reason:'bad'})).code,400,'reverify requires >=5 char reason');

    // Sweep closes an expired unpaid checkout cleanly.
    const sweepOrderId=(await cpo('gem_chest')).data.purchase_order_id;assert(sweepOrderId);
    sql(`UPDATE monetization_purchase_orders SET expires_at=NOW()-INTERVAL '2 hours' WHERE id='${sweepOrderId}'`);
    const sweepRes=await bridge({action:'expire_checkouts',limit:100});
    assert.equal(sweepRes.success,true);
    assert(sweepRes.expired_count>=1,'sweep must close expired unpaid checkout');
    assert.equal(sql(`SELECT status||'|'||checkout_state||'|'||checkout_close_reason FROM monetization_purchase_orders WHERE id='${sweepOrderId}'`),
      'pending|EXPIRED|sweep_timeout');
    console.log('PASS TC10, TC11, TC12, orphan admin_recovery_jobs_list & expire_checkouts sweep');
  }
  if(archive){
    assert.equal(sql(snapshot),'3|3|3|2|200|1500');
    archive.archive(sql);
    const receipts=()=>sql('SELECT request_id FROM monetization_purchases ORDER BY request_id').split('\n');
    let expectedReceipts;
    const journal=journalEnabled?require('./c309_test_journal.cjs')():null;
    if(journal){
      created.journal=journal;
      created.evidence=require('./c309_order_volume.cjs')(docker);
      created.evidence.init();
    }
    const expiry=()=>sql(`SELECT no_ads_expires_at FROM player_monetization_entitlements WHERE user_id='${uid}'`);
    if(gap){
      archive.hold();
      await make(9);
      const job=(await lease()).find(j=>j.token_hash===hash(9));
      assert(job);
      if(journal){
        const {recoverJob,sealToken}=await import('../services/monetization-verifier/src/purchase_recovery.js');
        const key=require('node:crypto').randomBytes(32);
        const data={purchaseStateContext:{purchaseState:'PURCHASED'},productLineItem:[{productId:'play.c271pack'}],
          orderId:'GPA.fixture.9',obfuscatedExternalAccountId:uid,obfuscatedExternalProfileId:order(9)};
        const events=[];
        const publisher={purchases:{productsv2:{getproductpurchasev2:async()=>({data})},products:{
          get:async()=>({data:{purchaseState:0,consumptionState:0}}),
          consume:async()=>{events.push('consume');}
        }}};
        await recoverJob({job:{...job,...sealToken('native-c271-9',key)},key,packageName:job.package_name,publisher,
          prepareDelivery:async evidence=>{
            assert.equal(evidence.token_hash,hash(9));
            assert.deepEqual(evidence.verified,verified(9));
            assert.equal(created.evidence.write(evidence),true);
            journal.save('prepared',{ids:receipts(),expiry:expiry()});
            events.push('prepared');
            return true;
          },
          bridge:async body=>{
            events.push(body.action);
            const result=await bridge(body);
            if(body.action==='finalized')throw Error('fixture lost final response');
            return result;
          }});
        assert.deepEqual(events,['apply','prepared','consume','finalized','retry']);
        assert.equal(sql(`SELECT status FROM payment_delivery_jobs WHERE token_hash='${hash(9)}'`),'complete');
      }else{
        assert((await apply(job,verified(9))).delivered);
        assert((await bridge({action:'finalized',token_hash:hash(9),lease_id:job.lease_id})).success);
        expectedReceipts=receipts();
      }
      assert.equal(sql(snapshot),'4|4|4|2|200|2000');
      assert(receipts().includes(order(9)));
      const segment=sql('SELECT pg_walfile_name(pg_current_wal_lsn())');
      assert.match(segment,/^[A-F0-9]{24}$/);
      sql('SELECT pg_switch_wal()');
      const failed=()=>sql('SELECT last_failed_wal FROM pg_stat_archiver')===segment;
      for(let i=0;i<30&&!failed();i++)await sleep(100);
      assert(failed(),'archiver must report the affected WAL segment');
    }
    docker(['stop','-t','1',app,standby]);
    docker(['rm','-f',pg]);created.pg=false;
    const started=Date.now();
    archive.restore(gap);created.pg=true;
    let ready=false;
    for(let i=0;i<100;i++){
      try{ready=sql('SELECT NOT pg_is_in_recovery()')==='t';}catch{}
      if(ready)break;
      await sleep(250);
    }
    assert(ready,docker(['logs',pg]).slice(-500));
    const readyMs=Date.now()-started;
    assert.equal(sql("SELECT to_regclass('after_target') IS NULL"),gap?'f':'t');
    if(gap){
      if(journal)expectedReceipts=journal.load('prepared').ids;
      const found=receipts();
      assert.deepEqual(expectedReceipts.filter(id=>!found.includes(id)),[order(9)]);
      assert.equal(sql(`SELECT count(*) FROM monetization_purchase_orders WHERE id='${order(9)}'`),'0');
      assert.equal(sql(`SELECT count(*) FROM payment_delivery_jobs WHERE token_hash='${hash(9)}'`),'0');
    }
    assert.equal(sql(snapshot),'3|3|3|2|200|1500');
    assert.equal(sql(`SELECT count(*) FROM monetization_purchases WHERE request_id='${order(8)}'`),'1');
    console.log('PASS C309 source removed, pgBackRest WAL restored order 8, SQL ready ms',readyMs);
    docker(['start',app]);
    const port=docker(['port',app,'7350/tcp']);
    assert(/^127\.0\.0\.1:\d+$/.test(port));
    base='http://'+port;
    for(let i=0;i<50;i++){
      try{await http('/healthcheck');break;}catch{await sleep(250);}
    }
    if(gap){
      const event={action:'enqueue',token_hash:hash(9),encrypted_token:'v1.aXY=.dGFn.Y2lwaGVydGV4dA==',
        package_name:'vn.fixture.test',product_id:'play.c271pack',expected_order_id:order(9),expected_user_id:uid};
      assert((await bridge(event)).success);
      const job=(await lease()).find(j=>j.token_hash===hash(9));
      assert(job);
      const decision=await apply(job,verified(9));
      assert(decision.review&&!decision.delivered);
      assert((await bridge(event)).success);
      assert.equal(sql(`SELECT status,last_error,finalized_at IS NULL FROM payment_delivery_jobs WHERE token_hash='${hash(9)}'`),
        'review|ORIGINAL_ORDER_NOT_FOUND|t');
      assert.equal(sql(snapshot),'3|3|3|2|200|1500');
      console.log('PASS C309 latest available WAL lost one confirmed order, replay held for review, unreconciled=1');
    }
    const inboxAfter=await call('mail_list',{server_id:'s001',generation:1});
    const remaining=inboxAfter.mails.filter(m=>m.source_type==='purchase'&&![id,second.id].includes(m.id));
    assert.equal(remaining.length,1);
    const finalClaim={...claim,id:remaining[0].id};
    const received=await call('mail_claim',finalClaim);
    assert(received.success&&!received.already_claimed);
    assert.equal((await call('mail_claim',finalClaim)).already_claimed,true);
    assert.equal(sql(snapshot),'3|3|3|3|300|1500');
    console.log('PASS C309 post-WAL Nakama claim and duplicate, elapsed ms',Date.now()-started);
    if(journal){
      const evidence=created.evidence.read(hash(9));
      const record={token:evidence.token_hash,provider:evidence.verified,row:evidence.original_order};
      assert.equal(record.token,hash(9));
      assert.deepEqual(record.provider,verified(9));
      assert.equal(record.row.id,order(9));
      assert.equal(record.row.user_id,uid);
      assert.equal(record.row.status,undefined);
      assert.equal(record.row.purchase_token_hash,undefined);
      const hex=Buffer.from(JSON.stringify(record.row)).toString('hex');
      sql(`INSERT INTO monetization_purchase_orders(id,user_id,product_id,reward_snapshot,fulfillment_type,
        platform,store_product_id,target_server_id,target_generation,vip_exp,vip_environment,created_at,expires_at)
        SELECT id,user_id,product_id,reward_snapshot,fulfillment_type,platform,store_product_id,target_server_id,
          target_generation,vip_exp,vip_environment,created_utc AT TIME ZONE 'UTC',expires_utc AT TIME ZONE 'UTC'
        FROM jsonb_to_record(convert_from(decode('${hex}','hex'),'UTF8')::jsonb)
        AS r(id text,user_id text,product_id text,reward_snapshot jsonb,fulfillment_type text,platform text,
          store_product_id text,target_server_id text,target_generation int,vip_exp bigint,vip_environment text,
          created_utc timestamp,expires_utc timestamp)`);
      const retry=await call('admin_order_fulfill',{order_id:order(9),reason:'C309 verified independent fixture journal'});
      assert(retry.success,JSON.stringify(retry));
      assert.equal(sql(`SELECT count(*) FROM payment_delivery_audit WHERE order_id='${order(9)}' AND action='admin_retry'`),'1');
      const job=(await lease()).find(j=>j.token_hash===record.token);
      assert(job);
      for(let i=0;i<2;i++)assert((await apply(job,record.provider)).delivered);
      assert((await bridge({action:'finalized',token_hash:record.token,lease_id:job.lease_id})).success);
      assert.deepEqual(receipts(),expectedReceipts);
      assert.equal(expiry(),journal.load('prepared').expiry);
      assert.equal(sql(snapshot),'4|4|4|3|300|2000');
      const recovered=await call('mail_list',{server_id:'s001',generation:1});
      const fresh=recovered.mails.filter(m=>m.source_type==='purchase'&&![id,second.id,finalClaim.id].includes(m.id));
      assert.equal(fresh.length,1);
      const recoveredClaim={...claim,id:fresh[0].id};
      assert((await call('mail_claim',recoveredClaim)).success);
      assert((await call('mail_claim',recoveredClaim)).already_claimed);
      assert.equal(sql(snapshot),'4|4|4|4|400|2000');
      console.log('PASS C309 independent fixture journal reconciled order 9, duplicate delivery and claim preserved balances');
    }
  }
}finally{
 clearInterval(keepAlive);
 if(created.journal)created.journal.close();
 if(created.evidence)created.evidence.close();
 if(created.standby)docker(['rm','-f',standby]);
 if(created.app)docker(['rm','-f',app]);if(created.pg)docker(['rm','-f',pg]);if(created.volume)docker(['volume','rm',archive.volume]);if(created.network)docker(['network','rm',network]);
}})().catch(e=>{console.error(e);process.exitCode=1;});
