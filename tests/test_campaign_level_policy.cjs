const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { arcs: ranges, stageLevel, gateLevel } = require('../tools/c239_role_balance.cjs');
const root = path.resolve(__dirname, '../data');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8'));

assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => stageLevel([1, 10], n)),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const seedArcs = read('arcs');
const seedStages = read('stages');
let checkedStages = 0;
let checkedEntries = 0;
for (let order = 1; order <= 8; order++) {
    const migration = order === 8 ? read('c287_ma_uyen_authoring') : read(`c239_arc${order}_migration`);
    const arcId = order === 8 ? migration.arc.id : migration.arc_id;
    const range = order === 8 ? [[65, 70], [65, 70]] : ranges[arcId];
    assert(range && migration.stages.length === 10, arcId);
    const arc = order === 8 ? migration.arc : seedArcs.find(row => row.id === arcId);
    assert.equal(arc.level_min, range[1][0], arcId);
    assert.equal(arc.level_max, range[1][1], arcId);
    let bosses = 0;
    for (const stage of migration.stages) {
        const creepLevel = order <= 6 ? require("../tools/c239_awakened.cjs").level(order,stage.order) : null;
        const required = order === 8 ? (stage.order === 10 ? 70 : 65 + Math.floor((stage.order - 1) / 2)) : gateLevel(range[1], Number(stage.order));
        assert.equal(stage.level, required, stage.id);
        assert.equal(stage.stage_rules.required_user_level, required, stage.id);
        if (order <= 7) {
            const seed = seedStages.find(row => row.id === stage.id);
            assert(seed && seed.level === required && seed.stage_rules.required_user_level === required, stage.id);
        }
        for (const wave of stage.waves) {
            for (const entry of wave.entries) {
                const expected = entry.boss ? required : (creepLevel ?? required);
                assert.equal(entry.level, expected, stage.id);
                assert.equal(entry.difficulty_overrides.epic.level, expected + 3, stage.id);
                assert.equal(entry.difficulty_overrides.legend.level, expected + 5, stage.id);
                if (order === 8) assert(entry.difficulty_overrides.legend.skills.length > entry.difficulty_overrides.epic.skills.length,
                    `${stage.id}: Legend retains its additional skill`);
                if (entry.boss) bosses++;
                checkedEntries++;
            }
        }
        checkedStages++;
    }
    assert(bosses > 0, `${arcId} must check boss levels`);
}
console.log(`PASS campaign levels: ${checkedStages} stages, ${checkedEntries} creep/boss entries across Arc 1-8`);
