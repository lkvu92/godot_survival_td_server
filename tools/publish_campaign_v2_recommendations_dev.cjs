// Transactional Develop DB migration: canonical Arc 1 ID and 240 measured powers.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const report = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT_CANONICAL.json'), 'utf8'));
const calibrated = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json'), 'utf8'));
const finalPower = new Map(calibrated.rows.map(r => [`${r.stage_id}|${r.level_id}`, r.recommended_power]));
const mode = process.argv[2];
assert(['--check', '--apply', '--verify'].includes(mode) && process.argv.length === 3);
assert.equal(report.status, 'COMPLETE');
assert.equal(report.rows.length, 240);
assert.equal(new Set(report.rows.map(r => `${r.stage_id}|${r.level_id}`)).size, 240);
assert(report.rows.every(r => r.status === 'PASS' && Number.isSafeInteger(r.measured_power) && r.measured_power > 0));
const container = 'ttl-data-dev-postgres-1';
const inspect = JSON.parse(cp.execFileSync('docker', ['inspect', container], {encoding:'utf8'}))[0];
assert(inspect.State.Running && inspect.Config.Labels['com.docker.compose.project'] === 'ttl-data-dev');
const env = Object.fromEntries(inspect.Config.Env.map(s => {const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
assert.equal(env.POSTGRES_DB, 'nakama');
assert.equal(env.POSTGRES_USER, 'nakama');
const sql = q => cp.execFileSync('docker', ['exec','-i',container,'psql','-X','-U','nakama','-d','nakama','-v','ON_ERROR_STOP=1','-q','-t','-A'],
  {input:q,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const lit = s => "'" + String(s).replaceAll("'", "''") + "'";
const payload = report.rows.map(r => ({stage_id:r.stage_id,level_id:r.level_id,arc_id:r.arc_id,old_power:r.old_recommended_power,power:r.measured_power}));
const incoming = `jsonb_to_recordset(${lit(JSON.stringify(payload))}::jsonb) AS r(stage_id text,level_id text,arc_id text,old_power int,power int)`;
const query = `SELECT COALESCE(jsonb_agg(jsonb_build_object('stage_id',r.stage_id,'level_id',r.level_id,'arc_id',s.arc_id,'power',l.recommended_power) ORDER BY r.stage_id,r.level_id),'[]'::jsonb)
 FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id`;
const current = JSON.parse(sql(query));
assert.equal(current.length, 240, 'Missing stage levels in Develop DB');
const target = new Map(payload.map(r => [`${r.stage_id}|${r.level_id}`, r]));
const before = current.every(r => {const v=target.get(`${r.stage_id}|${r.level_id}`);return r.power===v.old_power && r.arc_id===(v.arc_id==='arc_flame_frontier'?'arc_2':v.arc_id);});
const after = current.every(r => {const v=target.get(`${r.stage_id}|${r.level_id}`);return r.power===v.power && r.arc_id===v.arc_id;});
const final = current.every(r => {const v=target.get(`${r.stage_id}|${r.level_id}`);return r.power===finalPower.get(`${r.stage_id}|${r.level_id}`) && r.arc_id===v.arc_id;});
const arcOld = Number(sql("SELECT count(*) FROM game_arcs WHERE id='arc_2'"));
const arcNew = Number(sql("SELECT count(*) FROM game_arcs WHERE id='arc_flame_frontier'"));
const profiles = Number(sql("SELECT count(*) FROM storage WHERE collection='player_profiles' AND value->'unlocked_arcs' ? 'arc_2'"));
const release = Number(sql('SELECT max(config_version) FROM remote_config_releases'));
if (mode === '--verify') {
  assert((after || final) && arcOld===0 && arcNew===1 && profiles===0, 'Readback mismatch');
  console.log(JSON.stringify({status:'PASS',rows:240,arc1_id:'arc_flame_frontier',profiles_migrated:true,release}));
  process.exit(0);
}
if (mode === '--check' || after || final) {
  assert(before || after || final, 'Develop DB differs from measured source');
  console.log(JSON.stringify({status:'PASS',mode:before?'READY':final?'MODE_CALIBRATED':'ALREADY_APPLIED',rows:240,profiles,release}));
  process.exit(0);
}
assert(before && arcOld===1 && arcNew===0, 'Develop DB changed since measurement');
const backupDir = path.join(root,'..','.tmp','campaign-v2-publish-'+Date.now());
fs.mkdirSync(backupDir,{recursive:true});
const backup = sql("SELECT jsonb_build_object('arcs',(SELECT jsonb_agg(to_jsonb(a)) FROM game_arcs a WHERE id='arc_2'),'stages',(SELECT jsonb_agg(to_jsonb(s)) FROM game_stages s WHERE arc_id='arc_2'),'levels',(SELECT jsonb_agg(to_jsonb(l)) FROM game_stage_levels l WHERE stage_id IN (SELECT id FROM game_stages WHERE sort_order BETWEEN 1 AND 10 AND arc_id='arc_2')),'profiles',(SELECT jsonb_agg(to_jsonb(p)) FROM storage p WHERE collection='player_profiles' AND value->'unlocked_arcs' ? 'arc_2'),'release',(SELECT to_jsonb(r) FROM remote_config_releases r ORDER BY config_version DESC LIMIT 1))");
fs.writeFileSync(path.join(backupDir,'before.json'),backup+'\n',{flag:'wx'});
const update = `UPDATE game_stage_levels l SET recommended_power=r.power,updated_at=NOW() FROM ${incoming} WHERE l.stage_id=r.stage_id AND l.level_id=r.level_id`;
const migration = `BEGIN;
SELECT pg_advisory_xact_lock(143,2);
LOCK TABLE game_arcs,game_stages,game_stage_levels,storage,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $guard$ BEGIN
 IF (SELECT count(*) FROM game_arcs WHERE id='arc_2')<>1 OR (SELECT count(*) FROM game_arcs WHERE id='arc_flame_frontier')<>0 THEN RAISE EXCEPTION 'ARC_ID_CHANGED'; END IF;
 IF (SELECT max(config_version) FROM remote_config_releases)<>${release} THEN RAISE EXCEPTION 'RELEASE_CHANGED'; END IF;
 IF (SELECT count(*) FROM ${incoming} JOIN game_stage_levels l ON l.stage_id=r.stage_id AND l.level_id=r.level_id JOIN game_stages s ON s.id=l.stage_id WHERE l.recommended_power=r.old_power AND s.arc_id=CASE WHEN r.arc_id='arc_flame_frontier' THEN 'arc_2' ELSE r.arc_id END)<>240 THEN RAISE EXCEPTION 'POWER_OR_MEMBERSHIP_CHANGED'; END IF;
END $guard$;
UPDATE game_arcs SET id='arc_flame_frontier' WHERE id='arc_2';
UPDATE game_stages SET arc_id='arc_flame_frontier',updated_at=NOW() WHERE arc_id='arc_2';
${update};
WITH rewritten AS (SELECT collection,key,user_id,jsonb_set(value,'{unlocked_arcs}',(SELECT jsonb_agg(CASE WHEN x='arc_2' THEN '"arc_flame_frontier"'::jsonb ELSE to_jsonb(x) END ORDER BY ord) FROM jsonb_array_elements_text(value->'unlocked_arcs') WITH ORDINALITY AS a(x,ord))) AS new_value FROM storage WHERE collection='player_profiles' AND value->'unlocked_arcs' ? 'arc_2')
UPDATE storage s SET value=w.new_value,version=md5(w.new_value::text),update_time=NOW() FROM rewritten w WHERE s.collection=w.collection AND s.key=w.key AND s.user_id=w.user_id;
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
SELECT config_version+1,snapshot,min_app_version,latest_app_version,store_url,'develop:campaign-v2-power-arc1-id' FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
COMMIT;`;
sql(migration);
const readback = JSON.parse(sql(query));
assert(readback.every(r => {const v=target.get(`${r.stage_id}|${r.level_id}`);return r.power===v.power && r.arc_id===v.arc_id;}));
assert.equal(Number(sql("SELECT count(*) FROM storage WHERE collection='player_profiles' AND value->'unlocked_arcs' ? 'arc_2'")),0);
console.log(JSON.stringify({status:'PASS',rows:240,profiles,backup:backupDir,release:release+1}));
