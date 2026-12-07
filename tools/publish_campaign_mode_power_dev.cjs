// Apply reviewed mode floors to Develop DB with a guarded transaction.
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),mode=process.argv[2];
assert(['--check','--apply','--verify'].includes(mode)&&process.argv.length===3);
const report=JSON.parse(fs.readFileSync(path.join(root,'docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json'),'utf8'));
assert.equal(report.rows.length,240);
const name='ttl-data-dev-postgres-1';
const inspect=JSON.parse(cp.execFileSync('docker',['inspect',name],{encoding:'utf8'}))[0];
assert(inspect.State.Running&&inspect.Config.Labels['com.docker.compose.project']==='ttl-data-dev');
const sql=q=>cp.execFileSync('docker',['exec','-i',name,'psql','-X','-U','nakama','-d','nakama','-v','ON_ERROR_STOP=1','-q','-t','-A'],{input:q,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const lit=s=>"'"+String(s).replaceAll("'","''")+"'";
const payload=report.rows.map(r=>({stage_id:r.stage_id,level_id:r.level_id,arc_id:r.arc_id,measured_power:r.measured_power,recommended_power:r.recommended_power}));
const incoming=`jsonb_to_recordset(${lit(JSON.stringify(payload))}::jsonb) AS r(stage_id text,level_id text,arc_id text,measured_power int,recommended_power int)`;
const current=()=>JSON.parse(sql(`SELECT COALESCE(jsonb_agg(jsonb_build_object('stage_id',r.stage_id,'level_id',r.level_id,'arc_id',s.arc_id,'power',l.recommended_power) ORDER BY r.stage_id,r.level_id),'[]'::jsonb) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id`));
const rows=current();assert.equal(rows.length,240);
const byKey=new Map(payload.map(r=>[r.stage_id+'|'+r.level_id,r]));
const state=rows.map(r=>{const v=byKey.get(r.stage_id+'|'+r.level_id);assert.equal(r.arc_id,v.arc_id);return r.power===v.recommended_power?'done':r.power===v.measured_power?'ready':'drift';});
assert(!state.includes('drift'),'Develop DB differs from measured/calibrated values');
if(mode==='--verify'){assert(state.every(s=>s==='done'));console.log(JSON.stringify({status:'PASS',rows:240}));process.exit(0);}
if(mode==='--check'||state.every(s=>s==='done')){console.log(JSON.stringify({status:'PASS',changed:state.filter(s=>s==='ready').length}));process.exit(0);}
const release=Number(sql('SELECT max(config_version) FROM remote_config_releases'));
const backupDir=path.join(root,'..','.tmp','campaign-mode-power-'+Date.now());fs.mkdirSync(backupDir,{recursive:true});
fs.writeFileSync(path.join(backupDir,'before.json'),sql(`SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id`)+'\n',{flag:'wx'});
sql(`BEGIN; SELECT pg_advisory_xact_lock(143,2); LOCK TABLE game_stage_levels,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $guard$ BEGIN IF (SELECT max(config_version) FROM remote_config_releases)<>${release} THEN RAISE EXCEPTION 'RELEASE_CHANGED'; END IF;
IF (SELECT count(*) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id WHERE s.arc_id=r.arc_id AND l.recommended_power IN (r.measured_power,r.recommended_power))<>240 THEN RAISE EXCEPTION 'POWER_CHANGED'; END IF; END $guard$;
UPDATE game_stage_levels l SET recommended_power=r.recommended_power,stage_rules=jsonb_set(l.stage_rules,'{recommendation,mode_floor_policy}',to_jsonb('normal_measured_epic_115pct_legend_125pct_v1'::text),true),updated_at=NOW() FROM ${incoming} WHERE l.stage_id=r.stage_id AND l.level_id=r.level_id AND (l.recommended_power IS DISTINCT FROM r.recommended_power OR l.stage_rules#>>'{recommendation,mode_floor_policy}' IS DISTINCT FROM 'normal_measured_epic_115pct_legend_125pct_v1');
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by) SELECT config_version+1,snapshot,min_app_version,latest_app_version,store_url,'develop:campaign-mode-power-v1' FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
COMMIT;`);
assert(current().every(r=>r.power===byKey.get(r.stage_id+'|'+r.level_id).recommended_power));
console.log(JSON.stringify({status:'PASS',rows:240,changed:state.filter(s=>s==='ready').length,release:release+1,backup:backupDir}));
