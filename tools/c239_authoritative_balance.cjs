// Align generated Arc 1-7 migration stats with the authoritative progression seed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function applyCatalog(catalog) {
  const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/progression.json'), 'utf8')).enemy_framework.species;
  for (const [id, row] of Object.entries(catalog.species)) {
    const canonical = source[id];
    assert(canonical, `Missing canonical species ${id}`);
    if (canonical.balance_x) row.balance_x = canonical.balance_x;
    for (const stat of ['hp', 'atk', 'def']) row.growth_per_level[stat] = canonical.growth_per_level[stat];
    if (row.role === 'boss') row.base_attributes.move_speed = canonical.base_attributes.move_speed;
  }
  return catalog;
}

module.exports = { applyCatalog };
