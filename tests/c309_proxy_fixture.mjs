// Runs in a disposable loopback-only network namespace.
import http from 'node:http';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {identityIngress} from './ingress.mjs';

const select=mode=>identityIngress({IDENTITY_IP_MODE:mode,IDENTITY_PROXY_PEERS:'127.0.0.1'});
const trusted=select('trusted'),observe=select('observe');
const server=http.createServer((req,res)=>{
  const get=name=>req.headers[name]??null;
  res.end(JSON.stringify({selected:trusted(req),observe:observe(req).source,
    xff:get('x-forwarded-for'),real:get('x-real-ip'),
    removed:['forwarded','cf-connecting-ip','true-client-ip'].every(k=>get(k)===null)}));
});
server.listen(18081,'127.0.0.1');
await once(server,'listening');
async function sample(path,address){
  const headers={'X-Real-IP':'192.0.2.7','X-Forwarded-For':'192.0.2.8, 192.0.2.9',
    Forwarded:'for=192.0.2.10','True-Client-IP':'192.0.2.11'};
  if(address!==null) headers['CF-Connecting-IP']=address;
  const req=http.get({host:'127.0.0.1',port:18080,path,headers,agent:false,
    signal:AbortSignal.timeout(3000)});
  const [response]=await once(req,'response');
  const chunks=[];
  for await(const part of response)chunks.push(part);
  assert.equal(response.statusCode,200);
  const info=JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(info.removed,true);
  return info;
}
try{
  const buckets=new Map();
  for(const [input,expected] of [
    ['203.0.113.2','203.0.113.2'],['203.0.113.2','203.0.113.2'],
    ['198.51.100.3','198.51.100.3'],['2001:0db8:0::1','2001:db8::1'],
    ['2001:db8::1','2001:db8::1'],['::ffff:203.0.113.2','203.0.113.2']
  ]){
    const info=await sample('/account/recent-matches',input);
    assert.deepEqual(info.selected,{ip:expected,source:'trusted'});
    assert.equal(info.observe,'distinct');
    assert.equal(info.xff,null);
    buckets.set(info.selected.ip,(buckets.get(info.selected.ip)||0)+1);
  }
  assert.deepEqual([...buckets.values()],[3,1,2]);
  for(const input of [null,'bad','203.0.113.1, 203.0.113.2',['203.0.113.1','203.0.113.2'],'203.0.113.1:5000']){
    const info=await sample('/account/recent-matches',input);
    assert.equal(info.real,null);
    assert.equal(info.xff,null);
    assert.equal(info.selected.source,'fallback');
  }
  for(const path of ['/v2/account/authenticate/device','/v2/rpc/example','/ws','/v2/rpc/get_player_avatars']){
    const info=await sample(path,'203.0.113.8');
    assert.equal(info.xff,'203.0.113.8');
    assert.equal(info.real,info.xff);
  }
  for(const path of ['/admob/ssv','/google-play/rtdn']){
    const info=await sample(path,'203.0.113.8');
    assert.equal(info.real,null);
    assert.equal(info.xff,null);
  }
  console.log('PASS loopback forwarding, IPv4, IPv6, NAT, fallback, game and callback');
}finally{
  server.close();
}
