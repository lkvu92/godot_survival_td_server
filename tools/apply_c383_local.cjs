'use strict';
// C383 developer database only. No writes unless --apply was explicitly supplied.
const assert = require('node:assert/strict');
const {isDeepStrictEqual: equal} = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {readLocalDraft} = require('./plan_arc1_modes_local.cjs');
const {runtime, literal} = require('./enemy_catalog_db.cjs');
const earth = require('../data/c292_arc5_mode_skills.json').skills;
const apply = process.argv.includes('--apply');
const sql = input => cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','psql','-XAtq','-v','ON_ERROR_STOP=1','-U','nakama','-d','nakama'],{
    input,encoding:'utf8',maxBuffer:128*1024*1024
}).trim();
const doc = value => literal(JSON.stringify(value))+'::jsonb';
const ctx = runtime();
const before = readLocalDraft(); // checks loopback binding first
const active = JSON.parse(sql(`SELECT r.snapshot FROM enemy_catalog_state s JOIN enemy_catalog_releases r ON r.version=s.active_release
    JOIN game_config g ON g.key='progression' AND g.value->'enemy_framework'=r.snapshot->'framework'
    WHERE s.id=1 AND s.revision=${literal(before.revision)};`));
const next = structuredClone(before);
const changes = [], updated = {}, templates = {};
const {version,ranges}=require('../data/c383_creep_openers.json');
assert.equal(Object.keys(ranges).length,12);
const fw=structuredClone(active.framework);
const equipped=new Map();
for(const [species,range] of Object.entries(ranges)) {
    const arc=Number(species[1]);
    const id='AM'+arc+'_'+species+'_epic';
    const prior=before.skill.find(row=>row.id===id);
    assert(!prior || prior.active,id);
    assert(equal(prior?.data,active.framework.skill_atlas[id]),'Draft differs: '+id);
    const data=structuredClone(prior?.data ?? earth[id]);
    assert(data && (prior || arc===5),id);
    for(const level of data.levels) {
        const p=level.payload.params;
        assert.equal(p.schema_version,arc);
        assert.equal(level.payload.id,'arc_mode_epic');
        p.ai={version,opening:true,range};
        assert(ctx.validCreepSkillAI(data,p),id);
        assert(!ctx.validCreepSkillAI(data,{...p,ai:{...p.ai,range:0}}));
    }
    updated[id]=data;
    fw.skill_atlas[id]=data;
    if(!equal(prior?.data,data)) {
        if(prior) next.skill.find(row=>row.id===id).data=data;
        else next.skill.push({id,data,active:true,revision:'0'});
        changes.push({table:'enemy_skill_catalog',id,data,active:true,expected_revision:prior?.revision ?? '0',operation:'save'});
    }
}
for(const wave of active.waves) for(const entry of wave.entries) {
    const species=entry.species_id;
    if(entry.boss || !Object.hasOwn(ranges,species)) continue;
    const arc=Number(species[1]);
    assert(wave.stage_id.startsWith('stage_'+arc+'_'));
    const element={3:'wood',4:'metal',5:'earth'}[arc];
    assert.deepEqual(entry.random_elements.pool,[element]);
    const skill_id='AM'+arc+'_'+species+'_epic';
    for(const mode of ['normal','epic','legend']) {
        const ref=mode==='normal'?entry:entry.difficulty_overrides[mode];
        const key=ref.loadout_template_id;
        const slots=(key?fw.loadout_templates[key]:ref.skills_by_element)[element];
        if(key) {
            assert(equal(before.metadata.framework.loadout_templates[key],active.framework.loadout_templates[key]),key);
            assert(!equipped.has(key) || equipped.get(key)===species,key);
            equipped.set(key,species);
            if(!slots.some(s=>s.skill_id===skill_id)) {
                slots.push({slot:'generic_skills',skill_id,level:1});
                templates[key]=fw.loadout_templates[key];
            }
        }
        assert.equal(slots.filter(s=>s.skill_id===skill_id).length,1,skill_id);
    }
}
assert.equal(equipped.size,20);
for(const wave of active.waves) for(const entry of wave.entries)
    for(const loadout of [entry,...Object.values(entry.difficulty_overrides||{})]) {
        const owner=equipped.get(loadout.loadout_template_id);
        if(owner) assert(!entry.boss && owner===entry.species_id && wave.stage_id.startsWith("stage_"+owner[1]+"_"));
    }
Object.assign(next.metadata.framework.loadout_templates,templates);
const candidate=ctx.ecProject(next);
assert.equal(candidate.errors.join(';'),'');
assert.equal(ctx.validateEnemyFrameworkCatalog(fw),'');
for(const [id,data] of Object.entries(updated)) assert(equal(candidate.snapshot.framework.skill_atlas[id],data),id);
console.log({skills:changes.length,templates:Object.keys(templates).length,revision:before.revision,active:before.active_release});
if(process.argv.includes('--fixture')) {
    const out=path.resolve(__dirname,'../../tmp/c383fixture.json');
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.writeFileSync(out,JSON.stringify({...active,framework:fw}));
    console.log('Fixture',out);
}
if(!apply) process.exit(0);
if(changes.length || Object.keys(templates).length) {
    const out=path.resolve(__dirname,'../../tmp/c383-backup-'+Date.now()+'.json');
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.writeFileSync(out,JSON.stringify({revision:before.revision,active_release:before.active_release,
        added:changes.filter(c=>c.expected_revision==="0").map(c=>c.id),
        skills:before.skill.filter(s=>updated[s.id]),templates:before.metadata.framework.loadout_templates}),{flag:'wx'});
    console.log('Backup',out);
    // Publish from the live snapshot, never from unrelated draft data.
    console.log(sql(`BEGIN;
        SET LOCAL lock_timeout='10s';
        SET LOCAL statement_timeout='120s';
        DO $guard$ BEGIN
          IF NOT EXISTS(SELECT 1 FROM enemy_catalog_state WHERE id=1 AND revision=${literal(before.revision)}
              AND active_release=${literal(before.active_release)} FOR UPDATE)
          THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
          IF NOT EXISTS(SELECT 1 FROM game_config WHERE key='progression' AND value->'enemy_framework'=${doc(active.framework)} FOR UPDATE)
          THEN RAISE EXCEPTION 'FRAMEWORK_CONFLICT'; END IF;
        END $guard$;
        UPDATE enemy_catalog_state SET metadata=jsonb_set(metadata,'{framework,loadout_templates}',metadata#>'{framework,loadout_templates}' || ${doc(templates)}) WHERE id=1;
        SELECT enemy_catalog_batch(${doc(changes)},${literal(before.revision)},'operator:c383-local');
        SELECT enemy_catalog_publish(jsonb_set(r.snapshot,'{framework}',${doc(fw)}),s.revision,'operator:c383-local','C383 Arc 3-5 creep skill AI')
            FROM enemy_catalog_releases r JOIN enemy_catalog_state s ON s.active_release=r.version WHERE s.id=1;
        COMMIT;`));
}
const {sandbox,nk}=require('./apply_hero8_local.cjs').buildVmRuntime();
const [state]=nk.sqlQuery(`SELECT s.active_release::text catalog, (SELECT max(config_version) FROM remote_config_releases) config,
    r.content_version::text content,r.config_version,r.release_id FROM enemy_catalog_state s
    LEFT JOIN log_economy.content_release_active a ON a.id=1 LEFT JOIN log_economy.content_release r USING(release_id) WHERE s.id=1`);
let id=state.release_id;
if(state.catalog!==state.content || state.config!==state.config_version) id=sandbox.publishContentRelease(nk).release_id;
assert.equal(sandbox.getActiveContentReleaseId(nk),id);
const header=sandbox.c401LoadReleaseHeader(nk,id);
assert.equal(String(header.content_version),state.catalog);
assert.equal(Number(header.config_version),Number(state.config));
const skills=sandbox.c401LoadEntitiesByKind(nk,id,'enemy_skill');
for(const [key,data] of Object.entries(updated)) assert(equal(skills[key],data),key);
const loadouts=sandbox.c401LoadEntitiesByKind(nk,id,'loadout_template');
for(const [key,data] of Object.entries(fw.loadout_templates))
    if(equipped.has(key)) assert(equal(loadouts[key],data),key);
const readback=JSON.parse(sql("SELECT value->'enemy_framework' FROM game_config WHERE key='progression'"));
fw.catalog_version=state.catalog;
assert(equal(fw,readback),'Unexpected live framework changes');
for(const arc of [3,4,5]) for(let stage=1;stage<=10;stage++) for(const difficulty of ['normal','epic','legend'])
    assert(sandbox.c401LoadReleaseStage(nk,id,'stage_'+arc+'_'+String(stage).padStart(2,'0'),difficulty).total_count>0);
console.log('C383 readback PASS',id,state.catalog,state.config);
