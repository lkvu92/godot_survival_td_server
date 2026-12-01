"""Atomic profile-backed start cases against an isolated PostgreSQL database."""
from concurrent.futures import ThreadPoolExecutor
import json


def run_match_profile_cases(sql):
    owner='00000000-0000-0000-0000-000000000290'
    run='00000000-0000-0000-0000-000000000291'
    sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','{\"resources\":{\"gold\":10},\"stamina\":20}','initial-start',0,0,now(),now())" % owner)
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','initial-start')" % owner)
    command=dict(stage_id='atomic-start-fixture',difficulty_id='normal')
    snapshot=dict(run_id=run,hero_level=1,stamina_cost=5)
    profile=dict(resources=dict(gold=10),stamina=15,activity=dict(type='combat',activity_id=run))
    response=dict(success=True,run_id=run,stamina_cost=5,stamina_remaining=15)
    new_run=dict(run_id=run,stage_id=command['stage_id'],difficulty_id='normal',status='active')
    def start(request='start-bundle',version='initial-start',run_version='*',intent=command,snapshot_value=None):
        return "SELECT log_economy.start_profile_session('%s','legacy','%s','%s','campaign','%s','fixture-v1',3600,'%s','%s','%s','%s','%s')" % (
            owner,request,json.dumps(intent),json.dumps(snapshot if snapshot_value is None else snapshot_value),version,json.dumps(profile),json.dumps(response),run_version,json.dumps(new_run))
    # Reject wrong or malformed cost before creating any durable start state.
    for cost in [None, True, "5", -1, 1.5, 4, 6, 21, 9007199254740992]:
        invalid=dict(snapshot,stamina_cost=cost)
        assert 'INVALID_MATCH_START_COST' in sql(start(snapshot_value=invalid),success=False).stderr
    for field,value in [('resources',dict(gold=11)),('level',2),('exp',1),('elements',dict(metal=1)),('stamina',14)]:
        original=profile.copy();profile[field]=value
        assert 'INVALID_MATCH_START_COST' in sql(start(),success=False).stderr
        profile.clear();profile.update(original)
    for field,value in [('stamina_cost',4),('stamina_remaining',14)]:
        original=response[field];response[field]=value
        assert 'INVALID_MATCH_START_COST' in sql(start(),success=False).stderr
        response[field]=original
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % owner).stdout.strip()=='0'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_start'" % owner).stdout.strip()=='0'
    assert sql("SELECT value->>'stamina' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()=='20'
    sql("ALTER TABLE public.storage ADD CONSTRAINT fixture_start_run_failure CHECK(collection<>'player_stage_runs' OR value->>'stage_id'<>'atomic-start-fixture')")
    assert sql(start(),success=False).returncode!=0
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % owner).stdout.strip()=='0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='stamina'" % owner).stdout.strip()=='20'
    assert sql("SELECT value->>'stamina' FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()=='20'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_start'" % owner).stdout.strip()=='0'
    sql('ALTER TABLE public.storage DROP CONSTRAINT fixture_start_run_failure')
    with ThreadPoolExecutor(max_workers=8) as pool:
        receipts=[json.loads(result.stdout) for result in pool.map(lambda _:sql(start()),range(12))]
    assert all(value==receipts[0] for value in receipts)
    match=receipts[0]['match_session_id']
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % owner).stdout.strip()=='1'
    other='00000000-0000-0000-0000-000000000292'
    sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','{\"resources\":{\"gold\":10},\"stamina\":20}','other-start',0,0,now(),now())" % other)
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','other-start')" % other)
    stale=start(version='stale-profile').replace(owner,other).replace(run,'00000000-0000-0000-0000-000000000293')
    assert 'PROFILE_VERSION_CONFLICT' in sql(stale,success=False).stderr
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % other).stdout.strip()=='0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='stamina'" % other).stdout.strip()=='20'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='stamina'" % owner).stdout.strip()=='15'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='match_start'" % owner).stdout.strip()=='1'
    projection=json.loads(sql("SELECT value FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout)
    assert projection['match_session_id']==match
    assert sql("SELECT (s.value->>'expires_at_ms')::numeric=floor(extract(epoch FROM m.expires_at)*1000) FROM public.storage s JOIN log_economy.match_session m ON m.match_id=(s.value->>'match_session_id')::uuid WHERE s.user_id='%s' AND s.collection='player_stage_runs'" % owner).stdout.strip()=='t'
    assert json.loads(sql(start(version='stale-version',run_version='stale-run')).stdout)==receipts[0]
    assert json.loads(sql(start(snapshot_value={})).stdout)==receipts[0]
    assert 'MATCH_REQUEST_CONFLICT' in sql(start(intent=dict(command,difficulty_id='hard')),success=False).stderr
    current_profile=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()
    current_run=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout.strip()
    assert 'MATCH_ALREADY_ACTIVE' in sql(start(request='different-start',version=current_profile,run_version=current_run),success=False).stderr
    assert 'PROFILE_VERSION_CONFLICT' in sql(start(request='wrong-run-version',version=current_profile),success=False).stderr
    assert 'MATCH_PROFILE_SETTLEMENT_REQUIRED' in sql("SELECT log_economy.settle_session('%s','%s','legacy','{}','accepted','[]','{}')" % (match,owner),success=False).stderr
    assert 'MATCH_START_IMMUTABLE' in sql("UPDATE log_economy.match_session SET profile_backed=false WHERE match_id='%s'" % match,success=False).stderr
    settled_profile=dict(profile); settled_profile.pop('activity')
    extras=[dict(collection='player_stage_runs',expected_version=current_run,value=dict(projection,status='settled'))]
    sql("SELECT log_economy.settle_profile_session('%s','%s','legacy','{}','accepted','%s','%s','{\"success\":true}','%s')" % (match,owner,current_profile,json.dumps(settled_profile),json.dumps(extras)))
    current_run=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_stage_runs'" % owner).stdout.strip()
    current_profile=sql("SELECT version FROM public.storage WHERE user_id='%s' AND collection='player_profiles'" % owner).stdout.strip()
    reused_plan=start(request='reused-run-id',version=current_profile,run_version=current_run)
    reused_plan=reused_plan.replace('"stamina": 15','"stamina": 10').replace('"stamina_remaining": 15','"stamina_remaining": 10')
    reused=sql(reused_plan,success=False)
    assert 'match_session_run_id_idx' in reused.stderr
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % owner).stdout.strip()=='1'
    sql("INSERT INTO public.storage VALUES('player_heroes','states','%s','{\"heroes\":[]}','h-v1',0,0,now(),now())" % other)
    versions=dict(player_heroes='h-v1',player_inventory='i-v1')
    def fenced(tokens):
        return start(request='snapshot-fenced',version='other-start',snapshot_value=dict(snapshot,source_versions=tokens)).replace(owner,other).replace(run,'00000000-0000-0000-0000-000000000293')
    assert 'MATCH_SNAPSHOT_VERSION_CONFLICT' in sql(fenced(versions),success=False).stderr
    sql("INSERT INTO public.storage VALUES('player_inventory','items','%s','{\"items\":[]}','i-v1',0,0,now(),now())" % other)
    for field in versions:
        assert 'MATCH_SNAPSHOT_VERSION_CONFLICT' in sql(fenced(dict(versions,**{field:'stale-source'})),success=False).stderr
    assert 'MATCH_SNAPSHOT_INVALID' in sql(fenced(dict(versions,extra='unknown')),success=False).stderr
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'" % other).stdout.strip()=='0'
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='stamina'" % other).stdout.strip()=='20'
    fenced_result=json.loads(sql(fenced(versions)).stdout)
    sql("UPDATE public.storage SET version='h-v2' WHERE user_id='%s' AND collection='player_heroes'" % other)
    assert json.loads(sql(fenced(versions)).stdout)==fenced_result
    for field,value in [('hero_id','other-hero'),('profile_version','other-profile'),('heroes_version','other-heroes')]:
        hero_input=dict(hero_id='hero-fixture',profile_version='other-start',heroes_version='h-v1')
        hero_input[field]=value
        malformed=start(request='hero-fence-mismatch',version='other-start',intent=dict(command,hero_id='hero-fixture'),
            snapshot_value=dict(snapshot,source_versions=versions,hero_inputs=hero_input)).replace(owner,other).replace(run,'00000000-0000-0000-0000-000000000293')
        assert 'MATCH_SNAPSHOT_INVALID' in sql(malformed,success=False).stderr
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s' AND asset_id='stamina'" % other).stdout.strip()=='15'
    scoped='00000000-0000-0000-0000-000000000294'
    sql("INSERT INTO public.storage VALUES('player_profiles','s010:g2:main','%s','{\"resources\":{\"gold\":10},\"stamina\":20}','scoped-start',0,0,now(),now()),('player_heroes','s010:g2:states','%s','{\"heroes\":[]}','h-scoped',0,0,now(),now()),('player_inventory','s010:g2:items','%s','{\"items\":[]}','i-scoped',0,0,now(),now()),('player_heroes','states','%s','{\"heroes\":[]}','h-v1',0,0,now(),now()),('player_inventory','items','%s','{\"items\":[]}','i-v1',0,0,now(),now())" % (scoped,scoped,scoped,scoped,scoped))
    sql("SELECT log_economy.import_profile_resources('%s','s010:g2','s010:g2:main','scoped-start')" % scoped)
    def scoped_fenced(tokens):
        return start(request='snapshot-scoped',version='scoped-start',snapshot_value=dict(snapshot,source_versions=tokens)).replace(owner,scoped).replace(run,'00000000-0000-0000-0000-000000000295').replace("'legacy'","'s010:g2'")
    assert 'MATCH_SNAPSHOT_VERSION_CONFLICT' in sql(scoped_fenced(versions),success=False).stderr
    assert json.loads(sql(scoped_fenced(dict(player_heroes='h-scoped',player_inventory='i-scoped'))).stdout)['success'] is True
    zero_owner='00000000-0000-0000-0000-000000000296'
    sql("INSERT INTO public.storage VALUES('player_profiles','main','%s','{\"resources\":{\"gold\":10},\"stamina\":20}','zero-start',0,0,now(),now())" % zero_owner)
    sql("SELECT log_economy.import_profile_resources('%s','legacy','main','zero-start')" % zero_owner)
    profile['stamina']=20;response['stamina_cost']=0;response['stamina_remaining']=20
    free=start(version='zero-start',snapshot_value=dict(snapshot,stamina_cost=0)).replace(owner,zero_owner).replace(run,'00000000-0000-0000-0000-000000000297')
    assert json.loads(sql(free).stdout)['stamina_remaining']==20
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s' AND o.source='match_start'" % zero_owner).stdout.strip()=='0'
    return ['start_frozen_cost_rejects_invalid_debit_and_unrelated_asset_changes',
            'start_zero_cost_creates_session_receipt_without_financial_entries',
            'start_projection_failure_rolls_back_session_cost_profile_ledger_receipt',
            '12_concurrent_profile_session_starts_one_charge_one_session',
            'start_run_projection_binds_match_identity_and_db_expiry',
            'start_bundle_receipt_replays_before_old_versions_are_checked',
            'start_bundle_intent_active_run_and_run_cas_fail_closed',
            'settled_run_identity_cannot_start_new_session_or_charge_again',
            'profile_cas_failure_rolls_back_new_session_and_start_cost',
            'snapshot_source_versions_reject_missing_changed_or_invalid_sources_without_cost',
            'snapshot_source_versions_committed_replay_precedes_later_source_change',
            'snapshot_source_versions_use_character_keys_not_legacy_decoys',
            'snapshot_hero_inputs_bind_selected_hero_and_profile_hero_versions']
