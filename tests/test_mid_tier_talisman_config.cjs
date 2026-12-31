const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = n => JSON.parse(fs.readFileSync(path.join(root, 'data', n + '.json'), 'utf8'));
const skills = read('skills'), talismans = read('talismans'), items = read('items'), effects = read('effects');
const atlas = JSON.parse(fs.readFileSync(path.join(root, '../client/data/atlas_registry.json'), 'utf8'));
const elements = ['water', 'wood', 'water', 'fire', 'earth', 'metal', 'wood', 'water', 'fire', 'earth'];
let files = 0, frames = 0;

for (let id = 16; id <= 25; id++) {
  const skill = skills.find(x => x.id === `skill_talisman_${id}`);
  const tal = talismans.find(x => x.id === id), item = items.find(x => x.id === `talisman_${id}`);
  assert.equal(skill.element, elements[id - 16]);
  assert.equal(tal.element, skill.element);
  assert.equal(item.attributes.element, skill.element);
  assert.equal(skill.skill_type, 'layered_talisman');
  assert.equal(tal.skill_id, skill.id);
  assert.equal(item.attributes.skill_id, skill.id);
  assert.equal(tal.skill, skill.ui_description);
  assert.equal(tal.skill_description, skill.ui_description);
  assert.equal(item.attributes.skill_description, skill.ui_description);
  assert.equal(item.attributes.skill_name, skill.display_name);
  assert.ok(Array.isArray(skill.ui_description_rows) && skill.ui_description_rows.length > 0);

  const layers = skill.cast_config.layers;
  assert.equal(Object.keys(layers).length, id === 16 ? 4 : 3);
  const folder = path.join(root, `../client/assets/skill_vfx/skill_phap_bao/skill_talisman_${id}`);
  const actual = fs.readdirSync(folder).filter(x => x.endsWith('.png')).sort();
  const used = [];
  for (const layer of Object.values(layers)) {
    assert.ok(layer.frames.length === 9 || (id === 16 && layer.frames.length === 1));
    const key = layer.frames[0].replace(/_0$/, '');
    const sheet = atlas.spritesheet_vfx[key];
    assert.ok(sheet);
    assert.ok(sheet.frame_width > 0 && sheet.frame_height > 0, `${key} explicit frame dimensions`);
    const filename = path.basename(sheet.path);
    used.push(filename);
    files++;
    frames += layer.frames.length;
    assert.ok(actual.includes(filename), `${id}: exact file incl trailing spaces`);
    const image = fs.readFileSync(path.join(folder, filename));
    const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
    assert.equal(width, layer.frames.length === 9 ? 1200 : 256);
    assert.equal(height, width);
    assert.equal(sheet.frame_count, layer.frames.length);
    assert.ok(layer.pivot.length === 2 && layer.scale.every(v => Number.isFinite(v) && v > 0));
  }
  assert.deepEqual(used.sort(), actual, `all files mapped once for ${id}`);

  // C311 bonus_layers check
  assert.ok(Array.isArray(skill.cast_config.bonus_layers) && skill.cast_config.bonus_layers.length >= 2, `${id} bonus_layers`);
  for (const bl of skill.cast_config.bonus_layers) {
    assert.equal(bl.frames.length, 9);
    const bKey = bl.frames[0].replace(/_0$/, '');
    assert.ok(atlas.spritesheet_vfx[bKey], `missing atlas entry ${bKey}`);
  }

  assert.equal(skill.levels.length, 5);
  for (const level of skill.levels) {
    const cfg = { ...skill.cast_config, ...level.cast_config };
    assert.equal(cfg.damage_pct, level.stats.damage_pct);
    assert.ok(level.description_rows.some(row => row.includes('Hồi chiêu')));
    assert.ok(Array.isArray(level.ui_description_rows) && level.ui_description_rows.length > 0);
    assert.equal(level.stats.cooldown, 31 - level.level);
    for (const binding of cfg.effect_bindings || []) {
      assert.ok(effects.some(x => x.id === binding.id));
      assert.ok(layers[binding.layer]);
      assert.ok(binding.chance >= 0 && binding.chance <= 1 && binding.duration > 0);
    }
  }
  for (let i = 1; i < 5; i++) {
    const prev = { ...skill.cast_config, ...skill.levels[i - 1].cast_config };
    const cur = { ...skill.cast_config, ...skill.levels[i].cast_config };
    assert.ok(cur.damage_pct > prev.damage_pct, `mid-tier damage scales on ${id} L${i + 1}`);
    if (id === 20) assert.ok(cur.damage_reduction > prev.damage_reduction && cur.effect_duration > prev.effect_duration);
    if (id === 22) assert.ok(cur.shield_max_hp_ratio > prev.shield_max_hp_ratio && cur.heal_max_hp_per_tick > prev.heal_max_hp_per_tick);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'skill_components.json'), 'utf8'));
  assert.equal(manifest.element, skill.element);
  assert.equal(manifest.components.length, id === 16 ? 4 : 3);
  for (const component of manifest.components) assert.ok(actual.includes(component.file));

  if (id === 18) assert.equal(skill.display_name, 'Huyền Minh Lôi Phạt');
  if (id === 19) {
    assert.equal(skill.cast_config.direct_nova_ratio, 0.35);
    assert.equal(skill.cast_config.effect_bindings[0].damage_budget_ratio, 0.65);
  }
  if (id === 20) assert.ok(skill.cast_config.damage_scaling.some(s => s.stat === 'def') && skill.cast_config.boss_non_atk_cap_atk_pct === 1000);
  if (id === 21) {
    assert.equal(skill.display_name, 'Thực Cốt Kim Độc Trận');
    assert.equal(skill.cast_config.effect_bindings[0].id, 'poison');
    assert.equal(skill.cast_config.effect_bindings[1].id, 'armor_break');
  }
  if (id === 22) {
    assert.equal(skill.display_name, 'Thần Mộc Long Hộ');
    assert.ok(skill.cast_config.damage_scaling.some(s => s.stat === 'max_hp') && skill.cast_config.cyclone_pulses === 3);
  }
  if (id === 23) {
    assert.equal(skill.display_name, 'Thất Tinh Huyền Thủy Kiếm');
    assert.ok(skill.cast_config.shot_count >= 7 && skill.cast_config.pierce_count === 2);
  }
  if (id === 24) {
    assert.equal(skill.display_name, 'Xích Viêm Khốn Yêu Võng');
    assert.ok(skill.cast_config.max_targets >= 12 && skill.cast_config.effect_bindings.some(b => b.id === 'burn'));
  }
  if (id === 25) assert.ok(skill.cast_config.wave_count === 2 && skill.cast_config.damage_scaling.some(s => s.stat === 'def'));
}
assert.equal(files, 31);
assert.equal(frames, 271);
console.log('PASS C230+C311: 10 mid-tier skills, 31 signature images, 271 frames, Option A alignments, multi-stat scaling and C311 bonus layers');
