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

console.log('--- Bắt đầu Migration Talisman Architecture v2 ---');

// 1. Chạy file SQL tạo cấu trúc bảng & hàm
const sqlPath = path.join(__dirname, 'refactor_talisman_templates.sql');
try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${sqlPath}"`, { stdio: 'inherit' });
  console.log('✓ Cập nhật schema & function SQL thành công');
} catch (err) {
  console.error('Lỗi khi chạy schema SQL:', err);
  process.exit(1);
}

// 2. Chuẩn bị SQL chèn 30 Pháp Bảo Master Data
const sqlStatements = [];

for (const t of talismans) {
  const tid = Number(t.id);
  const maxLevel = Number(t.max_level || 30);
  const baseStats = t.stats || {};
  const growth = t.stat_growth || {};

  let skillName = '';
  let skillDesc = t.skill || '';
  if (t.skill && t.skill.includes(':')) {
    const parts = t.skill.split(':');
    skillName = parts[0].trim();
    skillDesc = parts.slice(1).join(':').trim();
  }

  const payload = {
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
    base_stats: baseStats,
    stat_growth: growth
  };

  const escaped = JSON.stringify(payload).replace(/'/g, "''");
  sqlStatements.push(`SELECT talisman_save_v2('${escaped}'::jsonb, 'migration_v2');`);
}

// 3. Chuẩn bị 30 Level Templates dùng chung
const levelTemplates = [];
for (let lvl = 1; lvl <= 30; lvl++) {
  if (lvl === 1) {
    levelTemplates.push({
      level: 1,
      gold_cost: '0',
      success_rate_bps: 10000,
      materials: []
    });
    continue;
  }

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
    // Placeholder {fragment} dùng chung, runtime sẽ map sang talisman_fragment_${id}
    materials.push({ item_id: '{fragment}', quantity: String(lvl) });
  }

  const rate = SUCCESS_RATES[prevLvl] !== undefined ? SUCCESS_RATES[prevLvl] : 10;
  const rateBps = rate * 100;

  levelTemplates.push({
    level: lvl,
    gold_cost: String(gold),
    success_rate_bps: rateBps,
    materials
  });
}

const escapedLevels = JSON.stringify(levelTemplates).replace(/'/g, "''");
sqlStatements.push(`SELECT talisman_level_template_save_batch('${escapedLevels}'::jsonb, 'migration_v2');`);

const finalSqlPath = path.join(__dirname, 'seed_talismans_v2.sql');
fs.writeFileSync(finalSqlPath, sqlStatements.join('\n'), 'utf8');

try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${finalSqlPath}"`, { stdio: 'inherit' });
  console.log(`✓ Đã seed thành công 30 Pháp Bảo Master Data & 30 Level Templates vào PostgreSQL!`);
} catch (err) {
  console.error('Lỗi khi nạp dữ liệu v2 vào database:', err);
  process.exit(1);
}

