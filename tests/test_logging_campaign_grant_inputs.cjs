const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),clone=x=>JSON.parse(JSON.stringify(x));
for(const name of ['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc','inventory_rpc'])
 vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),checks=[],f=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);
f.base.profile.value.level=1;const snapshot=f.run(),rewards=clone(snapshot.reward_rules);rewards.version=1;delete rewards.grant_inputs;
const loot=[{item_id:'stack',quantity:5},{item_id:'unique',quantity:2},{item_id:'talisman_fragment_1',quantity:3},{resource_id:'gold',quantity:10}];
for(const reward of loot)reward.drop_rate=1;
for(const grade of ['S','A','B','C','D'])rewards.loot_by_grade[grade]=clone(loot);
rewards.ticket_probabilities=[1,0,0];rewards.tower_ticket_rate=0;
const inputs={version:1,items:[{id:'stack',stackable:true,max_stack:3},{id:'unique',stackable:false,max_stack:1},{id:'talisman_fragment_1',stackable:true,max_stack:999999}]};
let currentQueries=0;
const nk={sqlQuery(sql,params){currentQueries++;if(sql==='SELECT fixture')return [{id:params[0]}];throw Error('Unexpected live query: '+sql);}};
const scope=get('economyCampaignGrantScope')(nk,inputs,rewards),grant=get('serverGrantInventoryItem');
let inventory=[{item_id:'stack',quantity:2,metadata:'preserve'},{item_id:'talisman_fragment_1',quantity:999998}];
for(const reward of loot.filter(x=>x.item_id))assert(grant(scope.nk,inventory,reward.item_id,reward.quantity));
assert.deepEqual(inventory.filter(x=>x.item_id==='stack').map(x=>x.quantity),[3,3,1]);
assert.equal(inventory[0].metadata,'preserve');assert.equal(inventory.filter(x=>x.item_id==='unique').length,2);
assert(inventory.filter(x=>x.item_id==='unique').every(x=>x.quantity===1&&typeof x.acquired_at==='string'));
assert.deepEqual(inventory.filter(x=>x.item_id==='talisman_fragment_1').map(x=>x.quantity),[999999,2]);assert.equal(currentQueries,0);
checks.push('real_grant_helper_uses_frozen_stacks_instances_and_fragment_rules_without_live_item_reads');
const changed=clone(inputs),detached=get('economyCampaignGrantScope')(nk,changed,rewards);
changed.items[0].max_stack=999;detached.inputs.items[0].max_stack=999;
const row=detached.nk.sqlQuery('SELECT stackable, max_stack FROM game_items WHERE id = $1',['stack']);row[0].max_stack=999;
assert.equal(detached.nk.sqlQuery('SELECT stackable, max_stack FROM game_items WHERE id = $1',['stack'])[0].max_stack,3);
assert.equal(detached.nk.sqlQuery('SELECT fixture',['retained'])[0].id,'retained');assert.equal(currentQueries,1);
checks.push('scope_is_detached_and_returns_fresh_rows_while_preserving_unrelated_queries');
for(const mutate of [x=>x.items.pop(),x=>x.items.push(clone(x.items[0])),x=>x.items.push({id:'extra',stackable:true,max_stack:1}),
 x=>x.items[0].max_stack=0,x=>x.items[0].max_stack=1.5,x=>x.items[0].max_stack=Infinity,x=>x.items[0].stackable='true',
 x=>x.items[2].max_stack=999,x=>x.items[2].stackable=false,x=>x.items[0].extra=true,x=>x.version=2,x=>x.extra=true]){
 const value=clone(inputs);mutate(value);assert.throws(()=>get('economyCampaignGrantScope')(nk,value,rewards));
}
assert.throws(()=>scope.nk.sqlQuery('SELECT stackable, max_stack FROM game_items WHERE id = $1',['unknown']),/MATCH_GRANT_QUERY_INVALID/);
assert.throws(()=>scope.nk.sqlQuery('SELECT stackable, max_stack FROM game_items WHERE id = $1',['stack','extra']),/MATCH_GRANT_QUERY_INVALID/);
assert.throws(()=>scope.nk.sqlQuery('select id from GAME_ITEMS'),/MATCH_GRANT_QUERY_INVALID/);
checks.push('missing_duplicate_extra_invalid_definitions_and_unknown_item_queries_fail_closed');
const tickets=clone(rewards);tickets.stage_id='stage_1_10';tickets.is_boss=true;tickets.ticket_probabilities=[0,1,0];tickets.tower_ticket_rate=1;
const ticketInputs=clone(inputs);ticketInputs.items.push({id:'campaign_sweep_ticket',stackable:true,max_stack:9},{id:'tower_sweep_ticket',stackable:true,max_stack:7});
assert.throws(()=>get('economyCampaignGrantScope')(nk,inputs,tickets),/MATCH_GRANT_INPUT_INVALID/);
const ticketScope=get('economyCampaignGrantScope')(nk,ticketInputs,tickets);
assert(grant(ticketScope.nk,[],'campaign_sweep_ticket',1));assert(grant(ticketScope.nk,[],'tower_sweep_ticket',1));
checks.push('possible_fixed_campaign_and_boss_tickets_require_bound_definitions');
const tolerant=clone(rewards);tolerant.ticket_probabilities=[0.9999995,0,0];
assert.equal(get('economyCampaignTicketQuantity')(tolerant,0.9999999),2);
assert.throws(()=>get('economyCampaignGrantScope')(nk,inputs,tolerant),/MATCH_GRANT_INPUT_INVALID/);
const tolerantInputs=clone(inputs);tolerantInputs.items.push({id:'campaign_sweep_ticket',stackable:true,max_stack:9});
assert(get('economyCampaignGrantScope')(nk,JSON.stringify(tolerantInputs),tolerant));
checks.push('ticket_binding_matches_actual_roll_when_probability_sum_is_within_publication_tolerance');
for(const name of ['cultivationEnsureProfile','cultivationEnsurePreview','progressionReconcileLevelUnlocks'])context[name]=()=>{};
context.progressionCompleteStage=()=>{};context.staminaMax=()=>100;context.staminaClamp=(_nk,x)=>x;
context.eventRecord=()=>assert.fail('no progress');context.writePlayerLeaderboardRecords=()=>assert.fail('no leaderboard');
context.getRemoteConfigValue=()=>assert.fail('no current config');vm.runInContext('Math.random=()=>0.5',context);
const owner=f.base.profile.userId,rows=[clone(f.base.profile),clone(f.base.heroes),clone(f.base.inventory),{
 collection:'player_stage_runs',key:'active',userId:owner,version:'r-v1',value:{run_id:snapshot.run_id,stage_id:'stage_fixture',difficulty_id:'normal',
 status:'active',started_at_ms:Date.now()-10000,expires_at_ms:Date.now()+60000,min_win_duration_ms:3000,
 talisman:get('economyCampaignTalismanProjection')(snapshot.equipment_inputs)}}];
Object.assign(rows[0].value,{progression_version:2,exp:0,stamina:20,resources:{gold:100},completed_stage_levels:[]});
rows[1].value.heroes[0].exp=0;
const plannerNk={...nk,storageRead:requests=>requests.flatMap(r=>rows.filter(o=>o.collection===r.collection&&o.key===r.key).map(clone)),
 storageWrite:()=>assert.fail('no writes'),sqlExec:()=>assert.fail('no SQL mutations')};
const request={run_id:snapshot.run_id,stage_id:'stage_fixture',difficulty_id:'normal',hero_id:'hero_fixture',won:true,base_exp:2,killed_enemies:0,objective_hp_ratio:1};
const before=clone(rows),queriesBefore=currentQueries,prepare=get('prepareStageSettlement');
const plan=prepare({userId:owner},plannerNk,JSON.stringify(request),rewards,snapshot.equipment_inputs,snapshot.hero_inputs,undefined,undefined,inputs);
assert(JSON.parse(plan.response).success);assert.equal(plan.writes.length,4);assert.deepEqual(rows,before);assert.equal(currentQueries,queriesBefore);
const resultItems=plan.writes.find(x=>x.collection==='player_inventory').value.items;
assert.deepEqual(Array.from(resultItems.filter(x=>x.item_id==='stack'),x=>x.quantity),[3,2]);
assert.equal(resultItems.filter(x=>x.item_id==='unique').length,2);assert.equal(plan.writes[0].value.resources.gold,110);
checks.push('actual_settlement_planner_runs_real_grant_helper_without_item_stubs_live_reads_or_durable_side_effects');
assert.throws(()=>prepare({userId:owner},plannerNk,JSON.stringify(request),undefined,undefined,undefined,undefined,undefined,inputs),/MATCH_SNAPSHOT_INVALID/);
assert.deepEqual(rows,before);
checks.push('grant_input_requires_trusted_frozen_reward_argument_and_rejection_does_not_write');
const modern={...clone(rewards),version:2,grant_inputs:clone(inputs)};
const modernCall=override=>prepare({userId:owner},plannerNk,JSON.stringify(request),modern,snapshot.equipment_inputs,snapshot.hero_inputs,undefined,undefined,override);
assert(JSON.parse(modernCall(undefined).response).success);
const reordered=clone(inputs);reordered.items.reverse();assert(JSON.parse(modernCall(reordered).response).success);
const conflict=clone(inputs);conflict.items[0].max_stack=4;assert.throws(()=>modernCall(conflict),/MATCH_GRANT_INPUT_INVALID/);
assert.deepEqual(rows,before);
checks.push('reward_v2_automatically_scopes_actual_planner_and_rejects_different_override_independently_of_array_order');
const files=['nakama/data/modules/progression_rpc.ts','nakama/data/modules/inventory_rpc.ts','nakama/data/modules/build/progression_rpc.js','nakama/data/modules/build/inventory_rpc.js','tests/test_logging_campaign_grant_inputs.cjs','tests/fixtures/c277_campaign_snapshot.cjs'];
const report={status:'PASS',scope:'private grant scope and actual prepared settlement; no coherent snapshot/native/public routing integration',checks,
 source_sha256:Object.fromEntries(files.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex')]))};
fs.writeFileSync(path.join(root,'docs/reports/C277_GRANT_INPUT_TESTS.json'),JSON.stringify(report,null,2)+'\n');
console.log('PASS C277 grant inputs: '+checks.length+' groups');

