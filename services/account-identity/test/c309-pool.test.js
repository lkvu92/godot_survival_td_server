import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import pg from 'pg';
import {createService} from '../src/server.js';

const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:60000,stdio:'pipe'}).trim();

test('Identity rejects invalid public statement deadlines',async()=>{
 for(const value of ['49','5001','-1','1.5','bad']){
   await assert.rejects(createService({IDENTITY_PREFLIGHT_MS:value}),/Invalid IDENTITY_PREFLIGHT_MS/);
 }
});

test('Identity handles pool saturation, lock timeout and recovery on isolated Postgres',{
 skip:process.env.C309_ISOLATED_POSTGRES!=='true',timeout:90000
},async()=>{
 const password=randomBytes(24).toString('hex');
 const cid=docker('run','-d','--tmpfs','/var/lib/postgresql/data','-p','127.0.0.1::5432',
   '-e','POSTGRES_PASSWORD='+password,'postgres:16-alpine');
 let app,held,queued;
 try{
   const port=Number(docker('port',cid,'5432/tcp').split(':').at(-1));
   const options={host:'127.0.0.1',port,user:'postgres',database:'postgres',password,connectionTimeoutMillis:1000};
   const control=new pg.Client(options);
   for(let i=0;i<40;i++){
     try{docker('exec',cid,'pg_isready','-h','127.0.0.1','-U','postgres');break;}catch{await wait(250);}
   }
   await control.connect();
   try{
     await control.query(`
       CREATE TABLE account_link_state(id int);
       CREATE TABLE account_retention_archives(id int);
       CREATE TABLE account_archive_restore_gate(singleton boolean,state text);
       INSERT INTO account_archive_restore_gate VALUES(true,'ready');
       CREATE TABLE account_identity_rates(bucket text primary key,count int,expires_at timestamptz);`);
     app=await createService({
       ACCOUNT_IDENTITY_SECRET:'a'.repeat(64),ACCOUNT_IDENTITY_OUTBOX_KEY:'b'.repeat(64),
       PGHOST:options.host,PGDATABASE:options.database,PGUSER:options.user,PGPASSWORD:password,PGPORT:String(port),
       NAKAMA_HTTP_KEY:'fixture',SMTP_USER:'test@example.com',SMTP_PASSWORD:'fixture',SMTP_FROM:'test@example.com',
       ACCOUNT_IDENTITY_PUBLIC_URL:'https://identity.example',DB_SCHEMA_BOOTSTRAP_ENABLED:'false',
       ACCOUNT_IDENTITY_PGPOOL_MAX:'1',IDENTITY_MAX_WAITING:'1',IDENTITY_PREFLIGHT_MS:'150'
     },{transport:{}});
     await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
     const post=(timeout=2500)=>fetch('http://127.0.0.1:'+app.server.address().port+'/account/recent-matches',{
       method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(timeout)});
     async function busy(timeout){
       const r=await post(timeout);
       assert.equal(r.status,503);
       assert.equal(r.headers.get('retry-after'),'5');
       assert.equal((await r.json()).code,'OVERLOADED');
     }
     assert.equal((await post()).status,401);
     held=await app.pool.connect();
     queued=post().then(r=>r.status,()=>0);
     for(let i=0;i<50&&!app.pool.waitingCount;i++)await wait(10);
     assert.equal(app.pool.waitingCount,1);
     await busy();
     assert.equal(app.pool.waitingCount,1);
     held.release();held=null;
     assert.equal(await queued,401);
     held=await app.pool.connect();
     await busy(7500);
     assert.equal(app.pool.waitingCount,0);
     held.release();held=null;
     for(const table of ['account_archive_restore_gate','account_identity_rates']){
       await control.query('BEGIN');
       await control.query('LOCK TABLE '+table+' IN ACCESS EXCLUSIVE MODE');
       await busy();
       await control.query('ROLLBACK');
       assert.equal((await app.pool.query('SHOW statement_timeout')).rows[0].statement_timeout,'30s');
       assert.equal((await post()).status,401);
     }
     assert.equal((await control.query('SELECT count FROM account_identity_rates')).rows[0].count,4);
     await control.query("UPDATE account_archive_restore_gate SET state='blocked'");
     const blocked=await post();
     assert.equal(blocked.status,503);
     assert.equal((await blocked.json()).code,'ARCHIVE_RESTORE_BLOCKED');
   }finally{await control.end();}
 }finally{
   held?.release();
   try{await app?.close();}finally{docker('rm','-f',cid);}
 }
});
