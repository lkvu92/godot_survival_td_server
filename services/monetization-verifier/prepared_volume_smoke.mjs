import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const src=fileURLToPath(new URL('./src',import.meta.url));
const volume='c309-evidence-'+randomUUID();
const key=randomBytes(32).toString('base64');
const docker=(...args)=>execFileSync('docker',args,{timeout:20000,encoding:'utf8',
  env:{...process.env,C309_PREPARED_KEY:key}}).trim();
docker('volume','create',volume);
try{
  docker('run','--rm','--network','none','-v',volume+':/records','node:22-alpine','chown','node:node','/records');
  for(const mode of ['write','restart','readonly']){
    const result=docker('run','--rm','--network','none','--user','node','--read-only',
      '--mount','type=bind,src='+src+',dst=/src,readonly','-v',volume+':/records'+(mode==='readonly'?':ro':''),
      '-e','C309_PREPARED_KEY','-e','C309_PREPARED_DIR=/records','-e','APP_ENVIRONMENT=test',
      '-e','MODE='+mode,'node:22-alpine','node','--input-type=module','-e',`
        import {preparedStore,readPrepared} from '/src/prepared_store.js';
        import assert from 'node:assert/strict';
        const store=preparedStore(process.env);
        const record={token_hash:'b'.repeat(64),verified:{order_id:'fixture'}};
        if(process.env.MODE!=='write'){
          assert.deepEqual(await readPrepared('/records',Buffer.from(process.env.C309_PREPARED_KEY,'base64'),'test',record.token_hash),record);
        }
        if(process.env.MODE==='readonly'){
          await assert.rejects(store({...record,token_hash:'c'.repeat(64)}),{code:'EROFS'});
        }else assert.equal(await store(record),true);
        console.log('ok');
      `);
    assert.equal(result,'ok');
    console.log('PASS',mode);
  }
}finally{docker('volume','rm',volume);}

