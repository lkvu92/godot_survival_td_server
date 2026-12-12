const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const heroPath = path.join(root, 'data/heroes.json');
const bossPath = path.join(root, 'data/thien_dao.json');
const heroBytes = fs.readFileSync(heroPath);
const heroes = JSON.parse(heroBytes.toString('utf8'));
const config = JSON.parse(fs.readFileSync(bossPath, 'utf8'));
const ids = heroes.map((hero) => hero.id);
assert.equal(ids.length, 5, 'Freeze the five Season 1 hero IDs before recomputing boss growth');
assert.equal(new Set(ids).size, ids.length);

function projected(hero, stat, level) {
  let value = Number(hero.attributes[stat]);
  const factor = Number(hero.level_up_stats[stat]);
  assert.ok(Number.isFinite(value) && value > 0 && Number.isFinite(factor) && factor > 1);
  for (let step = 1; step < level; step++) value *= factor;
  return value;
}

const average = (numbers) => numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
const scale = { hp: 50, atk: 2, def: 2 };
const base_attributes = {};
const growth_per_level = {};
const level_100_attributes = {};
for (const stat of Object.keys(scale)) {
  base_attributes[stat] = Math.round(average(heroes.map((hero) => Number(hero.attributes[stat]))) * scale[stat]);
  growth_per_level[stat] = Math.round(average(heroes.map((hero) =>
    projected(hero, stat, 100) - projected(hero, stat, 99))) * scale[stat]);
  level_100_attributes[stat] = base_attributes[stat] + 99 * growth_per_level[stat];
}
const reference = {
  source: 'server/data/heroes.json',
  source_sha256: crypto.createHash('sha256').update(heroBytes).digest('hex'),
  hero_ids: ids,
  projection: 'hero Stat(100)-Stat(99); average; multiply; Math.round; boss base+99*growth',
  base_attributes,
  growth_per_level,
  level_100_attributes,
};

if (process.argv.includes('--write')) {
  config.boss_stats_reference = reference;
  fs.writeFileSync(bossPath, JSON.stringify(config, null, 2) + '\n');
  console.log('Wrote frozen C308 boss stat reference');
} else {
  assert.deepEqual(config.boss_stats_reference, reference, 'Boss stats differ from the frozen hero reference');
  console.log('PASS C308 boss growth: 5 frozen heroes, 99→100 projection, 2x ATK/DEF, 50x HP');
}
