const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));
const skills = read('skills');
const talismans = read('talismans');
const items = read('items');
const atlas = JSON.parse(fs.readFileSync(path.join(root, '../client/data/atlas_registry.json'), 'utf8'));

for (let id = 1; id <= 15; id++) {
  const skill = skills.find(x => x.id === `skill_talisman_${id}`);
  const item = items.find(x => x.id === `talisman_${id}`);
  const talisman = talismans.find(x => x.id === id);
  assert.equal(talisman.skill_id, skill.id);
  assert.equal(item.attributes.skill_id, skill.id);
  assert.equal(item.attributes.skill_name, skill.display_name);
  assert.equal(talisman.quality, 'low');
  assert.equal(skill.element, talisman.element);
  assert.equal(item.attributes.element, talisman.element);
  assert.equal(talisman.skill, skill.ui_description);
  assert.equal(item.attributes.skill_description, skill.ui_description);
  assert.ok(Array.isArray(skill.description_rows) && skill.description_rows.length > 0);
  assert.ok(Array.isArray(skill.ui_description_rows) && skill.ui_description_rows.length > 0);
  assert.equal(skill.levels.length, 5);
  assert.equal(skill.vfx_frames.length, 9);
  const sheetId = skill.vfx_frames[0].replace(/_0$/, '');
  assert.deepEqual(skill.vfx_frames, Array.from({ length: 9 }, (_, i) => `${sheetId}_${i}`));
  const sheet = atlas.spritesheet_vfx[sheetId];
  if (id === 14) {
    assert.ok(sheet.path.includes('huyet_dang_ho_menh_v2.png'), 'Hap Linh Thu must use normalized thorn art');
    assert.equal(skill.cast_config.impact_delay, 0.21);
    assert.equal(skill.cast_config.vfx_duration, 0.65);
  }
  assert.equal(sheet.columns, 3);
  assert.equal(sheet.rows, 3);
  assert.equal(sheet.frame_count, 9);
  assert.ok(sheet.frame_width > 0 && sheet.frame_height > 0, `${sheetId} must declare explicit frame_width/frame_height`);
  const bytes = fs.readFileSync(path.join(root, '../client', sheet.path.replace('res://', '')));
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16) % 3, 0);
  assert.equal(bytes.readUInt32BE(20) % 3, 0);
  assert.ok(skill.sfx_events.some(x => x.timing === 'cast'));

  // C311: every low-tier talisman has shared composable bonus_layers registered in AtlasRegistry.
  assert.ok(Array.isArray(skill.cast_config.bonus_layers) && skill.cast_config.bonus_layers.length >= 2, `talisman ${id} must define C311 bonus_layers`);
  for (const bl of skill.cast_config.bonus_layers) {
    assert.equal(bl.frames.length, 9);
    const bSheetId = bl.frames[0].replace(/_0$/, '');
    assert.ok(atlas.spritesheet_vfx[bSheetId], `missing atlas entry for ${bSheetId}`);
  }

  const configs = skill.levels.map((level, index) => {
    const c = { ...skill.cast_config, ...level.cast_config };
    assert.equal(level.level, index + 1);
    assert.equal(level.stats.cooldown, id === 15 ? 0 : 30 - index);
    assert.ok(Array.isArray(level.description_rows) && level.description_rows.length > 0);
    assert.ok(Array.isArray(level.ui_description_rows) && level.ui_description_rows.length > 0);
    if (id !== 15) assert.ok(level.description_rows.some(r => r.includes('Hồi chiêu')));
    assert.ok(!c.execute_threshold && !c.true_damage, 'higher-tier privileges excluded from low-tier');

    if (id === 1) {
      assert.ok(c.projectile_count >= 7 && c.projectile_count <= 14 && c.pierce === 2);
      assert.equal(c.on_hit_aoe_radius, 95);
    }
    if (id === 2) assert.ok(c.center_damage_pct >= 520 && c.center_explosion_radius >= 160);
    if (id === 3) assert.ok(c.pierce_line_length === 950 && c.defense_ignore_pct >= 0.40 && c.defense_ignore_pct <= 0.60);
    if (id === 4) {
      assert.ok(c.shield_max_hp_pct >= 18 && c.shield_max_hp_pct <= 30 && c.nova_radius >= 220);
      assert.ok(c.damage_scaling.some(s => s.stat === 'def') && c.boss_non_atk_cap_atk_pct === 800);
    }
    if (id === 5) assert.ok(c.instant_heal_max_hp_pct >= 12 && c.nova_radius >= 230 && c.cleanse_on_cast === true);
    if (id === 6) assert.ok(c.heal_max_hp_pct >= 18 && c.sanctuary_ticks === 5 && c.damage_scaling.some(s => s.stat === 'def'));
    if (id === 7) {
      assert.ok(c.range >= 720 && c.radius >= 240 && c.self_max_hp_cost_pct === 0.1 && c.minimum_hp === 1);
      assert.ok(c.damage_scaling.some(s => s.stat === 'max_hp') && c.damage_scaling.some(s => s.stat === 'def') && c.boss_non_atk_cap_atk_pct === 850);
    }
    if (id === 8) assert.ok(c.projectile_count >= 5 && c.pierce === 2 && c.on_hit_aoe_radius === 90);
    if (id === 9) assert.ok(c.range >= 920 && c.hit_radius === 82 && c.ray_angles.length >= 5);
    if (id === 10) assert.ok(c.range >= 800 && c.radius >= 220 && c.second_ring_radius >= 280 && c.damage_scaling.some(s => s.stat === 'def'));
    if (id === 11) assert.equal(c.damage_pct_by_shot.length, 5);
    if (id === 12) assert.ok(c.duration === 6 && c.pulse_count === 5 && c.damage_scaling.some(s => s.stat === 'def'));
    if (id === 13) {
      assert.equal(skill.element, 'fire');
      assert.equal(skill.display_name, 'Xích Lôi Hỏa Kiếp');
      assert.ok(c.range >= 950 && c.strike_count >= 6 && c.final_aoe_radius === 200);
    }
    if (id === 14) assert.ok(c.range >= 800 && c.aoe_radius >= 220 && c.damage_scaling.some(s => s.stat === 'max_hp'));
    if (id === 15) {
      assert.equal(skill.activation, 'passive');
      assert.equal(skill.skill_class, 'passive');
      assert.ok(c.orb_count >= 4 && c.orb_count <= 6 && c.nova_every_contacts === 5 && c.nova_radius === 230);
      assert.ok(c.damage_scaling.some(s => s.stat === 'max_hp') && c.boss_non_atk_cap_atk_pct === 500);
    }
    return { level, c };
  });

  // Verify strictly non-decreasing / increasing 5-tier progression across L1..L5.
  for (let i = 1; i < 5; i++) {
    const prev = configs[i - 1], cur = configs[i];
    if (id === 1 || id === 8) assert.ok(cur.c.projectile_count * cur.c.damage_pct > prev.c.projectile_count * prev.c.damage_pct, `total scaled dmg increases on ${id} L${i + 1}`);
    else if (id === 2) assert.ok(cur.c.center_damage_pct > prev.c.center_damage_pct);
    else if (id === 3) assert.ok(cur.c.damage_pct > prev.c.damage_pct && cur.c.defense_ignore_pct > prev.c.defense_ignore_pct);
    else if (id === 4) assert.ok(cur.c.effects[0].defense_percent > prev.c.effects[0].defense_percent && cur.c.shield_max_hp_pct > prev.c.shield_max_hp_pct);
    else if (id === 5) assert.ok(cur.c.instant_heal_max_hp_pct > prev.c.instant_heal_max_hp_pct && cur.c.duration > prev.c.duration);
    else if (id === 6) assert.ok(cur.c.heal_max_hp_pct > prev.c.heal_max_hp_pct && cur.c.damage_pct > prev.c.damage_pct);
    else if (id === 11) assert.ok(cur.c.damage_pct_by_shot.reduce((a, b) => a + b, 0) > prev.c.damage_pct_by_shot.reduce((a, b) => a + b, 0));
    else if (id === 12) assert.ok(cur.c.effects[0].defense_percent > prev.c.effects[0].defense_percent && cur.c.damage_pct > prev.c.damage_pct);
    else if (id === 13) assert.ok(cur.c.strike_count * cur.c.damage_pct > prev.c.strike_count * prev.c.damage_pct);
    else assert.ok(cur.c.damage_pct > prev.c.damage_pct, `damage increases on ${id} L${i + 1}`);
  }
}
console.log('PASS C015+C311: 15 low-tier talismans, 5-tier progression, multi-stat scaling, Boss caps, and bonus VFX layers');
