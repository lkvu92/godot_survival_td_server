"""Element before/after journal, financial projection and event progress atomicity."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json


def run_element_cases(sql):
    checks = []
    start = int(sql('SELECT floor(extract(epoch FROM clock_timestamp())*1000)-1000').stdout.strip())

    def j(v):
        return "'"+json.dumps(v, separators=(',', ':')).replace("'", "''")+"'::jsonb"

    def plan(index, scope='legacy', success=True, charm=False):
        owner = '00000000-0000-0000-0000-%012d' % (968000+index)
        prefix = '' if scope == 'legacy' else scope+':'
        profile = dict(resources=dict(gold=100, gems=5), stamina=10, level=20, exp=0, elements=dict(metal=0, wood=2))
        inventory = dict(items=[dict(item_id='crystal', quantity=3), dict(item_id='element_enlightenment_charm', quantity=2)])
        sql("INSERT INTO public.storage VALUES('player_profiles','%smain','%s',%s,'p1',1,0,now(),now()),"
            "('player_inventory','%sitems','%s',%s,'i1',1,0,now(),now())" % (prefix, owner, j(profile), prefix, owner, j(inventory)))
        sql("SELECT log_economy.import_profile_resources('%s','%s','%smain','p1')" % (owner, scope, prefix))
        profile['resources']['gold'] = 90; profile['elements']['metal'] = 1 if success else 0
        inventory['items'][0]['quantity'] = 2; inventory['items'][1]['quantity'] = 1 if charm else 2
        response = dict(success=success, attempted=True, consumed=True, charm_consumed=charm, element='metal', previous_level=0,
                        new_level=1 if success else 0, profile=profile, inventory=inventory)
        return dict(owner=owner, scope=scope, request='element_1', command=dict(element='metal', use_charm=charm), version='p1', profile=profile,
                    response=response, extras=[dict(collection='player_inventory', expected_version='i1', value=inventory)],
                    plans=[dict(event_id='element_event', version=1, occurrence_id=str(start), key='element_event_v1_'+str(start),
                                starts_at_ms=start, ends_at_ms=start+3600000, changes=[dict(quest_id='root', mode='add', amount=1 if success else 0, cap=10)])])

    def call(p):
        return "SELECT log_economy.commit_profile_event_operation('%s','%s','upgrade_element','%s',%s,'%s',%s,%s,%s,%s)" % (
            p['owner'], p['scope'], p['request'], j(p['command']), p['version'], j(p['profile']), j(p['response']), j(p['extras']), j(p['plans']))

    p = plan(1)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(call(p)).stdout.strip(), range(16)))
    assert len(set(results)) == 1 and json.loads(results[0]) == p['response']
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='upgrade_element'" % p['owner']).stdout.strip() == '2'
    assert sql("SELECT value->'progress'->>'root' FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % p['owner']).stdout.strip() == '1'
    summary = json.loads(sql("SELECT result FROM log_economy.resource_operation WHERE user_id='%s' AND source='upgrade_element'" % p['owner']).stdout)
    assert all(summary[k] == p['response'][k] for k in ['element', 'previous_level', 'new_level', 'charm_consumed'])
    assert 'root' not in summary and 'inventory' not in summary and 'profile' not in summary
    checks.append('element_16_retries_one_gold_material_ledger_root_journal_receipt_and_progress_increment')
    replay = copy.deepcopy(p); replay.update(version='stale', profile={}, extras=[], plans=None)
    assert sql(call(replay)).stdout.strip() == results[0]
    changed = copy.deepcopy(p); changed['command']['use_charm'] = True
    assert 'OPERATION_CONFLICT' in sql(call(changed), success=False).stderr
    checks.append('element_receipt_before_catalog_plan_versions_and_changed_charm_conflict')
    failed = plan(2, 's004:g2', False, True)
    assert json.loads(sql(call(failed)).stdout) == failed['response']
    assert sql("SELECT value->'progress'->>'root' FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % failed['owner']).stdout.strip() == '0'
    assert sql("SELECT value->'elements'->>'metal' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % failed['owner']).stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='element_enlightenment_charm'" % failed['owner']).stdout.strip() == '1'
    checks.append('element_scoped_consumed_failure_debits_charm_material_gold_without_root_or_event_increment')
    bad = plan(3)
    def jump(q):
        q['profile']['elements']['metal'] = 2; q['response']['new_level'] = 2
    mutations = [jump, lambda q: q['profile']['elements'].update(wood=3),
                 lambda q: q['response'].update(previous_level=1), lambda q: q['response'].update(charm_consumed=True),
                 lambda q: q['profile']['resources'].update(gems=6), lambda q: q['profile']['resources'].update(gold=110),
                 lambda q: q['profile'].update(exp=1), lambda q: q['profile'].update(stamina=11),
                 lambda q: q['profile'].update(level=21),
                 lambda q: q['extras'][0]['value']['items'][0].update(quantity=4),
                 lambda q: q['extras'][0]['value']['items'][1].update(quantity=1),
                 lambda q: q['response'].update(inventory={'items': []}), lambda q: q.update(extras=[]),
                 lambda q: q['command'].update(element='all'), lambda q: q['command'].update(use_charm='true')]
    for mutate in mutations:
        q = copy.deepcopy(bad); mutate(q)
        assert sql(call(q), success=False).returncode != 0
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % bad['owner']).stdout.strip() == '100'
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % bad['owner']).stdout.strip() == '0'
    checks.append('element_sql_denies_root_jump_other_root_changes_extra_asset_gains_wrong_charm_and_outcome_identity')
    fault = plan(4)
    sql("ALTER TABLE public.storage ADD CONSTRAINT element_inventory_fault CHECK(user_id<>'%s' OR collection<>'player_inventory' OR NOT(value->'items' @> '[{\"item_id\":\"crystal\",\"quantity\":2}]'::jsonb))" % fault['owner'])
    assert sql(call(fault), success=False).returncode != 0
    assert sql("SELECT value->'elements'->>'metal' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % fault['owner']).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='upgrade_element'" % fault['owner']).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='player_event_progress'" % fault['owner']).stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % fault['owner']).stdout.strip() == '100'
    sql('ALTER TABLE public.storage DROP CONSTRAINT element_inventory_fault')
    assert json.loads(sql(call(fault)).stdout)['success']
    checks.append('element_late_inventory_failure_rolls_back_root_progress_assets_ledger_receipt_and_retries')
    old = plan(5)
    sql("INSERT INTO public.storage VALUES('player_item_requests','element:element_1','%s','{\"element\":\"metal\",\"use_charm\":false,\"result\":{}}','old',0,0,now(),now())" % old['owner'])
    assert 'ELEMENT_LEGACY_RECEIPT' in sql(call(old), success=False).stderr
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % old['owner']).stdout.strip() == '100'
    checks.append('element_sql_detects_late_legacy_receipt_even_when_profile_version_did_not_change')
    malformed = plan(6)
    sql("UPDATE public.storage SET value=jsonb_set(value,'{elements,metal}','\"0\"') WHERE user_id='%s' AND collection='player_profiles'" % malformed['owner'])
    assert 'ELEMENT_STATE_CONFLICT' in sql(call(malformed), success=False).stderr
    checks.append('element_malformed_legacy_root_state_fails_closed_without_normalization')
    return checks
