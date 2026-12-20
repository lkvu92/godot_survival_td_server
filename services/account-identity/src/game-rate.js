import {createClient} from '@redis/client';
import {createHmac} from 'node:crypto';

// Fixed windows start with the first admitted request. Rejections never extend TTL.
const script = `
local wait=0
for i,key in ipairs(KEYS) do
 if tonumber(redis.call('GET',key) or 0)>=tonumber(ARGV[2*i-1]) then
  wait=math.max(wait,redis.call('PTTL',key),1)
 end
end
if wait>0 then return wait end
for i,key in ipairs(KEYS) do
 if redis.call('INCR',key)==1 then redis.call('PEXPIRE',key,ARGV[2*i]) end
end
return 0`;

function quota(id){
 if(id==='award_stage_progression'||id.includes('leaderboard'))return [2,1];
 if(id==='get_config_bootstrap')return [30,60];
 if(id==='get_game_config')return [5,60];
 if(/^(start_|begin_|get_stage_plan)/.test(id))return [3,1];
 return [/^(get_|load_|buy_|store_purchase|purchase_|claim_|redeem_)/.test(id)?5:10,1];
}

export function createGameRate(env){
 if(!env.GAME_RATE_REDIS_ADDR)return null;
 const [host,port]=env.GAME_RATE_REDIS_ADDR.split(':');
 const client=createClient({socket:{host,port:Number(port),connectTimeout:500},
  username:env.WORKER_REDIS_USERNAME||undefined,password:env.GAME_RATE_PASSWORD||undefined,
  disableOfflineQueue:true,commandsQueueMaxLength:512});
 client.on('error',()=>{});
 const key=(...parts)=>'c309:sandbox:'+createHmac('sha256',env.GAME_RATE_PASSWORD||env.ACCOUNT_IDENTITY_SECRET)
  .update(JSON.stringify(parts)).digest('hex');
 const local=new Map();
 let degraded=false,lastSample=0;
 async function check({kind,user,id,ip,device,email,transport}){
  const rules=[];
  const add=(k,n,s)=>rules.push([k,n,s*1000]);
  const installation=/^[a-f0-9]{32}$/.test(device||'')?device:null;
  const loginKey=key('attempt',ip,String(email||'').trim().toLowerCase());
  if(kind==='rpc'&&user&&id){
   // Only registered server route names can select these bounded counters.
   const health=['get_config_bootstrap','session_status','compliance_access','health_heartbeat'].includes(id);
   const prefix=health?'health:':'';
   add(key(prefix+'account',user),health?12:30,1);
   add(key('rpc',user,id),...quota(id));
   if(ip)add(key(prefix+'network',ip),health?90:180,1);
   if(installation)add(key(prefix+'device',installation),health?24:60,1);
  }else if(['email','google','device'].includes(kind)){
   if(ip)add(key('login',ip),90,60);
   if(installation)add(key('login-device',installation),15,60);
   if(kind==='email'&&email)add(loginKey,10,300);
  }else if(kind!=='success')return {decision:'unavailable'};
  if(!rules.length&&kind!=='success')return {decision:'unavailable'};
  let wait=0,timer;
  try{
   if(!client.isReady)throw Error();
   const result=await Promise.race([
    kind==='success'?client.del(loginKey):client.eval(script,{
     keys:rules.map(r=>r[0]),arguments:rules.flatMap(r=>r.slice(1).map(String))}),
    new Promise((_,reject)=>{timer=setTimeout(reject,80)})]);
   if(kind!=='success')wait=Number(result);
   if(degraded)console.info('Game rate Redis recovered');
   degraded=false;
  }catch{
   if(!degraded)console.warn('Game rate using per-node limits');
   degraded=true;
   const now=Date.now();
   if(local.size>=20000)for(const [k,v] of local)if(v.end<=now)local.delete(k);
   for(const [k,n] of rules){
    const v=local.get(k);
    if(v?.end>now&&v.count>=n)wait=Math.max(wait,v.end-now);
   }
   if(!wait)for(const [k,,ttl] of rules){
    const v=local.get(k);
    if(v?.end>now)v.count++;
    else if(local.size<20000)local.set(k,{count:1,end:now+ttl});
    else return {decision:'unavailable'};
   }
  }finally{clearTimeout(timer)}
  if(kind==='success')local.delete(loginKey);
  if(wait&&Date.now()-lastSample>=1000){
   lastSample=Date.now();
   console.warn(JSON.stringify({event:'game_rate_limit',route:kind==='rpc'?id:kind,
    account:user?key('log',user).slice(-16):undefined,transport:transport==='ws'?'ws':'http',
    retry_after:Math.ceil(wait/1000),status:429,local:degraded}));
  }
  return wait?{decision:'limit',retry_after:Math.ceil(wait/1000)}:{decision:degraded?'local':'allow'};
 }
 return {check,start:()=>client.connect(),close:()=>{if(client.isOpen)client.destroy()}};
}
