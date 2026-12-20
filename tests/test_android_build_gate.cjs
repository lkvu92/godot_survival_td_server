const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const runtime = fs.readFileSync(__dirname+'/../nakama/data/build/index.js','utf8');
const api = vm.runInNewContext(runtime+'\n;({sessionStatus,requireCurrentLogin,requireCurrentAppVersion,guardNativeStorageMutation})');
const ctx={userId:'u',vars:{login_generation:'login'},env:{APP_ENVIRONMENT:'production',MONETIZATION_VERIFIER_SECRET:'test'}};
let row={generation:'login',minimum:'1.0.57'}, pending=null, decodes=0;
const nk={uuidv4:()=> 'a'.repeat(32),
 sqlQuery(sql,args){
  if(sql.includes('SELECT generation,verified_build'))return [row];
  if(sql.includes('SET build_challenge=$3')){pending=args[2];return [row];}
  if(sql.includes('SELECT build_challenge'))return pending?[{build_challenge:pending}]:[];
  if(sql.includes('SET build_challenge=NULL')){assert.equal(args[2],pending);pending=null;return [row];}
  if(sql.includes('SET verified_build')){row.verified_build=args[2];row.fresh=true;return [row];}
  throw Error(sql);
 },
 httpRequest(url,method,headers,body){
  assert.equal(JSON.parse(body).digest,'a'.repeat(64));decodes++;
  return {code:200,body:JSON.stringify({decision:'pass',version:'1.0.57'})};
 }};
const gate=(version='1.0.57')=>JSON.parse(api.requireCurrentLogin(ctx,nk,JSON.stringify({app_version:version,platform:'ios'})));
const status=action=>JSON.parse(api.sessionStatus(ctx,{},nk,JSON.stringify({build_action:action,token:'fixture'})));
assert.equal(gate('99.99.99').code,426);
assert.ok(status('challenge').digest);
assert.ok(status('verify').success);
assert.equal(status('verify').code,403);
assert.equal(decodes,1);
assert.equal(gate(),null);
assert.equal(gate('99.99.99').code,403);
row.minimum='1.0.58'; assert.equal(gate().code,426);
row.minimum='1.0.9'; assert.equal(gate(),null);
row.fresh=false; assert.equal(gate().reason,'BUILD_EXPIRED');
row.generation='other'; assert.equal(gate().code,401);
assert.throws(()=>api.guardNativeStorageMutation(ctx,{},nk,{}),/RPC_REQUIRED/);
const cache={__requestActiveRemoteConfig:{version:83,config:{system:{min_app_version:'1.0.57',latest_app_version:'1.0.57'}}}};
for(const version of [undefined,'bad','1.0.56','1.0.57','1.0.100']){
 const reply=JSON.parse(api.requireCurrentAppVersion(cache,JSON.stringify({app_version:version})));
 assert.equal(reply?.code,['1.0.57','1.0.100'].includes(version)?undefined:426);
}
console.log('PASS Android login, replay, expiry, spoofed version, minimum change and direct write checks');
