from concurrent.futures import ThreadPoolExecutor
import json


def run_run_mail_cases(sql):
    owner = '00000000-0000-0000-0000-000000000286'
    sql("""INSERT INTO public.storage VALUES
     ('player_profiles','s003:g1:main','%s','{"resources":{"gold":100},"level":1,"exp":10}','profile-run',0,0,now(),now()),
     ('player_stage_runs','s003:g1:active','%s',jsonb_build_object('run_id','run-fixture','status','active',
       'expires_at_ms',extract(epoch FROM clock_timestamp())*1000+3600000),'run-version',0,0,now(),now())""" % (owner, owner))
    sql("SELECT log_economy.import_profile_resources('%s','s003:g1','s003:g1:main','profile-run')" % owner)
    run = json.loads(sql("SELECT value FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout)
    run['item_cooldowns'] = {'fixture_heal': 12345}
    extras = [{'collection':'player_stage_runs','expected_version':'run-version','value':run},
              {'collection':'player_mail','key':'m_fixture','expected_version':'*','value':{'source_id':'fixture-feature'}},
              {'collection':'player_mail_deliveries','key':'m_fixture','expected_version':'*','value':{'source_id':'fixture-feature'}}]
    commit = "SELECT log_economy.commit_profile_operation('%s','s003:g1','use_consumable','run-mail','{\"run_id\":\"run-fixture\"}','profile-run','{\"resources\":{\"gold\":110},\"level\":2,\"exp\":0}','{\"success\":true}','%s')" % (owner, json.dumps(extras))
    sql("ALTER TABLE public.storage ADD CONSTRAINT fixture_run_write_failure CHECK(collection<>'player_stage_runs' OR NOT value ? 'item_cooldowns')")
    assert sql(commit, success=False).returncode != 0
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection IN('player_mail','player_mail_deliveries')" % owner).stdout.strip() == '0'
    assert sql("SELECT value->>'exp' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip() == '10'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE ref_id='run-mail'").stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '100'
    sql('ALTER TABLE public.storage DROP CONSTRAINT fixture_run_write_failure')
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda _: sql(commit), range(16)))
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection IN('player_mail','player_mail_deliveries') AND key='s003:g1:m_fixture' AND read=0 AND write=0" % owner).stdout.strip() == '2'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_type='progression' AND asset_id='exp'" % owner).stdout.strip() == '0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_type='progression' AND asset_id='level'" % owner).stdout.strip() == '2'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.ref_id='run-mail'").stdout.strip() == '3'
    profile_version = sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()
    sql("UPDATE public.storage SET value=jsonb_set(value,'{expires_at_ms}','0'),version='expired-version' WHERE user_id='%s' AND collection='player_stage_runs'" % owner)
    expired = "SELECT log_economy.commit_profile_operation('%s','s003:g1','use_consumable','expired-command','{\"run_id\":\"run-fixture\"}','%s','{\"resources\":{\"gold\":120},\"level\":2,\"exp\":0}','{\"success\":true}','%s')" % (owner, profile_version, json.dumps([{'collection':'player_stage_runs','expected_version':'expired-version','value':run}]))
    assert 'RUN_MISMATCH' in sql(expired, success=False).stderr
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '110'
    sql("UPDATE public.storage SET value=jsonb_set(value,'{expires_at_ms}','null'),version='expired-version' WHERE user_id='%s' AND collection='player_stage_runs'" % owner)
    assert 'RUN_MISMATCH' in sql(expired, success=False).stderr
    mail_id = 'm_' + 'a' * 48
    sql("INSERT INTO public.storage VALUES('player_mail','s003:g1:%s','%s','{\"expires_at_ms\":0,\"claimed_at_ms\":null}','mail-v1',0,0,now(),now())" % (mail_id, owner))
    claim_extras = [{'collection':'player_mail','key':mail_id,'expected_version':'mail-v1','value':{'claimed_at_ms':123}},
                    {'collection':'weekly_leaderboard_claims','key':'week-fixture','expected_version':'*','value':{'claimed':True}}]
    claim = "SELECT log_economy.commit_profile_operation('%s','s003:g1','mail_claim','%s','{\"mail_id\":\"%s\"}','%s','{\"resources\":{\"gold\":120},\"level\":2,\"exp\":0}','{\"success\":true}','%s')" % (owner, mail_id, mail_id, profile_version, json.dumps(claim_extras))
    assert 'MAIL_EXPIRED' in sql(claim, success=False).stderr
    sql("UPDATE public.storage SET value=jsonb_set(value,'{expires_at_ms}','null') WHERE user_id='%s' AND collection='player_mail' AND key='s003:g1:%s'" % (owner, mail_id))
    sql("ALTER TABLE public.storage ADD CONSTRAINT fixture_weekly_failure CHECK(collection<>'weekly_leaderboard_claims')")
    assert sql(claim, success=False).returncode != 0
    assert sql("SELECT value->>'claimed_at_ms' IS NULL FROM public.storage WHERE user_id='%s' AND key='s003:g1:%s'" % (owner, mail_id)).stdout.strip() == 't'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '110'
    sql('ALTER TABLE public.storage DROP CONSTRAINT fixture_weekly_failure')
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda _: sql(claim), range(16)))
    assert sql("SELECT count(*) FROM public.storage WHERE user_id='%s' AND collection='weekly_leaderboard_claims' AND key='s003:g1:week-fixture' AND read=0 AND write=0" % owner).stdout.strip() == '1'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='gold'" % owner).stdout.strip() == '120'
    sql("DELETE FROM public.storage WHERE user_id='%s' AND collection='player_mail' AND key='s003:g1:%s'" % (owner, mail_id))
    assert json.loads(sql(claim).stdout)['success'] is True
    return ['run_failure_rolls_back_mail_profile_ledger_receipt', '16_concurrent_run_mail_bundles_one_commit',
            'mail_metadata_private_character_scope', 'progression_level_up_and_negative_exp_delta',
            'expired_run_cannot_mutate_assets', 'null_run_expiry_denied',
            'mail_claim_db_expiry_denied','weekly_marker_failure_rolls_back_mail_and_assets',
            '16_concurrent_mail_claims_one_scoped_private_weekly_marker','mail_claim_replay_after_mail_deleted']
