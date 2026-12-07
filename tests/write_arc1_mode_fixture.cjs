'use strict';
// Explicit test-only fixture, never consumed by the production client.
const fs = require('node:fs');
const path = require('node:path');
const {build} = require('../tools/arc1_mode_skills.cjs');
const root = path.resolve(__dirname, '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, 'data', name + '.json'), 'utf8'));
const bundle = build(root);
const progression = read('progression');
Object.assign(progression.enemy_framework.skill_atlas, bundle.skills);
Object.assign(progression.enemy_framework.loadout_templates, bundle.migration.loadout_templates);
const destination = path.resolve(root, '../tmp/c288-fixture.json');
const materialized = structuredClone(bundle.migration.stages);
for(const stage of materialized)for(const wave of stage.waves)for(const entry of wave.entries)for(const mode of ['epic','legend']){
    const override=entry.difficulty_overrides[mode];
    if(override.loadout_template_id){override.skills=structuredClone(bundle.migration.loadout_templates[override.loadout_template_id].fire);delete override.loadout_template_id;}
}
fs.mkdirSync(path.dirname(destination), {recursive:true});
fs.writeFileSync(destination, JSON.stringify({progression, stages:bundle.migration.stages, materialized_stages:materialized,
    baseline_stages:read('c239_arc1_migration').stages, enemies:read('enemies')}, null, 2) + '\n');
console.log('C288 explicit test fixture: ' + destination);
