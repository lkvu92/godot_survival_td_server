const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const spiritRootsPath = path.join(__dirname, '../data/spirit_roots.json');
const roots = JSON.parse(fs.readFileSync(spiritRootsPath, 'utf8'));

console.log('--- Bắt đầu Migration Spirit Roots Architecture v2 ---');

const sqlPath = path.join(__dirname, 'refactor_spirit_root_templates.sql');
try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${sqlPath}"`, { stdio: 'inherit' });
  console.log('✓ Cập nhật schema & function SQL Spirit Roots thành công');
} catch (err) {
  console.error('Lỗi khi chạy schema SQL Spirit Roots:', err.message || err);
  process.exit(1);
}

// Build 30 shared level templates from the first root ('metal'), replacing 'metal' -> '{element}'
const metalRoot = roots.find((r) => r.id === 'metal') || roots[0];
const levelTemplates = metalRoot.levels.map((lvl) => ({
  level: Number(lvl.level),
  gold_cost: String(lvl.gold_cost),
  success_rate_bps: Number(lvl.success_rate_bps),
  base_amplification_pct: Number((lvl.attributes && lvl.attributes[0] && lvl.attributes[0].value) || 0),
  materials: (lvl.materials || []).map((m) => ({
    item_id: String(m.item_id).replace(`_${metalRoot.id}_`, '_{element}_'),
    quantity: String(m.quantity)
  }))
}));

const sqlStatements = [];
const escapedTemplates = JSON.stringify(levelTemplates).replace(/'/g, "''");
sqlStatements.push(`SELECT spirit_root_level_template_save_batch('${escapedTemplates}'::jsonb, 'migration_v2');`);

for (const r of roots) {
  const payload = {
    id: r.id,
    display_name: r.display_name,
    description: r.description || '',
    icon_id: r.icon_id || r.id,
    max_level: Number(r.max_level || 30),
    active: r.active !== false,
    sort_order: Number(r.sort_order || 0),
    material_prefix: r.id,
    amplification_multiplier: 1.0
  };
  const escapedRoot = JSON.stringify(payload).replace(/'/g, "''");
  sqlStatements.push(`SELECT spirit_root_save_v2('${escapedRoot}'::jsonb, 'migration_v2');`);
}

const seedSqlPath = path.join(__dirname, 'seed_spirit_roots_v2.sql');
fs.writeFileSync(seedSqlPath, sqlStatements.join('\n'), 'utf8');

try {
  execSync(`docker exec -i ttl-data-dev-postgres-1 psql -U nakama -d nakama < "${seedSqlPath}"`, { stdio: 'inherit' });
  console.log(`✓ Đã migrate thành công ${roots.length} Linh Căn & ${levelTemplates.length} Level Templates!`);
} catch (err) {
  console.error('Lỗi khi nạp dữ liệu Spirit Roots v2:', err.message || err);
  process.exit(1);
}

