from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path


def run_profile_cases(sql):
    owner = '00000000-0000-0000-0000-000000000281'
    sql("""INSERT INTO public.storage VALUES('player_profiles','main','%s',
      '{"resources":{"gold":10,"gems":5},"stamina":50}', 'start-version',0,0,now(),now())""" % owner)
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','start-version')" % owner)
    lookup = "SELECT log_economy.profile_command_result('%s','legacy','purchase_stamina','same-request','{}')" % owner
    assert sql(lookup).stdout.strip() == ''
    profile = '{"resources":{"gold":10,"gems":3},"stamina":65,"stamina_purchases_today":1}'
    response = json.dumps({'success':True,'gems':3,'stamina':65,'profile':{'fixture_blob':'x'*2048},'inventory':[{'item_id':'fixture','quantity':1}]})
    commit = "SELECT log_economy.commit_profile_operation('%s','legacy','purchase_stamina','same-request','{}','start-version','%s','%s')" % (owner, profile, response)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: sql(commit), range(16)))
    assert all(json.loads(result.stdout) == json.loads(response) for result in results)
    assert json.loads(sql(lookup).stdout) == json.loads(response)
    summary = json.loads(sql("SELECT result FROM log_economy.resource_operation WHERE user_id='%s' AND source='purchase_stamina'" % owner).stdout)
    assert 'profile' not in summary and 'inventory' not in summary and summary['stamina'] == 65
    assert sql("SELECT o.result->>'result_sha256'=encode(sha256(convert_to(r.result::text,'UTF8')),'hex') FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id) WHERE o.user_id='%s' AND o.source='purchase_stamina'" % owner).stdout.strip() == 't'
    assert sql("SELECT o.command_hash=r.command_hash AND o.command_hash ~ '^[a-f0-9]{64}$' FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id) WHERE o.user_id='%s' AND o.source='purchase_stamina' AND o.ref_id='same-request'" % owner).stdout.strip() == 't'
    zero_profile = '{"resources":{"gold":10,"gems":3},"stamina":65,"stamina_purchases_today":1,"zero_delta_marker":1}'
    zero_response = json.dumps({'success':True,'gems':3,'stamina':65})
    sql("SELECT log_economy.commit_profile_operation('%s','legacy','profile_noop','zero-delta-req','{\"ok\":true}','%s','%s','%s')" % (
        owner, sql("SELECT version FROM public.storage WHERE user_id='%s'" % owner).stdout.strip(), zero_profile, zero_response))
    assert sql("SELECT o.command_hash=r.command_hash AND o.ledger_entry_count=0 AND o.command_hash ~ '^[a-f0-9]{64}$' FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id) WHERE o.user_id='%s' AND o.source='profile_noop' AND o.ref_id='zero-delta-req'" % owner).stdout.strip() == 't'
    sql("UPDATE log_economy.resource_operation SET command_hash=NULL WHERE user_id='%s' AND source='purchase_stamina' AND ref_id='same-request'" % owner)
    sql((Path(__file__).resolve().parents[1] / 'migrations/277_profile_commands.sql').read_text(encoding='utf-8'))
    assert sql("SELECT o.command_hash=r.command_hash AND o.command_hash ~ '^[a-f0-9]{64}$' FROM log_economy.resource_operation o JOIN log_economy.profile_command_receipt r USING(operation_id) WHERE o.user_id='%s' AND o.source='purchase_stamina' AND o.ref_id='same-request'" % owner).stdout.strip() == 't'
    assert 'OPERATION_CONFLICT' in sql(lookup.replace("'{}'", "'{\"changed\":true}'"), success=False).stderr
    balances = json.loads(sql("SELECT json_object_agg(asset_type||':'||asset_id,balance) FROM log_economy.resource_balance WHERE user_id='%s'" % owner).stdout)
    assert balances == {'currency:gold': 10, 'currency:gems': 3, 'energy:stamina': 65}
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='purchase_stamina'" % owner).stdout.strip() == '2'
    assert 'PROFILE_VERSION_CONFLICT' in sql(commit.replace('same-request', 'new-request'), success=False).stderr
    # Retry returns the original receipt before revalidating old CAS/projection.
    assert json.loads(sql(commit.replace('start-version', 'different-version')).stdout) == json.loads(response)
    current = sql("SELECT version FROM public.storage WHERE user_id='%s'" % owner).stdout.strip()
    sql("ALTER TABLE public.storage ADD CONSTRAINT stamina_failure CHECK(value->>'stamina'<>'80')")
    failed = commit.replace('same-request', 'write-failure').replace('start-version', current).replace('"gems":3', '"gems":1').replace('"stamina":65', '"stamina":80')
    assert sql(failed, success=False).returncode != 0
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gems'" % owner).stdout.strip() == '3'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE source='purchase_stamina' AND ref_id='write-failure'").stdout.strip() == '0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT stamina_failure')
    return ['generic_profile_command_lookup', '16_concurrent_profile_commands_one_purchase',
            'currency_and_stamina_ledger_atomic', 'profile_command_hash_conflict',
            'profile_cas_conflict', 'profile_receipt_replay_before_cas',
            'stamina_projection_failure_rolls_back_all_assets',
            'compact_operation_summary_full_replay_single_copy_hash_link']
