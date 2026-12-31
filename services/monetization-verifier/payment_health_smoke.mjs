// Run in an isolated verifier container. No Google account or real order is used.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

let review = 0;
const calls = [];
const fixture = createServer(async (req,res)=>{
  let body = '';
  for await (const chunk of req) body += chunk;
  const {action} = JSON.parse(body);
  calls.push(action);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({success:true,jobs:[],expired_count:0,
    stats:{oldest_paid_seconds:0,review_count:review,outstanding:0}}));
});
fixture.listen(0,'127.0.0.1');
await once(fixture,'listening');
const secret = randomBytes(32).toString('hex');
Object.assign(process.env,{
  PORT:'18081',APP_ENVIRONMENT:'develop',NAKAMA_HTTP_KEY:'fixture',
  NAKAMA_DEVELOP_URL:'http://127.0.0.1:'+fixture.address().port,
  PURCHASE_RECOVERY_ENABLED:'true',CHECKOUT_EXPIRY_SWEEP_ENABLED:'true',
  MONETIZATION_VERIFIER_SECRET:secret,PURCHASE_RECOVERY_ENCRYPTION_KEY:randomBytes(32).toString('base64'),
  GOOGLE_PUBSUB_AUDIENCE:'fixture',GOOGLE_PUBSUB_SERVICE_ACCOUNT_EMAIL:'fixture@example.invalid',
  GOOGLE_PLAY_PACKAGE_NAME:'fixture.game',
});
await import('./src/server.js');
const check=(auth=true)=>fetch('http://127.0.0.1:18081/health/payments',{
  headers:auth?{Authorization:'Bearer '+secret}:{},signal:AbortSignal.timeout(2000)
});
await sleep(200);
assert.equal((await check(false)).status,403);
assert.equal((await check()).status,503);
for(let i=0;i<40&&!calls.includes('expire_checkouts');i++)await sleep(500);
assert(calls.includes('lease')&&calls.includes('expire_checkouts'));
const healthy=await check();
assert.equal(healthy.status,200);
assert.equal((await healthy.json()).ok,true);
review=1;
assert.equal((await check()).status,503);
console.log('PASS verifier authenticated readiness, scheduled lease, expiry sweep and review alert');
process.exit(0);
