// Runs only inside the disposable database network namespace.
const assert = require('node:assert/strict');
const url = 'http://127.0.0.1:7350';
const ticket = '10000000-0000-4000-8000-000000000001';
async function auth(id) {
  const r = await fetch(url+'/v2/account/authenticate/custom?create=false', {
    method:'POST',headers:{authorization:'Basic '+Buffer.from('fixture-key:').toString('base64'),
      'content-type':'application/json'},body:JSON.stringify({id})});
  assert.equal(r.status,200);
  return (await r.json()).token;
}
async function rpc(token,admin,action,data={},port=7350,discard=false) {
  const r = await fetch('http://127.0.0.1:'+port+'/v2/rpc/'+(admin?'admin_':'')+'support_rollback',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(JSON.stringify({ticket,request_id:crypto.randomUUID(),reason:'HTTP support test',action,...data}))});
  assert.equal(r.status,200);
  if(discard){ await r.body.cancel(); return; }
  return JSON.parse((await r.json()).payload);
}
async function fixture(token,name,step=''){
  const r=await fetch(url+'/v2/rpc/fixture_'+name,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(JSON.stringify({step}))});
  assert.equal(r.status,200);
  return JSON.parse((await r.json()).payload);
}
async function waitStage(token,stage){
  for(let i=0;i<100;i++){
    if((await fixture(token,'control')).step===stage)return;
    await new Promise(r=>setTimeout(r,20));
  }
  assert.fail('Missing '+stage);
}
(async()=>{
  const player=await auth('fixture-player'), admin=await auth('fixture-admin'), reviewer=await auth('fixture-reviewer');
  assert.equal((await rpc(player,true,'HISTORY')).success,false);
  assert.equal((await rpc(reviewer,false,'HISTORY')).success,false);
  const opened=await rpc(player,false,'OPEN',{scope:'s002:g1',kind:'PRE_GRANT',order:'test-A'});
  assert.ok(opened.success);
  const preview=await rpc(admin,true,'PREVIEW',opened.data);
  assert.equal(preview.data.status,'WAITING_PLAYER');
  const plan=preview.data;
  const history=await rpc(player,false,'HISTORY');
  assert.ok(history.data.cases.every(c=>!c.timeline.length));
  assert.equal((await rpc(player,false,'CONFIRM',plan)).data.status,'WAITING_APPROVAL');
  assert.equal((await rpc(reviewer,true,'APPROVE',plan)).data.status,'APPROVED');
  const running=fixture(player,'write');
  await waitStage(admin,'active');
  const busy=await rpc(admin,true,'APPLY',plan,7450);
  assert.equal(busy.data.error,'ACCOUNT_BUSY');
  await fixture(admin,'control','continue');
  assert.ok((await running).written);
  await fixture(admin,'control','pause_before_lease');
  const delayed=fixture(player,'write');
  await waitStage(admin,'checked_login');
  const executor=await auth('fixture-executor');
  const race=await Promise.all([rpc(admin,true,'APPLY',plan),rpc(executor,true,'APPLY',plan,7450)]);
  assert.equal(race.filter(x=>x.data.status==='VERIFIED'&&!x.data.error).length,1);
  assert.equal(race.filter(x=>x.data.error==='TERMINAL').length,1);
  await fixture(admin,'control','continue');
  assert.equal((await delayed).reason,'SESSION_REPLACED');
  console.log('PASS active gameplay write blocks Apply; login checked before Apply cannot write after it');
  for(const port of [7350,7450]){
    assert.equal((await rpc(player,false,'HISTORY',{},port)).reason,'SESSION_REPLACED');
    assert.equal((await rpc(player,false,'UNDO',{parent:plan.case_id},port)).reason,'SESSION_REPLACED');
  }
  const freshPlayer=await auth('fixture-player');
  const undo=await rpc(freshPlayer,false,'UNDO',{parent:plan.case_id});
  const next=(await rpc(admin,true,'PREVIEW',undo.data)).data;
  assert.equal((await rpc(freshPlayer,false,'CONFIRM',next,7450)).data.status,'WAITING_APPROVAL');
  assert.equal((await rpc(reviewer,true,'APPROVE',next)).data.status,'APPROVED');
  const recovery={...next,request_id:crypto.randomUUID()};
  await rpc(admin,true,'APPLY',recovery,7450,true);
  const receipt=await rpc(admin,true,'APPLY',recovery,7350);
  assert.equal(receipt.data.status,'VERIFIED');
  assert.ok(!receipt.data.error);
  assert.equal((await rpc(freshPlayer,false,'HISTORY',{},7450)).reason,'SESSION_REPLACED');
  const audit=await rpc(admin,true,'HISTORY');
  const applied=audit.data.cases.find(c=>c.case_id===plan.case_id);
  assert.equal(applied.status,'UNDONE');
  assert.equal(new Set(applied.timeline.filter(e=>e.action==='APPLY').map(e=>e.actor)).size,2);
  assert.equal(audit.data.cases.find(c=>c.case_id===next.case_id).timeline.filter(e=>e.action==='APPLY').length,1);
  console.log('PASS two executing admins on two Nakama nodes, stale sessions after Apply and Undo, discarded response and cross-node retry');
  console.log('PASS Nakama HTTP custom sessions, isolation, permission, concurrent apply, preview, confirm, approve, apply, undo, timeline');
})().catch(e=>{console.error('ERROR: HTTP fixture '+e.stack.split('\n').find(l=>l.includes('[stdin]')));process.exitCode=1;});
