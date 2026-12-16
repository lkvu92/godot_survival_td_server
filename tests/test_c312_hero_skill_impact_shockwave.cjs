const fs = require('fs');
const path = require('path');
const assert = require('assert');

const skills = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/skills.json'), 'utf8'));
const index = Object.fromEntries(skills.map(s => [s.id, s]));

// 1. All 20 hero skills exist with 5 levels and complete dual descriptions (C001 / C162 / C312)
for (let h = 1; h <= 5; h++) {
  for (let s = 1; s <= 4; s++) {
    const id = `hero_${h}_skill_${s}`;
    const skill = index[id];
    assert(skill, `Missing hero skill: ${id}`);
    assert.equal(skill.levels.length, 5, `${id} must define 5 levels`);
    assert(typeof skill.description === 'string' && skill.description.trim().length > 0, `${id} missing machine description`);
    assert(typeof skill.ui_description === 'string' && skill.ui_description.trim().length > 0, `${id} missing UI description`);
    for (const lv of skill.levels) {
      assert(Array.isArray(lv.description_rows) && lv.description_rows.length >= 1 && lv.description_rows.length <= 6, `${id} L${lv.level} description_rows out of [1..6]`);
      assert(Array.isArray(lv.ui_description_rows) && lv.ui_description_rows.length >= 1 && lv.ui_description_rows.length <= 4, `${id} L${lv.level} ui_description_rows out of [1..4]`);
    }
  }
}

// 2. Hero 1 S1 & S2 upgraded 9-frame 3x3 sheets + Option 2 AoE & Light Knockback
assert.deepEqual(
  index.hero_1_skill_1.vfx_frames,
  Array.from({ length: 9 }, (_, i) => `hero_1_skill1_v2_frame_${i}`),
  'Hero 1 Skill 1 uses 9-frame hero_1_skill1_v2 sheet'
);
assert.deepEqual(
  index.hero_1_skill_2.vfx_frames,
  Array.from({ length: 9 }, (_, i) => `hero_1_skill2_v2_frame_${i}`),
  'Hero 1 Skill 2 uses 9-frame hero_1_skill2_v2 sheet'
);
assert.deepEqual(index.hero_1_skill_2.levels.map(l => l.stats.radius), [125, 145, 165, 185, 205]);
assert.deepEqual(index.hero_1_skill_2.levels.map(l => l.stats.knockback_distance), [40, 45, 50, 55, 60]);
assert.deepEqual(index.hero_1_skill_2.levels.map(l => l.stats.flank_bolts), [0, 1, 2, 3, 4]);

// 3. Hero 1 S3 Ice Domain Option 2 radius + opening frost wave knockback
assert.deepEqual(
  index.hero_1_skill_3.vfx_frames,
  ['hero_1_skill4_beam', 'hero_1_skill4_trail', 'hero_1_skill4_seal', 'hero_1_skill4_domain'],
  'Hero 1 Skill 3 preserves its 4 domain visual layer keys'
);
assert.deepEqual(index.hero_1_skill_3.levels.map(l => l.stats.domain_radius), [270, 295, 325, 355, 385]);
assert.deepEqual(index.hero_1_skill_3.levels.map(l => l.stats.knockback_distance), [55, 60, 65, 70, 75]);

// 4. Hero 2 S4 Triangle Volley Option 2 radius, telegraph_radius & convergence knockback
assert.equal(index.hero_2_skill_4.telegraph_vfx_frames.length, 9);
assert.deepEqual(index.hero_2_skill_4.levels.map(l => l.stats.radius), [125, 138, 151, 165, 178]);
assert.deepEqual(index.hero_2_skill_4.levels.map(l => l.stats.telegraph_radius), [135, 135, 135, 135, 135]);
assert.deepEqual(index.hero_2_skill_4.levels.map(l => l.stats.knockback_distance), [55, 60, 65, 70, 75]);

// 5. Hero 3 S3 Finisher Option 2 radius & knockback
assert.deepEqual(index.hero_3_skill_3.levels.map(l => l.stats.final_radius), [85, 95, 105, 115, 125]);
assert.deepEqual(index.hero_3_skill_3.levels.map(l => l.effects[0].distance), [65, 72, 80, 88, 96]);

// 6. Hero 4 S4 Poison Vortex Option 2 radius, needle_range & eruption knockback
assert.deepEqual(
  index.hero_4_skill_4.needle_vfx_frames,
  Array.from({ length: 9 }, (_, i) => `hero_4_skill_4b_frame_${i}`)
);
assert.deepEqual(index.hero_4_skill_4.levels.map(l => l.stats.radius), [115, 125, 135, 145, 155]);
assert.deepEqual(index.hero_4_skill_4.levels.map(l => l.stats.needle_range), [280, 305, 330, 355, 380]);
assert.deepEqual(index.hero_4_skill_4.levels.map(l => l.stats.knockback_distance), [45, 50, 55, 60, 65]);

// 7. Hero 5 S3 Buddha Palm & S4 Golden Body Option 2 radii & knockback
assert.deepEqual(index.hero_5_skill_3.levels.map(l => l.stats.radius), [145, 155, 165, 175, 185]);
assert.deepEqual(index.hero_5_skill_3.levels.map(l => l.stats.wave_radius), [240, 265, 290, 315, 340]);
assert.deepEqual(index.hero_5_skill_3.levels.map(l => l.stats.knockback_distance), [45, 50, 55, 60, 65]);
assert.deepEqual(index.hero_5_skill_4.levels.map(l => l.stats.nova_radius), [220, 220, 220, 220, 220]);
assert.deepEqual(index.hero_5_skill_4.levels.map(l => l.stats.knockback_distance), [65, 70, 75, 80, 85]);

console.log('PASS C312 hero skill impact/shockwave & Option 2 AoE/knockback contract checks across all 20 hero skills.');
