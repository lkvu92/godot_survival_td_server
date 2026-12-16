const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));
const skills = read('skills');
const talismans = read('talismans');
const items = read('items');
const atlas = JSON.parse(fs.readFileSync(path.join(root, '../client/data/atlas_registry.json'), 'utf8'));
const specs = { 16: ['water', 'ice'], 26: ['metal', 'slash'], 27: ['earth', 'stasis'], 28: ['water', 'reversal'], 29: ['wood', 'painting'], 30: ['fire', 'axe'] };

for (const [id, [element, behavior]] of Object.entries(specs)) {
  const skill = skills.find(s => s.id === 'skill_talisman_' + id);
  const tal = talismans.find(t => t.id === Number(id));
  const item = items.find(t => t.id === 'talisman_' + id);
  assert.equal(skill.skill_type, 'layered_talisman');
  assert.equal(skill.element, element);
  assert.equal(skill.cast_config.behavior, behavior);
  assert.equal(tal.element, element);
  assert.equal(item.attributes.element, element);
  assert.equal(tal.skill, skill.ui_description);
  assert.equal(item.attributes.skill_description, skill.ui_description);
  assert.ok(Array.isArray(skill.ui_description_rows) && skill.ui_description_rows.length > 0);
  assert.equal(skill.levels.length, 5);

  for (const [lname, lcfg] of Object.entries(skill.cast_config.layers)) {
    const key = lcfg.frames[0].replace(/_0$/, '');
    const sheet = atlas.spritesheet_vfx[key];
    assert.ok(sheet && sheet.frame_width > 0 && sheet.frame_height > 0, `${key} explicit atlas frame dimensions`);
    if (Number(id) >= 26) {
      const expCoord = ((Number(id) === 30 && lname === 'axe') || (Number(id) === 27 && lname === 'bell')) ? 400 : 256;
      assert.equal(lcfg.coordinate_size, expCoord, `${id}.${lname} coordinate_size`);
      if (Number(id) === 30 && lname === 'axe') assert.deepEqual(lcfg.pivot, [200, 200]);
      if (Number(id) === 27 && lname === 'bell') assert.deepEqual(lcfg.pivot, [200, 322]);
    }
  }

  assert.ok(Array.isArray(skill.cast_config.bonus_layers) && skill.cast_config.bonus_layers.length >= 2, `${id} C311 bonus_layers`);
  for (const bl of skill.cast_config.bonus_layers) {
    assert.equal(bl.frames.length, 9);
    const bKey = bl.frames[0].replace(/_0$/, '');
    assert.ok(atlas.spritesheet_vfx[bKey], `missing atlas entry ${bKey}`);
  }

  for (const level of skill.levels) {
    const config = { ...skill.cast_config, ...level.cast_config };
    assert.equal(level.stats.projectile_count, 1);
    assert.ok(config.range > 0 && config.duration > 0);
    assert.equal(config.damage_pct, behavior === 'reversal' ? 0 : level.stats.damage_pct);
    assert.equal(level.stats.damage_pct, behavior === 'reversal' ? 0 : level.stats.damage_pct);
    assert.ok(Array.isArray(level.description_rows) && level.description_rows.length > 0);
    assert.ok(Array.isArray(level.ui_description_rows) && level.ui_description_rows.length > 0);
    assert.equal(Object.keys(config.layers).length, 4);
    for (const layer of Object.values(config.layers)) {
      assert.ok(layer.duration > 0 && layer.duration <= 86400);
      assert.ok(layer.frames.length === 1 || layer.frames.length === 9);
      assert.ok(layer.frames.every(f => f.startsWith('talisman_' + id + '_')));
      assert.equal(layer.scale.length, 2);
      assert.ok(layer.scale.every(x => Number.isFinite(x) && x > 0));
    }
    if (behavior === 'ice') {
      assert.equal(config.sword_ratio + config.spikes_ratio, 1);
      assert.equal(config.radius, 198 + level.level * 22);
      assert.equal(config.shatter_bonus_ratio, 0.25);
      assert.ok(config.freeze_duration >= 2.5 && config.freeze_duration <= 3.8);
      assert.ok(config.sword_at < config.spikes_at && config.spikes_at < config.freeze_at);
    }
    if (behavior === 'slash') {
      assert.equal(config.slash_count, [6, 7, 7, 8, 9][level.level - 1]);
      assert.equal(config.slash_interval, 0.16);
      assert.equal(config.final_slash_scale, 1.65);
      assert.equal(config.execute_threshold, [0.18, 0.20, 0.23, 0.25, 0.28][level.level - 1]);
      assert.equal(config.boss_low_hp_threshold, 0.40);
      assert.equal(config.boss_hp_bonus_cap_atk_pct, 450);
    }
    if (behavior === 'axe') {
      assert.equal(config.axe_ratio + config.pillar_ratio, 1);
      assert.equal(config.pillar_positions.length, 5);
      assert.equal(config.axe_foot_offset, 26);
      assert.equal(config.impact_shake_intensity, 9);
      assert.ok(config.burn_dps_pct >= 60 && config.burn_dps_pct <= 100);
      assert.equal(config.pillar_push_distance, 125 + level.level * 15);
    }
    if (behavior === 'stasis') {
      assert.equal(config.ring_count, 3);
      assert.ok(config.stasis_duration >= 3.0 && config.stasis_duration <= 4.5);
      assert.equal(config.bell_ratio + config.ring_count * config.ring_ratio, 1);
      assert.equal(config.ring_interval, 0.35);
      assert.ok(config.shield_max_hp_pct >= 20 && config.shield_max_hp_pct <= 32);
      assert.ok(config.damage_scaling.some(s => s.stat === 'def') && config.boss_non_atk_cap_atk_pct === 1350);
    }
    if (behavior === 'reversal') {
      assert.equal(config.duration, 6 + level.level);
      assert.ok(Math.abs(config.absorb_ratio - (0.60 + level.level * 0.05)) < 1e-6);
      assert.ok(config.reflect_ratio >= 0.45 && config.reflect_ratio <= 0.75);
      assert.equal(config.counter_directions, 7 + level.level);
      assert.equal(config.aura_height, 0);
      assert.ok(config.active_pulse_max_hp_pct >= 12 && config.active_pulse_max_hp_pct <= 20);
      assert.equal(config.boss_non_atk_cap_atk_pct, 1200);
    }
    if (behavior === 'painting') {
      assert.equal(config.vortex_tick_count, 4);
      assert.equal(config.vortex_tick_interval, 0.35);
      assert.ok(Math.abs(config.mountain_ratio + config.vortex_tick_count * config.vortex_ratio - 1) < 1e-6);
      assert.equal(config.mountain_count, 5);
      assert.equal(config.layers.vortex.loop, true);
      assert.ok(config.layers.vines.duration < 1);
      assert.ok(config.attack_reduction >= 0.25 && config.attack_reduction <= 0.40);
      assert.ok(config.root_duration >= 1.8 && config.root_duration <= 2.5);
    }
  }
  for (let i = 1; i < 5; i++) {
    const prev = { ...skill.cast_config, ...skill.levels[i - 1].cast_config };
    const cur = { ...skill.cast_config, ...skill.levels[i].cast_config };
    if (behavior === 'reversal') assert.ok(cur.absorb_ratio > prev.absorb_ratio && cur.reflect_ratio > prev.reflect_ratio && cur.duration > prev.duration);
    else assert.ok(cur.damage_pct > prev.damage_pct, `${id} damage_pct scales across levels`);
  }
}
console.log('PASS C137+C311 six layered seed skills, five-tier progression, multi-stat scaling, Boss caps, and bonus VFX layers');
