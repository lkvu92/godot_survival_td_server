const fs = require('node:fs');
const path = require('node:path');

const ELEMENTS = new Set(['metal', 'water', 'wood', 'fire', 'earth']);

function bossFragmentRows(stage, talismans) {
    const match = /^stage_([1-8])_(05|10)$/.exec(stage.id);
    if (!match || !stage.is_boss) return [];
    const bosses = stage.waves.flatMap(wave => wave.entries.filter(entry => entry.boss));
    const elements = new Set(bosses.flatMap(entry => entry.elements || []));
    if (bosses.length !== 1 || elements.size !== 1 || !ELEMENTS.has([...elements][0])) {
        throw new Error(`Expected one fixed-element boss in ${stage.id}`);
    }
    const element = [...elements][0];
    const tier = Number(match[1]) <= 5 ? 'Hạ phẩm' : 'Trung phẩm';
    const candidates = talismans.filter(row => row.element === element && row.tier === tier);
    if (!candidates.length) throw new Error(`No ${tier} talisman for ${stage.id}/${element}`);
    return candidates.map(row => ({
        item_id: `talisman_fragment_${row.id}`, group: 'fragment',
        group_drop_rate: 0.3, weight: 1, drop_rate: 0.3 / candidates.length,
        min_qty: 1, max_qty: 3, base_quantity: 3,
        quantity_outcomes: [
            { quantity: 1, probability: 0.7 },
            { quantity: 2, probability: 0.2 },
            { quantity: 3, probability: 0.1 },
        ],
    }));
}

function authoredBossStages(root) {
    const result = new Map();
    for (let arc = 1; arc <= 7; arc++) {
        const source = JSON.parse(fs.readFileSync(path.join(root, 'data', `c239_arc${arc}_migration.json`), 'utf8'));
        for (const stage of source.stages) if (/^stage_[1-7]_(05|10)$/.test(stage.id)) result.set(stage.id, stage);
    }
    const arc8 = JSON.parse(fs.readFileSync(path.join(root, 'data', 'c287_ma_uyen_authoring.json'), 'utf8'));
    for (const stage of arc8.stages) if (/^stage_8_(05|10)$/.test(stage.id)) result.set(stage.id, stage);
    if (result.size !== 16) throw new Error(`Expected 16 boss reward stages, got ${result.size}`);
    return result;
}

function applyBossFragmentRows(levels, root = path.resolve(__dirname, '..')) {
    const stages = authoredBossStages(root);
    const talismans = JSON.parse(fs.readFileSync(path.join(root, 'data', 'talismans.json'), 'utf8'));
    for (const level of levels) {
        if (level.level_id !== 'legend' || !stages.has(level.stage_id)) continue;
        const existing = Array.isArray(level.boss_loot_table) ? level.boss_loot_table : [];
        level.boss_loot_table = existing.filter(row => row.group !== 'fragment').concat(bossFragmentRows(stages.get(level.stage_id), talismans));
    }
    return levels;
}

function applyModeCrystalTiers(levels) {
    const tierItems = { epic: 'talisman_heavenly_crystal_medium', legend: 'talisman_heavenly_crystal_high' };
    for (const level of levels) {
        if (String(level.stage_id).startsWith('stage_0')) continue;
        const desired = tierItems[level.level_id];
        if (!desired) continue;
        for (const table of [level.loot_table, level.boss_loot_table]) {
            if (!Array.isArray(table)) continue;
            for (const row of table) {
                if (typeof row.item_id === 'string' && /^talisman_heavenly_crystal(?:_medium|_high)?$/.test(row.item_id)) row.item_id = desired;
            }
        }
    }
    return levels;
}

function applyModeStoneTiers(levels) {
    for (const level of levels) {
        if (String(level.stage_id).startsWith('stage_0') || level.level_id !== 'legend') continue;
        for (const key of ['loot_table', 'boss_loot_table']) {
            if (Array.isArray(level[key])) level[key] = level[key].filter(row => !/^stone_(metal|water|wood|fire|earth)_medium$/.test(String(row.item_id || '')));
        }
    }
    return levels;
}

function applyExclusiveStoneGroup(levels) {
    for (const level of levels) {
        if (String(level.stage_id).startsWith('stage_0')) continue;
        for (const table of [level.loot_table, level.boss_loot_table]) {
            if (!Array.isArray(table)) continue;
            for (const row of table) {
                if (!/^(?:stone|rune)_(?:metal|water|wood|fire|earth)_(?:low|medium|high)$/.test(String(row.item_id || ''))) continue;
                row.group = 'rune';
                row.weight = Number(row.weight ?? row.drop_rate ?? 0);
            }
        }
    }
    return levels;
}

if (require.main === module) {
    const root = path.resolve(__dirname, '..');
    const filename = path.join(root, 'data', 'stage_levels.json');
    const levels = JSON.parse(fs.readFileSync(filename, 'utf8'));
    applyBossFragmentRows(levels, root);
    applyModeCrystalTiers(levels);
    applyModeStoneTiers(levels);
    applyExclusiveStoneGroup(levels);
    fs.writeFileSync(filename, (JSON.stringify(levels, null, 2) + '\n').replace(/\n/g, '\r\n'));
}

module.exports = { bossFragmentRows, authoredBossStages, applyBossFragmentRows, applyModeCrystalTiers, applyModeStoneTiers, applyExclusiveStoneGroup };
