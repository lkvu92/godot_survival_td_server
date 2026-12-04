const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { build } = require('../tools/ma_uyen_catalog.cjs');

const context = vm.createContext({});
const source = fs.readFileSync(require.resolve('../nakama/data/modules/seed.ts'), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
const bundle = build();
const { species, stages } = require('../data/c287_ma_uyen_authoring.json');
const framework = { version: 2, max_level: 200, species, skill_atlas: bundle.draft.skill };
assert.equal(context.validateEnemyFrameworkCatalog(framework), '');
assert.equal(stages.length, 10);
for (const stage of stages) {
    assert.equal(stage.waves.length, 20, stage.id);
    assert.equal(stage.waves.flatMap(w => w.entries).reduce((n, e) => n + e.count, 0), 241, stage.id);
    if (stage.is_boss) {
        const final = stage.waves[19].entries;
        assert.equal(final.reduce((n, e) => n + e.count, 0), 7, stage.id);
        assert.equal(final.filter(e => e.boss).reduce((n, e) => n + e.count, 0), 1, stage.id);
    }
}
const key = 'arc8_ma_vuong_s4';
for (const mutate of [
    row => { row.cast_events[0].warning_at = 1.9; },
    row => { row.cast_events[0].radius = -1; },
    row => { row.cast_events[0].hit_at = 0; },
    row => { row.cast_events[1].id = row.cast_events[0].id; },
    row => { row.levels[0].cast_events = []; },
]) {
    const invalid = structuredClone(framework);
    mutate(invalid.skill_atlas[key]);
    assert(context.validateEnemyFrameworkCatalog(invalid).includes(key));
}
console.log('PASS C287 server cast catalog: all skills accepted; five malformed variants rejected');
