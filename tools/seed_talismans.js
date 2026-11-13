const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const talismansPath = path.join(__dirname, '../data/talismans.json');
const talismans = JSON.parse(fs.readFileSync(talismansPath, 'utf8'));

const SUCCESS_RATES = [
  100, 100, 100, 100, 100, 80, 75, 70, 65, 60,
  50, 48, 46, 44, 42, 40, 38, 36, 34, 32,
  25, 23, 21, 19, 17, 15, 12, 9, 6, 3
];

function buildTalismanPayload(t) {
  const tid = Number(t.id);
  const maxLevel = Number(t.max_level || 30);
  const baseStats = t.stats || {};
  const growth = t.stat_growth || {};

  // Tách tên skill và mô tả skill nếu có định dạng "Tên: Mô tả"
  let skillName = '';
  let skillDesc = t.skill || '';
  if (t.skill && t.skill.includes(':')) {
    const parts = t.skill.split(':');
    skillName = parts[0].trim();
    skillDesc = parts.slice(1).join(':').trim();
  }

  const levels = [];

  for (let lvl = 1; lvl <= maxLevel; lvl++) {
    // 1. Attributes at lvl
    const attributes = [];
    const statKeys = Array.from(new Set([...Object.keys(baseStats), ...Object.keys(growth)]));
    for (const key of statKeys) {
      const base = Number(baseStats[key] || 0);
      const inc = Number(growth[key] || 0);
      const total = Number((base + (lvl - 1) * inc).toFixed(2));
      attributes.push({ code: key, value: total });
    }

    if (lvl === 1) {
      levels.push({
        level: 1,
        gold_cost: '0',
        success_rate_bps: 10000,
        materials: [],
        attributes
      });
      continue;
    }

    // 2. Costs for (lvl - 1) -> lvl
    const prevLvl = lvl - 1;
    let gold = 10000 + prevLvl * 4000;
    if (lvl >= 21) gold = 200000 + (prevLvl - 20) * 20000;
    else if (lvl >= 11) gold = 50000 + (prevLvl - 10) * 10000;

    let matId = 'talisman_heavenly_crystal';
    if (lvl > 20) matId = 'talisman_heavenly_crystal_high';
    else if (lvl > 10) matId = 'talisman_heavenly_crystal_medium';
    const matQty = prevLvl * 4;

    const materials = [{ item_id: matId, quantity: String(matQty) }];
    if ([10, 20, 30].includes(lvl)) {
      materials.push({ item_id: `talisman_fragment_${tid}`, quantity: String(lvl) });
    }

    const rate = SUCCESS_RATES[prevLvl] !== undefined ? SUCCESS_RATES[prevLvl] : 10;
    const rateBps = rate * 100;

    levels.push({
      level: lvl,
      gold_cost: String(gold),
      success_rate_bps: rateBps,
      materials,
      attributes
    });
  }

  return {
    id: tid,
    item_id: t.item_id || `talisman_${tid}`,
    display_name: t.name,
    tier: t.tier || 'Hạ phẩm',
    quality: t.quality || 'low',
    type: t.type || 'attack',
    element: t.element || 'none',
    description: t.description || '',
    skill_id: t.skill_id || `skill_talisman_${tid}`,
    skill_name: skillName,
    skill_description: skillDesc,
    max_level: maxLevel,
    active: true,
    sort_order: tid,
    max_battle_uses: Number(t.max_battle_uses || 3),
    durability_cost_per_cast: Number(t.durability_cost_per_cast || 1),
    durability_cost_per_battle: Number(t.durability_cost_per_battle || 3),
    repair_cost_per_point: Number(t.repair_cost_per_point || 50),
    severe_repair_item_id: t.severe_repair_item_id || 'talisman_heavenly_crystal',
    severe_repair_item_quantity: Number(t.severe_repair_item_quantity || 2),
    stat_growth: growth,
    levels
  };
}

const sqlStatements = [];
for (const t of talismans) {
  const payload = buildTalismanPayload(t);
  const jsonStr = JSON.stringify(payload).replace(/'/g, "''");
  sqlStatements.push(`SELECT talisman_save('${jsonStr}'::jsonb, 'seed', FALSE);`);
}

const seedSqlPath = path.join(__dirname, 'seed_talismans.sql');
fs.writeFileSync(seedSqlPath, sqlStatements.join('\n'));
console.log(`Generated ${sqlStatements.length} seed queries in ${seedSqlPath}`);
