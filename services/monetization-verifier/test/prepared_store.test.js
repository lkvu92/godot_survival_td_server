import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {preparedStore,readPrepared} from '../src/prepared_store.js';

const key=randomBytes(32);
const config={C309_PREPARED_KEY:key.toString('base64'),APP_ENVIRONMENT:'test'};
const record={token_hash:'a'.repeat(64),verified:{order_id:'private-order',user_id:'fixture-buyer'}};

test('optional store rejects partial configuration and reused recovery key',()=>{
  assert.equal(preparedStore({}),undefined);
  assert.throws(()=>preparedStore(config));
  assert.throws(()=>preparedStore({...config,C309_PREPARED_DIR:tmpdir(),PURCHASE_RECOVERY_ENCRYPTION_KEY:config.C309_PREPARED_KEY}));
});

test('atomic retries survive restart, conflicting or damaged evidence fails closed',
  {skip:process.platform!=='linux'},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'prepared-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const env={...config,C309_PREPARED_DIR:dir};
    const store=preparedStore(env);
    assert.deepEqual(await Promise.all([store(record),store(record)]),[true,true]);
    assert.deepEqual(await readdir(dir),[record.token_hash+'.prepared']);
    const path=join(dir,record.token_hash+'.prepared');
    const original=await readFile(path);
    assert(!original.includes('private-order'));
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {preparedStore} from './src/prepared_store.js'; if(!await preparedStore(process.env)("+JSON.stringify(record)+")) process.exit(1)"],
      {env,timeout:5000});
    assert.equal(child.status,0);
    await assert.rejects(store({...record,verified:{order_id:'other'}}),/PREPARED_CONFLICT/);
    assert.deepEqual(await readFile(path),original);
    await assert.rejects(readPrepared(dir,key,'other',record.token_hash));
    original[30]^=1;
    await writeFile(path,original);
    await assert.rejects(store(record));
  });
