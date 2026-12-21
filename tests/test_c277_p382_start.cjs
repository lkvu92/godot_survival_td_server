const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ctx = vm.createContext({});
for (const name of ["config_rpc","progression_rpc","inventory_rpc"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,"../nakama/data/modules/build",name+".js"),"utf8"),ctx);
}
let catalog = {stageWavesByStageId:{}};
let reads = 0, count = 2;
Object.assign(ctx, {
    c277EnsureCatalog: () => catalog,
    thanLuanConfig: () => ({}),
    thanLuanBattleSnapshot: () => ({}),
    cpObject: v => v,
    hdBattleSnapshot: (_,user,profile,hero,level) => ({hero,level}),
    enemyCatalogVersion: () => "v2",
    talismanServerNowMs: () => 100
});
const native = {
    leaderboardRecordWrite(){},
    uuidv4: () => "run-1",
    storageRead: () => assert.fail("unexpected storage re-read"),
    sqlQuery(sql, params) {
        assert(sql.includes("entries::TEXT AS entries"));
        assert.equal(params[0],"stage-1");
        reads++;
        return Array.from({length:count}, (_,i)=>({
            stage_id:"stage-1", wave_index:i, wave_id:"wave-"+i,
            entries:JSON.stringify([{species_id:"boss",count:2,exp:3}])
        }));
    }
};
function start(level) {
    const rows = [
        {collection:"player_stage_runs",version:"run-v0"},
        {collection:"player_inventory",value:{items:[]}},
        {collection:"player_profiles",value:{level:50}},
        {collection:"player_heroes",value:{heroes:[{hero_id:"hero",level}]}}
    ];
    const before = JSON.stringify(rows);
    const nk = ctx.c277WithStaticCatalog(native);
    const result = ctx.talismanCreateStageRun(nk,"user","stage-1","legend","hero",rows);
    assert.equal(JSON.stringify(rows),before);
    assert.equal(result.version,"run-v0");
    assert.equal(result.run.domain_snapshot.level,level);
    assert.equal(result.run.max_stage_base_exp,6*count);
    assert.equal(result.run.min_win_duration_ms,1500*count);
}
start(7);
start(8);
assert.equal(reads,1);
catalog = {stageWavesByStageId:{}};
count = 4;
start(9);
assert.equal(reads,2);
console.log("PASS P3.8.2 wave reuse, catalog replacement, player isolation and run version");
