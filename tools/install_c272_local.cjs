// Targeted local install: preserve every other stage, wave, config and player.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const pg = 'survival_td_local-postgres-1', nk = 'survival_td_local-nakama-1';
const docker = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
for (const name of [pg, nk]) {
  const info = JSON.parse(docker(['inspect', name]))[0];
  assert.equal(info.Config.Labels['com.docker.compose.project'], 'survival_td_local');
  assert(info.State.Running);
  if (name === nk) assert.equal(info.NetworkSettings.Ports['7350/tcp'][0].HostIp, '127.0.0.1');
}
const info = JSON.parse(docker(['inspect', pg]))[0];
const env = Object.fromEntries(info.Config.Env.map(s => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }));
const sql = q => docker(['exec', '-i', pg, 'psql', '-X', '-U', env.POSTGRES_USER, '-d', env.POSTGRES_DB, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'], q);
const id = 'stage_0_admin_performance';
const read = () => JSON.parse(sql(`SELECT json_build_object('stage',(SELECT to_jsonb(s) FROM game_stages s WHERE id='${id}'),'levels',(SELECT jsonb_agg(to_jsonb(l)) FROM game_stage_levels l WHERE stage_id='${id}'),'waves',(SELECT jsonb_agg(to_jsonb(w)) FROM game_stage_waves w WHERE stage_id='${id}'),'arc',(SELECT to_jsonb(a) FROM game_arcs a WHERE id='arc_0'))`));
const before = read();
if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ installed: !!before.stage, target: 'local', stage: id })); process.exit(0); }
const backup = path.resolve(__dirname, '../../tmp/c272-local', String(Date.now()));
fs.mkdirSync(backup, { recursive: true }); fs.writeFileSync(path.join(backup, 'before.json'), JSON.stringify(before, null, 2));
const stage = require('../data/stages.json').find(s => s.id === id);
const quote = s => "'" + String(s).replace(/'/g, "''") + "'";
const stageFields = { id, display_name: stage.display_name, description: stage.description, sort_order: 3, exp_weight: 0, stage_rules: stage.stage_rules };
sql(`BEGIN; SET LOCAL lock_timeout='5s'; LOCK TABLE game_stages,game_stage_levels,game_stage_waves,game_arcs IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
IF NOT EXISTS(SELECT 1 FROM game_stages WHERE id='stage_0_admin_test') THEN RAISE EXCEPTION 'ADMIN_TEMPLATE_MISSING'; END IF;
IF (SELECT to_jsonb(a) FROM game_arcs a WHERE id='arc_0') IS DISTINCT FROM ${quote(JSON.stringify(before.arc))}::jsonb THEN RAISE EXCEPTION 'ARC_CHANGED'; END IF;
IF EXISTS(SELECT 1 FROM game_stages WHERE id='${id}' AND (arc_id<>'arc_0' OR stage_rules->>'benchmark_version' IS DISTINCT FROM '1')) THEN RAISE EXCEPTION 'STAGE_CONFLICT'; END IF;
END $$;
INSERT INTO game_stages SELECT (jsonb_populate_record(NULL::game_stages,to_jsonb(s)||${quote(JSON.stringify(stageFields))}::jsonb)).* FROM game_stages s WHERE s.id='stage_0_admin_test' ON CONFLICT(id) DO NOTHING;
INSERT INTO game_stage_levels SELECT (jsonb_populate_record(NULL::game_stage_levels,to_jsonb(l)||'{"id":"${id}_normal","stage_id":"${id}"}'::jsonb)).* FROM game_stage_levels l WHERE l.stage_id='stage_0_admin_test' AND l.level_id='normal' ON CONFLICT(id) DO NOTHING;
INSERT INTO game_stage_waves(stage_id,wave_index,wave_id,display_name,entries) VALUES('${id}',0,'performance_wave','Performance sandbox','[]'::jsonb) ON CONFLICT(stage_id,wave_index) DO NOTHING;
UPDATE game_arcs SET stage_ids=COALESCE(stage_ids,'[]'::jsonb)||'"${id}"'::jsonb WHERE id='arc_0' AND NOT COALESCE(stage_ids,'[]'::jsonb) ? '${id}'; COMMIT;`);
const after = read();
assert.equal(after.stage.arc_id, 'arc_0'); assert.equal(after.stage.stage_rules.benchmark_version, 1);
assert.equal(after.levels.length, 1); assert.equal(after.levels[0].stamina_cost, 0); assert.equal(after.levels[0].gold_reward, 0); assert.equal(after.levels[0].exp_multiplier, 0);
assert.deepEqual(after.waves[0].entries, []); assert(after.arc.stage_ids.includes(id));
fs.writeFileSync(path.join(backup, 'after.json'), JSON.stringify(after, null, 2));
console.log('PASS C272 targeted local stage install/readback: ' + backup);
