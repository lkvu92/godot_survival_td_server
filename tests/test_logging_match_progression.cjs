const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),modules=['resource_rpc','progression_rpc','config_rpc'];
let scope=null;
const context=vm.createContext({characterContext:()=>scope});
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const apply=vm.runInContext('economyMatchProgressionApply',context),errors=vm.runInContext('economyMatchError',context),checks=[];
const owner='00000000-0000-0000-0000-000000009590',match='00000000-0000-0000-0000-000000009591';
const ctx={userId:owner,env:{LOG_ECONOMY_ENABLED:'true',LOG_MATCH_SESSIONS_ENABLED:'true'}};
const response={success:true,match_id:match,revision:1,state:{version:1,level:2,exp:0,earned_choices:1},level_gains:1};
let calls=[],result=response;
const nk={sqlQuery(sql,params){calls.push({sql,params});return [{result}];},storageWrite(){assert.fail('profile write')},storageRead(){assert.fail('Storage read')}};
const run=(context=ctx,...args)=>apply(context,nk,...(args.length?args:[match,'request_1','wave','wave_1',25,0]));
assert.deepEqual(JSON.parse(run()),response);
assert.deepEqual(calls[0].params.slice(0,4),[match,owner,'legacy','request_1']);
assert(calls[0].sql.includes('apply_match_progression($1::uuid,$2::uuid,$3,$4,$5::jsonb)'));
assert.deepEqual(JSON.parse(calls[0].params[4]),{source:'wave',ref_id:'wave_1',exp:25,direct_levels:0});
result=Array.from(Buffer.from(JSON.stringify(response)));assert.deepEqual(JSON.parse(run()),response);
checks.push('private_helper_parameterizes_owned_intent_and_decodes_native_jsonb_receipt');
scope={accountId:owner,serverId:'s001',generation:9};run();assert.equal(calls.at(-1).params[2],'s001:g9');
const before=calls.length;
scope={accountId:match,serverId:'s001',generation:9};assert.throws(()=>run(),/ECONOMY_SCOPE_REQUIRED/);
scope=null;
assert.throws(()=>run({...ctx,env:{}}),/MATCH_FEATURE_UNAVAILABLE/);
assert.throws(()=>run({...ctx,env:{LOG_MATCH_SESSIONS_ENABLED:'true'}}),/MATCH_FEATURE_UNAVAILABLE/);
assert.throws(()=>run({...ctx,env:{...ctx.env,MULTI_SERVER_ENABLED:'true'}}),/ECONOMY_SCOPE_REQUIRED/);
assert.equal(calls.length,before);
checks.push('disabled_flags_or_missing_authenticated_scope_block_before_sql');
for(const args of [[match,'bad request','wave','ref',25,0],[match,'ok','', 'ref',25,0],
 [match,'ok','wave','x'.repeat(129),25,0],[match,'ok','wave','ref',-1,0],
 [match,'ok','wave','ref',0.5,0],[match,'ok','wave','ref',1,Number.MAX_SAFE_INTEGER+1]])assert.throws(()=>run(ctx,...args));
assert.equal(calls.length,before);
checks.push('invalid_or_oversize_intents_do_not_reach_sql');
for(const bad of [{...response,match_id:owner},{...response,revision:0},{...response,revision:4097},
 {...response,state:{...response.state,earned_choices:0}},{...response,state:{...response.state,exp:true}},
 {...response,level_gains:2},{...response,extra:'private'}]){result=bad;assert.throws(()=>run(),/MATCH_RECEIPT_INVALID/);}
checks.push('receipt_identity_revision_state_and_gain_bounds_fail_closed');
for(const code of ['INVALID_MATCH_PROGRESSION','MATCH_PROGRESSION_CONFLICT','MATCH_PROGRESSION_REF_CONFLICT',
 'MATCH_PROGRESSION_LIMIT','MATCH_PROGRESSION_INCONSISTENT','COMBAT_PROGRESSION_INVALID'])assert.equal(JSON.parse(errors(Error('sql: '+code))).code,code);
assert.equal(JSON.parse(errors(Error('private SQL payload'))).code,'MATCH_UNAVAILABLE');
assert(!errors(Error('private SQL payload')).includes('private SQL payload'));
checks.push('progression_errors_are_stable_and_private_sql_details_redacted');
const report={status:'PASS',scope:'private server progression transport helper; no award authorization or production RPC',checks,
 artifact_sha256:Object.fromEntries([...modules.map(name=>'nakama/data/modules/build/'+name+'.js'),
 'nakama/data/modules/resource_rpc.ts','tests/test_logging_match_progression.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')]))};
const output=process.argv.indexOf('--output');if(output>=0)fs.writeFileSync(path.resolve(process.argv[output+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS private match progression: '+checks.length+' groups');
