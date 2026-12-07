'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
const {build}=require('../tools/arc1_mode_skills.cjs');
const ctx=runtime(),root=path.resolve(__dirname,'..');
for(const name of ['resource_rpc','progression_rpc'])vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),ctx);
const bundle=build(root),fw=structuredClone(require('../data/progression.json').enemy_framework);
Object.assign(fw.skill_atlas,bundle.skills);Object.assign(fw.loadout_templates,bundle.migration.loadout_templates);
const stage=structuredClone(bundle.migration.stages[0]),entry=structuredClone(stage.waves[0].entries[0]);
for(const mode of ['epic','legend']){
    const override=entry.difficulty_overrides[mode];override.skills=structuredClone(fw.loadout_templates[override.loadout_template_id].fire);delete override.loadout_template_id;
    const effective=ctx.ecEffectiveEntry(entry,override);
    assert(!effective.loadout_template_id&&!effective.skills_by_element);
    assert.deepEqual(effective.skills,override.skills);
    assert.equal(ctx.ecValidateEntry(effective,fw,stage),'');
}
assert.equal(ctx.ecEffectiveEntry(entry,{level:99}).loadout_template_id,entry.loadout_template_id,'Level-only override inherits Normal source');
assert.equal(ctx.ecEffectiveEntry({...entry,skills:[{skill_id:'unused'}]},{loadout_template_id:'replacement'}).skills,undefined,'Template override clears inherited direct list');
const mapped=ctx.ecEffectiveEntry(entry,{skills_by_element:{fire:entry.difficulty_overrides.epic.skills}});
assert(!mapped.loadout_template_id&&!mapped.skills&&mapped.skills_by_element.fire.length>0,'Element map replaces the inherited template');
const doc={id:stage.id,arc_id:stage.arc_id,display_name:stage.display_name||'Arc 1',stage_rules:stage.stage_rules,waves:[{id:'wave_one',entries:[entry]}]};
const run='00000000-0000-0000-0000-000000006288';
const frozen=ctx.economyCampaignWaveInputs(doc,fw,'legend',run,'c288-test');
for(const ref of entry.difficulty_overrides.legend.skills)assert(frozen.framework.skill_atlas[ref.skill_id],'Frozen catalog must include the actually selected mode skill: '+ref.skill_id);
assert.deepEqual(JSON.parse(JSON.stringify(ctx.economyCampaignReadWaveInputs(frozen))),JSON.parse(JSON.stringify(frozen)),'Frozen wave block re-admits selected mode skills');
const rules=JSON.parse(JSON.stringify(ctx.campaignDefaults()));rules.element_rates={metal:0,water:0,wood:0,fire:100,earth:0};rules.campaign_arc_order=1;
const designer={id:stage.id,arc_id:stage.arc_id,display_name:'Designer',stage_rules:rules,waves:[{id:'wave_one',display_name:'Wave',entries:[{
    id:'entry_one',species_id:entry.species_id,level:entry.level,count:1,exp:2,interval:1,start_delay:0,boss:false,
    loadout_template_id:entry.loadout_template_id,difficulty_overrides:entry.difficulty_overrides}]}]};
assert.equal(ctx.campaignValidate(designer,fw).length,0);
const resolved=ctx.campaignResolve(designer,fw,'legend',288,'c288-test');
assert(!resolved.stage.waves[0].entries[0].loadout_template_id);
assert.deepEqual(JSON.parse(JSON.stringify(resolved.stage.waves[0].entries[0].skills)),entry.difficulty_overrides.legend.skills,'C269 resolved plan retains the exact explicit Legend list');
const bad=structuredClone(doc);bad.waves[0].entries[0].difficulty_overrides.epic.loadout_template_id=entry.loadout_template_id;
assert.throws(()=>ctx.economyCampaignWaveInputs(bad,fw,'epic',run,'c288-test'),/MATCH_WAVE_INPUTS_INVALID/,'Conflicting explicitly supplied sources are rejected');
console.log('PASS C239 difficulty source replacement: explicit lists/maps/templates, inherited level-only source and C277 frozen native skill inclusion');
