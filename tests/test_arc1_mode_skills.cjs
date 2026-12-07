'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validate, buildMigration, additions } = require('../tools/arc1_mode_skills.cjs');
const vm = require('node:vm');
const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, '../data', name + '.json'), 'utf8'));
const source = read('c239_arc1_migration'), authoring = read('c288_arc1_mode_skills');
const original = structuredClone(source), originalAuthoring = structuredClone(authoring);
const { migration, skills, summary } = buildMigration(source, authoring);
assert.deepEqual(source, original, 'Builder must not mutate source');
assert.deepEqual(authoring, originalAuthoring, 'Builder must not mutate authoring');
assert.deepEqual(buildMigration(migration, authoring).migration, migration, 'Idempotent regeneration');
assert.equal(summary.skills, 12);
assert.equal(summary.stages, 10);
const resolve = (doc, entry, mode) => {
    const record = mode === 'normal' ? entry : entry.difficulty_overrides[mode];
    return record.loadout_template_id ? doc.loadout_templates[record.loadout_template_id].fire : record.skills;
};
let entries = 0;
for (let si = 0; si < source.stages.length; si++) {
    const beforeStage = source.stages[si], afterStage = migration.stages[si];
    assert.deepEqual({ ...beforeStage, waves: null }, { ...afterStage, waves: null });
    for (let wi = 0; wi < beforeStage.waves.length; wi++) {
        const beforeWave = beforeStage.waves[wi], afterWave = afterStage.waves[wi];
        assert.deepEqual({ ...beforeWave, entries: null }, { ...afterWave, entries: null });
        assert.equal(beforeWave.entries.length, afterWave.entries.length);
        for (let ei = 0; ei < beforeWave.entries.length; ei++) {
            const before = beforeWave.entries[ei], after = afterWave.entries[ei]; entries++;
            assert.deepEqual({ ...before, difficulty_overrides: null }, { ...after, difficulty_overrides: null }, 'Normal and spawn economics preserved');
            assert.deepEqual(resolve(source, before, 'normal'), resolve(migration, after, 'normal'));
            for (const mode of ['epic', 'legend']) {
                assert.deepEqual({ ...before.difficulty_overrides[mode], skills: null, loadout_template_id: null },
                    { ...after.difficulty_overrides[mode], skills: null, loadout_template_id: null });
                assert.deepEqual(resolve(migration, after, mode), [...resolve(source, before, mode), ...additions(authoring, before.species_id, mode)]);
            }
        }
    }
}
for (const [id, template] of Object.entries(source.loadout_templates)) assert.deepEqual(migration.loadout_templates[id], template, 'Existing template preserved, including unused elemental branches');
assert.deepEqual(migration.species, source.species);
for (const mutate of [
    x => x.runtime_schema = 2,
    x => Object.values(x.skills)[0].levels[0].payload.params.timing.windup = NaN,
    x => Object.values(x.skills)[0].levels[0].payload.params.damage.coefficient = -1,
    x => Object.values(x.skills)[0].levels[0].payload.params.damage.element = 'water',
    x => Object.values(x.skills)[0].levels[0].payload.params.behaviour = 'unknown',
    x => Object.values(x.skills)[0].levels[0].payload.params.limits.allow_crit = true,
    x => Object.values(x.skills)[0].levels.push({ level: 2 }),
]) {
    const invalid = structuredClone(authoring); mutate(invalid);
    assert.throws(() => validate(invalid));
}
const invalidElement = structuredClone(source);
invalidElement.stages[0].waves[0].entries[0].random_elements.pool = ['water'];
assert.throws(() => buildMigration(invalidElement, authoring));
const contaminated = structuredClone(source), entry = contaminated.stages[0].waves[0].entries[0];
contaminated.loadout_templates[entry.loadout_template_id].fire.push(additions(authoring, entry.species_id, 'epic')[0]);
assert.throws(() => buildMigration(contaminated, authoring));
assert.equal(Object.keys(skills).length, 12);
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/seed.js'), 'utf8'), context);
const nativeValid = vm.runInContext('validNativeSkillPayload', context);
for (const skill of Object.values(skills)) {
    assert(nativeValid(skill, skill.levels[0].payload), `Native runtime admission: ${skill.id}`);
    for (const mutate of [
        p => p.params.schema_version = 2,
        p => p.params.geometry = null,
        p => p.params.damage.element = 'water',
        p => p.params.limits.allow_crit = true,
        p => p.params.timing.windup = 0,
        p => p.params.timing.windup = Infinity,
        p => p.element = 'unknown',
        p => p.params.trigger.event = 'unsupported',
        p => p.params.interrupt.control_recovery = 0,
        p => p.params.arena_limits.token_retry_max = 0,
        p => p.params.arena_limits.evade_speed_min = 0,
        p => p.params.arena_limits.evade_padding = 0,
    ]) {
        const invalid = structuredClone(skill.levels[0].payload);
        mutate(invalid);
        assert.equal(nativeValid(skill, invalid), false, skill.id);
    }
}
assert.equal(authoring.limits.evade_speed_min,Math.min(...read('heroes').map(h=>h.attributes.move_speed))*.7,'Reaudit counterplay if the supported hero speed floor changes');
console.log(`PASS C288 authoring: ${entries} entries, Normal and protected fields preserved, exact E/L additions, immutable/idempotent build and invalid config rejection`);
