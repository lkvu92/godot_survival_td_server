'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const container = 'ttl-data-dev-postgres-1';
const actor = 'operator:c310-atk-growth-20261220';
const marker = 'c310_atk_growth_20261220';
const apply = process.argv.includes('--apply');
const docker = sql => cp.execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], {input:sql, encoding:'utf8', maxBuffer:160*1024*1024}).trim();
const query = sql => JSON.parse(docker(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${sql}) t;`));
const ctx = runtime();
const nk = {run:docker, sqlQuery(sql,args=[]) {return query(sql.replace(/\$(\d+)/g,(_,i)=>literal(args[Number(i)-1])));}};
const readConfig = id => query(`SELECT id,payload,active,updated_at FROM game_content_configs WHERE id=${literal(id)}`)[0];
const readRelease = () => query('SELECT * FROM remote_config_releases ORDER BY config_version DESC LIMIT 1')[0];
const seed = name => JSON.parse(fs.readFileSync(path.join(__dirname,'../data',name),'utf8'));
const authored = new Map();
for (const source of [seed('progression.json').enemy_framework.species,seed('c287_ma_uyen_authoring.json').species,seed('c301_thien_ma_authoring.json').species])
  for (const [id,row] of Object.entries(source)) {assert(!authored.has(id),`duplicate ${id}`);authored.set(id,row);}
assert.equal(authored.size,69);
const draft = ctx.ecRead(nk);
const before = ctx.ecProject(draft);
assert.deepEqual(Array.from(before.errors),[]);
assert(!draft.metadata[marker], 'ATK growth sync already applied');
const next = JSON.parse(JSON.stringify(draft));
const changes = [];
for (const row of next.catalog) {
  if (!row.active || !authored.has(row.id)) continue;
  const current = row.data.growth_per_level?.atk;
  assert(Number.isFinite(current) && current >= 0,`invalid ATK growth ${row.id}`);
  const factor = row.data.kind === 'boss' || row.data.role === 'boss' ? 1.25 : 1.15;
  row.data.growth_per_level.atk = Math.round((current*factor+Number.EPSILON)*10000)/10000;
  changes.push({table:'enemy_catalog',id:row.id,data:row.data,active:row.active,expected_revision:row.revision,operation:'save'});
}
assert.equal(changes.length,69,'missing active species');
const projected = ctx.ecProject(next);
assert.deepEqual(Array.from(projected.errors),[]);
const special = [];
for (const [id,name,field,extract] of [
  ['tribulation','tribulation_config.json','forms',v=>v.forms],
  ['ruins','ruins.json','arcs',v=>v.arcs.flatMap(a=>a.stages)],
]) {
  const live = readConfig(id);
  assert(live?.active,`missing active ${id}`);
  const source = seed(name);
  const oldRows = extract(live.payload), newRows = extract(source);
  assert.equal(oldRows.length,newRows.length,`${id} row count`);
  const desired = structuredClone(live.payload);
  const desiredRows = extract(desired);
  for(let i=0;i<oldRows.length;i++) {
    const key = id==='ruins'?'boss_growth':'growth_per_level';
    const old = oldRows[i][key].atk;
    assert(Number.isFinite(old) && old >= 0,`${id}[${i}] invalid live ATK growth`);
    desiredRows[i][key].atk=Math.round((old*1.25+Number.EPSILON)*10000)/10000;
  }
  special.push({id,live,desired,count:oldRows.length});
}
const release = readRelease();
assert(release && Number.isSafeInteger(Number(release.config_version)));
const report={mode:apply?'apply':'check',draft_revision:draft.revision,active_release:draft.active_release,species:changes.length,special:special.map(({id,count})=>({id,count})),config_version:release.config_version};
if(!apply){console.log(JSON.stringify(report,null,2));process.exit(0);}
const backupDir=path.join(__dirname,'../temp/atk-growth');fs.mkdirSync(backupDir,{recursive:true});
const backup=path.join(backupDir,`before-${Date.now()}.json`);
fs.writeFileSync(backup,JSON.stringify({draft,snapshot:before.snapshot,special:special.map(({id,live})=>({id,live})),release},null,2));
next.metadata[marker]={species:changes.length,special:special.map(({id,count})=>({id,count})),from_revision:draft.revision,timestamp:new Date().toISOString()};
const j=v=>`${literal(JSON.stringify(v))}::jsonb`;
const version=Number(release.config_version)+1;
const configSql=special.map(({id,live,desired})=>`UPDATE game_content_configs SET payload=${j(desired)},updated_at=NOW() WHERE id=${literal(id)} AND payload=${j(live.payload)} AND active=true;`).join('\n');
const configGuard=special.map(({id,live})=>`IF (SELECT payload FROM game_content_configs WHERE id=${literal(id)} AND active=true) IS DISTINCT FROM ${j(live.payload)} THEN RAISE EXCEPTION 'C310_CONFIG_CONFLICT'; END IF;`).join('\n');
const configPostcheck=special.map(({id,desired})=>`IF (SELECT payload FROM game_content_configs WHERE id=${literal(id)} AND active=true) IS DISTINCT FROM ${j(desired)} THEN RAISE EXCEPTION 'C310_CONFIG_POSTCHECK'; END IF;`).join('\n');
const sql=`BEGIN; SET LOCAL lock_timeout='10s';
LOCK TABLE game_content_configs,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN ${configGuard} END $$;
SELECT enemy_catalog_batch(${j(changes)},${Number(draft.revision)}::bigint,${literal(actor)});
UPDATE enemy_catalog_state SET metadata=${j(next.metadata)} WHERE id=1;
SELECT enemy_catalog_publish(${j(projected.snapshot)},(SELECT revision FROM enemy_catalog_state WHERE id=1),${literal(actor)},'C310 ATK growth: creep +15%, boss +25%');
${configSql}
DO $$ BEGIN ${configPostcheck} END $$;
COMMIT;`;
docker(sql);
const after=ctx.ecRead(nk),afterProjection=ctx.ecProject(after);
assert(after.metadata[marker]);
assert.equal(ctx.ecCanonical(afterProjection.snapshot),ctx.ecCanonical(projected.snapshot));
for(const {id,desired} of special) assert.deepEqual(readConfig(id).payload,desired);
assert.equal(Number(readRelease().config_version),version);
console.log(JSON.stringify({...report,status:'PASS',revision_after:after.revision,config_version_after:version,backup,readback:'PASS'},null,2));
