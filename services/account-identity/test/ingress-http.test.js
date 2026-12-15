import test from 'node:test';
import assert from 'node:assert/strict';
import {createService} from '../src/server.js';

test('HTTP ingress separates clients only for trusted proxy and preserves rate response',async t=>{
 const counts=new Map();
 const db={
   async query(sql,values){
     if(sql.includes('SELECT state FROM account_archive_restore_gate'))return {rows:[{state:'ready'}]};
     if(sql.includes('RETURNING count')){
       const key=values[0];
       const count=(counts.get(key)??119)+1;
       counts.set(key,count);
       return {rows:[{count}]};
     }
     return {rows:[]};
   },release(){}
 };
 const pool={...db,waitingCount:0,async connect(){return db;},async end(){}};
 const app=await createService({
   ACCOUNT_IDENTITY_SECRET:'a'.repeat(64),ACCOUNT_IDENTITY_OUTBOX_KEY:'b'.repeat(64),
   PGHOST:'unused',PGDATABASE:'unused',PGUSER:'unused',PGPASSWORD:'unused',
   NAKAMA_HTTP_KEY:'test',SMTP_USER:'test@example.com',SMTP_PASSWORD:'test',SMTP_FROM:'test@example.com',
   ACCOUNT_IDENTITY_PUBLIC_URL:'https://identity.example',PORT:'0',
   IDENTITY_IP_MODE:'trusted',IDENTITY_PROXY_PEERS:'127.0.0.1',IDENTITY_MAX_WAITING:'3'
 },{pool,transport:{}});
 await app.start();
 t.after(()=>app.close());
 const post=ip=>fetch('http://127.0.0.1:'+app.server.address().port+'/account/recent-matches',{
   method:'POST',headers:{'Content-Type':'application/json','X-Real-IP':ip},body:'{}'
 });
 for(const ip of ['192.0.2.2','192.0.2.3']) assert.equal((await post(ip)).status,401);
 const rejected=await post('192.0.2.2');
 assert.equal(rejected.status,429);
 assert.equal(rejected.headers.get('Retry-After'),'60');
 assert.equal((await rejected.json()).code,'RATE_LIMIT');
 assert.equal(counts.size,2);
 pool.waitingCount=3;
 const busy=await post('192.0.2.4');
 assert.equal(busy.status,503);
 assert.equal(busy.headers.get('Retry-After'),'5');
 assert.equal((await busy.json()).code,'OVERLOADED');
 assert.equal(counts.size,2);
 pool.waitingCount=0;
 assert.equal((await post('192.0.2.4')).status,401);
});
