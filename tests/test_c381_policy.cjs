const assert = require("node:assert/strict");
const vm = require("node:vm");
const c = vm.createContext({});
vm.runInContext(require("node:fs").readFileSync(require.resolve("../nakama/data/build/index.js"),"utf8") + "\nthis.iapClaim=iapClaim;", c);
const fixture = {APP_ENVIRONMENT:"develop",MONETIZATION_MODE:"mock",C381_LOCAL_SIMULATOR:"true"};
assert.equal(c.mobileFixtureEnabled({env:fixture}),true);
for (const env of [{}, {...fixture,APP_ENVIRONMENT:"production"}, {...fixture,APP_ENVIRONMENT:"sandbox"},
                   {...fixture,MONETIZATION_MODE:"production"},{...fixture,C381_LOCAL_SIMULATOR:"false"}]) {
  const ctx = {env,userId:"test"};
  assert.equal(c.mobileFixtureEnabled(ctx),false);
  assert.throws(()=>c.identityBeforeCustom(ctx,{},{},{account:{id:"c381:apple"}}),/Simulator identity disabled/);
  const result = JSON.parse(c.iapClaim(ctx,{}, {sqlQuery:()=>[{platform:"ios"}]},
    JSON.stringify({platform:"ios",receipt:"c381:purchased",purchase_order_id:"local"})));
  assert.equal(result.code,501);
}
const legacy = {min_app_version:"1.0.0",latest_app_version:"2.0.0"};
assert.equal(c.mobileVersionPolicy(legacy,"ios"),legacy);
for(const bad of [{ios_min_app_version:"2.0.0"},{ios_min_app_version:"2.0.0",ios_latest_app_version:"1.0.0"},
  {ios_min_app_version:"wrong",ios_latest_app_version:"2.0.0"}]){
  assert.equal(c.mobileVersionPolicy({...legacy,...bad},"ios"),null);
}
const policy = Object.freeze({...legacy,ios_min_app_version:"3.0.0",ios_latest_app_version:"3.0.1",
  store_urls:{ios:"https://apps.apple.com/app/id123",android:"https://play.google.com/store/apps/details?id=vn.lkvu92.survivaltd"}});
c.getActiveRemoteConfig = ()=>({version:5,config:{system:policy}});
for(const [platform,version,blocked] of [["ios","2.0.0",true],["ios","3.0.0",false],["android","2.0.0",false],["android","0.0.1",true]]) {
  const result = c.requireCurrentAppVersion({},JSON.stringify({platform,app_version:version}));
  if(!blocked) assert.equal(result,null);
  else assert.equal(JSON.parse(result).store_url,policy.store_urls[platform]);
}
console.log("PASS C381 simulator environment, production refusal, legacy releases and version gating");
