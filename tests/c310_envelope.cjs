const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const started = new Date();
const context = vm.createContext({parseJsonb: value => value});
for (const name of ['seed','combat_power','server_context']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build',name+'.js'),'utf8'),context);
}
const rates = Object.fromEntries(['hp','atk','def'].map(key=>[key,Array(49).fill(0.02)]));
const attributes = {hp:1000,atk:100,def:10,attack_speed:100,crit_damage:1.5};
const build = {attributes,combat_level:20,draft_catalog:[]};
const fight = {server_elapsed_ms:10000,snapshot:{
  hero_definition:{formula_version:2,combat_rates:rates},
  arena_build:build,boss_attributes:{hp:5000,def:10},shared_max_hp:1000000,
  boss_combat:{arena_duration_seconds:10}
}};
const report = {schema_version:4,result:'timeout',elapsed_ms:10000,claimed_damage:10,
  boss_hp_end:4990,player_hp_end:1000,player_picks:[],damage_buckets:[[0,1,0,10]],
  hero_casts:[],talisman_casts:[],basic_attacks:1};
const verify = () => context.verifyThienDaoEnvelopeReport(fight,report);
for(let level=1;level<=50;level++){
  build.combat_level=level;
  report.player_hp_end=Math.ceil((1000+1000*rates.hp.slice(0,level-1).reduce((a,b)=>a+b,0))*3);
  const result=verify();
  assert.equal(result.verdict,'accepted',JSON.stringify(result));
  report.player_hp_end++;
  assert.equal(verify().reasonCodes[0],'ENVELOPE_HP_MISMATCH');
}
build.combat_level=51;
assert.equal(verify().reasonCodes[0],'INVALID_ENVELOPE_BUILD');
assert.equal(attributes.hp,1000);
console.log(JSON.stringify({test:'C310 frozen combat HP and rejection boundary without draft picks',
  started,finished:new Date(),levels:50,checks:102,status:'PASS'},null,2));
