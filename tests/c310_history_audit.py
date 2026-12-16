"""C310 P6.1: Historical formula/speed/catalog provenance, NĐ 147 audit export, and rollback invariance."""
import json
import subprocess
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
OUT_REPORT = CLIENT / 'docs/reports/C310_P6_AUDIT.json'

started = datetime.now().astimezone()

def psql(sql: str) -> str:
    return subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip()

digest_sql = """
BEGIN READ ONLY;
SELECT jsonb_build_object(
  'match_count', (SELECT count(*) FROM log_economy.match_session),
  'match_digest', (SELECT encode(sha256(convert_to(coalesce(string_agg(match_id::text||':'||coalesce(result::text,''),'|' ORDER BY match_id),''),'UTF8')),'hex') FROM log_economy.match_session),
  'td_count', (SELECT count(*) FROM log_economy.thien_dao_fight),
  'td_digest', (SELECT encode(sha256(convert_to(coalesce(string_agg(fight_id::text||':'||coalesce(result::text,''),'|' ORDER BY fight_id),''),'UTF8')),'hex') FROM log_economy.thien_dao_fight)
);
ROLLBACK;
"""
before = json.loads(psql(digest_sql).splitlines()[-1])

m353 = (ROOT / 'migrations/353_stat_engine_v2_history_and_slim_snapshot.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')

test_sql = f"""
BEGIN;
SET LOCAL lock_timeout = '2s';
{m353}

-- 1. Insert one synthetic unverifiable legacy row (empty snapshot) and one V2 row
INSERT INTO log_economy.match_session(user_id, scope, request_id, request_hash, mode, snapshot, rule_version, status, started_at, expires_at, report_hash, decision_hash, result, verdict, settled_at)
VALUES (
  '00000000-0000-4000-8000-00000000c310'::uuid, 'c310_audit_test', 'c310_missing_req',
  encode(sha256('c310_missing_req'::bytea),'hex'), 'campaign', '{{}}'::jsonb, 'legacy_0', 'settled',
  now() - interval '2 days', now() - interval '1 day',
  encode(sha256('r1'::bytea),'hex'), encode(sha256('d1'::bytea),'hex'),
  '{{"exp":100}}'::jsonb, 'accepted', now() - interval '36 hours'
);

INSERT INTO log_economy.match_session(user_id, scope, request_id, request_hash, mode, snapshot, rule_version, status, started_at, expires_at, report_hash, decision_hash, result, verdict, settled_at)
VALUES (
  '00000000-0000-4000-8000-00000000c310'::uuid, 'c310_audit_test', 'c310_v2_req',
  encode(sha256('c310_v2_req'::bytea),'hex'), 'campaign',
  '{{"formula_version":2,"speed_version":2,"catalog_version":"cat_v2_sha","hero_inputs":{{"hero_id":"hero_1","definition":{{"formula_version":2}},"leveling":{{"max_hero_level":99}}}}}}'::jsonb,
  'c310_v2', 'settled', now() - interval '1 hour', now() + interval '1 hour',
  encode(sha256('r2'::bytea),'hex'), encode(sha256('d2'::bytea),'hex'),
  '{{"exp":500}}'::jsonb, 'accepted', now() - interval '30 minutes'
);

-- 2. Backfill verifiable historical rows (separate statement so MVCC snapshot sees stamped columns)
CREATE TEMP TABLE _c310_bf(res jsonb) ON COMMIT DROP;
INSERT INTO _c310_bf VALUES (log_economy.c310_backfill_historical_versions());

SELECT jsonb_build_object(
  'backfill', (SELECT res FROM _c310_bf),
  'missing_audit', log_economy.c310_audit_history_record('match_session', (SELECT match_id FROM log_economy.match_session WHERE request_id='c310_missing_req')),
  'v2_audit', log_economy.c310_audit_history_record('match_session', (SELECT match_id FROM log_economy.match_session WHERE request_id='c310_v2_req')),
  'real_v1_audit', (SELECT log_economy.c310_audit_history_record('match_session', match_id) FROM log_economy.match_session WHERE mode='campaign' AND request_id NOT LIKE 'c310_%' ORDER BY started_at DESC LIMIT 1),
  'real_td_audit', (SELECT log_economy.c310_audit_history_record('thien_dao_fight', fight_id) FROM log_economy.thien_dao_fight ORDER BY started_at DESC LIMIT 1)
);

-- 3. Verify immutability guard rejects formula_version mutation
DO $guard$
DECLARE v_blocked boolean := false;
BEGIN
  BEGIN
    UPDATE log_economy.match_session SET formula_version = 1 WHERE request_id = 'c310_v2_req';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%IMMUTABLE_MATCH_PACK%' THEN v_blocked := true; END IF;
  END;
  IF NOT v_blocked THEN RAISE EXCEPTION 'EXPECTED_IMMUTABILITY_ERROR'; END IF;
END $guard$;

ROLLBACK;
"""

pg_out = json.loads(psql(test_sql).splitlines()[-1])
after = json.loads(psql(digest_sql).splitlines()[-1])

# Verify rollback invariance
assert before == after, (before, after)
assert pg_out['missing_audit']['audit_status'] == 'missing_inputs'
assert pg_out['missing_audit']['formula_version'] is None
assert pg_out['missing_audit']['original_result'] == {'exp': 100}
assert pg_out['missing_audit']['comparison_result']['recomputable'] is False
assert pg_out['v2_audit']['audit_status'] == 'verified_v2'
assert pg_out['v2_audit']['formula_version'] == 2
assert pg_out['v2_audit']['speed_version'] == 2
assert pg_out['v2_audit']['catalog_version'] == 'cat_v2_sha'
if pg_out['real_v1_audit'] is not None:
    assert pg_out['real_v1_audit']['audit_status'] == 'verified_v1'
    assert pg_out['real_v1_audit']['formula_version'] == 1

# Verify Built JS c310HistoricalAuditEntry parity
js_check = """
const fs=require('fs'), vm=require('vm'), assert=require('node:assert/strict'), ctx={};
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/server_context.js','utf8'),ctx);
const m=JSON.parse(JSON.stringify(ctx.c310HistoricalAuditEntry({source:'match_session',record_id:'r1',formula_version:null,original_result:{exp:100},snapshot:{}})));
assert.equal(m.audit_status,'missing_inputs');
assert.deepEqual(m.original_result,{exp:100});
assert.equal(m.comparison_result.recomputable,false);
const v1=JSON.parse(JSON.stringify(ctx.c310HistoricalAuditEntry({source:'match_session',record_id:'r2',formula_version:1,speed_version:1,catalog_version:'c1',original_result:{exp:250},snapshot:{hero_inputs:{hero_id:'hero_1'}}},{exp:250,recomputable:true})));
assert.equal(v1.audit_status,'verified_v1');
assert.equal(v1.export_schema,'nd147_c310_v1');
assert.deepEqual(v1.original_result,{exp:250});
assert.deepEqual(v1.comparison_result,{exp:250,recomputable:true});
const v2=JSON.parse(JSON.stringify(ctx.c310HistoricalAuditEntry({source:'thien_dao_fight',record_id:'f1',formula_version:2,speed_version:2,catalog_version:'c2',original_result:{damage:999},snapshot:{hero_definition:{formula_version:2}}})));
assert.equal(v2.audit_status,'verified_v2');
console.log(JSON.stringify({js_checks:3,status:'PASS'}));
"""
js_res = json.loads(subprocess.check_output(['node', '-e', js_check], cwd=ROOT, encoding='utf-8', timeout=30))

report = {
    'test': 'C310 P6.1 historical version binding, NĐ 147 audit export & rollback invariance',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'backfill_in_tx': pg_out['backfill'],
    'missing_input_audit': pg_out['missing_audit'],
    'v2_audit': pg_out['v2_audit'],
    'real_v1_sample_audit': pg_out['real_v1_audit'],
    'real_td_sample_audit': pg_out['real_td_audit'],
    'immutability_guard_verified': True,
    'js_formatter_verified': js_res,
    'rollback_invariance': {'before': before, 'after': after, 'identical': before == after},
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
