-- C277 best-effort enqueue. Isolation is not rollback on unexpected OOM/errors.
if (#KEYS~=3 and #KEYS~=4) or #ARGV~=6 then return redis.error_reply('LOG_ARGUMENTS') end
local body,digest,maxlen,dedup_ttl,metrics_ttl,event_id=unpack(ARGV)
local function integer(value,low,high)
 if not value or not string.match(value,'^%d+$') then return false end
 local number=tonumber(value)
 return number and number>=low and number<=high and number==math.floor(number)
end
if #body>65536 or #body<2 or #digest~=64 or string.find(digest,'[^a-f0-9]')
 or not integer(maxlen,1,10000000) or not integer(dedup_ttl,1,604800)
 or not integer(metrics_ttl,60,31536000) or #event_id~=36
 then return redis.error_reply('LOG_ARGUMENTS') end
if KEYS[1]~='log:{match}:stream' or KEYS[2]~='log:{match}:event:'..event_id
 or not string.match(KEYS[3],'^log:{match}:metrics:%d%d%d%d%d%d%d%d$')
 then return redis.error_reply('LOG_KEYS') end
for index,expected in ipairs({'stream','string','hash'}) do
 local kind=redis.call('TYPE',KEYS[index]).ok
 if kind~='none' and kind~=expected then return redis.error_reply('LOG_KEY_TYPE') end
end
local recent=nil
if KEYS[4] then
 local ok,event=pcall(cjson.decode,body)
 if not ok or type(event)~='table' or event.event_id~=event_id
  or type(event.user_id)~='string' or not string.match(event.user_id,'^[a-f0-9%-]+$') or #event.user_id~=36
  or KEYS[4]~='log:{match}:recent-v2:'..event.user_id or type(event.ts)~='number'
  or event.ts<0 or event.ts~=math.floor(event.ts) or event.type~='match'
  or type(event.payload)~='table'
  or (event.payload.result~='victory' and event.payload.result~='defeat')
 then return redis.error_reply('LOG_RECENT_ARGUMENTS') end
 local kind=redis.call('TYPE',KEYS[4]).ok
 if kind~='none' and kind~='string' then return redis.error_reply('LOG_KEY_TYPE') end
 local rows={{event_id=event_id,ts=event.ts,type='match',result=event.payload.result}}
 local prior=redis.call('GET',KEYS[4])
 if prior then
  if #prior>8192 then return redis.error_reply('LOG_RECENT_STATE') end
  local parsed,items=pcall(cjson.decode,prior)
  if not parsed or type(items)~='table' or #items>30 then return redis.error_reply('LOG_RECENT_STATE') end
  for i=1,math.min(#items,29) do
   if type(items[i])~='table' then return redis.error_reply('LOG_RECENT_STATE') end
   rows[#rows+1]=items[i]
  end
 end
 recent=cjson.encode(rows)
end
for _,field in ipairs({'attempted','enqueued','duplicate','conflict'}) do
 local value=redis.call('HGET',KEYS[3],field)
 if value and not integer(value,0,9007199254740000) then return redis.error_reply('LOG_COUNTER') end
end
local previous=redis.call('GET',KEYS[2])
if previous and not string.match(previous,'^[a-f0-9]+:%d+%-%d+$') then return redis.error_reply('LOG_DEDUP_STATE') end
if previous then
 local field=string.sub(previous,1,64)==digest and 'duplicate' or 'conflict'
 if not redis.acl_check_cmd('HINCRBY',KEYS[3],'attempted','1')
  or not redis.acl_check_cmd('HINCRBY',KEYS[3],field,'1')
  or not redis.acl_check_cmd('EXPIRE',KEYS[3],metrics_ttl)
 then return redis.error_reply('LOG_METRIC_ACL') end
 redis.call('HINCRBY',KEYS[3],'attempted',1)
 redis.call('EXPIRE',KEYS[3],metrics_ttl)
 if string.sub(previous,1,64)~=digest then
  redis.call('HINCRBY',KEYS[3],'conflict',1)
  return {'conflict',''}
 end
 redis.call('HINCRBY',KEYS[3],'duplicate',1)
 return {'duplicate',string.sub(previous,66)}
end
if not redis.acl_check_cmd('XADD',KEYS[1],'MAXLEN','~',maxlen,'*','event_id',event_id,'payload_sha256',digest,'event_json',body)
 or not redis.acl_check_cmd('SET',KEYS[2],digest,'EX',dedup_ttl)
 or not redis.acl_check_cmd('HINCRBY',KEYS[3],'attempted','1')
 or not redis.acl_check_cmd('HINCRBY',KEYS[3],'enqueued','1')
 or not redis.acl_check_cmd('EXPIRE',KEYS[3],metrics_ttl)
 then return redis.error_reply('LOG_APPEND_ACL') end
if recent and not redis.acl_check_cmd('SET',KEYS[4],recent,'EX','2592000')
 then return redis.error_reply('LOG_RECENT_ACL') end
-- Append first: a later failure may duplicate on retry, never falsely suppress
-- an event whose append failed. Consumers must deduplicate stable event IDs.
local id=redis.call('XADD',KEYS[1],'MAXLEN','~',maxlen,'*','event_id',event_id,'payload_sha256',digest,'event_json',body)
redis.call('SET',KEYS[2],digest..':'..id,'EX',dedup_ttl)
redis.call('HINCRBY',KEYS[3],'attempted',1)
redis.call('HINCRBY',KEYS[3],'enqueued',1)
redis.call('EXPIRE',KEYS[3],metrics_ttl)
if recent then
 redis.call('SET',KEYS[4],recent,'EX',2592000)
end
return {'enqueued',id}
