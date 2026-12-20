import test from 'node:test';
import assert from 'node:assert/strict';
import {createGameRate} from '../src/game-rate.js';
import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

const fixture={ACCOUNT_IDENTITY_SECRET:'fixture',GAME_RATE_REDIS_ADDR:'localhost:6379'};
const rpc={kind:'rpc',user:'a',ip:'192.0.2.1',id:'award_stage_progression'};
test('per-node fallback limits before Redis is ready',async()=>{
 const node=createGameRate(fixture);
 for(const expected of ['local','local','limit'])assert.equal((await node.check(rpc)).decision,expected);
});
test('shared Redis admission, expiry and login reset',{skip:process.env.TEST_GAME_RATE!=='1'},async t=>{
 const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
 const cid=docker('run','--rm','-d','-p','127.0.0.1::6379','redis:7-alpine');
 t.after(()=>{if(docker('ps','-aq','--filter','id='+cid))docker('rm','-f',cid)});
 const env={...fixture,GAME_RATE_REDIS_ADDR:docker('port',cid,'6379/tcp')};
 const a=createGameRate(env),b=createGameRate(env);
 try{
  await Promise.all([a.start(),b.start()]);
  const results=await Promise.all(Array.from({length:8},(_,i)=>(i%2?a:b).check({...rpc,ip:'192.0.2.'+i})));
  assert.equal(results.filter(r=>r.decision==='allow').length,2);
  assert.equal(results.filter(r=>r.decision==='limit'&&r.retry_after===1).length,6);
  assert.equal((await b.check({...rpc,user:'b'})).decision,'allow');
  assert.equal((await b.check({...rpc,id:'store_purchase'})).decision,'allow');
  await sleep(1050);
  assert.equal((await b.check(rpc)).decision,'allow');
  const bootstrap={...rpc,user:'heartbeat',id:'get_config_bootstrap'};
  for(let i=0;i<30;i++)assert.equal((await a.check({...bootstrap,id:'action'+i})).decision,'allow');
  assert.equal((await b.check({...bootstrap,id:'other'})).decision,'limit');
  for(const id of ['session_status','compliance_access','health_heartbeat'])
   assert.equal((await b.check({...bootstrap,id})).decision,'allow');
  await sleep(1050);
  for(let batch=0;batch<3;batch++){
   for(let i=0;i<10;i++)assert.equal((await a.check(bootstrap)).decision,'allow');
   await sleep(1050);
  }
  const limited=await b.check(bootstrap);
  assert.equal(limited.decision,'limit');
  assert.ok(limited.retry_after>1);
  assert.equal((await b.check({...bootstrap,id:'get_game_config'})).decision,'allow');
  const login={kind:'email',ip:rpc.ip,email:'test@example.invalid'};
  for(let i=0;i<10;i++)assert.equal((await a.check(login)).decision,'allow');
  assert.equal((await b.check({...login,email:'TEST@example.invalid'})).decision,'limit');
  assert.equal((await a.check({...login,email:'other@example.invalid'})).decision,'allow');
  await b.check({...login,kind:'success'});
  assert.equal((await a.check(login)).decision,'allow');
  for(let i=0;i<=15;i++)assert.equal((await a.check({kind:'google',device:'a'.repeat(32),ip:'192.0.2.'+i})).decision,i<15?'allow':'limit');
  docker('stop',cid);
  await sleep(100);
  assert.equal((await a.check(rpc)).decision,'local');
 }finally{a.close();b.close()}
});
