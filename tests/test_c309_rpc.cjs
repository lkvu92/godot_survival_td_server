const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../nakama/data/build/index.js"), "utf8"),context);
const entries = [];
const logger = {info: value=>entries.push(JSON.parse(value)),error(){},warn(){}};
const nk = {uuidv4:()=>"trace"};
const actor = {env:{RPC_INGRESS_METRICS:"true"}, userId:"sensitive-user"};
const run = (fn,ctx=actor,log=logger) => context.withRpcDiagnostics("mail_summary",fn)(ctx,log,nk,"private-body");
assert.equal(run(()=>'{"success":true}'),'{"success":true}');
run(()=>'{"success":false,"code":429}');
const failure = {code:14,message:"sensitive-error"};
assert.throws(()=>run(()=>{throw failure}),e=>e===failure);
assert.throws(()=>context.diagnosticRpc_admin_ruins_get(actor,logger,nk,"{}"),e=>e.code===7);
assert.equal(run(()=>"{}",actor,{info(){throw Error("logging unavailable");}}),"{}");
assert.equal(run(()=>"{}",{env:{}}),"{}");
assert.deepEqual(entries.map(row=>row.status),[200,429,503,403]);
assert.ok(entries.every(row=>row.transport==="http"));
run(()=>"{}",{...actor,sessionId:"sensitive-session"});
assert.equal(entries.at(-1).transport,"ws");
assert.ok(entries.every(row=>row.ms>=0 && row.id==="trace" && row.event==="rpc_ingress"));
assert.doesNotMatch(JSON.stringify(entries),/sensitive|private-body/);
assert.ok(entries.every(row=>!row.window));
const measured={...actor,env:{...actor.env,APP_ENVIRONMENT:"test",C309_WINDOW_NODE:"sv1",C309_WINDOW_KEY:"a".repeat(64)}};
const cryptoNk={...nk,hmacSha256Hash:(input,key)=>require("node:crypto").createHmac("sha256",key).update(input).digest(),
 base64Encode:bytes=>bytes.toString("base64")};
const bucket=(ctx,route="mail_summary",ms=0)=>context.rpcWindow(ctx,cryptoNk,route,ms)?.bucket;
const firstBucket=bucket(measured);
assert.match(firstBucket,/^[A-Za-z0-9+/]{24}$/);
assert.equal(bucket({...measured,env:{...measured.env,C309_WINDOW_NODE:"sv2"}},"mail_summary",59999),firstBucket);
assert.notEqual(bucket(measured,"mail_summary",60000),firstBucket);
assert.notEqual(bucket(measured,"mail_list"),firstBucket);
assert.notEqual(bucket({...measured,userId:"second"}),firstBucket);
for(const env of ["production","sandbox"])assert.equal(bucket({...measured,env:{...measured.env,APP_ENVIRONMENT:env}}),undefined);
assert.equal(bucket({...measured,userId:""}),undefined);
context.withRpcDiagnostics("mail_summary",()=>"{}")(measured,logger,cryptoNk,"private-body");
assert.equal(entries.at(-1).window.node,"sv1");
assert.doesNotMatch(JSON.stringify(entries),/sensitive|private-body|a{64}/);
console.log("PASS C309 metrics preserve rejection, success, disabled and logging failure");
const account = {userId:"user",env:{C309_READ_MODE:"observe",ACCOUNT_IDENTITY_SECRET:"unit"}};
let hits=0;
const limiter = {...nk,httpRequest:(url,method,headers,body,timeout)=>{
  hits++;
  assert.equal(JSON.parse(body).user_id,"user");
  assert.equal(timeout,100);
  return {code:200,body:'{"decision":"limit"}'};
}};
const read = context.withRpcDiagnostics('get_player_avatars',()=> '{"success":true}');
assert.equal(JSON.parse(read(account,logger,limiter,"{}")).success,true);
account.env.C309_READ_MODE="enforce";
assert.equal(JSON.parse(read(account,logger,limiter,"{}")).code,429);
assert.equal(JSON.parse(read(account,logger,nk,"{}")).code,503);
assert.equal(context.withRpcDiagnostics('claim_daily_pack',()=>'{}')(account,logger,limiter,"{}"),"{}");
assert.equal(hits,2);
console.log("PASS C309 shared read budget and isolated transactions");
const order={product_id:"gold",integrity_token:"fake",integrity_nonce:"a".repeat(32),server_id:"untrusted",generation:7};
const owner={userId:"owner",env:{APP_ENVIRONMENT:"production",C309_INTEGRITY_MODE:"observe"}};
const verdicts=[];
function verifyOrder(provider,body=order){
 return context.checkNewOrderIntegrity(owner,{info:(...args)=>verdicts.push(args)},provider,body,"gold",{serverId:"s001",generation:2});
}
assert.equal(verifyOrder({}),null);
owner.env.C309_INTEGRITY_MODE="enforce";
assert.equal(JSON.parse(verifyOrder({})).code,503);
assert.equal(JSON.parse(verifyOrder({},{})).code,403);
let checked;
const mock={httpRequest:(url,method,headers,body)=>{
 checked=JSON.parse(body);
 return {code:200,body:'{"decision":"pass"}'};
}};
assert.equal(verifyOrder(mock),null);
assert.equal(checked.account,"owner");
assert.equal(checked.server,"s001");
assert.equal(checked.generation,2);
assert.deepEqual(verdicts,["unavailable","unavailable","missing","pass"].map((v,i)=>
 ["order_integrity mode=%s verdict=%s",i===0?"observe":"enforce",v]));
for(const mode of ["develop","test","sandbox"]){
 owner.env.APP_ENVIRONMENT=mode;
 assert.equal(verifyOrder({},{}),null);
}
assert.equal(verdicts.length,4);
console.log("PASS C309 integrity observe, enforce and non-production");
