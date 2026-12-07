'use strict';
// C293 target-derived, read-only proposal. Publication remains gated by seed.ts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {readLocalDraft} = require('./plan_arc1_modes_local.cjs');
const {runtime} = require('./enemy_catalog_db.cjs');
const {build,variantId} = require('./arc6_mode_skills.cjs');
const {audit} = require('./audit_arc6_modes_target.cjs');
const clone = structuredClone;
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a.localeCompare(b))) : item);
const ref = skill_id => ({skill_id,level:1,slot:'generic_skills'});

function planDraft(before, context, bundle) {
    const baseline = context.ecProject(before);
    const targetAudit = audit(before,baseline,bundle);
    const known = new Set(Object.keys(bundle.skills));
    const target = clone(before);
    const templates = baseline.snapshot.framework.loadout_templates;
    const species = Object.fromEntries(bundle.migration.stages.flatMap(stage => stage.waves.flatMap(wave => wave.entries.map(entry => entry.species_id)))
        .filter((id,index,all) => all.indexOf(id) === index).map(id => [id,{}]));
    const records = JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../output/arc1-7-skill-modes/effects.json'),'utf8')).skills.filter(row => row.arc === 6);
    for (const row of records) species[row.species_id][row.mode] = row.id;
    for (const [id,pair] of Object.entries(species)) assert(pair.epic && pair.legend, 'Missing mode pair: '+id);
    const changes = [];
    let createdSkills=0;
    for (const [id,data] of Object.entries(bundle.skills)) {
        const present=target.skill.find(row => row.id === id);
        if (present) {
            assert(present.active && canonical(present.data) === canonical(data), 'Existing C293 skill differs: '+id);
            continue;
        }
        target.skill.push({id,data:clone(data),active:true,revision:'0'});
        changes.push({table:'enemy_skill_catalog',id,data:clone(data),active:true,expected_revision:'0',operation:'save'});
        createdSkills++;
    }
    const stageIds = new Set(before.stage_routes.filter(stage => stage.arc_id === bundle.migration.arc_id).map(stage => stage.id));
    let changedEntries = 0;
    for (const row of target.stage_entry) {
        if (!row.active || !stageIds.has(row.data.stage_id)) continue;
        const beforeEntry = before.stage_entry.find(item => item.id === row.id).data;
        const entry = row.data;
        const pool = entry.elements || entry.random_elements?.pool;
        assert(Array.isArray(pool) && pool.length, 'Target has no element pool: '+row.id);
        const pair = species[entry.enemy_id];
        assert(pair, 'Unmapped Arc 6 species: '+row.id);
        for (const mode of ['epic','legend']) {
            const override = entry.difficulty_overrides[mode];
            const current = override.loadout_template_id ? templates[override.loadout_template_id]
                : override.skills_by_element || (Array.isArray(override.skills) && pool.length === 1 ? {[pool[0]]:override.skills} : null);
            assert(current && typeof current === 'object' && !Array.isArray(current), 'Elemental mode loadout required: '+row.id+'/'+mode);
            const next = clone(current);
            for (const element of pool) {
                assert(Array.isArray(next[element]), 'Missing target element branch: '+row.id+'/'+mode+'/'+element);
                if(entry.enemy_id==='a6_primordial_wraith'){
                    const parents=next[element].map(ref=>baseline.snapshot.framework.skill_atlas[ref.skill_id]?.levels.find(l=>l.level===ref.level)?.payload.type);
                    assert(parents.includes('wraith_volley')&&parents.includes('wraith_binding'),'Wraith requires exact Liên Xung/Tỏa parents: '+row.id);
                }
                const additions = [pair.epic,...(mode === 'legend' ? [pair.legend] : [])].map(baseId => {
                    const id=variantId(baseId,element,entry.presentation_id);
                    assert(bundle.skills[id],'No fixed-element variant: '+id);
                    assert(bundle.skills[id].element==='neutral'||bundle.skills[id].element===element,'Element mismatch: '+id);
                    return ref(id);
                });
                const existing=next[element].filter(item => known.has(item.skill_id));
                if (existing.length) {
                    assert.deepEqual(existing,additions,'Partial or different C293 mode loadout: '+row.id+'/'+mode+'/'+element);
                    assert.deepEqual(next[element].slice(-additions.length),additions,'C293 skills must be at the end: '+row.id+'/'+mode+'/'+element);
                } else next[element] = [...next[element],...additions];
            }
            delete override.loadout_template_id;
            delete override.skills;
            override.skills_by_element = next;
        }
        assert.deepEqual({...entry,difficulty_overrides:null}, {...beforeEntry,difficulty_overrides:null}, 'Normal/protected entry changed');
        for (const mode of ['epic','legend']) {
            const oldMode=beforeEntry.difficulty_overrides[mode],newMode=entry.difficulty_overrides[mode];
            assert.deepEqual({...newMode,skills:null,skills_by_element:null,loadout_template_id:null},
                {...oldMode,skills:null,skills_by_element:null,loadout_template_id:null}, 'Protected mode changed');
        }
        if (canonical(entry) !== canonical(beforeEntry)) {
            changedEntries++;
            changes.push({table:'enemy_stage_entries',id:row.id,data:clone(entry),active:row.active,expected_revision:row.revision,operation:'save'});
        }
    }
    assert(changedEntries===0 || changedEntries===targetAudit.entries,'Partial C293 stage installation');
    assert(createdSkills===0 || createdSkills===Object.keys(bundle.skills).length,'Partial C293 skill installation');
    for (const key of ['catalog','visual_set','visual_asset','metadata']) assert.deepEqual(target[key],before[key], 'Unrelated catalog changed: '+key);
    const installed=createdSkills===0&&changedEntries===0;
    const report={status:installed?'READ_ONLY_ACTIVE_LOCAL_NOOP':'READ_ONLY_CANDIDATE_PLAN',revision:before.revision,active_release:before.active_release,
        arc_id:bundle.migration.arc_id,stages:[...stageIds].sort(),entries:targetAudit.entries,new_skills:createdSkills,
        changed_entries:changedEntries,normal_preserved:true,other_arcs_preserved:true,
        change_sha256:crypto.createHash('sha256').update(canonical(changes)).digest('hex'),
        publication_ready:false,reason:installed?'C293 already installed; no further publication changes':'Review the exact plan, technical gates and CAS before publication'};
    return {report,before,changes};
}
function main() {
    assert.equal(process.argv.length,2,'Read-only planner accepts no apply arguments');
    const plan=planDraft(readLocalDraft(),runtime(),build());
    const destination=path.resolve(__dirname,'../../tmp/c293-local-plan');
    fs.mkdirSync(destination,{recursive:true});
    fs.writeFileSync(path.join(destination,'plan.json'),JSON.stringify(plan));
    fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(plan.report,null,2)+'\n');
    console.log(JSON.stringify(plan.report));
}
if (require.main === module) main();
module.exports={planDraft};
