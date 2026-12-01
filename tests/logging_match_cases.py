"""Match-session integration cases; sql is bound to an isolated test database."""
from concurrent.futures import ThreadPoolExecutor
import json


def run_match_cases(sql):
    owner = '00000000-0000-0000-0000-000000000279'
    def start(request, scope='s001:g1'):
        return "SELECT log_economy.start_session('%s','%s','%s','campaign','{\"level\":1}', 'fixture-v1',3600)" % (owner, scope, request)
    with ThreadPoolExecutor(max_workers=8) as pool:
        starts = list(pool.map(lambda _: sql(start('start-retry')), range(12)))
    ids = {json.loads(result.stdout)['match_id'] for result in starts}
    assert len(ids) == 1
    match = ids.pop()
    assert 'MATCH_ALREADY_ACTIVE' in sql(start('second-start'), success=False).stderr
    assert 'MATCH_REQUEST_CONFLICT' in sql(start('start-retry').replace('"level":1', '"level":2'), success=False).stderr
    reward = '[{"asset_type":"currency","asset_id":"gold","expected_balance":0,"delta":25}]'
    def settle(mid=match, changes=reward, decision='accepted', report='{"result":"win"}', scope='s001:g1'):
        return "SELECT log_economy.settle_session('%s','%s','%s','%s','%s','%s','{\"ok\":true}')" % (mid, owner, scope, report, decision, changes)
    # Missing current balance precondition must not terminally settle the session.
    bad = settle(changes=reward.replace('expected_balance":0', 'expected_balance":99'))
    assert 'BALANCE_CONFLICT' in sql(bad, success=False).stderr
    assert sql("SELECT status FROM log_economy.match_session WHERE match_id='%s'" % match).stdout.strip() == 'started'
    assert sql("SELECT count(*) FROM log_economy.resource_operation WHERE operation_id='match:%s:settlement'" % match).stdout.strip() == '0'
    assert 'MATCH_NOT_FOUND' in sql(settle(scope='s001:g2'), success=False).stderr
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda _: sql(settle()), range(16)))
    assert sql("SELECT balance FROM log_economy.resource_balance WHERE user_id='%s'" % owner).stdout.strip() == '25'
    evidence=json.loads(sql("SELECT log_economy.read_settlement_evidence('%s','%s','s001:g1')"%(match,owner)).stdout)
    assert evidence['report_retained'] is True and evidence['submitted_report']==dict(result='win') and evidence['verdict']=='accepted'
    assert sql("SELECT count(*) FROM log_economy.resource_ledger WHERE operation_id='match:%s:settlement'" % match).stdout.strip() == '1'
    assert sql("SELECT rule_version FROM log_economy.resource_ledger WHERE operation_id='match:%s:settlement'" % match).stdout.strip() == 'fixture-v1'
    assert 'MATCH_REPORT_CONFLICT' in sql(settle(report='{"result":"loss"}'), success=False).stderr
    assert 'MATCH_REPORT_CONFLICT' in sql(settle(changes=reward.replace('delta":25', 'delta":50')), success=False).stderr
    rejected = json.loads(sql(start('reject')).stdout)['match_id']
    assert 'REJECTED_REWARD' in sql(settle(mid=rejected, decision='rejected'), success=False).stderr
    sql(settle(mid=rejected, decision='rejected', changes='[]'))
    assert sql("SELECT verdict FROM log_economy.match_session WHERE match_id='%s'" % rejected).stdout.strip() == 'rejected'
    rejected_evidence=json.loads(sql("SELECT log_economy.read_settlement_evidence('%s','%s','s001:g1')"%(rejected,owner)).stdout)
    assert rejected_evidence['submitted_report']==dict(result='win') and rejected_evidence['verdict']=='rejected'
    expired = json.loads(sql(start('expire')).stdout)['match_id']
    sql("UPDATE log_economy.match_session SET started_at=clock_timestamp()-interval '2 hours', expires_at=clock_timestamp()-interval '1 hour' WHERE match_id='%s'" % expired)
    assert 'MATCH_EXPIRED' in sql(settle(mid=expired, changes='[]'), success=False).stderr
    assert sql('SELECT count(*) FROM log_economy.expire_sessions(10)').stdout.strip() == '1'
    assert sql('SELECT count(*) FROM log_economy.expire_sessions(10)').stdout.strip() == '0'
    assert 'MATCH_EXPIRED' in sql(settle(mid=expired, changes='[]'), success=False).stderr
    # A completed start retry cannot mint a new match ID.
    assert json.loads(sql(start('start-retry')).stdout)['match_id'] == match
    command='{"stage_id":"stage-fixture","difficulty":"normal"}'
    def command_start(snapshot='{"level":1}',rules='fixture-v1'):
        return "SELECT log_economy.start_session_command('%s','s002:g1','intent-start','%s','campaign','%s','%s',3600)" % (owner,command,snapshot,rules)
    def lookup(scope='s002:g1',body=command):
        return "SELECT log_economy.session_start_result('%s','%s','intent-start','%s')" % (owner,scope,body)
    assert sql(lookup()).stdout.strip()==''
    with ThreadPoolExecutor(max_workers=8) as pool:
        receipts=[json.loads(result.stdout) for result in pool.map(lambda _:sql(command_start()),range(12))]
    first=receipts[0]
    assert all(value==first for value in receipts)
    mid=first['match_id']
    assert json.loads(sql(lookup()).stdout)==first
    assert json.loads(sql(command_start('{"level":99}','changed-rules')).stdout)==first
    assert 'MATCH_REQUEST_CONFLICT' in sql(lookup(body=command.replace('normal','hard')),success=False).stderr
    assert sql(lookup(scope='s002:g2')).stdout.strip()==''
    assert 'MATCH_START_IMMUTABLE' in sql("UPDATE log_economy.match_session SET snapshot='{\"level\":99}' WHERE match_id='%s'" % mid,success=False).stderr
    assert 'MATCH_START_IMMUTABLE' in sql("UPDATE log_economy.match_session SET command_hash=NULL WHERE match_id='%s'" % mid,success=False).stderr
    sql("SELECT log_economy.settle_session('%s','%s','s002:g1','{}','accepted','[]','{\"done\":true}')" % (mid,owner))
    assert json.loads(sql(lookup()).stdout)==first
    assert json.loads(sql(command_start()).stdout)==first
    assert 'MATCH_START_LEGACY_CONFLICT' in sql("SELECT log_economy.session_start_result('%s','s001:g1','start-retry','{}')" % owner,success=False).stderr
    assert 'INVALID_MATCH_START_COMMAND' in sql(lookup(body='[]'),success=False).stderr
    return ['generic_settlement_retains_report_separately_from_accepted_or_rejected_verdict',
            'intent_start_lookup_before_snapshot_recomputation',
            '12_concurrent_intent_starts_identical_original_snapshot',
            'intent_retry_survives_config_drift_and_settlement',
            'intent_conflict_scope_and_legacy_adoption_rejected',
            'bound_start_snapshot_and_intent_hash_immutable',
            '12_concurrent_start_retries_one_session', 'active_session_limit',
            'start_payload_conflict', 'settlement_failure_rolls_back_session_and_reward',
            'session_scope_ownership', '16_concurrent_settlements_one_reward',
            'settled_report_and_decision_conflicts', 'rejected_cannot_reward',
            'expired_cannot_reward', 'expiry_transition_once', 'start_retry_after_settlement']
