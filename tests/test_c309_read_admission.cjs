const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../nakama/data/build/index.js'),'utf8'),context);
let failures=0;
for (const route of ['get_player_avatars','get_leaderboard_records']) {
  for (const [mode,decision,code] of [
    ['enforce','limit',429],['enforce','unavailable',503],
    ['enforce','allow',401],['enforce','local',401],
    ['observe','limit',401],['off','limit',401],['enforce','blocked',503]
  ]) {
    const steps=[];
    const nk={
      leaderboardRecordWrite(){}, uuidv4:()=> 'fixture',
      httpRequest(){
        steps.push('budget');
        if (decision==='unavailable') throw Error('offline');
        return {code:200,body:JSON.stringify({decision:decision==='blocked'?'allow':decision})};
      },
      sqlQuery(q){
        if (q.includes('stamp_calc')) { steps.push('catalog'); return []; }
        if (q.includes('account_archive_restore_gate')) {
          steps.push('gate');
          return [{state:decision==='blocked'?'blocked':'ready'}];
        }
        throw Error('unexpected SQL');
      }
    };
    // Stop admitted calls before gameplay. The Docker suite covers actual reads.
    context.requireCurrentLogin=()=>{steps.push('login');return JSON.stringify({success:false,code:401});};
    const actor={userId:'fixture',env:{ACCOUNT_IDENTITY_SECRET:'fixture',C309_READ_MODE:mode}};
    const reply=JSON.parse(context['linkedRpc_'+route](actor,{warn(){},error(){}},nk,'{}'));
    const expected=mode==='off'?[]:['budget'];
    if (code===401) expected.push('gate','catalog','login');
    if (decision==='blocked') expected.push('gate');
    console.log(route,mode,decision,reply.code,steps.join(','));
    if (reply.code!==code || steps.join()!==expected.join()) failures++;
  }
}
assert.equal(failures,0);
console.log('PASS 14/14 read admission checks');
