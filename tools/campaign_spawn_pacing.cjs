// C279: Normalize Arc 1-5 campaign wave intervals and formation-aligned start_delay without altering counts, EXP, roles, or stats.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const TARGET_ARCS = new Set([
  'arc_flame_frontier',
  'arc_frozen_realm',
  'arc_verdant_realm',
  'arc_iron_bastion',
  'arc_titan_realm',
]);

const MIN_INTERVAL_BY_ROLE = {
  tanker: 1.15,
  ranger: 1.0,
  fast: 0.85,
  boss: 1.2,
};

const SAME_ROLE_COLLISION_GAP = 0.5;
const SAME_ROLE_STAGGER_STEP = 0.6;

function round3(value) {
  return Number(Number(value).toFixed(3));
}

function collidesMs(a, b) {
  return Math.round(Math.abs(a - b) * 1000) < Math.round(SAME_ROLE_COLLISION_GAP * 1000);
}

function normalizeWavePacing(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const byRole = new Map();
  for (const entry of entries) {
    const role = Object.hasOwn(MIN_INTERVAL_BY_ROLE, entry.spawn_role) ? entry.spawn_role : 'fast';
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(entry);
  }

  let changed = 0;
  for (const [role, group] of byRole.entries()) {
    const minInt = MIN_INTERVAL_BY_ROLE[role];
    const ordered = group
      .map((entry, idx) => ({ entry, idx, rawSd: Number(entry.start_delay || 0) }))
      .sort((a, b) => (a.rawSd - b.rawSd) || (a.idx - b.idx));
    const minSd = ordered[0].rawSd;
    const usedSds = [];
    for (const { entry, rawSd } of ordered) {
      const nextInterval = round3(Math.max(Number(entry.interval || 1), minInt));
      let nextSd = round3(Math.max(0, rawSd - minSd));
      while (usedSds.some((used) => collidesMs(used, nextSd))) {
        nextSd = round3(nextSd + SAME_ROLE_STAGGER_STEP);
      }
      usedSds.push(nextSd);

      const currentSd = Object.hasOwn(entry, 'start_delay') ? entry.start_delay : undefined;
      if (entry.interval !== nextInterval || currentSd !== nextSd) {
        entry.interval = nextInterval;
        entry.start_delay = nextSd;
        changed++;
      }
    }
  }
  return changed;
}

function applySpawnPacing(stages) {
  let changed = 0;
  for (const stage of stages) {
    if (!TARGET_ARCS.has(stage.arc_id)) continue;
    for (const wave of stage.waves || []) {
      changed += normalizeWavePacing(wave.entries);
    }
  }
  return changed;
}

if (require.main === module) {
  const filePath = path.resolve(__dirname, '../data/stages.json');
  const stages = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const changed = applySpawnPacing(stages);
  if (process.argv.includes('--write')) {
    fs.writeFileSync(filePath, JSON.stringify(stages, null, 2) + '\n');
    console.log(JSON.stringify({ mode: 'write', changed_entries: changed, file: filePath }));
  } else {
    assert.equal(changed, 0, `Expected 0 unnormalized Arc 1-5 pacing entries, found ${changed}`);
    console.log('PASS C279 campaign_spawn_pacing --check: 0 unnormalized entries');
  }
}

module.exports = {
  TARGET_ARCS,
  MIN_INTERVAL_BY_ROLE,
  SAME_ROLE_COLLISION_GAP,
  SAME_ROLE_STAGGER_STEP,
  applySpawnPacing,
  normalizeWavePacing,
};
