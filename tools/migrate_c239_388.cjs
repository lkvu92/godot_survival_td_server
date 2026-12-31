// Guarded Develop migration. Plan by default, --verify-sql runs inside ROLLBACK.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {runtime,literal} = require('./enemy_catalog_db.cjs');
const {scale,awakened} = require('./c239_awakened.cjs');
const ctx = runtime();
const run = sql => cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
    'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
    {input:sql,encoding:'utf8',maxBuffer:160*1024*1024});
const db = {sqlQuery(sql,args=[]) {
    const q=sql.replace(/\$(\d+)/g,(_,i)=>literal(args[Number(i)-1]));
    return JSON.parse(run('SELECT COALESCE(json_agg(t),\'[]\') FROM ('+q+') t;'));
}};
const apply = process.argv.includes('--apply');
const before = ctx.ecRead(db);
const project = draft => {
    const result = ctx.ecProject(draft);
    if(result.errors.length) throw Error(JSON.stringify(result.errors.slice(0,6)));
    return result.snapshot;
};
const baseline = project(before);
const equal = (a,b) => ctx.ecCanonical(a)===ctx.ecCanonical(b);
const current = db.sqlQuery('SELECT snapshot FROM enemy_catalog_releases WHERE version=$1',[before.active_release])[0].snapshot;
delete current.framework.catalog_version;
delete baseline.framework.catalog_version;
// Older releases omitted draft descriptions. Keep those edits private.
function preserveDescriptions(snapshot) {
    for (const [id,row] of Object.entries(snapshot.framework.species)) {
        const live=current.framework.species[id];
        if (live && 'description' in live) row.description=live.description;
        else delete row.description;
    }
}
preserveDescriptions(baseline);
for(const k of Object.keys(current)) assert(equal(current[k],baseline[k]),'Unpublished changes: '+k);
const next = structuredClone(before);
const seed = require('../data/progression.json').enemy_framework.species;
const profiles = require('../data/c310_stat_engine_v2_profiles.json').characters;
const data = require('../data/stages.json');
const changes = [], characters = {};
const arc6Formation = new Map();
const rows = new Map(next.catalog.map(r=>[r.id,r]));
const slots = new Map(next.stage_entry.filter(r=>r.active).map(r=>[
    [r.data.stage_id,r.data.wave_index,r.data.entry_index].join(':'),r]));
function save(table,row,value) {
    if(row.revision!=='0' && equal(row.data,value)) return;
    changes.push({table,id:row.id,operation:'save',expected_revision:row.revision,data:value,active:true});
    row.data=value;
}
for(let arc=1;arc<=6;arc++) {
    const migration = require('../data/c239_arc'+arc+'_migration.json');
    const stages=data.filter(s=>s.arc_id===migration.arc_id);
    assert.equal(stages.length,10);
    const ids=new Set();
    for(const stage of stages) {
        if(arc===6) arc6Formation.set(stage.id,stage.waves);
        assert(!before.metadata.campaign_stages?.[stage.id],'Stage Designer owns '+stage.id);
        stage.waves.forEach((wave,i)=>wave.entries.forEach((entry,j)=>{
            if(entry.boss) return;
            const slot=slots.get([stage.id,i,j].join(':'));
            assert(slot && !slot.data.boss,stage.id);
            const value=structuredClone(slot.data);
            for(const key of ['count','exp','interval','start_delay'])
                assert.equal(value[key]??0,entry[key]??0,stage.id+' '+key);
            ids.add(entry.species_id);
            value.level=entry.level;
            for(const mode of ['epic','legend']) value.difficulty_overrides[mode].level=entry.difficulty_overrides[mode].level;
            if(arc===6) {
                for(const key of ['presentation_id','spawn_role','formation_lead_seconds','skills','random_elements','loadout_template_id','difficulty_overrides']) {
                    if(key in entry) value[key]=entry[key];
                    else delete value[key];
                }
                value.enemy_id=entry.species_id;
            } else assert.equal(value.enemy_id,entry.species_id);
            save('enemy_stage_entries',slot,value);
        }));
    }
    for(const id of ids) {
        const src=arc===6 ? before.catalog.find(r=>r.active && awakened(r.id)===id && r.id!==id) : before.catalog.find(r=>r.id===id);
        assert(src && src.active,id);
        const desired=seed[id];
        const existing=rows.get(id);
        const row=existing || {id,revision:'0',active:true};
        const value={...src.data};
        if(arc===6) value.display_name=src.data.display_name+' · Thức Tỉnh';
        for(const k of ['base_attributes','growth_per_level','profession_id','role','balance_x','balance_stats','formula_version']) value[k]=desired[k];
        if(existing && !equal(existing.data,value)) {
            assert(arc!==6 && equal(scale(src.data,arc,id),value),'Unexpected pre-migration species '+id);
        }
        if(!existing) next.catalog.push(row);
        save('enemy_catalog',row,value);
        characters[id]=profiles[id];
    }
}
// Only the 60 stages may change. No boss, economy or pacing changes.
const target=project(next);
const allowedStages = new Set(data.filter(s=>s.stage_rules?.campaign_arc_order>=1 &&
    s.stage_rules.campaign_arc_order<=6).map(s=>s.id));
assert.equal(allowedStages.size,60);
assert.equal(target.waves.length,baseline.waves.length);
target.waves.forEach((wave,i)=>{
    const old=baseline.waves[i];
    assert.equal(wave.stage_id,old.stage_id);
    assert.equal(wave.wave_index,old.wave_index);
    if(!allowedStages.has(wave.stage_id)) return assert(equal(old,wave));
    assert.equal(old.entries.length,wave.entries.length);
    wave.entries.forEach((entry,j)=>{
        const was=old.entries[j];
        if(was.boss) return assert(equal(was,entry));
        const formation = arc6Formation.get(wave.stage_id)?.[wave.wave_index]?.entries[j];
        if(arc6Formation.has(wave.stage_id)) {
            assert(formation && !formation.boss);
            assert.equal(entry.spawn_role,formation.spawn_role);
        }
        assert.equal(entry.formation_lead_seconds,formation ? formation.formation_lead_seconds : was.formation_lead_seconds);
        for(const key of ['count','interval','exp','start_delay','boss'])
            assert.equal(entry[key],was[key]);
    });
});
preserveDescriptions(target);
const liveProfiles=db.sqlQuery("SELECT value#>'{stat_engine_v2,characters}' AS chars FROM game_config WHERE key='progression'")[0].chars;
const previous=Object.fromEntries(Object.keys(characters).filter(id=>id in liveProfiles).map(id=>[id,liveProfiles[id]]));
const report={revision:before.revision,release:before.active_release,changes:changes.length,characters:Object.keys(characters).length};
console.log(JSON.stringify(report));
if(!changes.length && equal(previous,characters)) { console.log('Already applied'); process.exit(0); }
assert.equal(before.active_release,'123','Review target release before migration');
if(!apply && !process.argv.includes('--verify-sql')) process.exit(0);
if(apply) {
    assert(process.argv.includes('--expected-revision='+before.revision),'Supply reviewed draft revision');
    const dir=path.join(__dirname,'../temp/enemy-catalog');
    fs.mkdirSync(dir,{recursive:true});
    const backup=path.join(dir,'c239-388-'+Date.now()+'.json');
    fs.writeFileSync(backup,JSON.stringify({before,previous,baseline,changes}),{flag:'wx'});
    console.log(backup);
}
const params=[before.revision,before.active_release,changes,previous,characters,target]
    .map(v=>typeof v==='object'?literal(JSON.stringify(v))+'::jsonb':literal(v));
const migration=fs.readFileSync(path.join(__dirname,'../migrations/388_c239_awakened_creeps.sql'),'utf8');
console.log(run('BEGIN;\n'+migration+'\nSELECT pg_temp.c239_388('+params.join(',')+');\n'+(apply?'COMMIT;':'ROLLBACK;')));
if(apply) {
    const after=ctx.ecRead(db);
    const verified=project(after);
    preserveDescriptions(verified);
    assert(equal(verified,target),'Readback mismatch');
    console.log('PASS release '+after.active_release);
}
