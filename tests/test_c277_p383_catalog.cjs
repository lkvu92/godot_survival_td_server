const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const assert = require("node:assert/strict");
let now = 10000;
const ctx = vm.createContext({Date:class extends Date {static now(){return now}}});
for (const name of ["config_rpc","progression_rpc"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../nakama/data/modules/build",name+".js"),"utf8"),ctx);
}
let reads=0, builds=0, stamp="one", broken=false;
const nk={
    leaderboardRecordWrite(){},
    sqlQuery(sql,[prior]){
        reads++;
        assert(sql.includes("CASE WHEN st.stamp = $1 THEN NULL"));
        return [{stamp,bundle:stamp===prior?null:JSON.stringify({generation:stamp})}];
    }
};
ctx.c277BuildCatalog=(_,stamp,raw)=>{
    builds++;
    assert.equal(raw.generation,stamp);
    if(broken)throw Error("failed build");
    return {stamp};
};
const first=ctx.c277EnsureCatalog(nk);
assert.strictEqual(ctx.c277EnsureCatalog(nk),first);
assert.equal(reads,1);
now+=2001;
assert.strictEqual(ctx.c277EnsureCatalog(nk),first);
assert.equal(builds,1);
assert.equal(reads,2);
stamp="two";
ctx.c277InvalidateCatalogCache();
broken=true;
assert.throws(()=>ctx.c277EnsureCatalog(nk),/failed build/);
broken=false;
assert.equal(ctx.c277EnsureCatalog(nk).stamp,"two");
assert.equal(reads,4);
assert.equal(builds,3);
stamp="three";
broken=true;
assert.throws(()=>ctx.c277EnsureCatalog(nk,true),/failed build/);
broken=false;
assert.equal(ctx.c277EnsureCatalog(nk).stamp,"three");
assert.equal(reads,6);
assert.equal(builds,5);
assert.equal(ctx.c277EnsureCatalog(nk,true).stamp,"three");
assert.equal(reads,7);
assert.equal(builds,5);
console.log("PASS catalog TTL, stamp hit, invalidation, retry and forced reload");
const readSkills = ctx.c277DeferredCatalogRows('[{"id":"skill_1","levels":[1]}]');
const readChanged = ctx.c277DeferredCatalogRows('[{"id":"skill_1","levels":[2]}]');
assert.strictEqual(readSkills(),readSkills());
assert.equal(readSkills()[0].levels[0],1);
assert.equal(readChanged()[0].levels[0],2);
assert.equal(readSkills()[0].levels[0],1);
const malformed = ctx.c277DeferredCatalogRows('{"not":"rows"}');
assert.throws(malformed,/C277_CATALOG_GROUP_INVALID/);
assert.throws(malformed,/C277_CATALOG_GROUP_INVALID/);
console.log("PASS deferred groups, per-generation reuse and invalid group rejection");
