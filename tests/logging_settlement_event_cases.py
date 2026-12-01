"""Atomic settlement marker/asset/receipt cases for disposable PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import json
import uuid


def run_settlement_event_cases(sql):
    checks=[]
    def literal(value):
        return "'"+json.dumps(value).replace("'","''")+"'::jsonb"
    def fixture(scope='legacy', prepare_only=False):
        owner=str(uuid.uuid4());run=str(uuid.uuid4());prefix='' if scope=='legacy' else scope+':'
        sql("INSERT INTO storage VALUES('player_profiles','%smain','%s','{\"resources\":{\"gold\":100},\"stamina\":20}','p0',0,0,now(),now()),('player_heroes','%sstates','%s','{\"heroes\":[]}','h0',0,0,now(),now()),('player_inventory','%sitems','%s','{\"items\":[]}','i0',0,0,now(),now())"%(prefix,owner,prefix,owner,prefix,owner))
        sql("SELECT log_economy.import_profile_resources('%s','%s','%smain','p0')"%(owner,scope,prefix))
        command=dict(stage_id='event-stage',difficulty_id='normal')
        profile=dict(resources=dict(gold=100),stamina=15,activity=dict(type='combat',activity_id=run))
        start_sql="SELECT log_economy.start_profile_session('%s','%s','start',%s,'campaign',%s,'fixture',3600,'p0',%s,%s,'*',%s)"%(owner,scope,literal(command),literal(dict(run_id=run,stamina_cost=5)),literal(profile),literal(dict(success=True,run_id=run)),literal(dict(command,run_id=run,status='active')))
        if prepare_only:
            return owner,start_sql
        started=json.loads(sql(start_sql).stdout)
        rows=json.loads(sql("SELECT jsonb_object_agg(collection,jsonb_build_object('value',value,'version',version)) FROM storage WHERE user_id='%s'"%owner).stdout)
        now=int(float(sql('SELECT extract(epoch FROM clock_timestamp())*1000').stdout))
        start=now-10000;key='settlement_event_v1_'+str(start)
        plan=dict(event_id='settlement_event',version=1,occurrence_id=str(start),key=key,starts_at_ms=start,ends_at_ms=now+60000,changes=[dict(quest_id='clear',mode='add',amount=1,cap=99)])
        extras=[dict(collection='player_stage_runs',expected_version=rows['player_stage_runs']['version'],value=dict(rows['player_stage_runs']['value'],status='settled')),
                dict(collection='player_inventory',expected_version='i0',value=dict(items=[dict(item_id='event-item',quantity=2)]))]
        return dict(owner=owner,scope=scope,prefix=prefix,match=started['match_session_id'],version=rows['player_profiles']['version'],plan=plan,extras=extras)
    def settle(f,plans=None,decision='accepted'):
        return "SELECT log_economy.settle_profile_session_events('%s','%s','%s','{\"won\":true}','%s','%s',%s,'{\"success\":true}',%s,%s)"%(f['match'],f['owner'],f['scope'],decision,f['version'],literal(dict(resources=dict(gold=110),stamina=15)),literal(f['extras']),literal([f['plan']] if plans is None else plans))
    def unchanged(f):
        assert sql("SELECT submitted_report IS NULL FROM log_economy.match_session WHERE match_id='%s'"%f['match']).stdout.strip()=='t'
        assert sql("SELECT value->'resources'->>'gold' FROM storage WHERE user_id='%s' AND collection='player_profiles'"%f['owner']).stdout.strip()=='100'
        assert sql("SELECT count(*) FROM storage WHERE user_id='%s' AND collection='player_event_progress'"%f['owner']).stdout.strip()=='0'
        assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_settle'"%f['owner']).stdout.strip()=='0'
        assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'"%f['match']).stdout.strip()=='started'
    f=fixture()
    assert 'EVENT_PROGRESS_INVALID' in sql(settle(f,plans={}),success=False).stderr;unchanged(f)
    assert 'REJECTED_REWARD' in sql(settle(f,decision='rejected'),success=False).stderr;unchanged(f)
    checks.append('settlement_invalid_or_rejected_progress_cannot_mutate_markers_or_assets')
    sql("ALTER TABLE log_economy.match_session ADD CONSTRAINT fixture_event_terminal CHECK(match_id<>'%s'::uuid OR status<>'settled')"%f['match'])
    assert sql(settle(f),success=False).returncode!=0;unchanged(f)
    sql('ALTER TABLE log_economy.match_session DROP CONSTRAINT fixture_event_terminal')
    checks.append('settlement_terminal_fault_rolls_back_staged_progress_assets_operation_and_receipt')
    with ThreadPoolExecutor(max_workers=8) as pool:
        results=list(pool.map(lambda _:json.loads(sql(settle(f)).stdout),range(16)))
    assert all(value==results[0] for value in results)
    state=json.loads(sql("SELECT value FROM storage WHERE user_id='%s' AND collection='player_event_progress'"%f['owner']).stdout)
    assert state['progress']==dict(clear=1) and state['processed_receipts']==[]
    assert json.loads(sql(settle(f,plans={})).stdout)==results[0]
    summary=json.loads(sql("SELECT result->'event_progress' FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_settle'"%f['owner']).stdout)
    assert summary['markers']==1 and summary['quests']==1 and len(summary['plan_sha256'])==64
    checks.append('settlement_16_retries_one_progress_increment_and_compact_summary_replay_skips_bad_current_plan')
    attribution=json.loads(sql("SELECT to_jsonb(a) FROM log_economy.settlement_event_attribution a JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s'"%f['owner']).stdout)
    assert attribution['plans']==[f['plan']]
    assert attribution['applied']==[dict(key=f['plan']['key'],quests=[dict(quest_id='clear',before=0,after=1)])]
    assert 'applied' not in summary
    checks.append('settlement_attribution_preserves_plan_and_actual_counter_change_once')
    evidence=json.loads(sql("SELECT log_economy.read_settlement_evidence('%s','%s','legacy')"%(f['match'],f['owner'])).stdout)
    assert evidence['report_retained'] is True and evidence['submitted_report']==dict(won=True) and evidence['verdict']=='accepted'
    assert len(evidence['report_hash'])==64 and evidence['report_origin']=='submitted'
    for value in ["'{}'::jsonb",'NULL']:
        assert 'MATCH_REPORT_IMMUTABLE' in sql("UPDATE log_economy.match_session SET submitted_report=%s WHERE match_id='%s'"%(value,f['match']),success=False).stderr
    assert 'match_session_submitted_report_check' in sql("UPDATE log_economy.match_session SET report_hash='wrong' WHERE match_id='%s'"%f['match'],success=False).stderr
    too_large="WITH e AS(SELECT jsonb_build_object('payload',repeat('x',262144)) AS report) INSERT INTO log_economy.match_session(user_id,scope,request_id,request_hash,mode,snapshot,rule_version,status,expires_at,report_hash,decision_hash,verdict,result,settled_at,submitted_report) SELECT '%s','legacy','oversize-evidence','fixture','fixture','{}','fixture','settled',now()+interval '1 hour',encode(sha256(convert_to(report::text,'UTF8')),'hex'),'fixture','accepted','{}',now(),report FROM e"%f['owner']
    assert 'match_session_submitted_report_check' in sql(too_large,success=False).stderr
    checks.append('profile_settlement_retains_hash_bound_report_and_denies_mutation_or_erasure')
    legacy=str(uuid.uuid4())
    sql("INSERT INTO log_economy.match_session(match_id,user_id,scope,request_id,request_hash,mode,snapshot,rule_version,status,expires_at,report_hash,decision_hash,verdict,result,settled_at) VALUES('%s','%s','legacy','legacy-evidence','legacy','fixture','{}','legacy','settled',now()+interval '1 hour','legacy-hash','legacy','accepted','{}',now())"%(legacy,f['owner']))
    old_evidence=json.loads(sql("SELECT log_economy.read_settlement_evidence('%s','%s','legacy')"%(legacy,f['owner'])).stdout)
    assert old_evidence['report_retained'] is False and old_evidence['submitted_report'] is None
    assert 'MATCH_REPORT_IMMUTABLE' in sql("UPDATE log_economy.match_session SET submitted_report='{}',report_hash=encode(sha256(convert_to('{}','UTF8')),'hex') WHERE match_id='%s'"%legacy,success=False).stderr
    assert 'MATCH_NOT_FOUND' in sql("SELECT log_economy.read_settlement_evidence('%s','%s','other')"%(f['match'],f['owner']),success=False).stderr
    assert 'MATCH_NOT_FOUND' in sql("SELECT log_economy.read_settlement_evidence('%s','%s','legacy')"%(f['match'],str(uuid.uuid4())),success=False).stderr
    assert sql("SELECT has_function_privilege('pg_monitor','log_economy.read_settlement_evidence(uuid,uuid,text)','EXECUTE')").stdout.strip()=='f'
    checks.append('legacy_absence_remains_explicit_without_invented_backfill_and_evidence_reads_are_owned')
    scoped=fixture('s001:g1');p=scoped['plan']
    old=dict(event_id=p['event_id'],version=1,occurrence_id=p['occurrence_id'],progress=dict(untouched=7),claimed=dict(prior=True),processed_receipts=['legacy:one'])
    sql("INSERT INTO storage VALUES('player_event_progress','%s','%s',%s,'legacy',1,0,now(),now())"%(scoped['prefix']+p['key'],scoped['owner'],literal(old)))
    sql(settle(scoped));state=json.loads(sql("SELECT value FROM storage WHERE user_id='%s' AND key='%s'"%(scoped['owner'],scoped['prefix']+p['key'])).stdout)
    assert state['progress']==dict(untouched=7,clear=1) and state['claimed']==dict(prior=True) and state['processed_receipts']==['legacy:one']
    checks.append('scoped_settlement_uses_physical_prefix_and_preserves_claims_unrelated_counters_and_legacy_receipts')
    late=fixture();now=int(float(sql('SELECT extract(epoch FROM clock_timestamp())*1000').stdout));late['plan']['ends_at_ms']=now+5000
    assert 'MATCH_NOT_SETTLED' in sql("SELECT log_economy.read_settlement_evidence('%s','%s','legacy')"%(late['match'],late['owner']),success=False).stderr
    sql("""CREATE SEQUENCE public.fixture_settle_event_seen;
      CREATE FUNCTION public.fixture_settle_event_sleep() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.operation_id=log_economy.profile_command_key('%s','legacy','match_settle','%s') THEN
       IF (SELECT value->'resources'->>'gold' FROM public.storage WHERE user_id='%s' AND collection='player_profiles')<>'110'
       THEN RAISE EXCEPTION 'FIXTURE_EXPECTED_WRITES_BEFORE_EVENT_FENCE'; END IF;
       PERFORM nextval('public.fixture_settle_event_seen');PERFORM pg_sleep(6);
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER fixture_settle_event_sleep BEFORE INSERT ON log_economy.profile_command_receipt FOR EACH ROW EXECUTE FUNCTION fixture_settle_event_sleep()"""%(late['owner'],late['match'],late['owner']))
    result=sql(settle(late),success=False)
    assert sql('SELECT is_called FROM public.fixture_settle_event_seen').stdout.strip()=='t','Asset-phase expiry fixture was not reached'
    sql('DROP TRIGGER fixture_settle_event_sleep ON log_economy.profile_command_receipt;DROP FUNCTION public.fixture_settle_event_sleep();DROP SEQUENCE public.fixture_settle_event_seen')
    assert 'EVENT_WINDOW_CHANGED' in result.stderr,result.stderr;unchanged(late)
    assert sql("SELECT count(*) FROM log_economy.settlement_event_attribution a JOIN log_economy.resource_operation o USING(operation_id) WHERE o.user_id='%s'"%late['owner']).stdout.strip()=='0'
    checks.append('settlement_event_expiry_after_asset_writes_rolls_back_terminal_session_and_all_source_changes')
    owner,start_sql=fixture('s001:g1',prepare_only=True)
    now=int(float(sql('SELECT extract(epoch FROM clock_timestamp())*1000').stdout))
    start=now-10000
    plan=dict(event_id='start_event',version=1,occurrence_id=str(start),key='start_event_v1_'+str(start),
              starts_at_ms=start,ends_at_ms=now+60000,
              changes=[dict(quest_id='spent',mode='add',amount=5,cap=99)])
    start_sql=start_sql.replace('start_profile_session(', 'start_profile_session_events(')[:-1]+','+literal([plan])+')'
    sql("""CREATE FUNCTION public.fixture_start_run_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.collection='player_stage_runs' AND NEW.user_id='%s'::uuid THEN
        IF NOT EXISTS (SELECT 1 FROM public.storage WHERE user_id=NEW.user_id
          AND collection='player_event_progress' AND value#>>'{progress,spent}'='5')
          OR NOT EXISTS (SELECT 1 FROM log_economy.match_session WHERE user_id=NEW.user_id)
        THEN RAISE EXCEPTION 'FIXTURE_START_PHASE_MISSING'; END IF;
        RAISE EXCEPTION 'FIXTURE_START_RUN_FAILURE';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fixture_start_run_fail AFTER INSERT ON public.storage
    FOR EACH ROW EXECUTE FUNCTION public.fixture_start_run_fail()"""%owner)
    assert 'FIXTURE_START_RUN_FAILURE' in sql(start_sql,success=False).stderr
    assert sql("SELECT count(*) FROM log_economy.match_session WHERE user_id='%s'"%owner).stdout.strip()=='0'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE user_id='%s' AND source='match_start'"%owner).stdout.strip()=='0'
    assert sql("SELECT count(*) FROM storage WHERE user_id='%s' AND collection IN ('player_stage_runs','player_event_progress')"%owner).stdout.strip()=='0'
    assert sql("SELECT value->>'stamina' FROM storage WHERE user_id='%s' AND collection='player_profiles'"%owner).stdout.strip()=='20'
    sql('DROP TRIGGER fixture_start_run_fail ON public.storage; DROP FUNCTION public.fixture_start_run_fail()')
    with ThreadPoolExecutor(max_workers=6) as pool:
        receipts=list(pool.map(lambda _:json.loads(sql(start_sql).stdout),range(12)))
    assert all(receipt==receipts[0] for receipt in receipts)
    assert sql("SELECT value#>>'{progress,spent}' FROM storage WHERE user_id='%s' AND collection='player_event_progress' AND key LIKE 's001:g1:%%'"%owner).stdout.strip()=='5'
    assert sql("SELECT value->>'stamina' FROM storage WHERE user_id='%s' AND collection='player_profiles'"%owner).stdout.strip()=='15'
    checks.append('start_run_write_fault_rolls_back_session_marker_and_stamina_then_concurrent_retry_applies_once')
    pouch_owner,_=fixture('s001:g1',prepare_only=True)
    profile=dict(resources=dict(gold=100),stamina=20)
    pouch=dict(collection='player_combat_items',key='active',expected_version='*',
               value=dict(run_id='fixture-run',mode='campaign',closed=True))
    inventory=dict(collection='player_inventory',expected_version='i0',
                   value=dict(items=[dict(item_id='fixture-potion',quantity=2)]))
    def commit_pouch(source,command,writes):
        return "SELECT log_economy.commit_profile_operation('%s','s001:g1','%s','fixture-pouch',%s,'p0',%s,'{\"success\":true}',%s)"%(
            pouch_owner,source,literal(command),literal(profile),literal(writes))
    command=dict(run_id='fixture-run',mode='campaign')
    assert 'INVALID_PROFILE_BUNDLE' in sql(commit_pouch('shop',command,[pouch,inventory]),success=False).stderr
    assert 'INVALID_PROFILE_BUNDLE' in sql(commit_pouch('combat_pouch',dict(command,run_id='wrong'),[pouch,inventory]),success=False).stderr
    stale=dict(pouch,expected_version='stale')
    assert 'PROFILE_VERSION_CONFLICT' in sql(commit_pouch('combat_pouch',command,[stale,inventory]),success=False).stderr
    assert sql("SELECT count(*) FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE l.user_id='%s' AND o.source='combat_pouch'"%pouch_owner).stdout.strip()=='0'
    statement=commit_pouch('combat_pouch',command,[pouch,inventory])
    first=json.loads(sql(statement).stdout)
    assert json.loads(sql(statement).stdout)==first
    assert sql("SELECT value->>'run_id' FROM storage WHERE user_id='%s' AND collection='player_combat_items' AND key='s001:g1:active' AND read=0 AND write=0"%pouch_owner).stdout.strip()=='fixture-run'
    assert sql("SELECT delta FROM log_economy.resource_ledger l JOIN log_economy.resource_operation o USING(operation_id) WHERE l.user_id='%s' AND o.source='combat_pouch' AND asset_id='fixture-potion'"%pouch_owner).stdout.strip()=='2'
    checks.append('pouch_projection_scoped_cas_is_private_source_bound_and_atomic_with_inventory_ledger')
    return checks
