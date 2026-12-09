const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyBossFragmentRows, applyModeCrystalTiers, applyModeStoneTiers, applyExclusiveStoneGroup } = require('./stage_boss_fragments.cjs');

function build(root = path.resolve(__dirname, '..')) {
    const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));
    const authored = read('c287_ma_uyen_authoring');
    const previousLevels = read('stage_levels');
    const recommendedPower = read('c287_ma_uyen_recommended_power');
    const atlas = JSON.parse(fs.readFileSync(path.resolve(root, '../client/data/atlas_registry.json'), 'utf8'));
    const draft = { catalog: {}, visual_set: {}, visual_asset: {}, skill: {}, stage_entry: {} };
    const asset_sources = {};
    const slots = ['avatar', 'idle', 'run', 'attack', 'hit', 'die'];
    for (const [id, species] of Object.entries(authored.species)) {
        const isBoss = species.role === 'boss';
        const { visual_definition_id, role, ...stats } = species;
        assert.equal(visual_definition_id, id);
        assert(atlas.enemy_presentations[id]?.portrait);
        assert(atlas.spritesheet_sources[id]);
        asset_sources[id] = { portrait: atlas.enemy_presentations[id].portrait, sheets: atlas.spritesheet_sources[id] };
        draft.catalog[id] = { ...stats, visual_set_id: id, kind: isBoss ? 'boss' : 'creep' };
        draft.visual_set[id] = {
            display_name: species.display_name,
            attack_type: role === 'ranger' || isBoss ? 'ranged' : 'melee',
            visual_scale: isBoss ? 0.48 : id === 'ma_linh_ha' ? 0.221 : 0.26,
            is_boss: isBoss,
        };
        for (const slot of slots) {
            const resource = slot === 'avatar' ? asset_sources[id].portrait : asset_sources[id].sheets[slot]?.path;
            assert(resource?.startsWith('res://') && fs.existsSync(path.resolve(root, '../client', resource.slice(6))), id + '/' + slot);
            draft.visual_asset[id + '_' + slot] = { visual_set_id: id, slot, source_id: id };
        }
    }
    for (const [id, skill] of Object.entries(authored.skill_designs)) {
        assert.equal(skill.levels.length, 3, id);
        const common = { id, display_name: skill.display_name, element: skill.element, levels: skill.levels };
        if (skill.executor === 'enemy_trait') {
            draft.skill[id] = { ...common, kind: 'native', executor: 'enemy_trait' };
        } else {
            assert.equal(skill.executor, 'locked_area', id);
            draft.skill[id] = { ...common, kind: 'area', cast_events: skill.cast_events, damage_type: skill.kind === 'basic' ? 'basic' : 'normal' };
        }
    }
    draft.skill.boss_elemental_resistance=structuredClone(require('../data/c306_boss_resistance.json').skill);
    const difficulties = ['normal', 'epic', 'legend'];
    const levels = [];
    const stages = authored.stages.map((stage, index) => {
        for (const [rank, difficulty] of difficulties.entries()) {
            const sourceId = `stage_7_${String(index + 1).padStart(2, '0')}_${difficulty}`;
            const source = previousLevels.find(row => row.id === sourceId);
            assert(source, sourceId);
            const preceding = index === 0 ? 'stage_7_10' : authored.stages[index - 1].id;
            levels.push({
                ...structuredClone(source), id: stage.id + '_' + difficulty, stage_id: stage.id,
                recommended_power: recommendedPower[stage.id + '|' + difficulty].power,
                description: 'Ma Uyên',
                enemy_modifiers: {},
                stage_rules: { recommendation: { model: 'godot_framework_v2_full_run_mortal_v1', reference_hero_level: recommendedPower[stage.id + '|' + difficulty].reference_hero_level, clear_rate_target: 0.8, seeds: 5, checkpoint_wave: recommendedPower[stage.id + '|' + difficulty].checkpoint_wave, mode_floor_policy: 'normal_measured_epic_115pct_legend_125pct_v1' } },
                unlock_condition: rank === 0 ? { stage_id: preceding, level_id: 'normal' } :
                    { stage_id: stage.id, level_id: difficulties[rank - 1] },
            });
        }
        const waves = stage.waves.map(wave => {
            wave.entries.forEach((entry, indexOfEntry) => {
                const { species_id, ...values } = entry;
                assert(draft.catalog[species_id], species_id);
                for (const loadout of [entry, ...Object.values(entry.difficulty_overrides)]) {
                    for (const ref of loadout.skills) {
                        const skill = draft.skill[ref.skill_id];
                        assert(skill && skill.levels.some(row => row.level === ref.level), ref.skill_id);
                        assert(skill.element === 'neutral' || entry.elements.includes(skill.element));
                    }
                }
                const id = `${stage.id}_${wave.wave_id}_${indexOfEntry}`;
                draft.stage_entry[id] = {
                    ...values, stage_id: stage.id, wave_index: wave.wave_index - 1,
                    entry_index: indexOfEntry, enemy_id: species_id,
                };
            });
            return { ...wave, entries: [] };
        });
        return { ...stage, waves };
    });
    assert.equal(stages.length, 10);
    assert.equal(stages.reduce((sum, stage) => sum + stage.waves.length, 0), 200);
    assert.equal(levels.length, 30);
    applyBossFragmentRows(levels, root);
    applyModeCrystalTiers(levels);
    applyModeStoneTiers(levels);
    applyExclusiveStoneGroup(levels);
    return { arcs: [authored.arc], stages, stage_levels: levels, asset_sources, draft };
}

if (require.main === module) {
    const bundle = build();
    process.stdout.write(JSON.stringify(bundle, null, 2) + '\n');
}
module.exports = { build };
