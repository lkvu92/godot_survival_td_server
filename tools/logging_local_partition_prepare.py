"""Prepare ledger weeks with the local migration identity, outside game runtime."""
import argparse
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file',type=Path,default=ROOT/'nakama/.env.sv1.develop')
    parser.add_argument('--weeks',type=int,default=5,choices=range(1,14))
    parser.add_argument('--apply',action='store_true')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    import psycopg
    env=migration_environment(load_env(args.env_file),args.env_file)
    report={'status':'PLAN_ONLY','asset_mutation':False,'weeks':args.weeks}
    with psycopg.connect(host='127.0.0.1',port=int(env['POSTGRES_DIRECT_PORT']),
        dbname=env['POSTGRES_DB'],user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'],
        connect_timeout=10) as conn:
        conn.execute("SET LOCAL lock_timeout='3s'")
        conn.execute("SET LOCAL statement_timeout='30s'")
        days=conn.execute("SELECT date_trunc('week',statement_timestamp() AT TIME ZONE 'UTC')::date+7*n FROM generate_series(0,%s) n",(args.weeks-1,)).fetchall()
        report['week_starts']=[str(day) for (day,) in days]
        if args.apply:
            for (day,) in days:
                conn.execute('SELECT log_economy.ensure_week(%s)',(day,))
            report['status']='PASS'
    args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))
    return 0


if __name__=='__main__':
    try:
        raise SystemExit(main())
    except Exception:
        print('C277_LOCAL_PARTITION_PREPARATION_FAILED',file=sys.stderr)
        raise SystemExit(1)
