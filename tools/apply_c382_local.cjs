'use strict';
// C382 developer database only. No writes unless --apply was explicitly supplied.
const assert = require('node:assert/strict');
const {isDeepStrictEqual: equal} = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {readLocalDraft} = require('./plan_arc1_modes_local.cjs');
const {runtime, literal} = require('./enemy_catalog_db.cjs');
const profiles = require('../data/c382_creep_ai.json');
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
const counts = {arc7:0,arc8:0,thien_ma:0};
function profile(spec, params) {
    const ai = {version:profiles.version,opening:true,min_range:0,duration:0,distance:0,...spec};
    if(params?.geometry?.shape==='capsule') {
        ai.distance=params.geometry.length;
        ai.duration=ai.distance/params.geometry.speed;
    }
    return ai;
}
for (const row of next.skill.filter(s=>s.active)) {
    const {id,data} = row;
    if (profiles.arc8[id]) {
        data.ai=profile(profiles.arc8[id]);
        counts.arc8++;
    } else {
        const arc = id.startsWith('AM7_a7_arc7_') ? 'arc7' : id.startsWith('thien_ma_') ? 'thien_ma' : '';
        if(!arc || !profiles[arc][data.levels[0]?.payload?.params?.recipe]) continue;
        for(const level of data.levels) {
            const p=level.payload.params;
            const spec=profiles[arc][p.recipe];
            assert(spec,id);
            p.ai=profile(spec,p);
        }
        counts[arc]++;
    }
    const prior=before.skill.find(s=>s.id===id).data;
    assert(equal(active.framework.skill_atlas[id],prior),'Unpublished changes: '+id);
    updated[id]=data;
    if(!equal(prior,data)) changes.push({id,data,active:true,expected_revision:row.revision,table:'enemy_skill_catalog',operation:'save'});
}
assert.deepEqual(counts,{arc7:66,arc8:5,thien_ma:8});
// Give the lion its elemental pounce on Normal and Epic without equipping the Legend-only bloodline.
for (const [id,byElement] of Object.entries(next.metadata.framework.loadout_templates)) {
    if (!id.startsWith('arc7_tpl_huyet_man_cuong_su_')) continue;
    const prior=before.metadata.framework.loadout_templates[id];
    assert(equal(active.framework.loadout_templates[id],prior),'Unpublished template changes: '+id);
    for(const [element,refs] of Object.entries(byElement)) {
        const skill_id='AM7_a7_arc7_huyet_man_cuong_su_legend_'+element;
        assert.equal(updated[skill_id].element,element);
        if(!refs.some(ref=>ref.skill_id===skill_id)) refs.push({slot:'generic_skills',skill_id,level:1});
    }
    if(!equal(prior,byElement)) templates[id]=byElement;
}
assert.equal(Object.keys(next.metadata.framework.loadout_templates).filter(id=>id.startsWith('arc7_tpl_huyet_man_cuong_su_')).length,3);
const candidate=ctx.ecProject(next);
assert.equal(candidate.errors.join(';'),'');
const fw=structuredClone(active.framework);
Object.assign(fw.skill_atlas,updated);
Object.assign(fw.loadout_templates,templates);
assert(!ctx.validateEnemyFrameworkCatalog(fw));
for(const [id,data] of Object.entries(updated)) assert(equal(candidate.snapshot.framework.skill_atlas[id],data),id);
const example=fw.skill_atlas.arc8_ma_tuong_s1;
assert(ctx.validCreepSkillAI(example));
for(const bad of [{version:2},{opening:1},{distance:-1},{duration:2},{min_range:500},{action:'jump'}])
    assert(!ctx.validCreepSkillAI({...example,ai:{...example.ai,...bad}}));
assert(!ctx.validCreepSkillAI({...example,id:'arc8_ma_vuong_s1'}));
const p=fw.skill_atlas.thien_ma_gt_1.levels[0].payload.params;
assert(ctx.validCreepSkillAI({},p));
assert(!ctx.validCreepSkillAI({},{...p,recipe:'DR-1'}));
console.log({counts,changes:changes.length,templates:Object.keys(templates).length,revision:before.revision,active:before.active_release});
if(process.argv.includes('--fixture')) {
    const out=path.resolve(__dirname,'../../tmp/c382fixture.json');
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.writeFileSync(out,JSON.stringify({...active,framework:fw}));
    console.log('Fixture',out);
}
if(!apply) process.exit(0);
if(changes.length || Object.keys(templates).length) {
    const out=path.resolve(__dirname,'../../tmp/c382-backup-'+Date.now()+'.json');
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.writeFileSync(out,JSON.stringify({revision:before.revision,active_release:before.active_release,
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
        SELECT enemy_catalog_batch(${doc(changes)},${literal(before.revision)},'operator:c382-local');
        SELECT enemy_catalog_publish(jsonb_set(r.snapshot,'{framework}',${doc(fw)}),s.revision,'operator:c382-local','C382 Arc 7-10 creep skill AI')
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
    if(key.startsWith('arc7_tpl_huyet_man_cuong_su_')) assert(equal(loadouts[key],data),key);
const readback=JSON.parse(sql("SELECT value->'enemy_framework' FROM game_config WHERE key='progression'"));
fw.catalog_version=state.catalog;
assert(equal(fw,readback),'Unexpected live framework changes');
for(const arc of [7,8,9,10]) for(const difficulty of ['normal','epic','legend'])
    assert(sandbox.c401LoadReleaseStage(nk,id,'stage_'+arc+'_01',difficulty).total_count>0);
console.log('C382 readback PASS',id,state.catalog,state.config);
