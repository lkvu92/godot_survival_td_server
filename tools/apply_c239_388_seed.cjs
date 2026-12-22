// One-time conversion of pre-388 JSON inputs. Refuse partial conversions.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {scale,profile,awakened,level,setLevel,compose} = require('./c239_awakened.cjs');
const file = key => path.join(__dirname,'../data',key+'.json');
const read = key => JSON.parse(fs.readFileSync(file(key),'utf8'));
const progression = read('progression'), engine = read('c310_stat_engine_v2_profiles');
const stages = read('stages'), species = progression.enemy_framework.species;
Object.assign(progression.combat_speed,{version:2,enemy_source_unit:'spd_points'});
const original = structuredClone(species);
assert(!Object.keys(original).some(id=>id.startsWith('a6_awakened_')), 'Already converted');
const output = {progression,stages,c310_stat_engine_v2_profiles:engine};
for (let arc=1;arc<=6;arc++) {
    const name = 'c239_arc'+arc+'_migration';
    const migration = output[name] = read(name);
    for(const id of Object.keys(migration.species)) {
        if (original[id].role==='boss') migration.species[id]=original[id];
    }
    const rows = stages.filter(t=>t.arc_id===migration.arc_id);
    assert.equal(rows.length,10);
    const entries = rows.flatMap(t=>t.waves.flatMap(w=>w.entries.filter(e=>!e.boss)));
    const sources = new Set(entries.map(e=>e.species_id));
    assert.equal(sources.size,arc===6?15:4);
    for(const source of sources) {
        const id = arc===6 ? awakened(source) : source;
        const row = scale(original[source],arc,source);
        species[id] = migration.species[id] = row;
        engine.characters[id] = profile(engine,id,row,source);
        if(arc===6) {
            migration.presentation_variants[id] = migration.presentation_variants[source];
            delete migration.presentation_variants[source];
            delete migration.species[source];
        }
    }
    if(arc===6) {
        for(const entry of entries) entry.species_id=awakened(entry.species_id);
        compose(rows,species);
    }
    for(const row of rows) {
        const target = migration.stages.find(t=>t.id===row.id);
        row.waves.forEach((w,i)=>w.entries.forEach((entry,j)=>{
            if (entry.boss) return;
            setLevel(entry,level(arc,row.order));
            const old = target.waves[i].entries[j];
            assert(!old.boss && old.count===entry.count);
            if(arc===6) {
                const ordered = {};
                for (const k of Object.keys(old)) if (k in entry) ordered[k] = entry[k];
                target.waves[i].entries[j] = Object.assign(ordered,entry);
            }
            else setLevel(old,entry.level);
        }));
    }
}
for(const [k,v] of Object.entries(output)) fs.writeFileSync(file(k),JSON.stringify(v,null,2)+'\n');
