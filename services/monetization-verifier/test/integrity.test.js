import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVerifier,orderHash,integrityVerifier,evaluate} from '../src/integrity.js';
const order={account:'user',server:'s001',generation:2,product:'gold',nonce:'a'.repeat(32),token:'fixture'};
const config={packageName:'com.example.fixture',certs:['a'.repeat(43)]};
const env={APP_ENVIRONMENT:'production',C309_INTEGRITY_MODE:'observe',C309_PLAY_CERTIFICATES:config.certs[0],GOOGLE_PLAY_PACKAGE_NAME:config.packageName};
const now=Date.now();
const payload={requestDetails:{requestPackageName:config.packageName,requestHash:orderHash(order),timestampMillis:String(now)},
 appIntegrity:{appRecognitionVerdict:'PLAY_RECOGNIZED',packageName:config.packageName,certificateSha256Digest:config.certs},
 deviceIntegrity:{deviceRecognitionVerdict:['MEETS_DEVICE_INTEGRITY']},accountDetails:{appLicensingVerdict:'LICENSED'}};
test('Android and backend bind the same immutable order tuple',()=>{
 assert.equal(orderHash(order),'426e901c7e0af25e631b1cc3be4cdcbeb3a63ef4288b785698cbbd2991bf7e29');
 assert.equal(evaluate(payload,order,config,now),'pass');
 assert.equal(evaluate(payload,order,{...config,certs:[config.certs[0]+'=']},now),'pass');
 for(const key of ['server','account','generation','nonce','product']){
  assert.equal(evaluate(payload,{...order,[key]:'changed'},config,now),'binding');
 }
});
test('reject stale, future, cleared, wrong package, signer, device or license',()=>{
 for(const delta of [120001,-10001])assert.equal(evaluate(payload,order,config,now+delta),'stale');
 assert.equal(evaluate({},order,config,now),'binding');
 assert.equal(evaluate(payload,order,{...config,packageName:'invalid'},now),'binding');
 assert.equal(evaluate(payload,order,{...config,certs:[]},now),'signer');
 for(const [key,reason] of [['appIntegrity','app'],['deviceIntegrity','device'],['accountDetails','license']]){
  assert.equal(evaluate({...payload,[key]:{}},order,config,now),reason);
 }
});
test('off, misconfiguration, provider error, invalid input and cleared replay',async()=>{
 assert.equal(integrityVerifier({},null),null);
 assert.throws(()=>integrityVerifier({...env,APP_ENVIRONMENT:'develop'},null));
 assert.throws(()=>integrityVerifier({...env,C309_PLAY_CERTIFICATES:''},null));
 const check=integrityVerifier(env,async()=>{throw Error('offline');});
 assert.equal(await check(order),'unavailable');
 assert.equal(await check({...order,token:''}),'invalid');
 let calls=0;
 const simulate=integrityVerifier(env,async()=>calls++?{}:payload);
 assert.equal(await simulate(order),'pass');
 assert.equal(await simulate(order),'binding');
});

test('verified login uses signed versionCode and server challenge only',async()=>{
 const pkg='vn.lkvu92.survivaltd', digest='f'.repeat(64);
 const signed={...payload, requestDetails:{...payload.requestDetails,requestPackageName:pkg,requestHash:digest},
   appIntegrity:{...payload.appIntegrity,packageName:pkg,versionCode:'57'}};
 const verify=buildVerifier({...env,GOOGLE_PLAY_PACKAGE_NAME:pkg},async()=>signed,{'57':'1.0.57'});
 const input={digest,token:'fixture',app_version:'99.99.99'};
 assert.deepEqual(await verify(input),{decision:'pass',version:'1.0.57'});
 assert.equal((await verify({...input,digest:'e'.repeat(64)})).decision,'binding');
 signed.appIntegrity.versionCode='999';
 assert.equal((await verify(input)).decision,'unknown_build');
 signed.appIntegrity.certificateSha256Digest=[];
 assert.equal((await verify(input)).decision,'signer');
});
