// Public seed RPC against a disposable PostgreSQL schema, including real concurrent callers.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {spawnSync,execFileSync,spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const pg=process.env.SEED_TEST_PSQL,port=process.env.SEED_TEST_PORT;
assert(pg,'Set SEED_TEST_PSQL');assert.equal(port,'55473','Dedicated disposable PostgreSQL only');
const worker=process.argv[2]==='--seed-worker';
let schema=worker?process.argv[3]:'seed_once_'+Date.now(),calls=0,checks=0,lastError='';
assert(/^seed_once_\d+(_race)?$/.test(schema));
const box=vm.createContext({console});
vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/build/index.js'),'utf8'),box);
const api=vm.runInContext('({seedGameData,seedBindSql,createGameConfigTables,createSpiritRootTables,createEnemyCatalogTables,createMonetizationTables,createSeedInitializationTables,srCurrentRoots,SEED_AUTHORITY_TABLES})',box);
const options={encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true,env:{...process.env,PGOPTIONS:'-c search_path='+schema}};
function sql(q,params=[],rows=false){
 calls++;
 const bound=params.length?api.seedBindSql(q,params):q;
 const query=rows?"SELECT COALESCE(json_agg(t),'[]'::json) FROM ("+bound+')t':bound;
 const r=spawnSync(pg,['-XAtq','-h','127.0.0.1','-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{...options,env:{...options.env,PGOPTIONS:'-c search_path='+schema},input:query+';\n'});
 if(r.status!==0)throw Error(r.stderr||String(r.error));
 return rows?JSON.parse(r.stdout):r.stdout.trim();
}
const nk={sqlExec:(q,p=[])=>sql(q,p),sqlQuery:(q,p=[])=>{
 if(worker&&q==='SELECT game_seed_apply($1::jsonb,$2) AS state'){
  fs.writeFileSync(process.argv[5]+'.'+process.pid,'ready');
  process.stdout.write('READY\n');
  const deadline=Date.now()+15000;
  while(!fs.existsSync(process.argv[5])){if(Date.now()>deadline)throw Error('race barrier timed out');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);}
 }
 return sql(q,p,true);
}};
const logger={info(){},warn(){},error(...args){lastError=args.join(' ').slice(0,1200);}};
const ctx={env:{CONFIG_ADMIN_USER_ID:'admin'}};
const rpc=(data,userId)=>{lastError='';return JSON.parse(api.seedGameData({...ctx,...(userId?{userId}:{})},logger,nk,typeof data==='string'?data:JSON.stringify(data)));};
const ok=(value,message)=>{assert(value,message+' '+lastError);checks++;};
function setup(){sql('CREATE SCHEMA '+schema);api.createGameConfigTables(nk,logger);api.createSpiritRootTables(nk);api.createEnemyCatalogTables(nk);api.createMonetizationTables(nk,logger);api.createSeedInitializationTables(nk);}
function count(table){return Number(sql('SELECT count(*)::INT AS n FROM '+table,[],true)[0].n);}
function snapshot(){return Object.fromEntries(api.SEED_AUTHORITY_TABLES.map(table=>[table,sql("SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::TEXT),'[]'::jsonb) AS rows FROM "+table+' t',[],true)[0].rows]));}
function empty(){for(const table of api.SEED_AUTHORITY_TABLES)ok(count(table)===0,'empty '+table);ok(count('game_seed_initialization')===0,'no completion marker');}
function payload(){
 const source=String.raw`import importlib.util,json,sys,contextlib,io
spec=importlib.util.spec_from_file_location('seed',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
captured=[]
def rpc(name,body):
 if body['table']=='status': return dict(success=True,table='status',one_time=True,seed_state='pending')
 captured.append(body)
 return dict(success=True,table='bundle',atomic=True,skipped=False,seed_state='initialized',results=[dict(success=True,table=r['table'],inserted=len(r['rows']) if 'rows' in r else 1) for r in body['requests']])
m.invoke_rpc=rpc
with contextlib.redirect_stdout(io.StringIO()): result=m.main([])
assert result==0
print(json.dumps(captured[0]))`;
 return JSON.parse(execFileSync('python',['-B','-c',source,path.join(root,'nakama/seed_all.py')],{encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true}));
}
if(worker){
 const result=rpc(JSON.parse(fs.readFileSync(process.argv[4],'utf8')));
 process.stdout.write(JSON.stringify(result)+'\n');process.exit(result.success?0:1);
}
(async()=>{
 const initial=schema,race=schema+'_race',out=path.resolve(root,'../tmp',schema);fs.mkdirSync(out,{recursive:true});
 try{
  setup();empty();
  const deniedBefore=calls;ok(rpc({table:'status'},'player').code===403,'unauthorized status denied');ok(calls===deniedBefore,'denied before SQL');
  ok(rpc({table:'status'}).seed_state==='pending','fresh DB pending');
  const bundle=payload();
  ok(bundle.requests.some(r=>r.table==='spirit_roots'&&r.rows.length===5),'complete roots from initial source');
  for(const input of ['{','null',{table:'items',rows:[{id:'bad',display_name:'bad'}]},{table:'bundle',requests:[{table:'config',config_key:'progression',config_value:{}}]}])ok(!!rpc(input).error,'invalid/partial input blocked');
  const incomplete=structuredClone(bundle);incomplete.requests=incomplete.requests.filter(r=>r.table!=='spirit_roots');ok(!!rpc(incomplete).error,'roots required');empty();
  const malformed=structuredClone(bundle);malformed.requests.push({table:'bundle',requests:[]});ok(!!rpc(malformed).error,'nested bundle blocked');empty();
  // Failure happens after default release, catalogs and root levels were written inside the transaction.
  sql("CREATE FUNCTION fail_late_seed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key='campaign_wave_pressure' AND NEW.description<>'Bootstrap setting' THEN RAISE EXCEPTION 'injected late seed failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_seed BEFORE INSERT ON remote_config_settings FOR EACH ROW EXECUTE FUNCTION fail_late_seed()");
  ok(!!rpc(bundle).error,'late database failure reported');empty();
  sql('DROP TRIGGER fail_seed ON remote_config_settings; DROP FUNCTION fail_late_seed()');
  const applied=rpc(bundle);ok(applied.success&&applied.skipped===false&&applied.seed_state==='initialized','whole initial bundle applied');
  ok(applied.results.length===bundle.requests.length,'all readbacks returned');
  ok(count('game_seed_initialization')===1,'single durable marker');
  ok(api.srCurrentRoots(nk).length===5&&count('game_spirit_root_levels')===150,'new DB has usable roots without lazy migration');
  ok(count('remote_config_releases')===1,'one initial release');
  ok(sql("SELECT snapshot->'system'->'stage_sweep' AS rules FROM remote_config_releases",[],true)[0].rules.version===1,'initial release already includes sweep rules');
  sql("UPDATE game_items SET display_name='Admin changed name' WHERE id=(SELECT id FROM game_items ORDER BY id LIMIT 1); UPDATE game_spirit_root_levels SET gold_cost=777 WHERE root_id='fire' AND level=1; DELETE FROM game_items WHERE id='campaign_sweep_ticket'; CREATE TABLE untouched_player_financial(data JSONB); INSERT INTO untouched_player_financial VALUES('{\"gold\":4321,\"paid\":true}')");
  const before=snapshot(),marker=sql('SELECT * FROM game_seed_initialization',[],true);
  for(const input of [bundle,{table:'heroes',rows:[],replace_all:true},{table:'bundle',requests:[],force:true},{table:'status'}]){
   const r=rpc(input);ok(r.success&&(input.table==='status'?r.seed_state==='initialized':r.skipped===true&&r.inserted===0),'replay skips, flags cannot bypass');
  }
  assert.deepEqual(snapshot(),before,'reseed changes no content, metadata or timestamps');checks++;
  assert.deepEqual(sql('SELECT * FROM game_seed_initialization',[],true),marker,'completion marker never rewritten');checks++;
  ok(sql('SELECT data FROM untouched_player_financial',[],true)[0].data.gold===4321,'player/financial fixture unchanged');
  // Emptying every catalog cannot turn an initialized DB into a new DB.
  sql('TRUNCATE '+api.SEED_AUTHORITY_TABLES.join(',')+' CASCADE');
  api.createGameConfigTables(nk,logger);api.createSpiritRootTables(nk);api.createSeedInitializationTables(nk);
  ok(rpc(bundle).skipped===true,'all rows removed still cannot reseed');
  for(const table of api.SEED_AUTHORITY_TABLES)ok(count(table)===0,'startup/replay never restores '+table);
  // Legacy adoption also protects partial DBs and survives subsequent deletion.
  sql('DELETE FROM game_seed_initialization');
  sql("INSERT INTO remote_config_settings(module,key,value_type,value) VALUES('system','custom','string','keep')");
  const legacyBefore=snapshot();api.createSeedInitializationTables(nk);
  ok(rpc({table:'status'}).seed_state==='adopted_existing','legacy DB adopted');
  assert.deepEqual(snapshot(),legacyBefore,'adoption never fills or alters catalogs');checks++;
  ok(rpc(bundle).skipped===true,'adopted DB seed skipped');
  sql('DELETE FROM remote_config_settings');ok(rpc(bundle).skipped===true&&count('game_items')===0,'adoption survives later deletion');
  sql("DELETE FROM game_seed_initialization; CREATE TABLE storage(value JSONB); INSERT INTO storage VALUES('{\"gold\":123}')");
  api.createSeedInitializationTables(nk);
  ok(rpc(bundle).skipped===true&&count('game_items')===0,'legacy player data alone blocks seed');
  ok(sql('SELECT value FROM storage',[],true)[0].value.gold===123,'legacy player data unchanged');
  sql("DELETE FROM game_seed_initialization; DROP TABLE storage; INSERT INTO enemy_catalog_state(id,metadata) VALUES(1,'{\"campaign_stages\":{\"admin\":true}}') ON CONFLICT(id) DO UPDATE SET metadata=EXCLUDED.metadata");
  api.createSeedInitializationTables(nk);
  ok(rpc(bundle).skipped===true&&count('game_items')===0,'existing admin campaign metadata alone blocks seed');
  // Two processes complete planning on the same empty DB before either commits.
  schema=race;setup();empty();
  const file=path.join(out,'initial.json'),barrier=path.join(out,'commit.ready');fs.writeFileSync(file,JSON.stringify(bundle));
  const children=[0,1].map(()=>spawn(process.execPath,[__filename,'--seed-worker',race,file,barrier],{env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']}));
  let ready=0;
  const results=await Promise.all(children.map(child=>new Promise((resolve,reject)=>{
   let stdout='',stderr='';let counted=false;
   child.stdout.on('data',chunk=>{stdout+=chunk;if(!counted&&stdout.includes('READY\n')){counted=true;if(++ready===2)fs.writeFileSync(barrier,'go');}});
   child.stderr.on('data',chunk=>stderr+=chunk);
   child.on('error',reject);child.on('close',code=>{if(code!==0)return reject(Error(stderr+' '+stdout));try{resolve(JSON.parse(stdout.trim().split('\n').at(-1)));}catch(error){reject(error);}});
  })));
  ok(results.filter(r=>r.skipped===false).length===1,'exactly one concurrent initializer');
  ok(results.filter(r=>r.skipped===true).length===1,'competing initializer skips');
  ok(count('game_seed_initialization')===1&&count('game_spirit_root_levels')===150,'concurrent commit complete exactly once');
  console.log(JSON.stringify({status:'PASS',checks,sql_calls:calls,scope:'public one-time RPC, isolated PostgreSQL, two real processes'}));
 }finally{
  for(const name of [race,initial]){schema=name;sql('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
