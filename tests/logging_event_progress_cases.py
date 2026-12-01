"""Source-operation/asset/event-progress atomicity in disposable PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import time


def run_event_progress_cases(sql):
    checks = []
    start = int(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)-1000').stdout.strip())

    def j(v):
        return "'"+json.dumps(v, separators=(',', ':')).replace("'", "''")+"'::jsonb"

    def plan(index, scope='legacy', existing=True):
        owner = '00000000-0000-0000-0000-%012d' % (967000+index)
        prefix = '' if scope == 'legacy' else scope+':'
        profile = dict(resources=dict(gold=100, gems=5), stamina=10, level=2, exp=0)
        sql("INSERT INTO public.storage VALUES('player_profiles','%smain','%s',%s,'p1',1,0,now(),now())" % (prefix, owner, j(profile)))
        sql("SELECT log_economy.import_profile_resources('%s','%s','%smain','p1')" % (owner, scope, prefix))
        key = 'source_event_v1_'+str(start)
        state = dict(event_id='source_event', version=1, occurrence_id=str(start), progress={'q1': 0, 'other': 4},
                     claimed={'old': {'vip': True}}, processed_receipts=['old'+str(i) for i in range(201)])
        if existing:
            sql("INSERT INTO public.storage VALUES('player_event_progress','%s','%s',%s,'e1',1,0,now(),now())" % (prefix+key, owner, j(state)))
        profile['resources']['gold'] = 90
        return dict(owner=owner, scope=scope, origin='talisman_action', request='source_1', command={'action': 'upgrade'},
                    version='p1', profile=profile, response={'success': True, 'level': 2}, extras=[],
                    plans=[dict(event_id='source_event', version=1, occurrence_id=str(start), key=key,
                                starts_at_ms=start, ends_at_ms=start+3600000,
                                changes=[dict(quest_id='q1', mode='add', amount=1, cap=2)])])

    def call(p, core=False):
        return "SELECT log_economy.%s('%s','%s','%s','%s',%s,'%s',%s,%s,%s%s)" % (
            'commit_profile_operation' if core else 'commit_profile_event_operation', p['owner'], p['scope'], p['origin'], p['request'],
            j(p['command']), p['version'], j(p['profile']), j(p['response']), j(p['extras']), '' if core else ','+j(p['plans']))

    def state(p):
        return json.loads(sql("SELECT value FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % p['owner']).stdout)

    def version(p):
        return sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % p['owner']).stdout.strip()

    p = plan(1)
    original = state(p)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(call(p)).stdout.strip(), range(16)))
    assert len(set(results)) == 1 and json.loads(results[0]) == p['response']
    after = state(p)
    assert after['progress'] == dict(q1=1, other=4) and after['claimed'] == original['claimed']
    assert after['processed_receipts'] == original['processed_receipts']
    summary = json.loads(sql("SELECT result FROM log_economy.resource_operation WHERE user_id='%s' AND source='talisman_action'" % p['owner']).stdout)
    proof = summary['event_progress']; assert proof['schema_version'] == 1 and proof['markers'] == proof['quests'] == 1
    assert len(proof['plan_sha256']) == 64 and 'plans' not in summary and 'profile' not in summary
    checks.append('source_progress_16_retries_one_debit_and_increment_with_compact_operation_proof_no_receipt_array_growth')
    replay = copy.deepcopy(p); replay.update(version='stale', profile={}, plans=None)
    assert sql(call(replay)).stdout.strip() == results[0]
    conflict = copy.deepcopy(p); conflict['command']['action'] = 'repair'
    assert 'OPERATION_CONFLICT' in sql(call(conflict), success=False).stderr
    checks.append('source_progress_receipt_precedes_plan_config_window_and_changed_intent_conflicts')
    second = copy.deepcopy(p); second.update(request='source_2', version=version(p)); second['profile']['resources']['gold'] = 80
    second['plans'][0]['changes'][0]['amount'] = 100
    assert json.loads(sql(call(second)).stdout)['success']
    assert state(p)['progress']['q1'] == 2
    third = copy.deepcopy(second); third.update(request='source_3', version=version(p)); third['profile']['resources']['gold'] = 70
    third['plans'][0]['changes'] = [dict(quest_id='other', mode='max', amount=3, cap=2), dict(quest_id='level', mode='max', amount=7, cap=5)]
    assert json.loads(sql(call(third)).stdout)['success']
    assert state(p)['progress'] == dict(q1=2, other=4, level=5)
    checks.append('source_progress_add_and_max_saturate_without_decreasing_legacy_values_above_target')
    race = plan(2, 's004:g2', False)
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda i: sql(call(dict(race, request='race_'+str(i))), success=False), range(2)))
    assert sum(v.returncode == 0 for v in outcomes) == 1
    assert state(race)['progress'] == {'q1': 1}
    assert sql("SELECT key FROM public.storage WHERE user_id='%s' AND collection='player_event_progress' AND read=1 AND write=0" % race['owner']).stdout.strip().startswith('s004:g2:')
    checks.append('source_progress_distinct_ids_race_creates_one_scoped_marker_and_only_committed_source_increment')
    fault = plan(3); before = state(fault)
    sql("ALTER TABLE public.storage ADD CONSTRAINT event_source_profile_fault CHECK(user_id<>'%s' OR collection<>'player_profiles' OR (value->'resources'->>'gold')::int>=100)" % fault['owner'])
    assert sql(call(fault), success=False).returncode != 0
    assert state(fault) == before and version(fault) == 'p1'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='talisman_action'" % fault['owner']).stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % fault['owner']).stdout.strip() == '100'
    sql('ALTER TABLE public.storage DROP CONSTRAINT event_source_profile_fault')
    assert json.loads(sql(call(fault)).stdout)['success']
    checks.append('source_progress_late_profile_failure_rolls_back_marker_balance_ledger_and_receipt_then_same_id_succeeds')
    bad = plan(4)
    mutations = [lambda q: q['plans'].append(copy.deepcopy(q['plans'][0])),
                 lambda q: q['plans'][0].update(key='alias'),
                 lambda q: q['plans'][0]['changes'][0].update(amount=True),
                 lambda q: q['plans'][0]['changes'][0].update(cap=0),
                 lambda q: q['plans'][0]['changes'][0].update(mode='replace'),
                 lambda q: q['plans'][0]['changes'].append(copy.deepcopy(q['plans'][0]['changes'][0])),
                 lambda q: q['plans'][0].update(version=1.5),
                 lambda q: q['plans'][0].update(starts_at_ms=start-1),
                 lambda q: q.update(version='wrong'),
                 lambda q: q.update(origin='event_claim'),
                 lambda q: q.update(scope='missing_scope'),
                 lambda q: q.update(plans=[q['plans'][0]]*65)]
    before = state(bad)
    for mutate in mutations:
        invalid = copy.deepcopy(bad); mutate(invalid)
        assert sql(call(invalid), success=False).returncode != 0
    assert state(bad) == before and version(bad) == 'p1'
    checks.append('source_progress_invalid_plan_changes_duplicates_limits_scope_and_stale_profile_leave_no_partial_progress')
    pre = plan(5)
    assert json.loads(sql(call(pre, core=True)).stdout)['success']
    assert json.loads(sql(call(dict(pre, plans=None))).stdout)['success']
    assert state(pre)['progress']['q1'] == 0
    assert sql("SELECT result ? 'event_progress' FROM log_economy.resource_operation WHERE user_id='%s' AND source='talisman_action'" % pre['owner']).stdout.strip() == 'f'
    checks.append('source_progress_pre_cutover_receipt_replays_without_inventing_entitlement_or_new_proof')
    empty = plan(6); empty['plans'] = []
    assert json.loads(sql(call(empty)).stdout)['success']
    assert state(empty)['progress']['q1'] == 0
    checks.append('source_progress_empty_matching_plan_keeps_business_response_and_marker_unchanged')
    observed = plan(9)
    observed['plans'][0]['changes'][0]['amount'] = 0
    observed['response'] = dict(success=False, attempted=True, consumed=True)
    before_observed = state(observed)
    assert json.loads(sql(call(observed)).stdout) == observed['response']
    assert state(observed) == before_observed and version(observed) != 'p1'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % observed['owner']).stdout.strip() == '90'
    checks.append('source_progress_zero_observation_commits_failed_consumed_outcome_without_counter_or_claim_change')
    malformed = plan(7)
    sql("UPDATE public.storage SET value=jsonb_set(value,'{progress,q1}','\"invalid\"') WHERE user_id='%s' AND collection='player_event_progress'" % malformed['owner'])
    assert 'EVENT_PROGRESS_CONFLICT' in sql(call(malformed), success=False).stderr
    assert version(malformed) == 'p1'
    checks.append('source_progress_malformed_legacy_counter_fails_closed_without_reset')
    timed = plan(8)
    with ThreadPoolExecutor(max_workers=2) as pool:
        lock = pool.submit(sql, "BEGIN; SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles' FOR UPDATE; /* c277_source_holder:%s */ SELECT pg_sleep(6); COMMIT" % (timed['owner'], timed['owner']))
        deadline = time.monotonic()+3
        while time.monotonic()<deadline:
            if sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE '/* c277_source_holder:%s */%%'" % timed['owner']).stdout.strip() == '1':
                break
            time.sleep(.05)
        else:
            raise AssertionError('source profile holder not observed')
        timed['plans'][0]['ends_at_ms'] = int(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)+1800').stdout.strip())
        waiter = pool.submit(sql, call(timed), success=False)
        deadline = time.monotonic()+1.5
        while time.monotonic()<deadline:
            if sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT log_economy.commit_profile_event_operation%%' AND query LIKE '%%%s%%'" % timed['owner']).stdout.strip() == '1':
                break
            time.sleep(.05)
        else:
            raise AssertionError('source profile-lock wait not observed')
        lock.result(); result = waiter.result()
    assert 'EVENT_WINDOW_CHANGED' in result.stderr
    assert version(timed) == 'p1' and state(timed)['progress']['q1'] == 0
    checks.append('source_progress_expiry_after_observed_asset_lock_wait_rolls_back_source_and_progress')
    return checks
