"""Read-only redacted evidence after the user completes the local Campaign run."""
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'nakama'))
import node_operator as operator


def main():
    doc,env=operator.load_config(operator.compose_args(ROOT/'nakama/.env.sv1.develop','ttl-sv1'),True)
    report={'observed_at':datetime.now(timezone.utc).isoformat(),'status':'FAIL',
        'scope':'actual shared-dev GUI run played with user participation; read-only terminal/receipt verification',
        'not_covered':['relogin actor/checkpoint restoration','real UI gameplay of other modes',
            'independently adjudicated 3000-match false-positive sample','multi-week SLO observation']}
    with operator.connect_db(env) as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        conn.execute('SET LOCAL ROLE ttl_game_runtime')
        row=conn.execute("SELECT match_id,user_id,scope,snapshot,submitted_report,status,verdict FROM log_economy.match_session WHERE profile_backed AND status='settled' ORDER BY settled_at DESC LIMIT 1").fetchone()
        if row is None:raise RuntimeError('NO_SETTLED_GUI_RUN')
        match,owner,scope,snapshot,submitted,status,verdict=row
        response=[]
        for _ in range(2):
            response.append(conn.execute('SELECT log_economy.profile_settlement_result(%s,%s,%s,%s::jsonb)',
                (match,owner,scope,json.dumps(submitted))).fetchone()[0])
        if not response[0] or response[0]!=response[1]:raise RuntimeError('RECEIPT_REPLAY_MISMATCH')
        observed=conn.execute('SELECT observed_verdict,enforcement_decision,reason_codes FROM log_economy.campaign_wave_observation WHERE match_id=%s',(match,)).fetchone()
        settlements=conn.execute("SELECT count(*) FROM log_economy.resource_operation WHERE user_id=%s AND scope=%s AND source='match_settle'",(owner,scope)).fetchone()[0]
        pouch=conn.execute("SELECT count(*) FILTER(WHERE (value->>'closed')::boolean),count(*) FROM storage WHERE collection='player_combat_items' AND user_id=%s",(owner,)).fetchone()
        mismatches=conn.execute("SELECT count(*) FROM (SELECT user_id,scope,asset_type,asset_id,sum(delta) balance FROM log_economy.resource_ledger GROUP BY 1,2,3,4) l FULL JOIN log_economy.resource_balance b USING(user_id,scope,asset_type,asset_id) WHERE coalesce(l.balance,0)<>coalesce(b.balance,0)").fetchone()[0]
        report.update(stage_id=snapshot['stage_id'],hero_id=snapshot['hero_inputs']['hero_id'],
            difficulty=snapshot['difficulty_id'],terminal_status=status,verdict=verdict,
            won=submitted['won'],wave_reached=submitted['wave_reached'],killed_enemies=submitted['killed_enemies'],base_exp=submitted['base_exp'],
            wave_count=submitted['wave_counters']['wave_count'],observed_verdict=observed[0],
            enforcement_decision=observed[1],reason_codes=observed[2],settlement_operations_for_actor_scope=settlements,
            repeated_read_receipt_equal=True,receipt_sha256=hashlib.sha256(json.dumps(response[0],sort_keys=True).encode()).hexdigest(),
            actor_pouch_closed=(pouch[0]==pouch[1]==1),balance_mismatches=mismatches,
            runtime_sha256=hashlib.sha256((ROOT/'nakama/data/build/index.js').read_bytes()).hexdigest())
        if status=='settled' and verdict=='accepted' and observed[2]==[] and settlements==1 and report['actor_pouch_closed'] and mismatches==0:
            report['status']='PASS'
    (ROOT/'docs/reports/C277_LOCAL_GUI_GAMEPLAY_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))
    return 0 if report['status']=='PASS' else 1


if __name__=='__main__':
    try:raise SystemExit(main())
    except Exception:print('C277_LOCAL_GAMEPLAY_EVIDENCE_FAILED',file=sys.stderr);raise SystemExit(1)
