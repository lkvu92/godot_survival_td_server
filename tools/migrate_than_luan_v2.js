const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const progressionPath = path.join(__dirname, '../data/progression.json');
const progression = JSON.parse(fs.readFileSync(progressionPath, 'utf8'));
const tl = progression.than_luan;

if (!tl || !Array.isArray(tl.levels) || tl.levels.length === 0) {
  console.error('Không tìm thấy progression.than_luan hợp lệ trong server/data/progression.json');
  process.exit(1);
}

console.log('--- Bắt đầu Migration Pháp Tắc (Thần Luân) -> Relational Tables ---');

const sqlPath = path.join(__dirname, 'refactor_than_luan_tables.sql');
try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${sqlPath}"`, { stdio: 'inherit' });
  console.log('✓ Tạo bảng & hàm SQL game_than_luan_* thành công');
} catch (err) {
  console.error('Lỗi khi chạy schema SQL Pháp Tắc:', err.message || err);
  process.exit(1);
}

const payload = {
  config: {
    unlock_level: Number(tl.unlock_level || 30),
    max_level: Number(tl.max_level || tl.levels.length),
    charm_item_id: String(tl.charm_item_id || 'than_luan_boost_charm'),
    charm_multiplier: Number(tl.charm_multiplier || 1.5),
  },
  levels: tl.levels.map((row) => {
    const cost = row.cost || {};
    const itemId = String(cost.item_id || '').trim();
    const qty = Number(cost.quantity || 0);
    return {
      level: Number(row.level),
      aura_id: String(row.aura_id || `tl_${Math.min(5, Math.floor((Number(row.level) - 1) / 10) + 1)}`),
      gold_cost: String(Math.max(0, Math.floor(Number(cost.gold || 0)))),
      success_rate: Number(row.success_rate ?? 100),
      materials: itemId && qty > 0 ? [{ item_id: itemId, quantity: String(qty) }] : [],
      stats: {
        persistent_damage_reduction: Number((row.stats && row.stats.persistent_damage_reduction) || 0),
        dot_damage_reduction: Number((row.stats && row.stats.dot_damage_reduction) || 0),
        control_duration_reduction: Number((row.stats && row.stats.control_duration_reduction) || 0),
      },
    };
  }),
};

const escaped = JSON.stringify(payload).replace(/'/g, "''");
const seedSql = `SELECT than_luan_save_v2('${escaped}'::jsonb, 'migration_v2');\n`;
const seedSqlPath = path.join(__dirname, 'seed_than_luan_v2.sql');
fs.writeFileSync(seedSqlPath, seedSql, 'utf8');

try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${seedSqlPath}"`, { stdio: 'inherit' });
  console.log(`✓ Đã migrate thành công cấu hình Pháp Tắc (unlock Lv.${payload.config.unlock_level}, ${payload.levels.length} cấp)!`);
} catch (err) {
  console.error('Lỗi khi nạp dữ liệu Pháp Tắc:', err.message || err);
  process.exit(1);
}

