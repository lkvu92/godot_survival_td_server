const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const read = name => JSON.parse(fs.readFileSync(path.join(root,'data',name+'.json'),'utf8'));
const skills = read('skills');
const talismans = read('talismans');
const items = read('items');
const atlas = JSON.parse(fs.readFileSync(path.join(root,'../client/data/atlas_registry.json'),'utf8'));
for (let id = 1; id <= 15; id++) {
  const skill = skills.find(x => x.id === `skill_talisman_${id}`);
  const item = items.find(x => x.id === `talisman_${id}`);
  const talisman = talismans.find(x => x.id === id);
  assert.equal(talisman.skill_id, skill.id);
  assert.equal(item.attributes.skill_id, skill.id);
  assert.equal(item.attributes.skill_name, skill.display_name);
  assert.equal(talisman.quality, 'low');
  assert.equal(skill.element, talisman.element);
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
    assert.ok(sheet.path.includes('/skill_talisman_14/layer-01-thorn-impact.draft.png'), 'Hap Huyet Thu must use normalized thorn art, not the old red vortex');
    assert.equal(skill.cast_config.impact_delay, 0.21);
    assert.equal(skill.cast_config.vfx_duration, 0.63);
  }
  assert.equal(sheet.columns, 3); assert.equal(sheet.rows, 3); assert.equal(sheet.frame_count, 9);
  assert.ok(sheet.frame_width > 0 && sheet.frame_height > 0, `${sheetId} must declare explicit frame_width/frame_height`);
  const bytes = fs.readFileSync(path.join(root, '../client', sheet.path.replace('res://', '')));
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16) % 3, 0); assert.equal(bytes.readUInt32BE(20) % 3, 0);
  assert.ok(skill.sfx_events.some(x => x.timing === 'cast'));
  const configs = skill.levels.map((level, index) => {
    const c = { ...skill.cast_config, ...level.cast_config };
    assert.equal(level.level, index + 1);
    assert.equal(level.stats.cooldown, id === 15 ? 0 : 30 - index);
    assert.ok(Array.isArray(level.description_rows) && level.description_rows.length > 0);
    assert.ok(Array.isArray(level.ui_description_rows) && level.ui_description_rows.length > 0);
    if (id !== 15) assert.ok(level.description_rows.some(r => r.includes('Hồi chiêu')));
    if (c.status_id === 'freeze' || c.status_id === 'stun') {
      assert.ok(c.status_chance <= 0.32 && c.status_duration <= 0.7, 'low-tier hard control budget');
    }
    if (c.defense_ignore_pct) assert.ok(c.defense_ignore_pct <= 0.25);
    assert.ok(!c.execute_threshold && !c.true_damage, 'higher-tier privileges excluded');
    if (id === 1) assert.ok(c.projectile_count * c.damage_pct <= 250 && c.pierce === 0);
    if (id === 2) assert.ok(c.center_damage_pct <= 220 && c.damage_per_slash_pct * 2 <= c.center_damage_pct);
    if (id === 3) assert.ok(c.damage_min_pct >= 140 && c.damage_max_pct <= 260);
    if (id === 5) assert.ok(c.effects[0].hp_percent_per_sec * c.duration <= 0.16);
    if (id === 6) assert.ok(c.heal_atk_pct <= 250);
    if (id === 7) assert.ok(c.damage_pct <= 260 && c.radius <= 160 && c.minimum_hp === 1 && c.self_max_hp_cost_pct === 0.1);
    if (id === 8) assert.ok(c.projectile_count * c.damage_pct <= 250 && c.pierce === 0);
    if (id === 9) assert.ok(c.damage_pct <= 165);
    if (id === 10) assert.ok(c.damage_pct <= 130);
    if (id === 11) assert.ok(c.damage_pct_by_shot.reduce((a, b) => a + b, 0) <= 240);
    if (id === 12) assert.ok(c.effects[0].defense_flat === 0 && c.duration <= 5 && c.effects[0].defense_percent <= 0.5);
    if (id === 13) assert.ok(c.strike_count * c.damage_pct <= 230);
    if (id === 14) assert.ok(c.damage_pct <= 180 && c.lifesteal_pct <= 0.32);
    if (id === 15) {
      assert.equal(skill.activation, 'passive'); assert.equal(skill.skill_class, 'passive');
      assert.ok(c.damage_pct / c.target_contact_cooldown <= 30, 'single-target passive raw DPS ceiling');
      assert.ok(c.contact_cooldown >= 1.1 && c.orb_count >= 3 && c.orb_count <= 5);
    }
    if ([4, 12].includes(id)) assert.ok(c.duration <= 5);
    return { level, c };
  });
  // Verify strictly non-decreasing 5-tier power progression across L1..L5.
  for (let i = 1; i < 5; i++) {
    const prev = configs[i - 1], cur = configs[i];
    if (id === 1 || id === 8) assert.ok(cur.c.projectile_count * cur.c.damage_pct > prev.c.projectile_count * prev.c.damage_pct, `total scaled dmg increases on ${id} L${i+1}`);
    else if (id === 2) assert.ok(cur.c.center_damage_pct > prev.c.center_damage_pct);
    else if (id === 3) assert.ok(cur.c.damage_max_pct > prev.c.damage_max_pct && cur.c.defense_ignore_pct > prev.c.defense_ignore_pct);
    else if (id === 4 || id === 12) assert.ok(cur.c.effects[0].defense_percent > prev.c.effects[0].defense_percent && cur.c.duration > prev.c.duration);
    else if (id === 5) assert.ok(cur.c.effects[0].hp_percent_per_sec > prev.c.effects[0].hp_percent_per_sec && cur.c.duration > prev.c.duration);
    else if (id === 6) assert.ok(cur.c.heal_atk_pct > prev.c.heal_atk_pct);
    else if (id === 11) assert.ok(cur.c.damage_pct_by_shot.reduce((a, b) => a + b, 0) > prev.c.damage_pct_by_shot.reduce((a, b) => a + b, 0));
    else if (id === 13) assert.ok(cur.c.strike_count * cur.c.damage_pct > prev.c.strike_count * prev.c.damage_pct);
    else if (id === 15) assert.ok(cur.c.damage_pct > prev.c.damage_pct);
    else assert.ok(cur.c.damage_pct > prev.c.damage_pct, `damage increases on ${id} L${i+1}`);
  }
}
console.log('PASS C015: 15 low-tier mappings, 5-tier progression, Dual-Descriptions, low-tier ceilings and atlas/SFX');
