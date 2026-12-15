import {createHmac} from 'node:crypto';
import {createClient} from '@redis/client';

// A single TTL hash per environment limits both memory and the number of keys.
// Redis serializes this entire decision across Identity replicas.
const reserve = `
local used = redis.call('HGET', KEYS[1], ARGV[1])
if not used and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return -1 end
if used and tonumber(used) >= tonumber(ARGV[2]) then return 0 end
local extra = not used and tonumber(ARGV[4]) or 0
redis.call('HINCRBY', KEYS[1], ARGV[1], 1 + extra)
if redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], 10000) end
if extra > 0 then return {extra,redis.call('PTTL',KEYS[1])} end
return 1`;

export function createReadBudget(env) {
  const mode = env.C309_READ_MODE || 'off';
  if (mode === 'off') return null;
  const limit = Number(env.C309_READ_PER_10S);
  const capacity = Number(env.C309_READ_MAX_USERS);
  const scope = env.C309_READ_SCOPE;
  const secret = env.ACCOUNT_IDENTITY_SECRET;
  if (!['observe','enforce'].includes(mode) || !Number.isSafeInteger(limit) || limit<1 || limit>100000 ||
      !Number.isSafeInteger(capacity) || capacity<1 || capacity>1000000 ||
      !['sandbox','test','develop','production'].includes(scope) || !secret || secret.length<32 ||
      (env.APP_ENVIRONMENT==='production') !== (scope==='production')) throw Error('Invalid read budget');
  let url;
  try { url = new URL(env.C309_READ_REDIS_URL); } catch { throw Error('Missing read budget Redis'); }
  if (!['redis:','rediss:'].includes(url.protocol) || !url.hostname || url.search || url.hash ||
      (scope==='production' && (!url.password || !url.username || url.username==='default')))
    throw Error('Invalid read budget Redis');
  const client = createClient({url:url.href,disableOfflineQueue:true,commandsQueueMaxLength:64,
    socket:{connectTimeout:500,reconnectStrategy:retries=>Math.min(5000,200*(retries+1))}});
  client.on('error',()=>{}); // Do not log the connection string.
  const key = 'c309:'+scope+':public-reads:10s';
  // Entries represent credits already charged by Redis. Never mint credits on timeout.
  const local = new Map();
  const fallbackLimit = Number(env.C309_READ_LOCAL_PER_10S || 0);
  if (!Number.isSafeInteger(fallbackLimit) || fallbackLimit<0 || fallbackLimit>=limit)
    throw Error('Invalid local read budget');
  let generation=0;
  let pending=0;
  return {
    async start(){await client.connect();},
    close(){generation++;local.clear();if(client.isOpen)client.destroy();},
    async check(user) {
      if(typeof user!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(user))
        throw Error('Invalid account');
      const field=createHmac('sha256',secret).update(key+':'+user.toLowerCase()).digest('hex');
      const now=performance.now(),epoch=generation;
      const credit=local.get(field);
      if(credit){
        if(now<credit.until){
          if(--credit.left===0)local.delete(field);
          return 'local';
        }
        local.delete(field);
      }
      if(!client.isReady||pending>=64)return 'unavailable';
      let timer;
      pending++;
      try {
        const command=Promise.resolve().then(()=>client.eval(reserve,{keys:[key],arguments:[field,String(limit),String(capacity),String(fallbackLimit)]}))
          .finally(()=>{pending--;});
        // Keep Lua's -1 (capacity reached) distinct from a transport deadline.
        const result=await Promise.race([command,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),50);})]);
        if(epoch!==generation)return 'unavailable';
        if(Array.isArray(result) && result[0]===fallbackLimit && fallbackLimit>0){
          const until=now+result[1]-1;
          if(until>performance.now()){
            // Bound storage even across successive windows with disjoint users.
            if(local.size>=capacity)local.delete(local.keys().next().value);
            local.set(field,{left:fallbackLimit,until});
          }
          return 'allow';
        }
        if(result===1)return 'allow';
        if(result===0)return 'limit';
        return 'unavailable';
      } catch {return 'unavailable';}
      finally {clearTimeout(timer);}
    }
  };
}
