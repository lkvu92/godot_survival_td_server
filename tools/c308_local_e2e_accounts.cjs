/* Operator-only C308 local account audit and 10-account combat cohort. Password via env only. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const {query}=require('./local_test_accounts.cjs');
const {literal}=require('./enemy_catalog_db.cjs');
const db='ttl-data-dev-postgres-1';
function sql(body){
  return cp.execFileSync('docker',['exec','-i',db,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    {input:body,encoding:'utf8',maxBuffer:4*1024*1024});
}
function key(){
  const text=fs.readFileSync(path.join(__dirname,'../nakama/.env.local'),'utf8');
  const row=text.split(/\r?\n/).find(s=>/^(NAKAMA_SERVER_KEY|SERVER_KEY)=/.test(s));
  assert(row,'Local server key missing');
  return row.slice(row.indexOf('=')+1).replace(/^['"]|['"]$/g,'');
}
async function auth(email){
  const password=process.env.TTL_TEST_ACCOUNT_PASSWORD;
  assert(password,'TTL_TEST_ACCOUNT_PASSWORD required');
  const r=await fetch('http://127.0.0.1:7350/v2/account/authenticate/email?create=false',{
    method:'POST',headers:{Authorization:'Basic '+Buffer.from(key()+':').toString('base64'),'Content-Type':'application/json'},
    body:JSON.stringify({email,password})});
  if(!r.ok)throw Error(`Authentication failed ${email}: HTTP ${r.status}`);
  return (await r.json()).token;
}
async function rpc(token,name,body){
  const r=await fetch('http://127.0.0.1:7350/v2/rpc/'+name,{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(JSON.stringify(body))});
  const wire=await r.json();
  if(!r.ok)throw Error(`${name}: HTTP ${r.status} ${String(wire.message||wire.error||'rejected')}`);
  return JSON.parse(wire.payload);
}
const existing=[1,10,20,30,40,50,60,70,80,90,99].map(n=>`test.lv${n}@lkvustudio.com`);
const cohort=Array.from({length:10},(_,i)=>`test.td99.${String(i+1).padStart(2,'0')}@lkvustudio.com`);
async function audit(){
  const rows=query('SELECT u.email,s.value FROM users u JOIN storage s ON s.user_id=u.id WHERE s.collection='+literal('player_profiles'));
  const result=[];
  for(const email of existing){
    await auth(email);
    const row=rows.find(x=>x.email===email);
    assert(row,`Profile missing: ${email}`);
    result.push({email,authenticated:true,level:row.value.level,exp:row.value.exp});
  }
  console.log(JSON.stringify(result));
}
async function create(){
  await auth(existing[0]);
  const users=query('SELECT id,email FROM users WHERE email='+literal(existing[0]));
  assert.equal(users.length,1);
  const template=users[0];
  const present=query('SELECT email FROM users').map(x=>x.email);
  for(let i=0;i<cohort.length;i++){
    const email=cohort[i],username=`test_td99_${String(i+1).padStart(2,'0')}`;
    if(!present.includes(email)){
      const uid=crypto.randomUUID();
      sql(`BEGIN; INSERT INTO users(id,username,display_name,email,password,metadata,verify_time)
        SELECT ${literal(uid)}::uuid,${literal(username)},${literal('Test TD99 '+String(i+1))},${literal(email)},
          password,'{}'::jsonb,NOW() FROM users WHERE id=${literal(template.id)}::uuid;
        INSERT INTO account_identity_verifications(user_id,email,source)
        VALUES(${literal(uid)}::uuid,${literal(email)},'operator_local_test_fixture_c308'); COMMIT;`);
    }
    const token=await auth(email);
    const created=await rpc(token,'create_character',{
      server_id:'s0000',generation:1,app_version:'1.1.0',platform:'android',config_version:0});
    assert.equal(created.success,true,`create_character ${email}: ${JSON.stringify(created)}`);
    console.log(JSON.stringify({email,character_created:created.created===true}));
  }
}
function grant(){
  const selected=[...cohort,existing[10]];
  const rows=query(`SELECT u.id AS user_id,u.email,s.collection,s.key,s.version,s.value
    FROM users u JOIN storage s ON s.user_id=u.id
    WHERE u.email IN (${selected.map(literal).join(',')})
      AND s.collection IN ('player_profiles','player_heroes')`);
  const source=rows.filter(x=>x.email===existing[10]);
  const sourceHero=source.find(x=>x.collection==='player_heroes')?.value.heroes.find(x=>x.hero_id==='hero_1');
  assert(sourceHero?.owned&&sourceHero.level===99,'Level-99 hero template missing');
  const commands=['BEGIN;','SET LOCAL lock_timeout=\'5s\';'];
  for(const email of cohort){
    const found=rows.filter(x=>x.email===email);
    assert.equal(found.length,2,`Profile/hero storage missing: ${email}`);
    const profile=found.find(x=>x.collection==='player_profiles');
    const heroes=found.find(x=>x.collection==='player_heroes');
    assert(profile&&heroes);
    if(profile.value.level===99&&profile.value.exp===56961983)continue;
    assert.equal(profile.value.level,1,`Unexpected existing level for ${email}`);
    const nextProfile={...profile.value,level:99,exp:56961983,next_level_exp:0};
    const nextHeroes=structuredClone(heroes.value);
    const index=nextHeroes.heroes.findIndex(x=>x.hero_id==='hero_1');
    assert(index>=0);
    nextHeroes.heroes[index]=structuredClone(sourceHero);
    for(const [row,value] of [[profile,nextProfile],[heroes,nextHeroes]]){
      commands.push(`DO $$ BEGIN UPDATE storage SET value=${literal(JSON.stringify(value))}::jsonb,
        version=${literal(crypto.randomUUID().replaceAll('-',''))},update_time=NOW()
        WHERE user_id=${literal(row.user_id)}::uuid AND collection=${literal(row.collection)}
          AND key=${literal(row.key)} AND version=${literal(row.version)};
        IF NOT FOUND THEN RAISE EXCEPTION 'C308 stale storage'; END IF; END $$;`);
    }
  }
  commands.push('COMMIT;');
  sql(commands.join('\n'));
  const updated=query(`SELECT u.email,s.value->>'level' AS level,s.value->>'exp' AS exp
    FROM users u JOIN storage s ON s.user_id=u.id
    WHERE u.email IN (${cohort.map(literal).join(',')}) AND s.collection='player_profiles' ORDER BY u.email`);
  assert.equal(updated.length,10);
  assert(updated.every(x=>x.level==='99'&&x.exp==='56961983'));
  console.log(JSON.stringify({granted:updated.length,level:99,exp:56961983}));
}
async function status(){
  const result=[];
  for(const email of [existing[0],existing[10],cohort[0],cohort[9]]){
    const token=await auth(email);
    const entered=await rpc(token,'enter_server',{
      server_id:'s0000',generation:1,app_version:'1.1.0',platform:'android',config_version:0});
    assert.equal(entered.success,true,`enter_server ${email}: ${JSON.stringify(entered)}`);
    if(cohort.includes(email)){
      const loaded=await rpc(token,'load_player_profile',{server_id:'s0000',generation:1,
        app_version:'1.0.0',platform:'android',config_version:0});
      assert.notEqual(loaded.success,false,`load_player_profile ${email}: ${JSON.stringify(loaded)}`);
    }
    const state=await rpc(token,'thien_dao_status',{server_id:'s0000',generation:1,
      app_version:'1.0.0',platform:'android',config_version:0});
    result.push({email,success:state.success,reason:state.reason||state.code||state.message,raw:state.success?undefined:state,
      eligibility:state.eligibility,attempts:state.attempts,boss_status:state.boss?.status,
      combat_ready:state.combat_ready});
  }
  console.log(JSON.stringify(result));
}
async function combat(){
  const sessions=await Promise.all(cohort.map(async(email,i)=>{
    const token=await auth(email);
    const enter=await rpc(token,'enter_server',{server_id:'s0000',generation:1,
      app_version:'1.0.0',platform:'android',config_version:0});
    assert.equal(enter.success,true,`enter ${i}: ${JSON.stringify(enter)}`);
    const loaded=await rpc(token,'load_player_profile',{server_id:'s0000',generation:1,
      app_version:'1.0.0',platform:'android',config_version:0});
    assert.notEqual(loaded.success,false,`load_player_profile ${email}: ${JSON.stringify(loaded)}`);
    return {email,token,index:i+1};
  }));
  const runTag=Date.now();
  const starts=await Promise.all(sessions.map(async(s)=>{
    const request_id=`c308_local_e2e_${runTag}_${String(s.index).padStart(2,'0')}`;
    const result=await rpc(s.token,'thien_dao_start',{server_id:'s0000',generation:1,
      hero_id:'hero_1',request_id,app_version:'1.0.0',platform:'android',config_version:0});
    return {...s,start:result};
  }));
  const failures=starts.filter(s=>s.start.success!==true);
  if(failures.length){
    console.log(JSON.stringify({stage:'start',success:starts.length-failures.length,
      failed:failures.map(s=>({email:s.email,reason:s.start.reason||s.start.message}))}));
    throw Error('C308 concurrent start failed');
  }
  await new Promise(resolve=>setTimeout(resolve,3000));
  const finishes=await Promise.all(starts.map(async(s)=>{
    const snapshot=s.start.snapshot;
    const localHp=Math.round(Number(snapshot?.boss_attributes?.hp));
    assert(Number.isSafeInteger(localHp)&&localHp>10,'Boss snapshot HP missing');
    const report={schema_version:4,result:'loss',elapsed_ms:2000,claimed_damage:10,
      player_hp_end:0,boss_hp_end:localHp-10,basic_attacks:1,
      damage_buckets:[[0,1,0,10]],hero_casts:[],talisman_casts:[]};
    const request_id='td_fin_'+s.start.fight_id.replaceAll('-','');
    const body={server_id:'s0000',generation:1,fight_id:s.start.fight_id,sequence:1,
      request_id,report,app_version:'1.0.0',platform:'android',config_version:0};
    const receipt=await rpc(s.token,'thien_dao_finish',body);
    return {email:s.email,fight_id:s.start.fight_id,receipt,body,token:s.token};
  }));
  const accepted=finishes.filter(f=>f.receipt.success===true&&f.receipt.verdict==='accepted');
  const receiptRows=query(`SELECT count(*)::int AS n,coalesce(sum(applied_global_damage),0)::bigint AS damage
    FROM log_economy.thien_dao_damage_receipt WHERE fight_id IN
    (${finishes.map(f=>literal(f.fight_id)+'::uuid').join(',')})`)[0];
  console.log(JSON.stringify({stage:'finish',started:starts.length,accepted:accepted.length,
    receipts:receiptRows.n,applied:receiptRows.damage,
    failed:finishes.filter(f=>f.receipt.success!==true).map(f=>({email:f.email,reason:f.receipt.reason||f.receipt.message}))}));
  assert.equal(accepted.length,10);
  assert.equal(receiptRows.n,10);
  const replay=await rpc(finishes[0].token,'thien_dao_finish',finishes[0].body);
  assert.equal(replay.success,true);
  const after=query(`SELECT count(*)::int AS n,coalesce(sum(applied_global_damage),0)::bigint AS damage
    FROM log_economy.thien_dao_damage_receipt WHERE fight_id IN
    (${finishes.map(f=>literal(f.fight_id)+'::uuid').join(',')})`)[0];
  assert.deepEqual(after,receiptRows);
  console.log(JSON.stringify({stage:'retry',receipt_count:after.n,applied:after.damage}));
}
function transition(action){
  assert(['activate','pause'].includes(action));
  const actor=query('SELECT id FROM users WHERE email='+literal(existing[10]))[0];
  const server=query('SELECT revision FROM game_servers WHERE server_id='+literal('s0000'))[0];
  const boss=query('SELECT status FROM thien_dao_boss_instances WHERE server_id='+literal('s0000'))[0];
  assert(actor&&server);
  const actual=action==='activate'&&boss?.status==='paused'?'resume':action;
  const request=`c308_local_e2e_${actual}_${server.revision}`;
  const text=`SELECT public.thien_dao_admin_transition(${literal(actor.id)}::uuid,
    's0000',1,'season_1',${server.revision},${literal(request)},
    'Local C308 account cohort test',${literal(actual)},${action==='activate'?'true':'false'});`;
  const result=JSON.parse(sql(text));
  assert.equal(result.success,true,JSON.stringify(result));
  console.log(JSON.stringify({action,status:result.status,revision:result.after_revision}));
}
async function main(){
  if(process.argv[2]==='audit')return audit();
  if(process.argv[2]==='create')return create();
  if(process.argv[2]==='grant')return grant();
  if(process.argv[2]==='status')return status();
  if(process.argv[2]==='combat')return combat();
  if(process.argv[2]==='activate')return transition('activate');
  if(process.argv[2]==='pause')return transition('pause');
  throw Error('Expected audit, create, grant, status, combat, activate or pause');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
