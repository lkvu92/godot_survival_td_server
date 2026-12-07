'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {build}=require('../tools/arc4_mode_skills.cjs');

test('C291 candidate covers every Arc 4 entry without changing Normal loadouts',()=>{
 const {migration,skills,pairs,summary}=build();
 assert.deepEqual(summary,{arc_id:'arc_iron_bastion',stages:10,waves:200,entries:936,skills:12,status:'CANDIDATE_NOT_ADMITTED'});
 for(const stage of migration.stages)for(const wave of stage.waves)for(const entry of wave.entries){
  const pair=pairs[entry.species_id];assert(pair?.epic&&pair?.legend);
  const authored=entry.mode_loadouts??entry.difficulty_loadouts??{};
  if(authored.normal&&authored.epic&&authored.legend){
   assert(!JSON.stringify(authored.normal).includes(pair.epic));
   assert(!JSON.stringify(authored.normal).includes(pair.legend));
  }
 }
 for(const skill of Object.values(skills)){
  const payload=skill.levels[0].payload;
  assert.equal(payload.params.schema_version,4);
  assert.equal(payload.params.arc_id,'arc_iron_bastion');
  assert.equal(payload.params.visual.raw_snapshot,false);
  assert.equal(payload.element,payload.params.damage.coefficient===0?'neutral':'metal');
  assert.equal(payload.params.damage.allow_crit,false);
  assert.equal(payload.params.damage.inherit_basic_effects,false);
 }
});
