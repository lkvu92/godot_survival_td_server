"""Profile-backed settlement concurrency/fault tests on disposable PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import json
import uuid
import time
import copy


def run_match_settlement_cases(sql):
    def fixture(number,ttl=3600,boosts=None,policy_version=1):
        owner=str(uuid.UUID(int=6000+number)); run=str(uuid.UUID(int=7000+number))
        initial=dict(resources=dict(gold=100),stamina=20)
        if boosts is not None: initial['gameplay_boosts']=copy.deepcopy(boosts)
        sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','%s','profile-start',0,0,now(),now()),('player_heroes','states','%s','{\"heroes\":[]}','heroes-start',0,0,now(),now()),('player_inventory','items','%s','{\"items\":[]}','inventory-start',0,0,now(),now())" % (owner,json.dumps(initial),owner,owner))
        sql("SELECT log_economy.import_profile_resources('%s','legacy','main','profile-start')" % owner)
        profile=dict(resources=dict(gold=100),stamina=15,activity=dict(type='combat',activity_id=run))
        if boosts is not None: profile['gameplay_boosts']=copy.deepcopy(boosts)
        command=dict(stage_id='settlement-fixture',difficulty_id='normal')
        snapshot=dict(run_id=run,stamina_cost=5)
        if boosts is not None: snapshot.update(snapshot_version=3,settlement_inputs=dict(version=policy_version,boosts={key:boosts.get(key) for key in ['exp','gold']}))
        if boosts is not None and policy_version==2:snapshot['settlement_inputs'].update(stamina=dict(stamina_max=100,stamina_storage_max=200),roadmap=dict(version=1,arcs=[dict(id='arc_fixture',level_min=1,sort_order=1)],stages=[dict(id=command['stage_id'],arc_id='arc_fixture',sort_order=1)],levels=[dict(stage_id=command['stage_id'],level_id='normal',sort_order=1)]))
        active=dict(command,run_id=run,status='active')
        started=json.loads(sql("SELECT log_economy.start_profile_session('%s','legacy','start','%s','campaign','%s','fixture-v1',%s,'profile-start','%s','%s','*','%s')" % (
            owner,json.dumps(command),json.dumps(snapshot),ttl,json.dumps(profile),json.dumps(dict(success=True,run_id=run)),json.dumps(active))).stdout)
        projection=json.loads(sql("SELECT value FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout)
        version=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()
        run_version=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout.strip()
        extras=[dict(collection='player_stage_runs',expected_version=run_version,value=dict(projection,status='settled')),
                dict(collection='player_heroes',expected_version='heroes-start',value=dict(heroes=[dict(hero_id='hero-fixture',owned=True)])),
                dict(collection='player_inventory',expected_version='inventory-start',value=dict(items=[dict(item_id='item-fixture',quantity=2)]))]
        profile.pop('activity'); profile['resources']['gold']=110
        result=dict(owner=owner,match=started['match_session_id'],profile=profile,version=version,extras=extras)
        if boosts is not None:
            now=float(sql('SELECT extract(epoch FROM clock_timestamp())*1000').stdout)
            result['boost_multipliers']={key:(boosts[key]['multiplier'] if boosts.get(key) and boosts[key]['expires_at_ms']>now else 1) for key in ['exp','gold']}
        return result

    def settle(f,decision='accepted',report=None,profile=None,extras=None):
        response=dict(success=decision!='rejected',loot=['fixture'],profile=dict(blob='x'*2048))
        if 'boost_multipliers' in f and decision!='rejected':response['gameplay_boosts']=f['boost_multipliers']
        return "SELECT log_economy.settle_profile_session('%s','%s','legacy','%s','%s','%s','%s','%s','%s')" % (
            f['match'],f['owner'],json.dumps(report if report is not None else dict(won=True)),decision,
            f['version'],json.dumps(profile if profile is not None else f['profile']),
            json.dumps(response),
            json.dumps(extras if extras is not None else f['extras']))

    def balance(f):
        return sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % f['owner']).stdout.strip()

    f=fixture(1)
    lookup="SELECT log_economy.profile_settlement_result('%s','%s','legacy','{\"won\":true}')" % (f['match'],f['owner'])
    assert sql(lookup).stdout.strip()==''
    sql("ALTER TABLE log_economy.match_session ADD CONSTRAINT fixture_terminal_failure CHECK(user_id<>'%s' OR status<>'settled')" % f['owner'])
    assert sql(settle(f),success=False).returncode!=0
    assert balance(f)=='100'
    assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'" % f['match']).stdout.strip()=='started'
    assert sql("SELECT value->>'status' FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % f['owner']).stdout.strip()=='active'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_settle'" % f['owner']).stdout.strip()=='0'
    assert sql("SELECT value->'heroes' FROM public.storage WHERE user_id='%s' AND collection='player_heroes'" % f['owner']).stdout.strip()=='[]'
    assert sql("SELECT value->'items' FROM public.storage WHERE user_id='%s' AND collection='player_inventory'" % f['owner']).stdout.strip()=='[]'
    sql('ALTER TABLE log_economy.match_session DROP CONSTRAINT fixture_terminal_failure')
    bad=json.loads(json.dumps(f['extras'])); bad[0]['value']['stage_id']='wrong-stage'
    assert 'INVALID_SETTLEMENT_BUNDLE' in sql(settle(f,extras=bad),success=False).stderr
    with ThreadPoolExecutor(max_workers=8) as pool:
        results=[json.loads(result.stdout) for result in pool.map(lambda _:sql(settle(f)),range(16))]
    assert all(result==results[0] for result in results) and balance(f)=='110'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='match_settle'" % f['owner']).stdout.strip()=='3'
    ledger_rules = sql("""
        SELECT o.source||':'||l.rule_version||':'||count(*)
        FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id)
        WHERE o.user_id='%s' AND o.source IN ('match_start','match_settle')
        GROUP BY o.source,l.rule_version ORDER BY o.source
    """ % f['owner']).stdout.splitlines()
    assert ledger_rules==['match_settle:fixture-v1:3','match_start:fixture-v1:1']
    assert json.loads(sql(lookup).stdout)==results[0]
    assert json.loads(sql(settle(f,decision='flagged',profile=dict(resources=dict(gold=9999)),extras=[])).stdout)==results[0]
    assert balance(f)=='110'
    assert 'MATCH_REPORT_CONFLICT' in sql(settle(f,report=dict(won=False)),success=False).stderr
    assert 'MATCH_NOT_FOUND' in sql(lookup.replace("'legacy'","'other-scope'"),success=False).stderr
    compact=json.loads(sql("SELECT result FROM log_economy.match_session WHERE match_id='%s'" % f['match']).stdout)
    assert set(compact)=={'format','operation_id','result_sha256'} and 'profile' not in compact
    sql("UPDATE log_economy.match_session SET result=jsonb_set(result,'{result_sha256}','\"bad\"') WHERE match_id='%s'" % f['match'])
    assert 'MATCH_SETTLEMENT_INCONSISTENT' in sql(lookup,success=False).stderr
    sql("UPDATE log_economy.match_session SET result='%s' WHERE match_id='%s'" % (json.dumps(compact),f['match']))

    rejected=fixture(2)
    assert 'REJECTED_REWARD' in sql(settle(rejected,decision='rejected'),success=False).stderr
    assert balance(rejected)=='100'
    assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'" % rejected['match']).stdout.strip()=='started'
    profile=dict(resources=dict(gold=100),stamina=15)
    result=json.loads(sql(settle(rejected,decision='rejected',profile=profile,extras=rejected['extras'][:1])).stdout)
    assert result['verdict']=='rejected' and result['success'] is False and balance(rejected)=='100'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='match_settle'" % rejected['owner']).stdout.strip()=='0'
    expired=fixture(3,ttl=1)
    sql('SELECT pg_sleep(1.1)')
    assert 'MATCH_EXPIRED' in sql(settle(expired),success=False).stderr and balance(expired)=='100'
    sql('SELECT count(*) FROM log_economy.expire_sessions(1000)')
    assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'" % expired['match']).stdout.strip()=='expired'
    assert 'MATCH_EXPIRED' in sql(settle(expired),success=False).stderr and balance(expired)=='100'
    def untouched(case):
        assert balance(case)=='100'
        assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'" % case['match']).stdout.strip()=='started'
        assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_settle'" % case['owner']).stdout.strip()=='0'
        assert sql("SELECT value->>'status' FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % case['owner']).stdout.strip()=='active'
        assert sql("SELECT value->'heroes' FROM public.storage WHERE user_id='%s' AND collection='player_heroes'" % case['owner']).stdout.strip()=='[]'
        assert sql("SELECT value->'items' FROM public.storage WHERE user_id='%s' AND collection='player_inventory'" % case['owner']).stdout.strip()=='[]'
    inactive=fixture(20,boosts={'exp':dict(multiplier=2,expires_at_ms=0)})
    stale=copy.deepcopy(inactive);stale['boost_multipliers']['exp']=2
    assert 'MATCH_BOOST_WINDOW_CHANGED' in sql(settle(stale),success=False).stderr;untouched(inactive)
    changed=copy.deepcopy(inactive['profile']);changed['gameplay_boosts']['exp']['multiplier']=3
    assert 'MATCH_BOOST_STATE_CONFLICT' in sql(settle(inactive,profile=changed),success=False).stderr;untouched(inactive)
    invalid=copy.deepcopy(inactive);invalid['boost_multipliers']['exp']=True
    assert 'INVALID_SETTLEMENT_BUNDLE' in sql(settle(invalid),success=False).stderr;untouched(inactive)
    inactive['profile']['resources']['gold']=105;inactive['extras'][2]['value']['items'][0]['quantity']=1
    assert json.loads(sql(settle(inactive)).stdout)['gameplay_boosts']['exp']==1 and balance(inactive)=='105'
    # Committed receipt must remain usable after its original boost expires.
    expiry=int(float(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)+10000').stdout))
    committed=fixture(21,boosts={'exp':dict(multiplier=1.5,expires_at_ms=expiry)})
    original=json.loads(sql(settle(committed)).stdout);assert original['gameplay_boosts']['exp']==1.5
    sql('SELECT pg_sleep(greatest(0,(%s-extract(epoch FROM clock_timestamp())*1000)/1000)+0.1)' % expiry)
    assert json.loads(sql(settle(committed,profile={},extras=[])).stdout)==original
    assert balance(committed)=='110'
    blocked=fixture(24,boosts={'exp':dict(multiplier=2,expires_at_ms=0)})
    sql("UPDATE public.storage SET value=jsonb_set(value,'{gameplay_boosts,exp,multiplier}','3'),version='boost-admin-change' WHERE user_id='%s' AND collection='player_profiles'" % blocked['owner'])
    blocked['version']='boost-admin-change';blocked['profile']['gameplay_boosts']['exp']['multiplier']=3
    assert 'MATCH_BOOST_STATE_CONFLICT' in sql(settle(blocked),success=False).stderr;untouched(blocked)
    assert sql("SELECT value#>>'{gameplay_boosts,exp,multiplier}' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % blocked['owner']).stdout.strip()=='3'
    close=fixture(25,boosts={'exp':dict(multiplier=2,expires_at_ms=0)})
    no_reward=copy.deepcopy(close['profile']);no_reward['resources']['gold']=100
    rejected_result=json.loads(sql(settle(close,decision='rejected',profile=no_reward,extras=close['extras'][:1])).stdout)
    assert rejected_result['verdict']=='rejected' and 'gameplay_boosts' not in rejected_result and balance(close)=='100'
    def wait_for(query):
        deadline=time.monotonic()+3
        while time.monotonic()<deadline:
            if sql(query).stdout.strip()=='t':return
            time.sleep(0.03)
        raise AssertionError('Expected live settlement lock was not observed')
    expiry=int(float(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)+6000').stdout))
    late=fixture(22,boosts={'exp':dict(multiplier=2,expires_at_ms=expiry)})
    with ThreadPoolExecutor(max_workers=2) as pool:
        holder=pool.submit(sql,"BEGIN;SELECT 1 FROM public.storage WHERE user_id='%s' AND collection='player_inventory' FOR UPDATE;/* c277_boost_holder */SELECT pg_sleep(8);COMMIT" % late['owner'])
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '%c277_boost_holder%' AND wait_event='PgSleep')")
        pending=pool.submit(sql,settle(late),False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '%%settle_profile_session%%' AND query LIKE '%%%s%%' AND wait_event_type='Lock')" % late['owner'])
        holder.result();outcome=pending.result()
    assert 'MATCH_BOOST_WINDOW_CHANGED' in outcome.stderr,outcome.stderr;untouched(late)
    late['boost_multipliers']['exp']=1;late['profile']['resources']['gold']=105
    assert json.loads(sql(settle(late)).stdout)['gameplay_boosts']['exp']==1 and balance(late)=='105'
    # Same wait race must not pay an expired legacy session either.
    late_session=fixture(23,ttl=6)
    with ThreadPoolExecutor(max_workers=2) as pool:
        holder=pool.submit(sql,"BEGIN;SELECT 1 FROM public.storage WHERE user_id='%s' AND collection='player_inventory' FOR UPDATE;/* c277_expiry_holder */SELECT pg_sleep(8);COMMIT" % late_session['owner'])
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '%c277_expiry_holder%' AND wait_event='PgSleep')")
        pending=pool.submit(sql,settle(late_session),False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '%%settle_profile_session%%' AND query LIKE '%%%s%%' AND wait_event_type='Lock')" % late_session['owner'])
        holder.result();outcome=pending.result()
    assert 'RUN_MISMATCH' in outcome.stderr,outcome.stderr;untouched(late_session)
    # Delay only after the core has applied assets/run, proving the final fence.
    final=fixture(26,ttl=6)
    sql("""CREATE FUNCTION log_economy.fixture_late_settle_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
     IF NEW.operation_id=log_economy.profile_command_key('%s','legacy','match_settle','%s') THEN
      IF (SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles') IS DISTINCT FROM '110'
       OR (SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id=NEW.operation_id)<>3
       THEN RAISE EXCEPTION 'FIXTURE_EXPECTED_ASSET_WRITES'; END IF;
      PERFORM pg_sleep(12);
     END IF;
     RETURN NEW;
    END $$;
    CREATE TRIGGER fixture_late_settle_receipt BEFORE INSERT ON log_economy.profile_command_receipt
    FOR EACH ROW EXECUTE FUNCTION log_economy.fixture_late_settle_receipt();""" % (final['owner'],final['match'],final['owner']))
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(sql,settle(final),False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '%%settle_profile_session%%' AND query LIKE '%%%s%%' AND wait_event='PgSleep')" % final['owner'])
        expire_target = "SELECT count(*) FROM log_economy.expire_sessions(1000) WHERE match_id='%s'" % final['match']
        sql("""SELECT pg_sleep(greatest(0, extract(epoch FROM expires_at-clock_timestamp()))+0.1)
            FROM log_economy.match_session WHERE match_id='%s'""" % final['match'])
        assert not pending.done(), 'Settlement released its lock before the expiry attempt'
        assert sql(expire_target).stdout.strip()=='0'
        assert not pending.done(), 'Expiry waited for the settlement lock instead of skipping it'
        outcome=pending.result()
    assert 'MATCH_EXPIRED' in outcome.stderr,outcome.stderr;untouched(final)
    assert sql(expire_target).stdout.strip()=='1'
    assert sql(expire_target).stdout.strip()=='0'
    assert 'MATCH_EXPIRED' in sql(settle(final),success=False).stderr
    assert balance(final)=='100'
    sql('DROP TRIGGER fixture_late_settle_receipt ON log_economy.profile_command_receipt;DROP FUNCTION log_economy.fixture_late_settle_receipt()')
    policy2=fixture(27,boosts={},policy_version=2)
    assert json.loads(sql(settle(policy2)).stdout)['gameplay_boosts']==dict(exp=1,gold=1) and balance(policy2)=='110'
    return ['v3_settlement_policy_v2_roadmap_remains_compatible_with_db_boost_fence',
            'match_start_and_settlement_entries_keep_frozen_rule_under_replay',
            'v3_boost_window_and_state_admission_reject_stale_or_invalid_plan_then_replan_once',
            'committed_boost_receipt_replays_after_expiry_without_readmitting_plan',
            'v3_rejected_settlement_needs_no_reward_multiplier_and_changed_profile_boost_cannot_be_rewound',
            'v3_boost_expiry_during_observed_inventory_lock_wait_rolls_back_all_assets_and_receipts',
            'legacy_session_expiry_during_observed_asset_lock_wait_rolls_back_all_assets_and_receipts',
            'final_session_expiry_after_observed_post_asset_receipt_delay_rolls_back_already_applied_assets',
            'expiry_worker_skips_locked_settlement_then_expires_once_after_rollback',
            'profile_settlement_lookup_before_reward_planning',
            'terminal_session_failure_rolls_back_profile_heroes_items_run_ledger_receipt',
            '16_concurrent_profile_settlements_one_multi_asset_reward',
            'settlement_report_scope_and_snapshot_binding_fail_closed',
            'compact_session_reference_detects_receipt_hash_tamper',
            'rejected_profile_settlement_rolls_back_assets_then_can_settle_without_reward',
            'profile_settlement_expiry_uses_real_db_time']
