import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {link,open,readFile,unlink} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

function binding(scope,hash){
  if(!/^[0-9a-f]{64}$/.test(hash))throw Error('INVALID_PREPARED_HASH');
  return Buffer.from(JSON.stringify(['prepared-v1',scope,hash]));
}

export async function readPrepared(dir,key,scope,hash){
  const aad=binding(scope,hash);
  const bytes=await readFile(join(dir,hash+'.prepared'));
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(12,28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());
}

async function publish(dir,key,scope,record){
  const hash=record.token_hash;
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(binding(scope,hash));
  const body=Buffer.concat([cipher.update(JSON.stringify(record)),cipher.final()]);
  const temp=join(dir,randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try{
    try{
      await file.writeFile(Buffer.concat([iv,cipher.getAuthTag(),body]));
      await file.sync();
    }finally{await file.close();}
    try{
      await link(temp,join(dir,hash+'.prepared'));
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      const existing=await readPrepared(dir,key,scope,hash);
      if(!isDeepStrictEqual(existing,record))throw Error('PREPARED_CONFLICT');
    }
  }finally{await unlink(temp);}
  const folder=await open(dir,'r');
  try{await folder.sync();}finally{await folder.close();}
  return true;
}

export function preparedStore(env){
  const dir=env.C309_PREPARED_DIR;
  const encoded=env.C309_PREPARED_KEY;
  if(!dir&&!encoded)return undefined;
  const scope=env.APP_ENVIRONMENT;
  const key=Buffer.from(encoded||'','base64');
  if(!dir||!isAbsolute(dir)||!scope||key.length!==32||key.toString('base64')!==encoded||
     key.equals(Buffer.from(env.PURCHASE_RECOVERY_ENCRYPTION_KEY||'','base64')))
    throw Error('INVALID_PREPARED_STORE');
  let pending=0;
  return async record=>{
    if(pending>=5)return false;
    pending++;
    let timer;
    try{
      return await Promise.race([
        publish(dir,key,scope,record).finally(()=>{pending--;}),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(false),2000);})
      ]);
    }finally{clearTimeout(timer);}
  };
}
