const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const skills=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/skills.json'),'utf8'));
const skill=id=>skills.find(s=>s.id===`hero_4_skill_${id}`);
const first=skill(1),second=skill(2),fourth=skill(4);
// The live stacked-poison contract supersedes revision 1.3. See client/docs/heroes/HERO_4.md.
assert.deepEqual(first.levels.map(l=>l.effects.find(e=>e.id==='poison').dps_pct),[10,10,10,10,10]);
assert(first.levels.every(l=>l.effects.find(e=>e.id==='poison').poison_stack_limit===15 &&
  l.effects.find(e=>e.id==='poison').chance===1));
assert.deepEqual(first.levels.map(l=>l.effects.find(e=>e.id==='poison').duration),[3,3,3,3,3]);
assert.deepEqual(first.levels.map(l=>l.stats.damage_pct),[55,62.5,70,77.5,85]);
first.levels.forEach(l=>{
 const poison=l.effects.find(e=>e.id==='poison'),slow=l.effects.find(e=>e.id==='slow');
 const percent=Number((slow.slow_percent*100).toFixed(6));
 assert(l.description_rows.includes(`Each hit adds one poison stack (${poison.dps_pct}% skill power/s, ${poison.duration}s, max ${poison.poison_stack_limit}) | Slow ${percent}% (${slow.duration}s)`));
});
// C316 replaced the boomerang with Phantom Crossbow.
assert.equal(second.skill_type,'hero_4_phantom_crossbow');
assert.deepEqual(second.levels.map(l=>l.stats.vfx_scale),[.28,.28,.28,.28,.28]);
assert.deepEqual(second.levels.map(l=>l.stats.arrow_count),[10,12,14,16,20]);
assert.deepEqual(second.levels.map(l=>l.stats.radius),[24,24,24,24,24]);
assert(second.levels.every(l=>l.stats.pierce===1 && l.stats.repeat_hit_multiplier===.4));
assert.equal(fourth.createria_unlock.level,1);
assert.equal(fourth.hero_level_unlock,30);
console.log('PASS Hero 4: stacked poison and description, skill power curve, C316 crossbow hitboxes/piercing and distinct unlocks');
