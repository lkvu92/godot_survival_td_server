const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const initial=get('combatProgressionInitial'),advance=get('combatProgressionAdvance');
const rules=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8')).combat_leveling;
const state=initial(rules);assert.deepEqual(clone(state),{version:1,level:1,exp:0,earned_choices:0});
const partial=advance(rules,state,{exp:24,direct_levels:0});assert.equal(partial.state.exp,24);assert.equal(partial.level_gains,0);
const level=advance(rules,partial.state,{exp:1,direct_levels:0});assert.deepEqual(clone(level),{state:{version:1,level:2,exp:0,earned_choices:1},level_gains:1});
const direct=advance(rules,partial.state,{exp:999,direct_levels:2});assert.deepEqual(clone(direct),{state:{version:1,level:3,exp:0,earned_choices:2},level_gains:2});
checks.push('normalized_initial_state_exact_exp_boundary_and_direct_level_precedence');
const capped=advance(rules,state,{exp:Number.MAX_SAFE_INTEGER,direct_levels:0});
assert.deepEqual(clone(capped),{state:{version:1,level:50,exp:0,earned_choices:49},level_gains:49});
assert.deepEqual(clone(advance(rules,state,{exp:1,direct_levels:Number.MAX_SAFE_INTEGER})),clone(capped));
const wide={version:1,max_level:3,exp_required:[Number.MAX_SAFE_INTEGER,1,0]};
assert.deepEqual(clone(advance(wide,{version:1,level:1,exp:Number.MAX_SAFE_INTEGER-1,earned_choices:0},{exp:Number.MAX_SAFE_INTEGER,direct_levels:0})),
 {state:{version:1,level:3,exp:0,earned_choices:2},level_gains:2});
checks.push('cap_excess_and_safe_integer_awards_without_intermediate_sum_overflow');
for(const mutate of [x=>x.version=2,x=>x.level=0,x=>x.level=51,x=>x.exp=25,x=>x.exp=-1,x=>x.earned_choices=1,x=>x.extra=1]){
 const bad=clone(state);mutate(bad);assert.throws(()=>advance(rules,bad,{exp:1,direct_levels:0}));
}
for(const bad of [{exp:-1,direct_levels:0},{exp:1.5,direct_levels:0},{exp:1,direct_levels:true},{exp:1,direct_levels:-1},
 {exp:Number.MAX_SAFE_INTEGER+1,direct_levels:0},{exp:1},{exp:1,direct_levels:0,extra:1}])assert.throws(()=>advance(rules,state,bad));
assert.throws(()=>advance(rules,{version:1,level:50,exp:1,earned_choices:49},{exp:0,direct_levels:0}));
checks.push('malformed_or_unnormalized_state_and_invalid_awards_fail_closed');
const original=JSON.stringify(state),award={exp:100,direct_levels:0},result=advance(rules,state,award),saved=JSON.stringify(result);
assert.equal(JSON.stringify(state),original);award.exp=999;assert.equal(JSON.stringify(result),saved);
result.state.exp=0;assert.equal(JSON.stringify(state),original);
checks.push('input_and_output_state_awards_are_not_aliased_or_mutated');
const cases=[];
for(let n=1;n<=rules.max_level;n++){
 const values=n===rules.max_level?[0]:[0,rules.exp_required[n-1]-1];
 for(const exp of [...new Set(values)])for(const a of [{exp:0,direct_levels:0},{exp:1,direct_levels:0},
  {exp:n===rules.max_level?0:rules.exp_required[n-1],direct_levels:0},{exp:10000,direct_levels:0},{exp:100,direct_levels:1},{exp:100,direct_levels:3}]){
  const s={version:1,level:n,exp,earned_choices:n-1};cases.push({rules,state:s,award:a,expected:advance(rules,s,a)});
 }
}
cases.push({rules:wide,state:{version:1,level:1,exp:Number.MAX_SAFE_INTEGER-1,earned_choices:0},award:{exp:Number.MAX_SAFE_INTEGER,direct_levels:0},
 expected:advance(wide,{version:1,level:1,exp:Number.MAX_SAFE_INTEGER-1,earned_choices:0},{exp:Number.MAX_SAFE_INTEGER,direct_levels:0})});
checks.push('generated_boundary_cases_for_actual_godot_player_parity');
for(const amount of [0,1,25,100,10000,Number.MAX_SAFE_INTEGER]){
 const first=Math.floor(amount/2),one=advance(rules,state,{exp:amount,direct_levels:0});
 const left=advance(rules,state,{exp:first,direct_levels:0}),right=advance(rules,left.state,{exp:amount-first,direct_levels:0});
 assert.deepEqual(clone(one.state),clone(right.state));assert.equal(one.level_gains,left.level_gains+right.level_gains);
}
checks.push('split_exp_awards_preserve_normalized_state_and_total_choice_budget');
vm.runInContext('Math.random=function(){throw Error("Unexpected RNG")}',context);
assert.deepEqual(clone(advance(rules,state,{exp:25,direct_levels:0})),clone(level));
checks.push('transition_is_deterministic_without_rng_or_external_reads');
const parity=process.argv.indexOf('--parity-output');
if(process.argv.includes('--parity-json'))console.log('C277_PARITY_JSON='+JSON.stringify({version:1,cases}));
if(parity>=0)fs.writeFileSync(path.resolve(process.argv[parity+1]),JSON.stringify({version:1,cases},null,2)+'\n');
const report={status:'PASS',scope:'pure combat progression transitions; awards must already be server-authorized',checks,parity_cases:cases.length,
 artifact_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'nakama/data/modules/progression_rpc.ts','data/progression.json',
 'tests/test_logging_combat_progression.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')])),
 not_covered:['durable sequence/idempotency/expiry fencing','award authorization from match/wave facts','skill/support-card choice validation','production RPC/client routing and load acceptance']};
const output=process.argv.indexOf('--output');if(output>=0)fs.writeFileSync(path.resolve(process.argv[output+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS combat progression: '+checks.length+' groups; parity cases='+cases.length);
