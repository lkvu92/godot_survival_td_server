'use strict';
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '../data/c287_ma_uyen_authoring.json');
const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
const designs = {
  ma_linh_ha: [
    ['Huyết Ảnh Tốc Hành', 'haste', {hp_below_pct: 0.6, move_speed_multiplier: 1.3}],
    ['Ma Ảnh Tàng Hình', 'ma_uyen_stealth', {hp_below_pct: 0.35, duration_seconds: 1.25, max_triggers: 1}],
  ],
  ma_linh_trung: [
    ['Chiến Ý Bất Khuất', 'debuff_resistance', {effect_ids: ['stun','holy_stun','freeze','root'], duration_multiplier: 0.6}],
    ['Phản Chấn Ma Phủ', 'damage_reflect', {reflect_percent_received: 0.1}],
  ],
  ma_linh_thuong: [
    ['Tụ Khí Hồi Nguyên', 'regeneration', {percent_max_hp_per_sec: 0.006}],
    ['Đao Khí Áp Chế', 'ma_uyen_suppression', {slow_percent: 0.22, slow_duration_seconds: 1.2, cooldown_seconds: 4}],
  ],
  ma_thong_linh: [
    ['Ma Kỳ Hộ Thân', 'max_hp_buff', {max_hp_multiplier: 1.15}],
    ['Ma Kỳ Tục Mệnh', 'regeneration', {percent_max_hp_per_sec: 0.008}],
  ],
  ma_tuong: [
    ['Thiết Giáp Hộ Thể', 'defense_buff', {def_multiplier: 1.35}],
    ['Bất Hoại Ma Thân', 'max_hp_buff', {max_hp_multiplier: 1.25}],
  ],
  ma_quan: [
    ['Ma Quân Định Hồn', 'debuff_resistance', {effect_ids: ['stun','holy_stun','freeze','root'], duration_multiplier: 0.5}],
    ['Ma Quân Nhị Trọng', 'ma_uyen_phase', {hp_below_pct: 0.5, atk_multiplier: 1.18, cooldown_multiplier: 0.7, max_triggers: 1}],
  ],
  ma_vuong: [
    ['Vương Giáp Hộ Thể', 'defense_buff', {def_multiplier: 1.35}],
    ['Ma Hồn Tái Sinh', 'ma_uyen_rebirth', {telegraph_seconds: 1.5, restore_hp_percent: 0.2, max_triggers: 1}],
  ],
};
for (const [species, tiers] of Object.entries(designs)) {
  const ids = ['arc8_' + species + '_ep', 'arc8_' + species + '_lp'];
  tiers.forEach(([display_name, traitId, params], tier) => {
    const id = ids[tier];
    if (doc.skill_designs[id]) throw Error('Already authored ' + id);
    doc.skill_designs[id] = {
      display_name, element: 'neutral', kind: 'passive', warning_lead_ms: 0,
      executor: 'enemy_trait', levels: [1,2,3].map(level => ({level,
        payload: {id: traitId, element: 'neutral', display_name,
          params: {...params}}})),
    };
  });
}
for (const stage of doc.stages) for (const wave of stage.waves) for (const entry of wave.entries) {
  const ids = ['arc8_' + entry.species_id + '_ep', 'arc8_' + entry.species_id + '_lp'];
  if (!designs[entry.species_id]) throw Error('Unexpected species ' + entry.species_id);
  const epic = entry.difficulty_overrides.epic.skills;
  const legend = entry.difficulty_overrides.legend.skills;
  if (epic.some(ref => ref.skill_id === ids[0]) || legend.some(ref => ids.includes(ref.skill_id))) throw Error('Already equipped');
  epic.push({skill_id: ids[0], level: 1, slot: 'generic_skills'});
  legend.push({skill_id: ids[0], level: 2, slot: 'generic_skills'},
    {skill_id: ids[1], level: 1, slot: 'generic_skills'});
}
fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
console.log('Authored 14 Arc 8 mode passives across 10 stages');
