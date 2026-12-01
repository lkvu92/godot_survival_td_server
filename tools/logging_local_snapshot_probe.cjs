// Read-only shared-dev snapshot admission probe. Never prints player rows or IDs.
const fs=require('fs'),path=require('path'),vm=require('vm'),crypto=require('crypto'),cp=require('child_process');
const root=path.resolve(__dirname,'..');
function query(sql,params=[]){
 const literal=v=>v===null?'NULL':typeof v==='number'?String(v):"'"+String(v).replace(/'/g,"''")+"'";
 const bound=sql.replace(/\$(\d+)/g,(_,n)=>literal(params[Number(n)-1]));
 const command='BEGIN READ ONLY; SET LOCAL ROLE ttl_game_runtime; SELECT coalesce(jsonb_agg(q),\'[]\'::jsonb) FROM ('+bound+') q; COMMIT;';
 const r=cp.spawnSync('docker',['exec','ttl-data-dev-postgres-1','psql','-X','-q','-At','-v','ON_ERROR_STOP=1','-U','nakama','-d','nakama','-c',command],{encoding:'utf8',maxBuffer:16*1024**2});
 if(r.status!==0)throw Error('READ_ONLY_SOURCE_QUERY_FAILED');
 return JSON.parse(r.stdout.trim());
}
const ctx=vm.createContext({});
for(const name of ['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc'])
 vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),ctx);
const report={scope:'read-only shared local dev, admitted profile, actual catalog; no start/asset mutation',status:'FAIL',checks:[]};
try{
 const scopes=query('SELECT user_id::text,scope,storage_key FROM log_economy.resource_profile_scope WHERE projection_guard_enabled ORDER BY created_at LIMIT 1');
 if(scopes.length!==1)throw Error('NO_ADMITTED_SCOPE');
 const actor=scopes[0],prefix=actor.storage_key.slice(0,-4);
 const rows=query("SELECT collection,key,version,value FROM storage WHERE user_id=$1::uuid AND ((collection='player_profiles' AND key=$2) OR (collection='player_heroes' AND key=$3) OR (collection='player_inventory' AND key=$4))",[actor.user_id,actor.storage_key,prefix+'states',prefix+'items']);
 const object=collection=>{const r=rows.find(x=>x.collection===collection);if(!r)throw Error('SOURCE_MISSING');return {...r,userId:actor.user_id,key:collection==='player_profiles'?'main':collection==='player_heroes'?'states':'items'};};
 const build=vm.runInContext('economyCampaignSnapshot',ctx),nk={sqlQuery:query};
 const catalog=query("SELECT coalesce(metadata->>'runtime_version',active_release::text) AS version FROM enemy_catalog_state WHERE id=1")[0].version;
 for(const mode of ['normal','epic','legend']){
  const snapshot=build(nk,actor.user_id,'hero_1',object('player_profiles'),object('player_heroes'),object('player_inventory'),'stage_3_02',mode,crypto.randomUUID(),catalog);
  report.checks.push({difficulty:mode,status:'PASS',snapshot_version:snapshot.snapshot_version,bytes:Buffer.byteLength(JSON.stringify(snapshot))});
 }
 report.status='PASS';
}catch(e){report.code=/^[A-Z][A-Z0-9_]+$/.test(e.message)?e.message:'SNAPSHOT_PROBE_FAILED';}
fs.writeFileSync(path.join(root,'docs/reports/C277_LOCAL_SNAPSHOT_PROBE_20261124.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));process.exitCode=report.status==='PASS'?0:1;
