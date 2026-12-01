from concurrent.futures import ThreadPoolExecutor
import json


def run_inventory_cases(sql):
    owner = '00000000-0000-0000-0000-000000000283'
    old = {'items': [{'item_id': 'bag', 'quantity': 3}, {'item_id': 'bag', 'quantity': 4},
                     {'item_id': 'blade', 'quantity': 1, 'instance_id': 'blade-unique'}]}
    sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','{\"resources\":{\"gold\":100}}','p1',0,0,now(),now()),('player_inventory','items','%s','%s','i1',0,0,now(),now())" % (owner, owner, json.dumps(old)))
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','p1')" % owner)
    balances = json.loads(sql("SELECT json_object_agg(asset_type||':'||asset_id,balance) FROM log_economy.resource_balance WHERE user_id='%s'" % owner).stdout)
    assert balances['item:bag'] == 7 and balances['item:blade'] == 1 and balances['item_instance:blade-unique'] == 1
    new = {'items': [{'item_id': 'bag', 'quantity': 6}, old['items'][2]]}
    extra = json.dumps([{'collection': 'player_inventory', 'expected_version': 'i1', 'value': new}])
    commit = "SELECT log_economy.commit_profile_operation('%s','legacy','use_consumable','inventory-command','{\"item_id\":\"bag\"}','p1','{\"resources\":{\"gold\":110}}','{\"success\":true}','%s')" % (owner, extra)
    sql("ALTER TABLE public.storage ADD CONSTRAINT inventory_failure CHECK(collection<>'player_inventory' OR value->'items'->0->>'quantity'<>'6')")
    assert sql(commit, success=False).returncode != 0
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '100'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE ref_id='inventory-command'").stdout.strip() == '0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT inventory_failure')
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda _: sql(commit), range(16)))
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='bag'" % owner).stdout.strip() == '6'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '110'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.ref_id='inventory-command'").stdout.strip() == '2'
    for invalid, reason in [
        ({'items': [{'item_id': 'x', 'quantity': 1, 'instance_id': 'same'}, {'item_id': 'x', 'quantity': 1, 'instance_id': 'same'}]}, 'INVALID_ITEM_INSTANCE'),
        ({'items': [{'item_id': 'x', 'quantity': 2, 'instance_id': 'single'}]}, 'INVALID_ITEM_INSTANCE'),
        ({'items': [{'item_id': 'x', 'quantity': 9007199254740991}, {'item_id': 'x', 'quantity': 1}]}, 'INVALID_INVENTORY'),
        ({'items': [{'item_id': 'x', 'quantity': -1}]}, 'INVALID_INVENTORY')]:
        assert reason in sql("SELECT log_economy.inventory_asset_map('%s')" % json.dumps(invalid), success=False).stderr
    # Opening inventory >256 assets must not leave a partial import or hit per-op limits.
    large_owner = '00000000-0000-0000-0000-000000000284'
    large = json.dumps({'items': [{'item_id': 'fixture_%d' % n, 'quantity': 1} for n in range(257)]})
    sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','{\"resources\":{}}','large-p',0,0,now(),now()),('player_inventory','items','%s','%s','large-i',0,0,now(),now())" % (large_owner, large_owner, large))
    sql("""CREATE FUNCTION log_economy.fixture_opening_failure() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.user_id='%s'::uuid AND NEW.operation_id LIKE '%%:2' THEN RAISE EXCEPTION 'FIXTURE_SECOND_CHUNK_FAILURE'; END IF; RETURN NEW; END $$;
     CREATE TRIGGER fixture_opening_failure BEFORE INSERT ON log_economy.resource_ledger
     FOR EACH ROW EXECUTE FUNCTION log_economy.fixture_opening_failure()""" % large_owner)
    failed_import = sql("SELECT log_economy.import_profile_resources('%s','legacy','main','large-p')" % large_owner, success=False)
    assert 'FIXTURE_SECOND_CHUNK_FAILURE' in failed_import.stderr
    assert sql("SELECT count(*) FROM log_economy.resource_balance WHERE user_id='%s'" % large_owner).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s'" % large_owner).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM log_economy.resource_profile_scope WHERE user_id='%s'" % large_owner).stdout.strip() == '0'
    sql('DROP TRIGGER fixture_opening_failure ON log_economy.resource_ledger;DROP FUNCTION log_economy.fixture_opening_failure()')
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','large-p')" % large_owner)
    assert sql("SELECT count(*) FROM log_economy.resource_ledger WHERE user_id='%s'" % large_owner).stdout.strip() == '257'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s'" % large_owner).stdout.strip() == '2'
    return ['inventory_stack_and_instance_opening_dimensions', 'inventory_write_failure_rolls_back_all',
            '16_concurrent_consumption_bundles_one_debit', 'consumption_resource_and_item_same_operation',
            'duplicate_instance_denied', 'instance_quantity_denied', 'stack_sum_overflow_denied',
            'negative_inventory_denied', 'large_opening_inventory_bounded_atomic_chunks',
            'opening_second_chunk_failure_rolls_back_all_prior_chunks']
