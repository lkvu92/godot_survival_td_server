'use strict';

// C288: build a reviewable bundle; never mutate seed inputs or publish a catalog.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const MODES = ['epic', 'legend'];
const BEHAVIOURS = ['ember', 'burst', 'dash', 'trail', 'charge_shot', 'follow_shot',
    'shell_window', 'outer_ring', 'core_check', 'phase_meteor', 'formation', 'reverse_formation'];
const clone = value => structuredClone(value);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function validate(authoring) {
    assert.equal(authoring.version, 1, 'Unsupported authoring version');
    assert.equal(authoring.runtime_schema, 1, 'Unsupported runtime schema');
    assert.equal(authoring.arc_id, 'arc_flame_frontier', 'Arc order 1 is arc_flame_frontier');
    assert.equal(Object.keys(authoring.species).length, 6);
    assert.equal(Object.keys(authoring.skills).length, 12);
    const used = new Set();
    const behaviours = new Set();
    const finite = (value, location) => {
        if (typeof value === 'number') assert(Number.isFinite(value) && value >= 0, location);
        else if (Array.isArray(value)) value.forEach((item, i) => finite(item, `${location}[${i}]`));
        else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) finite(item, `${location}.${key}`);
    };
    finite(authoring, 'authoring');
    for (const [species, modes] of Object.entries(authoring.species)) {
        assert(species.startsWith('a1_'), species);
        assert.deepEqual(Object.keys(modes).sort(), [...MODES].sort());
        for (const mode of MODES) {
            const id = modes[mode], skill = authoring.skills[id];
            assert(skill && skill.id === id && !used.has(id), `Missing/duplicate skill ${id}`);
            used.add(id);
            assert.equal(skill.kind, 'native');
            assert.equal(skill.executor, 'enemy_trait');
            assert.equal(skill.levels.length, 1, 'Additions do not scale twice with difficulty');
            assert.equal(skill.levels[0].level, 1);
            const payload = skill.levels[0].payload, p = payload.params;
            assert.equal(payload.id, `arc_mode_${mode}`);
            assert.equal(payload.element, skill.element);
            assert.equal(p.schema_version, 1);
            assert(BEHAVIOURS.includes(p.behaviour), p.behaviour);
            assert(!behaviours.has(p.behaviour), `Duplicate behaviour ${p.behaviour}`);
            behaviours.add(p.behaviour);
            assert(p.timing.windup > 0 && p.timing.initial_delay > 0);
            assert(p.timing.cooldown > 0 || p.trigger.once === true);
            assert(p.geometry.shape && p.trigger.event && p.visual.binding);
            assert.equal(p.damage.element, skill.element);
            assert.equal(skill.element, p.damage.coefficient === 0 ? 'neutral' : 'fire');
            assert.equal(p.limits.allow_crit, false);
            assert.equal(p.limits.inherit_basic_effects, false);
            assert.equal(p.target.retarget, false);
            assert(p.arena_limits.evade_speed_min > 0 && p.arena_limits.evade_padding > 0);
            if (p.damage.tick_count) {
                assert.equal(p.damage.tick_count, 4);
                assert.equal(p.damage.tick_interval, .5);
                assert.equal(p.damage.first_tick_after, .5);
                assert.equal(p.duration, 2);
            }
            if (p.geometry.shape === 'annulus') assert(p.geometry.inner_radius < p.geometry.radius);
            if (p.trigger.once) assert(p.trigger.threshold > 0 && p.trigger.threshold < 1);
        }
    }
    assert.equal(behaviours.size, BEHAVIOURS.length);
    assert.equal(authoring.limits.creep_hazard_tokens, 8);
    return authoring;
}

function additions(authoring, species, mode) {
    const binding = authoring.species[species];
    assert(binding, `Unexpected Arc 1 species ${species}`);
    return (mode === 'epic' ? [binding.epic] : [binding.epic, binding.legend])
        .map(skill_id => ({ skill_id, level: 1, slot: 'generic_skills' }));
}

function appendSkills(list, refs) {
    assert(Array.isArray(list), 'Expected explicit loadout');
    const ids = new Set(refs.map(ref => ref.skill_id));
    // Strip our own additions for deterministic, idempotent regeneration only.
    return [...list.filter(ref => !ids.has(ref.skill_id)), ...clone(refs)];
}

function buildMigration(input, authoring) {
    validate(authoring);
    assert.equal(input.arc_id, authoring.arc_id);
    assert.equal(input.stages.length, 10);
    const result = clone(input);
    const known = new Set(Object.keys(authoring.skills));
    let entries = 0;
    for (const stage of result.stages) {
        assert.equal(stage.arc_id, authoring.arc_id);
        for (const wave of stage.waves) for (const entry of wave.entries) {
            entries++;
            assert(authoring.species[entry.species_id], entry.species_id);
            const elements = entry.elements || entry.random_elements?.pool;
            assert.deepEqual(elements, ['fire'], 'Do not change element policy to admit new skills');
            const normal = entry.loadout_template_id ? result.loadout_templates[entry.loadout_template_id] : { inline: entry.skills };
            assert(normal && Object.values(normal).every(refs => refs.every(ref => !known.has(ref.skill_id))), 'Normal was contaminated');
            for (const mode of MODES) {
                const override = entry.difficulty_overrides[mode];
                assert(override, `Missing ${mode} override`);
                const refs = additions(authoring, entry.species_id, mode);
                if (override.loadout_template_id) {
                    const template = clone(result.loadout_templates[override.loadout_template_id]);
                    assert(template?.fire, 'Missing explicit fire loadout');
                    const base = template.fire.filter(ref => !known.has(ref.skill_id));
                    template.fire = base;
                    const hash = crypto.createHash('sha256').update(JSON.stringify(template)).digest('hex').slice(0, 16);
                    const id = `c288_${entry.species_id}_${mode}_${hash}`;
                    template.fire = appendSkills(base, refs);
                    if (result.loadout_templates[id]) assert.deepEqual(result.loadout_templates[id], template, 'Template ID collision');
                    result.loadout_templates[id] = template;
                    override.loadout_template_id = id;
                } else override.skills = appendSkills(override.skills, refs);
            }
        }
    }
    assert(entries > 0);
    return { migration: result, skills: clone(authoring.skills), summary: {
        arc_id: authoring.arc_id, stages: result.stages.length, entries, skills: known.size,
        status: 'REVIEW_BUNDLE_NOT_PUBLISHED', runtime_gate: 'C288 client/server admission and runtime tests required',
    } };
}

function buildUnretimed(root = path.resolve(__dirname, '..')) {
    return buildMigration(read(path.join(root, 'data/c239_arc1_migration.json')),
        read(path.join(root, 'data/c288_arc1_mode_skills.json')));
}

function build(...args){return require('./enemy_cast_policy.cjs').bundle(buildUnretimed(...args));}
if (require.main === module) {
    const args = process.argv.slice(2);
    assert(args.length === 0 || (args.length === 2 && args[0] === '--out'), 'Usage: node tools/arc1_mode_skills.cjs [--out review-bundle.json]');
    const bundle = build();
    if (args.length) {
        const destination = path.resolve(args[1]);
        assert(!fs.existsSync(destination), 'Refuse to overwrite an existing file');
        fs.writeFileSync(destination, JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' });
    }
    console.log(JSON.stringify(bundle.summary));
}

module.exports = { validate, buildMigration, build, additions };
