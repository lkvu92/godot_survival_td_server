from concurrent.futures import ThreadPoolExecutor
import json


def run_hero_cases(sql):
    owner = '00000000-0000-0000-0000-000000000282'
    sql("""INSERT INTO public.storage VALUES
     ('player_profiles','s002:g1:main','%s','{"resources":{"gold":50},"stamina":0}','profile-v1',0,0,now(),now()),
     ('player_heroes','s002:g1:states','%s','{"heroes":[{"hero_id":"hero_1","owned":true},{"hero_id":"hero_2","owned":false}]}','heroes-v1',0,0,now(),now())""" % (owner, owner))
    sql("SELECT log_economy.import_profile_resources('%s','s002:g1','s002:g1:main','profile-v1')" % owner)
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_type='hero' AND asset_id='hero_1'" % owner).stdout.strip() == '1'
    new_profile = '{"resources":{"gold":30},"stamina":0}'
    extra = '[{"collection":"player_heroes","expected_version":"heroes-v1","value":{"heroes":[{"hero_id":"hero_1","owned":true},{"hero_id":"hero_2","owned":true}]}}]'
    commit = "SELECT log_economy.commit_profile_operation('%s','s002:g1','purchase_hero','hero-request','{\"hero_id\":\"hero_2\",\"currency_id\":\"gold\"}','profile-v1','%s','{\"success\":true,\"hero_id\":\"hero_2\"}','%s')" % (owner, new_profile, extra)
    sql("ALTER TABLE public.storage ADD CONSTRAINT hero_write_failure CHECK(collection<>'player_heroes' OR (value->'heroes'->1->>'owned')<>'true')")
    assert sql(commit, success=False).returncode != 0
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '50'
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip() == '50'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE ref_id='hero-request'").stdout.strip() == '0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT hero_write_failure')
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(commit), range(16)))
    assert all(json.loads(result.stdout)['hero_id'] == 'hero_2' for result in results)
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '30'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_type='hero' AND asset_id='hero_2'" % owner).stdout.strip() == '1'
    assert sql("SELECT value->'heroes'->1->>'owned' FROM public.storage WHERE user_id='%s' AND collection='player_heroes'" % owner).stdout.strip() == 'true'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.ref_id='hero-request'").stdout.strip() == '2'
    invalid = commit.replace('hero-request', 'invalid-collection').replace('"collection":"player_heroes"', '"collection":"player_mail"')
    assert 'INVALID_PROFILE_BUNDLE' in sql(invalid, success=False).stderr
    return ['opening_owned_hero_ledger', 'hero_write_failure_rolls_back_profile_ledger_and_receipt',
            '16_concurrent_hero_bundles_one_unlock', 'currency_and_ownership_same_operation',
            'unregistered_bundle_collection_denied']
