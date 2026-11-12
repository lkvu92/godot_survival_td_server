// C273/C119: guarded local-only schema validation/reload. Never seeds or repairs content. Does not alter player profiles/inventories.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),pg='survival_td_local-postgres-1',runtime='survival_td_local-nakama-1';
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true}).trim();
const info=name=>JSON.parse(docker(['inspect',name]))[0];
const server=info(runtime),db=info(pg);
for(const entry of [server,db]){assert.equal(entry.Config.Labels['com.docker.compose.project'],'survival_td_local');assert(entry.State.Running);}
assert.equal(server.NetworkSettings.Ports['7350/tcp'][0].HostIp,'127.0.0.1');
assert(server.Mounts.some(m=>m.Destination==='/nakama/data'&&m.Type==='bind'),'Expected local bind-mounted runtime');
const env=Object.fromEntries(db.Config.Env.map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const quote=v=>typeof v==='boolean'?String(v):typeof v==='number'?String(v):v===null?'NULL':"'"+String(v).replace(/'/g,"''")+"'";
const sql=(query,params=[],rows=true)=>{
 const bound=query.replace(/\$(\d+)/g,(_,i)=>quote(params[Number(i)-1]));
 const text=rows?`SELECT COALESCE(json_agg(t),'[]'::json) FROM (${bound}) t;`:bound+';';
 const output=docker(['exec','-i',pg,'psql','-X','-q','-t','-A','-U',env.POSTGRES_USER,'-d',env.POSTGRES_DB,'-v','ON_ERROR_STOP=1'],text);
 return rows?JSON.parse(output):undefined;
};
const exists=sql("SELECT to_regclass('game_spirit_roots') IS NOT NULL AS present")[0].present;
if(!process.argv.includes('--apply')){console.log(JSON.stringify({target:'local',schema:exists,roots:exists?sql('SELECT count(*)::INT AS count FROM game_spirit_roots')[0].count:0}));process.exit(0);}
(async()=>{
 const out=path.resolve(root,'../tmp/c273-local',String(Date.now()));fs.mkdirSync(out,{recursive:true});
 const before={roots:exists?sql('SELECT * FROM game_spirit_roots ORDER BY id'):[],levels:exists?sql('SELECT * FROM game_spirit_root_levels ORDER BY root_id,level'):[]};
 fs.writeFileSync(path.join(out,'before.json'),JSON.stringify(before,null,2));
 const c={console};vm.createContext(c);
 for(const file of ['config_rpc','resource_rpc','spirit_root_rpc'])vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',file+'.js'),'utf8'),c);
 c.nk={sqlQuery:(q,p)=>sql(q,p),sqlExec:(q,p)=>sql(q,p,false)};
 vm.runInContext('createSpiritRootTables(nk)',c);
 const roots=vm.runInContext('srCurrentRoots(nk)',c);
 let preserved=0;
 for(const entry of roots){
  assert(before.roots.some(row=>row.id===entry.id),'Missing content must be repaired explicitly through admin/API');
  assert.deepEqual(JSON.parse(JSON.stringify(entry.levels)),before.levels.filter(row=>row.root_id===entry.id).map(({root_id,...row})=>({...row,gold_cost:String(row.gold_cost)})));
  preserved+=entry.levels.length;
 }
 fs.writeFileSync(path.join(out,'after.json'),JSON.stringify(roots,null,2));
 docker(['restart',runtime]);
 const port=server.NetworkSettings.Ports['7350/tcp'][0].HostPort;
 const keepAlive=setInterval(()=>{},1000);
 let ready=false;
 try {for(let i=0;i<120;i++){try{if((await fetch(`http://127.0.0.1:${port}/healthcheck`,{signal:AbortSignal.timeout(1500)})).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}}
 finally {clearInterval(keepAlive);}
 assert(ready,'Local Nakama healthcheck after reload');
 console.log(JSON.stringify({status:'PASS',target:'local',roots:roots.length,levels:roots.reduce((n,row)=>n+row.levels.length,0),verified_levels:preserved,player_mutations:0,backup:out}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
