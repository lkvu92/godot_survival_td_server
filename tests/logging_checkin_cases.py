"""Check-in marker/asset/receipt atomicity in the runner's disposable database."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import time


def run_checkin_cases(sql):
    checks = []
    def literal(value):
        return "'" + json.dumps(value, separators=(',', ':')).replace("'", "''") + "'::jsonb"
    clock = json.loads(sql("SELECT jsonb_build_object('start',floor((extract(epoch FROM clock_timestamp())*1000+25200000)/86400000)*86400000-25200000,"
                           "'today',to_char((clock_timestamp() AT TIME ZONE 'UTC')+interval '7 hours','YYYY-MM-DD'))").stdout)
    def setup(index, scope='legacy'):
        owner = '00000000-0000-0000-0000-%012d' % (9640+index)
        prefix = '' if scope == 'legacy' else scope+':'
        profile = dict(resources=dict(gold=100, gems=100), stamina=10, level=2, exp=0)
        sql("INSERT INTO public.storage VALUES('player_profiles','%smain','%s',%s,'p1',0,0,now(),now()),"
            "('player_inventory','%sitems','%s','{\"items\":[]}','i1',0,0,now(),now())" % (prefix, owner, literal(profile), prefix, owner))
        sql("SELECT log_economy.import_profile_resources('%s','%s','%smain','p1')" % (owner, scope, prefix))
        return owner, prefix
    def plan(owner, scope='legacy', request='claim_1', day=1, start=None, prior=None, legacy=False, mode='free'):
        start = clock['start'] if start is None else start
        value = dict(campaign_id='fixture_checkin', started_at_ms=start, claimed_days=(prior or [])+[day],
                     last_claim_date=clock['today'], last_free_claim_date=clock['today'] if mode == 'free' else '')
        response = dict(success=True, day=day, campaign_id='fixture_checkin', claim_mode=mode, gem_cost=0 if mode == 'free' else 50)
        profile = dict(resources=dict(gold=107, gems=100 if mode == 'free' else 50), stamina=13, level=2, exp=0)
        return dict(owner=owner, scope=scope, request=request, command=dict(campaign_id='fixture_checkin', day=day), version='p1',
                    profile=profile, response=response, extras=[dict(collection='player_inventory', expected_version='i1', value=dict(items=[dict(item_id='crystal', quantity=2)]))],
                    claim=dict(collection='player_daily_checkin', key='campaign_fixture_checkin', expected_version='*', value=value),
                    window=dict(starts_at_ms=start, ends_at_ms=start+30*86400000, duration_days=30, legacy_migration=legacy))
    def call(p):
        return "SELECT log_economy.commit_checkin_operation('%s','%s','%s',%s,'%s',%s,%s,%s,%s,%s)" % (
            p['owner'], p['scope'], p['request'], literal(p['command']), p['version'], literal(p['profile']), literal(p['response']),
            literal(p['extras']), literal(p['claim']), literal(p['window']))
    owner, _ = setup(1)
    p = plan(owner)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(call(p)).stdout.strip(), range(16)))
    assert len(set(results)) == 1 and json.loads(results[0]) == p['response']
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE l.user_id='%s' AND o.source='checkin_claim'" % owner).stdout.strip() == '3'
    assert sql("SELECT value->'claimed_days' FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin'" % owner).stdout.strip() == '[1]'
    summary = json.loads(sql("SELECT result FROM log_economy.resource_operation WHERE user_id='%s' AND source='checkin_claim'" % owner).stdout)
    assert summary['day'] == 1 and summary['campaign_id'] == 'fixture_checkin' and summary['claim_mode'] == 'free'
    assert 'profile' not in summary and len(summary) < 20
    checks.append('checkin_16_identical_requests_one_marker_assets_ledger_and_receipt')
    changed = copy.deepcopy(p); changed['command']['day'] = 2
    assert 'OPERATION_CONFLICT' in sql(call(changed), success=False).stderr
    replay = copy.deepcopy(p); replay.update(version='stale', profile={}, extras=[], claim={}, window={})
    assert sql(call(replay)).stdout.strip() == results[0]
    checks.append('checkin_receipt_precedes_config_calendar_version_and_payload_replanning')
    alias = copy.deepcopy(p); alias['request'] = 'new_id'
    alias['version'] = sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()
    alias['claim']['expected_version'] = sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin'" % owner).stdout.strip()
    assert 'CHECKIN_STATE_CONFLICT' in sql(call(alias), success=False).stderr
    checks.append('checkin_new_request_id_cannot_regrant_claimed_day')
    race_owner, _ = setup(2, 's004:g2')
    race = plan(race_owner, scope='s004:g2')
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda i: sql(call(dict(race, request='race_'+str(i))), success=False), range(2)))
    assert sum(o.returncode == 0 for o in outcomes) == 1
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin' AND key='s004:g2:campaign_fixture_checkin' AND read=1 AND write=0" % race_owner).stdout.strip() == '1'
    checks.append('checkin_distinct_request_race_one_grant_with_physical_scoped_marker')
    failed_owner, _ = setup(3)
    fault = plan(failed_owner)
    sql("ALTER TABLE public.storage ADD CONSTRAINT checkin_inventory_fault CHECK(user_id<>'%s' OR collection<>'player_inventory' OR jsonb_array_length(value->'items')=0)" % failed_owner)
    assert sql(call(fault), success=False).returncode != 0
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin'" % failed_owner).stdout.strip() == '0'
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % failed_owner).stdout.strip() == '100'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='checkin_claim'" % failed_owner).stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_type='currency' AND asset_id='gold'" % failed_owner).stdout.strip() == '100'
    sql('ALTER TABLE public.storage DROP CONSTRAINT checkin_inventory_fault')
    checks.append('checkin_late_inventory_failure_rolls_back_marker_profile_assets_ledger_receipt')
    for mutate in [lambda q: q['claim'].update(key='another'), lambda q: q['command'].update(day=True),
                   lambda q: q['claim']['value'].update(claimed_days=[1, 2]),
                   lambda q: q['claim']['value'].update(claimed_days=[1, 1]),
                   lambda q: q['window'].update(legacy_migration='true'),
                   lambda q: q['extras'].append(dict(collection='player_stage_runs', value={})),
                   lambda q: q.update(scope='missing_scope')]:
        bad = copy.deepcopy(fault); mutate(bad)
        assert sql(call(bad), success=False).returncode != 0
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin'" % failed_owner).stdout.strip() == '0'
    checks.append('checkin_invalid_key_append_types_bundle_and_scope_fail_without_writes')
    catch_owner, _ = setup(4)
    catch = plan(catch_owner, day=1, start=clock['start']-86400000, mode='catchup')
    assert json.loads(sql(call(catch)).stdout)['claim_mode'] == 'catchup'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gems'" % catch_owner).stdout.strip() == '50'
    checks.append('checkin_earliest_missed_catchup_debit_and_grants_are_atomic')
    skipped_owner, _ = setup(5)
    skipped = plan(skipped_owner, day=2, start=clock['start']-2*86400000, mode='catchup')
    assert 'CHECKIN_STATE_CONFLICT' in sql(call(skipped), success=False).stderr
    checks.append('checkin_cannot_skip_earliest_missed_day')
    legacy_owner, _ = setup(6)
    legacy = plan(legacy_owner, day=2, start=clock['start']-86400000+0.25, prior=[1], legacy=True)
    sql("INSERT INTO public.storage VALUES('player_daily_checkin','campaign','%s','{\"claimed_days\":[1]}','legacy1',1,0,now(),now())" % legacy_owner)
    assert json.loads(sql(call(legacy)).stdout)['day'] == 2
    assert sql("SELECT value->'claimed_days' FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin' AND key='campaign_fixture_checkin'" % legacy_owner).stdout.strip() == '[1, 2]'
    assert sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin' AND key='campaign'" % legacy_owner).stdout.strip() == 'legacy1'
    checks.append('checkin_legacy_copy_preserves_claims_and_fractional_account_start_without_rewriting_legacy')
    expired_owner, _ = setup(7)
    expired = plan(expired_owner); expired['window']['ends_at_ms'] = clock['start']-1
    assert sql(call(expired), success=False).returncode != 0
    checks.append('checkin_inactive_window_rejects_before_asset_mutation')
    timed_owner, _ = setup(8)
    timed = plan(timed_owner)
    timed['window']['ends_at_ms'] = float(sql('SELECT extract(epoch FROM clock_timestamp())*1000+3000').stdout)
    def wait_for(query):
        deadline = time.monotonic()+2
        while time.monotonic()<deadline:
            if sql(query).stdout.strip() == 't': return
            time.sleep(0.03)
        raise AssertionError('Expected live PostgreSQL check-in lock not observed')
    with ThreadPoolExecutor(max_workers=2) as pool:
        holder = pool.submit(sql, "BEGIN; SELECT key FROM public.storage WHERE user_id='%s' AND collection='player_profiles' FOR UPDATE; /* c277_checkin_holder */ SELECT pg_sleep(5); COMMIT" % timed_owner)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_checkin_holder */%%' AND wait_event='PgSleep')")
        waiter = pool.submit(sql, '/* c277_checkin_waiter */ '+call(timed), False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_checkin_waiter */%%' AND wait_event_type='Lock')")
        holder.result()
        assert 'CHECKIN_WINDOW_CHANGED' in waiter.result().stderr
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_daily_checkin'" % timed_owner).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='checkin_claim'" % timed_owner).stdout.strip() == '0'
    checks.append('checkin_clock_rechecks_after_observed_profile_lock_wait_and_rolls_back_full_transaction')
    return checks
