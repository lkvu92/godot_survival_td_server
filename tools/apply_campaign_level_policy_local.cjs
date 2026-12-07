/* Guarded Arc 1-8 level-only update for the loopback develop catalog. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const actor = 'operator:c239-campaign-level-policy';
const apply = process.argv.includes('--apply');
const expectedRevision = (process.argv.find(arg => arg.startsWith('--expected-revision=')) || '').split('=')[1];
const docker = (args, input) => cp.execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 160 * 1024 * 1024 });
const target = JSON.parse(docker(['inspect', container]))[0];
assert(target.State.Running && target.NetworkSettings.Ports['5432/tcp'].some(port => port.HostIp === '127.0.0.1' && port.HostPort === '15433'));
const run = sql => docker(['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], sql);
const query = sql => JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`).trim());
const json = value => literal(JSON.stringify(value)) + '::jsonb';
const source = name => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data', name + '.json'), 'utf8'));

const targets = new Map();
const arcTargets = new Map();
for (let order = 1; order <= 8; order++) {
    const authored = source(order === 8 ? 'c287_ma_uyen_authoring' : `c239_arc${order}_migration`);
    const arcId = order === 8 ? authored.arc.id : authored.arc_id;
    const bounds = order === 8 ? [authored.arc.level_min, authored.arc.level_max] : (() => {
        const arc = source('arcs').find(row => row.id === arcId);
        return [arc.level_min, arc.level_max];
    })();
    arcTargets.set(arcId, bounds);
    for (const stage of authored.stages) {
        const entries = new Map();
        for (const [wi, wave] of stage.waves.entries()) for (const [ei, entry] of wave.entries.entries()) {
            entries.set(`${wi}:${ei}`, [entry.level, entry.difficulty_overrides.epic.level, entry.difficulty_overrides.legend.level]);
        }
        targets.set(stage.id, { level: stage.level, required: stage.stage_rules.required_user_level, entries });
    }
}
assert.equal(targets.size, 80);
const ctx = runtime();
const db = { sqlQuery(sql, args = []) { return query(sql.replace(/\$(\d+)/g, (token, i) => literal(args[Number(i) - 1]))); } };
const draft = ctx.ecRead(db);
const beforeProjection = ctx.ecProject(draft);
assert.deepEqual(Array.from(beforeProjection.errors), []);
const next = structuredClone(draft);
let matchedEntries = 0;
const changes = [];
for (const row of next.stage_entry) {
    if (!row.active || !targets.has(row.data?.stage_id)) continue;
    const targetEntry = targets.get(row.data.stage_id).entries.get(`${row.data.wave_index}:${row.data.entry_index}`);
    assert(targetEntry, row.id);
    matchedEntries++;
    const overrides = row.data.difficulty_overrides;
    if (row.data.level === targetEntry[0] && overrides.epic.level === targetEntry[1] && overrides.legend.level === targetEntry[2]) continue;
    row.data.level = targetEntry[0];
    overrides.epic.level = targetEntry[1];
    overrides.legend.level = targetEntry[2];
    changes.push({ table: 'enemy_stage_entries', id: row.id, data: row.data, active: true, expected_revision: row.revision, operation: 'save' });
}
assert.equal(matchedEntries, [...targets.values()].reduce((sum, stage) => sum + stage.entries.size, 0));
let matchedStages = 0;
for (const row of next.metadata.stages) {
    const targetStage = targets.get(row.id);
    if (!targetStage) continue;
    row.stage_rules.required_user_level = targetStage.required;
    matchedStages++;
}
assert.equal(matchedStages, 80);
const projection = ctx.ecProject(next);
assert.deepEqual(Array.from(projection.errors), []);
const beforeStages = query("SELECT id,arc_id,level,stage_rules FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order BETWEEN 1 AND 8) ORDER BY id");
const beforeArcs = query('SELECT id,level_min,level_max FROM game_arcs WHERE sort_order BETWEEN 1 AND 8 ORDER BY id');
assert.equal(beforeStages.length, 80);
assert.equal(beforeArcs.length, 8);
for (const stage of beforeStages) assert(targets.has(stage.id) && arcTargets.has(stage.arc_id));
const stagePatch = beforeStages.map(row => ({ id: row.id, level: targets.get(row.id).level, required: targets.get(row.id).required }));
const arcPatch = beforeArcs.map(row => ({ id: row.id, level_min: arcTargets.get(row.id)[0], level_max: arcTargets.get(row.id)[1] }));
const report = { revision_before: draft.revision, active_release_before: draft.active_release, arcs: 8, stages: 80,
    matched_entries: matchedEntries, updated_entries: changes.length, validation_errors: projection.errors.length, dry_run: !apply };
if (!apply) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
assert.equal(expectedRevision, draft.revision, 'Draft revision changed since review');
const backupDir = path.resolve(__dirname, '../../tmp/c239-level-policy-local', String(Date.now()));
fs.mkdirSync(backupDir, { recursive: true });
fs.writeFileSync(path.join(backupDir, 'before.json'), JSON.stringify({ draft, stages: beforeStages, arcs: beforeArcs, active_snapshot: beforeProjection.snapshot }));
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='300s';
LOCK TABLE game_arcs,game_stages,game_stage_waves,enemy_catalog_state,enemy_stage_entries IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN IF (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM (SELECT id,arc_id,level,stage_rules FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order BETWEEN 1 AND 8)) s) IS DISTINCT FROM ${json(beforeStages)} OR (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM (SELECT id,level_min,level_max FROM game_arcs WHERE sort_order BETWEEN 1 AND 8) a) IS DISTINCT FROM ${json(beforeArcs)} OR (SELECT revision FROM enemy_catalog_state WHERE id=1) <> ${Number(expectedRevision)} THEN RAISE EXCEPTION 'CAMPAIGN_LEVEL_POLICY_CONCURRENT_CHANGE'; END IF; END $$;
SELECT enemy_catalog_batch(${json(changes)},${Number(expectedRevision)},${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${json(next.metadata)} WHERE id=1;
UPDATE game_arcs a SET level_min=p.level_min,level_max=p.level_max FROM jsonb_to_recordset(${json(arcPatch)}) AS p(id text,level_min int,level_max int) WHERE a.id=p.id;
UPDATE game_stages s SET level=p.level,stage_rules=jsonb_set(COALESCE(s.stage_rules,'{}'::jsonb),'{required_user_level}',to_jsonb(p.required),true),updated_at=NOW() FROM jsonb_to_recordset(${json(stagePatch)}) AS p(id text,level int,required int) WHERE s.id=p.id;
SELECT enemy_catalog_publish(${json(projection.snapshot)},(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'Arc 1-8 campaign level ranges, Epic +1, Legend +2');
DO $$ BEGIN IF EXISTS(SELECT 1 FROM jsonb_to_recordset(${json(stagePatch)}) AS p(id text,level int,required int) JOIN game_stages s ON s.id=p.id WHERE s.level<>p.level OR (s.stage_rules->>'required_user_level')::int<>p.required) THEN RAISE EXCEPTION 'CAMPAIGN_LEVEL_POLICY_READBACK'; END IF; END $$;
COMMIT;`;
run(sql);
const after = ctx.ecRead(db);
assert.deepEqual(Array.from(ctx.ecProject(after).errors), []);
fs.writeFileSync(path.join(backupDir, 'after.json'), JSON.stringify({ revision: after.revision, active_release: after.active_release, stage_levels: query("SELECT id,level,stage_rules->>'required_user_level' AS required FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order BETWEEN 1 AND 8) ORDER BY id") }));
console.log(JSON.stringify({ ...report, dry_run: false, revision_after: after.revision, active_release_after: after.active_release, backup: backupDir, readback: 'PASS' }, null, 2));
