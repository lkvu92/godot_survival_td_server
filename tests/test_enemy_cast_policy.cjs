'use strict';
// C295 source/seed validation. No database writes.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const policy=require('../tools/enemy_cast_policy.cjs');
const {runtime}=require('../tools/enemy_catalog_db.cjs');
const root=path.resolve(__dirname,'..');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
function fixture(){
 const atlas=read(path.join(root,'data/creep_boss_skill_atlas.json'));
 const before=read(path.join(__dirname,'fixtures/c295_z04_baseline.json'));
 assert.deepEqual(Object.fromEntries(Object.keys(before).map(k=>[k,atlas.skills[k]])),before,'Z04 must remain unchanged at all levels');
 const native=Object.values(atlas.skills).filter(s=>s.executor==='enemy_cast'),modes=[];
 for(let arc=1;arc<=7;arc++)modes.push(...Object.values(require('../tools/arc'+arc+'_mode_skills.cjs').build().skills));
 const ctx=runtime();
 for(const skill of [...native,...modes])for(const level of skill.levels){
  assert(ctx.validNativeSkillPayload(skill,level.payload),skill.id);
  if(policy.exempt(level.payload))continue;
  const p=level.payload.params?.cast_policy?level.payload.params:level.payload;
  assert.equal(p.cast_policy.warning_seconds,2);
  const again=structuredClone(skill);policy.skill(again);assert.deepEqual(again,skill,'idempotence: '+skill.id);
  for(const mutate of [p=>p.version=9,p=>p.warning_seconds=1.99,p=>p.interrupt_recovery=0,p=>p.cancel_consumes_cooldown=false,p=>p.silence_interrupts='true']){
   const bad=structuredClone(level.payload),target=bad.params?.cast_policy?bad.params:bad;
   mutate(target.cast_policy);assert.equal(ctx.validNativeSkillPayload(skill,bad),false,'invalid policy admitted: '+skill.id);
  }
 }
 return {effects:read(path.join(root,"data/effects.json")),progression:read(path.join(root,'data/progression.json')),enemies:read(path.join(root,'data/enemies.json')),native,modes};
}
if(require.main===module){
 const data=fixture(),args=process.argv.slice(2);
 assert(args.length===0||args.length===2&&args[0]==='--fixture','Usage: test_enemy_cast_policy.cjs [--fixture path]');
 if(args.length)fs.writeFileSync(path.resolve(args[1]),JSON.stringify(data));
 console.log('C295_AUTHORING_PASS native='+data.native.length+' modes='+data.modes.length+' Z04_preserved');
}
module.exports={fixture};
