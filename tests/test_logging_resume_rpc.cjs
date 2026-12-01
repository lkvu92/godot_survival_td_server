const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),modules=['resource_rpc','progression_rpc','config_rpc','sweep_rpc',
 'feature_unlocks','server_context','character_repository','account_identity','account_link','main'];
const context=vm.createContext({});
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),owner='00000000-0000-0000-0000-000000009590',match='00000000-0000-0000-0000-000000009591';
// User policy supersedes the former public gameplay recovery protocol.
const forbidden=new Proxy({}, {get(){assert.fail('Disabled recovery must not touch runtime services');}});
for(const name of ['linkedRpc_resume_match_session','linkedRpc_save_match_checkpoint','resumeMatchSession','saveMatchCheckpoint']) {
 for(const payload of ['{}','{',JSON.stringify({match_session_id:match,state:{attributes:{atk:999999}}})]) {
  const response=JSON.parse(get(name)({userId:owner,env:{LOG_MATCH_SESSIONS_ENABLED:'true'}},forbidden,forbidden,payload));
  assert.deepEqual(response,{success:false,code:'MATCH_RESUME_DISABLED'});
 }
}
console.log('PASS exit-ends-match: public resume/checkpoint callbacks reject without reads, writes or gameplay recovery');
