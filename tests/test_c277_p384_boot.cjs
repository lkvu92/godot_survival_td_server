const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const cache = new Map();
let stamp="A", full=0, waves=0, stampChecks=0;
const nk={
    leaderboardRecordWrite(){},
    localcachePut(k,v,ttl){ assert.equal(ttl,180); cache.set(k,v); },
    localcacheGet(k){ return cache.get(k); },
    sqlQuery(sql,[prior]) {
        if (sql.includes("FROM game_stage_waves WHERE stage_id=")) {
            waves++;
            return [{stage_id:prior,wave_id:"1",entries:"[]",wave_index:1}];
        }
        stampChecks++;
        if (prior===stamp) return [{stamp,bundle:null}];
        full++;
        return [{stamp,bundle:JSON.stringify({generation:stamp}),game_skills:"[]",game_content_configs:"[]"}];
    }
};
function runtime(){
    const ctx=vm.createContext({});
    for(const name of ["config_rpc","progression_rpc"]){
        vm.runInContext(fs.readFileSync(path.join(__dirname,"../nakama/data/modules/build",name+".js"),"utf8"),ctx);
    }
    ctx.c277BuildCatalog=(_,stamp,doc)=>{
        assert.equal(stamp,doc.generation);
        assert.equal(doc.deferred_content,"[]");
        assert.equal(doc.game_skills,"[]");
        return {stamp,stageWavesByStageId:{}};
    };
    return ctx;
}
const init=runtime(),rpc=runtime();
const original=init.c277EnsureCatalog(nk,true,2000,true);
assert.equal(cache.size,4);
const key=vm.runInContext("C277_BOOT_KEY",init);
const wave=init.c277StageWaves(original,nk,"stage_a");
nk.localcachePut(key+"A:waves:stage_a",JSON.stringify(wave),180);
const fromNode=rpc.c277EnsureCatalog(nk);
assert.notStrictEqual(original,fromNode);
assert.equal(full,1);
assert.equal(stampChecks,2);
assert.equal(rpc.c277StageWaves(fromNode,nk,"stage_a").length,1);
assert.equal(waves,1);
cache.delete(key+"A:game_skills");
assert.equal(runtime().c277EnsureCatalog(nk).stamp,"A");
assert.equal(full,2);
stamp="B";
const changed=runtime();
const next=changed.c277EnsureCatalog(nk);
assert.equal(next.stamp,"B");
assert.equal(full,3);
changed.c277StageWaves(next,nk,"stage_a");
assert.equal(waves,2);
assert.equal(runtime().c277EnsureCatalog({...nk,localcacheGet(){throw Error("disabled")}}).stamp,"B");
assert.equal(full,4);
console.log("PASS stamp-checked node cache, separate VMs, expiry, catalog change and fallback");
