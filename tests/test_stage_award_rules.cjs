const assert = require('node:assert/strict');
const { authoredBossStages, applyBossFragmentRows, applyModeCrystalTiers, applyModeStoneTiers, applyExclusiveStoneGroup } = require('../tools/stage_boss_fragments.cjs');
const { build } = require('../tools/ma_uyen_catalog.cjs');
const talismans = require('../data/talismans.json');
const seeded = require('../data/stage_levels.json');
const stages = authoredBossStages(require('node:path').resolve(__dirname, '..'));
const arc8 = build().stage_levels;
const all = seeded.concat(arc8);
const allowedStone = { normal: /^stone_(metal|water|wood|fire|earth)_low$/, epic: /^stone_(metal|water|wood|fire|earth)_medium$/, legend: /^rune_(metal|water|wood|fire|earth)_high$/ };
const crystal = { normal: 'talisman_heavenly_crystal', epic: 'talisman_heavenly_crystal_medium', legend: 'talisman_heavenly_crystal_high' };
for (const level of all.filter(row => !String(row.stage_id).startsWith('stage_0'))) {
    const rewards = [...level.loot_table, ...level.boss_loot_table];
    for (const row of rewards) {
        const id = String(row.item_id || '');
        if (row.group === 'fragment') assert(level.level_id === 'legend' && /^stage_[1-8]_(05|10)$/.test(level.stage_id), `${level.stage_id}/${level.level_id}`);
        if (/^(stone_|rune_)/.test(id)) {
            assert(allowedStone[level.level_id].test(id), `${level.stage_id}/${level.level_id}: ${id}`);
            assert.equal(row.group, 'rune', `${level.stage_id}/${level.level_id}: stone options must be exclusive`);
            assert.equal(row.weight, row.drop_rate, `${level.stage_id}/${level.level_id}: stone selection uses authored weight`);
        }
        if (id.startsWith('talisman_heavenly_crystal')) assert.equal(id, crystal[level.level_id], `${level.stage_id}/${level.level_id}`);
        assert(!id.startsWith('huyen_thiet_'), `${level.stage_id}/${level.level_id}`);
    }
}

for (const [stageId, stage] of stages) {
    const boss = stage.waves.flatMap(wave => wave.entries).find(entry => entry.boss);
    const element = boss.elements[0];
    const tier = Number(stageId.match(/^stage_(\d+)_/)[1]) <= 5 ? 'Hạ phẩm' : 'Trung phẩm';
    for (const mode of ['normal', 'epic', 'legend']) {
        const level = all.find(row => row.stage_id === stageId && row.level_id === mode);
        assert(level, `${stageId}/${mode}`);
        const fragments = level.boss_loot_table.filter(row => row.group === 'fragment');
        if (mode !== 'legend') { assert.equal(fragments.length, 0, `${stageId}/${mode}`); continue; }
        assert(fragments.length > 0, stageId);
        for (const fragment of fragments) {
            const talisman = talismans.find(row => `talisman_fragment_${row.id}` === fragment.item_id);
            assert(talisman && talisman.tier === tier && talisman.element === element, `${stageId}/${fragment.item_id}`);
            assert.equal(fragment.group_drop_rate, .3);
            assert.equal(fragment.min_qty, 1);
            assert.equal(fragment.max_qty, 3);
            assert.deepEqual(fragment.quantity_outcomes, [{quantity:1,probability:.7},{quantity:2,probability:.2},{quantity:3,probability:.1}]);
        }
    }
}
const copy = structuredClone(seeded);
applyBossFragmentRows(copy);
applyModeCrystalTiers(copy);
applyModeStoneTiers(copy);
applyExclusiveStoneGroup(copy);
assert.deepEqual(copy, seeded, 'Boss reward authoring is idempotent');
console.log('PASS stage awards: one stone element per clear, 3 stone/crystal mode tiers, 16 Legend boss stages with correct element/tier, 30% fragment group chance and 70/20/10 quantity outcomes');
