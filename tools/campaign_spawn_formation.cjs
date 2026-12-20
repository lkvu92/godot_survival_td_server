// C227: server-authored formation metadata, independent of combat stat tuning.
const TANKERS = new Set(['horn_cactus', 'frost_knight', 'frost_giant', 'lava_brute',
  'ent_protector', 'shield_sentinel', 'granite_colossus']);
const LEADS = {tanker: 0, ranger: 2.5, fast: 1.5, boss: 2};
const CAMPAIGN_ARCS = new Set(['arc_flame_frontier', 'arc_frozen_realm', 'arc_verdant_realm',
  'arc_iron_bastion', 'arc_titan_realm', 'arc_ngu_to_quy_khu', 'arc_van_yeu_co_linh']);

const {sourceId} = require('./c239_source_id.cjs');
function applySpawnFormation(stages, enemies, species = require('../data/progression.json').enemy_framework.species) {
  const definitions = new Map(enemies.map(enemy => [enemy.id, enemy]));
  let changed = 0;
  for (const stage of stages) {
    if (!CAMPAIGN_ARCS.has(stage.arc_id)) continue;
    for (const wave of stage.waves) for (const entry of wave.entries) {
      const visualId = sourceId(entry, species, stage.id);
      const enemy = definitions.get(visualId);
      if (!enemy) throw Error(`Unknown formation enemy: ${visualId}`);
      const role = entry.boss || enemy.is_boss ? 'boss'
        : (TANKERS.has(visualId.replace(/^arc6_/, '')) || /^arc7_co_giap_long_te_/.test(visualId)) ? 'tanker'
        : enemy.attack_type === 'ranged' ? 'ranger' : 'fast';
      if (entry.spawn_role !== role || entry.formation_lead_seconds !== LEADS[role]) changed++;
      entry.spawn_role = role;
      entry.formation_lead_seconds = LEADS[role];
    }
  }
  return changed;
}

module.exports = {applySpawnFormation, LEADS};
