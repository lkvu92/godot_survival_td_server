const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));

const talismans = read('talismans');
const items = read('items');
const skills = read('skills');
const progression = read('progression');

assert.equal(talismans.length, 30);

// 1. Verify Option A element preservation and 1:1 data sync across all 30 talismans
const elemCounts = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 };
for (let id = 1; id <= 30; id++) {
  const tal = talismans.find(t => t.id === id);
  const item = items.find(it => it.id === `talisman_${id}`);
  const skill = skills.find(s => s.id === `skill_talisman_${id}`);
  assert.ok(tal && item && skill, `Missing talisman/item/skill for ${id}`);
  elemCounts[tal.element] = (elemCounts[tal.element] || 0) + 1;
  assert.equal(item.attributes.element, tal.element);
  assert.equal(skill.element, tal.element);
  assert.deepEqual(item.attributes.base_stats, tal.stats, `base_stats sync ${id}`);
  assert.deepEqual(item.attributes.stat_growth, tal.stat_growth, `stat_growth sync ${id}`);
  assert.equal(tal.skill, skill.ui_description);
  assert.equal(item.attributes.skill_description, skill.ui_description);
  assert.equal(item.attributes.skill_name, skill.display_name);

  // Verify every talisman has % passive scaling or spirit scaling
  const keys = Object.keys(tal.stats);
  assert.ok(
    keys.some(k => k.endsWith('_pct') || k === 'spirit' || k === 'crit_rate' || k === 'dodge_rate'),
    `talisman ${id} must expose % or spirit passive stats`
  );
}
assert.deepEqual(elemCounts, { metal: 5, wood: 6, water: 7, fire: 6, earth: 6 });

// 2. Verify Option A names
assert.equal(skills.find(s => s.id === 'skill_talisman_13').display_name, 'Xích Lôi Hỏa Kiếp');
assert.equal(skills.find(s => s.id === 'skill_talisman_18').display_name, 'Huyền Minh Lôi Phạt');
assert.equal(skills.find(s => s.id === 'skill_talisman_21').display_name, 'Thực Cốt Kim Độc Trận');
assert.equal(skills.find(s => s.id === 'skill_talisman_22').display_name, 'Thần Mộc Long Hộ');
assert.equal(skills.find(s => s.id === 'skill_talisman_23').display_name, 'Thất Tinh Huyền Thủy Kiếm');
assert.equal(skills.find(s => s.id === 'skill_talisman_24').display_name, 'Xích Viêm Khốn Yêu Võng');

// 3. Verify 6-decimal upgrade precision in talisman_admin_rpc.js
const adminCtx = vm.createContext({ parseJsonb: v => v });
vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/talisman_admin_rpc.js'), 'utf8'), adminCtx);
const buildLevels = vm.runInContext('talismanBuildDynamicLevels', adminCtx);
const lv30 = buildLevels(26, 30, talismans[25].stats, talismans[25].stat_growth, [])[29];
const critAttr = lv30.attributes.find(a => a.code === 'crit_rate');
assert.ok(Math.abs(critAttr.value - (0.06 + 29 * 0.002)) < 1e-6, 'crit_rate keeps full precision at Lv30');

// 4. Verify combat_power.js C311 formulas (% stats, spirit amp, damage_scaling, shield_max_hp_pct)
const cpCtx = vm.createContext({ parseJsonb: v => v });
vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/combat_power.js'), 'utf8'), cpCtx);
const cpApplyEquipment = vm.runInContext('cpApplyEquipment', cpCtx);
const cpSkillDps = vm.runInContext('cpSkillDps', cpCtx);

const cfg = progression.combat_power;
const ec = progression.element_combat;
const baseAttrs = { hp: 1000, atk: 100, def: 100, spirit: 0, crit_rate: 0.05, crit_damage: 1.5, attack_speed: 100, attack_range: 350, move_speed: 200, dodge_rate: 0, element_resist_pct: 0, skill_cooldown_mul: 1, luck: 0 };
const eqAttrs = cpApplyEquipment(baseAttrs, [{
  durability: 100,
  stats: { atk: 50, atk_pct: 20, hp: 500, hp_pct: 20, def: 20, def_pct: 25, crit_rate: 0.06, crit_damage: 0.2, spirit: 100 }
}], cfg, ec);

// Order check: (100 + 50) * 1.20 = 180 ATK; (1000 + 500) * 1.20 = 1800 HP; (100 + 20) * 1.25 = 150 DEF
assert.ok(Math.abs(eqAttrs.atk - 180) < 1e-6, 'flat ATK then atk_pct');
assert.ok(Math.abs(eqAttrs.hp - 1800) < 1e-6, 'flat HP then hp_pct');
assert.ok(Math.abs(eqAttrs.def - 150) < 1e-6, 'flat DEF then def_pct');
assert.ok(Math.abs(eqAttrs.crit_rate - 0.11) < 1e-6);
assert.ok(Math.abs(eqAttrs.crit_damage - 1.7) < 1e-6);
assert.equal(eqAttrs.spirit, 100);

// Spirit amp check on talisman #27 (DEF + ATK scaling): 100 spirit -> 1.15x
const dpsNoSpirit = cpSkillDps('skill_talisman_27', 1, 180, 1, 1, skills, cfg, { durability: 100, max_battle_uses: 3, durability_cost_per_cast: 1 }, { ...eqAttrs, spirit: 0 });
const dpsWithSpirit = cpSkillDps('skill_talisman_27', 1, 180, 1, 1, skills, cfg, { durability: 100, max_battle_uses: 3, durability_cost_per_cast: 1 }, eqAttrs);
assert.ok(Math.abs(dpsWithSpirit / dpsNoSpirit - 1.15) < 1e-6, 'spirit amplifies talisman DPS by +0.15% per point');

const dpsMaxSpirit = cpSkillDps('skill_talisman_27', 1, 180, 1, 1, skills, cfg, { durability: 100, max_battle_uses: 3, durability_cost_per_cast: 1 }, { ...eqAttrs, spirit: 999 });
assert.ok(Math.abs(dpsMaxSpirit / dpsNoSpirit - 1.45) < 1e-6, 'spirit amp capped at +45%');

console.log('PASS C311: 30 talisman parity, Option A names, 6-decimal upgrade math, % stats, and spirit amp verified');
