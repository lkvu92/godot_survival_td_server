const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const suffix = process.pid;
const fullBundle = process.argv.includes('--full-bundle');
const finishStorm=process.argv.includes('--finish-storm');
const subscriberCount = Number(process.argv.find((arg)=>arg.startsWith('--subscribers='))?.split('=')[1]||0);
assert.ok(Number.isInteger(subscriberCount)&&subscriberCount>=0&&subscriberCount<=1000,
  '--subscribers must be an integer from 0 to 1000');
const burstCount = Number(process.argv.find((arg)=>arg.startsWith('--burst='))?.split('=')[1]||0);
assert.ok(Number.isInteger(burstCount)&&burstCount>=0&&burstCount<=1000,
  '--burst must be an integer from 0 to 1000');
const network = `c308-match-net-${suffix}`;
const pg = `c308-match-pg-${suffix}`;
const nk = `c308-match-nk-${suffix}`;
const sidecar = `c308-match-load-${suffix}`;
const sidecarMode=subscriberCount>=900;
const multiNode=process.argv.includes('--multi-node');
assert.ok(!multiNode||(fullBundle&&sidecarMode&&process.argv.includes('--seed-game')),
  '--multi-node requires --full-bundle --seed-game --subscribers>=900');
assert.ok(!finishStorm||(fullBundle&&sidecarMode&&process.argv.includes('--seed-game')&&process.argv.includes('--combat-ready')&&burstCount===0),
  '--finish-storm requires --full-bundle --seed-game --combat-ready --subscribers=1000 and no burst');
const nk2=`c308-match-nk2-${suffix}`;
const adminId='00000000-0000-0000-0000-000000000308';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c308-match-'));
const run = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
async function awaitSidecar(name,timeoutMs){
  const target=path.join(dir,`${name}.json`);
  const failure=path.join(dir,'failure.json');
  const stormFailure=path.join(dir,'storm_error.json');
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    if(fs.existsSync(failure))throw Error(`Load sidecar failed: ${fs.readFileSync(failure,'utf8')}`);
    if(fs.existsSync(stormFailure))throw Error(`Storm sidecar failed: ${fs.readFileSync(stormFailure,'utf8')}`);
    if(fs.existsSync(target))return JSON.parse(fs.readFileSync(target,'utf8'));
    await new Promise((resolve)=>setTimeout(resolve,100));
  }
  let tail='';try{tail=run('logs','--tail','25',sidecar);}catch(_e){}
  throw Error(`Load sidecar ${name} timeout: ${tail.slice(-1500)}`);
}
const dsn = `postgres:local-smoke-only@${pg}:5432/nakama`;
fs.writeFileSync(path.join(dir, 'local.yml'), `name: c308_smoke\ndata_dir: /nakama/data\ndatabase:\n  address: ["${dsn}"]\nruntime:\n  js_entrypoint: ${fullBundle?'build/index.js':'index.js'}\n`);
fs.mkdirSync(path.join(dir, 'modules'));
fs.writeFileSync(path.join(dir, 'modules', 'index.js'), `
function c308Init(_c,logger){logger.info('C308_SMOKE_MATCH_INIT');return {state:{},tickRate:2,label:'c308_smoke'};}
function c308JoinAttempt(_c,_l,_n,_d,_t,state){return {state,accept:false};}
function c308Join(_c,_l,_n,_d,_t,state){return {state};}
function c308Leave(_c,_l,_n,_d,_t,state){return {state};}
function c308Loop(_c,logger,_n,_d,t,state){if(t===0)logger.info('C308_SMOKE_MATCH_LOOP');return {state};}
function c308Terminate(_c,_l,_n,_d,_t,state){return {state};}
function c308Signal(_c,_l,_n,_d,_t,state){return {state,data:''};}
function c308Subscribe(ctx,_logger,nk){
  nk.streamUserJoin(ctx.userId,ctx.sessionId,{mode:123,label:'c308:smoke'},true,false,'');
  return JSON.stringify({success:true});
}
function c308Send(_ctx,_logger,nk){
  nk.streamSend({mode:123,label:'c308:smoke'},JSON.stringify({hp:'900',hp_version:'2'}),undefined,true);
  return JSON.stringify({success:true});
}
function InitModule(ctx,logger,nk,initializer){
  initializer.registerRpc('c308_smoke_subscribe',c308Subscribe);
  initializer.registerRpc('c308_smoke_send',c308Send);
  initializer.registerMatch('c308_smoke_worker',{
    matchInit:c308Init,matchJoinAttempt:c308JoinAttempt,matchJoin:c308Join,
    matchLeave:c308Leave,matchLoop:c308Loop,matchTerminate:c308Terminate,matchSignal:c308Signal
  });
  try { const id=nk.matchCreate('c308_smoke_worker',{}); logger.info('C308_SMOKE_CREATED '+id); }
  catch(e){ logger.error('C308_SMOKE_CREATE_FAILED '+String(e)); }
}
`);
if(fullBundle){
  fs.mkdirSync(path.join(dir,'build'));
  if(process.argv.includes('--baseline')){
    fs.writeFileSync(path.join(dir,'build','index.js'),execFileSync('git',
      ['show','HEAD:nakama/data/build/index.js'],{cwd:path.resolve(__dirname,'..'),maxBuffer:32*1024*1024}));
  }else{
    fs.copyFileSync(path.resolve(__dirname,'../nakama/data/build/index.js'),path.join(dir,'build','index.js'));
  }
  if(!process.argv.includes('--baseline')){
    const bundle=path.join(dir,'build','index.js');
    const source=fs.readFileSync(bundle,'utf8');
    const marker='initializer.registerRpc("thien_dao_unsubscribe", linkedRpc_thien_dao_unsubscribe);';
    assert.ok(source.includes(marker),'C308 test join insertion point missing');
    let instrumented=source.replace(marker,marker+'\n  initializer.registerRpc("c308_test_join", c308TestJoin);');
    if(process.argv.includes('--storm-fast-lease')){
      const lease='return withServerRequest(nk, context, () => handler(ctx, logger, runtime, payload));';
      assert.ok(instrumented.includes(lease),'C308 fast-lease insertion point missing');
      instrumented=instrumented.replace(lease,
        'return id==="thien_dao_finish"?handler(ctx, logger, runtime, payload):withServerRequest(nk, context, () => handler(ctx, logger, runtime, payload));');
    }
    fs.writeFileSync(bundle,instrumented+
      '\nfunction c308TestJoin(ctx,_logger,nk){nk.streamUserJoin(ctx.userId,ctx.sessionId,{mode:123,label:"c308:s001:g1:season_1"},true,false,"");return JSON.stringify({success:true});}\n');
  }
  if(process.argv.includes('--no-register')){
    const bundle=path.join(dir,'build','index.js');
    const source=fs.readFileSync(bundle,'utf8');
    assert.ok(source.includes('initializer.registerMatch("thien_dao_stream_worker", thienDaoStreamWorker);'));
    fs.writeFileSync(bundle,source.replace('initializer.registerMatch("thien_dao_stream_worker", thienDaoStreamWorker);',''));
  }
  fs.unlinkSync(path.join(dir,'modules','index.js'));
}

async function main() { try {
  run('network', 'create', network);
  run('run', '-d', '--rm', '--name', pg, '--network', network,
    '-e', 'POSTGRES_PASSWORD=local-smoke-only', '-e', 'POSTGRES_DB=nakama', 'postgres:16-alpine');
  let ready = false;
  for (let i = 0; i < 30; i++) {
    try { run('exec', pg, 'pg_isready', '-U', 'postgres', '-d', 'nakama'); ready = true; break; }
    catch (_) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); }
  }
  assert.ok(ready, 'Postgres did not start');
  let migrated = false;
  for (let i = 0; i < 20; i++) {
    try {
      run('run', '--rm', '--network', network, '--entrypoint', '/nakama/nakama',
        '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
        'migrate', 'up', '--config', '/nakama/data/local.yml');
      migrated = true; break;
    } catch (_) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); }
  }
  assert.ok(migrated, 'Nakama migration did not start');
  if(fullBundle)run('exec',pg,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama',
    '-c',`INSERT INTO users(id,username,custom_id) VALUES('${adminId}','c308_admin','c308-admin-${suffix}')`);
  run('run', '-d', '--name', nk, '--network', network, '-p', '127.0.0.1::7350',
    '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
    '--config', '/nakama/data/local.yml','--socket.max_request_size_bytes','8388608',
    ...(process.argv.includes('--storm-write-timeout=30000')?['--socket.write_timeout_ms','30000']:[]),
    ...(fullBundle?['--runtime.path','/nakama/data','--runtime.env','DB_SCHEMA_BOOTSTRAP_ENABLED=true',
      '--runtime.env','MULTI_SERVER_ENABLED=true','--runtime.env',`CONFIG_ADMIN_USER_ID=${adminId}`,'--runtime.env',
      `THIEN_DAO_REALTIME_ENABLED=${process.argv.includes('--no-worker')?'false':'true'}`,
      '--runtime.env',`THIEN_DAO_COMBAT_READY=${process.argv.includes('--combat-ready')?'true':'false'}`]:[]));
  let logs = '';
  for (let i = 0; i < (fullBundle?120:30); i++) {
    logs = run('logs', nk);
    if (logs.includes(fullBundle?(process.argv.includes('--no-register')?'Startup done':'C308 boss stream dispatch unavailable'):'C308_SMOKE_CREATED')
      || logs.includes('C308_SMOKE_CREATE_FAILED') || logs.includes('Failed initializing runtime modules')) break;
    if(fullBundle && i>2 && run('inspect','-f','{{.State.Running}}',nk)==='false')break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  if(fullBundle){
    const expected=process.argv.includes('--no-register')?'Startup done':'C308 boss stream dispatch unavailable';
    if(!logs.includes(expected)){
      const activity=run('exec',pg,'psql','-U','postgres','-d','nakama','-At','-c',
        "SELECT pid||':'||COALESCE(wait_event_type,'')||':'||COALESCE(wait_event,'')||':'||left(query,100) FROM pg_stat_activity WHERE datname='nakama'");
      logs+='\nDB_ACTIVITY '+activity;
      logs+='\nCONTAINER_RUNNING '+run('inspect','-f','{{.State.Running}}',nk);
      logs+='\nCONTAINER_EXIT '+run('inspect','-f','{{.State.ExitCode}} oom={{.State.OOMKilled}} error={{.State.Error}}',nk);
    }
    assert.ok(logs.includes(expected),
      `Full bundle worker did not tick:\n${logs.slice(-6000)}`);
    assert.ok(!logs.includes('Failed initializing runtime modules'),
      `Full bundle failed to initialize:\n${logs.slice(-3000)}`);
    if(!process.argv.includes('--no-register') && !process.argv.includes('--baseline')){
      const sql=(statement)=>run('exec',pg,'psql','-v','ON_ERROR_STOP=1','-At',
        '-U','postgres','-d','nakama','-c',statement);
      if(finishStorm){
        sql("ALTER SYSTEM SET log_lock_waits='on'");
        sql("ALTER SYSTEM SET deadlock_timeout='200ms'");
        sql('SELECT pg_reload_conf()');
      }
      sql('CREATE SCHEMA IF NOT EXISTS log_economy');
      const auditFile=path.resolve(__dirname,'../migrations/277_admin_audit_atomic.sql');
      run('cp',auditFile,`${pg}:/tmp/277_admin_audit_atomic.sql`);
      run('exec',pg,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-f','/tmp/277_admin_audit_atomic.sql');
      for(const number of [308,309,310,311,312,313,314,315,316,317,318,319,320,321,322,323,324,325,326,327,328,329,330,331,332,333,335,336]){
        const file=fs.readdirSync(path.resolve(__dirname,'../migrations'))
          .find((name)=>name.startsWith(`${number}_thien_dao_`) && name.endsWith('.sql'));
        assert.ok(file,`Migration ${number} missing`);
        run('cp',path.resolve(__dirname,'../migrations',file),`${pg}:/tmp/${file}`);
        run('exec',pg,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','nakama','-f',`/tmp/${file}`);
      }
      sql("INSERT INTO game_servers(server_id,display_name,status) VALUES('s001','C308 socket fixture','open')");
      sql(`INSERT INTO thien_dao_boss_instances(server_id,generation,season_id,boss_id,status,hp,max_hp,config_version)
        VALUES('s001',1,'season_1','thien_dao_ha_gioi','active',900,1000,1)`);
      sql(`UPDATE thien_dao_boss_instances SET hp_version=2 WHERE server_id='s001'`);
      const port=Number(run('port',nk,'7350/tcp').match(/:(\d+)$/)?.[1]);
      assert.ok(port>0);
      if(process.argv.includes('--seed-game')){
        execFileSync('python',['-B',path.resolve(__dirname,'../nakama/seed_all.py')],{
          encoding:'utf8',timeout:120000,env:{...process.env,
            NAKAMA_URL:`http://127.0.0.1:${port}`,NAKAMA_SEED_URL:'',
            NAKAMA_HTTP_KEY:'defaulthttpkey',NAKAMA_SEED_TIMEOUT:'90'}});
      }
      if(multiNode){
        fs.writeFileSync(path.join(dir,'local2.yml'),fs.readFileSync(path.join(dir,'local.yml'),'utf8')
          .replace('name: c308_smoke','name: c308_smoke_2'));
        run('run','-d','--name',nk2,'--network',network,'-v',`${dir}:/nakama/data:ro`,
          'heroiclabs/nakama:3.24.2','--config','/nakama/data/local2.yml',
          '--socket.max_request_size_bytes','8388608','--runtime.path','/nakama/data',
          '--runtime.env','DB_SCHEMA_BOOTSTRAP_ENABLED=true','--runtime.env','MULTI_SERVER_ENABLED=true',
          '--runtime.env',`CONFIG_ADMIN_USER_ID=${adminId}`,'--runtime.env','THIEN_DAO_REALTIME_ENABLED=true',
          '--runtime.env',`THIEN_DAO_COMBAT_READY=${process.argv.includes('--combat-ready')?'true':'false'}`);
        let secondReady=false;
        for(let attempt=0;attempt<120&&!secondReady;attempt++){
          const secondLogs=run('logs',nk2);
          if(secondLogs.includes('Failed initializing runtime modules'))throw Error(`Second Nakama failed: ${secondLogs.slice(-2500)}`);
          secondReady=secondLogs.includes('Startup done')||secondLogs.includes('C308 boss stream dispatch unavailable');
          if(!secondReady)await new Promise((resolve)=>setTimeout(resolve,250));
        }
        assert.ok(secondReady,'Second Nakama did not start the boss worker');
      }
      const auth=await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=true`,{
        method:'POST',headers:{Authorization:'Basic '+Buffer.from('defaultkey:').toString('base64'),
          'Content-Type':'application/json'},body:JSON.stringify({id:`c308-full-${suffix}`})});
      if(auth.status!==200)throw Error(`Full-bundle auth failed: ${await auth.text()}`);
      const token=(await auth.json()).token;
      const socket=new WebSocket(`ws://127.0.0.1:${port}/ws?lang=en&status=false&token=${token}`);
      const packets=[];
      const loadSubscribers=[];
      let loadAccounts=[];
      socket.addEventListener('message',(event)=>packets.push(JSON.parse(String(event.data))));
      try{
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('Full-bundle socket connect timeout')),5000);
          socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
          socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('Full-bundle socket failed'));},{once:true});
        });
        socket.send(JSON.stringify({cid:'production_denied',rpc:{id:'thien_dao_subscribe',
          payload:JSON.stringify({server_id:'s001',generation:1,app_version:'999.0.0',config_version:1})}}));
        let denied;
        for(let i=0;i<20 && !denied;i++){
          denied=packets.find((packet)=>packet.cid==='production_denied');
          if(!denied)await new Promise((resolve)=>setTimeout(resolve,100));
        }
        assert.ok(denied,'Production subscribe did not answer');
        const deniedPayload=JSON.parse(denied.rpc.payload);
        assert.equal(deniedPayload.reason,
          process.argv.includes('--seed-game')?'CHARACTER_NOT_READY':'CONFIG_UNAVAILABLE',
          JSON.stringify(deniedPayload));
        if(process.argv.includes('--seed-game')){
          const uid=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).uid;
          sql(`INSERT INTO player_characters(account_id,server_id,generation,status)
            VALUES('${uid}','s001',1,'ready')`);
          sql(`INSERT INTO storage(user_id,collection,key,value,version)
            VALUES('${uid}','player_profiles','s001:g1:main',
              '{"level":99,"exp":56961983}'::jsonb,'fixture')`);
          sql(`INSERT INTO storage(user_id,collection,key,value,version)
            VALUES('${uid}','player_heroes','s001:g1:states',
              '{"heroes":[{"hero_id":"hero_1","owned":true,"level":99,
                "current_attribute":{"hp":10000,"atk":${process.argv.includes('--storm-godot-report')?50000:1000},"def":100}}]}'::jsonb,'fixture')`);
          sql(`INSERT INTO storage(user_id,collection,key,value,version)
            VALUES('${uid}','player_inventory','s001:g1:items','{"items":[]}'::jsonb,'fixture')`);
          const admission=JSON.parse(sql(`SELECT public.thien_dao_admit_fight('${uid}','s001',1,
            'season_1','hero_1','full_bundle_admit_001',3,56961983)`));
          assert.equal(admission.success,true,JSON.stringify(admission));
          assert.equal(admission.snapshot.hero_skills[0].id,'hero_1_skill_1');
          assert.equal(admission.snapshot.boss_attributes.hp,
            require('../data/thien_dao.json').boss_stats_reference.level_100_attributes.hp);
          assert.equal(admission.attempts.used,1);
          const replay=JSON.parse(sql(`SELECT public.thien_dao_admit_fight('${uid}','s001',1,
            'season_1','hero_1','full_bundle_admit_001',3,56961983)`));
          assert.equal(replay.replayed,true);
          assert.deepEqual(replay.snapshot,admission.snapshot);
          if(process.argv.includes('--combat-ready'))
            sql(`UPDATE log_economy.thien_dao_fight SET status='expired',
              started_at=started_at-interval '5 minutes',expires_at=clock_timestamp()-interval '1 second'
              WHERE fight_id='${admission.fight_id}'`);
          if(process.argv.includes('--combat-ready')){
            assert.equal(sql("SELECT count(*) FROM game_items WHERE id='talisman_1' AND category='talisman'"),'1');
            sql(`UPDATE storage SET value='{"items":[{"item_id":"talisman_1","instance_id":"c308-fixture-talisman","is_equipped":true,"quantity":1,"level":5,"durability":100,"current_stats":{"atk":12}}]}'::jsonb
              WHERE user_id='${uid}' AND collection='player_inventory' AND key='s001:g1:items'`);
          }
          socket.send(JSON.stringify({cid:'start_not_ready',rpc:{id:'thien_dao_start',
            payload:JSON.stringify({server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,hero_id:'hero_1',
              request_id:'full_bundle_start_002'})}}));
          let startDenied;
          for(let i=0;i<20 && !startDenied;i++){
            startDenied=packets.find((packet)=>packet.cid==='start_not_ready');
            if(!startDenied)await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(startDenied,'Production combat readiness gate did not answer');
          const startPayload=JSON.parse(startDenied.rpc.payload);
          if(process.argv.includes('--combat-ready')){
            assert.equal(startPayload.success,true,startDenied.rpc.payload+'\n'+run('logs',nk).slice(-3500));
            assert.ok(startPayload.snapshot.arena_build.attributes.hp>0);
            assert.equal(startPayload.attempts.used,2);
            assert.equal(startPayload.snapshot.equipped_items[0].item_id,'talisman_1');
            assert.equal(startPayload.snapshot.talisman_skill.id,'skill_talisman_1');
          }else assert.equal(startPayload.reason,'COMBAT_NOT_READY',startDenied.rpc.payload);
          assert.equal(sql(`SELECT used_attempts FROM thien_dao_weekly_attempts
            WHERE server_id='s001' AND character_id='${uid}'`),process.argv.includes('--combat-ready')?'2':'1');
          const activeFightId=process.argv.includes('--combat-ready')?startPayload.fight_id:admission.fight_id;
          const bossRngSeed=parseInt(activeFightId.replace(/-/g,'').slice(0,13),16);
          const initialRngState=(((bossRngSeed%4294967296)^Math.floor(bossRngSeed/4294967296))>>>0)||0x6d2b79f5;
          let heroCritState=(((bossRngSeed%4294967296)^Math.floor(bossRngSeed/4294967296)^0x9e3779b9)>>>0)||0x6d2b79f5;
          heroCritState=(heroCritState^(heroCritState<<13))>>>0;
          heroCritState=(heroCritState^(heroCritState>>>17))>>>0;
          heroCritState=(heroCritState^(heroCritState<<5))>>>0;
          let bossCritState=(((bossRngSeed%4294967296)^Math.floor(bossRngSeed/4294967296)^0x85ebca6b)>>>0)||0x6d2b79f5;
          bossCritState=(bossCritState^(bossCritState<<13))>>>0;
          bossCritState=(bossCritState^(bossCritState>>>17))>>>0;
          bossCritState=(bossCritState^(bossCritState<<5))>>>0;
          const initialHeroHp=process.argv.includes('--combat-ready')
            ?Math.round(startPayload.snapshot.arena_build.attributes.hp):1000;
          const heroDodgeState=(((bossRngSeed%4294967296)^Math.floor(bossRngSeed/4294967296)^0xc2b2ae35)>>>0)||0x6d2b79f5;
          const bossDodgeState=(((bossRngSeed%4294967296)^Math.floor(bossRngSeed/4294967296)^0x27d4eb2f)>>>0)||0x6d2b79f5;
          const firstBasicRaw=process.argv.includes('--combat-ready')
            ?startPayload.snapshot.arena_build.attributes.atk*(startPayload.snapshot.arena_build.combat_power_rules?.basic_damage_multiplier ?? 0.75):100;
          const localBossHp=Number(startPayload.snapshot.boss_attributes.hp);
          const finishReport={schema_version:3,boss_rng_version:'xorshift32_v1',boss_rng_seed:bossRngSeed,
            result:'loss',claimed_damage:42,elapsed_ms:1000,
            input_trace:[[0,0,500,800],[2,500,500,800,1,700,800],
              ...(process.argv.includes('--combat-ready')?[[1,800,505,800,'skill_talisman_1',1,700,800]]:[]),
              [0,1000,505,800]],
            boss_cast_trace:[{t_ms:500,slot:'s0',x:700,y:800,target_x:500,target_y:800,
              rng_state:String(initialRngState),rng_draw_count:0}],
            hero_hp_trace:[{t_ms:0,hp:initialHeroHp,max_hp:initialHeroHp},{t_ms:600,hp:0,max_hp:initialHeroHp}],
            boss_hit_trace:[{t_ms:600,damage_kind:'normal',pre_local_hp:initialHeroHp,post_local_hp:0,
              critical:false,crit_rng_draw_count:1,crit_rng_state:String(bossCritState)}],
            hero_dodge_rng_draw_count:0,hero_dodge_rng_state:String(heroDodgeState),
            boss_dodge_rng_draw_count:0,boss_dodge_rng_state:String(bossDodgeState),
            hero_dodge_trace:[],boss_dodge_trace:[],
            damage_attempt_trace:[
              [500,1,0,1,firstBasicRaw,'basic',0,0,'neutral',false,localBossHp,localBossHp-42,0,false],
              [600,0,1,1,1000,'normal',0,0,'neutral',false,initialHeroHp,0,0,false]],
            player_hp_end:0,boss_hp_end:localBossHp-42,events:[{t_ms:500,actor:'hero',target:'boss',
              action_id:'basic',cast_index:0,basic_index:1,skill_level:1,damage:42,
              critical:false,crit_rng_draw_count:1,crit_rng_state:String(heroCritState),
              pre_local_hp:localBossHp,post_local_hp:localBossHp-42,elemental_result:{attack_element:'metal'}}]};
          const finishPayload={server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,
            fight_id:activeFightId,sequence:1,request_id:activeFightId,report:finishReport};
          const bossHpBefore=sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'");
          async function finishRpc(cid,request){
            socket.send(JSON.stringify({cid,rpc:{id:'thien_dao_finish',payload:JSON.stringify(request)}}));
            let response;
            for(let i=0;i<30 && !response;i++){
              response=packets.find((packet)=>packet.cid===cid);
              if(!response)await new Promise((resolve)=>setTimeout(resolve,100));
            }
            assert.ok(response,`Finish RPC timeout: ${cid}`);
            return JSON.parse(response.rpc.payload);
          }
          if(process.argv.includes('--combat-ready')){
            async function castRpc(cid,castSeq,skillId='skill_talisman_1'){
              socket.send(JSON.stringify({cid,rpc:{id:'thien_dao_talisman_cast',payload:JSON.stringify({
                server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,
                fight_id:activeFightId,cast_seq:castSeq,skill_id:skillId})}}));
              let response;
              for(let i=0;i<30&&!response;i++){
                response=packets.find((packet)=>packet.cid===cid);
                if(!response)await new Promise((resolve)=>setTimeout(resolve,100));
              }
              assert.ok(response,`Cast RPC timeout: ${cid}`);
              return JSON.parse(response.rpc.payload);
            }
            const firstCast=await castRpc('cast_live_1',1);
            assert.equal(firstCast.success,true,JSON.stringify(firstCast));
            assert.equal(firstCast.durability,99);
            assert.equal((await castRpc('cast_live_retry',1)).duplicate,true);
            assert.equal((await castRpc('cast_live_conflict',1,'fake_skill')).reason,'CAST_CONFLICT');
            assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_talisman_cast WHERE fight_id='${activeFightId}'`),'1');
            assert.equal(sql(`SELECT value->'items'->0->>'durability' FROM storage
              WHERE user_id='${uid}' AND collection='player_inventory' AND key='s001:g1:items'`),'99');
          }
          const badFinish=await finishRpc('finish_invalid',{...finishPayload,
            report:{...finishReport,claimed_damage:43}});
          assert.equal(badFinish.reason,'INVALID_REPORT',JSON.stringify(badFinish));
          const forgedAction=await finishRpc('finish_forged_action',{...finishPayload,
            report:{...finishReport,events:[{...finishReport.events[0],action_id:'fake_skill'}]}});
          assert.equal(forgedAction.reason,'INVALID_REPORT',JSON.stringify(forgedAction));
          const forgedSeed=await finishRpc('finish_forged_seed',{...finishPayload,
            report:{...finishReport,boss_rng_seed:finishReport.boss_rng_seed+1}});
          assert.equal(forgedSeed.reason,'INVALID_REPORT',JSON.stringify(forgedSeed));
          const forgedRng=await finishRpc('finish_forged_rng',{...finishPayload,
            report:{...finishReport,boss_cast_trace:[{...finishReport.boss_cast_trace[0],rng_state:String(initialRngState+1)}]}});
          assert.equal(forgedRng.reason,'INVALID_REPORT',JSON.stringify(forgedRng));
          const forgedDrawCount=await finishRpc('finish_forged_rng_count',{...finishPayload,
            report:{...finishReport,boss_cast_trace:[{...finishReport.boss_cast_trace[0],rng_draw_count:1}]}});
          assert.equal(forgedDrawCount.reason,'INVALID_REPORT',JSON.stringify(forgedDrawCount));
          const forgedHeroCrit=await finishRpc('finish_forged_hero_crit',{...finishPayload,
            report:{...finishReport,events:[{...finishReport.events[0],crit_rng_state:String(heroCritState+1)}]}});
          assert.equal(forgedHeroCrit.reason,'INVALID_REPORT',JSON.stringify(forgedHeroCrit));
          const forgedBossCrit=await finishRpc('finish_forged_boss_crit',{...finishPayload,
            report:{...finishReport,boss_hit_trace:[{...finishReport.boss_hit_trace[0],crit_rng_state:String(bossCritState+1)}]}});
          assert.equal(forgedBossCrit.reason,'INVALID_REPORT',JSON.stringify(forgedBossCrit));
          const forgedDodge=await finishRpc('finish_forged_dodge',{...finishPayload,
            report:{...finishReport,hero_dodge_rng_draw_count:1}});
          assert.equal(forgedDodge.reason,'INVALID_REPORT',JSON.stringify(forgedDodge));
          const forgedAttempt=await finishRpc('finish_forged_attempt',{...finishPayload,
            report:{...finishReport,damage_attempt_trace:[...finishReport.damage_attempt_trace.slice(0,1),
              finishReport.damage_attempt_trace[1].map((value,index)=>index===3?3:value)]}});
          assert.equal(forgedAttempt.reason,'INVALID_REPORT',JSON.stringify(forgedAttempt));
          if(process.argv.includes('--combat-ready')){
            const forgedBasicRaw=await finishRpc('finish_forged_basic_raw',{...finishPayload,
              report:{...finishReport,damage_attempt_trace:[
                finishReport.damage_attempt_trace[0].map((value,index)=>index===4?firstBasicRaw+1:value),
                finishReport.damage_attempt_trace[1]]}});
            assert.equal(forgedBasicRaw.reason,'INVALID_REPORT',JSON.stringify(forgedBasicRaw));
          }
          const forgedHeroHp=await finishRpc('finish_forged_hero_hp',{...finishPayload,
            report:{...finishReport,hero_hp_trace:[...finishReport.hero_hp_trace.slice(0,1),
              {...finishReport.hero_hp_trace[1],hp:1}]}});
          assert.equal(forgedHeroHp.reason,'INVALID_REPORT',JSON.stringify(forgedHeroHp));
          if(process.argv.includes('--combat-ready')){
            const forgedInitialHp=await finishRpc('finish_forged_initial_hp',{...finishPayload,
              report:{...finishReport,hero_hp_trace:[{t_ms:0,hp:initialHeroHp+1,max_hp:initialHeroHp+1},
                {...finishReport.hero_hp_trace[1],max_hp:initialHeroHp+1}],
                boss_hit_trace:[{...finishReport.boss_hit_trace[0],pre_local_hp:initialHeroHp+1}]}});
            assert.equal(forgedInitialHp.reason,'INVALID_REPORT',JSON.stringify(forgedInitialHp));
          }
          const forgedTrace=await finishRpc('finish_forged_trace',{...finishPayload,
            report:{...finishReport,input_trace:[[0,0,99999,800]]}});
          assert.equal(forgedTrace.reason,'INVALID_REPORT',JSON.stringify(forgedTrace));
          const missingBasic=await finishRpc('finish_missing_basic',{...finishPayload,
            report:{...finishReport,input_trace:finishReport.input_trace.filter((input)=>input[0]!==2)}});
          assert.equal(missingBasic.reason,'INVALID_REPORT',JSON.stringify(missingBasic));
          const duplicateBasic=await finishRpc('finish_duplicate_basic',{...finishPayload,
            report:{...finishReport,input_trace:[...finishReport.input_trace,
              [2,700,500,800,1,700,800]]}});
          assert.equal(duplicateBasic.reason,'INVALID_REPORT',JSON.stringify(duplicateBasic));
          const forgedBossTrace=await finishRpc('finish_forged_boss_trace',{...finishPayload,
            report:{...finishReport,boss_cast_trace:[...finishReport.boss_cast_trace,
              {...finishReport.boss_cast_trace[0],t_ms:900}]}});
          assert.equal(forgedBossTrace.reason,'INVALID_REPORT',JSON.stringify(forgedBossTrace));
          const brokenHpChain=await finishRpc('finish_broken_hp_chain',{...finishPayload,
            report:{...finishReport,events:[{...finishReport.events[0],pre_local_hp:localBossHp+1}]}});
          assert.equal(brokenHpChain.reason,'INVALID_REPORT',JSON.stringify(brokenHpChain));
          const forgedFinalHp=await finishRpc('finish_forged_final_hp',{...finishPayload,
            report:{...finishReport,boss_hp_end:localBossHp-41}});
          assert.equal(forgedFinalHp.reason,'INVALID_REPORT',JSON.stringify(forgedFinalHp));
          if(process.argv.includes('--combat-ready')){
            const missingCast=await finishRpc('finish_missing_ledger_cast',{...finishPayload,
              report:{...finishReport,input_trace:finishReport.input_trace.filter((input)=>input[0]!==1)}});
            assert.equal(missingCast.reason,'INVALID_TALISMAN_CAST_TRACE',JSON.stringify(missingCast));
          }
          assert.equal(sql(`SELECT status FROM log_economy.thien_dao_fight WHERE fight_id='${activeFightId}'`),'started');
          const finished=await finishRpc('finish_valid',finishPayload);
          assert.equal(finished.success,true,JSON.stringify(finished));
          assert.equal(finished.verdict,'flagged');
          assert.equal(finished.validated_damage,'0');
          assert.equal(finished.applied_global_damage,'0');
          assert.deepEqual(await finishRpc('finish_retry',finishPayload),finished);
          const conflict=await finishRpc('finish_conflict',{...finishPayload,
            report:{...finishReport,result:'timeout'}});
          assert.equal(conflict.reason,'REPORT_CONFLICT',JSON.stringify(conflict));
          assert.equal(sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'"),bossHpBefore);
          assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_damage_receipt WHERE fight_id='${activeFightId}'`),'1');
          assert.equal(sql(`SELECT report->>'claimed_damage' FROM log_economy.thien_dao_damage_receipt WHERE fight_id='${activeFightId}'`),'42');
          if(process.argv.includes('--combat-ready')){
            async function rpc(cid,id,body){
              socket.send(JSON.stringify({cid,rpc:{id,payload:JSON.stringify({
                server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,...body})}}));
              let response;
              for(let i=0;i<30&&!response;i++){
                response=packets.find((packet)=>packet.cid===cid);
                if(!response)await new Promise((resolve)=>setTimeout(resolve,100));
              }
              assert.ok(response,`RPC timeout: ${cid}`);
              return JSON.parse(response.rpc.payload);
            }
            const abandonedStart=await rpc('abandon_start','thien_dao_start',{
              hero_id:'hero_1',request_id:'full_bundle_abandon_003'});
            assert.equal(abandonedStart.success,true,JSON.stringify(abandonedStart));
            const abandonedFightId=abandonedStart.fight_id;
            const abandonedCast=await rpc('abandon_cast','thien_dao_talisman_cast',{
              fight_id:abandonedFightId,cast_seq:1,skill_id:'skill_talisman_1'});
            assert.equal(abandonedCast.success,true,JSON.stringify(abandonedCast));
            assert.equal(abandonedCast.durability,98);
            const abandonReceipt=await rpc('abandon_finish','thien_dao_finish',{
              fight_id:abandonedFightId,sequence:1,request_id:abandonedFightId,
              report:{schema_version:3,boss_rng_version:'xorshift32_v1',
                boss_rng_seed:parseInt(abandonedFightId.replace(/-/g,'').slice(0,13),16),
                result:'abandon',claimed_damage:0,elapsed_ms:1000,events:[],input_trace:[]}});
            assert.equal(abandonReceipt.success,true,JSON.stringify(abandonReceipt));
            assert.equal(abandonReceipt.verdict,'rejected');
            assert.equal(abandonReceipt.applied_global_damage,'0');
            assert.equal(sql(`SELECT status FROM log_economy.thien_dao_fight WHERE fight_id='${abandonedFightId}'`),'settled');
            assert.equal(sql(`SELECT value->'items'->0->>'durability' FROM storage
              WHERE user_id='${uid}' AND collection='player_inventory' AND key='s001:g1:items'`),'98');
          }
          sql("INSERT INTO game_servers(server_id,display_name,status) VALUES('s002','Wrong scope fixture','open')");
          socket.send(JSON.stringify({cid:'wrong_scope',rpc:{id:'thien_dao_subscribe',
            payload:JSON.stringify({server_id:'s002',generation:1,app_version:'999.0.0',config_version:1})}}));
          let wrongScope;
          for(let i=0;i<20 && !wrongScope;i++){
            wrongScope=packets.find((packet)=>packet.cid==='wrong_scope');
            if(!wrongScope)await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(wrongScope,'Wrong-scope subscribe did not answer');
          assert.equal(JSON.parse(wrongScope.rpc.payload).reason,'CHARACTER_NOT_READY',wrongScope.rpc.payload);
          socket.send(JSON.stringify({cid:'production_join',rpc:{id:'thien_dao_subscribe',
            payload:JSON.stringify({server_id:'s001',generation:1,app_version:'999.0.0',config_version:1})}}));
          let joinedProduction;
          for(let i=0;i<20 && !joinedProduction;i++){
            joinedProduction=packets.find((packet)=>packet.cid==='production_join');
            if(!joinedProduction)await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(joinedProduction,'Production subscribe did not answer for ready character');
          assert.equal(JSON.parse(joinedProduction.rpc.payload).success,true,
            joinedProduction.rpc.payload);
          if(subscriberCount){
            const accounts=[];
            for(let i=0;i<subscriberCount;i++){
              const response=await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=true`,{
                method:'POST',headers:{Authorization:'Basic '+Buffer.from('defaultkey:').toString('base64'),
                  'Content-Type':'application/json'},body:JSON.stringify({id:`c308-load-${suffix}-${i}`})});
              if(response.status!==200)throw Error(`Load subscriber auth ${i}: ${await response.text()}`);
              const subscriberToken=(await response.json()).token;
              const subscriberId=JSON.parse(Buffer.from(subscriberToken.split('.')[1],'base64url')).uid;
              assert.match(subscriberId,/^[0-9a-f-]{36}$/);
              accounts.push({token:subscriberToken,uid:subscriberId});
            }
            loadAccounts=accounts;
            for(let offset=0;offset<accounts.length;offset+=100){
              const batch=accounts.slice(offset,offset+100);
              sql(`INSERT INTO player_characters(account_id,server_id,generation,status) VALUES ${batch.map((account)=>
                `('${account.uid}','s001',1,'ready')`).join(',')}`);
              sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${batch.map((account)=>
                `('${account.uid}','player_profiles','s001:g1:main','{"level":99,"exp":56961983}'::jsonb,'fixture')`).join(',')}`);
            }
            const connectedAt=Date.now();
            if(sidecarMode){
              fs.writeFileSync(path.join(dir,'load_tokens.json'),JSON.stringify(accounts.map((account)=>account.token)));
              fs.copyFileSync(path.resolve(__dirname,'fixtures/c308_socket_load_sidecar.cjs'),
                path.join(dir,'c308_socket_load_sidecar.cjs'));
              run('run','-d','--rm','--name',sidecar,'--network',network,'-v',`${dir}:/load`,
                'node:22-alpine','node','/load/c308_socket_load_sidecar.cjs',
                multiNode?`ws://${nk}:7350,ws://${nk2}:7350`:`ws://${nk}:7350`,
                '/load/load_tokens.json',String(burstCount),...(finishStorm?['--finish-storm']:[]));
              const ready=await awaitSidecar('ready',180000);
              assert.equal(ready.subscribers,subscriberCount);
              assert.equal(ready.nodes,multiNode?2:1);
              console.log(`C308 direct-network subscribers ready: ${subscriberCount} in ${ready.elapsed_ms} ms`);
            }else for(const [index,account] of accounts.entries()){
              const subscriber=new WebSocket(`ws://127.0.0.1:${port}/ws?lang=en&status=false&token=${account.token}`);
              const received=[];
              subscriber.addEventListener('message',(event)=>received.push(JSON.parse(String(event.data))));
              loadSubscribers.push({socket:subscriber,received});
              await new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>reject(Error(`Load socket ${index} connect timeout`)),5000);
                subscriber.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
                subscriber.addEventListener('error',(event)=>{clearTimeout(timer);
                  let tail='';try{tail=run('logs','--tail','20',nk).slice(-1600);}catch(_e){}
                  reject(Error(`Load socket ${index} failed: ${String(event.error||event.message||'unknown')}\nNakama tail: ${tail}`));},{once:true});
              });
              subscriber.send(JSON.stringify({cid:'load_subscribe',rpc:{id:'thien_dao_subscribe',
                payload:JSON.stringify({server_id:'s001',generation:1,app_version:'1.0.0',config_version:1})}}));
              for(let attempt=0;attempt<30&&!received.some((packet)=>packet.cid==='load_subscribe');attempt++)
                await new Promise((resolve)=>setTimeout(resolve,50));
              const reply=received.find((packet)=>packet.cid==='load_subscribe');
              assert.ok(reply,`Load subscribe ${index} timeout`);
              assert.equal(JSON.parse(reply.rpc.payload).success,true,`Load subscribe ${index}: ${reply.rpc.payload}`);
            }
            if(!sidecarMode)console.log(`C308 load subscribers ready: ${subscriberCount} in ${Date.now()-connectedAt} ms`);
          }
        }
        if(!process.argv.includes('--seed-game')){
          socket.send(JSON.stringify({cid:'join',rpc:{id:'c308_test_join',payload:'{}'}}));
          let joined=false;
          for(let i=0;i<20;i++){
            const reply=packets.find((packet)=>packet.cid==='join');
            if(reply){assert.equal(JSON.parse(reply.rpc.payload).success,true);joined=true;break;}
            await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(joined,'Full-bundle stream join failed');
        }
      const deliveryStartedAt=Date.now();
      sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
        VALUES('s001',1,'season_1',2,'hp_changed','{"hp":"900","status":"active"}'::jsonb)`);
      let delivered=false;
      for(let i=0;i<20;i++){
        if(sql("SELECT dispatched_at IS NOT NULL FROM log_economy.thien_dao_outbox WHERE server_id='s001'")==='t'){
          delivered=true;break;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);
      }
      assert.ok(delivered,`Full bundle did not ACK outbox: ${run('logs',nk).slice(-2000)}`);
      assert.equal(sql("SELECT last_sent_version||':'||has_pending FROM log_economy.thien_dao_stream_delivery WHERE server_id='s001'"),'2:false');
      if(process.argv.includes('--seed-game')){
        const adminAuth=await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=true`,{
          method:'POST',headers:{Authorization:'Basic '+Buffer.from('defaultkey:').toString('base64'),
            'Content-Type':'application/json'},body:JSON.stringify({id:`c308-admin-${suffix}`})});
        if(adminAuth.status!==200)throw Error(`Admin auth failed: ${await adminAuth.text()}`);
        const adminToken=(await adminAuth.json()).token;
        const inspect=await fetch(`http://127.0.0.1:${port}/v2/rpc/admin_thien_dao_inspect`,{
          method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},
          body:JSON.stringify(JSON.stringify({server_id:'s001',generation:1,app_version:'999.0.0',config_version:1}))});
        if(inspect.status!==200)throw Error(`Admin inspect failed: ${await inspect.text()}`);
        const state=JSON.parse((await inspect.json()).payload);
        assert.equal(state.success,true,JSON.stringify(state));
        assert.equal(state.realtime.enabled,true);
        assert.equal(state.realtime.scopes[0].last_sent_version,'2');
        assert.equal(state.realtime.scopes[0].pending_events,0);
        assert.equal(state.sanity[0].season_id,'season_1');
        assert.equal(state.sanity[0].settled_fights,process.argv.includes('--combat-ready')?2:1);
        assert.equal(state.sanity[0].flagged_reports,1);
        assert.equal(state.sanity[0].pending_reviews,1);
        const benefitResponse=await fetch(`http://127.0.0.1:${port}/v2/rpc/admin_thien_dao_set_exp_benefit`,{
          method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},
          body:JSON.stringify(JSON.stringify({server_id:'s001',generation:1,season_id:'season_1',
            expected_revision:state.server.revision,request_id:'prepass_benefit_001',reason:'Fixture prepass gate',exp_multiplier_bps:20000}))});
        if(benefitResponse.status!==200)throw Error(`Admin benefit gate failed: ${await benefitResponse.text()}`);
        assert.equal(JSON.parse((await benefitResponse.json()).payload).reason,'BOSS_NOT_PASSED');
        const reviewRequest=(body)=>fetch(`http://127.0.0.1:${port}/v2/rpc/admin_thien_dao_reports`,{
          method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},
          body:JSON.stringify(JSON.stringify(body))});
        const reviewListResponse=await reviewRequest({server_id:'s001',generation:1,season_id:'season_1'});
        if(reviewListResponse.status!==200)throw Error(`Review list failed: ${await reviewListResponse.text()}`);
        const reviewList=JSON.parse((await reviewListResponse.json()).payload);
        assert.equal(reviewList.reports.length,1);
        assert.deepEqual(reviewList.reports[0].reason_codes,['REPLAY_PENDING']);
        const reviewDetailResponse=await reviewRequest({server_id:'s001',generation:1,season_id:'season_1',fight_id:reviewList.reports[0].fight_id});
        if(reviewDetailResponse.status!==200)throw Error(`Review detail failed: ${await reviewDetailResponse.text()}`);
        const reviewDetail=JSON.parse((await reviewDetailResponse.json()).payload);
        assert.equal(reviewDetail.report.report.claimed_damage,42);
        assert.deepEqual(reviewDetail.report.reason_codes,['REPLAY_PENDING']);
        const rejectRequest=(body)=>fetch(`http://127.0.0.1:${port}/v2/rpc/admin_thien_dao_reject_report`,{
          method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},
          body:JSON.stringify(JSON.stringify(body))});
        const rejectBody={server_id:'s001',generation:1,season_id:'season_1',
          fight_id:reviewList.reports[0].fight_id,expected_revision:state.server.revision,
          request_id:'review_reject_socket_001',reason:'Fixture rejects unverified damage'};
        const rejectedResponse=await rejectRequest(rejectBody);
        if(rejectedResponse.status!==200)throw Error(`Review reject failed: ${await rejectedResponse.text()}`);
        const rejectedReview=JSON.parse((await rejectedResponse.json()).payload);
        assert.equal(rejectedReview.decision,'rejected');
        const rejectedRetry=await rejectRequest(rejectBody);
        assert.equal(JSON.parse((await rejectedRetry.json()).payload).replayed,true);
        const openAfterReview=await reviewRequest({server_id:'s001',generation:1,season_id:'season_1'});
        assert.equal(JSON.parse((await openAfterReview.json()).payload).reports.length,0);
        const reviewedAfterReview=await reviewRequest({server_id:'s001',generation:1,season_id:'season_1',review_state:'rejected'});
        assert.equal(JSON.parse((await reviewedAfterReview.json()).payload).reports[0].review_decision,'rejected');
        const inspectAfterReview=await fetch(`http://127.0.0.1:${port}/v2/rpc/admin_thien_dao_inspect`,{
          method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},
          body:JSON.stringify(JSON.stringify({server_id:'s001',generation:1}))});
        const reviewedSanity=JSON.parse((await inspectAfterReview.json()).payload).sanity[0];
        assert.equal(reviewedSanity.pending_reviews,0);
        assert.equal(reviewedSanity.rejected_reviews,1);
      }
        let received=packets.find((packet)=>packet.stream_data);
        for(let i=0;i<20 && !received;i++){
          await new Promise((resolve)=>setTimeout(resolve,100));
          received=packets.find((packet)=>packet.stream_data);
        }
        assert.ok(received,'Full-bundle worker did not deliver socket packet');
        if(subscriberCount){
          if(sidecarMode){
            const first=await awaitSidecar('first',15000);
            assert.equal(first.received,subscriberCount);
            console.log(`C308 direct-network broadcast: ${subscriberCount+1} sockets received in ${first.received_at_ms-deliveryStartedAt} ms`);
          }else{
            for(let attempt=0;attempt<80&&loadSubscribers.some((entry)=>!entry.received.some((packet)=>packet.stream_data));attempt++)
              await new Promise((resolve)=>setTimeout(resolve,100));
            const missing=loadSubscribers.filter((entry)=>!entry.received.some((packet)=>packet.stream_data)).length;
            assert.equal(missing,0,`Boss stream missed ${missing}/${subscriberCount} load subscribers`);
            console.log(`C308 load broadcast: ${subscriberCount+1} sockets received in ${Date.now()-deliveryStartedAt} ms`);
          }
        }
        assert.equal(received.stream_data.stream.label,'c308:s001:g1:season_1');
        assert.deepEqual(JSON.parse(received.stream_data.data),{
          hp:'900',status:'active',server_id:'s001',generation:1,season_id:'season_1',
          hp_version:'2',event_type:'hp_changed'});
        if(burstCount){
          const latest=2+burstCount;
          const burstStartedAt=Date.now();
          sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
            SELECT 's001',1,'season_1',v,'hp_changed',jsonb_build_object('hp',(1000-v)::text,'status','active')
            FROM generate_series(3,${latest}) AS v`);
          for(let attempt=0;attempt<100&&sql(`SELECT last_sent_version FROM log_economy.thien_dao_stream_delivery
            WHERE server_id='s001'`)!==String(latest);attempt++)
            await new Promise((resolve)=>setTimeout(resolve,100));
          assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND dispatched_at IS NULL"),'0');
          assert.equal(sql(`SELECT sum(attempts) FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND hp_version BETWEEN 3 AND ${latest}`),'1');
          for(let attempt=0;attempt<80&&packets.filter((packet)=>packet.stream_data).length<2;attempt++)
            await new Promise((resolve)=>setTimeout(resolve,100));
          assert.equal(packets.filter((packet)=>packet.stream_data).length,2,
            'Burst should coalesce to one new socket packet');
          assert.equal(JSON.parse(packets.filter((packet)=>packet.stream_data)[1].stream_data.data).hp_version,String(latest));
          let burstElapsedMs=null;
          if(subscriberCount){
            if(sidecarMode){
              const second=await awaitSidecar('second',15000);
              assert.equal(second.received,subscriberCount);
              assert.equal(second.exactly_two,true);
              burstElapsedMs=second.received_at_ms-burstStartedAt;
            }else{
              for(let attempt=0;attempt<80&&loadSubscribers.some((entry)=>entry.received.filter((packet)=>packet.stream_data).length<2);attempt++)
                await new Promise((resolve)=>setTimeout(resolve,100));
              assert.equal(loadSubscribers.filter((entry)=>entry.received.filter((packet)=>packet.stream_data).length!==2).length,0,
                'Burst should send exactly one new packet to each subscriber');
              burstElapsedMs=Date.now()-burstStartedAt;
            }
          }
          console.log(`C308 burst coalesced: ${burstCount} HP events to one packet per socket in ${burstElapsedMs ?? (Date.now()-burstStartedAt)} ms`);
        }
        if(process.argv.includes('--seed-game')){
          socket.send(JSON.stringify({cid:'leave',rpc:{id:'thien_dao_unsubscribe',
            payload:JSON.stringify({server_id:'s001',generation:1,season_id:'season_1',
              app_version:'999.0.0',config_version:1})}}));
          let left;
          for(let i=0;i<20 && !left;i++){
            left=packets.find((packet)=>packet.cid==='leave');
            if(!left)await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(left,'Production unsubscribe did not answer');
          assert.equal(JSON.parse(left.rpc.payload).success,true,left.rpc.payload);
          const afterVersion=3+burstCount;
          sql(`UPDATE thien_dao_boss_instances SET hp=800,hp_version=${afterVersion} WHERE server_id='s001'`);
          sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
            VALUES('s001',1,'season_1',${afterVersion},'hp_changed','{"hp":"800","status":"active"}'::jsonb)`);
          let acked=false;
          for(let i=0;i<20 && !acked;i++){
            acked=sql(`SELECT dispatched_at IS NOT NULL FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND hp_version=${afterVersion}`)==='t';
            if(!acked)await new Promise((resolve)=>setTimeout(resolve,100));
          }
          assert.ok(acked,'Worker did not ACK post-unsubscribe event');
          await new Promise((resolve)=>setTimeout(resolve,250));
          assert.equal(packets.filter((packet)=>packet.stream_data).length,burstCount?2:1,
            'Unsubscribed socket received another HP packet');
          if(process.argv.includes('--combat-ready')){
            const uid=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).uid;
            sql(`UPDATE thien_dao_weekly_attempts SET max_attempts=4
              WHERE server_id='s001' AND character_id='${uid}'`);
            async function envelopeRpc(cid,id,body){
              socket.send(JSON.stringify({cid,rpc:{id,payload:JSON.stringify({
                server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,...body})}}));
              let response;
              for(let i=0;i<30&&!response;i++){
                response=packets.find((packet)=>packet.cid===cid);
                if(!response)await new Promise((resolve)=>setTimeout(resolve,100));
              }
              assert.ok(response,`Envelope RPC timeout: ${cid}`);
              return JSON.parse(response.rpc.payload);
            }
            const start=await envelopeRpc('envelope_start','thien_dao_start',{
              hero_id:'hero_1',request_id:'full_bundle_envelope_004'});
            assert.equal(start.success,true,JSON.stringify(start));
            const report={schema_version:4,result:'loss',elapsed_ms:1000,claimed_damage:10,
              player_hp_end:0,boss_hp_end:Math.round(start.snapshot.boss_attributes.hp)-10,
              basic_attacks:1,damage_buckets:[[0,1,0,10]],hero_casts:[],talisman_casts:[]};
            const finish=await envelopeRpc('envelope_finish','thien_dao_finish',{
              fight_id:start.fight_id,sequence:1,request_id:start.fight_id,report});
            // This isolated full-bundle fixture intentionally has no C277 economy
            // ledger. The boss commit succeeds, but direct reward stays pending.
            assert.equal(finish.reason,'BOSS_REWARD_PENDING',JSON.stringify(finish));
            assert.equal(sql(`SELECT verdict FROM log_economy.thien_dao_damage_receipt
              WHERE fight_id='${start.fight_id}'`),'accepted');
          }
          if(finishStorm){
            const {runFinishStorm}=require('./fixtures/c308_finish_storm.cjs');
            const measured=await runFinishStorm({accounts:loadAccounts,sql,pg,nk,dir,port,suffix,awaitSidecar});
            const output=path.resolve(__dirname,process.argv.includes('--storm-realistic')
              ?'../docs/reports/C308_FINISH_REALISTIC_RESULT.json'
              :'../docs/reports/C308_FINISH_STORM_RESULT.json');
            fs.writeFileSync(output,JSON.stringify(measured,null,2)+'\n');
            console.log(`C308 finish storm report: ${output}`);
            assert.equal(measured.acceptance.overall_pass,true,
              `C308 finish storm performance gate failed: ${JSON.stringify(measured.acceptance)}`);
          }
        }
      }finally{for(const subscriber of loadSubscribers)subscriber.socket.close();socket.close();}
    }
    console.log(process.argv.includes('--no-register')
      ? 'PASS C308 Nakama 3.24.2: diagnostic full game bundle boot without worker registration'
      : `PASS C308 Nakama 3.24.2: full bundle ${process.argv.includes('--combat-ready')?'effective admission':'readiness gate'}, finish receipt/idempotency/conflict, HP socket packet and outbox ACK`);
    return;
  }
  assert.ok(logs.includes('C308_SMOKE_CREATED'), `Match creation failed:\n${logs.slice(-2000)}`);
  assert.ok(logs.includes('C308_SMOKE_MATCH_INIT'), `Match init missing:\n${logs.slice(-2000)}`);
  for (let i = 0; i < 15 && !logs.includes('C308_SMOKE_MATCH_LOOP'); i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    logs = run('logs', nk);
  }
  assert.ok(logs.includes('C308_SMOKE_MATCH_LOOP'), `Empty worker did not tick:\n${logs.slice(-2000)}`);
  const port = Number(run('port', nk, '7350/tcp').match(/:(\d+)$/)?.[1]);
  assert.ok(port > 0, 'Nakama HTTP port missing');
  const base = `http://127.0.0.1:${port}`;
  const auth = await fetch(`${base}/v2/account/authenticate/custom?create=true`, {
    method:'POST',headers:{Authorization:'Basic '+Buffer.from('defaultkey:').toString('base64'),
      'Content-Type':'application/json'},body:JSON.stringify({id:`c308-smoke-${suffix}`})
  });
  if(auth.status!==200)throw Error(`Authentication failed: ${await auth.text()}`);
  const token = (await auth.json()).token;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?lang=en&status=false&token=${token}`);
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Socket connect timeout')),5000);
      socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
      socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('Socket connect failed'));},{once:true});
    });
    const subscribed = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Socket subscribe timeout')),5000);
      const onMessage=(event)=>{const body=JSON.parse(String(event.data));
        if(body.cid==='sub'){clearTimeout(timer);socket.removeEventListener('message',onMessage);resolve(body);}};
      socket.addEventListener('message',onMessage);
    });
    socket.send(JSON.stringify({cid:'sub',rpc:{id:'c308_smoke_subscribe',payload:'{}'}}));
    const joined = await subscribed;
    assert.equal(JSON.parse(joined.rpc.payload).success,true);
    const delivered = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Stream delivery timeout')),5000);
      const onMessage=(event)=>{const body=JSON.parse(String(event.data));
        if(body.stream_data){clearTimeout(timer);socket.removeEventListener('message',onMessage);resolve(body.stream_data);}};
      socket.addEventListener('message',onMessage);
    });
    const sent = await fetch(`${base}/v2/rpc/c308_smoke_send`,{method:'POST',
      headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify('{}')});
    if(sent.status!==200)throw Error(`Send RPC failed: ${await sent.text()}`);
    const stream = await delivered;
    assert.equal(stream.stream.mode,123);
    assert.equal(stream.stream.label,'c308:smoke');
    assert.deepEqual(JSON.parse(stream.data),{hp:'900',hp_version:'2'});
  } finally { socket.close(); }
  console.log('PASS C308 Nakama 3.24.2: match tick and custom stream socket delivery');
} finally {
  for (const name of [sidecar,nk2,nk,pg]) { try { run('stop', name); } catch (_) { /* best effort */ } }
  try { run('rm', nk2); } catch (_) { /* best effort */ }
  try { run('rm', nk); } catch (_) { /* best effort */ }
  try { run('network', 'rm', network); } catch (_) { /* best effort */ }
  const resolved = path.resolve(dir);
  const tempRoot = path.resolve(os.tmpdir()) + path.sep;
  if (resolved.startsWith(tempRoot)) fs.rmSync(resolved, { recursive: true, force: true });
} }
main().catch((error)=>{console.error(error);process.exitCode=1;});
