const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const rules = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/thien_dao.json'), 'utf8'));
const code = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/server_context.js'), 'utf8');
const userId = '00000000-0000-0000-0000-000000000001';
const context = vm.createContext({
  readContentConfig: (_nk, id) => id === 'thien_dao' ? rules : {},
  characterContext: () => ({ accountId: userId, serverId: 's001', generation: 2 }),
  readVipProgress: () => ({ configured: true, level: 6 }),
  monetizationMode: () => 'production',
  parseJsonb: (value) => value,
});
vm.runInContext(code, context);
const week = vm.runInContext('thienDaoWeek', context);
const status = vm.runInContext('thienDaoStatus', context);
const start = vm.runInContext('thienDaoStart', context);
const finish = vm.runInContext('thienDaoFinish', context);
const subscribe = vm.runInContext('thienDaoSubscribe', context);
const unsubscribe = vm.runInContext('thienDaoUnsubscribe', context);
const monday = Date.parse('2026-12-07T00:00:00+07:00');
assert.equal(week(monday - 1).next, monday);
assert.equal(week(monday).start, monday);
assert.equal(week(monday).next, monday + 7 * 86400000);

const threshold = Math.ceil(rules.eligibility.ascension_exp_required * 9999 / 10000);
let profile = { level: 99, exp: threshold - 1 };
const nk = {
  storageRead: () => [{ value: profile }],
  sqlQuery: (sql) => {
    if (sql.includes('FROM game_servers')) return [{ exp_multiplier_bps: 10000, level_cap: 99, season_unlocks: {}, revision: '2' }];
    if (sql.includes('FROM thien_dao_boss_instances')) return [{ boss_id: rules.boss_id, status: 'active', hp: '90000000', effective_hp: '90000000', max_hp: '100000000', hp_version: '4' }];
    if (sql.includes('FROM thien_dao_weekly_attempts')) return [{ max_attempts: 4, used_attempts: 2, revision: '3' }];
    throw Error('Unexpected SQL');
  },
};
const request = JSON.stringify({ server_id: 's001', generation: 2 });
let result = JSON.parse(status({ userId }, null, nk, request));
assert.equal(result.eligibility.eligible, false);
assert.equal(result.attempts.max, 5); // VIP 6 raises the stored weekly cap without consuming a turn.
assert.equal(result.attempts.remaining, 3);
profile = { level: 99, exp: threshold };
result = JSON.parse(status({ userId }, null, nk, request));
assert.equal(result.eligibility.eligible, true);
assert.equal(result.boss.hp, '90000000');
assert.equal(result.benefits.level_cap, 99);
assert.equal(result.combat_ready,true);
assert.equal(JSON.parse(status({userId,env:{THIEN_DAO_COMBAT_READY:'true'}},null,nk,request)).combat_ready,true);
assert.equal(JSON.parse(status({userId,env:{THIEN_DAO_COMBAT_READY:'false'}},null,nk,request)).combat_ready,false);
let joined = null, left = null;
nk.streamUserJoin = (user, session, stream, hidden, persistent) => {joined = {user,session,stream,hidden,persistent};return true;};
nk.streamUserLeave = (user, session, stream) => {left = {user,session,stream};};
assert.equal(JSON.parse(subscribe({userId},null,nk,request)).reason,'SOCKET_REQUIRED');
const watched = JSON.parse(subscribe({userId,sessionId:'socket-1'},null,nk,request));
assert.equal(watched.success,true);
assert.equal(watched.snapshot.boss.hp,'90000000');
assert.equal(joined.stream.label,'c308:s001:g2:season_1');
assert.equal(joined.hidden,true);
assert.equal(joined.persistent,false);
assert.equal(JSON.parse(unsubscribe({userId,sessionId:'socket-1'},null,nk,JSON.stringify({server_id:'s001',generation:2,season_id:'season_1'}))).success,true);
assert.equal(left.stream.label,joined.stream.label);
assert.equal(JSON.parse(status({ userId }, null, nk, JSON.stringify({ server_id: 's001', generation: 1 }))).reason, 'SERVER_SCOPE_REQUIRED');
let admissionArgs;
nk.sqlQuery = (sql, args) => {
  if (!sql.includes('thien_dao_admit_fight')) throw Error('Unexpected SQL');
  admissionArgs = args;
  return [{ result: { success: true, fight_id: 'fight-1', attempts: { max: 5, used: 1, remaining: 4 } } }];
};
vm.runInContext('thienDaoBuildCombat=()=>({attributes:{hp:1,atk:1}})', context);
const startRequest = JSON.stringify({ server_id: 's001', generation: 2,
  hero_id: 'hero_1', request_id: 'request_0001', max_attempts: 99 });
assert.equal(JSON.parse(start({ userId, env: { THIEN_DAO_COMBAT_READY: 'false' } }, null, nk, startRequest)).reason, 'COMBAT_NOT_READY');
assert.equal(admissionArgs, undefined); // Readiness failure cannot debit weekly attempts.
assert.equal(JSON.parse(start({ userId, env: { THIEN_DAO_COMBAT_READY: 'true' } }, null, nk, JSON.stringify({ server_id: 's001', generation: 2,
  hero_id: 'hero_1', request_id: 'request_0001', max_attempts: 99 }))).success, true);
assert.equal(admissionArgs[6], 5); // Client cannot grant itself extra turns.
assert.equal(admissionArgs[7], rules.eligibility.ascension_exp_required);
assert.equal(JSON.parse(admissionArgs[8]).attributes.hp, 1);
assert.equal(JSON.parse(start({ userId, env: { THIEN_DAO_COMBAT_READY: 'true' } }, null, nk, JSON.stringify({ server_id: 's001', generation: 2,
  hero_id: 'hero_1', request_id: 'short' }))).reason, 'INVALID_REQUEST');
const fightId = '00000000-0000-0000-0000-000000000123';
const finishRequest = {server_id:'s001',generation:2,fight_id:fightId,sequence:1,request_id:'finish_0001',
  report:{schema_version:1,result:'loss',claimed_damage:42,elapsed_ms:1000,events:[
    {t_ms:500,actor:'hero',target:'boss',action_id:'basic',damage:42,
      pre_local_hp:53097825,post_local_hp:53097783}]}};
let commitArgs;
nk.sqlQuery = (sql,args) => {
  if(sql.includes('FROM log_economy.thien_dao_fight'))return [{fight_id:fightId,snapshot:{
    hero_definition:{skill_pool:['hero_1_skill_1']},arena_build:{attributes:{atk:1000}},
    boss_attributes:{hp:53097825,def:1000},boss_combat:{arena_duration_seconds:180,skills:[]}}}];
  if(sql.includes('thien_dao_commit_with_evidence')){commitArgs=args;return [{result:{success:true,verdict:'flagged',validated_damage:0}}];}
  throw Error('Unexpected SQL');
};
const finishLogger={warn:()=>{}};
assert.equal(JSON.parse(finish({userId},finishLogger,nk,JSON.stringify({...finishRequest,report:{...finishRequest.report,claimed_damage:43}}))).reason,'INVALID_REPORT');
assert.equal(JSON.parse(finish({userId},finishLogger,nk,JSON.stringify({...finishRequest,report:{...finishRequest.report,
  events:[{...finishRequest.report.events[0],action_id:'fake_skill'}]}}))).reason,'INVALID_REPORT');
assert.equal(commitArgs,undefined);
assert.equal(JSON.parse(finish({userId},finishLogger,nk,JSON.stringify(finishRequest))).verdict,'flagged');
assert.equal(commitArgs[3],'flagged');
assert.equal(commitArgs[4],0);
assert.equal(commitArgs[5],'REPLAY_PENDING');
assert.equal(JSON.parse(finish({userId,env:{THIEN_DAO_ENVELOPE_VERIFIER:'true'}},finishLogger,nk,JSON.stringify(finishRequest))).validated_damage,0);
assert.equal(commitArgs[3],'flagged');
assert.equal(commitArgs[4],0);
assert.equal(JSON.parse(finish({userId},finishLogger,nk,JSON.stringify({...finishRequest,server_id:'s002'}))).reason,'SERVER_SCOPE_REQUIRED');
console.log('PASS C308 status/admission wrapper: 99.99 gate, VIP quota, Vietnam week, scope');
