// Align generated Arc 1-7 migration stats with the authoritative progression seed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function applyCatalog(catalog) {
  const source = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/progression.json'), 'utf8')).enemy_framework.species;
  for (const id of Object.keys(catalog.species)) {
    const canonical = source[id];
    assert(canonical, `Missing canonical species ${id}`);
    catalog.species[id] = structuredClone(canonical);
  }
  const {setLevel,pools} = require('./c239_awakened.cjs');
  for (const stage of catalog.stages) {
    const arc = stage.stage_rules.campaign_arc_order;
    if (arc>6) continue;
    for (const wave of stage.waves) for (const entry of wave.entries) {
      if (entry.boss) continue;
      // Migration 390 supersedes the original 388 creep ramp.
      setLevel(entry,stage.level);
      if (arc===6) entry.random_elements.pool = pools[stage.order-1].split(' ');
    }
  }
  return catalog;
}

module.exports = { applyCatalog };
