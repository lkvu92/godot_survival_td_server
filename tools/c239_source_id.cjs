const assert = require('node:assert/strict');

// Resolve art and native bindings without changing the stage or its combat identity.
function sourceId(entry, species, stageId) {
    if (!Object.hasOwn(entry, 'species_id')) {
        assert(entry.enemy_id, stageId + ': missing species_id or legacy enemy_id');
        return entry.enemy_id;
    }
    const id = entry.species_id;
    assert(Object.hasOwn(species, id), stageId + ': unknown species_id ' + id);
    const definition = species[id];
    const primary = definition.visual_definition_id ?? definition.visual_set_id;
    const visual = entry.presentation_id ?? primary;
    assert(visual && (visual === primary ||
        definition.presentation_variants?.includes(visual)),
        stageId + ': invalid presentation_id ' + visual + ' for ' + id);
    return visual;
}

// Older arc generators still supply economy and display rows. Keep migrated waves intact.
function mergeStageRow(key, current, replacement) {
    if (!replacement) return current;
    if (key === 'stages' && current.stage_rules?.enemy_framework_version === 2 &&
        replacement.stage_rules?.enemy_framework_version !== 2) return current;
    return replacement;
}

module.exports = {sourceId, mergeStageRow};
