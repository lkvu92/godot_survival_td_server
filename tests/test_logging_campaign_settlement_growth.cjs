const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),context=vm.createContext({}),modules=['resource_rpc','progression_rpc','config_rpc','spirit_root_rpc','combat_power','enemy_catalog_rpc','sweep_rpc'];
for(const name of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),context);
const get=name=>vm.runInContext(name,context),clone=value=>JSON.parse(JSON.stringify(value)),checks=[];
const f=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);f.base.profile.value.level=1;
const snapshot=f.run(),hero=snapshot.hero_inputs,owner=f.base.profile.userId;
const actualCultivation=Object.fromEntries(['cultivationEnsureProfile','cultivationEnsurePreview','progressionReconcileLevelUnlocks'].map(name=>[name,get(name)]));
for(const name of ['cultivationEnsureProfile','cultivationEnsurePreview','progressionReconcileLevelUnlocks'])context[name]=()=>{};
const actualCompleteStage=get('progressionCompleteStage');
context.progressionCompleteStage=(_nk,p,stage,level)=>{p.completed_stage_levels=[{stage_id:stage,level_id:level}];};
const actualStaminaMax=context.staminaMax,actualStaminaClamp=context.staminaClamp;
context.staminaMax=()=>100;context.staminaClamp=(_nk,amount)=>amount;
context.serverGrantInventoryItem=(_nk,items,item_id,quantity)=>{items.push({item_id,quantity});return true;};
context.eventRecord=()=>assert.fail('no progress during preparation');context.writePlayerLeaderboardRecords=()=>assert.fail('no leaderboard during preparation');
context.getRemoteConfigValue=()=>assert.fail('No current reward/stamina release expected in isolated growth test');
vm.runInContext('Math.random=()=>0.5',context);
let rows;
function reset(){rows=[clone(f.base.profile),clone(f.base.heroes),clone(f.base.inventory),{collection:'player_stage_runs',key:'active',userId:owner,version:'r-v1',value:{
 run_id:snapshot.run_id,stage_id:'stage_fixture',difficulty_id:'normal',status:'active',started_at_ms:Date.now()-10000,expires_at_ms:Date.now()+60000,
 min_win_duration_ms:3000,talisman:get('economyCampaignTalismanProjection')(snapshot.equipment_inputs)}}];
 Object.assign(rows[0].value,{progression_version:2,exp:0,stamina:20,resources:{gold:100},completed_stage_levels:[]});rows[1].value.heroes[0].exp=0;
}
const nk={__readPersistentLeveling:()=>assert.fail('Do not reuse current scope leveling cache'),
 storageRead:requests=>requests.flatMap(r=>rows.filter(o=>o.collection===r.collection&&o.key===r.key).map(clone)),
 storageWrite:()=>assert.fail('No write during preparation'),sqlExec:()=>assert.fail('No SQL mutation'),
 sqlQuery:(sql,params)=>{if(sql==='SELECT fixture')return [{marker:params[0]}];assert.fail('Unexpected current config/catalog query: '+sql);}};
const request={run_id:snapshot.run_id,stage_id:'stage_fixture',difficulty_id:'normal',hero_id:'hero_fixture',won:true,base_exp:2,killed_enemies:0,objective_hp_ratio:1};
const prepare=get('prepareStageSettlement'),call=(h=hero,req=request)=>prepare({userId:owner},nk,JSON.stringify(req),snapshot.reward_rules,snapshot.equipment_inputs,h);
reset();let before=clone(rows),plan=call(),result=JSON.parse(plan.response);
assert(result.success);assert.equal(result.exp_awarded,12);assert.equal(result.profile.level,2);assert.equal(result.profile.exp,2);assert.equal(result.profile.next_level_exp,20);
assert.equal(result.hero.level,2);assert.equal(result.hero.exp,2);assert.equal(result.hero.next_level_exp,20);assert.equal(result.hero.current_attribute.atk,11);
assert.deepEqual(clone(rows),before);assert.equal(plan.writes.length,4);
checks.push('actual_settlement_uses_frozen_user_and_hero_curves_caps_and_existing_stat_growth_without_current_queries');
const scope=get('economyCampaignGrowthScope')(nk,hero),saved=JSON.stringify(hero);
assert.equal(get('progressionHeroAttributes')(scope.nk,'hero_fixture',2).atk,11);
assert(Math.abs(get('progressionHeroAttributes')(scope.nk,'hero_fixture',3).atk-12.1)<1e-9);
assert.equal(JSON.stringify(hero),saved);assert.equal(scope.nk.sqlQuery('SELECT fixture',['retained'])[0].marker,'retained');
assert.throws(()=>get('progressionHeroAttributes')(scope.nk,'other',2),/MATCH_REPORT_CONFLICT/);
checks.push('repeated_growth_gets_fresh_base_definition_and_preserves_original_query_scope_with_bound_hero');
const changed=clone(hero),detached=get('economyCampaignGrowthScope')(nk,changed);
changed.definition.attributes.atk=999;changed.leveling.hero_exp_required=[999,999,0];
assert.equal(get('progressionHeroAttributes')(detached.nk,'hero_fixture',2).atk,11);
assert.equal(get('progressionNextHeroExp')(detached.nk,1),10);
checks.push('scope_is_detached_from_later_source_policy_mutation');
reset();plan=call(hero,{...request,base_exp:6});result=JSON.parse(plan.response);
assert.equal(result.profile.level,3);assert.equal(result.profile.exp,6);assert.equal(result.profile.next_level_exp,0);
assert.equal(result.hero.level,3);assert.equal(result.hero.exp,0);assert.equal(result.hero.next_level_exp,0);
checks.push('frozen_terminal_caps_bank_account_exp_per_c225_and_zero_hero_exp_without_reading_new_caps');
for(const change of [x=>x[0].value.level=4,x=>x[0].value.exp=-1,x=>x[0].value.exp=1.5,x=>delete x[0].value.progression_version,
 x=>x[1].value.heroes[0].level=4,x=>x[1].value.heroes[0].exp=Infinity,x=>x[1].value.heroes.push(clone(x[1].value.heroes[0]))]){
 reset();change(rows);assert.throws(()=>call(),/MATCH_GROWTH_STATE_CONFLICT/);
}
reset();assert.throws(()=>call(hero,{...request,hero_id:'other'}),/MATCH_REPORT_CONFLICT/);
const invalid=clone(hero);invalid.leveling.hero_exp_required[0]=0;assert.throws(()=>call(invalid));
assert.throws(()=>prepare({userId:owner},nk,JSON.stringify(request),undefined,undefined,hero),/MATCH_SNAPSHOT_INVALID/);
checks.push('incompatible_current_levels_exp_legacy_or_duplicate_owner_and_invalid_snapshot_reject_without_commit');
const highStart=clone(hero);highStart.user_level=2;reset();assert.throws(()=>call(highStart),/MATCH_GROWTH_STATE_CONFLICT/);
checks.push('current_profile_cannot_drop_below_initial_snapshot_level');
context.staminaMax=actualStaminaMax;context.staminaClamp=actualStaminaClamp;
const policy=snapshot.settlement_inputs;
const callPolicy=(value=policy)=>prepare({userId:owner},nk,JSON.stringify(request),snapshot.reward_rules,snapshot.equipment_inputs,hero,value);
reset();rows[0].value.stamina=5;
plan=callPolicy();assert.equal(plan.writes[0].value.stamina,100);assert.equal(rows[0].value.stamina,5);
reset();rows[0].value.stamina=150;assert.equal(callPolicy().writes[0].value.stamina,150);
reset();rows[0].value.stamina=201;assert.throws(()=>callPolicy(),/MATCH_STAMINA_STATE_CONFLICT/);
checks.push('actual_level_refill_uses_snapshot_limits_without_release_reads_preserves_storage_and_rejects_overflow');
reset();const boosted=clone(policy);boosted.boosts={exp:{multiplier:1.5,expires_at_ms:Date.now()+60000},gold:{multiplier:2,expires_at_ms:Date.now()+60000}};
rows[0].value.gameplay_boosts=clone(boosted.boosts);
result=JSON.parse(callPolicy(boosted).response);assert.equal(result.exp_awarded,18);assert.equal(result.resources.gold,300);
reset();const expired=clone(boosted);expired.boosts.exp.expires_at_ms=0;expired.boosts.gold.expires_at_ms=0;
rows[0].value.gameplay_boosts=clone(expired.boosts);
result=JSON.parse(callPolicy(expired).response);assert.equal(result.exp_awarded,12);assert.equal(result.resources.gold,200);
reset();rows[0].value.gameplay_boosts=clone(boosted.boosts);assert.throws(()=>callPolicy(),/MATCH_BOOST_STATE_CONFLICT/);
checks.push('boost_snapshot_keeps_fractional_multipliers_expires_at_settlement_and_rejects_in_run_state_change');
for(const mutate of [x=>x.stamina.stamina_storage_max=1,x=>x.boosts.exp={multiplier:6,expires_at_ms:1},x=>x.boosts.gold={multiplier:2,expires_at_ms:-1}]){
 const invalid=clone(policy);mutate(invalid);assert.throws(()=>get('economyCampaignReadSettlementInputs')(invalid));
}
checks.push('bounded_settlement_policy_rejects_invalid_limits_multiplier_and_expiry');
// Restore real cultivation and law reconciliation; only roadmap/item grants remain isolated.
for(const [name,fn] of Object.entries(actualCultivation))context[name]=fn;
const originalQuery=nk.sqlQuery;
nk.sqlQuery=(sql,params)=>sql==='SELECT id FROM game_arcs WHERE level_min <= $1 ORDER BY sort_order'?[]:originalQuery(sql,params);
const lawFixture=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);lawFixture.base.profile.value.level=1;
lawFixture.state.source.loadout[0].catalog.law_config[0].unlock_level=2;
const lawSnapshot=lawFixture.run();
function cultivationReset(){reset();Object.assign(rows[0].value,{talent_tier:'ha_pham',talent_score:25,main_element:'water',
 affinity_flags:[],comprehension_points:0,unlocked_laws:[],breakthrough:clone(get('cultivationDefaultBreakthrough')())});}
const callLaw=(ls=lawSnapshot,req=request)=>prepare({userId:owner},nk,JSON.stringify(req),ls.reward_rules,ls.equipment_inputs,ls.hero_inputs,ls.settlement_inputs,ls.law_inputs);
cultivationReset();before=clone(rows);plan=callLaw();result=JSON.parse(plan.response);
assert(result.success);assert.equal(result.profile.than_luan.level,1);assert.equal(result.profile.than_luan.revision,1);
assert.equal(plan.writes[0].value.breakthrough.attempts_left,3);assert.deepEqual(clone(rows),before);
assert.equal(plan.writes[0].value.talent_score,25);
checks.push('actual_cultivation_and_level_law_reconciliation_use_frozen_unlock_without_live_law_tables_or_talent_reroll');
for(const change of [x=>delete x[0].value.talent_score,x=>x[0].value.talent_tier='unknown',x=>x[0].value.element_affinities.water=-1,
 x=>x[0].value.breakthrough.in_tribulation=true,x=>x[0].value.breakthrough.attempts_left=4,x=>x[0].value.breakthrough.count_rolled='true',
 x=>x[0].value.than_luan={level:2,revision:0}]){
 cultivationReset();change(rows);assert.throws(()=>callLaw(),/MATCH_CULTIVATION_STATE_CONFLICT/);
}
cultivationReset();const mixed=clone(lawSnapshot);mixed.law_inputs.profile_version='other';assert.throws(()=>callLaw(mixed),/MATCH_SNAPSHOT_INVALID/);
const priorLaw=clone(lawSnapshot);priorLaw.law_inputs.state={level:1,revision:2};
assert.throws(()=>callLaw(priorLaw),/MATCH_CULTIVATION_STATE_CONFLICT/);
checks.push('unreconciled_talent_active_tribulation_and_law_state_regression_or_mixed_source_reject_before_mutation');
const milestoneFixture=require('./fixtures/c277_campaign_snapshot.cjs').fixture(context);milestoneFixture.base.profile.value.level=8;
const leveling=milestoneFixture.state.source.loadout[0].catalog.config[0].value.persistent_leveling;
leveling.max_user_level=20;leveling.max_hero_level=20;leveling.user_exp_required=Array(19).fill(10).concat([0]);leveling.hero_exp_required=Array(19).fill(10).concat([0]);
milestoneFixture.state.source.loadout[0].catalog.law_config[0].unlock_level=9;
const milestoneSnapshot=milestoneFixture.run();
cultivationReset();rows[0].value.level=8;rows[0].value.breakthrough.history=[{waves:2}];
const actualRoll=get('cultivationRollWaves');let rolls=0;context.cultivationRollWaves=(...args)=>{rolls++;return actualRoll(...args);};
plan=callLaw(milestoneSnapshot,{...request,base_exp:6});result=JSON.parse(plan.response);
assert.equal(result.profile.level,9);assert.equal(result.profile.exp,10);
assert.equal(plan.writes[0].value.breakthrough.milestone_level,9);assert.equal(plan.writes[0].value.breakthrough.count_rolled,true);
assert.equal(plan.writes[0].value.breakthrough.tribulation_count,2);assert.equal(rolls,1);
assert.equal(result.profile.than_luan.level,1);assert.equal(result.profile.than_luan.revision,1);
assert.equal(rows[0].value.breakthrough.count_rolled,false);
checks.push('actual_milestone_stops_exp_rolls_preview_once_and_initializes_law_from_same_frozen_threshold');
context.progressionCompleteStage=actualCompleteStage;nk.sqlQuery=originalQuery;
cultivationReset();before=clone(rows);plan=callLaw();result=JSON.parse(plan.response);
assert(result.success);assert.equal(result.profile.than_luan.level,1);
assert(plan.writes[0].value.completed_stage_levels.some(row=>row.stage_id==='stage_fixture'&&row.level_id==='normal'));
assert(plan.writes[0].value.unlocked_arcs.includes('arc_fixture'));
assert(plan.writes[0].value.unlocked_stages.some(row=>row.stage_id==='stage_fixture'));
assert.deepEqual(clone(rows),before);
checks.push('actual_settlement_executes_cultivation_level_unlock_and_stage_completion_without_live_roadmap_queries_or_roadmap_mocks');
const report={status:'PASS',scope:'actual settlement growth, boost, stamina and cultivation/law binding; roadmap completion/item grants isolated, earlier cases isolate cultivation; no public routing',checks,
 source_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'nakama/data/modules/progression_rpc.ts',
 'tests/test_logging_campaign_settlement_growth.cjs','tests/fixtures/c277_campaign_snapshot.cjs','tests/fixtures/c277_campaign_loadout.cjs','data/progression.json'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
fs.writeFileSync(path.join(root,'docs/reports/C277_SETTLEMENT_GROWTH_TESTS.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length}));
