"""Atomic event-claim primitive proofs on the runner's disposable PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import time


def run_event_cases(sql):
    checks = []

    def j(value):
        return "'" + json.dumps(value, separators=(',', ':')).replace("'", "''") + "'::jsonb"

    start = int(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)-1000').stdout.strip())

    def setup(index, scope='legacy'):
        owner = '00000000-0000-0000-0000-%012d' % (96500+index)
        prefix = '' if scope == 'legacy' else scope+':'
        profile = dict(resources=dict(gold=100, gems=100), stamina=10, level=2, exp=0)
        sql("INSERT INTO public.storage VALUES('player_profiles','%smain','%s',%s,'p1',0,0,now(),now()),"
            "('player_inventory','%sitems','%s','{\"items\":[]}','i1',0,0,now(),now())" % (prefix, owner, j(profile), prefix, owner))
        sql("SELECT log_economy.import_profile_resources('%s','%s','%smain','p1')" % (owner, scope, prefix))
        state = dict(event_id='fixture_event', version=1, occurrence_id=str(start),
                     progress={'q1': 10, 'q2': 4}, claimed={'old': {'normal': True}}, processed_receipts=['stage:r1'])
        key = 'fixture_event_v1_'+str(start)
        return owner, prefix, state, key

    def plan(index, scope='legacy', existing=True):
        owner, prefix, state, key = setup(index, scope)
        if existing:
            sql("INSERT INTO public.storage VALUES('player_event_progress','%s','%s',%s,'e1',1,0,now(),now())" % (prefix+key, owner, j(state)))
        else:
            state.update(progress={}, claimed={}, processed_receipts=[])
        state['claimed']['q1'] = {'normal': True}
        return dict(owner=owner, scope=scope, request='event_1',
                    command=dict(event_id='fixture_event', version=1, occurrence_id=str(start), quest_id='q1', track='normal'),
                    version='p1', profile=dict(resources=dict(gold=107, gems=100), stamina=13, level=2, exp=0),
                    response=dict(success=True, event_id='fixture_event', event_version=1, occurrence_id=str(start), quest_id='q1', track='normal'),
                    extras=[dict(collection='player_inventory', expected_version='i1', value=dict(items=[dict(item_id='crystal', quantity=2)]))],
                    marker=dict(collection='player_event_progress', key=key, expected_version='e1' if existing else '*', value=state),
                    window=dict(starts_at_ms=start, ends_at_ms=start+3600000))

    def call(p):
        return "SELECT log_economy.commit_event_operation('%s','%s','%s',%s,'%s',%s,%s,%s,%s,%s)" % (
            p['owner'], p['scope'], p['request'], j(p['command']), p['version'], j(p['profile']), j(p['response']),
            j(p['extras']), j(p['marker']), j(p['window']))

    def marker_version(p):
        return sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % p['owner']).stdout.strip()

    p = plan(1)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(call(p)).stdout.strip(), range(16)))
    assert len(set(results)) == 1 and json.loads(results[0]) == p['response']
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE l.user_id='%s' AND o.source='event_claim'" % p['owner']).stdout.strip() == '3'
    state = json.loads(sql("SELECT value FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % p['owner']).stdout)
    assert state == p['marker']['value'] and state['progress'] == {'q1': 10, 'q2': 4}
    summary = json.loads(sql("SELECT result FROM log_economy.resource_operation WHERE user_id='%s' AND source='event_claim'" % p['owner']).stdout)
    assert all(summary[k] == p['response'][k] for k in ['event_id', 'event_version', 'occurrence_id', 'quest_id', 'track'])
    assert 'profile' not in summary and len(summary) < 20
    checks.append('event_16_retries_one_marker_grant_ledger_receipt_preserving_progress_and_other_claims')
    changed = copy.deepcopy(p); changed['command']['track'] = 'vip'
    assert 'OPERATION_CONFLICT' in sql(call(changed), success=False).stderr
    replay = copy.deepcopy(p); replay.update(version='stale', profile={}, response={}, extras=[], marker={}, window={})
    assert sql(call(replay)).stdout.strip() == results[0]
    checks.append('event_replay_precedes_stale_plan_window_and_changed_command_conflicts')
    alias = copy.deepcopy(p); alias['request'] = 'new_id'; alias['marker']['expected_version'] = marker_version(p)
    assert 'EVENT_STATE_CONFLICT' in sql(call(alias), success=False).stderr
    alias['command']['track'] = 'vip'; alias['response']['track'] = 'vip'
    alias['marker']['value']['claimed']['q1'] = {'normal': True, 'vip': True}
    assert 'EVENT_STATE_CONFLICT' in sql(call(alias), success=False).stderr
    checks.append('event_new_ids_and_track_switch_cannot_regrant_same_natural_claim')
    for existing, idx in [(True, 2), (False, 3)]:
        race = plan(idx, 's004:g2', existing)
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(lambda i: sql(call(dict(race, request='race_'+str(i))), success=False), range(2)))
        assert sum(o.returncode == 0 for o in outcomes) == 1
        assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_event_progress' AND key LIKE 's004:g2:%%' AND read=1 AND write=0" % race['owner']).stdout.strip() == '1'
    checks.append('event_distinct_ids_race_serializes_existing_and_absent_scoped_markers')
    fault = plan(4)
    sql("ALTER TABLE public.storage ADD CONSTRAINT event_inventory_fault CHECK(user_id<>'%s' OR collection<>'player_inventory' OR jsonb_array_length(value->'items')=0)" % fault['owner'])
    assert sql(call(fault), success=False).returncode != 0
    assert marker_version(fault) == 'e1'
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % fault['owner']).stdout.strip() == '100'
    for table in ['resource_operation', 'resource_ledger', 'profile_command_receipt']:
        # Receipt ownership is represented by the operation key rather than a user column.
        if table == 'profile_command_receipt':
            query = "SELECT count(*) FROM log_economy.profile_command_receipt WHERE operation_id=log_economy.profile_command_key('%s','legacy','event_claim','event_1')" % fault['owner']
        elif table == 'resource_ledger':
            query = "SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE l.user_id='%s' AND o.source='event_claim'" % fault['owner']
        else:
            query = "SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='event_claim'" % fault['owner']
        assert sql(query).stdout.strip() == '0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT event_inventory_fault')
    assert json.loads(sql(call(fault)).stdout)['success']
    checks.append('event_late_asset_failure_rolls_back_marker_balance_ledger_receipt_then_same_id_succeeds')
    bad = plan(5)
    mutations = [lambda q: q['marker']['value']['progress'].update(q1=11),
                 lambda q: q['marker']['value']['claimed'].pop('old'),
                 lambda q: q['marker']['value']['processed_receipts'].append('invented'),
                 lambda q: q['marker']['value']['claimed'].update(q2={'normal': True}),
                 lambda q: q['marker']['value']['claimed'].update(q1={'normal': True, 'vip': True}),
                 lambda q: q['marker']['value'].update(event_id='other'),
                 lambda q: q['marker'].update(key='truncated_alias'),
                 lambda q: q['command'].update(version=True),
                 lambda q: q['command'].update(occurrence_id='0'+str(start)),
                 lambda q: q['command'].update(event_id='bad/name'),
                 lambda q: q['window'].update(starts_at_ms=start-1),
                 lambda q: q['window'].update(ends_at_ms=None),
                 lambda q: q['extras'].append(dict(collection='player_stage_runs', value={})),
                 lambda q: q.update(scope='missing_scope'),
                 lambda q: q['command'].update(track='vip')]
    for mutate in mutations:
        q = copy.deepcopy(bad); mutate(q)
        assert sql(call(q), success=False).returncode != 0
    assert marker_version(bad) == 'e1'
    checks.append('event_rejects_progress_receipt_other_quest_mutations_aliases_bad_types_scope_and_track_downgrade')
    vip = plan(6)
    vip['response']['track'] = 'vip'; vip['marker']['value']['claimed']['q1'] = {'vip': True}
    assert json.loads(sql(call(vip)).stdout)['track'] == 'vip'
    checks.append('event_server_can_select_vip_track_for_normal_request_without_double_claim')
    expired = plan(7); expired['window']['ends_at_ms'] = start+1
    assert 'EVENT_WINDOW_CHANGED' in sql(call(expired), success=False).stderr
    assert marker_version(expired) == 'e1'
    checks.append('event_expired_window_rejects_without_marker_mutation')
    timed = plan(8)
    with ThreadPoolExecutor(max_workers=2) as pool:
        lock = pool.submit(sql, "BEGIN; SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles' FOR UPDATE; /* c277_event_holder:%s */ SELECT pg_sleep(6); COMMIT" % (timed['owner'], timed['owner']))
        deadline = time.monotonic()+3
        while time.monotonic() < deadline:
            if sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE '/* c277_event_holder:%s */%%'" % timed['owner']).stdout.strip() == '1':
                break
            time.sleep(.05)
        else:
            raise AssertionError('profile lock fixture not observed')
        timed['window']['ends_at_ms'] = int(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)+1800').stdout.strip())
        pending = pool.submit(sql, call(timed), success=False)
        deadline = time.monotonic()+1.5
        while time.monotonic() < deadline:
            if sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT log_economy.commit_event_operation%%' AND query LIKE '%%%s%%'" % timed['owner']).stdout.strip() == '1':
                break
            time.sleep(.05)
        else:
            raise AssertionError('event profile-lock wait not observed')
        lock.result(); result = pending.result()
    assert 'EVENT_WINDOW_CHANGED' in result.stderr
    assert marker_version(timed) == 'e1'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='event_claim'" % timed['owner']).stdout.strip() == '0'
    checks.append('event_expiry_while_waiting_profile_lock_rolls_back_all_changes')
    permissions = sql("SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='log_economy.commit_event_operation(uuid,text,text,jsonb,text,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE'").stdout.strip()
    assert permissions == '0'
    checks.append('event_private_primitive_not_executable_by_public')
    return checks
