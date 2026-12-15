import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadBudget} from '../src/read-budget.js';
import {createClient} from '@redis/client';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const env={C309_READ_MODE:'observe',C309_READ_PER_10S:'2',C309_READ_SCOPE:'test',
    C309_READ_MAX_USERS:'2',ACCOUNT_IDENTITY_SECRET:'test'.repeat(16),APP_ENVIRONMENT:'develop'};

test('no default dependency and no invalid scope',()=>{
  assert.equal(createReadBudget({}),null);
  assert.throws(()=>createReadBudget({...env,APP_ENVIRONMENT:'production'}),/Invalid read budget/);
  assert.throws(()=>createReadBudget({...env,C309_READ_SCOPE:'production'}),/Invalid read budget/);
  assert.throws(()=>createReadBudget({...env,C309_READ_PER_10S:'0'}),/Invalid read budget/);
});

test('two replicas share atomic reservations, cap users and expire independently of clients',
  {skip:process.env.C309_ISOLATED_REDIS!=='true',timeout:30000},async t=>{
    const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:10000}).trim();
    const id=docker('run','-d','--rm','-p','127.0.0.1::6379','redis:7-alpine');
    t.after(()=>docker('stop',id));
    const url='redis://'+docker('port',id,'6379/tcp');
    const a=createReadBudget({...env,C309_READ_REDIS_URL:url});
    const b=createReadBudget({...env,C309_READ_REDIS_URL:url});
    const degraded=createReadBudget({...env,C309_READ_REDIS_URL:url,C309_READ_LOCAL_PER_10S:'1'});
    const inspect=createClient({url});
    inspect.on('error',()=>{});
    t.after(()=>{a.close();b.close();if(inspect.isOpen)inspect.destroy();});
    const actor=randomUUID();
    assert.equal(await degraded.check(actor),'unavailable');
    assert.equal(await degraded.check(actor),'unavailable');
    assert.equal(await a.check(actor),'unavailable');
    await Promise.all([a.start(),b.start(),inspect.connect()]);
    const replies=await Promise.all([a.check(actor),b.check(actor),a.check(actor)]);
    assert.deepEqual(replies.sort(),['allow','allow','limit']);
    assert.equal(await b.check(randomUUID()),'allow');
    assert.equal(await b.check(randomUUID()),'unavailable');
    const key='c309:test:public-reads:10s';
    assert.equal(await inspect.hLen(key),2);
    assert.ok((await inspect.hKeys(key)).every(k=>/^[a-f0-9]{64}$/.test(k)));
    const ttl=await inspect.pTTL(key);
    assert.ok(ttl>0&&ttl<=10000);
    await new Promise(resolve=>setTimeout(resolve,ttl+100));
    assert.equal(await b.check(actor),'allow');
    await degraded.start();
    try{
      const slowActor=randomUUID();
      assert.equal(await degraded.check(slowActor),'allow');
      assert.equal(await a.check(slowActor),'limit');
      docker('pause',id);
      try{
        assert.equal(await degraded.check(slowActor),'local');
        assert.equal(await degraded.check(slowActor),'unavailable');
        assert.equal(await degraded.check(randomUUID()),'unavailable');
      }finally{docker('unpause',id);}
      // Wait for both reservations on the same Redis connection before asserting recovery.
      assert.equal(await degraded.check(slowActor),'limit');
      assert.equal(await degraded.check(randomUUID()),'unavailable');
    }finally{degraded.close();}
    a.close();
    assert.equal(await a.check(actor),'unavailable');
});
