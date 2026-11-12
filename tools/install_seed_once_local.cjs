// Guarded local runtime reload/adoption. No seed requests and no content mutations.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),runtime='survival_td_local-nakama-1',pg='survival_td_local-postgres-1';
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',maxBuffer:128*1024*1024,windowsHide:true,stdio:['pipe','pipe','pipe']}).trim();
const inspect=name=>JSON.parse(docker(['inspect',name]))[0];
const app=inspect(runtime),db=inspect(pg);
for(const entry of [app,db]){assert.equal(entry.Config.Labels['com.docker.compose.project'],'survival_td_local');assert(entry.State.Running);}
assert.equal(app.NetworkSettings.Ports['7350/tcp'][0].HostIp,'127.0.0.1');
assert(app.Mounts.some(m=>m.Destination==='/nakama/data'&&m.Type==='bind'));
const env=Object.fromEntries(db.Config.Env.map(v=>{const i=v.indexOf('=');return[v.slice(0,i),v.slice(i+1)];}));
const sql=query=>docker(['exec','-i',pg,'psql','-XAtq','-U',env.POSTGRES_USER,'-d',env.POSTGRES_DB,'-v','ON_ERROR_STOP=1'],query+';');
const box=vm.createContext({});vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build/seed.js'),'utf8'),box);
const tables=JSON.parse(vm.runInContext('JSON.stringify(SEED_AUTHORITY_TABLES)',box));
const existing=tables.filter(table=>sql("SELECT to_regclass('"+table+"') IS NOT NULL")==='t');
const protectedTables=['storage','game_servers','player_characters','player_server_preferences','monetization_purchase_orders','monetization_purchases','player_monetization_entitlements','store_receipt_reservations','payment_financial_records'];
const protectedExisting=protectedTables.filter(table=>sql("SELECT to_regclass('"+table+"') IS NOT NULL")==='t');
const parts=existing.map(table=>"'"+table+"',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::TEXT),'[]'::jsonb) FROM "+table+' t)');
// active_requests changes with live RPCs and is not persisted catalog/registry state.
const protectedParts=protectedExisting.map(table=>{
 const value=table==='game_servers'?"to_jsonb(t)-'active_requests'":'to_jsonb(t)';
 return "'"+table+"',(SELECT md5(COALESCE(jsonb_agg("+value+' ORDER BY ('+value+")::TEXT),'[]'::jsonb)::TEXT) FROM "+table+' t)';
});
const snapshot=()=>JSON.parse(sql("SELECT jsonb_build_object('catalog',jsonb_build_object("+parts.join(',')+"),'protected_hashes',jsonb_build_object("+protectedParts.join(',')+'))'));
const marker=()=>sql("SELECT to_regclass('game_seed_initialization') IS NOT NULL")==='t'?JSON.parse(sql("SELECT COALESCE(json_agg(t),'[]'::json) FROM game_seed_initialization t")):[];
if(!process.argv.includes('--apply')){console.log(JSON.stringify({target:'local',catalog_tables:existing.length,initialization:marker().map(r=>r.state)}));process.exit(0);}
(async()=>{
 const before=snapshot(),beforeMarker=marker(),out=path.resolve(root,'../tmp/c119-seed-once-local',String(Date.now()));
 assert(Object.values(before.catalog).some(rows=>rows.length>0),'This tool only adopts an existing DB; initialize a new DB with the full CLI');
 fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'before.json'),JSON.stringify({snapshot:before,marker:beforeMarker}));
 docker(['restart',runtime]);
 const port=inspect(runtime).NetworkSettings.Ports['7350/tcp'][0].HostPort;
 const keepAlive=setInterval(()=>{},1000);let healthy=false;
 try{for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:'+port+'/healthcheck',{signal:AbortSignal.timeout(1500)})).ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}}
 finally{clearInterval(keepAlive);}
 assert(healthy,'Local Nakama healthcheck');
 const after=snapshot(),afterMarker=marker();
 fs.writeFileSync(path.join(out,'after.json'),JSON.stringify({snapshot:after,marker:afterMarker}));
 assert.deepEqual(after,before,'Runtime reload/adoption must change no existing catalog, player, registry or financial rows');
 assert.equal(afterMarker.length,1);assert.equal(afterMarker[0].id,'initial_data');
 if(beforeMarker.length)assert.deepEqual(afterMarker,beforeMarker,'Existing initialization marker stays unchanged');
 else assert.equal(afterMarker[0].state,'adopted_existing');
 console.log(JSON.stringify({status:'PASS',target:'local',catalog_tables:existing.length,protected_tables:protectedExisting.length,content_changed:false,seed_state:afterMarker[0].state,healthcheck:200,backup:out}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
