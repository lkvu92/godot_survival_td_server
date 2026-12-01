-- Invalid messages only. All known failures are checked before append/ACK.
if #KEYS~=4 or #ARGV~=7 then return redis.error_reply('DLQ_ARGUMENTS') end
local id,group,consumer,fingerprint,summary,maxlen,ttl=unpack(ARGV)
local function fail(code) return redis.error_reply(code) end
local function integer(value,low,high)
 if not value or not string.match(value,'^%d+$') then return false end
 local n=tonumber(value); return n and n>=low and n<=high and n==math.floor(n)
end
if #id>41 or not string.match(id,'^%d+%-%d+$') or #group<1 or #group>160 or #consumer<1 or #consumer>160
 or #fingerprint~=40 or string.find(fingerprint,'[^a-f0-9]') or #summary>4096
 or not integer(maxlen,1,1000000) or not integer(ttl,1,604800)
 or KEYS[1]~='log:{match}:stream' or KEYS[2]~='log:{match}:dead-letter'
 or KEYS[3]~='log:{match}:dead-letter-event:'..group..':'..id or KEYS[4]~='log:{match}:members:'..group
 then return fail('DLQ_ARGUMENTS') end
for index,expected in ipairs({'stream','stream','string','hash'}) do
 local kind=redis.call('TYPE',KEYS[index]).ok
 if kind~='none' and kind~=expected then return fail('DLQ_KEY_TYPE') end
end
local ok,value=pcall(cjson.decode,summary)
if not ok or type(value)~='table' or value.version~=1 or value.source_id~=id or value.source_group~=group
 or type(value.event_id)~='string' or not ({INVALID_SCHEMA=true,CONTENT_MISMATCH=true,OVERSIZE=true,INVALID_ENCODING=true})[value.error_code]
 or type(value.source_sha256)~='string' or #value.source_sha256~=64 or string.find(value.source_sha256,'[^a-f0-9]')
 then return fail('DLQ_SUMMARY') end
local allowed={version=true,source_id=true,source_group=true,event_id=true,error_code=true,source_sha256=true}
local count_fields=0
for key,_ in pairs(value) do if not allowed[key] then return fail('DLQ_SUMMARY') end; count_fields=count_fields+1 end
if count_fields~=6 or (value.event_id~='unknown' and (#value.event_id~=36 or string.find(value.event_id,'[^a-f0-9%-]')))
 then return fail('DLQ_SUMMARY') end
if redis.call('HGET',KEYS[4],id) then return fail('DLQ_ASSIGNED_BATCH') end
local previous=redis.call('GET',KEYS[3])
local summary_hash=redis.sha1hex(summary)
local previous_id=nil
if previous then
 local original,record_hash,record_id=string.match(previous,'^([a-f0-9]+):([a-f0-9]+):(%d+%-%d+)$')
 if not original or #original~=40 or #record_hash~=40 then return fail('DLQ_DEDUP_STATE') end
 if original~=fingerprint or record_hash~=summary_hash then return fail('DLQ_CONTENT_CONFLICT') end
 previous_id=record_id
end
local pending=redis.pcall('XPENDING',KEYS[1],group,id,id,1)
if pending.err then return fail('DLQ_GROUP') end
if #pending>0 and pending[1][2]~=consumer then return fail('DLQ_CONSUMER_CHANGED') end
if #pending==0 and not previous then return fail('DLQ_SOURCE_NOT_PENDING') end
if #pending>0 then
 local source=redis.pcall('XRANGE',KEYS[1],id,id,'COUNT',1)
 if source.err then return fail('DLQ_SOURCE') end
 if #source==0 and not previous then return fail('DLQ_SOURCE_MISSING') end
 if #source>0 then
  if #source[1][2]>64 then return fail('DLQ_SOURCE_LIMIT') end
  local pairs={}; local length=0
  for i=1,#source[1][2],2 do
   local key,data=source[1][2][i],source[1][2][i+1]
   length=length+#key+#data+32
   if length>1048576 then return fail('DLQ_SOURCE_LIMIT') end
   pairs[#pairs+1]={key,data}
  end
  table.sort(pairs,function(a,b) return a[1]<b[1] end)
  local parts={}
  for _,pair in ipairs(pairs) do parts[#parts+1]=#pair[1]..':'..pair[1]..#pair[2]..':'..pair[2] end
  if redis.sha1hex(table.concat(parts))~=fingerprint then return fail('DLQ_SOURCE_CHANGED') end
 end
end
local stored=false
if previous_id then
 local record=redis.call('XRANGE',KEYS[2],previous_id,previous_id,'COUNT',1)
 if #record>0 then
  local fields={}; for i=1,#record[1][2],2 do fields[record[1][2][i]]=record[1][2][i+1] end
  if fields.summary~=summary or fields.snapshot_sha1~=fingerprint then return fail('DLQ_RECORD_CONFLICT') end
  stored=true
 end
end
local result_id=previous_id
if not stored then
 local clock=redis.call('TIME')
 local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
 result_id=redis.call('XADD',KEYS[2],'MAXLEN','~',maxlen,'*','summary',summary,'snapshot_sha1',fingerprint,
                      'recorded_at_ms',string.format('%.0f',now))
 -- Append first; metadata/OOM failure may duplicate on retry, never ACK absent DLQ.
 redis.call('SET',KEYS[3],fingerprint..':'..summary_hash..':'..result_id,'EX',ttl)
end
local count=0
if #pending>0 then count=redis.call('XACK',KEYS[1],group,id) end
return {stored and 'duplicate' or (previous and 'restored' or 'dead_lettered'),result_id,tostring(count)}
