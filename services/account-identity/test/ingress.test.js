import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {identityIngress,observeIngress} from '../src/ingress.js';

const gateway='192.0.2.10';
const request=(peer,ip)=>({socket:{remoteAddress:peer},headers:{'x-real-ip':ip,'x-forwarded-for':'198.51.100.100'}});
const policy=mode=>identityIngress({IDENTITY_IP_MODE:mode,IDENTITY_PROXY_PEERS:gateway+',2001:db8::1'});
test('default and observe preserve exact peer buckets',()=>{
 const req=request('::ffff:'+gateway,'203.0.113.1');
 assert.deepEqual(identityIngress({})(req),{ip:req.socket.remoteAddress,source:'peer'});
 assert.deepEqual(policy('observe')(req),{ip:req.socket.remoteAddress,source:'distinct'});
});
test('trusted hop separates networks, normalizes NAT and IPv6',()=>{
 const choose=policy('trusted');
 assert.equal(choose(request(gateway,'203.0.113.1')).ip,'203.0.113.1');
 assert.equal(choose(request(gateway,'::ffff:cb00:7101')).ip,'203.0.113.1');
 assert.equal(choose(request('::ffff:'+gateway,'203.0.113.2')).ip,'203.0.113.2');
 assert.equal(choose(request('2001:db8::1','2001:0db8::2')).ip,'2001:db8::2');
 assert.equal(choose(request('203.0.113.3','203.0.113.1')).ip,'203.0.113.3');
});
test('ambiguous or missing addresses share the peer budget',()=>{
 const choose=policy('trusted');
 for (const ip of [undefined,'bad','fe80::1%eth0','203.0.113.1,203.0.113.2']) {
   assert.deepEqual(choose(request(gateway,ip)),{ip:gateway,source:'fallback'});
 }
 const req=request(gateway,'203.0.113.1');
 req.headersDistinct={'x-real-ip':['203.0.113.1','203.0.113.2']};
 assert.equal(choose(req).source,'fallback');
 for(const peer of ['','*','192.0.2.0/24'])assert.throws(()=>identityIngress({IDENTITY_IP_MODE:'trusted',IDENTITY_PROXY_PEERS:peer}));
});
test('telemetry emits one event without raw request data',()=>{
 const res=Object.assign(new EventEmitter(),{setHeader(){},writableFinished:true,statusCode:429});
 const lines=[];
 observeIngress(request(gateway,'203.0.113.1'),res,'/account/reset/private','peer',l=>lines.push(l));
 res.emit('close');res.emit('close');
 assert.equal(lines.length,1);
 assert.doesNotMatch(lines[0],/private|192\.0|203\.0/);
 const event=JSON.parse(lines[0]);
 assert.equal(event.status,429);assert.equal(event.route,'account');
});
