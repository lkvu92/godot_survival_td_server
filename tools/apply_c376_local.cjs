const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { readLocalDraft } = require('./plan_arc1_modes_local.cjs');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const CONTAINER = 'ttl-data-dev-postgres-1';
const WORKSPACE = path.resolve(__dirname, '../..');
const doc = x => literal(JSON.stringify(x)) + '::jsonb';
const apply = process.argv.includes('--apply');
const ctx = runtime();
const before = readLocalDraft();
const next = structuredClone(before);
const config = require('../data/c376_creep_passives.json');
const roles = {phe_linh_ma_khuyen:'hp_threshold_dash',tran_gioi_thi_ma:'anti_pierce_shield',liet_khong_ma_anh:'directional_blink',luyen_gioi_ma_su:'post_attack_move'};
const changes = [];
const save = (table,row) => changes.push({table,id:row.id,data:row.data,active:true,operation:'save',expected_revision:row.revision});
const arcs = ['arc_van_yeu_co_linh','arc_ma_uyen','arc_thien_ma_xam_lan','arc_thien_ma_do_bo'];
const routes = next.stage_routes.filter(r=>arcs.includes(r.arc_id));
const stages = new Set(routes.map(r=>r.id));
assert.equal(stages.size,40);
const assignments = {
    a7_arc7_co_giap_long_te:'anti_pierce_shield',
    a7_arc7_doc_tich_man_ngac:'post_attack_move',
    a7_arc7_man_cot_toan_nghe:'post_attack_move',
    a7_arc7_huyen_lan_long_bao:'directional_blink',
    a7_arc7_huyet_man_cuong_su:'directional_blink',
    a7_arc7_loi_trao_hung_bi:'hp_threshold_dash',
    a7_arc7_pha_son_cu_vien:'hp_threshold_dash',
    ma_linh_ha:'directional_blink', ma_linh_trung:'hp_threshold_dash',
    ma_linh_thuong:'post_attack_move', ma_thong_linh:'post_attack_move',
    ma_tuong:'anti_pierce_shield'
};
for(const arc of [9,10])for(const [suffix,id] of Object.entries(roles)) assignments['arc'+arc+'_'+suffix]=id;
const targets = next.catalog.filter(r=>r.active && /^arc(9|10)_/.test(r.id) && r.data.kind==='creep');
assert.equal(targets.length,8);
function fixture(snapshot) {
    const allStages=routes.map(r=>({
        id:r.id,waves:snapshot.waves.filter(w=>w.stage_id===r.id).sort((a,b)=>a.wave_index-b.wave_index),
        stage_rules:{campaign_arc_order:stagesArc(r.arc_id),enemy_framework_version:2}
    }));
    function stagesArc(id){return arcs.indexOf(id)+7;}
    const stages=allStages.filter(s=>s.stage_rules.campaign_arc_order>=9);
    for(const stage of allStages){
        assert(stage.waves.length);
        for(const wave of stage.waves)for(const e of wave.entries){
            if(!e.boss)assert.equal(e.passive_ids[0],assignments[e.species_id]);
            else assert(!e.passive_ids);
        }
    }
    const {framework,enemies}=snapshot;
    const wave=stages.find(r=>r.id==='stage_9_01').waves[0];
    const first=wave.entries[0];
    assert(ctx.ecValidateEntry({...first,passive_ids:['unknown']},framework,stages[0]));
    assert(ctx.ecValidateEntry({...first,boss:true},framework,stages[0]));
    assert.deepEqual(ctx.ecEffectiveEntry(first,{passive_ids:[]}).passive_ids,[]);
    const progression=JSON.parse(cp.execFileSync('docker',['exec','-i',CONTAINER,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','nakama','-d','nakama'],{
        input:"SELECT jsonb_build_object('stat_engine_v2', value->'stat_engine_v2','combat_speed',value->'combat_speed','element_combat',value->'element_combat') FROM game_config WHERE key='progression';",encoding:'utf8'
    }));
    progression.enemy_framework=framework;
    fs.mkdirSync(path.join(WORKSPACE,'tmp'),{recursive:true});
    fs.writeFileSync(path.join(WORKSPACE,'tmp/c376fixture.json'),JSON.stringify({framework,enemies,wave,stages,allStages,progression}));
}
// enemy_catalog_publish updates config and waves but does not create a V4 release.
function ensureRelease() {
    const {sandbox, nk} = require('./apply_hero8_local.cjs').buildVmRuntime();
    const [versions] = nk.sqlQuery(`SELECT e.active_release::text AS catalog,
        (SELECT max(config_version) FROM remote_config_releases) AS config,
        r.content_version::text AS content, r.config_version, r.release_id
        FROM enemy_catalog_state e LEFT JOIN log_economy.content_release_active a ON a.id=1
        LEFT JOIN log_economy.content_release r USING(release_id) WHERE e.id=1`);
    let id = versions.release_id;
    if (versions.catalog !== versions.content || versions.config !== versions.config_version) {
        const published = sandbox.publishContentRelease(nk);
        console.log('Published V4', published);
        id = published.release_id;
    }
    assert.equal(sandbox.getActiveContentReleaseId(nk), id);
    const header = sandbox.c401LoadReleaseHeader(nk, id);
    assert.equal(String(header.content_version),versions.catalog);
    assert.equal(Number(header.config_version),Number(versions.config));
    const slice = sandbox.c401LoadReleaseStage(nk,id,'stage_9_07','normal');
    assert(slice.total_count > 0 && JSON.stringify(slice.stage_doc).includes('passive_ids'));
    console.log('Verified V4', id, 'stage_9_07 normal', slice.total_count);
}
if(before.metadata.c376_arcs_7_10 === 2){
    const active=ctx.ecProject(before);
    assert.equal(active.errors.join(';'),'');
    fixture(active.snapshot);
    console.log('Already applied', before.revision);
    if (apply) ensureRelease();
    process.exit(0);
}
const summary=[];
if(!before.metadata.c376_applied){
for(const {id,data} of targets){
    const arc=id.startsWith('arc9_')?9:10;
    const species=id.replace(/^arc(9|10)_/,'');
    assert(roles[species] && data.formula_version===2);
    const growth=data.growth_per_level;
    for(const [stat,rate] of Object.entries({hp:.10,atk:.15,def:.05})){
        let end=0,c=0;
        for(const b of data.balance_stats[stat]??data.balance_x){
            assert(b.from_level===end+1 && b.to_level>=b.from_level);
            end=b.to_level;
            c+=Math.max(0,Math.min(end,arc===9?70:80)-Math.max(2,b.from_level)+1)*b.factor;
        }
        assert(end===next.metadata.framework.max_level && c>0);
        growth[stat]=Number((growth[stat]+rate*(data.base_attributes[stat]+growth[stat]*c)/c).toFixed(4));
    }
    summary.push([id,growth.hp,growth.atk,growth.def]);
}
for(const row of targets)save('enemy_catalog',row);
}
for(const row of next.stage_entry){
    if(!row.active||row.data.boss)continue;
    const e=row.data;
    if(!stages.has(e.stage_id))continue;
    const id=assignments[e.enemy_id];
    assert(id,e.enemy_id);
    if(e.passive_ids?.length){
        assert.deepEqual(e.passive_ids,[id]);
        continue;
    }
    e.passive_ids=[id];
    save('enemy_stage_entries',row);
}
next.metadata.framework.creep_passives=config;
next.metadata.c376_applied=true;
// Arc 7 Legend blood_pounce listens for the original native bloodline event.
const bloodline = require('./arc7_catalog.cjs').BLOODLINE_DEFINITION;
const id = 'native_beast_bloodline_neutral';
const skill = {id,kind:'native',executor:'enemy_trait',element:'neutral',display_name:bloodline.display_name,
    levels:[{level:1,payload:{id:bloodline.id,element:'neutral',display_name:bloodline.display_name,params:bloodline.params}}]};
const existing = next.skill.find(row=>row.id===id);
if(!existing){
    const row={id,data:skill,active:true,revision:'0'};
    next.skill.push(row);
    save('enemy_skill_catalog',row);
}else assert.deepEqual(existing.data,skill);
let repaired=0;
for(const template of Object.values(next.metadata.framework.loadout_templates)){
    for(const specs of Object.values(template)){
        if(!specs.some(s=>s.skill_id.startsWith('AM7_a7_arc7_huyet_man_cuong_su_legend_'))) continue;
        if(!specs.some(s=>s.skill_id===id)) specs.push({slot:'generic_skills',skill_id:id,level:1});
        repaired++;
    }
}
assert(repaired>0);
next.metadata.c376_arcs_7_10=2;
const actor=literal('operator:c376-local');
const note=literal('C376 Arc 7-10 stage passives');
const candidate=ctx.ecProject(next);
assert.deepEqual(candidate.errors.slice(0,10).join(';'),'');
fixture(candidate.snapshot);
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='120s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $guard$ BEGIN
  IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1) <> ${literal(before.revision)}
     OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1) <> ${literal(before.active_release)}
  THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
END $guard$;
UPDATE enemy_catalog_state SET metadata=${doc(next.metadata)} WHERE id=1;
${Array.from({length:Math.ceil(changes.length/100)},(_,i)=>`SELECT enemy_catalog_batch(${doc(changes.slice(i*100,i*100+100))}, (SELECT revision FROM enemy_catalog_state WHERE id=1), ${actor});`).join('\n')}
SELECT enemy_catalog_publish(${doc(candidate.snapshot)}, (SELECT revision FROM enemy_catalog_state WHERE id=1), ${actor}, ${note});
SELECT jsonb_build_object(
  'new_revision', revision::text,
  'new_active_release', active_release::text,
  'changed_rows', ${changes.length}
)::text FROM enemy_catalog_state WHERE id=1;
${apply ? 'COMMIT;' : 'ROLLBACK;'}`;

let backupFile;
if (apply) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupFile = path.join(WORKSPACE, 'tmp', 'c376-backup-' + stamp + '.json');
    fs.writeFileSync(backupFile, JSON.stringify({
        before_revision: before.revision,
        before_active_release: before.active_release,
        metadata:before.metadata,catalog:before.catalog,stage_entry:before.stage_entry,
    }, null, 2));
}
const out = cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c',
    'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
    { input: sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024 }).trim();
console.log(JSON.stringify({
    status:apply ? 'APPLIED_AND_PUBLISHED' : 'REHEARSAL_PASS_ROLLED_BACK',
    backup_file:backupFile, errors:0, ...JSON.parse(out.split(/\r?\n/).filter(Boolean).pop()), summary
}, null, 2));
if (apply) ensureRelease();
