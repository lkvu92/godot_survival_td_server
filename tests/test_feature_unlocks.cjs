const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const root=path.join(__dirname,'..'),c=vm.createContext({});
for(const name of ['server_admin','character_repository','feature_unlocks','mailbox','player_rpc','progression_rpc','resource_rpc','inventory_rpc','config_rpc'])vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',name+'.js'),'utf8'),c);
const fn=name=>vm.runInContext(name,c),copy=x=>JSON.parse(JSON.stringify(x));
const storedRepair = {collection:'player_profiles',key:'main',userId:'fixture',version:'v1',
    permissionRead:1,permissionWrite:0,value:{level:10,stamina:20}};
const repairDb = {
    storageRead: () => [storedRepair],
    sqlQuery: () => { throw Error('reached durable write path'); },
};
const repairRuntime=fn('economyStorageRuntime')(repairDb,{userId:'fixture',env:{LOG_ECONOMY_ENABLED:'true'}},'load_player_profile');
const unchangedRepair={...storedRepair,value:{stamina:20,level:10}};
for(let i=0;i<20;i++) {
    assert.equal(repairRuntime.storageWrite([unchangedRepair])[0].version,'v1');
}
for(const writes of [
    [{...unchangedRepair,value:{level:11,stamina:20}}],
    [{...unchangedRepair,version:'stale'}],
    [{...unchangedRepair,permissionWrite:1}],
    [unchangedRepair,{collection:'player_mail_deliveries',key:'fixture',userId:'fixture',version:'*',value:{}}],
]) {
    assert.throws(()=>repairRuntime.storageWrite(writes),/reached durable write path/);
}
const config=JSON.parse(fs.readFileSync(path.join(root,'data/feature_unlocks.json'),'utf8'));
const realms=JSON.parse(fs.readFileSync(path.join(root,'data/realm_milestones.json'),'utf8'));
assert.deepEqual(copy(fn('FEATURE_DEFAULTS')),config);assert.deepEqual(copy(fn('REALM_MILESTONE_DEFAULTS')),realms);
fn('featureValidateConfig')(config,realms);
const progression=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8'));
const newProfileNk={sqlQuery(sql){
    if(sql.includes('FROM game_config'))return [{value:progression}];
    if(sql.includes('remote_config_releases'))return [{config_version:1,snapshot:{system:{stamina_max:100,stamina_storage_max:200,
        stamina_purchase_amount:15,stamina_purchase_prices:[2,3],stamina_regen_interval_sec:60,stamina_regen_amount:1,stamina_ad_reward:15}}}];
    throw Error('Unexpected fresh-profile SQL: '+sql);
}};
assert.deepEqual(copy(fn('defaultPlayerProfile')(newProfileNk,'new-user').feature_unlocks),{schema_version:1,unlocked:{},completed_tours:[]},'Fresh characters retain a pending Lv1 mailbox tour rather than being baselined as legacy');
const requested={mailbox:1,checkin:2,daily_quests:3,shop:4,sweep:5,leaderboard:10,elements:15,talisman:20,trial_tower:25,laws:30};
for(const [id,level] of Object.entries(requested)){assert.equal(config.features[id].required_user_level,level);assert.equal(config.features[id].enabled,true);assert(config.features[id].tour_id);}
for(const id of ['guild_war','ancient_battlefield','multiverse']){assert.equal(config.features[id].enabled,false);assert.equal(config.features[id].required_user_level,null);}
assert.equal(config.features.sweep.tour_id,'sweep_v2');assert.equal(config.features.sweep.tour_mode,'guided');
for(const mutate of [x=>delete x.features.checkin,x=>x.features.elements.required_user_level='20',x=>x.features.guild_war.enabled=true,x=>x.features.shop.tour_id=x.features.checkin.tour_id]){
    const bad=copy(config);mutate(bad);assert.throws(()=>fn('featureValidateConfig')(bad,realms));
}
let configMissing=false,serial=0,fail=false,pushes=0;
c.getRemoteConfigValue=(_nk,_module,key)=>key==='feature_unlocks'?(configMissing?null:config):key==='realm_milestones'?realms:{warning_hours:24,retention_days:7};
const store=new Map(),key=r=>r.userId+'/'+r.collection+'/'+r.key;
const catalogItems=require('../data/items.json');
const base={sqlQuery(sql,args){
 if(sql.includes('SELECT id FROM game_items WHERE id=$1'))return catalogItems.filter(item=>item.id===args[0]).map(({id})=>({id}));
 if(sql.includes('sha256'))return [{hash:crypto.createHash('sha256').update(args[0]).digest('hex')}];throw Error(sql);},
    storageRead(refs){return refs.map(r=>store.get(key(r))).filter(Boolean).map(copy);},
    storageWrite(writes){const unique=new Set();for(const w of writes){assert(!unique.has(key(w)),'No duplicate keys in a transaction');unique.add(key(w));const old=store.get(key(w));if(w.version==='*'?old:!old||w.version!==old.version)throw Error('CAS conflict');}if(fail){fail=false;throw Error('injected precommit');}return writes.map(w=>{const row={...copy(w),version:'v'+(++serial)};store.set(key(w),row);return copy(row);});},
    notificationSend(){pushes++;throw Error('socket unavailable');}};
const userId='user',scope={accountId:userId,serverId:'s001',generation:1};
c.characterStorageKey=(s,k)=>s.serverId+':g'+s.generation+':'+k;
const scoped=fn('characterRuntime')(base,scope),runtime=fn('featureRuntime')(scoped,userId);
const read=()=>runtime.storageRead([{collection:'player_profiles',key:'main',userId}])[0];
const write=(value,version)=>runtime.storageWrite([{collection:'player_profiles',key:'main',userId,value,version,permissionRead:1,permissionWrite:0}]);
write({level:1,breakthrough:{history:[]}},'*');
assert.equal(Object.keys(read().value.feature_unlocks.unlocked).length,1);
let row=read();row.value.level=2;fail=true;assert.throws(()=>write(row.value,row.version));
assert.equal(read().value.level,1);assert.equal([...store.values()].filter(r=>r.collection==='player_mail').length,1);assert.equal(pushes,1);
row=read();row.value.level=2;write(row.value,row.version);
assert.equal(Object.keys(read().value.feature_unlocks.unlocked).length,2);assert.equal(pushes,2);
assert.equal(read().value.feature_unlocks.completed_tours.length,0,'Newly earned tour stays pending');
const stale=read();row=read();row.value.level=30;row.value.breakthrough.history=[{level:10},{level:20},{level:30}];write(row.value,row.version);
assert.equal(Object.keys(read().value.feature_unlocks.unlocked).length,13,'Jump reconciles all released features only');
assert.equal(pushes,16,'Thirteen unlock mails plus three proven breakthrough mails');
assert.throws(()=>write(stale.value,stale.version));
row=read();write(row.value,row.version);assert.equal(pushes,16,'Retries never redeliver');
const definition=copy(config.features.shop);config.features.shop.required_user_level=40;
assert.equal(fn('featureAccess')(read().value,'shop',{features:config.features}).success,true,'Existing rights survive threshold increases');
config.features.shop=definition;
for(const [id,f] of Object.entries(config.features)){
    if(!f.enabled)continue;
    if(f.required_user_level>1)assert.equal(fn('featureAccess')({level:f.required_user_level-1},id,{features:config.features}).code,'FEATURE_LOCKED');
    assert.equal(fn('featureAccess')({level:f.required_user_level},id,{features:config.features}).success,true);
}
assert.equal(fn('featureAccess')({level:50},'guild_war',{features:config.features}).code,'FEATURE_UNAVAILABLE');
const handler=()=>JSON.stringify({success:true,called:true});
const guard=fn('featureGuardedRpc')('upgrade_element',handler);
const ctx={userId};
assert.equal(JSON.parse(guard(ctx,{},runtime,'{}')).called,true);
configMissing=true;assert.equal(JSON.parse(guard(ctx,{},runtime,'{}')).code,'FEATURE_CONFIG_INVALID');configMissing=false;
assert.deepEqual(copy(fn('featureForRpc')('start_stage',{level_id:'epic'})),['stage_epic']);
assert.deepEqual(copy(fn('featureForRpc')('mail_list',{})),['mailbox']);
assert.deepEqual(copy(fn('featureForRpc')('prepare_rewarded_ad',{placement_id:'daily_mission_talisman_fragment_ad'})),['daily_quests']);
assert.deepEqual(copy(fn('featureForRpc')('preview_sweep',{sweep_type:'tower'})),['sweep','trial_tower']);
assert.deepEqual(copy(fn('featureForRpc')('start_sweep',{level_id:'legend'})),['sweep','stage_legend'],'Sweeping cannot bypass a difficulty gate');
assert.deepEqual(copy(fn('featureForRpc')('prepare_trial_tower',{})),[],'An accepted run may finish preparing after rollout');
assert.deepEqual(copy(fn('featureForRpc')('finish_sweep',{})),[],'Settlements remain possible');
const complete=fn('completeFeatureTour');
assert.equal(JSON.parse(complete(ctx,{},runtime,JSON.stringify({tour_id:'elements_v1'}))).success,true);
assert.equal(JSON.parse(complete(ctx,{},runtime,JSON.stringify({tour_id:'elements_v1'}))).success,true);
assert.deepEqual(copy(read().value.feature_unlocks.completed_tours),['elements_v1']);assert.equal(pushes,16);
// Another character has its own ledger, rights and tour state.
const other=fn('featureRuntime')(fn('characterRuntime')(base,{...scope,serverId:'s002'}),userId);
other.storageWrite([{collection:'player_profiles',key:'main',userId,value:{level:2},version:'*'}]);assert.equal(pushes,18);
assert.equal(other.storageRead([{collection:'player_profiles',key:'main',userId}])[0].value.feature_unlocks.completed_tours.length,0);
// Old characters: mails backfill once, historical tours baseline, no invented realm history.
const legacyScoped=fn('characterRuntime')(base,{...scope,generation:2});
legacyScoped.storageWrite([{collection:'player_profiles',key:'main',userId,value:{level:50},version:'*'}]);
const legacy=fn('featureRuntime')(legacyScoped,userId),old=legacy.storageRead([{collection:'player_profiles',key:'main',userId}])[0];
legacy.storageWrite([{collection:'player_profiles',key:'main',userId,value:old.value,version:old.version}]);
const migrated=legacy.storageRead([{collection:'player_profiles',key:'main',userId}])[0].value.feature_unlocks;
assert.equal(migrated.completed_tours.length,13);assert.equal(pushes,31);
// Deleting a mail preserves immutable source ledger; reconcile never recreates it.
const mail=[...store.values()].find(r=>r.collection==='player_mail');store.delete(key(mail));
row=read();write(row.value,row.version);assert.equal(pushes,31);
row=read();row.value.level=50;row.value.breakthrough.history.push({level:40},{level:50});write(row.value,row.version);
assert.equal(pushes,33,'All five successful realm milestones and newly eligible Phap Tac send congratulations');
const held=copy(config.features.guild_war);
Object.assign(config.features.guild_war,{required_user_level:40,enabled:true,release_status:'released',tour_id:'guild_war_v1'});
row=read();write(row.value,row.version);
assert.equal(pushes,34,'A later release opens for already eligible characters');
assert(!read().value.feature_unlocks.completed_tours.includes('guild_war_v1'));
config.features.guild_war=held;
assert.equal(fn('featureAccess')(read().value,'guild_war',{features:config.features}).code,'FEATURE_UNAVAILABLE','Disabling a release blocks access without deleting rights');
console.log('PASS C176: config parity/validation, thresholds, jump, CAS/rollback, durable mail, proven realms, migration, guards, tour ACK and character isolation');

const beforeNewRealms=pushes;
row=read();row.value.level=70;write(row.value,row.version);
assert.equal(pushes,beforeNewRealms+1,'Level 70 unlocks Domain only, without breakthrough mail');
assert.equal([...store.values()].filter(r=>r.collection==='player_mail' && r.value.source_id==='feature_unlocked:domain').length,1);
const afterDomain=pushes;
row=read();row.value.breakthrough.history.push({level:60},{level:70});write(row.value,row.version);
assert.equal(pushes,afterDomain+2,'Two new committed realms send mail');
row=read();write(row.value,row.version);assert.equal(pushes,afterDomain+2,'New realm mails remain idempotent');
console.log('PASS C225 realm 60/70: proven history required, exactly-once mail');

// Run load_player_profile with the real feature and mailbox write wrappers.
// Isolate unrelated catalog, leaderboard and monetization work.
let serverTime=1800000000;
const loadBase=Object.create(base);
loadBase.sqlQuery=(sql,args)=>{
    if(sql.includes('FROM public.player_action_processes'))return [];
    if(sql.includes('EXTRACT(EPOCH FROM NOW())'))return [{now:serverTime,imported:sql.includes('resource_profile_scope')&&loadCtx.env.LOG_ECONOMY_ENABLED==='true'}];
    return base.sqlQuery(sql,args);
};
const loadScope=fn('characterRuntime')(loadBase,scope);
const loadRuntime=fn('featureRuntime')(loadScope,userId);
vm.runInContext(`
    canonicalHeroStates=(_nk,source)=>source.heroes.map(hero=>({
        next_level_exp:hero.next_level_exp, exp:hero.exp, level:hero.level, owned:hero.owned, hero_id:hero.hero_id,
    }));
    progressionMaxHeroLevel=()=>100;
    progressionNextHeroExp=()=>100;
    progressionReconcileArcModes=()=>false;
    cultivationEnsureProfile=()=>false;
    cultivationEnsurePreview=()=>false;
    staminaConfig=()=>({stamina_regen_interval_sec:300,stamina_regen_amount:1});
    staminaMax=()=>30;
    staminaClamp=(_nk,value)=>Number(value);
`,c);
c.sweepStaminaTime=(_profile,now)=>now;
c.monetizationMode=()=>'mock';
c.buildMonetizationResponse=()=>({vip:{}});
const seedLoadRow=(collection,key,value)=>{
    const ref={collection,key,userId};
    const prior=loadScope.storageRead([ref])[0];
    loadScope.storageWrite([{...ref,value,version:prior?.version||'*'}]);
};
const loadCtx={userId,env:{}};
const load=()=>JSON.parse(fn('loadPlayerProfile')(loadCtx,{},loadRuntime,'{}'));
seedLoadRow('player_identity','name',{display_name:'Test profile',name_changes_used:0});
seedLoadRow('player_heroes','states',{heroes:[{hero_id:'hero_1',owned:true,level:1,exp:0,next_level_exp:100}]});
seedLoadRow('player_inventory','items',{items:[]});
seedLoadRow('player_settings','prefs',{ready:true});
row=read();
write({...row.value,display_name:'Test profile',name_changes_used:0,stamina:30,last_stamina_update:1,
    unlocked_arcs:['arc_0'],unlocked_stages:[{stage_id:'stage_0_1'}],avatar_url:'hero_1'},row.version);
const storedProfile=read().value;
const stableFeatureState=storedProfile.feature_unlocks;
Object.defineProperty(storedProfile,'feature_unlocks',{get:()=>copy(stableFeatureState)});
assert.equal(fn('featureNeedsReconcile')(loadScope,userId,storedProfile),false,
    'Reconciliation compares the state shape even if Storage returns a new object wrapper per access');
const stableVersion=read().version;
const stableSerial=serial;
for(let index=0;index<5;index++){
    serverTime+=301;
    assert.equal(load().profile.stamina,30);
    assert.equal(read().version,stableVersion);
    assert.equal(serial,stableSerial,'Steady-state profile loads emit no storage writes');
}
const marker=fn('mailDeliveryRef')(userId,fn('mailId')(loadScope,'realm_breakthrough:70'));
const physicalMailKey=c.characterStorageKey(scope,marker.key);
assert(store.delete(key({...marker,key:physicalMailKey})));
assert(store.delete(key({collection:'player_mail',key:physicalMailKey,userId})));
const beforeBackfill=pushes;
load();
assert.equal(pushes,beforeBackfill+1,'Missing proven realm delivery is backfilled on load');
assert(loadScope.storageRead([marker]).length);
const afterBackfill=serial;
load();
assert.equal(serial,afterBackfill,'A committed delivery marker makes the next load read-only');

row=read();
seedLoadRow('player_profiles','main',{...row.value,stamina:27,last_stamina_update:serverTime-300,avatar_url:''});
seedLoadRow('player_settings','prefs',{});
const commits=[];
c.economyProfileCommit=(_ctx,nk,command,version,profile,_reply,extras)=>{
    commits.push(copy({command,profile,extras}));
    nk.storageWrite([{collection:'player_profiles',key:'main',userId,version,value:profile},
        ...extras.map(extra=>({collection:extra.collection,key:extra.key,userId,version:extra.expected_version,value:extra.value}))]);
};
loadRuntime.uuidv4=()=>'profile-load-test';
loadCtx.env.LOG_ECONOMY_ENABLED='true';
const repaired=load();
assert.equal(repaired.profile.stamina,28);
assert.equal(repaired.profile.avatar_url,'hero_1');
assert.equal(commits.length,1);
assert.equal(commits[0].command.source,'profile_load');
assert.equal(commits[0].extras.length,0,'Non-financial player_settings repair bypasses profile_load ledger extras');
assert.deepEqual(loadScope.storageRead([{collection:'player_settings',key:'prefs',userId}])[0].value,{
    master_volume:1,music:1,sfx:1,show_damage:true,show_enemy_hp:true,
});
assert.equal(read().value.stamina,28);
const afterRepair=serial;
load();
assert.equal(serial,afterRepair);
console.log('PASS profile load: stable full stamina, realm marker backfill, and one audited stamina/repair batch');
