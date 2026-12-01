from concurrent.futures import ThreadPoolExecutor
import json


def run_bridge_cases(sql):
    owner = '00000000-0000-0000-0000-000000000280'
    sql("""INSERT INTO public.storage VALUES('player_profiles','s001:g1:main',
      '%s','{"resources":{"gold":100,"gems":5},"level":7}', 'fixture-version',0,0,now(),now())""" % owner)
    imported = "SELECT log_economy.import_profile_resources('%s','s001:g1','s001:g1:main','fixture-version')" % owner
    assert json.loads(sql(imported).stdout)['duplicate'] is False
    assert json.loads(sql(imported).stdout)['duplicate'] is True
    assert 'IMPORT_CONFLICT' in sql(imported.replace('fixture-version', 'other'), success=False).stderr
    def spend(request='request-1', amount=10, scope='s001:g1'):
        return "SELECT log_economy.spend_profile_resource('%s','%s','%s','gold',%d)" % (owner, scope, request, amount)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(spend()), range(16)))
    assert all(json.loads(result.stdout) == {'success': True, 'remaining': 90} for result in results)
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s'" % owner).stdout.strip() == '90'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '90'
    assert sql("SELECT value->>'level' FROM public.storage WHERE user_id='%s'" % owner).stdout.strip() == '7'
    assert sql("SELECT version=md5(value::text) FROM public.storage WHERE user_id='%s'" % owner).stdout.strip() == 't'
    assert 'OPERATION_CONFLICT' in sql(spend(amount=20), success=False).stderr
    assert 'INSUFFICIENT_RESOURCE' in sql(spend(request='overdraft', amount=91), success=False).stderr
    assert 'ECONOMY_SCOPE_NOT_IMPORTED' in sql(spend(request='wrong-scope', scope='s001:g2'), success=False).stderr
    sql("ALTER TABLE public.storage ADD CONSTRAINT simulated_write_failure CHECK(value->'resources'->>'gold'<>'60')")
    failed = sql(spend(request='projection-failure', amount=30), success=False)
    assert failed.returncode != 0
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '90'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE ref_id='projection-failure'").stdout.strip() == '0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT simulated_write_failure')
    sql("UPDATE public.storage SET value=jsonb_set(value,'{resources,gold}','91') WHERE user_id='%s'" % owner)
    assert 'ECONOMY_PROJECTION_DRIFT' in sql(spend(request='drift'), success=False).stderr
    # Replay is based on the original command receipt, not changed current state.
    assert json.loads(sql(spend()).stdout)['remaining'] == 90
    sql("""INSERT INTO public.storage VALUES('player_inventory','s001:g1:items',
      '%s','{"items":[]}', 'inventory-version',0,0,now(),now())""" % owner)
    enable = "SELECT log_economy.enable_projection_guard('%s','s001:g1')" % owner
    assert 'ECONOMY_PROJECTION_GUARD_NOT_READY' in sql(enable, success=False).stderr
    set_gold = "UPDATE public.storage SET value=jsonb_set(value,'{resources,gold}','%d') WHERE collection='player_profiles' AND user_id='%s'"
    sql(set_gold % (90, owner))
    sql(enable)
    sql(enable)
    assert 'ECONOMY_PROJECTION_GUARD_DRIFT' in sql(set_gold % (91, owner), success=False).stderr
    wrong_items = """UPDATE public.storage SET value='{"items":[{"item_id":"test","quantity":1}]}'
      WHERE user_id='%s' AND collection='player_inventory'""" % owner
    assert 'ECONOMY_PROJECTION_GUARD_DRIFT' in sql(wrong_items, success=False).stderr
    sql("UPDATE public.storage SET value=value||'{\"display_name\":\"Fixture\"}' WHERE user_id='%s' AND collection='player_profiles'" % owner)
    assert json.loads(sql(spend(request='guarded-debit')).stdout)['remaining'] == 80
    assert sql("SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip() == '80'
    assert sql("""SELECT o.command_hash=r.command_hash AND o.command_hash ~ '^[a-f0-9]{64}$'
      FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id)
      WHERE o.user_id='%s' AND o.source='spend_resource' AND o.ref_id='request-1'""" % owner).stdout.strip() == 't'
    assert sql("""SELECT count(*) FROM pg_indexes
      WHERE schemaname='log_economy' AND tablename='profile_command_receipt'
        AND indexname='profile_command_receipt_created_idx'
        AND indexdef LIKE '%(created_at, operation_id)%'""").stdout.strip() == '1'
    return ['scope_import_opening_ledger_idempotent', '16_concurrent_rpc_commands_one_debit',
            'storage_sql_balance_projection_parity', 'storage_opaque_version_changed',
            'unrelated_profile_fields_preserved', 'command_payload_conflict',
            'insufficient_resource_denied', 'unimported_scope_denied',
            'storage_failure_rolls_back_ledger_balance_and_receipt',
            'legacy_writer_drift_fails_closed', 'receipt_retry_independent_of_current_balance',
            'projection_guard_refuses_drift_before_activation_and_blocks_legacy_mutations',
            'projection_guard_accepts_metadata_and_atomic_ledger_writer']
