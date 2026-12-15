const {randomBytes,randomUUID}=require('node:crypto');
const path=require('node:path');
module.exports=function evidenceVolume(docker){
  const volume='c309-order-'+randomUUID();
  const key=randomBytes(32).toString('base64');
  const src=path.resolve(__dirname,'../services/monetization-verifier/src');
  function run(data,read=false){
    return JSON.parse(docker(['run','--rm','-i','--network','none','--user','node','--read-only',
      '--mount','type=bind,src='+src+',dst=/src,readonly','-v',volume+':/evidence'+(read?':ro':''),
      '-e','C309_PREPARED_KEY','-e','APP_ENVIRONMENT=test','-e','C309_PREPARED_DIR=/evidence',
      'node:22-alpine','node','--input-type=module','-e',`
        import {readFileSync} from 'node:fs';
        import {readPrepared,preparedStore} from '/src/prepared_store.js';
        const input=JSON.parse(readFileSync(0,'utf8'));
        const result=typeof input==='string'
          ?await readPrepared('/evidence',Buffer.from(process.env.C309_PREPARED_KEY,'base64'),'test',input)
          :await preparedStore(process.env)(input);
        console.log(JSON.stringify(result));
      `],{input:JSON.stringify(data),timeout:20000,env:{...process.env,C309_PREPARED_KEY:key}}));
  }
  docker(['volume','create',volume]);
  return {
    init(){docker(['run','--rm','--network','none','-v',volume+':/evidence','node:22-alpine','chown','node:node','/evidence']);},
    write:record=>run(record),
    read:hash=>run(hash,true),
    close(){docker(['volume','rm',volume]);}
  };
};
