const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/server_admin.js'), 'utf8');
const context = vm.createContext({
  serverRequest: (payload) => JSON.parse(payload || '{}'),
  serverFailure: (reason, code, message) => JSON.stringify({ success: false, reason, code, message }),
});
vm.runInContext(code, context);
const inspect = vm.runInContext('adminThienDaoInspect', context);
const reports = vm.runInContext('adminThienDaoReports', context);
const transition = vm.runInContext('adminThienDaoTransition', context);
const setExpBenefit = vm.runInContext('adminThienDaoSetExpBenefit', context);

const admin = { userId: '00000000-0000-0000-0000-000000000001', env: { CONFIG_ADMIN_USER_ID: '00000000-0000-0000-0000-000000000001' } };
const guest = { userId: '00000000-0000-0000-0000-000000000002', env: admin.env };
const request = JSON.stringify({ server_id: 's001', generation: 2 });
let bossReads = 0;
const nk = {
  sqlQuery(sql) {
    if (sql.includes('FROM game_servers')) return [{ server_id: 's001', display_name: 'S1', status: 'open', generation: 2,
      revision: '8', exp_multiplier_bps: 12500, level_cap: 200, season_unlocks: { heavenly_map: true }, config_version: '9' }];
    if (sql.includes('to_regclass')) return [{ table_name: 'thien_dao_boss_instances' }];
    if (sql.includes('FROM log_economy.thien_dao_stream_delivery')) return [];
    if (sql.includes('FROM thien_dao_boss_instances')) {
      bossReads++;
      return [{ season_id: 'season_1', boss_id: 'thien_dao', status: 'passed', hp: '0', max_hp: '100000000',
        regen_hp_per_second: '0', hp_version: '3', config_version: '9', finisher_id: null }];
    }
    if (sql.includes('FROM log_economy.thien_dao_fight')) return [{season_id:'season_1',active_fights:1,
      settled_fights:2,accepted_reports:0,flagged_reports:1,pending_reviews:1,rejected_reviews:0,
      rejected_reports:1,overdue_fights:0,last_report_at:null}];
    throw new Error(`Unexpected query: ${sql}`);
  },
};

assert.equal(JSON.parse(inspect(guest, null, nk, request)).reason, 'FORBIDDEN');
assert.equal(bossReads, 0);
assert.equal(JSON.parse(inspect(admin, null, nk, JSON.stringify({ server_id: 's001', generation: 1 }))).reason, 'GENERATION_MISMATCH');
assert.equal(bossReads, 0);
const result = JSON.parse(inspect(admin, null, nk, request));
assert.equal(result.success, true);
assert.equal(result.server.level_cap, 200);
assert.equal(result.server.revision, '8');
assert.equal(result.bosses[0].hp, '0');
assert.equal(result.sanity[0].flagged_reports,1);
assert.equal(bossReads, 1);
assert.equal(JSON.parse(reports(guest,null,nk,JSON.stringify({server_id:'s001',generation:2,season_id:'season_1'}))).reason,'FORBIDDEN');
assert.equal(JSON.parse(reports(admin,null,nk,JSON.stringify({server_id:'s001',generation:1,season_id:'season_1'}))).reason,'GENERATION_MISMATCH');
let transitions = 0;
const transitionNk = { sqlQuery: (_sql, args) => { transitions++; return [{result:JSON.stringify({success:true,status:'paused',ready:args[8]})}]; } };
const command = JSON.stringify({server_id:'s001',generation:2,season_id:'season_1',expected_revision:'8',request_id:'pause_req_001',reason:'Review',action:'pause'});
assert.equal(JSON.parse(transition(guest,null,transitionNk,command)).reason,'FORBIDDEN');
assert.equal(transitions,0);
assert.equal(JSON.parse(transition({...admin,env:{...admin.env,THIEN_DAO_COMBAT_READY:'false'}},null,transitionNk,JSON.stringify({...JSON.parse(command),action:'activate'}))).reason,'COMBAT_NOT_READY');
assert.equal(transitions,0);
assert.equal(JSON.parse(transition(admin,null,transitionNk,command)).status,'paused');
assert.equal(transitions,1);
assert.equal(JSON.parse(transition({...admin,env:{...admin.env,THIEN_DAO_COMBAT_READY:'true'}},null,transitionNk,JSON.stringify({...JSON.parse(command),action:'activate'}))).success,true);
assert.equal(transitions,2);
let benefitWrites=0;
const benefitNk={sqlQuery:(_sql,args)=>{benefitWrites++;return [{result:JSON.stringify({success:true,exp_multiplier_bps:args[7]})}];}};
const benefitRequest=JSON.stringify({server_id:'s001',generation:2,season_id:'season_1',
  expected_revision:'8',request_id:'exp_change_001',reason:'Season balance',exp_multiplier_bps:20000});
assert.equal(JSON.parse(setExpBenefit(guest,null,benefitNk,benefitRequest)).reason,'FORBIDDEN');
assert.equal(JSON.parse(setExpBenefit(admin,null,benefitNk,JSON.stringify({...JSON.parse(benefitRequest),exp_multiplier_bps:10000}))).reason,'INVALID_REQUEST');
assert.equal(benefitWrites,0);
assert.equal(JSON.parse(setExpBenefit(admin,null,benefitNk,benefitRequest)).exp_multiplier_bps,20000);
assert.equal(benefitWrites,1);
console.log('PASS C308 admin inspect/transition/benefit: role, generation fence, readiness gate, boss snapshot');
