'use strict';
// Pure target-protection tests. Real ecProject admission is separately exercised
// by plan_arc1_modes_local against the loopback database, without mutations.
const assert = require('node:assert/strict');
const {planDraft} = require('../tools/plan_arc1_modes_local.cjs');
const {runtime} = require('../tools/enemy_catalog_db.cjs');
const {inverseChanges} = require('../tools/rehearse_arc1_modes_local.cjs');
const {expectedInstalled,verifyInstalled} = require('../tools/install_arc1_modes_local.cjs');
const authoring = require('../data/c288_arc1_mode_skills.json');
const source = require('../data/c239_arc1_migration.json');
const native = runtime();
const copy = x => structuredClone(x);
const stages = source.stages.map(s => ({id:s.id,arc_id:authoring.arc_id}));
const base = [{skill_id:'existing_basic',level:2,slot:'attack_skill'}];
const before = {
    revision:'91',active_release:'7',movement_floor:280,stage_routes:[...stages,{id:'stage_2_unrelated',arc_id:'other_arc'}],
    metadata:{stages:stages.map(s=>({id:s.id})),framework:{loadout_templates:{existing:{fire:base}}}},
    catalog:[{id:'protected',data:{hp:123}}],visual_set:[],visual_asset:[],skill:[],
    stage_entry:[],
};
for (const [index, species] of Object.keys(authoring.species).entries()) {
    before.stage_entry.push({id:'entry_'+index,active:true,revision:String(10+index),data:{
        stage_id:stages[index].id,enemy_id:species,random_elements:{pool:['fire'],count:1},
        level:10,count:4,interval:0.8,start_delay:2,exp:9,loadout_template_id:'existing',
        difficulty_overrides:{
            normal:{level:10},epic:{level:15,loadout_template_id:'existing'},
            legend:{level:20,skills:copy(base)},
        },
    }});
}
before.stage_entry.push({id:'unrelated',active:true,revision:'11',data:{stage_id:'stage_2_unrelated',enemy_id:'other'}});
before.stage_entry.push({id:'inactive',active:false,revision:'12',data:{stage_id:stages[0].id,enemy_id:'obsolete'}});
const context = {
    ecProject(draft) { return {errors:[],snapshot:{framework:draft.metadata.framework}}; },
    validNativeSkillPayload: (...args) => native.validNativeSkillPayload(...args),
};
const frozen = copy(before), authored = copy(authoring);
const plan = planDraft(before,authoring,context);
assert.deepEqual(before,frozen,'Target snapshot is immutable');
assert.deepEqual(authoring,authored,'Authoring is immutable');
assert.equal(plan.report.entries,6);
assert.equal(plan.report.new_skills,12);
assert.equal(plan.changes.length,18);
for (const change of plan.changes.filter(c=>c.table==='enemy_stage_entries')) {
    const old=before.stage_entry.find(r=>r.id===change.id);
    assert.equal(change.expected_revision,old.revision);
    assert.deepEqual({...change.data,difficulty_overrides:null},{...old.data,difficulty_overrides:null});
    assert.deepEqual(change.data.difficulty_overrides.normal,old.data.difficulty_overrides.normal);
    for (const mode of ['epic','legend']) {
        assert.deepEqual(change.data.difficulty_overrides[mode].skills.slice(0,base.length),base);
        assert.equal(change.data.difficulty_overrides[mode].skills.length,base.length+(mode==='epic'?1:2));
    }
}
assert(!plan.changes.some(c=>['unrelated','inactive'].includes(c.id)));
const installed=expectedInstalled(plan,'8');
verifyInstalled(plan,installed);
assert.equal(installed.revision,'110','Publication revision counts exact reviewed writes plus release');
for(const mutate of [
    x=>x.stage_entry.find(row=>row.id==='unrelated').data.enemy_id='overwritten',
    x=>x.catalog[0].data.hp+=1,
    x=>x.skill[0].data.levels[0].payload.params.damage.coefficient+=1,
    x=>x.revision='111',
    x=>x.active_release='7',
]){
    const changed=copy(installed);mutate(changed);assert.throws(()=>verifyInstalled(plan,changed));
}
const inverse=inverseChanges(plan);
assert.equal(inverse.filter(row=>row.operation==='delete').length,12,'Rollback removes only newly created skills');
assert.equal(inverse.filter(row=>row.operation==='save').length,6,'Rollback restores only changed target entries');
for(const change of inverse){
    const forward=plan.changes.find(row=>row.table===change.table&&row.id===change.id);
    assert.equal(change.expected_revision,String(BigInt(forward.expected_revision)+1n),'Rollback guards the exact post-write row revision');
    if(change.operation==='save')assert.deepEqual(change.data,before.stage_entry.find(row=>row.id===change.id).data);
}
const after=copy(before);
for (const change of plan.changes) {
    const rows=change.table==='enemy_stage_entries'?after.stage_entry:after.skill;
    const index=rows.findIndex(r=>r.id===change.id);
    const row={id:change.id,data:change.data,active:true,revision:'100'};
    if(index<0)rows.push(row);else rows[index]=row;
}
assert.equal(planDraft(after,authoring,context).changes.length,0,'Already installed target is a no-op');
for (const mutate of [
    x=>x.movement_floor=200,
    x=>x.stage_routes.pop() && x.stage_routes.pop(),
    x=>x.metadata.stages.pop(),
    x=>x.stage_entry[0].data.enemy_id='unknown',
    x=>x.stage_entry[0].data.random_elements.pool=['water'],
    x=>x.stage_entry[0].data.difficulty_overrides.epic=null,
    x=>x.metadata.framework.loadout_templates.existing=null,
    x=>x.metadata.framework.loadout_templates.existing.fire.push({skill_id:Object.keys(authoring.skills)[0],level:1}),
]) {
    const invalid=copy(before);mutate(invalid);
    assert.throws(()=>planDraft(invalid,authoring,context));
    assert.deepEqual(before,frozen,'Rejected plan cannot modify target');
}
const collision=copy(after);collision.skill[0].data.display_name='Unexpected operator edit';
assert.throws(()=>planDraft(collision,authoring,context),/Existing C288 skill differs/);
assert.throws(()=>planDraft(before,authoring,{...context,validNativeSkillPayload:()=>false}));
assert.throws(()=>planDraft(before,authoring,{...context,ecProject:()=>({errors:['Invalid target']})}),/Invalid target/);
console.log('PASS C288 target-derived plan: protected fields/other arcs/inactive rows, exact additions, template materialization, row CAS, immutable/idempotent plan and target-drift rejection');
