"""Private progression SQL: parity, replay, rollback and session fencing."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time


def run_progression_cases(sql):
    root = Path(__file__).resolve().parents[1]
    generated = subprocess.run(['node', 'tests/test_logging_combat_progression.cjs', '--parity-json'],
                               cwd=root, capture_output=True, text=True, check=True, timeout=30)
    parity = json.loads(next(line.split('=', 1)[1] for line in generated.stdout.splitlines()
                             if line.startswith('C277_PARITY_JSON=')))
    def literal(value):
        return "'" + json.dumps(value, separators=(',', ':')).replace("'", "''") + "'::jsonb"
    mismatches = sql('SELECT count(*) FROM jsonb_array_elements(' + literal(parity['cases']) + ") c WHERE "
                     "log_economy.progression_advance(c->'rules',c->'state',c->'award') IS DISTINCT FROM c->'expected'")
    assert mismatches.stdout.strip() == '0', mismatches.stdout
    checks = [f'progression_sql_matches_{len(parity["cases"])}_fresh_runtime_kernel_cases']
    owner = '00000000-0000-0000-0000-000000009590'
    other = '00000000-0000-0000-0000-000000009591'
    rules = dict(version=1, max_level=3, exp_required=[25, 35, 0])
    state = dict(version=1, level=1, exp=0, earned_choices=0)
    award = dict(exp=25, direct_levels=0)
    for family, invalid in [('rules', None), ('rules', dict(rules, extra=1)),
                            ('rules', dict(rules, max_level=True)), ('rules', dict(rules, exp_required=[25, 35, 1])),
                            ('rules', dict(rules, exp_required=[25, -1, 0])), ('state', dict(state, level=0)),
                            ('state', dict(state, exp=25)), ('state', dict(state, earned_choices=1)),
                            ('state', dict(state, version='1')), ('award', dict(award, exp=True)),
                            ('award', dict(award, exp=9007199254740992)), ('award', dict(award, direct_levels=0.5)),
                            ('award', dict(award, extra=1))]:
        values = dict(rules=rules, state=state, award=award)
        values[family] = invalid
        failure = sql('SELECT log_economy.progression_advance(' + ','.join(literal(values[k]) for k in
                      ('rules', 'state', 'award')) + ')', success=False)
        assert 'COMBAT_PROGRESSION_INVALID' in failure.stderr, failure.stderr
    checks.append('progression_sql_strict_rules_state_award_validation')

    def session(label, **overrides):
        snapshot = dict(snapshot_version=2, combat_leveling=rules)
        snapshot.update(overrides.pop('snapshot', {}))
        ttl = overrides.pop('ttl', 3600)
        backed = overrides.pop('profile_backed', True)
        assert not overrides
        result = sql("INSERT INTO log_economy.match_session(user_id,scope,request_id,request_hash,mode,snapshot,"
                     "rule_version,expires_at,profile_backed) VALUES ('%s','progression-%s','%s','fixture','campaign',%s,"
                     "'fixture-v2',clock_timestamp()+make_interval(secs=>%s),%s) RETURNING match_id" %
                     (owner, label, label, literal(snapshot), ttl, str(backed).lower()))
        return result.stdout.strip()
    def apply(match, request='request_1', exp=25, direct=0, ref='wave_1', who=owner, scope=None, command=None):
        intent = command if command is not None else dict(source='wave', ref_id=ref, exp=exp, direct_levels=direct)
        return "SELECT log_economy.apply_match_progression('%s','%s','%s','%s',%s)" % (
            match, who, scope or 'progression-main', request, literal(intent))
    def read(match, who=owner, scope='progression-main'):
        return "SELECT log_economy.read_match_progression('%s','%s','%s')" % (match, who, scope)
    match = session('main')
    before = sql("SELECT snapshot FROM log_economy.match_session WHERE match_id='%s'" % match).stdout
    initial_read = json.loads(sql(read(match)).stdout)
    assert initial_read['revision'] == 0 and initial_read['state'] == state
    assert initial_read == json.loads(sql(read(match)).stdout)
    assert initial_read['snapshot'] == dict(snapshot_version=2, combat_leveling=rules)
    assert initial_read['rule_version'] == 'fixture-v2' and initial_read['expires_at_ms'] > 0
    assert sql('SELECT count(*) FROM log_economy.match_progression').stdout.strip() == '0'
    assert sql('SELECT count(*) FROM log_economy.match_progression_receipt').stdout.strip() == '0'
    for query in [read(match, who=other), read(match, scope='wrong')]:
        assert 'MATCH_NOT_FOUND' in sql(query, success=False).stderr
    checks.append('progression_resume_owned_virtual_initial_state_without_lazy_writes')
    with ThreadPoolExecutor(max_workers=8) as pool:
        retries = list(pool.map(lambda _: sql(apply(match)).stdout.strip(), range(16)))
    assert len(set(retries)) == 1
    receipt = json.loads(retries[0])
    assert receipt['state'] == dict(version=1, level=2, exp=0, earned_choices=1)
    assert receipt['revision'] == 1
    assert sql("SELECT count(*) FROM log_economy.match_progression_receipt WHERE match_id='%s'" % match).stdout.strip() == '1'
    checks.append('progression_16_concurrent_identical_requests_one_state_and_receipt')
    for query, error in [(apply(match, exp=26), 'MATCH_PROGRESSION_CONFLICT'),
                         (apply(match, request='alias'), 'MATCH_PROGRESSION_REF_CONFLICT'),
                         (apply(match, who=other), 'MATCH_NOT_FOUND'),
                         (apply(match, scope='wrong'), 'MATCH_NOT_FOUND')]:
        assert error in sql(query, success=False).stderr
    checks.append('progression_owner_scope_changed_intent_and_ref_alias_reject')
    # Different concurrent commands serialize on the match row, without lost EXP.
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda i: json.loads(sql(apply(match, request='more_'+str(i),
            exp=10, ref='wave_'+str(i+2))).stdout), range(2)))
    assert {r['revision'] for r in responses} == {2, 3}
    assert max(responses, key=lambda r: r['revision'])['state']['exp'] == 20
    checks.append('progression_distinct_concurrent_awards_serialize_without_lost_update')
    persisted_read = json.loads(sql(read(match)).stdout)
    assert persisted_read['revision'] == 3 and persisted_read['state'] == max(responses, key=lambda r: r['revision'])['state']
    for corruption in ["UPDATE log_economy.match_progression SET state=jsonb_set(state,'{exp}','21') WHERE match_id='%s'",
                       "DELETE FROM log_economy.match_progression_receipt WHERE match_id='%s' AND revision=3",
                       "DELETE FROM log_economy.match_progression WHERE match_id='%s'",
                       "UPDATE log_economy.match_progression_receipt SET result=jsonb_set(result,'{revision}','2') WHERE match_id='%s' AND revision=3"]:
        failure = sql('BEGIN; '+corruption % match+'; '+read(match)+'; ROLLBACK;', success=False)
        assert 'MATCH_PROGRESSION_INCONSISTENT' in failure.stderr, failure.stderr
    assert json.loads(sql(read(match)).stdout) == persisted_read
    checks.append('progression_resume_requires_current_state_and_latest_receipt_consistency')
    alias_match = session('alias_race')
    with ThreadPoolExecutor(max_workers=2) as pool:
        aliases = list(pool.map(lambda i: sql(apply(alias_match, request='alias_'+str(i),
            scope='progression-alias_race'), success=False), range(2)))
    assert sum(r.returncode == 0 for r in aliases) == 1
    assert any('MATCH_PROGRESSION_REF_CONFLICT' in r.stderr for r in aliases)
    assert sql("SELECT revision FROM log_economy.match_progression WHERE match_id='%s'" % alias_match).stdout.strip() == '1'
    checks.append('progression_concurrent_new_request_ids_cannot_regrant_same_source_ref')
    rollback_match = session('outer_rollback')
    sql('BEGIN; '+apply(rollback_match, scope='progression-outer_rollback')+'; ROLLBACK;')
    assert sql("SELECT count(*) FROM log_economy.match_progression WHERE match_id='%s'" % rollback_match).stdout.strip() == '0'
    assert sql("SELECT count(*) FROM log_economy.match_progression_receipt WHERE match_id='%s'" % rollback_match).stdout.strip() == '0'
    checks.append('progression_outer_transaction_rollback_removes_state_and_receipt_after_insert')
    # Force failure after state upsert, before receipt insertion; both must roll back.
    sql("""CREATE FUNCTION log_economy.progression_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.request_id='fault' THEN RAISE EXCEPTION 'PROGRESSION_TEST_FAULT'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER progression_test_fault BEFORE INSERT ON log_economy.match_progression_receipt
      FOR EACH ROW EXECUTE FUNCTION log_economy.progression_test_fault();""")
    assert 'PROGRESSION_TEST_FAULT' in sql(apply(match, request='fault', ref='wave_fault'), success=False).stderr
    assert sql("SELECT revision FROM log_economy.match_progression WHERE match_id='%s'" % match).stdout.strip() == '3'
    assert sql("SELECT count(*) FROM log_economy.match_progression_receipt WHERE match_id='%s'" % match).stdout.strip() == '3'
    fresh = session('fault')
    assert 'PROGRESSION_TEST_FAULT' in sql(apply(fresh, request='fault', scope='progression-fault'), success=False).stderr
    assert sql("SELECT count(*) FROM log_economy.match_progression WHERE match_id='%s'" % fresh).stdout.strip() == '0'
    checks.append('progression_receipt_failure_rolls_back_existing_and_initial_state')
    sql('DROP TRIGGER progression_test_fault ON log_economy.match_progression_receipt; DROP FUNCTION log_economy.progression_test_fault()')
    direct = json.loads(sql(apply(match, request='direct', ref='item_1', exp=999, direct=1)).stdout)
    assert direct['state'] == dict(version=1, level=3, exp=0, earned_choices=2)
    checks.append('progression_direct_levels_precede_exp_and_clamp_cap')
    sql("UPDATE log_economy.match_progression SET revision=4096 WHERE match_id='%s'" % match)
    assert 'MATCH_PROGRESSION_LIMIT' in sql(apply(match, request='limit', ref='limit'), success=False).stderr
    assert sql(apply(match)).stdout.strip() == retries[0]
    checks.append('progression_receipt_budget_blocks_new_but_preserves_old_replay')
    # Fixture session has no profile command. Mark expiry under the same session lock.
    sql("UPDATE log_economy.match_session SET status='expired' WHERE match_id='%s'" % match)
    assert sql(apply(match)).stdout.strip() == retries[0]
    assert 'MATCH_PROGRESSION_CONFLICT' in sql(apply(match, exp=26), success=False).stderr
    assert 'MATCH_EXPIRED' in sql(apply(match, request='late', ref='late'), success=False).stderr
    assert 'MATCH_EXPIRED' in sql(read(match), success=False).stderr
    assert before == sql("SELECT snapshot FROM log_economy.match_session WHERE match_id='%s'" % match).stdout
    checks.append('progression_expired_receipt_replay_before_status_and_snapshot_unchanged')
    sql("UPDATE log_economy.match_session SET status='settled',report_hash='fixture',decision_hash='fixture',"
        "verdict='accepted',result='{}',settled_at=clock_timestamp() WHERE match_id='%s'" % match)
    assert sql(apply(match)).stdout.strip() == retries[0]
    assert 'MATCH_EXPIRED' in sql(apply(match, request='terminal', ref='terminal'), success=False).stderr
    assert 'MATCH_EXPIRED' in sql(read(match), success=False).stderr
    checks.append('progression_terminal_receipt_replays_but_new_award_rejects')
    for label, options in [('legacy', dict(snapshot=dict(snapshot_version=1))),
                           ('unbacked', dict(profile_backed=False)),
                           ('bad_rules', dict(snapshot=dict(combat_leveling={})))]:
        mid = session(label, **options)
        failure = sql(apply(mid, scope='progression-'+label), success=False)
        assert failure.returncode != 0
        assert sql(read(mid, scope='progression-'+label), success=False).returncode != 0
        assert sql("SELECT count(*) FROM log_economy.match_progression WHERE match_id='%s'" % mid).stdout.strip() == '0'
    checks.append('progression_requires_profile_campaign_v2_and_valid_frozen_rules')
    timed = session('clock', ttl=1)
    def wait_for(query):
        deadline = time.monotonic()+2
        while time.monotonic()<deadline:
            if sql(query).stdout.strip() == 't':
                return
            time.sleep(0.03)
        raise AssertionError('Expected live PostgreSQL lock state was not observed')
    with ThreadPoolExecutor(max_workers=3) as pool:
        holder = pool.submit(sql, "BEGIN; SELECT match_id FROM log_economy.match_session "
            "WHERE match_id='%s' FOR UPDATE; /* c277_progression_expiry_holder */ SELECT pg_sleep(3); COMMIT" % timed)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_progression_expiry_holder */%%' AND wait_event='PgSleep')")
        waiter = pool.submit(sql, '/* c277_progression_expiry_waiter */ '+apply(timed, scope='progression-clock'), False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_progression_expiry_waiter */%%' AND wait_event_type='Lock')")
        reader = pool.submit(sql, '/* c277_progression_expiry_reader */ '+read(timed, scope='progression-clock'), False)
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_progression_expiry_reader */%%' AND wait_event_type='Lock')")
        assert holder.result().returncode == 0
        assert 'MATCH_EXPIRED' in waiter.result().stderr
        assert 'MATCH_EXPIRED' in reader.result().stderr
    assert sql("SELECT count(*) FROM log_economy.match_progression WHERE match_id='%s'" % timed).stdout.strip() == '0'
    checks.append('progression_expiry_clock_checked_after_observed_session_lock_wait')
    coherent = session('coherent')
    with ThreadPoolExecutor(max_workers=2) as pool:
        holder = pool.submit(sql, 'BEGIN; '+apply(coherent, scope='progression-coherent')+
            '; /* c277_progression_coherent_holder */ SELECT pg_sleep(3); COMMIT;')
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_progression_coherent_holder */%%' AND wait_event='PgSleep')")
        reader = pool.submit(sql, '/* c277_progression_coherent_reader */ '+read(coherent, scope='progression-coherent'))
        wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE query LIKE '/* c277_progression_coherent_reader */%%' AND wait_event_type='Lock')")
        holder.result()
        resumed = json.loads(reader.result().stdout)
    assert resumed['revision'] == 1 and resumed['state'] == receipt['state']
    checks.append('progression_resume_waits_for_award_commit_and_returns_coherent_revision_state')
    return checks
