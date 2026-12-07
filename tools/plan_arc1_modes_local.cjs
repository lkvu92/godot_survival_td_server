'use strict';
// C288 read-only target-derived plan. This tool never executes SQL mutations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const {runtime} = require('./enemy_catalog_db.cjs');
const {validate, additions} = require('./arc1_mode_skills.cjs');
const TABLES = {catalog:'enemy_catalog',visual_set:'enemy_visual_sets',visual_asset:'enemy_visual_assets',skill:'enemy_skill_catalog',stage_entry:'enemy_stage_entries'};
const clone = value => structuredClone(value);
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.entries(item).sort(([a],[b]) => a.localeCompare(b))) : item);

function readLocalDraft() {
    const container = 'ttl-data-dev-postgres-1';
    const target = JSON.parse(cp.execFileSync('docker', ['inspect', container], {encoding:'utf8'}))[0];
    assert(target.State.Running);
    assert(target.NetworkSettings.Ports['5432/tcp'].some(p => p.HostIp === '127.0.0.1' && p.HostPort === '15433'), 'Explicit loopback develop database required');
    const aggregates = Object.entries(TABLES).flatMap(([key, table]) => [
        `'${key}'`, `(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'data',data,'active',active,'revision',revision::TEXT) ORDER BY id),'[]'::jsonb) FROM ${table})`,
    ]);
    // One PostgreSQL statement gives a coherent MVCC snapshot of state and all rows.
    const sql = `SELECT jsonb_build_object('revision',revision::TEXT,'active_release',active_release::TEXT,'metadata',metadata,
        'movement_floor',(SELECT MIN((attributes->>'move_speed')::numeric) FROM game_heroes),
        'stage_routes',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'arc_id',arc_id) ORDER BY id),'[]'::jsonb) FROM game_stages),${aggregates.join(',')}) FROM enemy_catalog_state WHERE id=1;`;
    return JSON.parse(cp.execFileSync('docker', ['exec','-i',container,'sh','-c',
        'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    {input:sql,encoding:'utf8',maxBuffer:120*1024*1024}).trim());
}

function planDraft(before, authoring, context) {
    validate(authoring);
    assert(Number(before.movement_floor)>0,'Target hero movement floor is required');
    for(const skill of Object.values(authoring.skills)) assert(skill.levels[0].payload.params.arena_limits.evade_speed_min <= Number(before.movement_floor)*.7,'Counterplay speed exceeds the target hero floor after 30 percent slow');
    const baseline = context.ecProject(before);
    assert.equal(baseline.errors.length, 0, baseline.errors.slice(0,10).join('\n'));
    // C239 imported metadata may omit arc_id; use target game_stages routing,
    // not an ID-prefix guess or a local migration's route list.
    const stages = (before.stage_routes || before.metadata.stages).filter(s => s.arc_id === authoring.arc_id);
    assert.equal(stages.length, 10, 'Expected ten admitted Arc 1 stages');
    const stageIds = new Set(stages.map(s => s.id));
    assert([...stageIds].every(id => before.metadata.stages.some(s => s.id === id)), 'Target stages must be managed by C259');
    const next = clone(before), changes = [], known = new Set(Object.keys(authoring.skills));
    let created = 0;
    for (const [id,data] of Object.entries(authoring.skills)) {
        const row = next.skill.find(s => s.id === id);
        if (row) {
            assert(row.active && canonical(row.data) === canonical(data), 'Existing C288 skill differs: ' + id);
            continue;
        }
        for (const level of data.levels) assert(context.validNativeSkillPayload(data,level.payload), id);
        next.skill.push({id,data:clone(data),active:true,revision:'0'});
        changes.push({table:'enemy_skill_catalog',id,data:clone(data),active:true,expected_revision:'0',operation:'save'});
        created++;
    }
    const resolve = record => {
        if (record.loadout_template_id) {
            const template = baseline.snapshot.framework.loadout_templates?.[record.loadout_template_id];
            assert(template?.fire, 'Missing target fire template: ' + record.loadout_template_id);
            return clone(template.fire);
        }
        assert(Array.isArray(record.skills), 'Target requires an explicit loadout');
        return clone(record.skills);
    };
    let entries = 0, changed = 0;
    for (const row of next.stage_entry) {
        if (!row.active || !stageIds.has(row.data.stage_id)) continue;
        entries++;
        const old = before.stage_entry.find(e => e.id === row.id);
        const entry = row.data;
        assert(authoring.species[entry.enemy_id], 'Unmapped target species: ' + entry.enemy_id);
        assert.deepEqual(entry.elements || entry.random_elements?.pool,['fire'], 'Target element distribution must remain fire-only');
        assert(resolve(entry).every(ref => !known.has(ref.skill_id)), 'Normal already contains a C288 addition');
        for (const mode of ['epic','legend']) {
            const override = entry.difficulty_overrides?.[mode];
            assert(override, 'Missing difficulty override ' + row.id + ':' + mode);
            const prior = resolve(override);
            override.skills = [...prior.filter(ref => !known.has(ref.skill_id)), ...additions(authoring,entry.enemy_id,mode)];
            delete override.loadout_template_id;
        }
        assert.deepEqual({...entry,difficulty_overrides:null},{...old.data,difficulty_overrides:null}, 'Protected entry/Normal mutation');
        for (const mode of ['epic','legend']) {
            assert.deepEqual({...entry.difficulty_overrides[mode],skills:null,loadout_template_id:null},
                {...old.data.difficulty_overrides[mode],skills:null,loadout_template_id:null}, 'Protected difficulty fields changed');
        }
        if (canonical(entry) !== canonical(old.data)) {
            changed++;
            changes.push({table:'enemy_stage_entries',id:row.id,data:clone(entry),active:row.active,expected_revision:row.revision,operation:'save'});
        }
    }
    assert(entries > 0);
    for (const key of ['catalog','visual_set','visual_asset','metadata']) assert.deepEqual(next[key],before[key], 'Unrelated catalog field changed');
    const projected = context.ecProject(next);
    assert.equal(projected.errors.length, 0, projected.errors.slice(0,10).join('\n'));
    const report = {status:'READ_ONLY_REVIEW_PLAN',revision:before.revision,active_release:before.active_release,
        arc_id:authoring.arc_id,stages:[...stageIds].sort(),entries,new_skills:created,changed_entries:changed,
        normal_preserved:true,other_arcs_preserved:true,
        change_sha256:crypto.createHash('sha256').update(canonical(changes)).digest('hex')};
    return {report,before,changes,snapshot:projected.snapshot};
}

if (require.main === module) {
    assert.equal(process.argv.length,2,'Read-only planner has no apply mode');
    const authoring=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/c288_arc1_mode_skills.json'),'utf8'));
    const plan=planDraft(readLocalDraft(),authoring,runtime());
    const destination=path.resolve(__dirname,'../../tmp/c288-local-plan');
    fs.mkdirSync(destination,{recursive:true});
    fs.writeFileSync(path.join(destination,'plan.json'),JSON.stringify(plan));
    fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(plan.report,null,2)+'\n');
    console.log(JSON.stringify(plan.report));
}
module.exports={readLocalDraft,planDraft};
