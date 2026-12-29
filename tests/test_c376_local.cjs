'use strict';
// Read-only acceptance check against the two local catalog releases.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const {runtime} = require('../tools/enemy_catalog_db.cjs');
const {readLocalDraft} = require('../tools/plan_arc1_modes_local.cjs');
const baseline = Number(process.argv[2]);
assert(Number.isSafeInteger(baseline) && baseline > 0, 'Supply the pre-migration catalog release number');
const draft = readLocalDraft();
const ctx = runtime();
const {previous,current,release} = JSON.parse(cp.execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','psql','-U','nakama','-d','nakama','-XAtq','-v','ON_ERROR_STOP=1'],{
 input:`SELECT jsonb_build_object('previous',a.snapshot->'framework'->'species','current',c.value->'enemy_framework','release',s.active_release) FROM enemy_catalog_releases a CROSS JOIN game_config c CROSS JOIN enemy_catalog_state s WHERE a.version=${baseline} AND c.key='progression' AND s.id=1;`,encoding:'utf8',maxBuffer:32*1024*1024
}));
assert.equal(String(release),String(current.catalog_version));
assert.deepEqual(current.creep_passives,require('../data/c376_creep_passives.json'));
assert.deepEqual(current.creep_passives,draft.metadata.framework.creep_passives);
assert.deepEqual(Object.keys(previous).sort(),Object.keys(current.species).sort());
let stats=0, unchanged=0, equipped=0;
for(const [id,row] of Object.entries(current.species)){
 const old=previous[id];
 if(!/^arc(9|10)_/.test(id)||draft.catalog.find(r=>r.id===id)?.data.kind!=='creep'){
  assert.deepEqual(row,old,id);
  unchanged++;
  continue;
 }
 assert.equal(row.formula_version,2);
 const level=id.startsWith('arc9_')?70:80;
 const expected=structuredClone(old);
 for(const [stat,ratio] of Object.entries({hp:1.1,atk:1.15,def:1.05})){
  const bands=old.balance_stats[stat]??old.balance_x;
  let c=0;
  for(let i=2;i<=level;i++){
   const matches=bands.filter(b=>b.from_level<=i&&b.to_level>=i);
   assert.equal(matches.length,1);
   c+=matches[0].factor;
  }
  const at=r=>r.base_attributes[stat]+r.growth_per_level[stat]*c;
  assert(Math.abs(at(row)-at(old)*ratio)<=0.0000501*c,id+' '+stat);
  expected.growth_per_level[stat]=row.growth_per_level[stat];
  stats++;
 }
 assert.deepEqual(row,expected,id);
}
assert.equal(stats,24);
const modes=['normal','epic','legend'];
for(const row of draft.stage_entry){
 if(!row.active)continue;
 const e={...row.data,species_id:row.data.enemy_id};
 if(!e.passive_ids)continue;
 assert(!e.boss);
 for(const mode of modes){
  const effective=ctx.ecEffectiveEntry(e,e.difficulty_overrides?.[mode]??{});
  assert.equal(ctx.ecValidateEntry(effective,current,{}),'',row.id);
 }
 equipped++;
}
assert.equal(equipped,8584);
const sample=draft.stage_entry.find(r=>r.active&&r.data.passive_ids&&r.data.enemy_id.startsWith("arc9_")).data;
const entry={...sample,species_id:sample.enemy_id};
for(const passive_ids of [['invalid'],['hp_threshold_dash','directional_blink'],[false],null,'anti_pierce_shield']){
 assert(ctx.ecValidateEntry({...entry,passive_ids},current,{}));
}
assert(ctx.ecValidateEntry({...entry,boss:true},current,{}));
assert.deepEqual(ctx.ecEffectiveEntry(entry,{passive_ids:[]}).passive_ids,[]);
assert.deepEqual(ctx.ecEffectiveEntry(entry,{level:72}).passive_ids,entry.passive_ids);
const {sandbox,nk}=require('../tools/apply_hero8_local.cjs').buildVmRuntime();
const v4=sandbox.getActiveContentReleaseId(nk);
const header=sandbox.c401LoadReleaseHeader(nk,v4);
assert.equal(String(header.content_version),String(release),'Active V4 catalog must match start_stage');
assert.equal(Number(header.config_version),Number(nk.sqlQuery('SELECT max(config_version) AS version FROM remote_config_releases')[0].version));
const coverage=nk.sqlQuery(`SELECT arc_id, count(distinct stage_id) AS stages,
    count(distinct (stage_id,difficulty_id)) AS modes,
    count(*) FILTER (WHERE (entry->>'boss')::boolean IS NOT TRUE AND
        coalesce(jsonb_array_length(entry->'passive_ids'),0)<>1) AS missing,
    count(*) FILTER (WHERE (entry->>'boss')::boolean AND entry ? 'passive_ids') AS bosses
    FROM log_economy.content_release_stage,
    jsonb_array_elements(stage_doc->'waves') wave,
    jsonb_array_elements(wave->'entries') entry
    WHERE release_id=$1 AND arc_id IN ('arc_van_yeu_co_linh','arc_ma_uyen','arc_thien_ma_xam_lan','arc_thien_ma_do_bo')
    GROUP BY arc_id`,[v4]);
assert.equal(coverage.length,4);
for(const row of coverage){
 assert.equal(Number(row.stages),10);
 assert.equal(Number(row.modes),30);
 assert.equal(Number(row.missing),0);
 assert.equal(Number(row.bosses),0);
}
const slice=sandbox.c401LoadReleaseStage(nk,v4,'stage_9_07','normal');
assert.equal(slice.total_count,220);
assert(slice.stage_doc.waves.every(w=>w.entries.every(e=>e.boss||e.passive_ids?.length===1)));
const [payload]=nk.sqlQuery("SELECT b.payload FROM log_economy.content_release_entity e JOIN log_economy.content_release_blob b USING(blob_sha256) WHERE release_id=$1 AND e.entity_kind='native_defaults' AND e.entity_id='creep_passives'",[v4]);
assert.deepEqual(payload.payload,current.creep_passives);
console.log(JSON.stringify({release,v4,baseline,stats,unchanged,equipped,validated_loadouts:equipped*modes.length,status:'PASS'}));

