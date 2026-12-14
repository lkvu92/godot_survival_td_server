/* C273/C178: apply Pháp Bảo's 4 × current-level material rule to Linh Căn and Pháp Tắc. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');
const ids=['metal','wood','water','fire','earth'];
const rootPath=path.resolve(__dirname,'../data/spirit_roots.json');
const progressionPath=path.resolve(__dirname,'../data/progression.json');
const cost=level=>4*(level-1);
const mode=process.argv.includes('--prepare')?'prepare':process.argv.includes('--apply')?'apply':process.argv.includes('--verify')?'verify':'check';
function prepare(){
 const roots=JSON.parse(fs.readFileSync(rootPath,'utf8'));
 for(const root of roots.filter(r=>ids.includes(r.id)))for(const row of root.levels){
  if(row.level===1)row.materials=[];
  else{assert.equal(row.materials.length,1);row.materials[0].quantity=String(cost(row.level));}
 }
 fs.writeFileSync(rootPath,JSON.stringify(roots,null,2)+'\n');
 let source=fs.readFileSync(progressionPath,'utf8');
 const old='"stone_quantities": [3, 6, 9, 15, 24, 39, 63, 102, 165, 267]';
 const tierQuantities=Array.from({length:3},(_,tier)=>'"stone_quantities": ['+Array.from({length:10},(_,i)=>4*(tier*10+i)).join(', ')+']');
 if(source.includes(old)){
  assert.equal(source.split(old).length-1,3);
  let tierIndex=0;source=source.replaceAll(old,()=>tierQuantities[tierIndex++]);
 }
 const repeated=tierQuantities[0];
 if(source.split(repeated).length-1===3){let tierIndex=0;source=source.replaceAll(repeated,()=>tierQuantities[tierIndex++]);}
 const start=source.indexOf('"than_luan": {');
 const end=source.indexOf('\n  "enemy_framework": {',start);
 assert(start>=0&&end>start);
 const segment=source.slice(start,end);
 let count=0;
 const next=segment.replace(/("level":\s*(\d+)[\s\S]*?"cost":\s*\{[\s\S]*?"quantity":\s*)(\d+)/g,(match,prefix,level)=>{
  count++;return prefix+String(cost(Number(level)));
 });
 assert.equal(count,50);
 source=source.slice(0,start)+next+source.slice(end);
 fs.writeFileSync(progressionPath,source);
 console.log(JSON.stringify({status:'SEED_PREPARED',spirit_root_levels:150,law_levels:50}));
}
if(mode==='prepare'){prepare();process.exit(0);}
const roots=JSON.parse(fs.readFileSync(rootPath,'utf8'));
for(const root of roots.filter(r=>ids.includes(r.id)))for(const row of root.levels){
 assert.equal(row.level===1?row.materials.length:Number(row.materials[0].quantity),cost(row.level),`${root.id}:${row.level}`);
}
const progression=JSON.parse(fs.readFileSync(progressionPath,'utf8'));
for(const tier of progression.element_upgrade.tiers)assert.deepEqual(tier.stone_quantities,Array.from({length:10},(_,i)=>4*(tier.target_level_min+i-1)));
for(const row of progression.than_luan.levels)assert.equal(Number(row.cost.quantity),cost(row.level),`Pháp Tắc ${row.level}`);
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const pg='ttl-data-dev-postgres-1',node='ttl-sv1-nakama-1';
const inspect=name=>JSON.parse(docker(['inspect',name]))[0];
const db=inspect(pg),runtime=inspect(node);
assert.equal(db.Config.Labels['com.docker.compose.project'],'ttl-data-dev');
assert.equal(runtime.Config.Labels['com.docker.compose.project'],'ttl-sv1');
assert(db.State.Running&&runtime.State.Running);
const envOf=info=>Object.fromEntries(info.Config.Env.map(v=>{const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)];}));
assert.equal(envOf(runtime).APP_ENVIRONMENT,'develop');
const sql=query=>docker(['exec','-i',pg,'psql','-XAtq','-U',envOf(db).POSTGRES_USER,'-d','nakama','-v','ON_ERROR_STOP=1'],query);
const read=()=>JSON.parse(sql(`SELECT json_build_object(
 'roots',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM game_spirit_roots r WHERE id IN ('metal','wood','water','fire','earth')),
 'templates',(SELECT jsonb_agg(to_jsonb(t) ORDER BY level) FROM game_spirit_root_level_templates t WHERE level BETWEEN 1 AND 30),
 'root_levels',(SELECT jsonb_agg(to_jsonb(l) ORDER BY root_id,level) FROM game_spirit_root_levels l WHERE root_id IN ('metal','wood','water','fire','earth')),
 'law_levels',(SELECT jsonb_agg(to_jsonb(l) ORDER BY level) FROM game_than_luan_levels l WHERE level BETWEEN 1 AND 50),
 'progression',(SELECT value FROM game_config WHERE key='progression'),
 'release',(SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1))`));
const before=read();
assert.equal(before.roots.length,5);assert(before.roots.every(r=>r.use_template===true));
assert.equal(before.templates.length,30);assert.equal(before.root_levels.length,150);assert.equal(before.law_levels.length,50);
const matches=before.templates.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level))
 &&before.root_levels.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level))
 &&before.law_levels.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level))
 &&before.progression.than_luan.levels.every(r=>Number(r.cost.quantity)===cost(r.level))
 &&before.progression.element_upgrade.tiers.every(t=>isDeepStrictEqual(t.stone_quantities,Array.from({length:10},(_,i)=>4*(t.target_level_min+i-1))));
if(mode==='verify')assert(matches,'Current DB material costs do not match the shared rule');
if(mode!=='apply'||matches){console.log(JSON.stringify({status:matches?'ALREADY_APPLIED':'READY',mode,mutation:false,config_version:before.release.config_version}));process.exit(0);}
const backup=path.resolve(__dirname,'../../tmp/c273-c178-shared-material-costs',String(Date.now()));fs.mkdirSync(backup,{recursive:true});
fs.writeFileSync(path.join(backup,'before.json'),JSON.stringify(before,null,2)+'\n');
const quote=s=>"'"+String(s).replace(/'/g,"''")+"'";
const json=v=>quote(JSON.stringify(v))+'::jsonb';
const version=before.release.config_version+1;
const desired=structuredClone(before.progression);
for(const row of desired.than_luan.levels)row.cost.quantity=cost(row.level);
for(const tier of desired.element_upgrade.tiers)tier.stone_quantities=Array.from({length:10},(_,i)=>4*(tier.target_level_min+i-1));
const values=Array.from({length:30},(_,i)=>`(${i+1},${cost(i+1)})`).join(',');
sql(`BEGIN; SET LOCAL lock_timeout='5s';
LOCK TABLE game_spirit_root_level_templates,game_spirit_root_levels,game_than_luan_levels,game_config,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF (SELECT jsonb_agg(to_jsonb(t) ORDER BY level) FROM game_spirit_root_level_templates t WHERE level BETWEEN 1 AND 30) IS DISTINCT FROM ${json(before.templates)}
 OR (SELECT jsonb_agg(to_jsonb(l) ORDER BY root_id,level) FROM game_spirit_root_levels l WHERE root_id IN ('metal','wood','water','fire','earth')) IS DISTINCT FROM ${json(before.root_levels)}
 OR (SELECT jsonb_agg(to_jsonb(l) ORDER BY level) FROM game_than_luan_levels l WHERE level BETWEEN 1 AND 50) IS DISTINCT FROM ${json(before.law_levels)}
 OR (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(before.progression)}
 OR (SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1) IS DISTINCT FROM ${json(before.release)}
 THEN RAISE EXCEPTION 'SHARED_MATERIAL_COST_CONCURRENT_CHANGE'; END IF;
END $$;
UPDATE game_spirit_root_level_templates t SET materials=CASE WHEN t.level=1 THEN '[]'::jsonb ELSE jsonb_set(t.materials,'{0,quantity}',to_jsonb(v.quantity::text)) END,updated_at=NOW()
 FROM (VALUES ${values}) AS v(level,quantity) WHERE t.level=v.level;
UPDATE game_spirit_root_levels l SET materials=CASE WHEN l.level=1 THEN '[]'::jsonb ELSE jsonb_set(l.materials,'{0,quantity}',to_jsonb(v.quantity::text)) END
 FROM (VALUES ${values}) AS v(level,quantity) WHERE l.level=v.level AND l.root_id IN ('metal','wood','water','fire','earth');
UPDATE game_than_luan_levels l SET materials=jsonb_set(l.materials,'{0,quantity}',to_jsonb((4*(l.level-1))::text)),updated_at=NOW()
 WHERE l.level BETWEEN 2 AND 50;
UPDATE game_config SET value=${json(desired)} WHERE key='progression';
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
 SELECT ${version},snapshot,min_app_version,latest_app_version,store_url,'C273_C178_LOCAL_SHARED_MATERIAL_COSTS' FROM remote_config_releases WHERE config_version=${before.release.config_version};
DO $$ BEGIN
 IF (SELECT count(*) FROM game_spirit_root_level_templates t WHERE t.level BETWEEN 1 AND 30 AND (t.level=1 AND jsonb_array_length(t.materials)=0 OR t.level>1 AND (t.materials->0->>'quantity')::int=4*(t.level-1)))<>30
 OR (SELECT count(*) FROM game_spirit_root_levels l WHERE l.root_id IN ('metal','wood','water','fire','earth') AND (l.level=1 AND jsonb_array_length(l.materials)=0 OR l.level>1 AND (l.materials->0->>'quantity')::int=4*(l.level-1)))<>150
 OR (SELECT count(*) FROM game_than_luan_levels l WHERE l.level BETWEEN 1 AND 50 AND (l.level=1 AND jsonb_array_length(l.materials)=0 OR l.level>1 AND (l.materials->0->>'quantity')::int=4*(l.level-1)))<>50
 OR (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(desired)}
 OR (SELECT snapshot FROM remote_config_releases WHERE config_version=${version}) IS DISTINCT FROM ${json(before.release.snapshot)}
 THEN RAISE EXCEPTION 'SHARED_MATERIAL_COST_POSTCHECK_FAILED'; END IF;
END $$; COMMIT;`);
const after=read();
assert.equal(after.release.config_version,version);assert.deepEqual(after.release.snapshot,before.release.snapshot);
assert(isDeepStrictEqual(before.roots,after.roots));
assert(after.templates.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level)));
assert(after.root_levels.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level)));
assert(after.law_levels.every(r=>r.level===1?r.materials.length===0:Number(r.materials[0].quantity)===cost(r.level)));
fs.writeFileSync(path.join(backup,'after.json'),JSON.stringify(after,null,2)+'\n');
console.log(JSON.stringify({status:'PASS',target:'local-shared-db',config_version:version,spirit_root_rows:150,law_rows:50,backup}));
