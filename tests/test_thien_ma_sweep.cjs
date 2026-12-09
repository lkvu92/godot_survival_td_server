// Exercise the existing production-RPC acceptance harness with both new chapters.
// Storage/profile fixtures are isolated; no real account or rewards are modified.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const file=path.join(__dirname,'test_stage_sweep.cjs');
const source=fs.readFileSync(file,'utf8');
for(const id of ['stage_9_01','stage_9_10','stage_10_01','stage_10_10']){
 const script=source.replaceAll('stage_1_1',id);
 vm.runInNewContext(script,{require,__dirname,console:{log(){}},Buffer},{filename:file});
 console.log('C301_SWEEP_PASS '+id+' (grade/mode gates, preview, atomic start, finish/cancel/replay)');
}
