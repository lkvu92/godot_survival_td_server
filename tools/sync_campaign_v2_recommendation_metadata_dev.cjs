// Mark all measured difficulty rows with the model that produced their power.
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),mode=process.argv[2];
assert(['--check','--apply','--verify'].includes(mode)&&process.argv.length===3);
const report=JSON.parse(fs.readFileSync(path.join(root,'docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT_CANONICAL.json'),'utf8'));
const calibrated=JSON.parse(fs.readFileSync(path.join(root,'docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json'),'utf8'));
const calibratedPower=new Map(calibrated.rows.map(r=>[r.stage_id+'|'+r.level_id,r.recommended_power]));
assert.equal(report.rows.length,240);
const name='ttl-data-dev-postgres-1';
const inspect=JSON.parse(cp.execFileSync('docker',['inspect',name],{encoding:'utf8'}))[0];
assert(inspect.State.Running&&inspect.Config.Labels['com.docker.compose.project']==='ttl-data-dev');
const sql=q=>cp.execFileSync('docker',['exec','-i',name,'psql','-X','-U','nakama','-d','nakama','-v','ON_ERROR_STOP=1','-q','-t','-A'],{input:q,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const lit=s=>"'"+String(s).replaceAll("'","''")+"'";
const payload=report.rows.map(r=>({stage_id:r.stage_id,level_id:r.level_id,arc_id:r.arc_id,reference_hero_level:r.measured_hero_level,checkpoint_wave:r.target_wave,power:calibratedPower.get(r.stage_id+'|'+r.level_id)}));
const incoming=`jsonb_to_recordset(${lit(JSON.stringify(payload))}::jsonb) AS r(stage_id text,level_id text,arc_id text,reference_hero_level int,checkpoint_wave int,power int)`;
const expected=`jsonb_build_object('model','godot_framework_v2_full_run_mortal_v1','reference_hero_level',r.reference_hero_level,'clear_rate_target',0.8,'seeds',5,'checkpoint_wave',r.checkpoint_wave,'mode_floor_policy','normal_measured_epic_115pct_legend_125pct_v1')`;
const count=()=>Number(sql(`SELECT count(*) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id WHERE s.arc_id=r.arc_id AND l.recommended_power=r.power AND l.stage_rules->'recommendation'=${expected} AND NOT l.stage_rules ? 'recommendation_status'`));
const matching=count();
if(mode==='--verify'){assert.equal(matching,240);console.log(JSON.stringify({status:'PASS',matching}));process.exit(0);}
if(mode==='--check'||matching===240){console.log(JSON.stringify({status:'PASS',matching,remaining:240-matching}));process.exit(0);}
const release=Number(sql('SELECT max(config_version) FROM remote_config_releases'));
const backupDir=path.join(root,'..','.tmp','campaign-v2-metadata-'+Date.now());fs.mkdirSync(backupDir,{recursive:true});
fs.writeFileSync(path.join(backupDir,'before.json'),sql(`SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id`)+'\n',{flag:'wx'});
sql(`BEGIN; SELECT pg_advisory_xact_lock(143,2); LOCK TABLE game_stage_levels,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $guard$ BEGIN IF (SELECT max(config_version) FROM remote_config_releases)<>${release} THEN RAISE EXCEPTION 'RELEASE_CHANGED'; END IF;
IF (SELECT count(*) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id WHERE s.arc_id=r.arc_id AND l.recommended_power=r.power)<>240 THEN RAISE EXCEPTION 'MEASUREMENT_CHANGED'; END IF; END $guard$;
UPDATE game_stage_levels l SET stage_rules=(COALESCE(l.stage_rules,'{}'::jsonb)-'recommendation_status')||jsonb_build_object('recommendation',${expected}),updated_at=NOW() FROM ${incoming} WHERE l.stage_id=r.stage_id AND l.level_id=r.level_id;
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by) SELECT config_version+1,snapshot,min_app_version,latest_app_version,store_url,'develop:campaign-v2-recommendation-metadata' FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
COMMIT;`);
assert.equal(count(),240);
console.log(JSON.stringify({status:'PASS',matching:240,backup:backupDir,release:release+1}));
