/* Catalog integrity against current stage seed; no player data or DB writes. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),vm=require('node:vm');
const data=path.resolve(__dirname,'../data'),read=n=>JSON.parse(fs.readFileSync(path.join(data,n+'.json'),'utf8'));
const original=read('stages'),catalog=read('progression').enemy_framework;
const ranges={2:[[10,20],[10,20]],3:[[20,30],[15,30]],4:[[30,40],[25,40]],5:[[40,50],[35,50]],6:[[50,60],[45,60]],7:[[55,65],[55,65]]};
let stages=0,waves=0,entries=0;
for(let order=2;order<=7;order++){
 const module=order<=5?require('../tools/arc'+order+'_levelled_catalog.cjs'):require('../tools/arc67_levelled_catalog.cjs'),migration=order<=5?module.load():module.load(order);
 assert.deepEqual(order<=5?module.build():module.build(order),migration,'authored migration reproducible');assert.equal(migration.stages.length,10);
 for(const [id,species]of Object.entries(migration.species)){const actual={...catalog.species[id]};assert.deepEqual(actual,species);assert(!species.elements&&!species.skills&&!species.element);for(const stat of ['hp','atk','def','move_speed','attack_speed','attack_range'])assert(Number.isFinite(species.base_attributes[stat])&&Number.isFinite(species.growth_per_level[stat]));}
 for(const [stageIndex,stage] of migration.stages.entries()){stages++;const policy=require('../tools/c239_role_balance.cjs');const expected=policy.gateLevel(ranges[order][1],stageIndex+1);assert.equal(stage.level,expected);assert.equal(stage.stage_rules.required_user_level,policy.gateLevel(ranges[order][1],stageIndex+1));const old=original.find(s=>s.id===stage.id);assert(old&&old.arc_id===migration.arc_id);assert.equal(stage.waves.length,old.waves.length);assert.equal(stage.stage_rules.campaign_arc_order,order);
  for(const [i,w]of stage.waves.entries()){waves++;assert.equal(w.entries.length,old.waves[i].entries.length);for(const [j,e]of w.entries.entries()){entries++;const prior=old.waves[i].entries[j];assert.equal(e.count,prior.count);assert.equal(e.interval,prior.interval);assert.equal(e.start_delay,prior.start_delay||0);assert.equal(e.species_id,prior.species_id,stage.id);
   assert.equal(e.presentation_id,prior.presentation_id,stage.id);
   assert.equal(e.exp,prior.exp,stage.id);assert(!e.modifiers);assert(catalog.species[e.species_id]);
   const expectedLevel=stage.level;
   for(const row of [e,prior]){assert.equal(row.level,expectedLevel,stage.id);assert.equal(row.difficulty_overrides.epic.level,expectedLevel+3,stage.id);assert.equal(row.difficulty_overrides.legend.level,expectedLevel+5,stage.id);}
   const role=catalog.species[e.species_id].role;if(!e.boss){
    const species=catalog.species[e.species_id];
    assert.equal(species.formula_version,2);
    assert(species.base_attributes.attack_speed>=10,e.species_id);
    assert.equal(species.balance_x.at(-1).to_level,catalog.max_level);
    for(const k of ['hp','atk','def','move_speed','attack_speed'])
      assert.equal(species.balance_stats[k].at(-1).to_level,catalog.max_level);
   }else assert.equal(catalog.species[e.species_id].balance_profile,'element_boss');
   if(e.presentation_id && e.presentation_id!==catalog.species[e.species_id].visual_definition_id)assert(catalog.species[e.species_id].presentation_variants.includes(e.presentation_id),'presentation variant is explicitly bound to species');
   if(!e.boss){assert.equal(e.random_elements.count,1);assert.equal(e.random_elements.second_element_chance,order>=6?.1:0);for(const row of [e,...Object.values(e.difficulty_overrides)]){const map=catalog.loadout_templates[row.loadout_template_id];assert(map);for(const primary of e.random_elements.pool){assert(Array.isArray(map[primary]));for(const ref of map[primary]){const skill=catalog.skill_atlas[ref.skill_id];assert(skill&&skill.levels.some(l=>l.level===ref.level));assert(skill.element==='neutral'||skill.element===primary);}}}}
   else for(const row of [e,...Object.values(e.difficulty_overrides)])for(const ref of row.skills){const skill=catalog.skill_atlas[ref.skill_id];assert(skill&&skill.levels.some(l=>l.level===ref.level));assert(skill.element==='neutral'||e.elements.includes(skill.element));}
  }}
 }
}
for(const skill of Object.values(catalog.skill_atlas)){
 const type=skill.levels?.[0]?.payload?.type||'';
 if(type.startsWith('tiger_'))assert.equal(skill.element,'metal','Bach Ho native effect retains metal element');
 if(type.startsWith('vermilion_'))assert.equal(skill.element,'fire','Chu Tuoc native effect retains fire element');
}
const box=vm.createContext({});vm.runInContext(fs.readFileSync(path.join(data,'../nakama/data/modules/build/seed.js'),'utf8'),box);const validate=vm.runInContext('validateEnemyFrameworkCatalog',box);assert.equal(validate(catalog),'');
const invalid=structuredClone(catalog),template=Object.values(invalid.loadout_templates)[0],element=Object.keys(template)[0];template[element].push({skill_id:'missing_skill',level:1,slot:'attack_skill'});assert.notEqual(validate(invalid),'','server rejects missing template skills');
console.log(`PASS C239 campaign: ${stages} stages, ${waves} waves, ${entries} entries; independent species, preserved schedule/EXP, fixed-element atlas and early/late arc policies`);

// Later arcs publish their own species catalogs outside progression.enemy_framework.
const resistance = read('c306_boss_resistance').skill;
const visuals = new Set(read('enemies').map(enemy => enemy.id));
for (const order of [8, 9, 10]) {
    const authored = read(order === 8 ? 'c287_ma_uyen_authoring' : 'c301_thien_ma_authoring');
    const campaign = original.filter(stage => stage.stage_rules?.campaign_arc_order === order);
    assert.equal(new Set(campaign.map(stage => stage.id)).size, 10);
    assert.equal(campaign.length, 10);
    for (const stage of campaign) {
        const source = authored.stages.find(row => row.id === stage.id);
        assert(source && source.arc_id === stage.arc_id, stage.id);
        assert.equal(stage.waves.length, source.waves.length);
        // Ma Uyen's unlock gates remain 65–70 while combat levels span 65–74.
        if (order === 8) {
            assert.equal(stage.stage_rules.required_user_level, source.level, stage.id);
            assert.equal(stage.level, 64 + stage.order, stage.id);
        } else {
            assert.equal(stage.level, source.level, stage.id);
        }
        for (const [i, wave] of stage.waves.entries()) {
            const expected = source.waves[i].entries;
            assert.equal(wave.entries.length, expected.length);
            for (const [j, entry] of wave.entries.entries()) {
                const at = stage.id + '/wave ' + (i+1) + '/entry ' + (j+1);
                assert(Object.hasOwn(authored.species, entry.species_id), at + ': ' + entry.species_id);
                assert(visuals.has(authored.species[entry.species_id].visual_definition_id), at);
                const atlas = authored.skills ?? authored.skill_designs;
                for (const mode of [entry, ...Object.values(entry.difficulty_overrides)]) {
                    for (const ref of mode.skills) {
                        assert(Object.hasOwn(atlas, ref.skill_id) ||
                            (entry.boss && ref.skill_id === resistance.id), at + ': ' + ref.skill_id);
                    }
                }
                assert.equal(expected[j].level, source.level, at + ': authored level');
                assert.equal(entry.level, stage.level, at + ': normal');
                assert.equal(entry.difficulty_overrides.epic.level, stage.level + 3, at + ': epic');
                assert.equal(entry.difficulty_overrides.legend.level, stage.level + 5, at + ': legend');
                for (const key of ['species_id', 'boss', 'count', 'interval', 'start_delay', 'exp']) {
                    assert.equal(entry[key], expected[j][key], at + ': ' + key);
                }
                entries++;
            }
            waves++;
        }
        stages++;
    }
}
const {sourceId} = require('../tools/c239_source_id.cjs');
assert.equal(sourceId({enemy_id:'legacy'}, {}, 'fixture'), 'legacy');
assert.equal(sourceId({species_id:'imp'}, {imp:{visual_set_id:'flame_imp'}}, 'fixture'), 'flame_imp');
assert.throws(() => sourceId({species_id:'missing',enemy_id:'legacy'}, {}, 'fixture'), /unknown species_id/);
assert.throws(() => sourceId({species_id:'a2_snow_mage',presentation_id:'unknown'}, catalog.species, 'fixture'), /invalid presentation_id/);
console.log('PASS Arc 2-10: ' + stages + ' stages, ' + waves + ' waves, ' + entries + ' entries');
