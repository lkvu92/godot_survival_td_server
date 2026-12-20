const fs = require('node:fs');
const path = require('node:path');
const {isCampaignArc} = require('./campaign_wave_roles.cjs');
const LEVELING = JSON.parse(fs.readFileSync(path.join(__dirname,'../data/progression.json'),'utf8').replace(/^\uFEFF/,'')).combat_leveling;
if(!LEVELING||LEVELING.version!==1||!Number.isSafeInteger(LEVELING.max_level)||LEVELING.max_level<1||LEVELING.max_level>500
 ||!Array.isArray(LEVELING.exp_required)||LEVELING.exp_required.length!==LEVELING.max_level
 ||LEVELING.exp_required.some((n,i)=>!Number.isSafeInteger(n)||(i===LEVELING.max_level-1?n!==0:n<1)))throw Error('Invalid server combat leveling rules');

function getWaveExp(wave) {
  if (!Number.isInteger(wave) || wave < 1 || wave >= LEVELING.max_level) throw new Error('Invalid in-run wave');
  return LEVELING.exp_required[wave-1];
}

function allocate(entries, target, parts) {
  const count = entries.reduce((sum, e) => sum + e.count, 0);
  if (!count || target < count) throw new Error('Insufficient EXP for positive per-creep rewards');
  const base = Math.floor(target / count);
  let extra = target % count;
  for (const entry of entries) {
    const high = Math.min(entry.count, extra);
    extra -= high;
    const values = [];
    for (const [amount, exp] of [[high, base + 1], [entry.count - high, base]]) {
      if (!amount) continue;
      const clone = JSON.parse(JSON.stringify(entry));
      clone.count = amount;
      if (clone.species_id) clone.exp = exp;
      else clone.modifiers = {...clone.modifiers, exp};
      values.push(clone);
    }
    parts.set(entry, values);
  }
}

function rebalanceWaveExp(stages) {
  let changed = 0;
  for (const stage of stages) {
    if (!isCampaignArc(stage.arc_id)) continue;
    for (const [index, wave] of stage.waves.entries()) {
      const target = getWaveExp(index + 1);
      const current = wave.entries.reduce((sum, e) => sum + e.count * Number(e.exp ?? e.modifiers?.exp ?? 0), 0);
      if (current === target) continue;
      const parts = new Map();
      const bosses = wave.entries.filter(e => e.boss);
      const minions = wave.entries.filter(e => !e.boss);
      if (bosses.length && minions.length) {
        const bossShare = Math.round(target * 0.75);
        allocate(bosses, bossShare, parts);
        allocate(minions, target - bossShare, parts);
      } else {
        allocate(wave.entries, target, parts);
      }
      // Keep primary entry indexes stable for configured boss skill eligibility.
      wave.entries = wave.entries.map(e => parts.get(e)[0]).concat(wave.entries.flatMap(e => parts.get(e).slice(1)));
      changed++;
    }
  }
  return changed;
}

if (require.main === module) {
  const mode = process.argv[2];
  if (!['--check', '--write'].includes(mode)) throw new Error('Use --check or --write');
  const file = path.join(__dirname, '../data/stages.json');
  const stages = JSON.parse(fs.readFileSync(file, 'utf8'));
  const changed = rebalanceWaveExp(stages);
  if (mode === '--write') {
    if (changed) fs.writeFileSync(file, JSON.stringify(stages, null, 2) + '\n');
    console.log(`Updated EXP allocations in ${changed} waves; creature counts preserved`);
  } else {
    console.log(`${changed ? 'FAIL' : 'PASS'} campaign EXP: ${changed} mismatched waves`);
    if (changed) process.exitCode = 1;
  }
}

module.exports = {getWaveExp, rebalanceWaveExp};
