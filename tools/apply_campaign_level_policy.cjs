/* Rebuild Arc 1-8 authoring levels without changing waves, skills or rewards. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { arcs: campaignRanges, stageLevel, gateLevel } = require('./c239_role_balance.cjs');

const data = path.resolve(__dirname, '../data');
const read = name => JSON.parse(fs.readFileSync(path.join(data, name + '.json'), 'utf8'));
const write = (name, value) => fs.writeFileSync(path.join(data, name + '.json'), JSON.stringify(value, null, 2) + '\n');
const arcs = read('arcs');
const stages = read('stages');
for (const arc of arcs) {
    const range = campaignRanges[arc.id];
    if (!range) continue;
    arc.level_min = range[1][0];
    arc.level_max = range[1][1];
    const rows = stages.filter(stage => stage.arc_id === arc.id);
    assert.equal(rows.length, 10, arc.id);
    for (const stage of rows) {
        stage.level = stageLevel(range[0], Number(stage.order));
        stage.stage_rules ||= {};
        stage.stage_rules.required_user_level = gateLevel(range[1], Number(stage.order));
    }
}
write('arcs', arcs);
write('stages', stages);

const maUyen = read('c287_ma_uyen_authoring');
const range = [65, 70];
assert.equal(maUyen.arc.id, 'arc_ma_uyen');
assert.equal(maUyen.stages.length, 10);
maUyen.arc.level_min = range[0];
maUyen.arc.level_max = range[1];
for (const stage of maUyen.stages) {
    const number = Number(stage.order);
    const level = stageLevel(range, number);
    stage.level = level;
    stage.stage_rules.required_user_level = number === 10 ? range[1] : range[0] + Math.floor((number - 1) / 2);
    for (const wave of stage.waves) {
        for (const entry of wave.entries) {
            entry.level = level;
            assert(entry.difficulty_overrides?.epic && entry.difficulty_overrides?.legend, stage.id);
            entry.difficulty_overrides.epic.level = level + 3;
            entry.difficulty_overrides.legend.level = level + 5;
        }
    }
}
write('c287_ma_uyen_authoring', maUyen);
console.log('PASS Arc 1-8 level policy authoring: 80 stages');
