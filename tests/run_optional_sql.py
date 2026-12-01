"""Run existing optional SQL regressions against a fresh task-owned PostgreSQL."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
TESTS = ['test_seed_once.cjs','test_sweep_migration.cjs','test_sweep_worker_sql.cjs',
         'test_server_registry_sql.cjs','test_weekly_leaderboard.cjs','test_seed_integrity.cjs']


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--psql',required=True,type=Path)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    psql=args.psql.resolve(strict=True)
    name='c277_optional_sql_'+uuid.uuid4().hex[:12]
    container_id=None
    report=dict(status='FAILED',started_at=datetime.now(timezone.utc).isoformat(),
                scope='six existing optional SQL scripts on fresh loopback PostgreSQL 16',tests=[])
    def docker(*arguments,timeout=60):
        result=subprocess.run(['docker',*arguments],capture_output=True,encoding='utf-8',timeout=timeout)
        if result.returncode:
            raise RuntimeError('fixture_docker_failed')
        return result.stdout.strip()
    try:
        # A port collision causes docker run to fail; never stop its occupant.
        container_id=docker('run','-d','--rm','--name',name,'--label','ttl.task=c277-optional-sql',
                            '-e','POSTGRES_HOST_AUTH_METHOD=trust','-p','127.0.0.1:55473:5432','postgres:16-alpine')
        for _ in range(100):
            ready=subprocess.run(['docker','exec',container_id,'pg_isready','-h','127.0.0.1','-U','postgres'],capture_output=True,timeout=10)
            if ready.returncode==0: break
            time.sleep(.1)
        else:
            raise RuntimeError('fixture_not_ready')
        assert docker('exec',container_id,'psql','-U','postgres','-Atc',
                      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")=='0'
        temp_root=ROOT/'tmp'
        temp_root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='c277_optional_',dir=temp_root) as directory:
            environment={key:value for key,value in os.environ.items()
                         if not key.upper().startswith(('PG','SEED_TEST_'))}
            empty_pass=Path(directory)/'empty.pgpass'
            empty_pass.write_text('',encoding='utf-8')
            environment.update(SEED_TEST_PSQL=str(psql),SEED_TEST_PORT='55473',PGPASSFILE=str(empty_pass),PGSSLMODE='disable',PGCONNECT_TIMEOUT='5')
            for test in TESTS:
                path=ROOT/'tests'/test
                started=time.monotonic()
                result=subprocess.run(['node',str(path)],cwd=ROOT,env=environment,capture_output=True,
                                      encoding='utf-8',timeout=600)
                report['tests'].append(dict(name=test,exit_code=result.returncode,
                    seconds=round(time.monotonic()-started,2),stdout_tail=result.stdout[-2400:],stderr_tail=result.stderr[-2400:],
                    sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
                print(json.dumps(dict(test=test,status='PASS' if result.returncode==0 else 'FAILED')),flush=True)
        report['status']='PASS' if all(row['exit_code']==0 for row in report['tests']) else 'FAILED'
        report['runtime_sha256']=hashlib.sha256((ROOT/'nakama/data/build/index.js').read_bytes()).hexdigest()
    except Exception as error:
        report['error_type']=type(error).__name__
        report['code']='optional_sql_fixture_or_execution_failed'
    finally:
        # docker run can create a stopped container before failing to bind the
        # dedicated port. Resolve only our random name and verify ownership.
        target=container_id or name
        try:
            inspected=subprocess.run(['docker','inspect','--format','{{index .Config.Labels "ttl.task"}}',target],
                                     capture_output=True,encoding='utf-8',timeout=15)
            if inspected.returncode==0:
                label=inspected.stdout.strip()
                if label!='c277-optional-sql': raise RuntimeError('fixture_ownership_changed')
                docker('rm','-f',target)
                report['fixture_removed']=True
            elif container_id:
                report['fixture_removed']=False
                report['status']='FAILED'
        except Exception:
            report['fixture_removed']=False
            report['status']='FAILED'
        report['runner_sha256']=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        report['finished_at']=datetime.now(timezone.utc).isoformat()
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(dict(status=report['status'],completed=len(report['tests']))))
    return 0 if report['status']=='PASS' else 1


if __name__=='__main__':
    raise SystemExit(main())
