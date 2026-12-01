const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),c=vm.createContext({}),modules=['resource_rpc','event_service_rpc'];
for(const n of modules)vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',n+'.js'),'utf8'),c);
const get=n=>vm.runInContext(n,c),clone=v=>JSON.parse(JSON.stringify(v)),checks=[];
const now=Date.parse('2026-11-17T12:00:00+07:00'),start=now-3600000;
c.Date=class extends Date{static now(){return now;}};
const quests=[{quest_id:'enhance',type:'talisman_enhance',target:10,filters:{talisman_ids:[1]},rewards:{normal:[{type:'resource',id:'gold',amount:1}]}},
 {quest_id:'__proto__',type:'talisman_enhance',target:3,filters:{talisman_ids:[1]},rewards:{normal:[{type:'resource',id:'gold',amount:1}]}},
 {quest_id:'level',type:'user_level_reached',target:5,rewards:{normal:[{type:'resource',id:'gold',amount:1}]}}];
const campaign=(id,extra={})=>({event_id:id,version:1,starts_at:new Date(start).toISOString(),ends_at:new Date(now+3600000).toISOString(),quests:clone(quests),...extra});
let config={events:[campaign('event_b'),campaign('event_a'),campaign('inactive',{active:false}),campaign('level_locked',{requirements:{level:99}}),
 campaign('upcoming',{starts_at:new Date(now+3600000).toISOString(),ends_at:new Date(now+7200000).toISOString()})]};
c.eventConfig=()=>clone(config);c.readVipProgress=()=>({level:0});c.monetizationMode=()=> 'develop';c.parseJsonb=v=>v;
const ctx={userId:'00000000-0000-0000-0000-000000096701',env:{LOG_ECONOMY_ENABLED:'true',LOG_EVENT_PROGRESS_ENABLED:'true'}};
const profile={resources:{gold:90},level:2,stamina:10},before=clone(profile);
const triggers=[{type:'talisman_enhance',amount:1,context:{talisman_id:1}},{type:'talisman_enhance',amount:2,context:{talisman_id:1}},
 {type:'user_level_reached',amount:3,context:{}},{type:'user_level_reached',amount:4,context:{}}];
const prepare=get('eventPrepareProgressPlans'),plans=clone(prepare(ctx,{},profile,triggers));
assert.deepEqual(plans.map(p=>p.event_id),['event_a','event_b']);assert.deepEqual(profile,before);
assert.deepEqual(plans[0].changes,[{quest_id:'__proto__',mode:'add',amount:3,cap:3},{quest_id:'enhance',mode:'add',amount:3,cap:10},{quest_id:'level',mode:'max',amount:4,cap:5}]);
assert.equal(plans[0].occurrence_id,String(start));assert.equal(plans[0].key,'event_a_v1_'+start);
assert.equal(vm.runInContext('Object.prototype.amount',c),undefined);
checks.push('trusted_trigger_merge_filters_active_eligible_campaigns_with_add_max_caps_literal_keys_and_stable_order');
assert.deepEqual(clone(prepare(ctx,{},profile,[{type:'talisman_enhance',amount:1,context:{talisman_id:2}}])),[]);
checks.push('talisman_filter_prevents_unrelated_source_progress');
const observed=clone(prepare(ctx,{},profile,[{type:'talisman_enhance',amount:0,context:{talisman_id:1}}]));
assert.equal(observed.length,2);assert(observed.every(p=>p.changes.every(q=>q.amount===0)));
checks.push('zero_outcome_keeps_matching_event_admission_without_positive_progress');
c.eventConfig=()=>assert.fail('Empty source outcome must not read catalog');c.readVipProgress=()=>assert.fail('No VIP read');
assert.deepEqual(clone(prepare(ctx,{},profile,[])),[]);
checks.push('empty_outcome_plan_has_no_catalog_vip_or_storage_dependency');
c.readVipProgress=()=>({level:0});c.eventConfig=()=>clone(config);
const original=clone(config);
for(const mutate of [x=>{x.events[0].event_id='bad/id';},x=>{x.events[0].quests[0].target=1.5;},x=>{x.events[0].quests.push(clone(x.events[0].quests[0]));}]){
 config=clone(original);mutate(config);assert.throws(()=>prepare(ctx,{},profile,triggers),/EVENT_PROGRESS_INVALID/);
}
config={};assert.throws(()=>prepare(ctx,{},profile,triggers),/EVENT_PROGRESS_INVALID/);
config=clone(original);
assert.throws(()=>prepare(ctx,{},profile,[{type:'talisman_enhance',amount:true,context:{}}]),/EVENT_PROGRESS_INVALID/);
assert.throws(()=>prepare(ctx,{},profile,[{type:'talisman_enhance',amount:Number.MAX_SAFE_INTEGER,context:{talisman_id:1}},{type:'talisman_enhance',amount:1,context:{talisman_id:1}}]),/EVENT_PROGRESS_LIMIT/);
checks.push('invalid_catalog_trigger_and_unsafe_accumulation_block_source_planning');
c.mailCombatPrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});c.featurePrepareWriteBatch=(_nk,_id,w)=>({writes:w,reports:[]});c.mailPush=()=>assert.fail('No pushes');
let sqlCalls=0;
const nk={storageRead(){assert.fail('Planner must derive progress under SQL row lock');},storageWrite(){assert.fail('No native write');},sqlQuery(sql,args){
 sqlCalls++;assert(sql.includes('commit_profile_event_operation'));assert.equal(args[2],'talisman_action');assert.equal(args[3],'source1');
 assert.equal(args[5],'p1');assert.deepEqual(JSON.parse(args[6]),profile);assert.deepEqual(JSON.parse(args[8]),[]);
 assert.deepEqual(JSON.parse(args[9]),plans);return [{result:{success:true,level:2}}];}};
const operation={scope:'legacy',requestId:'source1',source:'talisman_action',command:{action:'upgrade'},prior:null,eventProgress:triggers};
assert.deepEqual(JSON.parse(get('economyProfileCommit')(ctx,nk,operation,'p1',profile,{success:true,level:2},[])),{success:true,level:2});
assert.equal(sqlCalls,1);
checks.push('actual_profile_dispatcher_sends_source_assets_and_progress_plans_to_one_sql_call_without_reading_marker');
assert.throws(()=>get('economyProfileCommit')({...ctx,env:{LOG_ECONOMY_ENABLED:'true'}},nk,operation,'p1',profile,{success:true},[]),/EVENT_PROGRESS_INVALID/);
assert.equal(sqlCalls,1);
checks.push('progress_command_cannot_silently_fall_back_when_progress_flag_disabled');
const report={status:'PASS',scope:'actual trusted event progress planner and profile dispatcher; config/VIP/SQL are fixtures',checks,
 artifact_sha256:Object.fromEntries([...modules.map(n=>'nakama/data/modules/build/'+n+'.js'),'tests/test_logging_event_progress.cjs'].map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,n))).digest('hex')]))};
const out=process.argv.indexOf('--output');if(out>=0)fs.writeFileSync(path.resolve(process.argv[out+1]),JSON.stringify(report,null,2)+'\n');
console.log('PASS source event progress: '+checks.length+' groups');
