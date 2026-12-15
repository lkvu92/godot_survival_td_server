// Opt-in native Nakama smoke. Creates and removes only its own ephemeral Docker resources.
const fs=require('fs'),path=require('path'),assert=require('assert'),{execFileSync}=require('child_process');
const root=path.resolve(__dirname,'..'),suffix=Date.now()+'-'+process.pid;
const {migrationSql}=require('../tools/migrate_s1.cjs');
const network='c143-test-'+suffix,pg='c143-pg-'+suffix,app='c143-nakama-'+suffix;
for(const name of [network,pg,app])if(!/^c143-[a-z0-9-]+$/.test(name))throw Error('Invalid test resource name');
const created={network:false,pg:false,app:false};
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options}).trim();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sql=text=>docker(['exec','-i',pg,'psql','-X','-q','-A','-t','-U','postgres','-d','nakama','-v','ON_ERROR_STOP=1','-f','-'],{input:text});
let base='';
async function http(route,body,authorization){
  const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const text=await response.text();if(!response.ok)throw Error('HTTP '+response.status+': '+text);return text?JSON.parse(text):{};
}
const keepAlive=setInterval(()=>{},1000);
(async()=>{try{
  console.log('Native smoke: provisioning isolated PostgreSQL and Nakama 3.24.2');
  docker(['network','create',network]);created.network=true;
  docker(['run','-d','--name',pg,'--network',network,'--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=nakama','postgres:16-alpine']);created.pg=true;
  let ready=false;
  for(let i=0;i<30;i++){try{docker(['exec',pg,'pg_isready','-U','postgres','-d','nakama']);ready=true;break;}catch(_e){await sleep(500);}}
  assert(ready,'test PostgreSQL readiness');
  docker(['run','--rm','--network',network,'--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','migrate','up','--database.address','postgres@'+pg+':5432/nakama']);
  const startNakama=(environmentArgs=[])=>docker(['run','-d','--name',app,'--network',network,'-p','127.0.0.1::7350','--mount','type=bind,src='+path.join(root,'nakama/data')+',dst=/nakama/data,readonly',
    '--entrypoint','/nakama/nakama','heroiclabs/nakama:3.24.2','--name','c143test','--database.address','postgres@'+pg+':5432/nakama',
    '--socket.max_request_size_bytes','8388608','--runtime.path','/nakama/data','--runtime.js_entrypoint','build/index.js','--runtime.env','MULTI_SERVER_ENABLED=true',
    '--runtime.env','CONFIG_ADMIN_USER_ID=00000000-0000-0000-0000-000000000143','--runtime.env','MONETIZATION_MODE=mock',
    ...environmentArgs,
    '--runtime.http_key','c143-test-key','--runtime.env','MONETIZATION_VERIFIER_SECRET=c143-test-secret',
    '--runtime.env','ADMOB_REWARDED_UNIT_ID_DEVELOP=c143-test-unit','--logger.level','WARN']);
  startNakama();created.app=true;
  const port=docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  assert(/^\d+$/.test(port));base='http://127.0.0.1:'+port;
  ready=false;for(let i=0;i<40;i++){try{await http('/healthcheck');ready=true;break;}catch(_e){if(i>2&&docker(['inspect','-f','{{.State.Running}}',app])!=='true')break;await sleep(500);}}
  if(!ready)throw Error('Nakama did not initialize: '+docker(['logs',app]));
  const runSeed=()=>execFileSync('python',['-B',path.join(root,'nakama/seed_all.py')],{encoding:'utf8',timeout:120000,
    env:{...process.env,NAKAMA_URL:base,NAKAMA_SEED_URL:'',NAKAMA_HTTP_KEY:'c143-test-key',NAKAMA_SEED_TIMEOUT:'90'}});
  assert(runSeed().includes('committed atomically'),'initialize fresh test DB before installing migration/player fixtures');
  console.log('Native smoke: runtime initialized; verifying authenticated scoped RPCs');
  sql(`INSERT INTO users(id,username,custom_id) VALUES('00000000-0000-0000-0000-000000000143','c143admin','c143-native-${suffix}')`);
  const auth=await http('/v2/account/authenticate/custom?create=true',{id:'c143-native-'+suffix},'Basic '+Buffer.from('defaultkey:').toString('base64'));
  const claims=JSON.parse(Buffer.from(auth.token.split('.')[1],'base64url').toString());
  const uid=claims.uid;assert(/^[a-f0-9-]{36}$/.test(uid));
  const call=async(id,body)=>{const response=await http('/v2/rpc/'+id,JSON.stringify({app_version:'999.0.0',config_version:1,...body}),'Bearer '+auth.token);return JSON.parse(response.payload);};
  // Rehearse the offline migration before the gameplay fixture. Never run it against a live runtime.
  sql(`INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url) VALUES(1,'{}','0.0.0','0.0.0','') ON CONFLICT DO NOTHING;
    INSERT INTO game_servers(server_id,display_name,status,config_version) VALUES('s001','Migration S1','disabled',1);
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_profiles','main','${uid}','{"display_name":"migration sentinel"}','migration-v1',0,0),
    ('player_item_requests','old_item_request','${uid}','{"fingerprint":"legacy-dedupe"}','request-v1',0,0);`);
  const preview=JSON.parse(sql(migrationSql('plan')));
  assert.equal(preview.storage_count,2);
  docker(['stop',app]);
  const migrated=sql(migrationSql('apply',preview.manifest_hash,true));assert(migrated.includes('legacy_preserved'));
  sql(migrationSql('apply',preview.manifest_hash,true));
  const verified=JSON.parse(sql(migrationSql('verify')));assert.equal(verified.missing_or_changed,0);
  assert.equal(sql("SELECT status FROM game_servers WHERE server_id='s001'"),'disabled');
  assert.equal(sql("SELECT COUNT(*) FROM storage WHERE key IN ('main','s001:g1:main')"),'2');
  assert.equal(sql("SELECT value->>'fingerprint' FROM storage WHERE key='s001:g1:old_item_request'"),'legacy-dedupe');
  docker(['start',app]);
  base='http://127.0.0.1:'+docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  for(let i=0;i<40;i++){try{await http('/healthcheck');break;}catch(_e){await sleep(250);}}
  const migratedFingerprint=()=>sql(`SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY key,user_id,collection) FROM storage x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY account_id) FROM player_characters x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY account_id) FROM player_server_preferences x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY server_id) FROM game_servers x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM server_migration_checkpoints x))::TEXT)`);
  const migratedBeforeSeed=migratedFingerprint();
  assert(runSeed().includes('0 seed rows written'));assert.equal(migratedFingerprint(),migratedBeforeSeed);
  assert(runSeed().includes('0 seed rows written'));assert.equal(migratedFingerprint(),migratedBeforeSeed);
  console.log('PASS full CLI seed twice on migrated S1: legacy/scoped Storage, character, preference, registry and migration checkpoint unchanged');
  // Remove only this test fixture before continuing; raw legacy sentinel is recreated below.
  sql(`DELETE FROM player_server_preferences WHERE account_id='${uid}';DELETE FROM player_characters WHERE account_id='${uid}';
    DELETE FROM storage WHERE user_id='${uid}';DELETE FROM server_migration_checkpoints WHERE id='legacy_to_s001_g1';DELETE FROM game_servers WHERE server_id='s001';`);
  const settings=Object.fromEntries(['feature_unlocks','realm_milestones'].map(key=>
    [key,JSON.parse(fs.readFileSync(path.join(root,'data',key+'.json'),'utf8'))]));
  const smokeSnapshot={system:{...settings,min_app_version:'0.0.0',latest_app_version:'0.0.0',
    compliance_policy:{schema_version:1,revision:1,game_id:'smoke',guardian_below_age:16,
      guardian_phone_max_accounts:3,provider:'mock',otp_ttl_seconds:300,otp_max_attempts:5,
      otp_resend_seconds:60,otp_rate_window_seconds:3600,otp_rate_account_max:5,otp_rate_phone_max:5,
      otp_rate_ip_max:30,lease_seconds:45,age_bands:[{below_age:18,per_game_seconds:3600,total_seconds:10800}]},
    mailbox:{warning_hours:24,retention_days:7},
    stamina_max:30,stamina_storage_max:200,stamina_purchase_amount:15,
    stamina_regen_interval_sec:300,stamina_regen_amount:1,stamina_purchase_prices:[30,40,50,60,70],
    payment_enabled:true,ads_enabled:true,stamina_ad_reward:5,rewarded_ads:{schema_version:2,
    placements:{stamina_dialog_ad:{type:'stamina',amount:5,daily_limit:2}}}},game_play:{}};
  sql(`INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url)
    VALUES(1,$snapshot$${JSON.stringify(smokeSnapshot)}$snapshot$,'0.0.0','0.0.0','') ON CONFLICT(config_version) DO UPDATE SET snapshot=EXCLUDED.snapshot,min_app_version=EXCLUDED.min_app_version,latest_app_version=EXCLUDED.latest_app_version;
    INSERT INTO game_servers(server_id,display_name,status,allow_new_characters,config_version) VALUES('s001','S1','open',TRUE,1),('s002','S2','open',TRUE,1),('s003','S3','open',TRUE,1);
    INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${uid}','s001',1,'ready'),('${uid}','s002',1,'ready');
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES
      ('player_profiles','main','${uid}','{"display_name":"Legacy sentinel"}','v1',0,0),
      ('player_profiles','s001:g1:main','${uid}','{"display_name":"S1 before","name_changes_used":0,"avatar_url":"hero_1","level":25}','v1',0,0),
      ('player_profiles','s002:g1:main','${uid}','{"display_name":"S2 sentinel","name_changes_used":0,"level":25}','v1',0,0),
      ('player_identity','s001:g1:name','${uid}','{"display_name":"S1 before","name_changes_used":0}','v1',0,0),
      ('player_heroes','s001:g1:states','${uid}','{"heroes":[{"hero_id":"hero_1","owned":true,"level":1}]}','v1',0,0),
      ('compliance_activation','profile','${uid}','{"birth_date":"1990-01-01","is_phone_verified":true,"verification_method":"mock"}','v1',0,0),
      ('player_inventory','s001:g1:items','${uid}','{"items":[]}','v1',0,0);`);
  const accountLinkOnly=process.argv.includes('--account-link-only');
  if(!accountLinkOnly){
  assert.equal((await call('get_config_bootstrap',{platform:'ios'})).reason,'SERVER_REQUIRED');
  assert.equal((await call('get_config_bootstrap',{platform:'ios',server_id:'s001',generation:1})).status,'ok');
  assert.equal((await call('get_trial_tower_status',{})).reason,'SERVER_REQUIRED');
  const tower=await call('get_trial_tower_status',{server_id:'s001',generation:1});
  assert.equal(tower.success,true,JSON.stringify(tower));
  assert.equal(tower.snapshot.floors.length,30);assert.equal(tower.snapshot.tickets,5);
  assert.equal(tower.snapshot.highest_cleared,0);
  const towerAgain=await call('get_trial_tower_status',{server_id:'s001',generation:1});
  assert.equal(towerAgain.snapshot.tickets,5);
  assert.equal((await call('get_trial_tower_status',{server_id:'s002',generation:1})).snapshot.tickets,5);
  assert.equal(sql(`SELECT count(*) FROM storage WHERE collection='player_trial_tower' AND user_id='${uid}' AND key IN ('s001:g1:main','s002:g1:main') AND read=0 AND write=0`),'2');
  console.log('PASS native trial tower: registered authenticated RPC, seeded 30 floors, daily tickets and S1/S2 private isolation');
  if(process.argv.includes('--trial-tower-only')) {
    const towerContext={server_id:'s001',generation:1};
    sql(`UPDATE storage SET value='{"heroes":[{"hero_id":"hero_1","owned":true,"level":10}]}',version='tower-test'
      WHERE user_id='${uid}' AND collection='player_heroes' AND key='s001:g1:states'`);
    sql(`UPDATE storage SET value=value||'{"element_affinities":{"fire":55,"water":40},"elements":{"fire":10,"water":5}}'::jsonb WHERE collection='player_profiles' AND key='s001:g1:main' AND user_id='${uid}'`);
    const gearId=sql("SELECT id FROM game_items WHERE category='talisman' ORDER BY id LIMIT 1");
    const towerGear={items:[{item_id:gearId,instance_id:'tower-gear-test',is_equipped:true,quantity:1,durability:100,level:1,current_stats:{atk:500,def:50,hp:2000}}]};
    sql(`UPDATE storage SET value='${JSON.stringify(towerGear)}'::jsonb WHERE collection='player_inventory' AND key='s001:g1:items' AND user_id='${uid}'`);
    assert.equal((await call('start_trial_tower',{...towerContext,floor:2,hero_id:'hero_1',request_id:'tower-locked'})).code,'FLOOR_LOCKED');
    assert.equal((await call('start_trial_tower',{...towerContext,floor:1,hero_id:'hero_5',request_id:'tower-unowned'})).code,'HERO_NOT_OWNED');
    const started=await call('start_trial_tower',{...towerContext,floor:1,hero_id:'hero_1',request_id:'tower-start-1'});
    assert.equal(started.success,true,JSON.stringify(started));
    assert.equal(started.run.skill_unlock_version,5);
    assert(started.run.demon_attributes.atk>0);
    assert.deepEqual(started.run.demon_element_profile.affinities,started.run.hero_element_profile.affinities);
    assert(Object.values(started.run.demon_element_profile.levels).every(level=>level===0));
    assert.equal(started.run.hero_element_profile.levels.fire,10);
    assert.equal(started.run.demon_element_profile.affinities.fire,55);
    assert(Math.abs(started.run.attributes.atk-started.run.demon_attributes.atk-500)<0.000001);
    assert(Math.abs(started.run.attributes.def-started.run.demon_attributes.def-50)<0.000001);
    assert(Math.abs(started.run.attributes.hp-started.run.demon_attributes.hp-2000)<0.000001);
    assert.deepEqual(started.run.draft_catalog.filter(c=>c.skill_id).map(c=>c.skill_id),['hero_1_skill_1','hero_1_skill_2']);
    assert.equal(started.run.stat_multiplier,0.7);assert(started.run.attributes.hp>0);
    assert.equal(started.run.speed_multiplier,0.7);
      assert.deepEqual(started.run.arena,{world_size:[1800,3200],edge_margin:96,spawn_gap:720});
    const replay=await call('start_trial_tower',{...towerContext,floor:1,hero_id:'hero_1',request_id:'tower-start-1'});
    assert.equal(replay.run.run_id,started.run.run_id);
    assert.equal((await call('start_trial_tower',{...towerContext,floor:1,hero_id:'hero_1',request_id:'tower-start-2'})).code,'TOWER_RUN_ACTIVE');
    const end={...towerContext,run_id:started.run.run_id,result:'win',player_hp:1,demon_hp:0};
      assert.equal(started.run.phase,'preparing');assert.equal(started.run.combat_level,20);
      assert.equal((await call('finish_trial_tower',end)).code,'NOT_STARTED');
      assert.equal((await call('prepare_trial_tower',{...towerContext,run_id:end.run_id,picks:[]})).code,'INVALID_BUILD');
      assert.equal((await call('prepare_trial_tower',{...towerContext,run_id:end.run_id,picks:Array(19).fill('unknown')})).code,'INVALID_BUILD');
      assert.equal((await call('prepare_trial_tower',{...towerContext,run_id:end.run_id,picks:['hero_1_skill_4',...Array(18).fill('tower_atk')]})).code,'INVALID_BUILD');
      assert.equal((await call('prepare_trial_tower',{...towerContext,run_id:end.run_id,picks:Array(19).fill('hero_1_skill_1')})).code,'INVALID_BUILD');
      const draft={...towerContext,run_id:end.run_id,picks:Array(19).fill('tower_atk')};
      const prepared=await call('prepare_trial_tower',draft);
      assert.equal(prepared.success,true,JSON.stringify(prepared));
      assert.equal(prepared.run.demon_picks.length,19);assert.equal(prepared.run.phase,'countdown');
      assert(prepared.run.demon_picks.some(id=>id.startsWith('hero_1_skill_')));
      assert(prepared.run.demon_picks.every(id=>!id.startsWith('hero_1_skill_')||['hero_1_skill_1','hero_1_skill_2'].includes(id)));
      assert.equal((await call('prepare_trial_tower',draft)).run.combat_started_at_ms,prepared.run.combat_started_at_ms);
      assert.equal((await call('prepare_trial_tower',{...draft,picks:Array(19).fill('tower_hp')})).code,'BUILD_LOCKED');
      assert.equal((await call('finish_trial_tower',end)).code,'NOT_STARTED');
      await sleep(5100);
    assert.equal((await call('finish_trial_tower',{...end,player_hp:0})).code,'INVALID_RESULT');
    assert.equal((await call('finish_trial_tower',end)).code,'TOO_EARLY');
    await sleep(3100);
    const won=await call('finish_trial_tower',end);assert.equal(won.success,true,JSON.stringify(won));assert.equal(won.highest_cleared,1);
    assert.equal((await call('finish_trial_tower',end)).duplicate,true);
    assert.equal((await call('finish_trial_tower',{...end,result:'loss',player_hp:0})).code,'RESULT_CONFLICT');
    const second=await call('start_trial_tower',{...towerContext,floor:2,hero_id:'hero_1',request_id:'tower-start-3'});
    assert.equal(second.success,true,JSON.stringify(second));
    assert.equal(second.run.speed_multiplier,0.75);
    sql(`UPDATE storage SET value=value-'skill_unlock_version' WHERE collection='player_stage_runs' AND key='s001:g1:active' AND user_id='${uid}'`);
    assert.equal((await call('prepare_trial_tower',{...towerContext,run_id:second.run.run_id,picks:Array(19).fill('tower_atk')})).code,'RUN_RULES_CHANGED');
    assert.equal((await call('finish_trial_tower',{...towerContext,run_id:second.run.run_id,result:'abandon'})).success,true);
    for(const level of [1,9,10,19,20,29,30]) {
      sql(`UPDATE storage SET value='{"heroes":[{"hero_id":"hero_1","owned":true,"level":${level}}]}'::jsonb WHERE collection='player_heroes' AND key='s001:g1:states' AND user_id='${uid}'`);
      const attempt=await call('start_trial_tower',{...towerContext,floor:2,hero_id:'hero_1',request_id:'tower-unlocks-'+level});
      assert.equal(attempt.success,true,JSON.stringify(attempt));
      const allowed=['hero_1_skill_1',...(level>=10?['hero_1_skill_2']:[]),...(level>=20?['hero_1_skill_3']:[]),...(level>=30?['hero_1_skill_4']:[])];
      assert.deepEqual(attempt.run.draft_catalog.filter(c=>c.skill_id).map(c=>c.skill_id),allowed);
      const built=await call('prepare_trial_tower',{...towerContext,run_id:attempt.run.run_id,picks:Array(19).fill('tower_atk')});
      assert.equal(built.success,true,JSON.stringify(built));
      assert(built.run.demon_picks.every(id=>!id.startsWith('hero_1_skill_')||allowed.includes(id)));
      assert.equal((await call('finish_trial_tower',{...towerContext,run_id:attempt.run.run_id,result:'abandon'})).success,true);
    }
    const final=await call('get_trial_tower_status',towerContext);assert.equal(final.snapshot.highest_cleared,1);assert.equal(final.snapshot.tickets,5);
    console.log('PASS native tower challenge: owned heroes, ordered floors, snapshots, start idempotency, active run exclusion, guarded settlement, replay and abandon');
    return;
  }
  const renamed=await call('rename_player',{server_id:'s001',generation:1,display_name:'Native Player'});
  assert.equal(renamed.success,true,JSON.stringify(renamed));
  assert.equal(sql("SELECT value->>'display_name' FROM storage WHERE collection='player_profiles' AND key='s001:g1:main'"),'Native Player');
  }
  const loser='00000000-0000-0000-0000-000000000144',ticket='00000000-0000-0000-0000-000000000145';
  sql(`INSERT INTO users(id,username,google_id) VALUES('${loser}','google_fixture','verified_google_fixture');
    INSERT INTO game_servers(server_id,display_name,status,config_version) VALUES('s004','S4','open',1);
    INSERT INTO player_characters(account_id,server_id,generation,status) VALUES('${loser}','s004',1,'ready');
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_profiles','s004:g1:main','${loser}','{"display_name":"Google S4","level":4,"resources":{"gold":500}}','google-v1',0,0);
    INSERT INTO storage(collection,key,user_id,value,version,read,write) VALUES('player_inventory','s004:g1:items','${loser}','{"items":[]}','google-inv-v1',0,0);
    INSERT INTO account_link_intents(id,initiator,other_id,google_id,identity_snapshot,versions,finance_snapshot,multi_snapshot)
    SELECT '${ticket}','${uid}','${loser}','verified_google_fixture',
      (SELECT jsonb_object_agg(id::TEXT,jsonb_build_object('email',email,'google',google_id,'password',password,'custom',custom_id,'disabled',disable_time)) FROM users WHERE id IN('${uid}','${loser}')),
      (SELECT jsonb_object_agg(user_id::TEXT||'/'||collection||'/'||key,version) FROM storage WHERE user_id IN('${uid}','${loser}')),
      account_link_finance_snapshot('${uid}','${loser}'),multi_account_link_snapshot('${uid}','${loser}');`);
  for(const file of ['277_economy','277_match_sessions','277_roadmap_catalog','277_roadmap_sessions',
    '277_snapshot_pack_catalog','277_snapshot_pack_sessions','277_storage_bridge','277_profile_commands',
    '277_resource_export','277_archive_query','277_admin_profile_audit','277_admin_audit_atomic',
    '277_account_link_transfer','341_profile_receipt_compression','344_retired_operation_key'])
    sql(fs.readFileSync(path.join(root,'migrations',file+'.sql'),'utf8'));
  sql(`SELECT log_economy.ensure_week(current_date);
    SELECT log_economy.import_profile_resources('${loser}','s004:g1','s004:g1:main','google-v1');
    SELECT log_economy.enable_projection_guard('${loser}','s004:g1');`);
  sql(`BEGIN;
    INSERT INTO log_economy.resource_operation(operation_id,user_id,scope,source,ref_id,request_hash,op_date,result)
    VALUES('link-guard-fixture','${loser}','s004:g1','test','fixture','fixture',current_date,'{}');
    DO $test$
    BEGIN
      BEGIN
        PERFORM commit_google_account_link('${ticket}','${uid}','${uid}');
        RAISE EXCEPTION 'Legacy link accepted a C277 account';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'ACCOUNT_LINK_ECONOMY_TRANSFER_REQUIRED' THEN RAISE; END IF;
      END;
      INSERT INTO log_economy.resource_profile_scope(user_id,scope,storage_key,imported_version)
        VALUES('${uid}','s004:g1','s004:g1:main','conflicting');
      BEGIN
        PERFORM commit_multi_google_account_link('${ticket}','${uid}','${uid}');
        RAISE EXCEPTION 'Multi-server link accepted overlapping scopes';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'CHARACTER_SERVER_CONFLICT_REJECTED' THEN RAISE; END IF;
      END;
      IF EXISTS(SELECT 1 FROM storage WHERE user_id='${uid}' AND key='s004:g1:main')
        OR NOT EXISTS(SELECT 1 FROM log_economy.resource_operation WHERE operation_id='link-guard-fixture' AND user_id='${loser}')
        OR EXISTS(SELECT 1 FROM account_link_intents WHERE id='${ticket}' AND status='completed')
      THEN RAISE EXCEPTION 'Blocked link changed account ownership'; END IF;
    END $test$;
    ROLLBACK;`);
  const merge=JSON.parse(sql(`SELECT commit_multi_google_account_link('${ticket}','${uid}','${uid}')`));
  assert.equal(merge.winner_id,uid);
  assert.equal(JSON.parse(sql(`SELECT commit_multi_google_account_link('${ticket}','${uid}','${uid}')`)).replayed,true);
  assert.equal(sql(`SELECT value->>'display_name' FROM storage WHERE user_id='${uid}' AND key='s004:g1:main'`),'Google S4');
  assert.equal(sql(`SELECT status FROM player_characters WHERE account_id='${uid}' AND server_id='s004'`),'ready');
  assert.equal(sql(`SELECT google_id FROM users WHERE id='${uid}'`),'verified_google_fixture');
  assert.equal(sql(`SELECT status FROM account_link_state WHERE user_id='${loser}'`),'archived');
  assert.equal(sql(`SELECT balance FROM log_economy.resource_balance WHERE user_id='${uid}' AND scope='s004:g1' AND asset_id='gold'`),'500');
  assert.equal(sql(`SELECT projection_guard_enabled FROM log_economy.resource_profile_scope WHERE user_id='${uid}' AND scope='s004:g1'`),'t');
  assert.equal(sql(`SELECT sum(delta) FROM log_economy.resource_ledger WHERE user_id='${loser}' AND scope='s004:g1' AND asset_id='gold'`),'500');
  assert.equal(sql(`SELECT log_economy.resolve_canonical_owner('${loser}')`),uid);
  sql(`DO $guard$
    BEGIN
      BEGIN
        UPDATE storage SET value=jsonb_set(value,'{resources,gold}','501')
          WHERE collection='player_profiles' AND user_id='${uid}' AND key='s004:g1:main';
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE EXCEPTION 'Legacy writer changed a transferred balance';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'ECONOMY_PROJECTION_GUARD_DRIFT' THEN RAISE; END IF;
      END;
    END $guard$;`);
  assert.equal(sql(`SELECT value#>>'{resources,gold}' FROM storage WHERE collection='player_profiles' AND user_id='${uid}' AND key='s004:g1:main'`),'500');
  console.log('PASS post-link legacy writer blocked at deferred guard; opening balance retained');
  console.log('PASS legacy guard, conflicting scope rollback, multi-server atomic transfer, historical ledger and ticket replay');
  if(accountLinkOnly)return;
  assert.equal(sql("SELECT value->>'display_name' FROM storage WHERE collection='player_profiles' AND key='s002:g1:main'"),'S2 sentinel');
  assert.equal(sql("SELECT value->>'display_name' FROM storage WHERE collection='player_profiles' AND key='main'"),'Legacy sentinel');
  assert.equal(sql("SELECT active_requests FROM game_servers WHERE server_id='s001'"),'0');
  const serverCards=await call('list_servers',{});
  const s1Card=serverCards.servers.find(s=>s.server_id==='s001');
  assert.strictEqual(serverCards.servers.find(s=>s.server_id==='s003').has_character,false,'missing character returns false, never SQL null');
  assert.equal(s1Card.character_name,'Native Player');assert.equal(s1Card.character_level,25);
  assert(serverCards.servers.every((s,i,list)=>i===0||Number(list[i-1].created_at_ms)>=Number(s.created_at_ms)),'newest-first API order');
  const vipConfig=JSON.parse(fs.readFileSync(path.join(root,'data','vip_config.json'),'utf8'));
  vipConfig.product_exp={...vipConfig.product_exp,c143pack:500};
  sql(`INSERT INTO game_store_products(product_id,pack_id,display_name,active) VALUES('c143pack','c143pack','Test pack',TRUE);
    INSERT INTO game_store_product_rewards(product_id,line_no,reward_type,reward_id,quantity) VALUES('c143pack',1,'currency','gems',10);
    INSERT INTO game_content_configs(id,payload) VALUES('vip',$vip$${JSON.stringify(vipConfig)}$vip$)
      ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload;`);
  const buy=async sid=>call('create_purchase_order',{server_id:sid,generation:1,platform:'android',product_id:'c143pack'});
  const order1=await buy('s001'),order2=await buy('s002');assert.equal(order1.status,'success',JSON.stringify(order1));assert.equal(order2.status,'success',JSON.stringify(order2));
  assert.notEqual(order1.data.purchase_order_id,order2.data.purchase_order_id,'pending orders scoped by character');
  assert.equal((await buy('s001')).data.purchase_order_id,order1.data.purchase_order_id,'pending order replay');
  const claim=async(sid,id)=>call('iap_claim',{server_id:sid,generation:1,platform:'android',purchase_order_id:id});
  assert.equal((await claim('s002',order1.data.purchase_order_id)).reason,'ORDER_TARGET_MISMATCH');
  const paid=await claim('s001',order1.data.purchase_order_id);
  assert.equal(paid.status,'success',paid.status==='success' ? undefined :
    JSON.stringify(paid)+'\n'+docker(['logs','--tail','12',app]));
  assert.equal(paid.data.vip.exp,500,'VIP credited in original character');
  assert.equal((await claim('s001',order1.data.purchase_order_id)).status,'success');
  const mailbox=async(name,body={})=>call('mail_'+name,{server_id:'s001',generation:1,...body});
  let inbox=await mailbox('list');assert.equal(inbox.success,true,JSON.stringify(inbox));
  const purchaseMails=inbox.mails.filter(mail=>mail.source_type==='purchase');
  assert.equal(purchaseMails.length,1,'purchase delivered through inbox exactly once');
  const purchaseMail=purchaseMails[0].id;
  assert.equal(purchaseMails[0].expires_at_ms,null,'paid rewards do not expire');
  assert(inbox.summary.unread_count>=1);
  assert.equal((await mailbox('delete',{id:purchaseMail})).code,'UNCLAIMED_REWARD');
  assert.equal((await mailbox('open',{id:purchaseMail})).summary.unread_count,inbox.summary.unread_count-1);
  assert.equal((await call('mail_claim',{server_id:'s002',generation:1,id:purchaseMail})).code,'MAIL_NOT_FOUND');
  const parallel=await Promise.all([mailbox('claim',{id:purchaseMail}),mailbox('claim',{id:purchaseMail})]);
  assert(parallel.some(r=>r.success===true),JSON.stringify(parallel));
  assert.equal((await mailbox('claim',{id:purchaseMail})).already_claimed,true);
  assert.equal(sql("SELECT value->'resources'->>'gems' FROM storage WHERE key='s001:g1:main'"),'10','claim replay cannot grant twice');
  const send=body=>call('mail_admin_send',{target_user_id:uid,server_id:'s001',generation:1,...body});
  const gift={source_id:'native:gift',title:'Native gift',body:'Atomic gold and EXP',attachments:[{type:'resource',id:'gold',amount:17},{type:'exp',id:'user',amount:50}]};
  const socket=new WebSocket(base.replace('http:','ws:')+'/ws?status=true&token='+encodeURIComponent(auth.token));
  await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('socket connect timeout')),5000);socket.addEventListener('open',()=>{clearTimeout(timeout);resolve();},{once:true});socket.addEventListener('error',()=>{clearTimeout(timeout);reject(Error('socket unavailable'));},{once:true});});
  const pushed=new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('mail push timeout')),5000);socket.addEventListener('message',event=>{const packet=JSON.parse(event.data);if(packet.notifications?.notifications?.some(n=>n.code===147)){clearTimeout(timeout);resolve(packet);}});});
  const delivered=await send(gift);assert.equal(delivered.success,true,JSON.stringify(delivered));
  await pushed;socket.close();
  assert.equal((await send(gift)).delivery.id,delivered.delivery.id);
  assert.equal((await mailbox('claim',{id:delivered.delivery.id})).success,true);
  assert.equal((await mailbox('open',{id:delivered.delivery.id})).success,true);
  assert.equal((await mailbox('delete',{id:delivered.delivery.id})).success,true);
  assert.equal((await send(gift)).delivery.idempotent,true,'deleted mail cannot re-deliver');
  const expired=await send({...gift,source_id:'native:expired',expires_at_ms:Date.now()-1000});
  assert.equal((await mailbox('claim',{id:expired.delivery.id})).code,'MAIL_EXPIRED');
  assert.equal((await mailbox('delete',{id:expired.delivery.id})).code,'UNCLAIMED_REWARD');
  assert.equal((await mailbox('open',{id:expired.delivery.id})).success,true);
  const expiring=await send({...gift,source_id:'native:expiring',expires_at_ms:Date.now()+3600000});
  assert.equal((await mailbox('list',{filter:'expiring'})).mails[0].id,expiring.delivery.id);
  const batchMailIds=new Set([expiring.delivery.id]);
  for(let n=0;n<28;n++){
    const sent=await send({source_id:'bulk:'+n,title:'Bulk '+n,body:'Test',category:n%2?'battle_report':'system',attachments:[{type:'resource',id:'gold',amount:1}]});
    assert.equal(sent.success,true,JSON.stringify(sent));
    batchMailIds.add(sent.delivery.id);
  }
  inbox=await mailbox('list');assert.equal(inbox.mails.length,20);assert(inbox.next_cursor);
  const page2=await mailbox('list',{cursor:inbox.next_cursor});assert(page2.mails.length>0);assert(!inbox.mails.some(a=>page2.mails.some(b=>a.id===b.id)));
  assert((await mailbox('list',{filter:'battle_report'})).mails.every(m=>m.category==='battle_report'));
  let cursor='';
  do{
    const r=await mailbox('claim_all',{cursor});
    assert.equal(r.success,true,JSON.stringify(r));
    for(const row of r.results)if(row.success)batchMailIds.delete(row.id);
    cursor=r.next_cursor;
  }while(cursor);
  assert.equal(batchMailIds.size,0,'all fixture mail across batch boundary');
  assert.equal(sql("SELECT value->'resources'->>'gold' FROM storage WHERE key='s001:g1:main'"),'62');
  const campaign=await call('mail_admin_campaign',{server_id:'s001',generation:1,campaign_id:'native:campaign',title:'Maintenance',body:'Offline notice'});assert.equal(campaign.success,true,JSON.stringify(campaign));
  const staleMail=await send({...gift,source_id:'native:retention',expires_at_ms:Date.now()-8*86400000});assert.equal(staleMail.success,true);
  const tick=await http('/v2/rpc/mail_tick?http_key=c143-test-key&unwrap=true',{});assert.equal(tick.success,true,JSON.stringify(tick));
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE collection='player_mail' AND key='s001:g1:${staleMail.delivery.id}'`),'0','retention purge physically removes mail');
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE collection='player_mail_deliveries' AND key='s001:g1:${staleMail.delivery.id}'`),'1','retention purge preserves dedupe ledger');
  assert.equal(sql(`SELECT COUNT(*) FROM storage WHERE collection='player_mail' AND key='s001:g1:${purchaseMail}'`),'1','infinite purchase mail survives worker');
  let deleteCursor='',removedRows=[];
  do{const removed=await mailbox('delete_read',{cursor:deleteCursor});assert.equal(removed.success,true,JSON.stringify(removed));removedRows.push(...removed.results);deleteCursor=removed.next_cursor;}while(deleteCursor);
  assert(removedRows.some(r=>r.id===purchaseMail&&r.success));
  assert(removedRows.some(r=>r.id===expired.delivery.id&&r.code==='INELIGIBLE'),'delete-read must preserve expired unclaimed attachments');
  assert.equal((await mailbox('open',{id:expired.delivery.id})).success,true,'protected expired mail remains in inbox');
  assert((await mailbox('list')).mails.some(m=>m.source_type==='campaign'));
  assert.equal((await send(gift)).delivery.idempotent,true,'purged delivery ledger survives');
  const week=123;
  sql(`INSERT INTO server_weekly_periods(server_id,generation,period_id,starts_at,closes_at,config_version,config,status) VALUES('s001',1,${week},NOW()-INTERVAL '8 days',NOW()-INTERVAL '1 day',1,'{}','finalized');
    INSERT INTO server_weekly_awards(server_id,generation,period_id,board_id,user_id,rank,score,rewards,expires_at) VALUES('s001',1,${week},'combat_power','${uid}',1,100,'[{"type":"resource","id":"gold","amount":11}]',NOW()+INTERVAL '1 day');`);
  inbox=await mailbox('list');const weeklyMail=inbox.mails.find(m=>m.source_type==='weekly');assert(weeklyMail,'weekly awards materialize in inbox');
  const oldClaim=await call('claim_weekly_leaderboard_reward',{server_id:'s001',generation:1,period_id:String(week),board_id:'combat_power'});assert.equal(oldClaim.success,true,JSON.stringify(oldClaim));
  assert.equal((await mailbox('claim',{id:weeklyMail.id})).already_claimed,true,'legacy weekly route cannot double-claim mail');
  assert.equal(sql("SELECT value->'resources'->>'gold' FROM storage WHERE key='s001:g1:main'"),'73');
  console.log('PASS C147 native Nakama/WebSocket: concurrent claims, package delivery, filters and keyset pages, bulk batches, expiry, durable deletion, campaigns, weekly coexistence and actual code 147 push');

  assert.equal((await claim('s002',order2.data.purchase_order_id)).status,'success');
  const refundBody={verifier_secret:'c143-test-secret',purchase_token_hash:'mock:'+order1.data.purchase_order_id};
  assert.equal((await http('/v2/rpc/google_play_rtdn_confirm?http_key=c143-test-key&unwrap=true',refundBody)).data.changed,true);
  assert.equal((await http('/v2/rpc/google_play_rtdn_confirm?http_key=c143-test-key&unwrap=true',refundBody)).data.changed,false,'refund idempotency');
  assert.equal((await claim('s001',order1.data.purchase_order_id)).code,409,'voided receipt cannot restore rewards');
  assert.equal((await call('get_monetization_status',{server_id:'s001',generation:1})).data.vip.exp,0,'refund only revokes original VIP scope');
  assert.equal(sql("SELECT COUNT(*) FROM monetization_purchases WHERE target_server_id='s002' AND target_generation=1"),'1');
  const ad=async sid=>call('prepare_rewarded_ad',{server_id:sid,generation:1,placement_id:'stamina_dialog_ad',request_id:'same_request_both_servers'});
  const ad1=await ad('s001'),ad2=await ad('s002');assert.equal(ad1.status,'success',JSON.stringify(ad1));assert.equal(ad2.status,'success',JSON.stringify(ad2));
  assert.notEqual(ad1.data.ad_session_id,ad2.data.ad_session_id,'request IDs are character-scoped');
  assert.equal((await call('confirm_rewarded_ad',{server_id:'s001',generation:1,ad_session_id:ad2.data.ad_session_id})).reason,'AD_TARGET_MISMATCH');
  const confirmedAd=await call('confirm_rewarded_ad',{server_id:'s002',generation:1,ad_session_id:ad2.data.ad_session_id});
  assert.equal(confirmedAd.status,'success',JSON.stringify(confirmedAd));
  const made=await call('create_character',{server_id:'s003',generation:1});assert.equal(made.success,true,JSON.stringify(made));
  assert.equal((await call('enter_server',{server_id:'s003',generation:1})).success,true);
  assert.equal((await call('iap_claim',{server_id:'s001',generation:1,platform:'ios'})).code,404);
  sql("UPDATE game_servers SET status='disabled' WHERE server_id='s001'");
  const late=await http('/v2/rpc/admob_ssv_confirm?http_key=c143-test-key&unwrap=true',{
    verifier_secret:'c143-test-secret',ad_session_id:ad1.data.ad_session_id,user_id:uid,transaction_id:'late-ssv-1',ad_unit:'c143-test-unit'});
  assert.equal(late.status,'success',JSON.stringify(late));assert.equal(late.data.queued,true);
  assert.equal(sql("SELECT COUNT(*) FROM server_financial_inbox WHERE target_server_id='s001' AND status='pending' AND event_type='admob_ssv'"),'1');
  assert.equal((await call('get_config_bootstrap',{platform:'ios',server_id:'s001',generation:1})).reason,'SERVER_UNAVAILABLE');
  assert.equal((await call('get_config_bootstrap',{platform:'ios',server_id:'s002',generation:2})).reason,'GENERATION_MISMATCH');
  const lifecycle=async(action,body)=>call('admin_server_'+action,body);
  sql("UPDATE game_servers SET status='disabled' WHERE server_id='s002'");
  const scope={server_id:'s002',action:'reset',expected_generation:1,expected_revision:1,reason:'isolated reset test'};
  const plan=await lifecycle('plan',scope);assert.equal(plan.success,true,JSON.stringify(plan));
  assert.equal(plan.counts.storage,Number(sql("SELECT COUNT(*) FROM storage WHERE key LIKE 's002:g1:%'")));
  const execution={...scope,plan_id:plan.plan_id,manifest_hash:plan.manifest_hash,request_id:'reset_native_test'};
  assert.equal((await lifecycle('execute',{...execution,manifest_hash:'invalid'})).success,false,'wrong manifest hash rejected');
  const reset=await lifecycle('execute',execution);assert.equal(reset.success,true,JSON.stringify(reset));
  assert.equal((await lifecycle('execute',execution)).success,true,'request replay');
  assert.equal(sql("SELECT generation FROM game_servers WHERE server_id='s002'"),'2');
  const retainedProfileCount=()=>sql(`SELECT COUNT(*) FROM storage
    WHERE collection='player_profiles' AND key='s002:g1:main' AND user_id='${uid}'`);
  assert.equal(retainedProfileCount(),'1','reset retains snapshot namespace');
  assert.equal((await lifecycle('enable',{server_id:'s002',expected_revision:2,reason:'test reenable'})).success,true);
  assert.equal((await call('create_character',{server_id:'s002',generation:2})).success,true,'retired character can recreate');
  assert.equal((await call('enter_server',{server_id:'s002',generation:2})).success,true);
  assert.equal((await lifecycle('disable',{server_id:'s002',expected_revision:3,reason:'delete fixture'})).success,true);
  const delScope={server_id:'s002',action:'delete',expected_generation:2,expected_revision:4,reason:'delete only current generation'};
  const dp=await lifecycle('plan',delScope);assert.equal(dp.success,true,JSON.stringify(dp));
  const deleted=await lifecycle('execute',{...delScope,plan_id:dp.plan_id,manifest_hash:dp.manifest_hash,request_id:'delete_native_test'});
  assert.equal(deleted.success,true,JSON.stringify(deleted));
  const job=typeof deleted.job==='string'?JSON.parse(deleted.job):deleted.job;
  const stepped=await lifecycle('job_step',{job_id:job.id});assert.equal(stepped.success,true,JSON.stringify(stepped));
  assert.equal(stepped.job.status,'succeeded',JSON.stringify(stepped));
  assert.equal(sql("SELECT status FROM game_servers WHERE server_id='s002'"),'deleted');
  assert.equal(sql("SELECT COUNT(*) FROM storage WHERE key LIKE 's002:g2:%'"),'0');
  assert.equal(retainedProfileCount(),'1','retired generation requires retained cleanup');
  assert.equal(sql("SELECT value->>'display_name' FROM storage WHERE collection='player_profiles' AND key='s001:g1:main'"),'Native Player');
  const cleanupScope={server_id:'s002',action:'cleanup',expected_generation:1,expected_revision:6,reason:'retired generation cleanup'};
  const cp=await lifecycle('plan',cleanupScope);assert.equal(cp.success,true,JSON.stringify(cp));
  const cleanupRequest={...cleanupScope,plan_id:cp.plan_id,manifest_hash:cp.manifest_hash,request_id:'cleanup_native_test'};
  assert.equal((await lifecycle('execute',cleanupRequest)).success,false,'retention cannot be bypassed');
  sql("UPDATE server_generation_snapshots SET retain_until=NOW()-INTERVAL '1 second' WHERE server_id='s002' AND generation=1");
  const cleanup=await lifecycle('execute',cleanupRequest);assert.equal(cleanup.success,true,JSON.stringify(cleanup));
  const cleaned=await lifecycle('job_step',{job_id:cleanup.job.id});assert.equal(cleaned.job.status,'succeeded',JSON.stringify(cleaned));
  assert.equal(sql("SELECT COUNT(*) FROM storage WHERE key LIKE 's002:g1:%'"),'0');
  assert.equal(sql("SELECT COUNT(*) FROM monetization_purchases WHERE target_server_id='s002' AND target_generation=1"),'1','cleanup retains financial dedupe');
  // Full seed CLI runs against ONLY this ephemeral runtime, never the local game DB.
  const protectedTables=['users','storage','game_servers','player_characters','player_server_preferences','monetization_purchases',
    'monetization_purchase_orders','monetization_ad_rewards','monetization_daily_reward_claims','monetization_daily_fragment_rewards',
    'player_vip_credits','player_monetization_entitlements','store_receipt_reservations','store_purchase_voids',
    'server_operation_audit','server_lifecycle_jobs','server_operation_plans','server_generation_snapshots','remote_config_releases'];
  const fingerprint=tables=>sql('SELECT md5(jsonb_build_array('+tables.map(t=>`(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::TEXT),'[]'::JSONB) FROM ${t} x)`).join(',')+')::TEXT)');
  const beforeReseed=fingerprint(protectedTables);
  let firstSeed;try{firstSeed=runSeed();}catch(error){throw Error(String(error)+'\n'+docker(['logs','--tail','12',app]));}
  assert(firstSeed.includes('0 seed rows written'));assert.equal(fingerprint(protectedTables),beforeReseed,'first full seed preserves all account/server/financial data');
  assert(runSeed().includes('0 seed rows written'));assert.equal(fingerprint(protectedTables),beforeReseed,'repeat full seed preserves all account/server/financial data');
  const catalogTables=['game_heroes','game_items','game_stages','game_stage_waves','game_store_products','game_store_product_rewards','game_content_configs','game_config'];
  const beforeFailure=fingerprint(catalogTables);
  sql(`CREATE FUNCTION c143_reject_late_seed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='vip' THEN RAISE EXCEPTION 'late seed failure'; END IF;RETURN NEW;END $$;
    CREATE TRIGGER c143_reject_late_seed BEFORE INSERT OR UPDATE ON game_content_configs FOR EACH ROW EXECUTE FUNCTION c143_reject_late_seed();`);
  assert(runSeed().includes('0 seed rows written'),'seed skips before any trigger or catalog write');
  assert.equal(fingerprint(catalogTables),beforeFailure,'late seed failure rolls back all prior catalog writes');
  assert.equal(fingerprint(protectedTables),beforeReseed,'failed seed preserves characters and ledger');
  sql('DROP TRIGGER c143_reject_late_seed ON game_content_configs; DROP FUNCTION c143_reject_late_seed()');
  const pruned=await call('seed_game_data',{table:'heroes',rows:[JSON.parse(fs.readFileSync(path.join(root,'data/heroes.json'),'utf8'))[0]],replace_all:true});
  assert(pruned.success&&pruned.skipped&&pruned.inserted===0,'replacement flags cannot bypass initialized DB');
  assert.equal(fingerprint(protectedTables),beforeReseed);
  // C144: actual Nakama Storage transactions and concurrent HTTP requests.
  // This fixture is created only after C143 preservation fingerprints finish.
  const sweepVm=require('vm').createContext({});require('vm').runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build/sweep_rpc.js'),'utf8'),sweepVm);
  const sweepConfig=require('vm').runInContext('SWEEP_DEFAULTS',sweepVm);
  assert(sweepConfig,'seed system sweep config');
  sql(`UPDATE remote_config_releases SET snapshot=jsonb_set(snapshot,'{system,stage_sweep}',${"'"+JSON.stringify(sweepConfig).replace(/'/g,"''")+"'"}::JSONB,TRUE) WHERE config_version=1`);
  const sweepStage=sql(`SELECT s.id FROM game_stages s
    JOIN game_arcs a ON a.id=s.arc_id
    JOIN game_stage_levels l ON l.stage_id=s.id AND l.level_id='normal'
    WHERE a.id=(SELECT id FROM game_arcs WHERE id<>'arc_0' ORDER BY sort_order LIMIT 1)
    ORDER BY s.sort_order,s.id LIMIT 1`);
  // Mock purchases and mock compliance use different runtime environments.
  docker(['rm','-f',app]);created.app=false;
  startNakama(['--runtime.env','APP_ENVIRONMENT=develop','--runtime.env','COMPLIANCE_ALLOW_MOCK=true']);
  created.app=true;
  base='http://127.0.0.1:'+docker(['inspect','-f','{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app]);
  for(let attempt=0;;attempt++){
    try{await http('/healthcheck');break;}
    catch(error){
      if(attempt===39||docker(['inspect','-f','{{.State.Running}}',app])!=='true')
        throw Error('Combat fixture Nakama did not start: '+docker(['logs','--tail','12',app]),{cause:error});
      await sleep(250);
    }
  }
  assert.equal(sql("SELECT COUNT(*) FROM monetization_ad_rewards WHERE client_request_id='same_request_both_servers'"),'2');
  console.log('PASS Nakama restart preserves both scoped rewarded-ad requests');
  const sweepHero=sql('SELECT id FROM game_heroes ORDER BY id LIMIT 1');
  assert(/^[a-zA-Z0-9_]+$/.test(sweepStage)&&/^[a-zA-Z0-9_]+$/.test(sweepHero));
  sql(`UPDATE game_stage_levels SET loot_table='[]',boss_loot_table='[]',gold_reward=10 WHERE stage_id='${sweepStage}' AND level_id='normal'`);
  const sweepScope={server_id:'s003',generation:1};
  const stageBody={...sweepScope,stage_id:sweepStage,level_id:'normal',hero_id:sweepHero,combat_items_protocol:1};
  const nativeFixture=()=>sql(`DELETE FROM storage WHERE user_id='${uid}' AND key='s003:g1:active'
      AND collection IN ('player_stage_runs','player_combat_items');
    UPDATE storage SET value=jsonb_build_object('level',10,'exp',0,'stamina',20,'resources',jsonb_build_object('gold',0),'stage_grades',jsonb_build_object('${sweepStage}:normal','S'),'unlocked_stages',jsonb_build_array(jsonb_build_object('stage_id','${sweepStage}','unlocked_levels',jsonb_build_array('normal')))),version=md5(random()::TEXT)
      WHERE user_id='${uid}' AND collection='player_profiles' AND key='s003:g1:main';
    UPDATE storage SET value='{"items":[{"item_id":"campaign_sweep_ticket","quantity":20}]}',version=md5(random()::TEXT)
      WHERE user_id='${uid}' AND collection='player_inventory' AND key='s003:g1:items';
    UPDATE storage SET value='{"heroes":[{"hero_id":"${sweepHero}","owned":true,"level":1,"exp":0}]}',version=md5(random()::TEXT)
      WHERE user_id='${uid}' AND collection='player_heroes' AND key='s003:g1:states';`);
  nativeFixture();
  const standaloneStage=await call('start_stage',stageBody);
  assert.equal(standaloneStage.success,true,JSON.stringify(standaloneStage));
  for(let attempt=0;attempt<5;attempt++){
    nativeFixture();
    const sweepBody={...sweepScope,stage_id:sweepStage,level_id:'normal',hero_id:sweepHero,rounds:2,request_id:'native_sweep_race_'+attempt};
    const results=await Promise.allSettled([call('start_sweep',sweepBody),call('start_stage',stageBody)]);
    for(const result of results)if(result.status==='rejected')
      assert.match(String(result.reason),/HTTP 500:.*(?:storage write rejected|FEATURE_PROFILE_CONFLICT)/i);
    const successes=results.filter(r=>r.status==='fulfilled'&&r.value.success===true);
    assert.equal(successes.length,1,JSON.stringify(results));
    const state=JSON.parse(sql(`SELECT value FROM storage WHERE user_id='${uid}' AND collection='player_profiles' AND key='s003:g1:main'`));
    const activeRunCount=sql(`SELECT count(*) FROM storage WHERE user_id='${uid}'
      AND collection='player_stage_runs' AND key='s003:g1:active' AND value->>'status'='active'`);
    if(results[0].status==='fulfilled'&&results[0].value.success===true){
      assert.equal(state.sweep.status,'running');
      assert.equal(activeRunCount,'0');
      assert.equal((await call('start_stage',stageBody)).code,'SWEEP_ACTIVE');
    }else{
      assert.equal(activeRunCount,'1');
      assert(!state.sweep);
      assert.equal((await call('start_sweep',sweepBody)).code,'COMBAT_ACTIVE');
    }
  }
  nativeFixture();
  const nativeStart={...sweepScope,stage_id:sweepStage,level_id:'normal',hero_id:sweepHero,rounds:2,request_id:'native_sweep_worker'};
  const startedSweep=await call('start_sweep',nativeStart);assert(startedSweep.success,JSON.stringify(startedSweep));
  assert.equal((await call('start_sweep',nativeStart)).session.session_id,startedSweep.session.session_id,'native request replay');
  sql(`UPDATE storage SET value=jsonb_set(jsonb_set(value,'{sweep,started_at_ms}',to_jsonb((EXTRACT(EPOCH FROM NOW())*1000)::BIGINT-180001)),'{sweep,next_due_at_ms}',to_jsonb((EXTRACT(EPOCH FROM NOW())*1000)::BIGINT-90001)),version=md5(random()::TEXT)
    WHERE user_id='${uid}' AND collection='player_profiles' AND key='s003:g1:main'`);
  const nativeTick=()=>http('/v2/rpc/sweep_tick?http_key=c143-test-key&unwrap=true',{});
  await Promise.all([nativeTick(),nativeTick(),nativeTick()]);
  const nativeRecovered=await call('get_sweep_status',sweepScope);assert(nativeRecovered.success,JSON.stringify(nativeRecovered));
  assert.equal(nativeRecovered.session.completed_rounds,2);assert.equal(nativeRecovered.session.receipts.length,2);assert.equal(new Set(nativeRecovered.session.receipts.map(r=>r.receipt_id)).size,2);
  assert.equal(nativeRecovered.session.status,'completed');assert.equal(nativeRecovered.profile.activity,undefined);
  assert.equal(nativeRecovered.inventory.items.find(r=>r.item_id==='campaign_sweep_ticket').quantity,18);assert.equal(nativeRecovered.profile.resources.gold,20);
  const nativeBefore=nativeRecovered.session;await nativeTick();assert.deepEqual((await call('get_sweep_status',sweepScope)).session,nativeBefore);
  assert.equal(sql("SELECT COUNT(*) FROM storage WHERE collection='player_mail' AND value->>'source_type'='battle'"),'0','stages and sweep must never emit automatic battle reports');
  console.log('PASS C144 native Nakama: five actual simultaneous combat/sweep races, exact one winner, retry replay, concurrent workers, two unique receipts, socket-free reconnect, resources and unlock');
  console.log('PASS atomic full reseed twice after multi-server data: account/Storage/registry/ledger preservation, late SQL failure rollback, unsafe hero prune rejected');
  console.log('PASS native Nakama 3.24.2: isolated migration/replay/verify, Google merge/archive/replay, scoped IAP/VIP and ads, late callback inbox, reset/recreate/delete/retained cleanup, S1/shared/legacy isolation');
}finally{
  clearInterval(keepAlive);
  // Exact generated names only. No existing project/container/volume is removed.
  for(const [flag,name] of [['app',app],['pg',pg]])if(created[flag])docker(['rm','-f',name]);
  if(created.network)docker(['network','rm',network]);
}})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
