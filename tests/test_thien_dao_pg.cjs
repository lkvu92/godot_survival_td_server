const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const container = `c308-contract-pg-${process.pid}`;
const userA = '00000000-0000-0000-0000-000000000001';
const userB = '00000000-0000-0000-0000-000000000002';
const userC = '00000000-0000-0000-0000-000000000003';
const run = (args) => execFileSync('docker', args,
  { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const asyncRun = (args) => new Promise((resolve, reject) => execFile('docker', args,
  { encoding: 'utf8', timeout: 30000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())));
const sql = (statement) => run(['exec', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-At', '-U', 'postgres', '-c', statement]);
const admitSql = (user, hero, request, max, generation = 1) =>
  `SELECT public.thien_dao_admit_fight('${user}','s001',${generation},'season_1','${hero}','${request}',${max},56961983);`;
const admit = (user, hero, request, max, generation) => JSON.parse(sql(admitSql(user, hero, request, max, generation)));
const commitSql = (fightId, user, claimed, validated, verdict = 'accepted') =>
  `SELECT public.thien_dao_commit_verified('${fightId}','${user}',` +
  `'${JSON.stringify({ claimed_damage: claimed })}'::jsonb,'${verdict}',${validated},'{}'::text[]);`;

(async () => {
  run(['run', '-d', '--rm', '--name', container, '-e', 'POSTGRES_PASSWORD=c308-isolated-test-only', 'postgres:16-alpine']);
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try { run(['exec', container, 'pg_isready', '-U', 'postgres']); ready = true; break; }
      catch (_) { await new Promise((resolve) => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'PostgreSQL did not become ready');
    for (const [source, target] of [
      ['tests/fixtures/c308_pg_base.sql', '/tmp/base.sql'],
      ['migrations/308_thien_dao_foundation.sql', '/tmp/308.sql'],
      ['migrations/309_thien_dao_admission.sql', '/tmp/309.sql'],
      ['migrations/310_thien_dao_commit.sql', '/tmp/310.sql'],
      ['migrations/311_thien_dao_admin.sql', '/tmp/311.sql'],
      ['migrations/312_thien_dao_lifecycle.sql', '/tmp/312.sql'],
      ['migrations/313_thien_dao_stream_outbox.sql', '/tmp/313.sql'],
      ['migrations/314_thien_dao_combat_snapshot.sql', '/tmp/314.sql'],
      ['migrations/315_thien_dao_combat_catalog.sql', '/tmp/315.sql'],
      ['migrations/316_thien_dao_arena_rules.sql', '/tmp/316.sql'],
      ['migrations/317_thien_dao_loadout_snapshot.sql', '/tmp/317.sql'],
      ['migrations/318_thien_dao_effective_build.sql', '/tmp/318.sql'],
      ['migrations/319_thien_dao_sanity_health.sql', '/tmp/319.sql'],
      ['migrations/320_thien_dao_report_evidence.sql', '/tmp/320.sql'],
      ['migrations/321_thien_dao_review_index.sql', '/tmp/321.sql'],
      ['migrations/322_thien_dao_benefit_admin.sql', '/tmp/322.sql'],
      ['migrations/323_thien_dao_report_review.sql', '/tmp/323.sql'],
      ['migrations/324_thien_dao_stream_recent.sql', '/tmp/324.sql'],
      ['migrations/325_thien_dao_talisman_cast.sql', '/tmp/325.sql'],
      ['migrations/326_thien_dao_talisman_economy.sql', '/tmp/326.sql'],
      ['migrations/327_thien_dao_talisman_skill_snapshot.sql', '/tmp/327.sql'],
      ['migrations/328_thien_dao_frozen_talisman_cast.sql', '/tmp/328.sql'],
      ['migrations/329_thien_dao_atomic_cast_finish.sql', '/tmp/329.sql'],
      ['migrations/330_thien_dao_envelope_commit.sql', '/tmp/330.sql'],
      ['migrations/331_thien_dao_outbox_lock_order.sql', '/tmp/331.sql'],
      ['migrations/332_thien_dao_finish_delivery_first.sql', '/tmp/332.sql'],
      ['migrations/333_thien_dao_finish_grace.sql', '/tmp/333.sql'],
      ['migrations/335_thien_dao_challenge_announcements.sql', '/tmp/335.sql'],
      ['migrations/336_thien_dao_pass_mail_awards.sql', '/tmp/336.sql'],
      ['migrations/338_stat_balance_x.sql', '/tmp/338.sql'],
      ['tests/fixtures/c308_pg_seed.sql', '/tmp/seed.sql'],
    ]) {
      run(['cp', path.join(root, source), `${container}:${target}`]);
      run(['exec', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-f', target]);
    }
    sql('CREATE ROLE ttl_game_runtime LOGIN');
    run(['cp', path.join(root,'migrations/334_thien_dao_runtime_role.sql'),`${container}:/tmp/334.sql`]);
    run(['exec',container,'psql','-v','ON_ERROR_STOP=1','-v','runtime_role=ttl_game_runtime',
      '-U','postgres','-f','/tmp/334.sql']);
    assert.equal(sql("SELECT has_table_privilege('ttl_game_runtime','log_economy.thien_dao_announcement_outbox','SELECT')"),'t');
    assert.equal(sql("SELECT has_table_privilege('ttl_game_runtime','log_economy.thien_dao_announcement_outbox','UPDATE')"),'f');
    assert.equal(sql("SELECT has_table_privilege('ttl_game_runtime','log_economy.thien_dao_pass_mail_awards','SELECT')"),'t');

    sql("INSERT INTO public.game_servers(server_id,status,generation) VALUES('s002','open',1)");
    const provision = (rid, rev = 1, reason = 'Season one launch') =>
      `SELECT public.thien_dao_admin_provision('${userA}','s002',1,${rev},'${rid}','${reason}');`;
    const created = JSON.parse(sql(provision('provision_001')));
    assert.equal(created.status, 'locked');
    assert.equal(created.max_hp, '100000000');
    assert.equal(JSON.parse(sql(provision('provision_001'))).replayed, true);
    assert.equal(JSON.parse(sql(provision('provision_001', 2))).reason, 'REQUEST_ID_CONFLICT');
    assert.equal(JSON.parse(sql(provision('provision_002'))).reason, 'REVISION_MISMATCH');
    assert.equal(JSON.parse(sql(provision('provision_003', 2))).reason, 'BOSS_ALREADY_PROVISIONED');
    assert.equal(sql("SELECT count(*) FROM public.thien_dao_boss_instances WHERE server_id='s002'"), '1');
    assert.equal(sql("SELECT count(*) FROM log_economy.admin_audit_fixture WHERE action='thien_dao_provision'"), '1');
    const transition = (rid, rev, action, ready = true) =>
      `SELECT public.thien_dao_admin_transition('${userA}','s002',1,'season_1',${rev},'${rid}','Lifecycle test','${action}',${ready});`;
    assert.equal(JSON.parse(sql(transition('activate_no_ready', 2, 'activate', false))).reason, 'COMBAT_NOT_READY');
    const activated = JSON.parse(sql(transition('activate_001', 2, 'activate')));
    assert.equal(activated.status, 'active');
    assert.equal(JSON.parse(sql(transition('activate_001', 2, 'activate'))).replayed, true);
    assert.equal(JSON.parse(sql(transition('activate_002', 2, 'activate'))).reason, 'REVISION_MISMATCH');
    sql(`INSERT INTO public.player_characters(account_id,server_id,generation,status) VALUES('${userC}','s002',1,'ready')`);
    sql(`INSERT INTO public.storage(user_id,collection,key,value)
      SELECT user_id,collection,replace(key,'s001:g1:','s002:g1:'),value FROM public.storage
      WHERE user_id='${userC}' AND key LIKE 's001:g1:%'`);
    const pausedFight = JSON.parse(sql(`SELECT public.thien_dao_admit_fight('${userC}','s002',1,'season_1','hero_1','pause_fight_001',3,56961983);`));
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_announcement_outbox WHERE fight_id='${pausedFight.fight_id}' AND event_type='thien_dao_challenge_started'`), '1');
    assert.equal(pausedFight.success, true);
    sql(`INSERT INTO public.player_characters(account_id,server_id,generation,status) VALUES('${userB}','s002',1,'ready')`);
    sql(`INSERT INTO public.storage(user_id,collection,key,value)
      SELECT user_id,collection,replace(key,'s001:g1:','s002:g1:'),value FROM public.storage
      WHERE user_id='${userB}' AND key LIKE 's001:g1:%'`);
    const staleFight = JSON.parse(sql(`SELECT public.thien_dao_admit_fight('${userB}','s002',1,'season_1','hero_1','stale_fight_001',3,56961983);`));
    assert.equal(staleFight.success, true);
    sql(`UPDATE log_economy.thien_dao_fight SET started_at=started_at-interval '5 minutes',
      expires_at=clock_timestamp()-interval '1 second' WHERE fight_id='${staleFight.fight_id}'`);
    sql("UPDATE public.thien_dao_boss_instances SET hp=99990000,last_regen_at=clock_timestamp()-interval '20 seconds' WHERE server_id='s002'");
    const paused = JSON.parse(sql(transition('pause_001', 3, 'pause', false)));
    assert.equal(paused.status, 'paused');
    assert.equal(paused.refunded_attempts, 1);
    assert.ok(Number(paused.hp) >= 99992000 && Number(paused.hp) <= 99992100);
    assert.equal(sql(`SELECT used_attempts FROM public.thien_dao_weekly_attempts WHERE server_id='s002' AND character_id='${userC}'`), '0');
    assert.equal(sql(`SELECT used_attempts FROM public.thien_dao_weekly_attempts WHERE server_id='s002' AND character_id='${userB}'`), '1');
    const late = JSON.parse(sql(commitSql(pausedFight.fight_id, userC, 1000, 1000)));
    assert.equal(late.verdict, 'rejected');
    assert.equal(late.applied_global_damage, '0');
    assert.ok(late.reason_codes.includes('ADMIN_PAUSED'));
    const stale = JSON.parse(sql(commitSql(staleFight.fight_id, userB, 1000, 1000)));
    assert.ok(stale.reason_codes.includes('FIGHT_EXPIRED'));
    sql("UPDATE public.thien_dao_boss_instances SET last_regen_at=clock_timestamp()-interval '2 hours' WHERE server_id='s002'");
    const resumed = JSON.parse(sql(transition('resume_001', 4, 'resume')));
    assert.equal(resumed.status, 'active');
    assert.equal(resumed.hp, paused.hp);
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s002'"), '3');
    assert.equal(sql("SELECT count(*) FROM log_economy.admin_audit_fixture WHERE action LIKE 'thien_dao_%'"), '4');
    sql("UPDATE public.thien_dao_boss_instances SET status='passed',hp=0,passed_at=clock_timestamp() WHERE server_id='s002'");
    assert.equal(JSON.parse(sql(transition('pause_passed', 5, 'pause'))).reason, 'BOSS_PASSED');
    sql("INSERT INTO public.game_servers(server_id,status,generation) VALUES('s003','open',1)");
    const racing = await Promise.all(['race_req_001', 'race_req_002'].map((rid) =>
      asyncRun(['exec', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-At', '-U', 'postgres',
        '-c', `SELECT public.thien_dao_admin_provision('${userA}','s003',1,1,'${rid}','Season one launch');`]).then(JSON.parse)));
    assert.equal(racing.filter((row) => row.success).length, 1);
    assert.equal(racing.filter((row) => row.reason === 'REVISION_MISMATCH').length, 1);
    assert.equal(sql("SELECT count(*) FROM public.thien_dao_boss_instances WHERE server_id='s003'"), '1');
    sql("UPDATE public.game_content_configs SET payload=payload #- '{boss_combat,shared_max_hp}' WHERE id='thien_dao'");
    sql("INSERT INTO public.game_servers(server_id,status,generation) VALUES('s004','open',1)");
    assert.equal(JSON.parse(sql(`SELECT public.thien_dao_admin_provision('${userA}','s004',1,1,'invalid_cfg_001','Bad config');`)).reason, 'CONFIG_INVALID');
    assert.equal(sql("SELECT count(*) FROM public.thien_dao_boss_instances WHERE server_id='s004'"), '0');
    sql("UPDATE public.game_content_configs SET payload=jsonb_set(payload,'{boss_combat,shared_max_hp}','100000000'::jsonb) WHERE id='thien_dao'");

    sql(`UPDATE public.storage SET value=jsonb_set(value,'{exp}','56956286'::jsonb)
      WHERE user_id='${userB}' AND collection='player_profiles'`);
    assert.equal(admit(userB, 'hero_1', 'request_0001', 3).reason, 'ASCENSION_NOT_READY');
    sql(`UPDATE public.storage SET value=jsonb_set(value,'{exp}','56961983'::jsonb)
      WHERE user_id='${userB}' AND collection='player_profiles'`);

    const bossSkills=sql("SELECT (payload->'boss_combat'->'skills')::text FROM public.game_content_configs WHERE id='thien_dao'");
    sql("UPDATE public.game_content_configs SET payload=payload#-'{boss_combat,skills}' WHERE id='thien_dao'");
    assert.equal(admit(userA, 'hero_1', 'snapshot_invalid_001', 3).reason, 'COMBAT_SNAPSHOT_UNAVAILABLE');
    assert.equal(sql(`SELECT count(*) FROM public.thien_dao_weekly_attempts WHERE character_id='${userA}'`), '0');
    sql(`UPDATE public.game_content_configs SET payload=jsonb_set(payload,'{boss_combat,skills}','${bossSkills}'::jsonb) WHERE id='thien_dao'`);
    sql("UPDATE public.game_content_configs SET payload=payload#-'{boss_combat,arena}' WHERE id='thien_dao'");
    assert.equal(admit(userA, 'hero_1', 'arena_invalid_001', 3).reason, 'ARENA_RULES_UNAVAILABLE');
    assert.equal(sql(`SELECT count(*) FROM public.thien_dao_weekly_attempts WHERE character_id='${userA}'`), '0');
    sql("UPDATE public.game_content_configs SET payload=jsonb_set(payload,'{boss_combat,arena}','{\"world_size\":[1800,3200],\"edge_margin\":96,\"spawn_gap\":720}'::jsonb) WHERE id='thien_dao'");
    sql("DELETE FROM public.game_skills WHERE id='hero_1_skill_1'");
    assert.equal(admit(userA, 'hero_1', 'catalog_invalid_001', 3).reason, 'COMBAT_CATALOG_UNAVAILABLE');
    assert.equal(sql(`SELECT count(*) FROM public.thien_dao_weekly_attempts WHERE character_id='${userA}'`), '0');
    sql("INSERT INTO public.game_skills(id,element,skill_class,activation,skill_type,positioning,deployment,cast_config,levels) VALUES('hero_1_skill_1','water','active','auto','damage','{}','{}','{\"cooldown\":3}','[{\"damage_multiplier\":1}]')");
    sql(`DELETE FROM public.storage WHERE user_id='${userA}' AND collection='player_inventory'`);
    assert.equal(admit(userA, 'hero_1', 'loadout_invalid_001', 3).reason, 'COMBAT_LOADOUT_UNAVAILABLE');
    assert.equal(sql(`SELECT count(*) FROM public.thien_dao_weekly_attempts WHERE character_id='${userA}'`), '0');
    sql(`INSERT INTO public.storage(user_id,collection,key,value) VALUES('${userA}','player_inventory','s001:g1:items',
      '{"items":[{"item_id":"talisman_test","is_equipped":true,"quantity":1,"level":5,"durability":10,"current_stats":{"atk":12}}]}'::jsonb)`);
    sql("INSERT INTO public.game_items(id,category,attributes) VALUES('talisman_test','talisman','{\"skill_id\":\"talisman_skill\",\"element\":\"water\",\"max_battle_uses\":3,\"durability_cost_per_cast\":1}'::jsonb)");
    sql("INSERT INTO public.game_skills(id,element,skill_class,activation,skill_type,positioning,deployment,cast_config,levels) VALUES('talisman_skill','water','active','manual','damage','{}','{}','{}','[{\"stats\":{\"cooldown\":2}}]')");

    const first = admit(userA, 'hero_1', 'request_0001', 3);
    assert.equal(first.success, true);
    assert.equal(first.snapshot.combat_snapshot_version, 1);
    assert.match(first.snapshot.combat_seed, /^[0-9a-f-]{36}$/);
    assert.deepEqual(first.snapshot.boss_attributes, { hp: 53097825, atk: 576842, def: 11311 });
    assert.equal(first.snapshot.hero.current_attribute.hp, 10000);
    assert.ok(Array.isArray(first.snapshot.boss_combat.skills));
    assert.equal(first.snapshot.boss_combat.skills.length, 6);
    assert.deepEqual(first.snapshot.boss_combat.arena.world_size, [1800, 3200]);
    assert.equal(first.snapshot.hero_definition.element, 'water');
    assert.equal(first.snapshot.hero_skills[0].id, 'hero_1_skill_1');
    assert.equal(first.snapshot.hero_skills[0].cast_config.cooldown, 3);
    assert.equal(first.snapshot.element_combat_rules.version, 1);
    assert.equal(first.snapshot.equipped_items[0].item_id, 'talisman_test');
    assert.equal(first.snapshot.item_definitions[0].attributes.element, 'water');
    assert.equal(first.snapshot.combat_power_rules.version, 1);
    assert.equal(first.attempts.used, 1);
    const replay = admit(userA, 'hero_1', 'request_0001', 3);
    assert.equal(replay.replayed, true);
    assert.equal(replay.fight_id, first.fight_id);
    assert.deepEqual(replay.snapshot, first.snapshot);
    sql(`UPDATE log_economy.thien_dao_fight SET snapshot=jsonb_set(snapshot,'{talisman_skill}',
      '{"id":"talisman_skill","skill_class":"active","activation":"manual","levels":[{"stats":{"cooldown":2}}]}'::jsonb)
      WHERE fight_id='${first.fight_id}'`);
    const cast = (seq, skill='talisman_skill') => JSON.parse(sql(`SELECT public.thien_dao_cast_talisman(
      '${first.fight_id}','${userA}','s001',1,${seq},'${skill}')`));
    assert.equal(cast(1).success,true);
    assert.equal(cast(1).duplicate,true);
    assert.equal(sql(`SELECT value->'items'->0->>'durability' FROM storage WHERE user_id='${userA}' AND collection='player_inventory'`),'9');
    assert.equal(cast(1,'wrong_skill').reason,'CAST_CONFLICT');
    assert.equal(cast(3).reason,'CAST_SEQUENCE_CONFLICT');
    sql("UPDATE game_skills SET levels='[{\"stats\":{\"cooldown\":0}}]'::jsonb WHERE id='talisman_skill'");
    sql(`UPDATE log_economy.thien_dao_talisman_cast SET cast_at=clock_timestamp()+interval '1 second' WHERE fight_id='${first.fight_id}'`);
    assert.equal(cast(2).reason,'TALISMAN_COOLDOWN');
    sql(`UPDATE log_economy.thien_dao_talisman_cast SET cast_at=clock_timestamp()-interval '2 seconds' WHERE fight_id='${first.fight_id}'`);
    assert.equal(cast(2).success,true);
    sql(`UPDATE log_economy.thien_dao_talisman_cast SET cast_at=cast_at-interval '2 seconds' WHERE fight_id='${first.fight_id}'`);
    assert.equal(cast(3).success,true);
    assert.equal(cast(4).reason,'CAST_LIMIT_REACHED');
    assert.equal(sql(`SELECT value->'items'->0->>'durability' FROM storage WHERE user_id='${userA}' AND collection='player_inventory'`),'7');
    assert.throws(()=>sql(`SELECT public.thien_dao_commit_with_evidence('${first.fight_id}','${userA}',
      '{"result":"loss","claimed_damage":0,"input_trace":[]}'::jsonb,'rejected',0,ARRAY['ZERO_DAMAGE'])`),
      /BOSS_TALISMAN_LEDGER_CONFLICT/);
    assert.equal(sql(`SELECT status FROM log_economy.thien_dao_fight WHERE fight_id='${first.fight_id}'`),'started');
    assert.equal(admit(userA, 'hero_2', 'request_0001', 3).reason, 'REQUEST_ID_CONFLICT');
    assert.equal(admit(userA, 'hero_1', 'request_0002', 3).reason, 'FIGHT_ALREADY_ACTIVE');
    for (let turn = 2; turn <= 3; turn++) {
      sql(`UPDATE log_economy.thien_dao_fight SET started_at=started_at-interval '5 minutes',
        expires_at=clock_timestamp()-interval '1 second'
        WHERE character_id='${userA}' AND status='started'`);
      const next = admit(userA, 'hero_1', `request_000${turn}`, 3);
      assert.equal(next.success, true);
      assert.equal(next.attempts.used, turn);
    }
    sql(`UPDATE log_economy.thien_dao_fight SET started_at=started_at-interval '5 minutes',
      expires_at=clock_timestamp()-interval '1 second'
      WHERE character_id='${userA}' AND status='started'`);
    assert.equal(admit(userA, 'hero_1', 'request_0004', 3).reason, 'WEEKLY_ATTEMPTS_EXHAUSTED');
    const upgraded = admit(userA, 'hero_1', 'request_0004', 5);
    assert.equal(upgraded.attempts.max, 5);
    assert.equal(upgraded.attempts.used, 4);
    sql(`UPDATE log_economy.thien_dao_fight SET started_at=started_at-interval '5 minutes',
      expires_at=clock_timestamp()-interval '1 second'
      WHERE character_id='${userA}' AND status='started'`);
    assert.equal(admit(userA, 'hero_1', 'request_0005', 3).attempts.max, 5);
    sql(`UPDATE log_economy.thien_dao_fight SET started_at=started_at-interval '5 minutes',
      expires_at=clock_timestamp()-interval '1 second'
      WHERE character_id='${userA}' AND status='started'`);
    assert.equal(admit(userA, 'hero_1', 'request_0006', 3).reason, 'WEEKLY_ATTEMPTS_EXHAUSTED');
    assert.equal(admit(userA, 'hero_1', 'request_0007', 3, 2).reason, 'SERVER_UNAVAILABLE');

    const concurrent = await Promise.all(['request_b001', 'request_b002'].map((request) =>
      asyncRun(['exec', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-At', '-U', 'postgres',
        '-c', admitSql(userB, 'hero_1', request, 3)]).then(JSON.parse)));
    assert.equal(concurrent.filter((row) => row.success).length, 1);
    assert.equal(concurrent.filter((row) => row.reason === 'FIGHT_ALREADY_ACTIVE').length, 1);
    assert.equal(sql(`SELECT used_attempts FROM public.thien_dao_weekly_attempts
      WHERE server_id='s001' AND character_id='${userB}'`), '1');
    const winningRequest = concurrent[0].success ? 'request_b001' : 'request_b002';
    assert.equal(admit(userB, 'hero_1', winningRequest, 3).replayed, true);

    const build={hero_state:{hero_id:'hero_1',owned:true,level:99,
      current_attribute:{hp:10000,atk:1000,def:100}},
      hero_definition:{id:'hero_1',element:'water',auto_basic_attack:true,
        attributes:{hp:100,atk:10},level_up_stats:{},
        starting_skills:['hero_1_skill_1'],skill_pool:['hero_1_skill_1']},
      equipped_items:[],element_profile:{affinities:{},levels:{}},law_state:{},meridian_progress:{},
      attributes:{hp:10000,atk:1000,def:100},skill_levels:{hero_1_skill_1:1},
      meridian_snapshot:{},than_luan_snapshot:{},combat_power_rules:{version:1},
      element_combat_rules:{version:1},combat_speed_rules:{version:1}};
    const admitBuilt=(request,payload)=>JSON.parse(sql(`SELECT public.thien_dao_admit_fight_built(
      '${userC}','s001',1,'season_1','hero_1','${request}',3,56961983,
      ${payload===null?'NULL':`'${JSON.stringify(payload)}'::jsonb`})`));
    assert.equal(admitBuilt('request_c000_bad',null).reason,'COMBAT_BUILD_UNAVAILABLE');
    assert.equal(admitBuilt('request_c000_bad2',{...build,attributes:{hp:0,atk:1000}}).reason,'COMBAT_BUILD_UNAVAILABLE');
    const staleBuild=admitBuilt('request_c000_stale',{...build,hero_state:{...build.hero_state,level:98}});
    assert.equal(staleBuild.reason,'COMBAT_BUILD_UNAVAILABLE');
    assert.equal(staleBuild.field,'hero_state');
    assert.equal(sql(`SELECT count(*) FROM public.thien_dao_weekly_attempts WHERE character_id='${userC}' AND server_id='s001'`),'0');
    const builtFight=admitBuilt('request_c000',build);
    assert.equal(builtFight.success,true,JSON.stringify(builtFight));
    const settlementWindow=JSON.parse(sql(`SELECT json_build_object(
      'seconds',extract(epoch FROM expires_at-started_at),
      'expires_at_ms',floor(extract(epoch FROM expires_at)*1000)::bigint)
      FROM log_economy.thien_dao_fight WHERE fight_id='${builtFight.fight_id}'`));
    assert.equal(Number(settlementWindow.seconds),210);
    assert.equal(builtFight.expires_at_ms,Number(settlementWindow.expires_at_ms));
    assert.deepEqual(builtFight.snapshot.arena_build.attributes,build.attributes);
    const replayedBuilt=admitBuilt('request_c000',null);
    assert.deepEqual(replayedBuilt.snapshot,builtFight.snapshot);
    assert.equal(replayedBuilt.expires_at_ms,builtFight.expires_at_ms);
    sql(`UPDATE log_economy.thien_dao_fight SET started_at=clock_timestamp()-interval '180 seconds',
      expires_at=clock_timestamp()+interval '30 seconds' WHERE fight_id='${builtFight.fight_id}'`);
    const graceFinish=JSON.parse(sql(commitSql(builtFight.fight_id,userC,0,0,'rejected')));
    assert.equal(graceFinish.verdict,'rejected');
    assert.ok(!graceFinish.reason_codes.includes('FIGHT_EXPIRED'));
    const rejectedFight = admit(userC, 'hero_1', 'request_c001', 3);
    assert.equal(rejectedFight.success, true);
    const rejected = JSON.parse(sql(commitSql(rejectedFight.fight_id, userC, 1000000, 0, 'rejected')));
    assert.equal(rejected.verdict, 'rejected');
    assert.equal(rejected.applied_global_damage, '0');
    assert.equal(sql("SELECT hp FROM public.thien_dao_boss_instances WHERE server_id='s001'"), '100000000');
    const flaggedFight = admit(userC, 'hero_1', 'request_c002', 3);
    const flagged = JSON.parse(sql(commitSql(flaggedFight.fight_id, userC, 1000000, 0, 'flagged')));
    assert.equal(flagged.verdict, 'flagged');
    assert.equal(flagged.applied_global_damage, '0');
    const reviewRevision=Number(sql("SELECT revision FROM public.game_servers WHERE server_id='s001'"));
    const rejectReview=(rid,rev,reason='Manual evidence review')=>JSON.parse(sql(`SELECT public.thien_dao_admin_reject_report(
      '${userA}','s001',1,'season_1','${flaggedFight.fight_id}',${rev},'${rid}','${reason}')`));
    assert.equal(rejectReview('review_stale_001',reviewRevision+1).reason,'REVISION_MISMATCH');
    const review=rejectReview('review_reject_001',reviewRevision);
    assert.equal(review.decision,'rejected');
    assert.equal(rejectReview('review_reject_001',reviewRevision).replayed,true);
    assert.equal(rejectReview('review_reject_001',reviewRevision,'Different reason').reason,'REQUEST_ID_CONFLICT');
    assert.equal(rejectReview('review_second_001',reviewRevision+1).reason,'REVIEW_ALREADY_DECIDED');
    assert.equal(sql(`SELECT verdict||':'||applied_global_damage FROM log_economy.thien_dao_damage_receipt WHERE fight_id='${flaggedFight.fight_id}'`),'flagged:0');
    assert.equal(sql("SELECT count(*) FROM log_economy.admin_audit_fixture WHERE action='thien_dao_reject_report'"),'1');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_damage_receipt r JOIN log_economy.thien_dao_fight f USING(fight_id) WHERE f.server_id='s001' AND r.verdict IN ('rejected','flagged')"), '3');

    const aFinal = admit(userA, 'hero_1', 'request_0008', 7);
    assert.equal(aFinal.success, true);
    sql("UPDATE public.thien_dao_boss_instances SET regen_hp_per_second=0 WHERE server_id='s001'");
    sql("UPDATE public.game_content_configs SET payload=jsonb_set(payload,'{pass_benefits,exp_multiplier_bps}','25000'::jsonb) WHERE id='thien_dao'");
    const bFight = concurrent.find((row) => row.success).fight_id;
    const settlements = await Promise.all([
      [aFinal.fight_id, userA], [bFight, userB],
    ].map(([fightId, user]) => asyncRun(['exec', container, 'psql', '-v', 'ON_ERROR_STOP=1',
      '-At', '-U', 'postgres', '-c', commitSql(fightId, user, 75000000, 75000000)]).then(JSON.parse)));
    assert.equal(settlements.filter((row) => row.finisher).length, 1);
    assert.equal(settlements.reduce((sum, row) => sum + Number(row.applied_global_damage), 0), 100000000);
    assert.equal(sql("SELECT status||':'||hp FROM public.thien_dao_boss_instances WHERE server_id='s001'"), 'passed:0');
    assert.equal(sql("SELECT exp_multiplier_bps||':'||level_cap FROM public.game_servers WHERE server_id='s001'"), '15000:200');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_pass_mail_awards WHERE server_id='s001' AND generation=1 AND season_id='season_1'"),'3');
    assert.equal(sql(`SELECT reward_exp||':'||reward_gold||':'||reward_gems FROM log_economy.thien_dao_pass_mail_awards
      WHERE server_id='s001' AND user_id='${userA}'`),'56392363:990000:990');
    const benefit=(rid,revision,bps,server='s001')=>JSON.parse(sql(`SELECT public.thien_dao_admin_set_exp_benefit(
      '${userA}','${server}',1,'season_1',${revision},'${rid}','Balance season benefit',${bps})`));
    const benefitRevision=Number(sql("SELECT revision FROM public.game_servers WHERE server_id='s001'"));
    assert.equal(benefit('benefit_prepass_001',Number(sql("SELECT revision FROM public.game_servers WHERE server_id='s002'")),20000,'s002').reason,'BOSS_NOT_PASSED');
    assert.equal(benefit('benefit_stale_001',benefitRevision-1,20000).reason,'REVISION_MISMATCH');
    const changedBenefit=benefit('benefit_change_001',benefitRevision,20000);
    assert.equal(changedBenefit.success,true,JSON.stringify(changedBenefit));
    assert.equal(changedBenefit.after_revision,String(benefitRevision+1));
    assert.equal(benefit('benefit_change_001',benefitRevision,20000).replayed,true);
    assert.equal(benefit('benefit_change_001',benefitRevision,21000).reason,'REQUEST_ID_CONFLICT');
    assert.equal(sql("SELECT exp_multiplier_bps||':'||level_cap FROM public.game_servers WHERE server_id='s001'"),'20000:200');
    assert.equal(sql("SELECT count(*) FROM log_economy.admin_audit_fixture WHERE action='thien_dao_set_exp_benefit'"),'1');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND event_type='boss_passed'"), '1');
    const bReceipt = settlements[[aFinal.fight_id, bFight].indexOf(bFight)];
    assert.deepEqual(JSON.parse(sql(commitSql(bFight, userB, 75000000, 75000000))), bReceipt);
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_pass_mail_awards WHERE server_id='s001' AND generation=1 AND season_id='season_1'"),'3');
    assert.equal(sql("SELECT exp_multiplier_bps FROM public.game_servers WHERE server_id='s002'"),'10000');
    assert.throws(() => sql(commitSql(bFight, userB, 75000001, 75000001)), /BOSS_REPORT_CONFLICT/);
    sql(`UPDATE log_economy.thien_dao_damage_receipt SET report='{"result":"win","claimed_damage":75000000}'::jsonb WHERE fight_id='${bFight}' AND sequence=1`);
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_announcement_outbox WHERE fight_id='${bFight}' AND event_type='thien_dao_challenge_won'`), '1');
    sql(`UPDATE log_economy.thien_dao_damage_receipt SET report=report WHERE fight_id='${bFight}' AND sequence=1`);
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_announcement_outbox WHERE fight_id='${bFight}' AND event_type='thien_dao_challenge_won'`), '1');
    const announcementLease='00000000-0000-0000-0000-000000000335';
    assert(Number(sql(`SELECT count(*) FROM log_economy.thien_dao_announcement_claim('${announcementLease}',50)`))>0);
    const leasedEvent=sql(`SELECT event_id FROM log_economy.thien_dao_announcement_outbox WHERE lease_id='${announcementLease}' ORDER BY created_at LIMIT 1`);
    assert.equal(sql(`SELECT log_economy.thien_dao_announcement_ack('${announcementLease}','${leasedEvent}')`),'t');
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_announcement_outbox WHERE event_id='${leasedEvent}' AND dispatched_at IS NOT NULL`),'1');
    assert.equal(admit(userB, 'hero_1', 'request_b003', 3).reason, 'BOSS_NOT_ACTIVE');
    assert.equal(admit(userB, 'hero_1', winningRequest, 3).replayed, true);
    const tokenA = '00000000-0000-0000-0000-0000000000a1';
    const tokenB = '00000000-0000-0000-0000-0000000000b2';
    const claimed = sql(`SELECT log_economy.thien_dao_stream_claim('${tokenA}',20)`)
      .split('\n').filter(Boolean).map(JSON.parse);
    const s002 = claimed.find((row) => row.server_id === 's002');
    assert.ok(s002, 's002 outbox scope claimed');
    assert.equal(s002.hp_version, '4');
    assert.equal(s002.payload.status, 'active');
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_stream_claim('${tokenB}',20) x
      WHERE x->>'server_id'='s002'`), '0');
    const ackItem = JSON.stringify([{server_id:'s002',generation:1,season_id:'season_1',hp_version:'4'}]);
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokenB}','${ackItem}'::jsonb)`), '0');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s002' AND dispatched_at IS NOT NULL"), '0');
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokenA}','${ackItem}'::jsonb)`), '1');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s002' AND dispatched_at IS NOT NULL"), '3');
    assert.equal(sql("SELECT has_pending::text||':'||last_sent_version FROM log_economy.thien_dao_stream_delivery WHERE server_id='s002'"), 'false:4');
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokenA}','${ackItem}'::jsonb)`), '0');
    assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s002' AND attempts=1"), '1');
    sql("UPDATE public.thien_dao_boss_instances SET hp_version=5 WHERE server_id='s002'");
    sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
      VALUES('s002',1,'season_1',5,'boss_passed','{"hp":"0","status":"passed"}'::jsonb)`);
    assert.equal(sql("SELECT has_pending FROM log_economy.thien_dao_stream_delivery WHERE server_id='s002'"), 't');
    const retryClaim = sql(`SELECT log_economy.thien_dao_stream_claim('${tokenA}',20)`)
      .split('\n').filter(Boolean).map(JSON.parse).find((row) => row.server_id === 's002');
    assert.equal(retryClaim.hp_version, '5');
    sql("UPDATE log_economy.thien_dao_stream_delivery SET lease_until=clock_timestamp()-interval '1 second' WHERE server_id='s002'");
    const takeover = sql(`SELECT log_economy.thien_dao_stream_claim('${tokenB}',20)`)
      .split('\n').filter(Boolean).map(JSON.parse).find((row) => row.server_id === 's002');
    assert.equal(takeover.hp_version, '5');
    const ackFive = JSON.stringify([{server_id:'s002',generation:1,season_id:'season_1',hp_version:'5'}]);
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokenA}','${ackFive}'::jsonb)`), '0');
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokenB}','${ackFive}'::jsonb)`), '1');
    assert.equal(sql("SELECT attempts||':'||(dispatched_at IS NOT NULL)::text FROM log_economy.thien_dao_outbox WHERE server_id='s002' AND hp_version=5"), '2:true');
    sql("UPDATE public.thien_dao_boss_instances SET hp_version=6 WHERE server_id='s002'");
    sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
      VALUES('s002',1,'season_1',6,'hp_changed','{"hp":"0","status":"passed"}'::jsonb)`);
    const tokens=['00000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-0000000000d4'];
    const competing=await Promise.all(tokens.map((token)=>
      asyncRun(['exec',container,'psql','-v','ON_ERROR_STOP=1','-At','-U','postgres',
        '-c',`SELECT log_economy.thien_dao_stream_claim('${token}',20)`])
        .then((output)=>output.split('\n').filter(Boolean).map(JSON.parse))));
    const winners=competing.map((rows,index)=>rows.some((row)=>row.server_id==='s002')?index:-1)
      .filter((index)=>index>=0);
    assert.equal(winners.length,1,'simultaneous workers must claim s002 once');
    const ackSix=JSON.stringify([{server_id:'s002',generation:1,season_id:'season_1',hp_version:'6'}]);
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokens[1-winners[0]]}','${ackSix}'::jsonb)`),'0');
    assert.equal(sql(`SELECT log_economy.thien_dao_stream_ack('${tokens[winners[0]]}','${ackSix}'::jsonb)`),'1');
    const raceFight = (request) => sql(`INSERT INTO log_economy.thien_dao_fight
      (fight_id,server_id,generation,season_id,character_id,week_start_ms,request_id,
       request_hash,config_version,snapshot,started_at,expires_at)
      SELECT gen_random_uuid(),server_id,generation,season_id,character_id,week_start_ms,
        '${request}',request_hash,config_version,snapshot,clock_timestamp(),
        clock_timestamp()+interval '3 minutes'
      FROM log_economy.thien_dao_fight WHERE fight_id='${first.fight_id}' RETURNING fight_id`).split('\n')[0];
    const held = async (key) => {
      for(let i=0;i<40;i++){
        if(sql(`SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=${key} AND granted`)==='1')return;
        await new Promise((resolve)=>setTimeout(resolve,50));
      }
      throw Error(`Race lock ${key} was not observed`);
    };
    const raceReport=`'{"result":"loss","claimed_damage":0,"input_trace":[]}'::jsonb`;
    const castFirst=raceFight('race_cast_first_001');
    const castTxn=asyncRun(['exec',container,'psql','-v','ON_ERROR_STOP=1','-At','-U','postgres','-c',
      `BEGIN; SELECT 1 FROM log_economy.thien_dao_fight
       WHERE fight_id='${castFirst}' FOR UPDATE; SELECT pg_advisory_xact_lock(32901); SELECT pg_sleep(2);
       SELECT public.thien_dao_cast_talisman('${castFirst}','${userA}','s001',1,1,'talisman_skill'); COMMIT;`]);
    await held(32901);
    const finishAfterCast=asyncRun(['exec',container,'psql','-v','ON_ERROR_STOP=1','-At','-U','postgres','-c',
      `SELECT public.thien_dao_commit_with_evidence('${castFirst}','${userA}',${raceReport},
       'rejected',0,ARRAY['ZERO_DAMAGE']);`]).then(()=>null,(error)=>String(error));
    assert.match(await castTxn,/"success": true/);
    assert.match(await finishAfterCast,/BOSS_TALISMAN_LEDGER_CONFLICT/);
    assert.equal(sql(`SELECT status FROM log_economy.thien_dao_fight WHERE fight_id='${castFirst}'`),'started');
    sql(`UPDATE log_economy.thien_dao_fight SET status='expired',expires_at=clock_timestamp()-interval '1 second'
      WHERE fight_id='${castFirst}'`);
    const finishFirst=raceFight('race_finish_first_001');
    const finishTxn=asyncRun(['exec',container,'psql','-v','ON_ERROR_STOP=1','-At','-U','postgres','-c',
      `BEGIN; SELECT 1 FROM log_economy.thien_dao_fight
       WHERE fight_id='${finishFirst}' FOR UPDATE; SELECT pg_advisory_xact_lock(32902); SELECT pg_sleep(2);
       SELECT public.thien_dao_commit_with_evidence('${finishFirst}','${userA}',${raceReport},
       'rejected',0,ARRAY['ZERO_DAMAGE']); COMMIT;`]);
    await held(32902);
    const castAfterFinish=asyncRun(['exec',container,'psql','-v','ON_ERROR_STOP=1','-At','-U','postgres','-c',
      `SELECT public.thien_dao_cast_talisman('${finishFirst}','${userA}','s001',1,1,'talisman_skill')`]);
    assert.match(await finishTxn,/"success": true/);
    assert.equal(JSON.parse(await castAfterFinish).reason,'FIGHT_CLOSED');
    assert.equal(sql(`SELECT count(*) FROM log_economy.thien_dao_talisman_cast WHERE fight_id='${finishFirst}'`),'0');
    console.log('PASS C308 PostgreSQL: migrations, gate, quota/VIP, cast/finish overlap, concurrent final hit, pass benefits, retries');
  } finally {
    try { run(['stop', container]); } catch (_) { /* Preserve the test error. */ }
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
