-- Three same-slot keys: stream, batch hash, group member-map hash.
-- Runtime errors do not roll back prior commands. Never XACK before proof.
if #KEYS~=3 or #ARGV~=8 then return redis.error_reply('STREAM_ARGUMENTS') end
local action,token,fence,ttl,group,batch,registration,proof=unpack(ARGV)
local function fail(code) return redis.error_reply(code) end
local function integer(value,low,high)
 if not value or not string.match(value,'^%d+$') then return false end
 local n=tonumber(value)
 return n and n>=low and n<=high and n==math.floor(n)
end
local function hash(value) return type(value)=='string' and #value==64 and not string.find(value,'[^a-f0-9]') end
if not integer(fence,0,9007199254740000) or not integer(ttl,1000,900000)
 or #token~=36 or #batch~=36 or #group<1 or #group>160
 or KEYS[1]~='log:{match}:stream' or KEYS[2]~='log:{match}:batch:'..batch
 or KEYS[3]~='log:{match}:members:'..group
 then return fail('STREAM_ARGUMENTS') end
for index,expected in ipairs({'stream','hash','hash'}) do
 local kind=redis.call('TYPE',KEYS[index]).ok
 if kind~='none' and kind~=expected then return fail('STREAM_KEY_TYPE') end
end
local clock=redis.call('TIME')
local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
local stored=redis.call('HGET',KEYS[2],'registration')
local status=redis.call('HGET',KEYS[2],'status')
if (stored and status~='leased' and status~='acked') or (not stored and redis.call('HLEN',KEYS[2])>0)
 then return fail('STREAM_BATCH_STATE') end
local oldfence=redis.call('HGET',KEYS[2],'fence') or '0'
if not integer(oldfence,0,9007199254740000) then return fail('STREAM_FENCE_STATE') end
local function decode(value)
 local ok,result=pcall(cjson.decode,value)
 if not ok or type(result)~='table' then return nil end
 return result
end
if action=='claim' then
 if #registration>2097152 then return fail('STREAM_PLAN_LIMIT') end
 local descriptor=decode(registration)
 local plan=descriptor and descriptor.plan
 if not plan or type(plan)~='table' or plan.batch_id~=batch or plan.group~=group or plan.stream~=KEYS[1]
  or type(plan.members)~='table' or #plan.members<1 or #plan.members>5000 or plan.row_count~=#plan.members
  or not hash(plan.member_sha256) or not hash(descriptor.file_sha256)
  or type(descriptor.object_key)~='string' or #descriptor.object_key<1 or #descriptor.object_key>1000
  then return fail('STREAM_PLAN') end
 if stored and stored~=registration then return fail('STREAM_BATCH_CONFLICT') end
 if status=='acked' then return {'acked',oldfence,redis.call('HGET',KEYS[2],'ack_count') or '0'} end
 local until_ms=redis.call('HGET',KEYS[2],'lease_until_ms') or '0'
 if not integer(until_ms,0,9007199254740000) then return fail('STREAM_LEASE_STATE') end
 if stored and tonumber(until_ms)>now then return {'busy',oldfence} end
 local seen={}
 local assignments={}
 local bytes=0
 for _,member in ipairs(plan.members) do
  local id,event,digest=member[1],member[2],member[3]
  if type(id)~='string' or #id>41 or not string.match(id,'^%d+%-%d+$')
   or seen[id] or type(event)~='string' or #event~=36 or not hash(digest) then return fail('STREAM_MEMBER') end
  seen[id]=true
  local assigned=redis.call('HGET',KEYS[3],id)
  if assigned and assigned~=batch then return fail('STREAM_MEMBER_ASSIGNED') end
  if not stored then
   local pending=redis.pcall('XPENDING',KEYS[1],group,id,id,1)
   if pending.err or #pending~=1 then return fail('STREAM_SOURCE_NOT_PENDING') end
   local entry=redis.pcall('XRANGE',KEYS[1],id,id,'COUNT',1)
   if entry.err or #entry~=1 then return fail('STREAM_SOURCE_MISSING') end
   local fields={}
   for i=1,#entry[1][2],2 do fields[entry[1][2][i]]=entry[1][2][i+1] end
   if fields.event_id~=event or fields.payload_sha256~=digest or not fields.event_json then return fail('STREAM_SOURCE_CONTENT') end
   bytes=bytes+#fields.event_json+256
   if bytes>67108864 then return fail('STREAM_SOURCE_BYTES') end
  end
  assignments[#assignments+1]=id; assignments[#assignments+1]=batch
 end
 local nextfence=tonumber(oldfence)+1
 if nextfence>9007199254740000 then return fail('STREAM_FENCE_STATE') end
 redis.call('HSET',KEYS[2],'registration',registration,'status','leased','token',token,'fence',string.format('%.0f',nextfence),
  'lease_until_ms',string.format('%.0f',now+tonumber(ttl)),'verified_token','','verified_fence','0')
 -- Chunk to avoid Lua stack/unpack limits. Partial assignment on OOM never ACKs.
 for offset=1,#assignments,400 do
  local chunk={}
  for i=offset,math.min(offset+399,#assignments) do chunk[#chunk+1]=assignments[i] end
  redis.call('HSET',KEYS[3],unpack(chunk))
 end
 return {'leased',string.format('%.0f',nextfence)}
end
if not stored then return fail('STREAM_LEASE_LOST') end
if action=='completion' then
 if status~='acked' or registration~=stored then return fail('STREAM_NOT_COMPLETED') end
 return {'acked',oldfence,redis.call('HGET',KEYS[2],'ack_count') or '0',redis.call('HGET',KEYS[2],'proof'),redis.call('HGET',KEYS[2],'acked_at_ms')}
end
if action=='ack' and status=='acked' and redis.call('HGET',KEYS[2],'token')==token and oldfence==fence
 and redis.call('HGET',KEYS[2],'proof')==proof then
 return {'acked',redis.call('HGET',KEYS[2],'ack_count') or '0'}
end
local until_ms=redis.call('HGET',KEYS[2],'lease_until_ms') or '0'
if not integer(until_ms,0,9007199254740000) or status~='leased' or redis.call('HGET',KEYS[2],'token')~=token
 or oldfence~=fence or tonumber(until_ms)<=now then return fail('STREAM_LEASE_LOST') end
if action=='check' then return {'leased',fence} end
if action=='renew' then
 redis.call('HSET',KEYS[2],'lease_until_ms',string.format('%.0f',now+tonumber(ttl)))
 return {'leased',fence}
end
if action~='verify' and action~='ack' then return fail('STREAM_ACTION') end
local descriptor=decode(stored)
local evidence=decode(proof)
if not descriptor or not evidence or evidence.object_key~=descriptor.object_key or evidence.file_sha256~=descriptor.file_sha256
 or evidence.row_count~=descriptor.plan.row_count or evidence.member_sha256~=descriptor.plan.member_sha256
 or not hash(evidence.manifest_sha256) then return fail('STREAM_PROOF') end
local previous_proof=redis.call('HGET',KEYS[2],'proof')
if previous_proof and previous_proof~=proof then return fail('STREAM_PROOF_CONFLICT') end
if action=='verify' then
 redis.call('HSET',KEYS[2],'proof',proof,'verified_token',token,'verified_fence',fence)
 return {'verified',fence}
end
if redis.call('HGET',KEYS[2],'verified_token')~=token or redis.call('HGET',KEYS[2],'verified_fence')~=fence
 or previous_proof~=proof then return fail('STREAM_NOT_VERIFIED') end
local ids={}
for _,member in ipairs(descriptor.plan.members) do
 if redis.call('HGET',KEYS[3],member[1])~=batch then return fail('STREAM_MEMBER_ASSIGNED') end
 ids[#ids+1]=member[1]
end
-- XACK may succeed before a subsequent metadata failure. Retry is idempotent;
-- verified object identity is already bound before any pending entry is removed.
local count=0
for offset=1,#ids,400 do
 local chunk={}
 for i=offset,math.min(offset+399,#ids) do chunk[#chunk+1]=ids[i] end
 count=count+redis.call('XACK',KEYS[1],group,unpack(chunk))
end
redis.call('HSET',KEYS[2],'status','acked','ack_count',tostring(count),'acked_at_ms',string.format('%.0f',now))
return {'acked',tostring(count)}
