const assert = require("node:assert/strict");
const skills = require("../data/skills.json");
const get = id => skills.find(s => s.id === id);
const stats = id => get(id).levels.map(l => l.stats);

for (const id of ["hero_2_skill_1", "hero_2_skill_3", "hero_4_skill_1"]) {
  assert.doesNotMatch(JSON.stringify(get(id)), /homing/i);
}
for (const id of ["hero_4_skill_4", "hero_5_skill_2"]) {
  assert.doesNotMatch(JSON.stringify(get(id)), /knockback/i);
  assert.ok(stats(id).every(s => s.pull_distance > 0));
}
for (const id of ["hero_3_skill_4", "hero_5_skill_2"]) {
  assert.doesNotMatch(JSON.stringify(get(id)), /shield/i);
}
assert.ok(stats("hero_3_skill_4").every(s => s.recall_move_speed_pct > 0 && s.recall_dodge_bonus > 0));
assert.deepEqual(stats("hero_5_skill_2").map(s => s.final_wave_bonus_pct), [25, 30, 35, 40, 45]);
assert.doesNotMatch(JSON.stringify(get("hero_5_skill_2")), /haste|Move SPD/i);
assert.ok(stats("hero_4_skill_3").every(s => s.shield_pct_per_dart === 0.008));
assert.deepEqual(stats("hero_4_skill_3").map(s => s.max_shield_pct), [0.2, 0.24, 0.28, 0.32, 0.4]);
assert.deepEqual(stats("hero_5_skill_3").map(s => s.range), stats("hero_5_skill_4").map(s => s.target_radius));
console.log("PASS hero skill targeting, pulls and defensive effects");
