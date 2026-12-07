'use strict';
// C293 read-only target audit. It never creates or publishes catalog rows.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {readLocalDraft} = require('./plan_arc1_modes_local.cjs');
const {runtime} = require('./enemy_catalog_db.cjs');
const {build} = require('./arc6_mode_skills.cjs');

function audit(before, projected, bundle) {
    assert.equal(projected.errors.length, 0, projected.errors.slice(0, 10).join('\n'));
    const routeIds = new Set(before.stage_routes.filter(row => row.arc_id === bundle.migration.arc_id).map(row => row.id));
    assert.equal(routeIds.size, 10, 'Arc 6 must have ten target stages');
    const rows = before.stage_entry.filter(row => row.active && routeIds.has(row.data.stage_id));
    assert.equal(rows.length, 2546, 'Arc 6 target entry count differs from reviewed source');
    const source = new Map();
    for (const stage of bundle.migration.stages) for (const [waveIndex,wave] of stage.waves.entries()) for (const [entryIndex,entry] of wave.entries.entries())
        source.set([stage.id, waveIndex, entryIndex].join('/'), entry);
    const templates = projected.snapshot.framework.loadout_templates;
    const modes = {normal:0, epic:0, legend:0};
    const targetIds = new Set();
    for (const row of rows) {
        const entry = row.data;
        const key = [entry.stage_id, entry.wave_index, entry.entry_index].join('/');
        const expected = source.get(key);
        assert(expected, 'Unknown target Arc 6 entry: ' + key);
        const {stage_id,wave_index,entry_index,enemy_id,...targetFields} = entry;
        // Target levels may have been tuned separately from the canonical migration.
        // Preserve the target value; do not silently restore a seed level.
        assert(Number.isSafeInteger(targetFields.level)&&targetFields.level>=1&&targetFields.level<=200,'Invalid target level: '+key);
        assert.deepEqual({...targetFields,species_id:enemy_id,level:null,difficulty_overrides:null}, {...expected,level:null,difficulty_overrides:null}, 'Protected target entry differs: ' + key);
        for (const mode of ['epic','legend']) {
            const target = entry.difficulty_overrides?.[mode], design = expected.difficulty_overrides[mode];
            assert(target && design, 'Missing target mode: ' + key + '/' + mode);
            assert(Number.isSafeInteger(target.level)&&target.level>=1&&target.level<=200,'Invalid target mode level: '+key+'/'+mode);
            assert.deepEqual({...target,level:null,skills:null,skills_by_element:null,loadout_template_id:null}, {...design,level:null,skills:null,skills_by_element:null,loadout_template_id:null}, 'Protected mode differs: ' + key + '/' + mode);
            assert(target.loadout_template_id ? templates[target.loadout_template_id] : target.skills_by_element || Array.isArray(target.skills), 'Unresolved target mode loadout: ' + key + '/' + mode);
            modes[mode]++;
        }
        assert(entry.loadout_template_id ? templates[entry.loadout_template_id] : Array.isArray(entry.skills), 'Unresolved Normal loadout: ' + key);
        modes.normal++;
        targetIds.add(key);
    }
    assert.equal(targetIds.size, source.size, 'Target/source identity mismatch');
    let installedSkills=0;
    for (const id of Object.keys(bundle.skills)) {
        const existing = before.skill.find(row => row.id === id && row.active);
        if (existing) {
            assert.deepEqual(existing.data,bundle.skills[id], 'Existing C293 skill differs: ' + id);
            installedSkills++;
        }
    }
    const identities = [...targetIds].sort();
    return {status:'TARGET_AUDIT_PASS_READ_ONLY',revision:before.revision,active_release:before.active_release,
        arc_id:bundle.migration.arc_id,stages:routeIds.size,entries:rows.length,modes,candidate_skills:Object.keys(bundle.skills).length,installed_skills:installedSkills,
        entry_identity_sha256:crypto.createHash('sha256').update(JSON.stringify(identities)).digest('hex'),
        publication_ready:false,reason:installedSkills===12?'C293 is installed on the local release; audit is read-only':'Review C293 runtime and VFX gates before publication'};
}
function main() {
    assert.equal(process.argv.length, 2, 'This audit accepts no apply arguments');
    const before = readLocalDraft();
    const report = audit(before, runtime().ecProject(before), build());
    const file = path.resolve(__dirname, '../../tmp/c293-target-audit.json');
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
}
if (require.main === module) main();
module.exports = {audit};
