const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../nakama/data/modules/build/progression_rpc.js"),"utf8");
function runtime(){
    const ctx=vm.createContext({});
    vm.runInContext(source,ctx);
    return ctx;
}
const a=runtime(),b=runtime(),cache=new Map();
const nk={localcacheGet:k=>cache.get(k),localcachePut:(k,v)=>cache.set(k,v)};
const cat={stamp:"v1"},prefix="c277:boot:v1:";
assert.equal(a.c277SharedWaveKey(nk,cat,"stage-a","legend"),"");
const key=a.c277SharedWaveKey(nk,cat,"stage-a","legend","stage-a");
assert.ok(key);
assert.equal(a.c277SharedWaveKey(nk,cat,"stage-b","legend","stage-a"),"");
assert.equal(a.c277SharedWaveKey({},cat,"stage-a","legend","stage-a"),"");
assert.notEqual(key,a.c277SharedWaveKey(nk,cat,"stage-a","normal","stage-a"));
assert.notEqual(key,a.c277SharedWaveKey(nk,{stamp:"v2"},"stage-a","legend","stage-a"));
const wave={version:1,stage_id:"stage-a",difficulty_id:"legend",content_version:"7",document:{id:"stage-a"},framework:{},total_exp:123};
const base={sizeDelta:100,wave_base:wave,doc_size_ok:true,reward_base:{version:2},total_exp:123,min_time:3000,stamina_cost:1};
const read=()=>b.c277ReadSharedWave(nk,key,"stage-a","legend","7");
assert.equal(read(),undefined);
for(const bad of ["{","null","x".repeat(524289),JSON.stringify({...base,total_exp:0}),
    ...[{seed:3},{run_id:"old"},{stage_id:"other"},{difficulty_id:"epic"},{content_version:"8"}]
       .map(fields=>JSON.stringify({...base,wave_base:{...wave,...fields}}))]){
    cache.set(prefix+key,bad);
    assert.equal(read(),undefined);
}
cache.set(prefix+key,JSON.stringify(base));
const copy=read();
assert.deepEqual(JSON.parse(JSON.stringify(copy)),base);
copy.wave_base.document.id="modified";
assert.equal(read().wave_base.document.id,"stage-a");
nk.localcacheGet=()=>{throw Error("cache unavailable")};
assert.equal(read(),undefined);
console.log("PASS cross-VM wave isolation, stamp, stage, mode, seed and failure fallback");
const heroKey=JSON.stringify(["v1","h","talisman_1"]);
const slot=prefix+a.c277HeroSlot(heroKey);
const hs={definition:{id:"h",formula_version:2},skills:[{id:"x"}],eqRules:{},eqDef:{id:"talisman_1"},eqSkills:[],sizeDelta:36};
nk.localcacheGet=k=>cache.get(k);
cache.set(slot,JSON.stringify({key:heroKey,value:hs}));
const readHero=()=>b.c277ReadHeroStatic(nk,heroKey,true);
assert.deepEqual(JSON.parse(JSON.stringify(readHero())),hs);
assert.equal(b.c277ReadHeroStatic(nk,heroKey,false),undefined);
readHero().definition.id="modified";
assert.equal(readHero().definition.id,"h");
for(const wrong of [["v2","h","talisman_1"],["v1","h","talisman_2"],["v1","other","talisman_1"]]){
    cache.set(slot,JSON.stringify({key:JSON.stringify(wrong),value:hs}));
    assert.equal(readHero(),undefined);
}
const staticWave={stage_id:"s",document:{waves:[1e-9,5e-324,"Tiếng Việt 🔥"]}};
const snapshot={combat_rules:{x:1e25},combat_leveling:{cap:99},reward_rules:{exp:31},
    hero_inputs:{definition:hs.definition,skills:hs.skills,level:1},
    equipment_inputs:{equipped:[]},settlement_inputs:{roadmap:{levels:[1,2]},boosts:[]},
    wave_inputs:{...staticWave,run_id:"run",seed:123},padding:""};
const wd=a.economyCampaignJsonbSize(staticWave)+a.c277StaticDelta([snapshot.reward_rules,snapshot.combat_rules,snapshot.combat_leveling,snapshot.settlement_inputs.roadmap]);
const hd=a.c277StaticDelta([hs.definition,hs.skills]);
function verify(){
    const before=JSON.stringify(snapshot);
    const actual=b.c277DynamicSnapshotSize(snapshot,wd,hd);
    assert.equal(actual,a.economyCampaignJsonbSize(snapshot));
    assert.equal(before,JSON.stringify(snapshot));
    return actual;
}
for(let i=1;i<=30;i++){
    snapshot.hero_inputs.level=i;
    snapshot.wave_inputs.run_id="run-"+i;
    snapshot.equipment_inputs.equipped=[{instance_id:"p"+i,durability:i,current_stats:{x:1e-8*i}}];
    snapshot.settlement_inputs.boosts.push({id:i});
    verify();
}
for(const n of [524287,524288,524289]){
    snapshot.padding="";
    snapshot.padding="a".repeat(n-verify());
    assert.equal(verify(),n);
}
snapshot.equipment_inputs.equipped=[{durability:Infinity}];
assert.throws(verify,/SOURCE_INVALID/);
console.log("PASS hero slot isolation and exact JSONB size at 512 KiB");
