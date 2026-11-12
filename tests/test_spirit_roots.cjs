// Isolated PostgreSQL database + runtime VM. Never connects to player databases.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const base = path.resolve(__dirname,'..');
const psql = process.env.C273_PSQL || 'C:/Program Files/PostgreSQL/16/bin/psql.exe';
const port = process.env.C273_PG_PORT || '55473';
assert.equal(port,'55473','Test only uses dedicated disposable port');
const quote = value => typeof value==='boolean'?String(value):value===null?'NULL':typeof value==='number'?String(value):"'"+String(value).replace(/'/g,"''")+"'";
let sqlCalls=0, checks=0;
function sql(query,params=[],rows=true) {
  sqlCalls++;
  const bound=query.replace(/\$(\d+)/g,(_,i)=>quote(params[Number(i)-1]));
  const command=rows?`SELECT COALESCE(json_agg(t),'[]'::json) FROM (${bound}) t`:bound;
  const output=execFileSync(psql,['-X','-q','-t','-A','-h','127.0.0.1','-p',port,'-U','c273','-d','postgres','-v','ON_ERROR_STOP=1'],{input:command+';\n',encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true});
  return rows?JSON.parse(output):undefined;
}
sql('DROP SCHEMA public CASCADE; CREATE SCHEMA public',[],false);
sql('CREATE TABLE game_items(id TEXT PRIMARY KEY,display_name TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE); CREATE TABLE game_config(key TEXT PRIMARY KEY,value JSONB)',[],false);
const progression=JSON.parse(fs.readFileSync(path.join(base,'data/progression.json'),'utf8'));
const items=JSON.parse(fs.readFileSync(path.join(base,'data/items.json'),'utf8'));
sql("INSERT INTO game_config VALUES('progression',$1::jsonb)",[JSON.stringify(progression)],false);
sql("INSERT INTO game_items(id,display_name) SELECT x->>'id',x->>'display_name' FROM jsonb_array_elements($1::jsonb) x",[JSON.stringify(items)],false);
const store=new Map();let serial=0,conflict=false,events=0;
const clone=v=>JSON.parse(JSON.stringify(v));
const key=r=>[r.collection,r.key,r.userId].join('/');
const nk={sqlQuery:(q,p)=>sql(q,p),sqlExec:(q,p)=>sql(q,p,false),
 storageRead:refs=>refs.flatMap(r=>store.has(key(r))?[clone(store.get(key(r)))]:[]),
 storageWrite:writes=>{
  if(conflict){conflict=false;throw Error('injected conflict');}
  for(const row of writes){const old=store.get(key(row));if(row.version==='*'?!!old:row.version!==old?.version)throw Error('version conflict');}
  for(const row of writes)store.set(key(row),{...clone(row),version:String(++serial)});
  return writes.map(row=>clone(store.get(key(row))));
 }};
const context={console,Math:Object.create(Math),parseJsonb:v=>typeof v==='string'?JSON.parse(v):v,isConfigAdmin:ctx=>ctx.userId==='admin',getRemoteConfigValue:()=>[10,25,50,100,200],eventRecord:()=>events++};
vm.createContext(context);
for(const file of ['character_repository','resource_rpc','spirit_root_rpc']) vm.runInContext(fs.readFileSync(path.join(base,'nakama/data/modules/build',file+'.js'),'utf8'),context);
vm.runInContext(fs.readFileSync(path.join(base,'tools/spirit_root_legacy_migration.js'),'utf8'),context);
context.nk=nk;
vm.runInContext('createSpiritRootTables(nk)',context);
const run=(name,input,uid='admin')=>JSON.parse(vm.runInContext(`${name}`,context)({userId:uid},{},nk,JSON.stringify(input)));
const ok=(value,message)=>{assert(value,message);checks++;};
const before=sqlCalls;assert.throws(()=>run('rpcAdminSpiritRootList',{},'player'));ok(sqlCalls===before,'deny before SQL');
let empty=run('rpcAdminSpiritRootList',{});ok(empty.success&&empty.data.length===0,'admin read never seeds');
assert.throws(()=>vm.runInContext('srCurrentRoots(nk)',context));ok(sql('SELECT count(*)::INT AS n FROM game_spirit_roots')[0].n===0,'game read never seeds');
vm.runInContext('srSeedMissing(nk)',context);
let list=run('rpcAdminSpiritRootList',{});ok(list.success&&list.data.length===5,'five roots migrated');
for(const root of list.data)for(const row of root.levels){
 context.element=root.id;context.level=row.level-1;
 const old=vm.runInContext('legacyElementUpgradeRequirement(nk,element,level)',context);
 ok(row.gold_cost===String(old.goldCost)&&row.materials[0].item_id===old.stoneId&&row.materials[0].quantity===String(old.stoneCount),'preserved live legacy consumption');
 ok(row.success_rate_bps===Math.round(vm.runInContext('legacyElementSuccessRate(level)',context)*10000),'preserved rate');
 ok(!Object.hasOwn(row,'exp_required'),'no EXP');
}
const savedRoot=clone(list.data.find(r=>r.id==='earth'));
sql("DELETE FROM game_spirit_roots WHERE id='earth'",[],false);
ok(run('rpcAdminSpiritRootList',{}).data.length===4,'missing root stays missing');
ok(run('rpcAdminSpiritRootGet',{id:'earth'}).code===404,'missing root returns 404');
assert.throws(()=>vm.runInContext('srCurrentRoots(nk)',context));
ok(sql("SELECT count(*)::INT AS n FROM game_spirit_roots WHERE id='earth'")[0].n===0,'missing root not reconstructed');
ok(run('rpcAdminSpiritRootSave',savedRoot).success,'explicit admin restore');
const original=clone(list.data.find(r=>r.id==='fire'));
let edit=clone(original);edit.levels[0].gold_cost='77';edit.levels[0].materials=[{item_id:'stone_fire_low',quantity:'3'},{item_id:'stone_water_low',quantity:'2'}];edit.levels[0].attributes[0].value=17;
ok(run('rpcAdminSpiritRootSave',edit).success,'save full root');
ok(run('rpcAdminSpiritRootGet',{id:'fire'}).data.levels[0].gold_cost==='77','readback');
list=run('rpcAdminSpiritRootList',{});ok(list.data.find(r=>r.id==='fire').levels[0].attributes[0].value===17,'seed never overwrites edits');
let bad=clone(edit);bad.levels[0].materials[0].item_id='missing-material';ok(!run('rpcAdminSpiritRootSave',bad).success,'missing item rejected');
ok(run('rpcAdminSpiritRootGet',{id:'fire'}).data.levels[0].gold_cost==='77','SQL rollback complete');
for(const change of [r=>r.levels[1].level=1,r=>r.levels[0].success_rate_bps=10001,r=>r.levels[0].materials.push(r.levels[0].materials[0]),r=>r.levels[0].gold_cost='9007199254740992',r=>r.levels[0].attributes[0].code='atk']){
 bad=clone(edit);change(bad);ok(!run('rpcAdminSpiritRootSave',bad).success,'invalid payload rejected');
}
bad=clone(edit);bad.max_level--;bad.levels.pop();ok(!run('rpcAdminSpiritRootSave',bad).success,'no max decrease');
ok(Number(sql("SELECT count(*)::INT AS count FROM spirit_root_admin_audit WHERE root_id='fire'")[0].count)===1,'audit only committed save');
const page=run('rpcAdminSpiritRootMaterials',{limit:2});ok(page.data.items.length===2&&!!page.data.next_cursor,'material pagination');
const page2=run('rpcAdminSpiritRootMaterials',{limit:2,cursor:page.data.next_cursor});ok(page2.data.items.every(x=>x.id>page.data.next_cursor),'keyset cursor');
function reset(){store.clear();events=0;for(const row of [
 {collection:'player_profiles',key:'main',userId:'player',value:{elements:{fire:0},resources:{gold:1000}}},
 {collection:'player_inventory',key:'items',userId:'player',value:{items:[{item_id:'stone_fire_low',quantity:10},{item_id:'stone_water_low',quantity:5},{item_id:'element_enlightenment_charm',quantity:2}]}}])store.set(key(row),{...row,version:String(++serial)});}
const profile=()=>store.get('player_profiles/main/player').value;
const inv=()=>store.get('player_inventory/items/player').value.items;
const qty=id=>inv().filter(i=>i.item_id===id).reduce((s,i)=>s+i.quantity,0);
context.upgradeCharmMultiplier=()=>1.5;
reset();context.Math.random=()=>0.99;
let result=run('upgradeElement',{element:'fire',request_id:'once'},'player');ok(result.success&&profile().elements.fire===1,'100% guaranteed');
ok(profile().resources.gold===923&&qty('stone_fire_low')===7&&qty('stone_water_low')===3,'multiple materials and gold charged exactly');
ok(run('upgradeElement',{element:'fire',request_id:'once'},'player').duplicate,'durable duplicate receipt');ok(profile().resources.gold===923&&events===1,'no duplicate debit/event');
ok(!run('upgradeElement',{element:'water',request_id:'once'},'player').success,'request mismatch');
edit.levels[0].success_rate_bps=0;ok(run('rpcAdminSpiritRootSave',edit).success,'save zero rate');
reset();context.Math.random=()=>0;result=run('upgradeElement',{element:'fire',use_charm:true,request_id:'zero'},'player');
ok(!result.success&&result.attempted&&profile().elements.fire===0,'0% always fails including random=0');
ok(qty('stone_fire_low')===7&&qty('stone_water_low')===3&&qty('element_enlightenment_charm')===1&&profile().resources.gold===923,'failure consumption unchanged');
reset();inv().find(i=>i.item_id==='stone_water_low').quantity=1;result=run('upgradeElement',{element:'fire',use_charm:true},'player');ok(!result.attempted&&profile().resources.gold===1000&&qty('stone_fire_low')===10&&qty('element_enlightenment_charm')===2,'insufficient secondary material no partial debit');
reset();conflict=true;result=run('upgradeElement',{element:'fire',request_id:'race'},'player');ok(!result.attempted&&profile().resources.gold===1000&&!store.has('player_item_requests/element:race/player'),'concurrent storage failure atomic');
ok(run('rpcAdminSpiritRootDelete',{id:'fire'}).data.active===false,'disable root');reset();ok(!run('upgradeElement',{element:'fire'},'player').attempted&&profile().resources.gold===1000,'disabled root blocks');
const state=run('getElementUpgradeState',{element:'fire'},'player');ok(state.root.levels[0].attributes[0].value===17,'disabled keeps combat attributes');
context.progression=clone(progression);vm.runInContext('srOverlayProgression(nk,progression)',context);ok(context.progression.element_combat.root_levels.fire['1']===17,'bootstrap map from DB');
ok(run('getElementUpgradeState',{element:'all'},'player').roots.length===5,'pre-battle root refresh');
edit.active=true;run('rpcAdminSpiritRootSave',edit);reset();
const baseRows=[...store.values()].map(clone);store.clear();
for(const serverId of ['s1','s2'])for(const row of baseRows) {row.key=serverId+':g1:'+(row.collection==='player_profiles'?'main':'items');store.set(key(row),clone(row));}
const upgrade=vm.runInContext('upgradeElement',context);
for(const serverId of ['s1','s2']){
 const runtime=context.characterRuntime(nk,{accountId:'player',serverId,generation:1});
 const response=JSON.parse(upgrade({userId:'player'},{},runtime,JSON.stringify({element:'fire',request_id:'scoped'})));
 ok(response.attempted,'real character adapter permits upgrade and scoped receipt');
 ok(store.get(`player_profiles/${serverId}:g1:main/player`).value.resources.gold===923,'each character pays once');
 ok(store.has(`player_item_requests/${serverId}:g1:element:scoped/player`),'receipt scoped by server and generation');
}
console.log(JSON.stringify({status:'PASS',checks,sql_calls:sqlCalls,scope:'disposable PostgreSQL + runtime RPCs, no live database mutations'}));
