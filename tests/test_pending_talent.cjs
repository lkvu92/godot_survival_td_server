const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const read = p => JSON.parse(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'));
const catalog = read('data/items.json'), progression = read('data/progression.json');
const mountedContext=vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/build/index.js'),'utf8'),mountedContext);
const clone=x=>JSON.parse(JSON.stringify(x));
let db, conflict=false, revision=0;
const key=(collection,k)=>collection+':'+k;
function row(collection,k,value){db[key(collection,k)]={collection,key:k,userId:'u',value:clone(value),version:'v'+(++revision)};}
const nk={
 sqlQuery(sql,args){if(sql.includes('FROM game_config'))return [{value:clone(progression)}];if(sql.includes('FROM game_items'))return catalog.filter(i=>i.id===args[0]).map(clone);throw Error('Unexpected SQL '+sql);},
 accountGetId:()=>({user:{username:'Player'}}),uuidv4:()=> 'abcdefgh-0000-0000-0000-000000000000',
 storageRead(reads){return reads.flatMap(r=>db[key(r.collection,r.key)]?[clone(db[key(r.collection,r.key)])]:[]);},
 storageWrite(writes){
  if(conflict) throw Error('conflict');
  for(const w of writes){const current=db[key(w.collection,w.key)];assert(w.version==='*'?!current:current && current.version===w.version,'CAS');}
  for(const w of writes) row(w.collection,w.key,w.value);
 }
};
function reset(){db={};conflict=false;row('player_profiles','main',{display_name:'Initial',name_changes_used:0,level:15,elements:{fire:12},resources:{gold:1000000,gems:20000}});row('player_identity','name',{display_name:'Initial',name_changes_used:0});row('player_inventory','items',{items:[{item_id:'rename_talisman',quantity:2},{item_id:'spirit_root_reset',quantity:2}]});}
const profile=()=>db['player_profiles:main'].value;
const inventory=()=>db['player_inventory:items'].value.items;
const quantity=id=>inventory().filter(i=>i.item_id===id).reduce((n,i)=>n+i.quantity,0);
// Exercise the real RPC and planner boundary with an in-memory economy transaction.
const talent=vm.runInContext('talismanAction',mountedContext);
const talentNk={...nk,sqlQuery(sql,args){
 if(sql.includes('profile_command_result'))return [{result:db['receipt:'+args[3]]||null}];
 if(sql.includes('FROM public.player_action_processes'))return db.pending?[clone(db.pending)]:[];
 if(sql.includes('commit_player_action')){
  const [, , ,id,,version,profileJson,responseJson,extrasJson,processJson]=args;
  const process=JSON.parse(processJson);
  nk.storageWrite([{collection:'player_profiles',key:'main',version,value:JSON.parse(profileJson)},
    ...JSON.parse(extrasJson).map(w=>({...w,version:w.expected_version}))]);
  db.pending=process.status==='pending'?process:null;
  db['receipt:'+id]=JSON.parse(responseJson);
  return [{result:db['receipt:'+id]}];
 }
 return nk.sqlQuery(sql,args);
}};
vm.runInContext('featurePrepareWriteBatch=mailCombatPrepareWriteBatch=(nk,user,writes)=>({writes,reports:[]})',mountedContext);
const sendTalent=body=>JSON.parse(talent({userId:'u',env:{LOG_ECONOMY_ENABLED:'true'}},{},talentNk,JSON.stringify(body)));
const reroll=(id,extra={})=>sendTalent({action:'reroll_talent_batch',request_id:id,...extra});
const resolve=(process_id,decision)=>sendTalent({action:'resolve_talent',request_id:decision,process_id,decision});
reset();const roll=reroll('roll-a');assert(roll.success);assert.equal(quantity('spirit_root_reset'),1);assert.equal(profile().level,15);assert.equal(profile().elements.fire,12);
assert.equal(roll.process.area_type,'inventory');assert(!profile().talent_score);
assert(reroll('roll-a').duplicate);assert.equal(quantity('spirit_root_reset'),1);
assert.equal(reroll('other').process.id,roll.process.id);assert.equal(quantity('spirit_root_reset'),1);
assert(!resolve('unknown','confirmed').success);
assert(resolve(roll.process.id,'confirmed').success);
assert.deepEqual(profile().element_affinities,roll.process.preview);
assert(resolve(roll.process.id,'confirmed').duplicate);
assert(!resolve(roll.process.id,'cancelled').success);
reset();const old=clone(profile());
assert(!reroll('invalid',{max_attempts:0}).success);
assert(!reroll('batch',{max_attempts:2}).success);
assert(!reroll('filtered',{filters:{elements:['fire']}}).success);
assert.equal(quantity('spirit_root_reset'),2);
const single=reroll('single');
assert(single.success);assert.equal(single.process.metadata.attempts,1);
assert.equal(quantity('spirit_root_reset'),1);
assert(resolve(single.process.id,'cancelled').success);assert.deepEqual(profile(),old);
assert.equal(quantity('spirit_root_reset'),1);
row('player_stage_runs','active',{status:'active',expires_at_ms:Date.now()+60000});assert(!reroll('roll-b').success);assert.equal(quantity('spirit_root_reset'),1);
reset();conflict=true;assert(!reroll('failed-roll').success);assert.equal(quantity('spirit_root_reset'),2);assert(!profile().talent_score);
console.log('PASS C377 talent process');
